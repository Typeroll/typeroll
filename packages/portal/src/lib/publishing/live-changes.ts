// Marks what visitors see already among the changes a publication would carry.
//
// A record in a list that updates at once is on the live site as soon as it
// is saved, so it does not wait for the publication. What the publication
// still changes for it is the pages that keep their published list, search on
// the site, and what search engines read.

import { logSkipped } from '../runtime/error-log';
import { pageVisibilities, type VisibilityCtx } from '../page-visibility';
import { vstore } from '../version-store';

/** Changes one answer lists; the counts cover all of them. */
export const CHANGES_SHOWN = 50;

type Change = { kind: string; id: string; action?: string; already_live?: true };

/** `changes` may be longer than what is listed: pass all of them, so the count is right. */
export async function withLiveChanges<T extends { changes: Change[] }>(ctx: VisibilityCtx, impact: T): Promise<T & { already_live_total: number }> {
  if (!impact.changes?.length) return { ...impact, already_live_total: 0 };
  const live = new Map<string, 'shown' | 'hidden'>();
  try {
    if (impact.changes.some(change => change.kind === 'page')) {
      const [pages, types] = await Promise.all([vstore.pageSummaries(ctx.orgId, ctx.siteId, ctx.versionId), vstore.contentTypes(ctx.orgId, ctx.siteId, ctx.versionId)]);
      const changed = new Set(impact.changes.filter(change => change.kind === 'page').map(change => change.id));
      const answers = await pageVisibilities(ctx, pages.filter(page => changed.has(page.id)), types);
      for (const [id, seen] of answers ?? []) if (seen.live_on_save && seen.settled && ['visible', 'draft'].includes(seen.state) && !seen.waits_for_publication.some(place => place.kind === 'own_page' || place.id === 'lists')) live.set(id, seen.state === 'visible' ? 'shown' : 'hidden');
    }
  } catch (error) { logSkipped('live-changes/withLiveChanges', error); }
  const changes = impact.changes.map(change => change.kind === 'page' && live.get(change.id) === (change.action === 'removed' ? 'hidden' : 'shown') ? { ...change, already_live: true as const } : change);
  return { ...impact, changes: changes.slice(0, CHANGES_SHOWN), already_live_total: changes.filter(change => change.already_live).length };
}
