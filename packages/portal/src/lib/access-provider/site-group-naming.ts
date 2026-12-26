// Writing the access group on Sites that name none.
//
// A Site without `access_group` lies in its Organization's default group, as
// the access provider names it. That keeps working, but it leaves the Site's
// group to an answer outside the Site: under a provider whose groups are a
// level people see and choose (a workspace), every Site should say itself
// which one it is in. So when a person's access answer names the default
// group, the Sites that follow it get its id written on them: the group they
// are in already, so nobody gains or loses access by it.
//
// - Only with a provider deciding access (the caller is its decisions).
// - Only the default group of that person's own answer from the provider;
//   without one nothing is written and such Sites keep following the default
//   (fail closed: a Site is never put in a group somebody guessed).
// - A Site is read again and replaced only as it was read: one that got a
//   group meanwhile is left alone.
// - Each write carries an entry in the Site's access history
//   (`access_group_moved`, from null, actor `system`).
// - At most BATCH Sites per run and one run per Organization at a time; the
//   next page view continues. It runs after the response where the runtime
//   can, and a failure only leaves the Sites as they were.

import { paths, type Site } from '@typeroll/shared';
import { getStore } from '../datastore';
import { logWarning } from '../runtime/error-log';
import { finishAfterResponse } from '../runtime/background-tasks';
import { siteAccessAuditEffect } from '../site-members';

const BATCH = 25;
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
export const GROUP_NAMED_REASON = 'The Site named no access group and followed the default one; that group is now written on the Site.';

const running = new Set<string>();

const unnamed = (site: Pick<Site, 'access_group'>): boolean => !(typeof site.access_group === 'string' && site.access_group);

/** Write `groupId` on the Sites of `siteIds` that still name no group. Returns how many were written. */
export async function writeSiteGroups(orgId: string, groupId: string, siteIds: string[], now: () => number = Date.now): Promise<number> {
  if (!ID.test(groupId)) return 0;
  const store = getStore();
  let written = 0;
  for (const siteId of siteIds.slice(0, BATCH)) {
    const path = paths.site(orgId, siteId);
    const latest = await store.getDoc<Site>(path);
    if (!latest || !unnamed(latest)) continue;
    const { id: _id, ...data } = latest as Site & { id?: string };
    void _id;
    const audit = siteAccessAuditEffect({ orgId, siteId }, {
      action: 'access_group_moved', actor: { kind: 'system', id: 'access-provider' }, via: 'api', target_user_id: null, target_email: null,
      from_group: null, to_group: groupId, reason: GROUP_NAMED_REASON,
    }, now());
    if (await store.compareAndReplaceDoc(path, latest, { ...data, access_group: groupId }, [audit])) written += 1;
  }
  if (written) console.info(JSON.stringify({ event: 'site_access_group_named', org_id: orgId, to_group: groupId, sites: written }));
  return written;
}

/**
 * Start writing the default group on the Sites of `sites` that name none (see above). `defaultGroupId` is the
 * default group of the asking person's access answer, or null: then nothing happens. Never throws.
 */
export async function nameSiteGroups(orgId: string, defaultGroupId: string | null, sites: Array<Pick<Site, 'access_group'> & { id: string }>): Promise<void> {
  if (!defaultGroupId || running.has(orgId)) return;
  const ids = sites.filter(unnamed).map(site => site.id);
  if (!ids.length) return;
  running.add(orgId);
  const task = writeSiteGroups(orgId, defaultGroupId, ids)
    .catch(error => { logWarning('site_group_naming_failed', error, { consequence: 'the Sites keep following the default access group' }); })
    .finally(() => { running.delete(orgId); });
  await finishAfterResponse(task);
}

/** Tests: forget which Organizations have a run in flight. */
export function _resetSiteGroupNamingForTests(): void {
  running.clear();
}
