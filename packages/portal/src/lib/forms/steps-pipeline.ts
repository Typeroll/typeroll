// The steps-mode pipeline behind the public form endpoint
// (pages/api/forms/submit.ts): validation, the pre-submit gate, the spam
// score, storage of the (partial) submission, actions and the answer for the
// visitor. The route runs the request checks (rate limits, token, ticket,
// Turnstile) first; replay of form posts held during a site transfer
// (lib/site-transfer/held-posts.ts) runs the same pipeline from library code.

import {completeRequiredActions,hasRequiredActions,pendingCompletion} from './required-completion';
import {liveOptions} from '../extensions/form-contract';
import { recordFormConversion } from './conversions';
import { getStore } from '../datastore';
import { FormWriteFenceBusy, closeFormWriteFence, openFormWriteFence, type FenceOutcome } from './write-fence';
import { enforceTurnstileForForm } from './turnstile';
import { paths, safeFormRedirectUrl, formMessage, languageDirection, buildFormConversion, postedAttribution, sanitizeAttribution, siteTransferPaths } from '@typeroll/shared';
import type { Form, Site } from '@typeroll/shared';
import { completedRetentionFields, consentRecords, isExpiredPartial, partialExpiryFields, siteSubmissionRetentionDays, spamRetentionFields } from '../form-submissions';
import { signFormState, verifyFormState, TICKET_MAX_AGE_MS, type FormTicketParts } from '../forms-signing';
import {
  collectStepFields,
  getStep,
  nextStep,
  validateFieldValues,
  normalizeFormAnswers,
  defaultErrorMessage,
  buildCoreBlockRegistry,
  MAIN_VERSION_ID,
} from '@typeroll/shared';
import { formStepBodyHtml, formStepPath, resolveRenderVersion } from '@typeroll/shared';
import type { BlockType, FormStep } from '@typeroll/shared';
import { sanitizeBody } from '../sanitize';
import { cleanHiddenAnswer, rawAnswerError, scoreSubmission, type SpamReason } from '@typeroll/shared';
import type { FormSubmissionSpam } from '@typeroll/shared';
import { logError, logSkipped } from '../runtime/error-log';

const MIN_STEP_INTERVAL_MS = 1500;
// One answer's ceiling when its field declares no `max`; a checkbox group's
// list is capped separately. Only primitives (and lists of them for
// repeated keys) are answers; objects never reach validation or storage.
const MAX_ANSWER_CHARS = 10_000;
const MAX_ANSWER_ITEMS = 200;

// The confirmation and error pages show customer-authored rich text
// (success_message) on whichever origin received the POST, which may be the
// portal itself. Sandbox them as an opaque origin without scripts, so even
// markup that slips past the sanitizer can neither run nor reach cookies or
// same-origin APIs. User-activated top-level navigation keeps the back link
// working.
export const HTML_PAGE_HEADERS = {
  'Content-Security-Policy':
    "sandbox allow-top-navigation-by-user-activation allow-popups; default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

/** True for forms that post to an installed app or Extension instead of the submissions collector. */
export function isAppTargetedForm(form: Pick<Form, 'target'>): boolean {
  const target = form.target as Record<string, unknown> | undefined | null;
  return Boolean(target && typeof target === 'object' && (target.installation_id || target.app));
}

/**
 * Shape check for one posted answer before it is normalized, validated or
 * stored: a primitive, or a list of primitives (repeated keys, checkbox
 * groups), within the length ceilings. Returns a field error code.
 */
export function answerShapeError(field: { type?: string; max?: number }, value: unknown): 'pattern' | 'max' | null {
  // A shorter declared `max` is enforced (after trimming) by validateFieldValues.
  const limit = field.type !== 'number' && typeof field.max === 'number' && Number.isFinite(field.max)
    ? Math.max(field.max, MAX_ANSWER_CHARS) : MAX_ANSWER_CHARS;
  const one = (v: unknown): 'pattern' | 'max' | null => {
    if (v === null || typeof v === 'boolean') return null;
    if (typeof v === 'number') return Number.isFinite(v) ? null : 'pattern';
    if (typeof v === 'string') return v.length > limit ? 'max' : null;
    return 'pattern';
  };
  if (Array.isArray(value)) {
    if (value.length > MAX_ANSWER_ITEMS) return 'max';
    for (const item of value) { const error = one(item); if (error) return error; }
    return null;
  }
  return one(value);
}

// Post-submission actions now dispatch through the shared registry in
// lib/forms/actions.ts, so a form can combine core actions with ones an app
// contributes. Kept as a thin local wrapper because callers pass orgId/siteId
// positionally.
/** Pre-submit veto. Returns a reason when the submission must be refused. */
export async function runFormGate(
  orgId: string,
  siteId: string,
  form: Form,
  data: Record<string, unknown>,
  lang?: string,
): Promise<string | null> {
  const { runBeforeActions } = await import('./actions');
  const res = await runBeforeActions(form, { orgId, siteId, data, subject: { kind: 'submission' } }, lang);
  return res.ok ? null : res.reason;
}

async function runFormActions(
  orgId: string,
  siteId: string,
  form: Form,
  data: Record<string, unknown>,
  submissionId: string,
) {
  const { runFormActions: run } = await import('./actions');
  await run(form, { orgId, siteId, formId: form.id, data, subject: { kind: 'submission', id: submissionId } });
}

export function jsonCors(data: unknown, status = 200, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders,
      ...extra,
    },
  });
}

export interface SubmitOutcome {
  code?: string;
  success?: boolean;
  message?: string;
  error?: string;
  errors?: string[];
}

export function respond(
  wantsHtml: boolean,
  outcome: SubmitOutcome,
  status = 200,
  backUrl: string | null = null,
  lang = 'en',
  extra: Record<string, string> = {}
) {
  if (!wantsHtml) return jsonCors(outcome, status, extra);
  return htmlPage(outcome, status, backUrl, lang, extra);
}

/** The site's language for visitor-facing messages; English when unset. */
export async function siteLanguage(store: ReturnType<typeof getStore>, orgId: string, siteId: string): Promise<string> {
  try {
    const settings = await store.getDoc<{ language?: string }>(paths.settings(orgId, siteId));
    if (typeof settings?.language === 'string' && settings.language) return settings.language;
    const site = await store.getDoc<{ language?: string }>(paths.site(orgId, siteId));
    if (typeof site?.language === 'string' && site.language) return site.language;
  } catch (error) { logSkipped('steps-pipeline/siteLanguage/getDoc', error); /* en */ }
  return 'en';
}

// The submit endpoint is not the site's origin, so a root-relative redirect
// resolves against the page the visitor came from; without one it is skipped
// and the confirmation page shows instead.
export function noScriptRedirect(target: string | undefined, backUrl: string | null): string | null {
  const safe = safeFormRedirectUrl(target);
  if (!safe) return null;
  if (!safe.startsWith('/')) return safe;
  if (!backUrl) return null;
  try { return new URL(safe, backUrl).href; } catch { return null; }
}

// Minimal self-contained confirmation/error page for no-JS form posts, in
// the site's language: the customer's success_message and field labels, our
// messages and the page title. The back link shows only the site's hostname.
function htmlPage(
  outcome: SubmitOutcome,
  status: number,
  backUrl: string | null,
  lang: string,
  extra: Record<string, string> = {}
) {
  const ok = Boolean(outcome.success);
  const heading = ok ? '&#10003;' : '&#9888;';
  const lines = ok
    ? [outcome.message ?? formMessage('thanks', lang)]
    : (outcome.errors ?? [outcome.error ?? formMessage('failed', lang)]);
  const back = backUrl
    ? `<p><a href="${escapeHtml(backUrl)}">${languageDirection(lang) === 'rtl' ? '&rarr;' : '&larr;'} ${escapeHtml(new URL(backUrl).hostname)}</a></p>`
    : '';
  const html = `<!doctype html>
<html lang="${escapeHtml(lang)}"${languageDirection(lang) === 'rtl' ? ' dir="rtl"' : ''}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(formMessage(ok ? 'page_ok' : 'page_error', lang))}</title>
<style>
  body{font-family:system-ui,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;background:#f7f7f5;color:#1a1a1a}
  main{max-width:28rem;padding:2.5rem;background:#fff;border-radius:0.75rem;box-shadow:0 1px 4px rgba(0,0,0,0.08);text-align:center}
  .mark{font-size:2rem;line-height:1;margin-bottom:0.75rem;color:${ok ? '#15803d' : '#b91c1c'}}
  p{margin:0.5rem 0}
  a{color:inherit}
</style>
</head>
<body>
<main>
  <div class="mark">${heading}</div>
  ${ok
    // success_message is authored rich text, rendered like the scripted path.
    ? `<div>${sanitizeBody(lines[0])}</div>`
    : lines.map((l) => `<p>${escapeHtml(l)}</p>`).join('\n  ')}
  ${back}
</main>
</body>
</html>`;
  return new Response(html, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', ...corsHeaders, ...extra, ...HTML_PAGE_HEADERS },
  });
}

function escapeHtml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

// ─── Forms 2.0 steps-mode pipeline ────────────────────────────────────────
//
// One POST per step. The continuation (`_state`, HMAC-signed) carries the
// submission id + last completed step; values accumulate on one partial
// submission doc that flips to complete on the last step. The v1 JSON
// protocol (docs/plans/forms-funnels.md) answers fetch clients; plain
// no-JS POSTs get the legacy HTML page after step 1 (documented v1 cut:
// later steps need the runtime).

export interface StepsCtx {
  request?: Request;
  form: Form;
  orgId: string;
  siteId: string;
  /** Whether a signed continuation names this site (forwarding after a transfer accepts the old identity). */
  sameSite: (signed: { orgId: string; siteId: string }) => boolean;
  formId: string;
  data: Record<string, unknown>;
  wantsHtml: boolean;
  wantsProtocol: boolean;
  backUrl: string | null;
  /** The site's language for visitor-facing messages. */
  lang: string;
  /** For the optional Conversions API send only; never stored. */
  ip?: string | null;
  userAgent?: string | null;
  /** Spam signals from how this step was sent. */
  protocol: SpamReason[];
  /** The first step's ticket, used once its step is stored. */
  ticket: FormTicketParts | null;
  /** The site's content filter (form_spam_filter). */
  contentFilter: boolean;
  /**
   * The site is frozen by a site transfer: the step is validated, gated and
   * scored as usual, but nothing is written beneath the site. It is kept as
   * a held post of the transfer instead and replayed once the move has
   * finished (lib/site-transfer/held-posts.ts).
   */
  held?: { transferId: string; identity: { orgId: string; siteId: string } } | null;
  /** A Turnstile site key to start enforcing for this form, written under the post's write fence. */
  enforceTurnstile?: string | null;
  /** The Organization and site the form token named: a post that finds the site frozen when it is about to write is held under it. */
  identity?: { orgId: string; siteId: string } | null;
  /**
   * Replay of a held post: its id, recorded on the submission so a second
   * replay sees it was delivered, and the submission id its first step
   * pre-allocated (null for later steps).
   */
  replay?: { heldPostId: string; submissionId: string | null } | null;
}

/** A form post received while its site was frozen by a site transfer. Never holds an IP address or user agent. */
export interface HeldFormPost {
  form_id: string;
  /** The Organization and site the form token named. */
  identity: { orgId: string; siteId: string };
  /** Where the site was when the post arrived (differs from identity after an earlier transfer). */
  held_at: { orgId: string; siteId: string };
  /** The posted data as the pipeline received it (the Turnstile answer and ticket already removed). */
  data: Record<string, unknown>;
  /** Spam signals from how the step was sent. */
  protocol: SpamReason[];
  ticket: FormTicketParts | null;
  content_filter: boolean;
  submission_id: string;
  step_id: string;
  /** The first step: the replay creates the submission with submission_id. */
  first_step: boolean;
  /** Whether more steps follow this one. */
  next: boolean;
  /** What the submission would hold after this step; a later held step continues from it. */
  accumulated: {
    data: Record<string, unknown>;
    step: string;
    spam_signals: SpamReason[];
    spam: FormSubmissionSpam | null;
    attribution: unknown;
    consents: Record<string, unknown> | null;
  };
  received_at: string;
  /** Replay order: milliseconds × 1000 plus a tiebreak. */
  sequence: number;
  status: 'held' | 'failed';
  /** Why the replay did not deliver it; a failed post is not retried. */
  failure?: { status: number; code: string | null; at: string } | null;
}

/** A random document id (32 hex characters). */
export function randomDocId(): string {
  return crypto.randomUUID().replaceAll('-', '');
}

let heldSequence = 0;
function nextHeldSequence(now: number): number {
  heldSequence = (heldSequence + 1) % 1000;
  return now * 1000 + heldSequence;
}

/** The most recent held post of one submission (highest sequence), or null. */
export async function latestHeldPost(transferId: string, submissionId: string): Promise<(HeldFormPost & { id: string }) | null> {
  const records = await getStore().listDocs<HeldFormPost>(siteTransferPaths.heldPosts(transferId), {
    filters: [{ field: 'submission_id', op: '==', value: submissionId }],
  });
  return records.reduce<(HeldFormPost & { id: string }) | null>((latest, record) =>
    !latest || record.sequence > latest.sequence ? record : latest, null);
}

/**
 * One step of a form post. Before anything is written beneath the site, a
 * write fence is opened (lib/forms/write-fence.ts): a site transfer that
 * froze the site after the post read it holds the post instead, and one
 * that freezes it later waits for the fence before it takes its backup.
 */
export async function handleStepsMode(ctx: StepsCtx): Promise<Response> {
  if (ctx.held) return stepsMode(ctx);
  let fence: FenceOutcome;
  try { fence = await openFormWriteFence(ctx.orgId, ctx.siteId); }
  catch (error) {
    if (!(error instanceof FormWriteFenceBusy)) throw error;
    // Nothing was stored: the visitor (or the replay) tries again shortly.
    return jsonCors({ v: 1, ok: false, code: 'form_write_busy', errors: [{ field: null, code: 'form_write_busy', message: formMessage('fail', ctx.lang) }] }, 503, { 'Retry-After': '5' });
  }
  if (!fence.open) {
    const transferId = fence.site.transfer?.id;
    if (ctx.replay || !ctx.identity || !transferId) {
      return jsonCors({ v: 1, ok: false, code: 'site_transfer_in_progress', errors: [{ field: null, code: 'site_transfer_in_progress', message: formMessage('site_moving', ctx.lang) }] }, 503, { 'Retry-After': '120' });
    }
    return stepsMode({ ...ctx, held: { transferId, identity: ctx.identity } });
  }
  try {
    if (ctx.enforceTurnstile) await enforceTurnstileForForm(ctx.orgId, ctx.siteId, ctx.formId, ctx.enforceTurnstile);
    return await stepsMode(ctx);
  }
  finally { await closeFormWriteFence(fence.path); }
}

async function stepsMode(ctx: StepsCtx): Promise<Response> {
  const { form, orgId, siteId, formId, data, lang, sameSite } = ctx;
  const store = getStore();
  const protocolJson = (body: unknown, status = 200) =>
    jsonCors({ v: 1, ...(body as Record<string, unknown>) }, status);

  if(typeof data._retry==='string') {
    // The submission is stored already; its required actions wait until the move has finished.
    if (ctx.held) {
      return jsonCors({ v: 1, ok: false, retry: data._retry, code: 'site_transfer_in_progress', errors: [{ field: null, code: 'site_transfer_in_progress', message: formMessage('site_moving', lang) }] }, 503, { 'Retry-After': '120' });
    }
    const retry=verifyFormState(data._retry);
    if(!retry||retry.step!=='$actions'||!sameSite(retry)||retry.formId!==formId||Date.now()-retry.iat>86_400_000)
      return protocolJson({ok:false,errors:[{field:null,code:'bad_retry',message:formMessage('bad_state',lang)}]},403);
    try { const results=await completeRequiredActions(orgId,siteId,formId,retry.submissionId);const saved=await store.getDoc<{data?:Record<string,unknown>;attribution?:unknown}>(`${paths.submissions(orgId,siteId)}/${retry.submissionId}`);return protocolJson({ok:true,done:true,form_id:formId,results,...await completionExtras(ctx,retry.submissionId,results,saved?.attribution,saved?.data??{})}); }
    catch (error) { logSkipped('steps-pipeline/stepsMode/completeRequiredActions', error);return protocolJson({ok:false,retry:data._retry,errors:[{field:null,code:'action_incomplete',message:'Your answers are saved, but the connected app has not completed your submission. Try again or contact the organizer.'}]},409);}
  }
  // Continuation: absent → this POST is for the first step.
  let state = null as ReturnType<typeof verifyFormState>;
  if (typeof data._state === 'string' && data._state) {
    state = verifyFormState(data._state);
    if (!state || state.step==='$actions' || !sameSite(state) || state.formId !== formId) {
      return protocolJson({ ok: false, errors: [{ field: null, code: 'bad_state', message: formMessage('bad_state', lang) }] }, 403);
    }
    // Faster than any human moves between steps → automated.
    if (Date.now() - state.iat < MIN_STEP_INTERVAL_MS) {
      return protocolJson({ ok: false, errors: [{ field: null, code: 'too_fast', message: formMessage('too_fast', lang) }] }, 429);
    }
  }

  // The step this POST answers: the one after the continuation's step, or
  // the first. With Back the runtime names the step (`_step`), and a visitor
  // may send an earlier step of the same submission again; it updates that
  // partial submission instead of starting a new one.
  const current = postedStep(form, state?.step, data._step);
  if (!current) {
    return protocolJson({ ok: false, errors: [{ field: null, code: 'bad_state', message: formMessage('bad_state', lang) }] }, 409);
  }

  // Validate THIS step's fields (derived from its form/* blocks).
  const fields = collectStepFields(current.blocks);
  if(form.option_sources?.length) {
    try {const options=await liveOptions(orgId,siteId,form);for(const field of fields)if(options[field.name])field.options=options[field.name].options.map(o=>o.value);}
    catch (error) {logError('form_options_failed', error); return protocolJson({ok:false,errors:[{field:null,code:'options_unavailable',message:'Choices could not be checked. Please try again.'}]},503);}
  }
  const userData: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (!k.startsWith('_')) userData[k] = v;
  }
  const shapeErrors = fields.flatMap((f) => {
    if (!Object.hasOwn(userData, f.name)) return [];
    if (f.type === 'hidden') userData[f.name] = cleanHiddenAnswer(userData[f.name]);
    const code = answerShapeError(f, userData[f.name]) ?? rawAnswerError(f, userData[f.name]);
    return code ? [{ field: f.name, code }] : [];
  });
  if (!shapeErrors.length) Object.assign(userData, normalizeFormAnswers(fields, userData));
  // An e-mail address is stored as it was validated: without surrounding space.
  for (const f of fields) if (f.type === 'email' && typeof userData[f.name] === 'string') userData[f.name] = (userData[f.name] as string).trim();
  const fieldErrors = shapeErrors.length ? shapeErrors : validateFieldValues(fields, userData);
  if (fieldErrors.length) {
    const errors = fieldErrors.map((e) => {
      const label = fields.find((f) => f.name === e.field)?.label ?? e.field;
      const custom = fields.find((f) => f.name === e.field)?.error_messages?.[e.code];
      return { field: e.field, code: e.code, message: custom ?? defaultErrorMessage(e.code, label, lang) };
    });
    if (ctx.wantsHtml && !ctx.wantsProtocol) {
      return respond(true, { errors: errors.map((e) => e.message) }, 400, ctx.backUrl, lang);
    }
    return protocolJson({ ok: false, errors }, 400);
  }

  // Upsert the (partial) submission. Only this step's declared fields are
  // accepted — undeclared keys never reach storage.
  const accepted: Record<string, unknown> = {};
  for (const f of fields) if (f.name in userData) accepted[f.name] = userData[f.name];
  const now = new Date();
  const subsPath = paths.submissions(orgId, siteId);
  let submissionId: string;
  let existing: Record<string, unknown> | null = null;
  if (state) {
    submissionId = state.submissionId;
    // While the site is frozen, a submission whose earlier step was held
    // continues from that held step; a held step is newer than the site's copy.
    const heldPrevious = ctx.held ? await latestHeldPost(ctx.held.transferId, submissionId) : null;
    existing = heldPrevious
      ? { form_id: heldPrevious.form_id, status: heldPrevious.next ? 'partial' : 'complete', ...heldPrevious.accumulated, step: heldPrevious.step_id }
      : await store.getDoc<Record<string, unknown>>(`${subsPath}/${submissionId}`);
    // A partial past its expiry counts as deleted, even before the store's
    // TTL has removed it: the visitor starts over.
    if (!existing || existing.form_id !== formId || existing.status !== 'partial' || existing.step !== state.step
      || isExpiredPartial(existing, now.getTime())) {
      return protocolJson({ ok: false, errors: [{ field: null, code: 'bad_state', message: formMessage('bad_state', lang) }] }, 409);
    }
  } else {
    submissionId = '';
  }

  // Pre-submit actions run after schema projection but before this step has
  // any effect. For later steps they see the accumulated accepted data, so a
  // gate can validate a cross-field rule without receiving undeclared keys.
  const gateData = {
    ...((existing?.data as Record<string, unknown> | undefined) ?? {}),
    ...accepted,
  };
  const gateReason = await runFormGate(orgId, siteId, form, gateData, lang);
  if (gateReason) {
    if (ctx.wantsHtml && !ctx.wantsProtocol) {
      return respond(true, { errors: [gateReason] }, 422, ctx.backUrl, lang);
    }
    return protocolJson({ ok: false, errors: [{ field: null, code: 'action_rejected', message: gateReason }] }, 422);
  }

  const next = nextStep(form, current);
  const acceptedData = { ...((existing?.data as Record<string, unknown>) ?? {}), ...accepted };
  // The spam check, over every answer so far: the first step's protocol
  // signals stay with the partial submission (`spam_signals`), and a
  // submission kept as spam stays spam.
  const protocol = [...new Set([...((existing?.spam_signals as SpamReason[] | undefined) ?? []), ...ctx.protocol])];
  const verdict = scoreSubmission({
    fields: (form.steps ?? []).flatMap((step) => collectStepFields(step.blocks)), data: acceptedData,
    siteLanguage: lang, protocol, contentFilter: ctx.contentFilter,
  });
  const previousSpam = existing?.spam as FormSubmissionSpam | null | undefined;
  const spam: FormSubmissionSpam | null = previousSpam?.status === 'flagged' || previousSpam?.status === 'marked'
    ? previousSpam
    : verdict.flagged ? { status: 'flagged', score: verdict.score, reasons: verdict.reasons, at: now.toISOString(), held_actions: true } : null;
  if (spam && !previousSpam) console.info(`[forms] submission kept as spam for site ${siteId} form ${formId}: ${spam.reasons.join(',')} (${spam.score})`);
  // Campaign values the runtime posted (_tr_utm_*): kept with the submission,
  // the first ones that arrive, and handed to app actions as `attribution`.
  const posted = postedAttribution(data);
  const attribution = Object.keys(sanitizeAttribution(existing?.attribution)).length ? null : (Object.keys(posted).length ? posted : null);
  // The wording of the consent checkboxes ticked on this step, from the form
  // definition this step was validated against, never from the post
  // (lib/form-submissions). Earlier steps' records are kept.
  const stepConsents = consentRecords(current, accepted, now.toISOString());
  const consents = Object.keys(stepConsents).length
    ? { ...((existing?.consents as Record<string, unknown> | undefined) ?? {}), ...stepConsents } : null;
  const ticketUsed = () => protocolJson({ ok: false, errors: [{ field: null, code: 'ticket_used', message: formMessage('bad_state', lang) }] }, 409);
  if (ctx.held) {
    // Frozen by a site transfer: keep the step with the transfer, write
    // nothing beneath the site, and answer as if it were stored.
    const first = !state;
    if (first) submissionId = randomDocId();
    const record: HeldFormPost = {
      form_id: formId,
      identity: { orgId: ctx.held.identity.orgId, siteId: ctx.held.identity.siteId },
      held_at: { orgId, siteId },
      data,
      protocol: [...ctx.protocol],
      ticket: first ? ctx.ticket : null,
      content_filter: ctx.contentFilter,
      submission_id: submissionId,
      step_id: current.id,
      first_step: first,
      next: Boolean(next),
      accumulated: {
        data: acceptedData,
        step: current.id,
        spam_signals: protocol,
        spam,
        attribution: attribution ?? existing?.attribution ?? null,
        consents: consents ?? (existing?.consents as Record<string, unknown> | undefined) ?? null,
      },
      received_at: now.toISOString(),
      sequence: nextHeldSequence(now.getTime()),
      status: 'held',
    };
    const heldPath = siteTransferPaths.heldPosts(ctx.held.transferId);
    if (first && ctx.ticket) {
      // A ticket counts once: a ticket the site already claimed, or one held before, is used.
      if (await store.getDoc(`${paths.site(orgId, siteId)}/form_tickets/${ctx.ticket.nonce}`)) return ticketUsed();
      if (!await store.createDocIfMissing(`${heldPath}/t-${ctx.ticket.nonce}`, record as unknown as Record<string, unknown>)) return ticketUsed();
    } else {
      await store.setDoc(`${heldPath}/${randomDocId()}`, record as unknown as Record<string, unknown>);
    }
    if (!next) {
      // The app's result cannot be shown before the move has finished.
      const required = hasRequiredActions(form);
      const message = required ? formMessage('site_moving_held', lang) : (form.success_message ?? formMessage('thanks', lang));
      if (ctx.wantsHtml && !ctx.wantsProtocol) {
        const redirect = required ? null : noScriptRedirect(form.success_redirect_url, ctx.backUrl);
        if (redirect) return new Response(null, { status: 303, headers: { Location: redirect, 'Cache-Control': 'no-store', ...corsHeaders } });
        return respond(true, { success: true, message }, 200, ctx.backUrl, lang);
      }
      return protocolJson({ ok: true, done: true, form_id: formId, results: [], held: true, message });
    }
  }
  // A ticket counts once: claimed when its first step is stored. A replayed
  // held post may find its own claim from an earlier, interrupted replay.
  if (!ctx.held && !state && ctx.ticket) {
    const claimPath = `${paths.site(orgId, siteId)}/form_tickets/${ctx.ticket.nonce}`;
    const preset = ctx.replay?.submissionId ?? null;
    const claimed = await store.createDocIfMissing(claimPath, {
      form_id: formId, delete_at: new Date(ctx.ticket.iat + TICKET_MAX_AGE_MS + 60_000),
      ...(preset ? { submission_id: preset } : {}),
    });
    if (!claimed && !(preset && (await store.getDoc<{ submission_id?: string }>(claimPath))?.submission_id === preset)) return ticketUsed();
  }
  // A completed submission is kept until deleted unless the site opted into
  // a retention period (lib/form-submissions).
  const completion = next ? null : completedRetentionFields(
    siteSubmissionRetentionDays(await store.getDoc<Site>(paths.site(orgId, siteId))), now);
  // A partial submission expires the form's partial_ttl_days after its last
  // step (later if an abandoned-partial follow-up is due after that);
  // `delete_at` lets the store remove it then. Completing it clears that
  // TTL unless the site's retention period sets a new one.
  const expiry = completion ? { delete_at: null, ...completion } : partialExpiryFields(form, now);
  // Spam is deleted after SPAM_RETENTION_DAYS unless someone releases it
  // (a partial keeps its own, shorter or longer, expiry).
  const spamExpiry = spam && !next ? spamRetentionFields(now) : null;
  const spamFields = { spam, spam_signals: protocol.length ? protocol : null };
  const replayed = ctx.replay ? { held_post_id: ctx.replay.heldPostId } : {};
  if (ctx.held) {
    // Held above; nothing is written beneath the site.
  } else if (state) {
    // Only one request may advance a continuation. In particular, completing
    // the final step and claiming its actions must be one atomic transition.
    const advanced = await store.compareAndUpdateDoc<Record<string, unknown>>(
      `${subsPath}/${submissionId}`,
      (saved) => saved.form_id === formId && saved.status === 'partial' && saved.step === state!.step
        && !isExpiredPartial(saved, now.getTime()),
      {
        data: acceptedData,
        step: current.id,
        status: next ? 'partial' : 'complete',
        ...expiry,
        ...(spamExpiry ?? {}),
        ...spamFields,
        ...(!next?pendingCompletion(form):{}),
        ...(attribution ? { attribution } : {}),
        ...(consents ? { consents } : {}),
        ...replayed,
        updated_at: now.toISOString(),
      },
    );
    if (!advanced) {
      return protocolJson({ ok: false, errors: [{ field: null, code: 'bad_state', message: formMessage('step_submitted', lang) }] }, 409);
    }
  } else {
    const created = {
      form_id: formId,
      data: acceptedData,
      status: next ? 'partial' : 'complete',
      step: current.id,
      ...(!next?pendingCompletion(form):{}),
      ...(attribution ? { attribution } : {}),
      ...(consents ? { consents } : {}),
      ...(spam ? { spam } : {}),
      ...(protocol.length ? { spam_signals: protocol } : {}),
      // No IP address or user agent: abuse limits use them in memory only.
      created_at: now.toISOString(),
      updated_at: now.toISOString(),
      ...(completion ?? expiry),
      ...(spamExpiry ?? {}),
      ...replayed,
    };
    if (ctx.replay?.submissionId) {
      // A replayed first step creates the submission its held post pre-allocated.
      submissionId = ctx.replay.submissionId;
      if (!await store.createDocIfMissing(`${subsPath}/${submissionId}`, created)) {
        return protocolJson({ ok: false, errors: [{ field: null, code: 'submission_exists', message: formMessage('bad_state', lang) }] }, 409);
      }
    } else {
      submissionId = await store.addDoc(subsPath, created);
    }
  }

  // Opt-in follow-up for visitors who stop part-way: index when this partial
  // submission's abandoned-partial actions fall due. A newer step moves it.
  if (next && !spam && !ctx.held && form.actions?.some((action) => action.trigger === 'partial_abandoned')) {
    try {
      const { scheduleAbandonedCheck } = await import('./abandoned');
      await scheduleAbandonedCheck(orgId, siteId, submissionId, form, {
        form_id: formId, status: 'partial', updated_at: now.toISOString(),
        abandoned_actions_fired: (existing?.abandoned_actions_fired as string[] | undefined) ?? [],
      });
    } catch (e) {
      console.error('Scheduling the abandoned-partial check failed:', e);
    }
  }

  if (!next && spam) {
    // Kept as spam: the visitor sees the usual confirmation, but no action
    // runs and no conversion is recorded until an administrator releases it.
    if (ctx.wantsHtml && !ctx.wantsProtocol) {
      const redirect = noScriptRedirect(form.success_redirect_url, ctx.backUrl);
      if (redirect) return new Response(null, { status: 303, headers: { Location: redirect, 'Cache-Control': 'no-store', ...corsHeaders } });
      return respond(true, { success: true, message: form.success_message ?? formMessage('thanks', lang) }, 200, ctx.backUrl, lang);
    }
    return protocolJson({ ok: true, done: true, form_id: formId, results: [] });
  }

  if (!next) {
    let results: Array<{type:string;result:Record<string,unknown>}> = [];
    if(hasRequiredActions(form)) {
      try {results=await completeRequiredActions(orgId,siteId,formId,submissionId);}
      catch (error) {
        logSkipped('steps-pipeline/stepsMode/completeRequiredActions', error);
        const message='Your answers are saved, but the connected app has not completed your submission. Try again or contact the organizer.';
        if(ctx.wantsHtml&&!ctx.wantsProtocol)return respond(true,{error:message},409,ctx.backUrl,lang);
        return protocolJson({ok:false,retry:signFormState({orgId,siteId,formId,submissionId,step:'$actions'}),errors:[{field:null,code:'action_incomplete',message}]},409);
      }
    } else {
      try { await runFormActions(orgId,siteId,form,acceptedData,submissionId); }
      catch { console.error('Optional form actions could not complete'); }
    }
    if (ctx.wantsHtml && !ctx.wantsProtocol) {
      const redirect = noScriptRedirect(form.success_redirect_url, ctx.backUrl);
      if (redirect) return new Response(null, { status: 303, headers: { Location: redirect, 'Cache-Control': 'no-store', ...corsHeaders } });
      return respond(true, { success: true, message: form.success_message ?? formMessage('thanks', lang) }, 200, ctx.backUrl, lang);
    }
    const savedAttribution = attribution ?? existing?.attribution;
    return protocolJson({ ok: true, done: true, form_id: formId, results, ...await completionExtras(ctx, submissionId, results, savedAttribution, acceptedData) });
  }

  const newState = signFormState({ orgId, siteId, formId, submissionId, step: current.id });
  if (ctx.wantsHtml && !ctx.wantsProtocol) {
    // No-JS visitors can't advance prerendered steps — store what we got
    // and confirm honestly (documented v1 limitation).
    return respond(true, { success: true, message: form.success_message ?? formMessage('thanks', lang) }, 200, ctx.backUrl, lang);
  }

  if (next.render === 'dynamic') {
    const registry = buildCoreBlockRegistry();
    try {
      const custom = await store.listDocs<BlockType>(paths.blockTypes(orgId, siteId, MAIN_VERSION_ID));
      for (const bt of custom) registry.set(bt.id, bt);
    } catch (error) { logSkipped('steps-pipeline/stepsMode/listDocs', error); /* core-only */ }
    // The page's render version arrives with the post (`_rv`): it decides
    // whether a step starting with a heading also shows its title and, from
    // 16, the version its blocks render at (a Yes / No answer then speaks
    // the site's language).
    const html = sanitizeBody(formStepBodyHtml(next, registry, resolveRenderVersion(Number(data._rv)), lang));
    // The runtime labels the button: the step's own label, else "Continue"
    // or the final label, which the page carries.
    return protocolJson({ ok: true, html, state: newState, step: next.id, submit_label: next.submit_label?.trim() || null, final: !nextStep(form, next) });
  }
  return protocolJson({ ok: true, next_step: next.id, state: newState });
}

/**
 * The conversion and thank-you page that go with a completed submission.
 * The conversion (form-conversions.ts) comes from an action's descriptor or
 * the form's own setting, with the campaign values stored on the submission;
 * the runtime fires it only where the page turned conversions on. A redirect
 * is an action's same-site path. The optional Conversions API send happens
 * here too, once per submission, and never fails the submission.
 */
export async function completionExtras(
  ctx: StepsCtx,
  submissionId: string,
  results: Array<{ type: string; result: Record<string, unknown> }>,
  attribution: unknown,
  answers: Record<string, unknown>,
): Promise<{ conversion?: ReturnType<typeof buildFormConversion>; redirect?: string }> {
  const conversion = buildFormConversion({ form: ctx.form, results, submissionId, attribution });
  const redirect = results.map((r) => r.result?.redirect).find((v): v is string =>
    typeof v === 'string' && v.length <= 300 && /^\/(?![\/\\])[^\s]*$/.test(v));
  if (conversion) {
    await recordFormConversion({
      orgId: ctx.orgId, siteId: ctx.siteId, submissionId, form: ctx.form, conversion,
      posted: ctx.data, answers, ip: ctx.ip ?? null, userAgent: ctx.userAgent ?? null,
    });
  }
  return { ...(conversion ? { conversion } : {}), ...(redirect ? { redirect } : {}) };
}

/**
 * Resolve the step a POST answers. Without `_step` (no-JS posts, forms
 * without Back): the step after the continuation's, or the first step. With
 * it: that step, which must be the next one or a step the visitor already
 * passed on the form's path (Back, then send again). Anything else is a
 * stale or forged continuation.
 */
export function postedStep(form: Form, completedStep: string | undefined, requested: unknown): FormStep | undefined {
  const forward = completedStep
    ? (() => { const prev = getStep(form, completedStep); return prev ? nextStep(form, prev) : undefined; })()
    : getStep(form, undefined);
  if (typeof requested !== 'string' || !requested || requested === forward?.id) return forward;
  if (!completedStep) return undefined;
  const path = formStepPath(form);
  const reached = path.findIndex((step) => step.id === completedStep);
  const index = path.findIndex((step) => step.id === requested);
  return index >= 0 && reached >= 0 && index <= reached ? path[index] : undefined;
}
