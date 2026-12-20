// The render cache a site's next publication starts from: one file per site
// and version in the organization's private R2, named by a pointer document.
//
// The runner uploads the file beside the rest of its build, under
// `builds/<org>/tasks/`, which a storage lifecycle rule empties after seven
// days. When the build completes, the coordinator copies it inside R2 to
// `builds/<org>/render-caches/`, which no lifecycle rule covers, and removes
// the copy it replaces. So the latest file stays until the next publication,
// the branch's or site's deletion, or the revocation of the agent that wrote
// it, and storage does not grow with the number of publications.
//
// Everything here is best effort: a missing or damaged file costs a full
// build, never a publication. The next runner checks the file against the
// pointer's digest.

import { MAIN_VERSION_ID } from '@typeroll/shared';
import { getStore } from '../datastore';
import { buildStorage } from './storage';
import { renderCachePath, type CachePointerWriter, type RenderCachePointer } from './state';

const SHA256 = /^[a-f0-9]{64}$/;

/** The private object a pointer names: its lasting copy, or the build's own file (seven days). */
export function renderCacheObject(path: string, pointer: Pick<RenderCachePointer, 'key' | 'lease' | 'sha256' | 'kept'>): string {
  const [, org, , scope] = path.split('/');
  return pointer.kept ? `builds/${org}/render-caches/${scope}/${pointer.sha256}.json` : `builds/${org}/tasks/${pointer.key}/${pointer.lease}/render-cache.json`;
}

/**
 * Save the pointer of a completed build; a late older build never replaces a
 * newer one. Returns the pointer it replaced, if any. The store merges fields,
 * so those an earlier pointer may carry and this one lacks are cleared: an
 * engine's pointer must not inherit the agent that wrote the previous one.
 */
export async function saveCachePointer<T extends { created_at: number; writer?: CachePointerWriter; writer_agent_id?: string }>(path: string, pointer: T, clear: string[] = []): Promise<{ saved: boolean; replaced: T | null }> {
  const store = getStore();
  if (await store.createDocIfMissing(path, pointer)) return { saved: true, replaced: null };
  const cleared = Object.fromEntries(['writer', 'writer_agent_id', ...clear].map(field => [field, null]));
  const replaced = await store.compareAndUpdateDoc<T>(path, value => value.created_at <= pointer.created_at, { ...cleared, ...pointer });
  return { saved: Boolean(replaced), replaced };
}

/** Make `pointer` the baseline of its site and version, with a copy that does not expire. */
export async function saveRenderCache(path: string, pointer: RenderCachePointer): Promise<void> {
  const org = path.split('/')[1]!;
  const lasting = { ...pointer, kept: true };
  let kept = false;
  try {
    await buildStorage(org, async storage => {
      if (storage.account !== pointer.account) throw new Error('Build storage changed.');
      await storage.copy(renderCacheObject(path, pointer), renderCacheObject(path, lasting));
    });
    kept = true;
  } catch (error) { warn('render_cache_not_kept', org, error); }
  const { saved, replaced } = await saveCachePointer<RenderCachePointer>(path, { ...pointer, kept }, ['diagnostics']);
  // The file nothing names any more: the replaced pointer's, or this build's own when a newer build won.
  const current = saved ? null : await getStore().getDoc<RenderCachePointer>(path);
  const unused = saved ? replaced : kept ? lasting : null;
  const named = saved ? (kept ? lasting : null) : current;
  if (unused?.kept && !(named?.kept && named.sha256 === unused.sha256)) await removeKeptRenderCaches(org, [{ path, pointer: unused }]);
}

/** Delete the pointers' lasting copies, never the pointers. Returns the paths whose copy is gone (or was never made). Never throws. */
export async function removeKeptRenderCaches(org: string, entries: Array<{ path: string; pointer: RenderCachePointer }>): Promise<Set<string>> {
  const gone = new Set(entries.filter(entry => !entry.pointer.kept).map(entry => entry.path));
  const kept = entries.filter(entry => entry.pointer.kept && SHA256.test(entry.pointer.sha256));
  if (!kept.length) return gone;
  try {
    await buildStorage(org, async storage => {
      // A copy in storage the organization has left cannot be reached from here.
      const here = kept.filter(entry => entry.pointer.account === storage.account);
      const { failed } = await storage.remove(here.map(entry => renderCacheObject(entry.path, entry.pointer)));
      const left = new Set(failed.map(failure => failure.key));
      for (const entry of kept) if (!left.has(renderCacheObject(entry.path, entry.pointer))) gone.add(entry.path);
      if (failed.length) throw new Error(failed[0]!.code);
    });
  } catch (error) { warn('render_cache_not_removed', org, error); }
  return gone;
}

/** Forget the render caches of a deleted branch, or of a whole site. A pointer whose copy could not be removed stays, so the copy can still be found. Never throws. */
export async function forgetRenderCaches(org: string, siteId: string, versionId?: string): Promise<void> {
  const store = getStore();
  try {
    const entries = new Map<string, RenderCachePointer>();
    // Pointers from before Core 0.3.146 do not name their site; main's is found by its path.
    const path = renderCachePath({ org_id: org, site_id: siteId, version_id: versionId ?? MAIN_VERSION_ID });
    const own = await store.getDoc<RenderCachePointer>(path);
    if (own) entries.set(path, own);
    if (!versionId) {
      const collection = path.slice(0, path.lastIndexOf('/'));
      for (const pointer of await store.listDocs<RenderCachePointer>(collection, { filters: [{ field: 'site_id', op: '==', value: siteId }] })) entries.set(`${collection}/${pointer.id}`, pointer);
    }
    for (const path of await removeKeptRenderCaches(org, [...entries].map(([path, pointer]) => ({ path, pointer })))) await store.deleteDoc(path);
  } catch (error) { warn('render_cache_not_removed', org, error); }
}

function warn(event: string, org: string, error: unknown) {
  console.warn(JSON.stringify({ event, org_id: org, reason: error instanceof Error ? error.name : 'unknown' }));
}
