// A fence around the writes one form post makes beneath its site.
//
// A site transfer freezes the site by writing its site document, then drains
// what still writes beneath it before it takes the backup (lib/site-transfer).
// A form post decides early whether the site is frozen and writes much later
// (ticket claim, submission, actions, webhook deliveries, conversion). Before
// its first write it opens a fence: a document beneath the site, created in
// one transaction with a guard on the site document as the post read it. So
// either the fence exists before the freeze (and the drain waits until it is
// closed or expired), or the freeze came first and the post is held by the
// transfer instead (lib/site-transfer/held-posts.ts). A fence expires after
// FORM_WRITE_FENCE_TTL_MS, so a request that died never holds a transfer.
//
// Every public write beneath a site uses it: the steps of a form post (ticket
// claim, submission, actions, deliveries, conversion), the Turnstile
// enforcement a post records for its form, and first-party analytics events
// (pages/api/analytics/events.ts). When the fence cannot be opened (the site
// document keeps changing), the request is answered 503 and nothing is stored.

import { randomUUID } from 'node:crypto';
import { paths, siteTransferFrozen, type Site } from '@typeroll/shared';
import { getStore } from '../datastore';

export const FORM_WRITE_FENCE_TTL_MS = 2 * 60_000;
const COLLECTION = 'form_write_fences';

interface FormWriteFence { expires_at: number; created_at: string; delete_at: Date }

const fences = (orgId: string, siteId: string) => `${paths.site(orgId, siteId)}/${COLLECTION}`;

/** The site document kept changing while a post tried to open its fence: the post is answered 503, try again. */
export class FormWriteFenceBusy extends Error {
  constructor(siteId: string) { super(`The site ${siteId} changed while a form post was being stored.`); this.name = 'FormWriteFenceBusy'; }
}

export type FenceOutcome = { open: true; path: string | null } | { open: false; site: Site & { id: string } };

/**
 * Open a fence for the writes of one post. `open: false` when the site is
 * frozen by a transfer (the post must be held). `path` is null when the site
 * has no document (nothing to fence; the post fails on its own).
 */
export async function openFormWriteFence(orgId: string, siteId: string, now = Date.now()): Promise<FenceOutcome> {
  const store = getStore();
  const sitePath = paths.site(orgId, siteId);
  for (let attempt = 0; attempt < 5; attempt++) {
    const site = await store.getDoc<Site>(sitePath);
    if (!site) return { open: true, path: null };
    if (siteTransferFrozen(site)) return { open: false, site };
    const path = `${fences(orgId, siteId)}/${randomUUID()}`;
    const fence: FormWriteFence = { expires_at: now + FORM_WRITE_FENCE_TTL_MS, created_at: new Date(now).toISOString(), delete_at: new Date(now + 3_600_000) };
    // Only while the site document is exactly as read: a freeze in between fails it.
    if (await store.compareAndReplaceDoc(path, null, fence as unknown as Record<string, unknown>, [{ path: sitePath, data: {}, expected: site, guardOnly: true }])) {
      return { open: true, path };
    }
  }
  throw new FormWriteFenceBusy(siteId);
}

export async function closeFormWriteFence(path: string | null): Promise<void> {
  if (!path) return;
  await getStore().deleteDoc(path).catch(error => console.error('[forms] closing a write fence failed:', error));
}

/** Whether a form post may still write beneath the site (a fence that is open and not expired). */
export async function formWritesInFlight(orgId: string, siteId: string, now = Date.now()): Promise<boolean> {
  const open = await getStore().listDocs<FormWriteFence>(fences(orgId, siteId));
  return open.some(fence => typeof fence.expires_at === 'number' && fence.expires_at > now);
}
