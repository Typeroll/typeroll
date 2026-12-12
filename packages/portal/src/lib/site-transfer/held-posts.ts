// Form posts held while a site transfer froze the site.
//
// The public form endpoint (pages/api/forms/submit.ts) keeps answering while
// a transfer executes: a post passes the usual checks and the step pipeline
// (lib/forms/steps-pipeline.ts) validates, gates and scores it, then stores
// it at site_transfers/{transferId}/held_posts instead of beneath the site.
// Nothing is lost: once the move has finished (or been cancelled), each held
// post is replayed through the same pipeline into the site where it now is,
// in the order the posts arrived. A delivered post is deleted; one the
// pipeline refuses is kept as `failed` with the answer it got, and is not
// retried.

import { paths, siteTransferFrozen, siteTransferPaths } from '@typeroll/shared';
import type { Form, Site } from '@typeroll/shared';
import { getStore } from '../datastore';
import { handleStepsMode, isAppTargetedForm, siteLanguage, type HeldFormPost } from '../forms/steps-pipeline';

const DEFAULT_BUDGET = 50;
const PAGE_SIZE = 500;
/** A replay that claimed a held post and stopped (an ended process) gives it up after this. */
const CLAIM_LEASE_MS = 5 * 60 * 1000;

type StoredHeldPost = HeldFormPost & { id: string; claimed_at?: string | null };

/** Every held post still waiting for delivery, in arrival order. */
async function waitingPosts(transferId: string): Promise<StoredHeldPost[]> {
  const store = getStore();
  const found: StoredHeldPost[] = [];
  for (let after = ''; ;) {
    const page = await store.listDocs<StoredHeldPost>(siteTransferPaths.heldPosts(transferId), {
      filters: [{ field: 'status', op: '==', value: 'held' }], limit: PAGE_SIZE, startAfterId: after,
    });
    found.push(...page);
    if (page.length < PAGE_SIZE) break;
    after = page[page.length - 1].id;
  }
  return found.sort((a, b) => a.sequence - b.sequence || a.id.localeCompare(b.id));
}

/** How many held posts of a transfer still wait for delivery. */
export async function countHeldFormPosts(transferId: string): Promise<number> {
  return (await waitingPosts(transferId)).length;
}

/**
 * Deliver the posts held during a transfer to the site where it is now (the
 * target, or the source after a cancellation), at most `budget` of them per
 * call. Nothing is delivered while the destination is frozen or missing.
 * Idempotent: a post whose delivery already reached the site counts as
 * delivered. `done` is true once no held post waits.
 */
export async function replayHeldFormPosts(
  transferId: string,
  destination: { orgId: string; siteId: string },
  options: { budget?: number; now?: number } = {},
): Promise<{ done: boolean; delivered: number; failed: number }> {
  const store = getStore();
  const budget = Math.max(1, Math.floor(options.budget ?? DEFAULT_BUDGET));
  const site = await store.getDoc<Site>(paths.site(destination.orgId, destination.siteId));
  if (!site || siteTransferFrozen(site)) {
    return { done: (await countHeldFormPosts(transferId)) === 0, delivered: 0, failed: 0 };
  }
  const collection = siteTransferPaths.heldPosts(transferId);
  let delivered = 0;
  let failed = 0;
  let processed = 0;
  for (const post of await waitingPosts(transferId)) {
    if (processed >= budget) break;
    const at = options.now ?? Date.now();
    // One replay at a time per post (the transfer's step and its upkeep may overlap).
    const claimed = await store.compareAndUpdateDoc<StoredHeldPost>(`${collection}/${post.id}`,
      (current) => current.status === 'held' && (!current.claimed_at || Date.parse(current.claimed_at) + CLAIM_LEASE_MS <= at),
      { claimed_at: new Date(at).toISOString() });
    if (!claimed) continue;
    processed++;
    const outcome = await deliver(post, destination);
    if (!outcome.ok && (outcome.code === 'site_transfer_in_progress' || outcome.code === 'form_write_busy')) {
      // The destination froze meanwhile, or was busy: the post waits for the next replay.
      await store.updateDoc(`${collection}/${post.id}`, { claimed_at: null });
      break;
    }
    if (outcome.ok) {
      await store.deleteDoc(`${collection}/${post.id}`);
      delivered++;
    } else {
      await store.updateDoc(`${collection}/${post.id}`, {
        status: 'failed', claimed_at: null,
        failure: { status: outcome.status, code: outcome.code, at: new Date(options.now ?? Date.now()).toISOString() },
      });
      failed++;
      console.warn(`[site-transfer] held form post ${post.id} of transfer ${transferId} was not delivered: ${outcome.status} ${outcome.code ?? ''}`);
    }
  }
  return { done: (await countHeldFormPosts(transferId)) === 0, delivered, failed };
}

async function deliver(
  post: StoredHeldPost,
  destination: { orgId: string; siteId: string },
): Promise<{ ok: true } | { ok: false; status: number; code: string | null }> {
  const store = getStore();
  const { orgId, siteId } = destination;
  // Delivered before (an interrupted replay): the submission names this post,
  // or a first step's pre-allocated submission exists already.
  const saved = await store.getDoc<{ held_post_id?: string }>(`${paths.submissions(orgId, siteId)}/${post.submission_id}`);
  if (saved && (saved.held_post_id === post.id || post.first_step)) return { ok: true };
  const form = await store.getDoc<Form>(`${paths.forms(orgId, siteId)}/${post.form_id}`);
  if (!form || isAppTargetedForm(form)) return { ok: false, status: 404, code: 'form_not_found' };
  if (!Array.isArray(form.steps) || form.steps.length === 0) return { ok: false, status: 422, code: 'no_steps' };
  // Continuations were signed for the token's identity or where the site was; both name this site now.
  const names = [post.identity, post.held_at, destination].filter(Boolean);
  const response = await handleStepsMode({
    form, orgId, siteId, formId: post.form_id,
    sameSite: (signed) => names.some((name) => name.orgId === signed.orgId && name.siteId === signed.siteId),
    data: structuredClone(post.data ?? {}),
    wantsHtml: false, wantsProtocol: true, backUrl: null,
    lang: await siteLanguage(store, orgId, siteId),
    ip: null, userAgent: null,
    protocol: post.protocol ?? [],
    ticket: post.ticket ?? null,
    contentFilter: Boolean(post.content_filter),
    held: null,
    replay: { heldPostId: post.id, submissionId: post.first_step ? post.submission_id : null },
  });
  if (response.status >= 200 && response.status < 300) return { ok: true };
  const body = await response.json().catch(() => null) as { code?: unknown; errors?: Array<{ code?: unknown }> } | null;
  const code = body?.errors?.[0]?.code ?? body?.code;
  return { ok: false, status: response.status, code: typeof code === 'string' ? code : null };
}
