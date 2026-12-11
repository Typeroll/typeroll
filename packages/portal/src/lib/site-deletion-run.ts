// Delete a site in one step from the portal (Site settings › Advanced ›
// Delete this site): one dialog, one confirmation by typing the site name.
//
// The API and MCP keep their two steps (lib/site-deletion.ts): an agent reads
// the inventory, shows it to the owner and confirms its digest, which is what
// stops an agent from deleting the wrong site. In the portal the owner is
// looking at the site's own settings page and types its name, so this route
// runs the steps an agent would run, in order, with the same library calls:
//
//   1. refuse what one step cannot resolve: a custom domain still served, live
//      shares with other organizations, a datastore that cannot enumerate, a
//      hosting service out of reach. Nothing is changed then, not even the
//      archived state;
//   2. archive the site if it is active (a stopped run leaves it archived,
//      which is reversible);
//   3. purge its media, one batch per call, retrying records whose objects
//      could not be removed a bounded number of times before reporting them;
//   4. read the inventory and confirm exactly that inventory's digest to
//      deleteSite, which continues through its own resumable work (Pages
//      project, documents) answering 202 while there is more.
//
// Every call does a bounded amount of work and answers 202 with `next` while
// there is more; the page script sends `next` back until 200. Everything done
// so far is recorded on the site (archived, media gone, `lifecycle.deletion`),
// so a stopped or failed run is resumed by starting the action again.

import { SITE_TRANSFER_FROZEN_MESSAGE, isArchivedSite, paths, siteTransferFrozen } from '@typeroll/shared';
import type { Site } from '@typeroll/shared';
import { getStore } from './datastore';
import { purgeSiteMedia, SITE_MEDIA_PURGE_BATCH, validPurgeCursor } from './media-deletion';
import { changeSiteLifecycle } from './site-lifecycle';
import { deleteSite, siteDeletionInventory, type SiteDeletionBlocker, type SiteDeletionInventory } from './site-deletion';

/** Calls that may retry one media batch whose objects could not all be removed. */
export const MEDIA_PURGE_ATTEMPTS = 3;

/** Blockers the one-step deletion resolves itself; every other one stops it before anything changes. */
const RESOLVED_IN_ONE_STEP = new Set<SiteDeletionBlocker['code']>(['not_archived', 'media_present']);

const confirmPath = (siteId: string) => `/api/v1/sites/${siteId}/deletion`;

/** The name the owner must type: the site's name, or its id when it has none. */
export function deletionConfirmationName(site: Pick<Site, 'name'> & { id: string }): string {
  return (typeof site.name === 'string' && site.name.trim()) || site.id;
}

/** Blockers that stop the one-step deletion, with how to fix each. */
export function oneStepBlockers(inventory: Pick<SiteDeletionInventory, 'blockers' | 'status'>): SiteDeletionBlocker[] {
  if (inventory.status === 'in_progress') return [];
  return inventory.blockers.filter(blocker => !RESOLVED_IN_ONE_STEP.has(blocker.code)).map(blocker => ({ ...blocker, message: PORTAL_BLOCKER_MESSAGES[blocker.code] ?? blocker.message }));
}

const PORTAL_BLOCKER_MESSAGES: Partial<Record<SiteDeletionBlocker['code'], string>> = {
  domain_serving: 'A custom domain still serves this site. Move or remove it under Site settings › Publishing first, so the domain does not keep answering with nothing behind it. If the domain has already moved to another site or host, choose Release this domain there; Typeroll checks first that this site no longer serves it.',
  shared_with_other_orgs: 'The site is shared with another organization. Revoke the share under Site settings › Access & AI › Sharing first.',
};

/** What the dialog shows before the owner confirms: the inventory in a person's terms. */
export interface SiteDeletionSummary {
  site: string;
  name: string;
  status: SiteDeletionInventory['status'];
  archived: boolean;
  media_records: number;
  pages: number;
  versions: number;
  forms: number;
  submissions: number;
  documents: number;
  api_keys: number;
  removed: Array<{ kind: string; name?: string; message: string }>;
  untouched: Array<{ kind: string; name?: string; message: string }>;
  blockers: SiteDeletionBlocker[];
}

function sumCollections(inventory: SiteDeletionInventory, key: string): number {
  return Object.values(inventory.documents.versions).reduce((total, version) => total + (version.collections[key] ?? 0), 0);
}

export function siteDeletionSummary(site: Site & { id: string }, inventory: SiteDeletionInventory): SiteDeletionSummary {
  return {
    site: site.id,
    name: deletionConfirmationName(site),
    status: inventory.status,
    archived: isArchivedSite(site),
    media_records: inventory.documents.collections.media ?? 0,
    pages: sumCollections(inventory, 'pages'),
    versions: Object.keys(inventory.documents.versions).length,
    forms: inventory.documents.collections.forms ?? 0,
    submissions: inventory.documents.collections.submissions ?? 0,
    documents: inventory.documents.total,
    api_keys: inventory.api_keys_to_revoke.length,
    removed: inventory.also_removed,
    untouched: inventory.untouched,
    blockers: oneStepBlockers(inventory),
  };
}

export interface SiteDeletionStepInput {
  orgId: string;
  site: Site & { id: string };
  userId: string;
  body: unknown;
}

export interface SiteDeletionStepOutcome {
  status: number;
  body: Record<string, unknown>;
}

interface PurgeCursor { after: string | null; attempt: number }

function readCursor(value: unknown): PurgeCursor | null {
  if (!value || typeof value !== 'object') return { after: null, attempt: 0 };
  const { after, attempt } = value as { after?: unknown; attempt?: unknown };
  if (after !== undefined && after !== null && !validPurgeCursor(after)) return null;
  const tries = typeof attempt === 'number' && Number.isInteger(attempt) && attempt >= 0 ? Math.min(attempt, MEDIA_PURGE_ATTEMPTS) : 0;
  return { after: (after as string | null | undefined) ?? null, attempt: tries };
}

const inProgress = (site: string, step: string, message: string, extra: Record<string, unknown> = {}): SiteDeletionStepOutcome =>
  ({ status: 202, body: { status: 'in_progress', site, step, message, ...extra } });

/**
 * One bounded step of deleting `site` for its organization owner. Owner
 * authority is the caller's. `body` is `{ confirm_name, reason?, next? }`:
 * `next` is what the previous 202 answered.
 */
export async function runSiteDeletionStep(input: SiteDeletionStepInput): Promise<SiteDeletionStepOutcome> {
  const { orgId, userId } = input;
  let site = input.site;
  const body = input.body && typeof input.body === 'object' && !Array.isArray(input.body) ? input.body as Record<string, unknown> : null;
  if (!body) return { status: 400, body: { error: 'Invalid JSON body', code: 'invalid_body' } };
  const expected = deletionConfirmationName(site);
  if (typeof body.confirm_name !== 'string' || body.confirm_name.trim() !== expected) {
    return { status: 400, body: { error: `Type the site name, ${expected}, exactly to confirm. Nothing was deleted.`, code: 'confirm_name_mismatch' } };
  }
  const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : '';
  const next = body.next && typeof body.next === 'object' ? body.next as Record<string, unknown> : {};
  const cursor = readCursor(next.purge);
  if (!cursor) return { status: 400, body: { error: 'next.purge.after must be the value of a previous answer.', code: 'invalid_body' } };

  // A site moving to another Organization is not deleted under the move.
  if (siteTransferFrozen(site)) return { status: 409, body: { error: SITE_TRANSFER_FROZEN_MESSAGE, code: 'site_transfer_in_progress' } };

  const store = getStore();
  const sitePath = paths.site(orgId, site.id);
  const started = Boolean(site.lifecycle?.deletion);

  // 1. What one step cannot resolve stops it before anything changes. Checked
  //    when a run starts; deleteSite checks every blocker again at the end.
  if (!started && !body.next) {
    const inventory = await siteDeletionInventory(orgId, site, confirmPath(site.id));
    const blockers = oneStepBlockers(inventory);
    if (blockers.length) {
      return { status: 409, body: { error: 'This site cannot be deleted yet. Nothing was changed.', code: 'site_deletion_blocked', blockers } };
    }
  }

  // 2. Archive. Reversible, and every later step requires it.
  if (!isArchivedSite(site)) {
    const archived = await changeSiteLifecycle({ ownerOrgId: orgId, site, action: 'archive', reason: reason || 'Deleted in Site settings', actor: userId });
    if (archived.status >= 400) return { status: archived.status, body: { ...archived.body, code: 'site_archive_refused' } };
    const current = await store.getDoc<Site>(sitePath);
    if (!current) return { status: 404, body: { error: 'Site not found', code: 'site_not_found' } };
    site = { ...current, id: site.id };
  }

  // 3. Media, one batch per call.
  if (!started && (await store.listDocs(paths.media(orgId, site.id), { limit: 1 })).length > 0) {
    const result = await purgeSiteMedia(orgId, site.id, { limit: SITE_MEDIA_PURGE_BATCH, after: cursor.after });
    if (result.failed.length) {
      const attempt = cursor.attempt + 1;
      if (attempt < MEDIA_PURGE_ATTEMPTS) {
        return inProgress(site.id, 'purging_media', `${result.failed.length} media file${result.failed.length === 1 ? '' : 's'} could not be removed yet. Retrying.`,
          { media: { removed: result.records_removed, retained: result.records_retained, remaining: result.remaining }, next: { purge: { after: cursor.after, attempt } } });
      }
      const ids = [...new Set(result.failed.map(failure => failure.media_id))];
      return {
        status: 409,
        body: {
          error: `${ids.length} media file${ids.length === 1 ? '' : 's'} could not be removed from your organization's media storage after ${MEDIA_PURGE_ATTEMPTS} attempts, so the site was not deleted. The site is archived and the media that could be removed is gone. Try Delete site again later; if it keeps failing, check the Organization's Cloudflare connection under Publishing.`,
          code: 'media_purge_incomplete',
          failed: result.failed.slice(0, 20),
          failed_media: ids.length,
          warnings: result.warnings,
        },
      };
    }
    return inProgress(site.id, 'purging_media', `Removing media: ${result.records_removed} removed${result.remaining ? `, ${result.remaining} to go` : ''}.`,
      { media: { removed: result.records_removed, retained: 0, remaining: result.remaining }, next: { purge: { after: null, attempt: 0 } } });
  }

  // 4. Delete, confirming exactly the inventory read now.
  const inventory = await siteDeletionInventory(orgId, site, confirmPath(site.id));
  if (inventory.status === 'blocked') {
    return { status: 409, body: { error: 'This site cannot be deleted yet. Nothing more was deleted.', code: 'site_deletion_blocked', blockers: inventory.blockers } };
  }
  const outcome = await deleteSite({
    orgId,
    site,
    body: { confirm_site_id: site.id, confirm_digest: inventory.digest, ...(reason ? { reason } : {}) },
    actor: { user_id: userId, key_prefix: 'portal' },
    confirmPath: confirmPath(site.id),
  });
  if (outcome.status === 202) {
    return inProgress(site.id, 'deleting', String(outcome.body.message ?? 'Deleting.'), {
      ...(outcome.body.remaining_documents !== undefined ? { remaining_documents: outcome.body.remaining_documents } : {}),
      audit_id: outcome.body.audit_id,
    });
  }
  return outcome;
}
