// Access decisions from an external access provider (./contract.ts).
//
// One provider call answers everything about a person: their Organizations,
// the groups they belong to and the capabilities they hold in each. A
// successful answer is kept for at most ACCESS_CACHE_MS from when it was
// asked for: in a store document every isolate reads (sharedPath), and in the
// isolate that read or asked it, until the same moment. A refusal or a
// failure is never kept, so it is asked again next time. A failure is never
// answered from Core's own members and roles: the request is refused with
// AccessProviderFailure (./errors.ts), which the middleware turns into a
// clear response.
//
// The kept answer is dropped from the store (a marker replaces it) and from
// the isolate that drops it when the person signs out, when Core forgets
// them, and when Core creates an Organization of theirs from a sign-in; an
// answer asked for before the drop is never kept after it, in the store or in
// any isolate. A drop names its reason: a session that ended (`session_ended`)
// does not change the person's access, so a sign-in that asked after it keeps
// its answer even when the drop is only moments older (see keepSignedInAccess). The store document is what other isolates go by: a copy another
// isolate already holds is not reached and may still answer there until it
// expires, at most ACCESS_CACHE_MS after it was asked for. A sign-in whose provider answer includes the
// person's access keeps that answer. Decisions that must hold at the time of
// a change (`fresh`, e.g. moving a Site to another access group) ask the
// provider again whatever is kept, and keep the new answer.

import { ACCOUNT_DELETED_AT_PROVIDER, providerNoLongerKnows } from './unlinked';
import { fallBack, logSkipped } from '../runtime/error-log';
import { joinOwn, RequestOwned } from '../runtime/request-owned';
import { randomUUID } from 'node:crypto';
import { isInterfaceLanguage, isOrganizationRole, paths, type MemberRole, type Organization, type Site } from '@typeroll/shared';
import { getStore } from '../datastore';
import { PORTAL_AUTH_PREFIX } from '../identity/constants';
import type { OrganizationChoice } from '../organization-session';
import type { ResolvedSiteMembership } from '../site-member-access';
import {
  ACCESS_PROVIDER_API, ACCESS_PROVIDER_VERSION,
  type AccessGroup, type AccessGroupLabel, type AccessInvitationRole, type AccessMember, type AccessProviderDescription, type AccessProviderMethods, type AccessResult, type PersonAccess,
} from './contract';
import { contentTypesFor } from '../site-content-access';
import { CREATE_GRANT, externalSiteGrant, internalSiteGrant, knownCapabilities } from './capabilities';
import { AccessProviderFailure } from './errors';
import { forgetLocalNavigation, forgetNavigation } from './navigation-store';
import { providerOrganizationName } from './organizations';
import { nameSiteGroups } from './site-group-naming';
import type { AccessDecisions, OrganizationPerson, OrganizationSiteGrant, SiteCreationDecision } from './index';

/** How long a person's access is reused. Providers may ask for at most a minute. */
export const ACCESS_CACHE_MS = 30_000;
/**
 * How long the marker of a dropped answer stays. An answer asked for before the drop is only kept when it arrived
 * within ACCESS_CACHE_MS and finds the store document as it was before it asked, so the marker must outlive that.
 */
const DROPPED_MS = 10 * 60_000;
const CACHE_LIMIT = 1_000;
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export interface KnownOrganization {
  id: string;
  name: string;
  role: MemberRole | null;
  groups: AccessGroup[];
  /** Where its people are managed, when the provider says (checked: `https:`). A group may name its own. */
  manage_url?: string | null;
}

interface Known { organizations: KnownOrganization[] }

type SiteDoc = Site & { id: string };

/**
 * Why a kept answer was dropped. `session_ended`: the person signed out, or a session of theirs ended otherwise, which
 * does not change their access. `forget` (Core forgets the person), `organization_created` (a sign-in created an
 * Organization of theirs) and `access_changed` (the provider reported a change, ./access-events.ts) may change it. A marker without a reason (an older Core) counts as one that may.
 */
export type AccessDropReason = 'session_ended' | 'forget' | 'organization_created' | 'access_changed';

/**
 * The kept answer every isolate reads, or the marker of a dropped one. Expiry is checked here; `delete_at` only cleans
 * up. A `session_ended` marker and a kept answer carry, as `access_dropped_at`, the time of the latest drop that may
 * have changed access among those they replaced (accessDropTime), so replacing that marker, however often, never
 * hides such a drop from a sign-in (keepSignedInAccess).
 */
interface SharedAccess {
  value?: Known; expires_at?: number;
  dropped?: string; dropped_at?: number; reason?: AccessDropReason; access_dropped_at?: number;
  delete_at: number;
}

const implementations = new WeakMap<AccessProviderMethods, AccessDecisions>();
const cache = new Map<string, { expires: number; value: Known }>();
/**
 * Questions being asked, each joined only by the request that started it (../runtime/request-owned.ts), with the
 * drop mark it was started at: a drop since then leaves it unjoined.
 */
const pending = new RequestOwned<string, { inflight: Promise<Known>; mark: number }>();
/**
 * Drops in this isolate, to tell whether a person's answer was dropped while it was being asked for (droppedSince):
 * a counter that only grows, the count at each person's latest drop, and for people evicted from that map (at
 * CACHE_LIMIT) the highest count evicted, which stands in for theirs. Nothing goes backwards, so an eviction can only
 * make an answer look dropped, never kept.
 */
let dropCount = 0;
let evictedDrop = 0;
const drops = new Map<string, number>();
const dropMark = (): number => dropCount;
const droppedSince = (userId: string, mark: number): boolean => (drops.get(userId) ?? evictedDrop) > mark;
/** A drop marker another isolate may have written within this much of an answer's start, by its clock, wins. */
const CLOCK_SKEW_MS = 5_000;
const peopleCache = new Map<string, { expires: number; value: OrganizationPerson[] }>();
/** The provider's description once it has answered, and the questions for it still being asked, each by its own request. */
let description: { service: AccessProviderMethods; value: AccessProviderDescription } | null = null;
const describing = new RequestOwned<AccessProviderMethods, Promise<AccessProviderDescription | null>>();
/** Grows when the kept description is forgotten, so a question asked before that does not bring it back. */
let descriptionEpoch = 0;

/** Tests: a new collection after each reset, so answers kept by an earlier test are not seen. */
let testCollection = '';
const sharedCollection = () => `${PORTAL_AUTH_PREFIX}_access_answers${testCollection}`;
const sharedPath = (userId: string) => `${sharedCollection()}/${userId}`;

/** Tests: this isolate starts over, as a new isolate would; answers kept for every isolate stay. */
export function _newIsolateForTests(): void {
  cache.clear();
  pending.clear();
  drops.clear();
  evictedDrop = dropCount;
}

/** Tests: where a person's answer is kept for every isolate. */
export function _sharedAccessPathForTests(userId: string): string {
  return sharedPath(userId);
}

/** Tests: forget every kept answer, in this isolate and shared. */
export function _resetExternalAccessForTests(): void {
  testCollection = `_test${Math.random().toString(36).slice(2, 10)}`;
  cache.clear();
  pending.clear();
  drops.clear();
  evictedDrop = dropCount;
  peopleCache.clear();
  description = null;
  describing.clear();
  descriptionEpoch += 1;
}

/**
 * Drop this person's kept access answer, here and for every isolate, so the provider is asked again: after an
 * Organization of theirs was created here (`organization_created`), when a session of theirs ends (`session_ended`),
 * and when Core forgets them (`forget`). Their kept shared navigation is dropped with it (./navigation-store.ts).
 * Throws when the store cannot record either.
 */
export async function forgetCachedAccess(userId: string, reason: AccessDropReason = 'forget'): Promise<void> {
  dropLocal(userId);
  if (!ID.test(userId)) {
    forgetLocalNavigation(userId);
    return;
  }
  const now = Date.now();
  const dropped = randomUUID();
  await Promise.all([
    replaceShared(userId, current => {
      if (reason !== 'session_ended') return { dropped, dropped_at: now, reason, delete_at: now + DROPPED_MS };
      // Keep the time of a drop that may have changed access, so this marker does not hide it.
      const accessDroppedAt = accessDropTime(current);
      return { dropped, dropped_at: now, reason, ...(accessDroppedAt !== null ? { access_dropped_at: accessDroppedAt } : {}), delete_at: now + DROPPED_MS };
    }),
    forgetNavigation(userId),
  ]);
}

/**
 * The provider reported that access in an Organization changed for everyone (./access-events.ts): drop the kept
 * answer of every person whose answer names it, and what this isolate keeps about its people. With `orgId` null
 * (the provider's Organization could not be matched to one here) every kept answer is dropped: asking again is
 * always right. Returns how many answers were dropped. A copy another isolate already holds may answer there
 * until it expires (ACCESS_CACHE_MS), as after any drop.
 */
export async function forgetOrganizationAccess(orgId: string | null): Promise<number> {
  for (const key of [...peopleCache.keys()]) if (orgId === null || key.startsWith(`[${JSON.stringify(orgId)},`)) peopleCache.delete(key);
  const names = (value: unknown) => orgId === null || (isKnown(value) && value.organizations.some(organization => organization.id === orgId));
  const people = new Set<string>([...cache].filter(([, kept]) => names(kept.value)).map(([userId]) => userId));
  for (const doc of await getStore().listDocs<SharedAccess>(sharedCollection())) if (doc.value !== undefined && names(doc.value)) people.add(doc.id);
  for (const userId of people) await forgetCachedAccess(userId, 'access_changed');
  return people.size;
}

/**
 * When the latest drop that may have changed access, recorded or carried by a document, happened: a marker of such a
 * drop is its own time; a `session_ended` marker or a kept answer carries the time of one it replaced. Null when
 * there is none, or it is older than any answer asked for before it can still be (DROPPED_MS).
 */
function accessDropTime(doc: SharedAccess | null | undefined, now = Date.now()): number | null {
  if (!doc) return null;
  const at = typeof doc.dropped_at === 'number' && doc.reason !== 'session_ended' ? doc.dropped_at : doc.access_dropped_at;
  return typeof at === 'number' && Number.isFinite(at) && at > now - DROPPED_MS ? at : null;
}

/** A kept answer written over `before`, carrying the time of a drop that may have changed access, so it is not lost. */
function answerDoc(value: Known, expires: number, before: SharedAccess | null | undefined): SharedAccess {
  const accessDroppedAt = accessDropTime(before);
  return { value, expires_at: expires, ...(accessDroppedAt !== null ? { access_dropped_at: accessDroppedAt } : {}), delete_at: expires };
}

/** What is kept for a person before a sign-in asks the provider (keptAccessBefore), so its answer replaces only that. */
export interface KeptAccess { mark: number; doc: (SharedAccess & { id: string }) | null; readable: boolean }

/** Read what is kept for the person, before their sign-in asks the provider. Never throws. */
export async function keptAccessBefore(userId: string): Promise<KeptAccess> {
  const mark = dropMark();
  if (!ID.test(userId)) return { mark, doc: null, readable: false };
  try {
    return { mark, doc: (await readShared(userId)).doc, readable: true };
  } catch (error) {
    logSkipped('external/keptAccessBefore/readShared', error);
    return { mark, doc: null, readable: false };
  }
}

/**
 * Keep the person's access as the provider answered it at their sign-in (AccessSignedIn.access), like an answer
 * to `access` asked for at `askedAt`, in place of what `before` found. Returns false, keeping nothing, when the
 * answer cannot be read or what is kept changed since `before` (a drop or a newer answer wins); the next question
 * then asks the provider. Throws when the store fails.
 */
export async function keepSignedInAccess(userId: string, access: unknown, askedAt: number, before: KeptAccess): Promise<boolean> {
  if (!ID.test(userId) || !before.readable) return false;
  let value: Known;
  try {
    value = { organizations: await knownOrganizations(access as PersonAccess) };
  } catch (error) {
    logSkipped('external/keepSignedInAccess/knownOrganizations', error);
    return false;
  }
  const expires = askedAt + ACCESS_CACHE_MS;
  if (droppedSince(userId, before.mark) || expires <= Date.now()) return false;
  // `before` is read while the provider answers, so it may already be a drop written after the sign-in asked: that
  // drop wins. One that may have changed access wins with some room for another isolate's clock. A session that
  // ended does not change access, so a sign-out moments before this sign-in asked does not discard its answer; one
  // written after the sign-in asked still wins.
  // `before` may also be a kept answer or a sign-out marker that replaced such a drop: it carries the drop's time.
  const accessDroppedAt = accessDropTime(before.doc);
  if (accessDroppedAt !== null && accessDroppedAt >= askedAt - CLOCK_SKEW_MS) return false;
  const droppedAt = before.doc?.dropped_at;
  if (typeof droppedAt === 'number' && droppedAt >= askedAt) return false;
  if (!await getStore().compareAndReplaceDoc(sharedPath(userId), before.doc, answerDoc(value, expires, before.doc))) return false;
  if (!droppedSince(userId, before.mark)) rememberLocal(userId, value, expires);
  return true;
}

function dropLocal(userId: string): void {
  cache.delete(userId);
  pending.delete(userId);
  dropCount += 1;
  drops.delete(userId);
  drops.set(userId, dropCount);
  if (drops.size > CACHE_LIMIT) {
    const [oldest, count] = drops.entries().next().value!;
    drops.delete(oldest);
    evictedDrop = Math.max(evictedDrop, count);
  }
}

function rememberLocal(userId: string, value: Known, expires: number): void {
  cache.delete(userId);
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  cache.set(userId, { expires, value });
}

/** The shared document as stored (for a later conditional write) and its answer while it is current. */
async function readShared(userId: string): Promise<{ doc: (SharedAccess & { id: string }) | null; answer: { value: Known; expires: number } | null }> {
  const doc = await getStore().getDoc<SharedAccess>(sharedPath(userId));
  const now = Date.now();
  const expires = doc?.expires_at;
  // An expiry further away than one answer's lifetime (and some clock difference between isolates) was not
  // written by this code: ignore it.
  const current = typeof expires === 'number' && expires > now && expires <= now + ACCESS_CACHE_MS + 5_000 && isKnown(doc?.value);
  return { doc, answer: current ? { value: doc!.value!, expires: expires! } : null };
}

/** Replace the shared document whatever it holds with what `next` makes of it (a drop marker). */
async function replaceShared(userId: string, next: (current: (SharedAccess & { id: string }) | null) => SharedAccess): Promise<void> {
  const store = getStore(), path = sharedPath(userId);
  if (await store.compareAndReplaceDoc(path, null, next(null))) return;
  for (let attempt = 0; attempt < 8; attempt++) {
    const current = await store.getDoc<SharedAccess>(path);
    if (await store.compareAndReplaceDoc(path, current, next(current))) return;
  }
  throw new Error('The access answer could not be stored; try again');
}

/** A kept answer still has the shape knownOrganizations gives. */
function isKnown(value: unknown): value is Known {
  const organizations = (value as Known | undefined)?.organizations;
  return Array.isArray(organizations) && organizations.every(organization =>
    !!organization && typeof organization.id === 'string' && ID.test(organization.id) && typeof organization.name === 'string'
    && (organization.role === null || isOrganizationRole(organization.role)) && Array.isArray(organization.groups)
    && organization.groups.every(group => !!group && typeof group.id === 'string' && typeof group.default === 'boolean'
      && typeof group.internal === 'boolean' && Array.isArray(group.capabilities)));
}

/**
 * The person's access: kept here, kept for every isolate, or asked of the provider (and then kept). Concurrent
 * questions of one request share one answer; another request asks itself until an answer is kept.
 */
function knownAccess(service: AccessProviderMethods, userId: string): Promise<Known> {
  const hit = cache.get(userId);
  if (hit && hit.expires > Date.now()) return Promise.resolve(hit.value);
  const joined = pending.get(userId);
  if (joined && !droppedSince(userId, joined.mark)) return joined.inflight;
  const mark = dropMark();
  let remove = (): void => undefined;
  const inflight = Promise.resolve().then(() => askAndKeep(service, userId)).finally(() => remove());
  remove = pending.set(userId, { inflight, mark });
  return inflight;
}

async function askAndKeep(service: AccessProviderMethods, userId: string, options: { fresh?: boolean } = {}): Promise<Known> {
  if (!ID.test(userId)) throw AccessProviderFailure.signInRequired();
  const mark = dropMark();
  let shared: Awaited<ReturnType<typeof readShared>> | null = null;
  try {
    shared = await readShared(userId);
  } catch (error) {
    // Only a missed shortcut: ask the provider, and keep its answer in this isolate only.
    console.warn(JSON.stringify({ event: 'access_answer_unreadable', error: error instanceof Error ? error.message.slice(0, 200) : 'unknown' }));
  }
  // `fresh` asks the provider whatever is kept, and keeps the new answer like any other.
  if (!options.fresh && shared?.answer) {
    if (!droppedSince(userId, mark)) rememberLocal(userId, shared.answer.value, shared.answer.expires);
    return shared.answer.value;
  }
  const askedAt = Date.now();
  const value = await load(service, userId);
  const expires = askedAt + ACCESS_CACHE_MS;
  // Dropped here while the provider answered: this answer may predate the drop, so it is used once and not kept.
  if (droppedSince(userId, mark) || expires <= Date.now()) return value;
  if (!shared) {
    // The store could not be read: keep it in this isolate only, as before the shared answer existed.
    rememberLocal(userId, value, expires);
    return value;
  }
  // Kept, for every isolate and then here, only where nothing changed since it was asked for, so it never
  // replaces a drop or a newer answer, also one written by another isolate meanwhile. Otherwise it answers this
  // question only. Failing to keep it only costs a question later.
  let kept = false;
  try {
    kept = await getStore().compareAndReplaceDoc(sharedPath(userId), shared.doc, answerDoc(value, expires, shared.doc));
  } catch (error) {
    console.warn(JSON.stringify({ event: 'access_answer_not_kept', error: error instanceof Error ? error.message.slice(0, 200) : 'unknown' }));
  }
  if (kept && !droppedSince(userId, mark)) rememberLocal(userId, value, expires);
  return value;
}

/**
 * The person's role and groups in one Organization as the provider answers them, or null when it names no such
 * Organization (or the Organization does not exist here). `fresh` asks the provider again instead of reusing a
 * cached answer, and keeps the new one: decisions that must hold at the time of the change (moving a Site to
 * another access group) use it. A failure throws AccessProviderFailure, like every access question.
 */
export async function providerOrganization(service: AccessProviderMethods, userId: string, orgId: string, options: { fresh?: boolean } = {}): Promise<KnownOrganization | null> {
  const value = options.fresh ? await askAndKeep(service, userId, { fresh: true }) : await knownAccess(service, userId);
  return value.organizations.find(organization => organization.id === orgId) ?? null;
}

/** A management address Typeroll links to: `https:` only, so a provider's answer never becomes a `javascript:` or other non-web link. */
function safeManageUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !/^https:\/\//i.test(value)) return null;
  try { return new URL(value).protocol === 'https:' ? value : null; } catch { return null; }
}

/** `manage_url` of an Organization or group as it is kept: left out unless it is an address Core may link to. */
function manageUrlField(value: unknown): { manage_url?: string } {
  const url = safeManageUrl(value);
  return url ? { manage_url: url } : {};
}

/**
 * Where the people of an Organization, or of a Site's group in it, are managed: the group's address, else the
 * Organization's; null when the provider names neither or cannot answer (the general address applies).
 */
export async function organizationManageUrl(service: AccessProviderMethods, userId: string, orgId: string, site?: Pick<Site, 'access_group'> | null): Promise<string | null> {
  const organization = await providerOrganization(service, userId, orgId).catch(fallBack('external/organizationManageUrl/providerOrganization', null));
  if (!organization) return null;
  return safeManageUrl(site ? groupOf(organization, site)?.manage_url : null) ?? safeManageUrl(organization.manage_url);
}

/** The roles of `describe().invitations`, with only the known fields; null (not supported) when none can be read. */
function invitationRoles(value: unknown): AccessInvitationRole[] | null {
  const given = (value as { roles?: unknown } | null | undefined)?.roles;
  if (!Array.isArray(given)) return null;
  const roles: AccessInvitationRole[] = [];
  for (const role of given as Array<Partial<AccessInvitationRole> | null>) {
    if (!role || typeof role.id !== 'string' || !ID.test(role.id) || roles.some(known => known.id === role.id)
      || typeof role.name !== 'string' || !role.name.trim() || typeof role.internal !== 'boolean') continue;
    roles.push({
      id: role.id, name: role.name.trim().slice(0, 80), internal: role.internal,
      ...(typeof role.description === 'string' && role.description.trim() ? { description: role.description.trim().slice(0, 300) } : {}),
      ...(role.content_limited === true ? { content_limited: true } : {}),
      ...roleTranslations(role.translations),
    });
  }
  return roles.length ? roles : null;
}

/** A role's words in other interface languages: known language codes and bounded text only. */
function roleTranslations(value: unknown): Pick<AccessInvitationRole, 'translations'> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const translations: NonNullable<AccessInvitationRole['translations']> = {};
  for (const [language, words] of Object.entries(value as Record<string, { name?: unknown; description?: unknown } | null>)) {
    if (!isInterfaceLanguage(language) || !words || typeof words !== 'object') continue;
    const name = typeof words.name === 'string' && words.name.trim() ? words.name.trim().slice(0, 80) : null;
    const description = typeof words.description === 'string' && words.description.trim() ? words.description.trim().slice(0, 300) : null;
    if (name || description) translations[language] = { ...(name ? { name } : {}), ...(description ? { description } : {}) };
  }
  return Object.keys(translations).length ? { translations } : {};
}

/** A provider's word for an access group as Core shows it, or null when it is not two usable words. */
function groupLabel(given: unknown): AccessGroupLabel | null {
  if (!given || typeof given !== 'object') return null;
  const word = (value: unknown): string | null => {
    const text = typeof value === 'string' ? value.trim() : '';
    return text && text.length <= 40 && !/[\x00-\x1f\x7f<>]/.test(text) ? text : null;
  };
  const singular = word((given as Partial<AccessGroupLabel>).singular);
  const plural = word((given as Partial<AccessGroupLabel>).plural);
  return singular && plural ? { singular, plural } : null;
}

function checkedDescription({ invitations, group_label, ...value }: AccessProviderDescription): AccessProviderDescription {
  const roles = invitationRoles(invitations);
  const label = groupLabel(group_label);
  return { ...value, manage_url: safeManageUrl(value.manage_url), ...(roles ? { invitations: { roles } } : {}), ...(label ? { group_label: label } : {}) };
}

/**
 * The provider's name and management address for notices, or null when it does not say. A successful answer
 * is kept for the isolate once it has arrived; until then each request asks itself, once. A failure is asked
 * again next time. `manage_url` is checked here, once, for every
 * page and response that links to it: anything but an `https:` address reads as null. So are the roles people
 * can be invited with.
 */
export function externalAccessDescription(service: AccessProviderMethods): Promise<AccessProviderDescription | null> {
  if (description?.service === service) return Promise.resolve(description.value);
  const epoch = descriptionEpoch;
  return joinOwn(describing, service, () => Promise.resolve().then(() => service.describe()).then(result =>
    result?.ok === true && result.value?.api === ACCESS_PROVIDER_API && result.value.version === ACCESS_PROVIDER_VERSION
      ? checkedDescription(result.value) : null)
    .catch(fallBack('external/externalAccessDescription/then', null))
    .then(value => {
      if (value !== null && epoch === descriptionEpoch) description = { service, value };
      return value;
    }));
}

export function externalAccess(service: AccessProviderMethods): AccessDecisions {
  let implementation = implementations.get(service);
  if (!implementation) {
    implementation = createExternalAccess(service);
    implementations.set(service, implementation);
  }
  return implementation;
}

function createExternalAccess(service: AccessProviderMethods): AccessDecisions {
  const known = (userId: string): Promise<Known> => knownAccess(service, userId);
  const organizationOf = async (userId: string, orgId: string) =>
    (await known(userId)).organizations.find(organization => organization.id === orgId) ?? null;

  return {
    kind: 'external',
    managesMembership: false,
    organizations: async ({ userId }) => (await known(userId)).organizations
      .filter((organization): organization is KnownOrganization & { role: MemberRole } => organization.role !== null)
      .map(organization => ({ id: organization.id, name: organization.name, role: organization.role }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    organization: async (userId, orgId) => {
      const organization = await organizationOf(userId, orgId);
      return organization?.role ? { id: organization.id, name: organization.name, role: organization.role } as OrganizationChoice : null;
    },
    organizationRole: async (userId, orgId) => (await organizationOf(userId, orgId))?.role ?? null,
    organizationAccess: async (orgId, userId) => {
      const role = (await organizationOf(userId, orgId))?.role ?? undefined;
      // Organization-wide authority belongs to the Organization's owners and administrators.
      return { permission: role === 'owner' || role === 'admin' ? 'admin' : 'read', ...(role ? { role } : {}) };
    },
    organizationSite: async (userId, orgId, site) => {
      const organization = await organizationOf(userId, orgId);
      const group = organization ? groupOf(organization, site) : null;
      if (!organization || !group?.internal) return null;
      const found = internalSiteGrant(group.capabilities);
      if (!found) return null;
      const { content_limited, ...grant } = found;
      return { ...grant, ...(content_limited ? { content_types: await contentTypesFor(orgId, site.id, userId) ?? [] } : {}), ...(organization.role ? { role: organization.role } : {}) } satisfies OrganizationSiteGrant;
    },
    visibleOrganizationSites: async (userId, orgId, sites) => {
      const organization = await organizationOf(userId, orgId);
      if (!organization) return [];
      // Sites that name no group get the default group's id written on them (./site-group-naming.ts).
      await nameSiteGroups(orgId, organization.groups.find(group => group.default)?.id ?? null, sites);
      return sites.filter(site => {
        const group = groupOf(organization, site);
        return group?.internal === true && internalSiteGrant(group.capabilities) !== null;
      });
    },
    memberSites: async userId => {
      const out: ResolvedSiteMembership[] = [];
      const organizations = (await known(userId)).organizations
        .filter(organization => organization.groups.some(group => !group.internal && externalSiteGrant(group.capabilities)));
      // Each Organization's Sites live in its own store object: list a few at a time, not one after another.
      const sites: Array<Array<Site & { id: string }>> = [];
      for (let offset = 0; offset < organizations.length; offset += 8) {
        sites.push(...await Promise.all(organizations.slice(offset, offset + 8).map(organization => getStore().listDocs<Site>(paths.sites(organization.id)))));
      }
      organizations.forEach((organization, index) => {
        for (const site of sites[index]!) {
          const membership = externalMembership(userId, organization, site);
          if (membership) out.push(membership);
        }
      });
      for (const { grant, ownerOrgId, siteId } of out) if (grant.content_types) grant.content_types = await contentTypesFor(ownerOrgId, siteId, userId) ?? [];
      return out.sort((a, b) => (a.site.name ?? a.siteId).localeCompare(b.site.name ?? b.siteId) || a.ownerOrgId.localeCompare(b.ownerOrgId));
    },
    memberSite: async (userId, siteId, ownerOrgId) => {
      if (!ID.test(siteId)) return null;
      const organizations = (await known(userId)).organizations
        .filter(organization => (ownerOrgId === undefined || organization.id === ownerOrgId)
          && organization.groups.some(group => !group.internal))
        .sort((a, b) => a.id.localeCompare(b.id));
      for (const organization of organizations) {
        const site = await getStore().getDoc<Site>(paths.site(organization.id, siteId));
        const membership = site ? externalMembership(userId, organization, { ...site, id: siteId }) : null;
        if (membership?.grant.content_types) membership.grant.content_types = await contentTypesFor(organization.id, siteId, userId) ?? [];
        if (membership) return membership;
      }
      return null;
    },
    siteCreation: async (userId, orgId): Promise<SiteCreationDecision> => {
      // An Organization API key was created by an administrator for the whole Organization.
      if (userId === null) return { allowed: true, group: null };
      const organization = await organizationOf(userId, orgId);
      const groups = organization?.role
        ? organization.groups.filter(group => group.internal && group.capabilities.includes(CREATE_GRANT))
        : [];
      const group = groups.find(candidate => candidate.default) ?? groups[0];
      if (!group) {
        return { allowed: false, status: 403, code: 'site_create_not_allowed', message: 'You may not create Sites in this Organization. Ask an owner to give you that permission.' };
      }
      return { allowed: true, group: group.id };
    },
    organizationPeople: async (orgId, options = {}) => {
      // `group` '' is the Organization's default group (a Site without access_group).
      if (!ID.test(orgId) || (options.group && !ID.test(options.group))) return [];
      const acting = options.actingUserId && ID.test(options.actingUserId) ? options.actingUserId : undefined;
      // An answer read with one person's authority is theirs; without one it is shared.
      const key = JSON.stringify([orgId, options.group ?? null, acting ?? null]);
      const hit = peopleCache.get(key);
      if (hit && hit.expires > Date.now()) return hit.value;
      const value = await people(service, orgId, options.group, acting);
      if (peopleCache.size >= CACHE_LIMIT) peopleCache.delete(peopleCache.keys().next().value!);
      peopleCache.set(key, { expires: Date.now() + ACCESS_CACHE_MS, value });
      return value;
    },
    defaultGroup: async (userId, orgId) => (await organizationOf(userId, orgId))?.groups.find(group => group.default)?.id ?? null,
    forget: async userId => {
      if (!ID.test(userId)) return;
      let result: AccessResult<{ forgotten: boolean }>;
      try {
        result = await service.forget({ user_id: userId });
      } catch (error) {
        console.error(JSON.stringify({ event: 'access_provider_unreachable', error: error instanceof Error ? error.message.slice(0, 300) : 'unknown' }));
        throw AccessProviderFailure.unavailable();
      }
      if (result?.ok !== true) {
        console.error(JSON.stringify({ event: 'access_provider_refused', code: result?.ok === false ? String(result.error?.code).slice(0, 80) : 'invalid_response' }));
        throw AccessProviderFailure.unavailable();
      }
      peopleCache.clear();
      await forgetCachedAccess(userId, 'forget');
    },
  };
}

/**
 * The provider's people of an Organization, joined to accounts in this deployment. Email addresses come from
 * Core's own accounts, never from the provider, and only for an active account with a confirmed address; people
 * who never signed in here are left out. A failure throws, like an access question.
 */
async function people(service: AccessProviderMethods, orgId: string, group: string | undefined, acting: string | undefined): Promise<OrganizationPerson[]> {
  let result: AccessResult<{ members: AccessMember[] }>;
  try {
    result = await service.members({
      organization_id: orgId,
      ...(group ? { group_id: group } : group === '' ? { default_group: true } : {}),
      ...(acting ? { acting_user_id: acting } : {}),
    });
  } catch (error) {
    console.error(JSON.stringify({ event: 'access_provider_unreachable', error: error instanceof Error ? error.message.slice(0, 300) : 'unknown' }));
    throw AccessProviderFailure.unavailable();
  }
  if (result?.ok !== true || !Array.isArray(result.value?.members)) {
    console.error(JSON.stringify({ event: 'access_provider_refused', code: result?.ok === false ? String(result.error?.code).slice(0, 80) : 'invalid_response' }));
    throw AccessProviderFailure.unavailable();
  }
  const seen = new Set<string>();
  const entries = result.value.members.filter(member => member && typeof member.user_id === 'string' && ID.test(member.user_id)
    && !seen.has(member.user_id) && seen.add(member.user_id));
  const accounts = await Promise.all(entries.map(member =>
    getStore().getDoc<{ email?: unknown; name?: unknown; emailVerified?: unknown; disabled?: unknown }>(`${PORTAL_AUTH_PREFIX}_user/${member.user_id}`)));
  const out: OrganizationPerson[] = [];
  entries.forEach((member, index) => {
    const account = accounts[index];
    if (!account || account.disabled === true) return;
    const role = isOrganizationRole(member.role) ? member.role : null;
    // Without a group the question is who has a role in the Organization itself.
    if (group === undefined && role === null) return;
    const name = typeof member.name === 'string' && member.name.trim() ? member.name.trim().slice(0, 200)
      : typeof account.name === 'string' && account.name ? account.name : null;
    const email = account.emailVerified === true && typeof account.email === 'string' && account.email.includes('@') ? account.email : null;
    const entry: OrganizationPerson = { user_id: member.user_id!, email, display_name: name, role, joined_at: null };
    if (group !== undefined) {
      const internal = member.group?.internal === true;
      // As for access: `create` and `admin` are for people who work for the Organization.
      const capabilities = knownCapabilities(member.group?.capabilities)
        .filter(capability => internal || (capability !== CREATE_GRANT && capability !== 'typeroll.site.admin'));
      entry.group = { internal, capabilities };
    }
    out.push(entry);
  });
  return out;
}

/** The group a Site belongs to for this person: its own, or the Organization's default. */
function groupOf(organization: KnownOrganization, site: Pick<Site, 'access_group'>): AccessGroup | null {
  const id = typeof site.access_group === 'string' && site.access_group ? site.access_group : null;
  return organization.groups.find(group => id ? group.id === id : group.default) ?? null;
}

/** An external member's Site, shaped like a site membership (Core keeps no record of it). */
function externalMembership(userId: string, organization: KnownOrganization, site: SiteDoc): ResolvedSiteMembership | null {
  const group = groupOf(organization, site);
  if (!group || group.internal) return null;
  const grant = externalSiteGrant(group.capabilities);
  if (!grant) return null;
  return {
    ownerOrgId: organization.id, siteId: site.id, site,
    member: {
      id: userId, user_id: userId, site_id: site.id, owner_org_id: organization.id, email: '',
      role: grant.role, capabilities: grant.capabilities, added_at: '', added_by: 'access_provider', schema_version: 1,
    },
    // Limited: the caller fills in which types, from the Site (contentTypesFor).
    grant: { role: grant.role, capabilities: grant.capabilities, ...(grant.content_limited ? { content_types: [] } : {}) },
    permission: grant.permission,
    design: grant.design,
  };
}

/** One line for a provider call that took a second or more, so slow sign-ins can be traced to the provider or not. */
export function logSlowAccessProviderCall(method: 'access' | 'signed_in', started: number, now = Date.now()): void {
  const ms = now - started;
  if (ms >= 1_000) console.warn(JSON.stringify({ event: 'access_provider_slow', method, ms }));
}

async function load(service: AccessProviderMethods, userId: string): Promise<Known> {
  if (!ID.test(userId)) throw AccessProviderFailure.signInRequired();
  let result: AccessResult<PersonAccess>;
  const started = Date.now();
  try {
    result = await service.access({ user_id: userId });
    logSlowAccessProviderCall('access', started);
  } catch (error) {
    console.error(JSON.stringify({ event: 'access_provider_unreachable', error: error instanceof Error ? error.message.slice(0, 300) : 'unknown' }));
    throw AccessProviderFailure.unavailable();
  }
  if (result?.ok !== true) {
    const code = result?.ok === false ? result.error?.code : 'invalid_response';
    console.error(JSON.stringify({ event: 'access_provider_refused', code: typeof code === 'string' ? code.slice(0, 80) : 'unknown' }));
    // The provider no longer knows the person: their devices end, or their account when it says the account is gone (./unlinked.ts).
    if (code === 'sign_in_required' || code === ACCOUNT_DELETED_AT_PROVIDER) {
      await providerNoLongerKnows(userId, code === ACCOUNT_DELETED_AT_PROVIDER ? ACCOUNT_DELETED_AT_PROVIDER : 'sign_in_required');
      throw AccessProviderFailure.signInRequired();
    }
    throw AccessProviderFailure.unavailable();
  }
  return { organizations: await knownOrganizations(result.value) };
}

/**
 * The provider's answer, checked and limited to Organizations this
 * deployment has. Malformed entries are dropped; a malformed answer as a
 * whole is a failure.
 */
async function knownOrganizations(access: PersonAccess): Promise<KnownOrganization[]> {
  if (!access || !Array.isArray(access.organizations)) throw AccessProviderFailure.unavailable();
  const candidates: KnownOrganization[] = [];
  const seen = new Set<string>();
  for (const entry of access.organizations) {
    if (!entry || typeof entry.id !== 'string' || !ID.test(entry.id) || seen.has(entry.id) || !Array.isArray(entry.groups)) continue;
    seen.add(entry.id);
    const groups: AccessGroup[] = [];
    let hasDefault = false;
    for (const group of entry.groups) {
      if (!group || typeof group.id !== 'string' || !ID.test(group.id) || groups.some(known => known.id === group.id)) continue;
      const internal = group.internal === true;
      // `create` and `admin` are for people who work for the Organization.
      const capabilities = knownCapabilities(group.capabilities)
        .filter(capability => internal || (capability !== CREATE_GRANT && capability !== 'typeroll.site.admin'));
      const isDefault: boolean = group.default === true && !hasDefault;
      hasDefault ||= isDefault;
      groups.push({ id: group.id, name: typeof group.name === 'string' ? group.name : group.id, default: isDefault, internal, capabilities, ...manageUrlField(group.manage_url) });
    }
    candidates.push({
      id: entry.id,
      name: typeof entry.name === 'string' && entry.name ? entry.name : entry.id,
      role: isOrganizationRole(entry.role) ? entry.role : null,
      groups,
      ...manageUrlField(entry.manage_url),
    });
  }
  // Only Organizations that exist here: the provider may know Organizations that never used this deployment.
  const existing = await Promise.all(candidates.map(candidate => getStore().getDoc<Organization>(paths.org(candidate.id))));
  await Promise.all(candidates.map((candidate, index) => followName(candidate, existing[index] ?? null)));
  return candidates.filter((_, index) => existing[index] !== null);
}

/**
 * The stored Organization takes the provider's name for it. Pages show the provider's; mail, the API and site
 * transfers read the stored one. Nothing else of the Organization changes. A name Core cannot store is left, and
 * a failure only costs the rename until the next answer.
 */
async function followName(candidate: KnownOrganization, stored: Organization | null): Promise<void> {
  const name = providerOrganizationName(candidate.name);
  if (!stored || !name || name === candidate.id || name === stored.name) return;
  try {
    await getStore().updateDoc(paths.org(candidate.id), { name });
    console.info(JSON.stringify({ event: 'access_provider_organization_renamed', organization_id: candidate.id }));
  } catch (error) {
    console.warn(JSON.stringify({ event: 'access_provider_organization_rename_failed', organization_id: candidate.id, error: error instanceof Error ? error.message.slice(0, 200) : 'unknown' }));
  }
}
