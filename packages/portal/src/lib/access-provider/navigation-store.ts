// The shared navigation's answers (./navigation.ts) kept for every portal
// isolate, the way a person's access answer is kept (./external.ts).
//
// A successful answer is kept for at most NAVIGATION_CACHE_MS from when it was
// asked for: in one store document per person that every isolate reads
// (sharedPath), with one entry per Organization, group and script it answers,
// and in the isolate that read or asked it, until the same moment. A refusal
// or a failure is kept only in the isolate that met it, for
// NAVIGATION_FAILURE_MS. The document names its person and is read only for
// them, so one person's navigation never answers another.
//
// The kept navigation is dropped with the person's access answer (a marker
// replaces the document, and the isolate that drops it forgets its copies):
// when they sign out or a session of theirs ends otherwise, when Core forgets
// them, and when a sign-in creates an Organization of theirs. An answer asked
// for before the drop is never kept after it: each document carries the epoch
// of the latest drop, and an answer is written only over the document it read
// before asking, or over one of the same epoch. A copy another isolate already
// holds may still answer there until it expires.

import { randomUUID } from 'node:crypto';
import { getStore } from '../datastore';
import { PORTAL_AUTH_PREFIX } from '../identity/constants';

/** How long an answer is reused, per person, Organization and group, from when it was asked for. */
export const NAVIGATION_CACHE_MS = 60_000;
/** How long a failed or invalid answer is not asked again (in the isolate that met it only). */
export const NAVIGATION_FAILURE_MS = 15_000;
/** How long a drop marker stays: longer than any answer asked for before it may take to arrive and be kept. */
const DROPPED_MS = 10 * 60_000;
/** Contexts (Organization, group, script) kept per person; the oldest go first. */
const ENTRY_LIMIT = 8;
/** A person's document stays far below the store's row limit (each answer's data is at most 64 KB). */
const DOC_LIMIT = 256 * 1024;
const CACHE_LIMIT = 1_000;
/** Room for another isolate's clock when an entry's expiry is read. */
const CLOCK_SKEW_MS = 5_000;
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/** Which navigation of a person: the page's Organization and group, and the script that draws it. */
export interface NavigationContext { organization_id: string | null; group_id: string | null; script_url: string }

interface SharedEntry extends NavigationContext { answer: unknown; expires_at: number }

/** A person's kept answers, or the marker of a drop. `epoch` changes with every drop; `delete_at` only cleans up. */
interface SharedNavigationDoc { user_id?: string; epoch?: string; entries?: SharedEntry[]; dropped_at?: number; delete_at: number }

type StoredDoc = (SharedNavigationDoc & { id: string }) | null;

/** What a page found kept for every isolate: the document as read (to write over it later) and a current answer. */
export interface SharedNavigationRead { doc: StoredDoc; answer: { value: unknown; expires: number } | null }

/** `language`: the person's interface language the answer named (AccessNavigation.language), or null. */
type LocalEntry = { expires: number; html: string | null; language: string | null };
const cache = new Map<string, LocalEntry>();
/** Drops in this isolate, as in ./external.ts: a growing counter, each person's latest, and the highest evicted. */
let dropCount = 0;
let evictedDrop = 0;
const drops = new Map<string, number>();

let testCollection = '';
const sharedPath = (userId: string) => `${PORTAL_AUTH_PREFIX}_navigation_answers${testCollection}/${userId}`;
const sameContext = (a: NavigationContext, b: NavigationContext) =>
  a.organization_id === b.organization_id && a.group_id === b.group_id && a.script_url === b.script_url;
const epochOf = (doc: StoredDoc | undefined): string => typeof doc?.epoch === 'string' ? doc.epoch : '';

/** This isolate's key for a person's navigation in a context. */
export function localNavigationKey(userId: string, context: NavigationContext): string {
  return JSON.stringify([userId, context.organization_id, context.group_id, context.script_url]);
}

/** Tests: a new collection and nothing kept in this isolate. */
export function _resetNavigationStoreForTests(): void {
  testCollection = `_test${Math.random().toString(36).slice(2, 10)}`;
  _newNavigationIsolateForTests();
}

/** Tests: this isolate starts over, as a new isolate would; answers kept for every isolate stay. */
export function _newNavigationIsolateForTests(): void {
  cache.clear();
  drops.clear();
  evictedDrop = dropCount;
}

/** Tests: where a person's navigation is kept for every isolate. */
export function _sharedNavigationPathForTests(userId: string): string {
  return sharedPath(userId);
}

/** A mark to tell later whether the person's navigation was dropped in this isolate meanwhile (navigationDroppedSince). */
export const navigationDropMark = (): number => dropCount;
export const navigationDroppedSince = (userId: string, mark: number): boolean => (drops.get(userId) ?? evictedDrop) > mark;

/** This isolate's copy, while it is current. */
export function localNavigation(key: string, now: number): LocalEntry | null {
  const hit = cache.get(key);
  return hit && hit.expires > now ? hit : null;
}

export function rememberLocalNavigation(key: string, html: string | null, expires: number, language: string | null = null): void {
  cache.delete(key);
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  cache.set(key, { expires, html, language });
}

/** Forget this isolate's copies of a person's navigation, and mark the drop for answers being asked meanwhile. */
export function forgetLocalNavigation(userId: string): void {
  const prefix = `${JSON.stringify([userId]).slice(0, -1)},`;
  for (const key of cache.keys()) if (key.startsWith(prefix)) cache.delete(key);
  dropCount += 1;
  drops.delete(userId);
  drops.set(userId, dropCount);
  if (drops.size > CACHE_LIMIT) {
    const [oldest, count] = drops.entries().next().value!;
    drops.delete(oldest);
    evictedDrop = Math.max(evictedDrop, count);
  }
}

/**
 * Drop a person's kept navigation, here and for every isolate (with their access answer, ./external.ts). Throws when
 * the store cannot record it.
 */
export async function forgetNavigation(userId: string): Promise<void> {
  forgetLocalNavigation(userId);
  if (!ID.test(userId)) return;
  const store = getStore(), path = sharedPath(userId);
  const now = Date.now();
  const marker: SharedNavigationDoc = { epoch: randomUUID(), dropped_at: now, delete_at: now + DROPPED_MS };
  if (await store.compareAndReplaceDoc(path, null, marker)) return;
  for (let attempt = 0; attempt < 8; attempt++) {
    const current = await store.getDoc(path);
    if (await store.compareAndReplaceDoc(path, current, marker)) return;
  }
  throw new Error('The navigation drop could not be stored; try again');
}

/** The person's kept document and its answer for a context while it is current. Throws when the store cannot be read. */
export async function readSharedNavigation(userId: string, context: NavigationContext, now: number): Promise<SharedNavigationRead> {
  const doc = await getStore().getDoc<SharedNavigationDoc>(sharedPath(userId));
  // Only a document that names this person answers them.
  const entries = doc?.user_id === userId && Array.isArray(doc.entries) ? doc.entries : [];
  const entry = entries.find(candidate => !!candidate && typeof candidate === 'object' && sameContext(candidate, context));
  const expires = entry?.expires_at;
  // An expiry further away than one answer's lifetime (and some clock difference between isolates) was not written by this code.
  const current = typeof expires === 'number' && expires > now && expires <= now + NAVIGATION_CACHE_MS + CLOCK_SKEW_MS;
  return { doc, answer: current ? { value: entry!.answer, expires: expires! } : null };
}

/**
 * Keep an answer for every isolate, over the document read before it was asked for (`before`), or over a later one of
 * the same epoch (another context's answer, never a drop). Returns false, keeping nothing, after a drop.
 */
export async function keepSharedNavigation(userId: string, context: NavigationContext, answer: unknown, expires: number, before: StoredDoc, now: number): Promise<boolean> {
  if (!ID.test(userId)) return false;
  const store = getStore(), path = sharedPath(userId);
  const epoch = epochOf(before);
  let current = before;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) {
      current = await store.getDoc<SharedNavigationDoc>(path);
      if (epochOf(current) !== epoch) return false;
    }
    const kept = current?.user_id === userId && Array.isArray(current.entries) ? current.entries : [];
    // This answer first, then the others that are still current, newest first.
    const entries = [{ ...context, answer, expires_at: expires }, ...kept.filter(entry =>
      !!entry && typeof entry === 'object' && typeof entry.expires_at === 'number' && entry.expires_at > now && !sameContext(entry, context))
      .sort((a, b) => b.expires_at - a.expires_at)]
      .slice(0, ENTRY_LIMIT);
    while (entries.length > 1 && JSON.stringify(entries).length > DOC_LIMIT) entries.pop();
    if (JSON.stringify(entries).length > DOC_LIMIT) return false;
    const next: SharedNavigationDoc = { user_id: userId, epoch, entries, delete_at: Math.max(...entries.map(entry => entry.expires_at)) };
    if (await store.compareAndReplaceDoc(path, current, next)) return true;
  }
  return false;
}
