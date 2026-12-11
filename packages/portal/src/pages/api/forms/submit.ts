import {completeRequiredActions,hasRequiredActions,pendingCompletion} from '../../../lib/forms/required-completion';
import {liveOptions} from '../../../lib/extensions/form-contract';
import { recordFormConversion } from '../../../lib/forms/conversions';
import { assertOrganizationAccess, OrganizationAccessError } from '../../../lib/organization-access';
// Public form submission endpoint.
//
// This is the only unauthenticated write endpoint in the API. Static customer
// sites POST contact-form data here. Defenses, in order:
//
//   1. Rate limit per IP (30 submissions per 5 minutes; cheap rejection
//      before we burn CPU on signature checks).
//   2. HMAC token verification. The form's hidden `_token` field is
//      `orgId.siteId.formId.signature` — signed with FORMS_HMAC_SECRET at
//      form-save time. Without it, the form isn't accepted, full stop.
//      It never expires, so it only says which form a post is for.
//   3. The first step's checks (render version 35 pages): a per-page-view
//      ticket (`_ticket`, see lib/forms-signing.ts) at least 3 seconds and
//      at most 2 hours old, single-use, and the Turnstile answer it asks
//      for. Earlier pages: the site's own Turnstile widget once its pages
//      carry it (lib/forms/turnstile.ts).
//   4. Raw values: a one-line field with a line break or control character
//      is refused (no browser sends one); hidden fields are cleaned.
//   5. Required-field and format validation against the saved form schema.
//   6. The spam score (packages/shared/src/form-spam.ts): a filled honeypot,
//      a missing ticket or Turnstile answer, or spammy content keeps the
//      submission as spam. It is stored but hidden from the inbox, runs no
//      actions and records no conversion; the visitor sees the usual
//      confirmation (a refusal would teach a bot), and an administrator can
//      release it (lib/form-submissions.ts).
//
// Forms in portal previews post nothing (the runtime simulates them); a
// request carrying their `_preview` marker is refused before any check.
//
// Visitor-facing messages are in the site's language (sv or en, see
// formMessage), read from the site settings once the token names the site.
// Refusals before that (payload size, the per-IP limit, a missing or
// invalid token, previews) follow the request's Accept-Language instead.
// Machine `code`s stay English.
//
// CORS: requests come from arbitrary customer domains. The HMAC token is
// what authorizes them — the Origin header is not used for authorization
// because customer sites legitimately live on many origins.
//
// Two request shapes, one pipeline:
//   - JSON `{ token, data }` (fetch-based embeds) → JSON responses. The
//     original contract, unchanged.
//   - Form-encoded POST (urlencoded/multipart) with a hidden `_token` field
//     → minimal HTML responses (confirmation page with the form's
//     success_message + a back link). This is the no-JS path: the page
//     sanitizer strips inline <script> from customer HTML, so a plain
//     <form method="POST"> must work without any client-side code.

import type { APIRoute } from 'astro';
import { getStore } from '../../../lib/datastore';
import { paths, safeFormRedirectUrl, FORM_PREVIEW_FIELD, FORM_PREVIEW_UPGRADE_FIELD, formMessage, languageDirection, buildFormConversion, postedAttribution, sanitizeAttribution } from '@typeroll/shared';
import type { Form, Site } from '@typeroll/shared';
import { siteTransferFrozen } from '@typeroll/shared';
import { siteForToken } from '../../../lib/site-transfer/forwarding';
import { completedRetentionFields, consentRecords, isExpiredPartial, partialExpiryFields, siteSubmissionRetentionDays, spamRetentionFields } from '../../../lib/form-submissions';
import {
  verifyFormToken,
  isFormsSigningConfigured,
  verifyPow,
  signFormState,
  verifyFormState,
} from '../../../lib/forms-signing';
import { rateLimit, clientAddress, rateLimitAddress } from '../../../lib/rate-limit';
import {
  collectStepFields,
  getStep,
  nextStep,
  validateFieldValues,
  normalizeFormAnswers,
  defaultErrorMessage,
  buildCoreBlockRegistry,
  renderBlocks,
  MAIN_VERSION_ID,
} from '@typeroll/shared';
import { formStepBodyHtml, formStepPath, resolveRenderVersion } from '@typeroll/shared';
import type { BlockType, FormStep } from '@typeroll/shared';
import { sanitizeBody } from '../../../lib/sanitize';
import { BodyTooLargeError, parseFormBody, parseJsonBody, readBoundedBody } from '../../../lib/forms/request-body';
import { contentFilterEnabled, enforceTurnstileForForm, TURNSTILE_RESPONSE_FIELD, turnstileForForm, verifyTicketTurnstile, verifyTurnstileResponse } from '../../../lib/forms/turnstile';
import { cleanHiddenAnswer, honeypotFilled, rawAnswerError, scoreSubmission, type SpamReason } from '@typeroll/shared';
import type { FormSubmissionSpam, SiteVersion } from '@typeroll/shared';
import { TICKET_MAX_AGE_MS, TICKET_MIN_AGE_MS, verifyFormTicket, type FormTicketParts } from '../../../lib/forms-signing';

const RATE_LIMIT_PER_IP = 30;
const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;
// Submissions WITHOUT a valid proof-of-work get a much tighter budget —
// no-JS humans never notice, bulk bots must either burn CPU or throttle.
const RATE_LIMIT_NO_POW = 5;
// Per-form ceiling protects the shared service from one hot/abused form.
const RATE_LIMIT_PER_FORM = 120;
const MAX_BODY_BYTES = 64 * 1024;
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
const HTML_PAGE_HEADERS = {
  'Content-Security-Policy':
    "sandbox allow-top-navigation-by-user-activation allow-popups; default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

export const OPTIONS: APIRoute = () => new Response(null, { status: 204, headers: corsHeaders });

export const POST: APIRoute = async (context) => {
  const { request } = context;
  let socketAddress: string | undefined;
  try { socketAddress = context.clientAddress; } catch { /* adapter without a socket address */ }
  // The actual address goes to Turnstile and conversion records; rate-limit
  // keys group IPv6 by /64.
  const address = clientAddress(request.headers, socketAddress);
  const ip = rateLimitAddress(address);
  // Until the token names the site, the visitor's own language stands in.
  let lang = requestLanguage(request.headers.get('accept-language'));

  const len = Number(request.headers.get('content-length') ?? 0);
  if (len > MAX_BODY_BYTES) {
    return new Response(JSON.stringify({ error: formMessage('payload_too_large', lang) }), { status: 413, headers: corsHeaders });
  }

  // `wantsHtml` tracks which response format the client gets back: JSON for
  // fetch-based embeds, a minimal HTML page for plain no-JS form POSTs.
  const contentType = request.headers.get('content-type') ?? '';
  const isFormBody =
    contentType.includes('application/x-www-form-urlencoded') ||
    contentType.includes('multipart/form-data');
  let wantsHtml = isFormBody && !(request.headers.get('accept') ?? '').includes('application/json');
  const backUrl = safeReferer(request.headers.get('referer'));

  // 1. Rate limit.
  const rl = await rateLimit(`forms:${ip}`, RATE_LIMIT_PER_IP, RATE_LIMIT_WINDOW_MS);
  if (!rl.allowed) {
    return respond(wantsHtml, { error: formMessage('rate_limited', lang) }, 429, backUrl, lang, {
      'Retry-After': String(Math.ceil((rl.resetAt - Date.now()) / 1000)),
      'X-RateLimit-Limit': String(RATE_LIMIT_PER_IP),
      'X-RateLimit-Remaining': '0',
      'X-RateLimit-Reset': String(Math.floor(rl.resetAt / 1000)),
    });
  }

  // Parse either shape into the same { token, data } pair.

  // The size limit applies to the bytes read, not to the declared length:
  // a chunked body has no Content-Length at all.
  let raw: Uint8Array<ArrayBuffer>;
  try {
    raw = await readBoundedBody(request, MAX_BODY_BYTES);
  } catch (e) {
    if (e instanceof BodyTooLargeError) {
      return new Response(JSON.stringify({ error: formMessage('payload_too_large', lang) }), { status: 413, headers: corsHeaders });
    }
    raw = new Uint8Array(0);
  }

  let token: string | undefined;
  let data: Record<string, unknown> | undefined;
  if (isFormBody) {
    const fd = await parseFormBody(raw, contentType);
    if (fd) {
      token = String(fd.get('_token') ?? '') || undefined;
      const collected: Record<string, unknown> = {};
      fd.forEach((v, k) => {
        // Files can't be stored in a submission doc; ignore non-string values.
        if (k === '_token' || typeof v !== 'string') return;
        // A checkbox group repeats its key once per ticked box: keep every
        // value. normalizeFormAnswers decides per field whether the answer
        // is a list. Control keys (`_state`, `_pow`, …) stay single values.
        const prev = collected[k];
        collected[k] = !Object.hasOwn(collected, k) || k.startsWith('_')
          ? v
          : Array.isArray(prev) ? [...prev, v] : [prev, v];
      });
      data = collected;
    }
  } else {
    const body = parseJsonBody(raw) as {
      token?: unknown;
      data?: unknown;
    } | null;
    token = typeof body?.token === 'string' ? body.token : undefined;
    data = body?.data && typeof body.data === 'object' && !Array.isArray(body.data)
      ? body.data as Record<string, unknown>
      : undefined;
  }
  // Multipart is the request encoding used by the shared JavaScript runtime,
  // too. Its protocol marker asks for JSON even before normal step handling,
  // including token/access refusals. Plain no-JS posts keep the HTML page.
  if (data?._protocol === '1') wantsHtml = false;
  // Forms rendered in a portal preview carry the preview marker and never a
  // token; their runtime simulates submission and sends nothing. Refuse the
  // marker outright, whatever else the request holds, so a preview (or a
  // no-JS post from one) can never store a submission or run an action.
  if (data && Object.hasOwn(data, FORM_PREVIEW_FIELD)) {
    const message = formMessage(data[FORM_PREVIEW_UPGRADE_FIELD] === '1' ? 'preview_upgrade_required' : 'preview_refused', lang);
    if (data._protocol === '1') {
      return jsonCors({ v: 1, ok: false, preview: true, errors: [{ field: null, code: 'preview', message }] }, 403);
    }
    return respond(wantsHtml, { error: message }, 403, backUrl, lang);
  }
  if (!token || !data) {
    return respond(wantsHtml, { error: formMessage('missing_token', lang) }, 400, backUrl, lang);
  }

  // 2. HMAC token.
  if (!isFormsSigningConfigured()) {
    return respond(wantsHtml, { error: formMessage('not_configured', lang) }, 503, backUrl, lang);
  }
  const parts = verifyFormToken(token);
  if (!parts) {
    return respond(wantsHtml, { error: formMessage('invalid_token', lang) }, 403, backUrl, lang);
  }
  const { formId } = parts;
  // A transferred site's source keeps serving its pages until the target
  // publishes; their tokens still name the old Organization and site, and
  // forwarding continues with the site where it is now (lib/site-transfer).
  const located = await siteForToken<Site>(parts.orgId, parts.siteId);
  const orgId = located?.orgId ?? parts.orgId;
  const siteId = located?.siteId ?? parts.siteId;
  /** True when a signed ticket or continuation names this site, by its token's identity or its current one. */
  const sameSite = (signed: { orgId: string; siteId: string }) =>
    (signed.orgId === orgId && signed.siteId === siteId) || (signed.orgId === parts.orgId && signed.siteId === parts.siteId);
  const store = getStore();
  lang = await siteLanguage(store, orgId, siteId);
  if (located && siteTransferFrozen(located.site)) {
    return respond(wantsHtml, { error: formMessage('site_moving', lang), code: 'site_transfer_in_progress' }, 503, backUrl, lang, { 'Retry-After': '120' });
  }
  try { await assertOrganizationAccess(orgId, 'forms'); }
  catch (error) {
    if (!(error instanceof OrganizationAccessError)) throw error;
    if (['organization_subscription_required', 'organization_access_ended', 'organization_trial_ended', 'organization_access_paused'].includes(error.access.reason ?? '')) {
      const freeModel = error.access.account_mode === 'free';
      return respond(wantsHtml, { error: formMessage('account_upgrade_required', lang), code: freeModel ? 'form_account_upgrade_required' : 'form_service_unavailable' }, freeModel ? 403 : 503, backUrl, lang);
    }
    return respond(wantsHtml, { error: error.message, code: 'form_service_unavailable' }, 503, backUrl, lang);
  }

  // 2b. Proof-of-work + per-form ceiling. A valid `_pow` (computed by the
  // forms runtime in the background) buys the normal budget; without it
  // the per-IP budget shrinks hard. Verification is a single hash.
  // The published runtimes search nonces deterministically per token and
  // bucket, so every visitor of a form computes the same proof: it cannot be
  // single-use without a runtime that randomizes its starting nonce.
  const pow = typeof data._pow === 'string' ? data._pow : null;
  const hasPow = pow !== null && verifyPow(token, pow);
  // Render version 35 pages send no proof: a ticket for this form (first
  // step) or the signed continuation of one of its submissions buys the same
  // budget. Tickets have their own per-address limit (api/forms/ticket.ts).
  const signedFor = (parts: { orgId: string; siteId: string; formId: string } | null) =>
    parts !== null && sameSite(parts) && parts.formId === formId;
  const hasTicketOrState = signedFor(verifyFormTicket(data._ticket))
    || (typeof data._state === 'string' && data._state !== '' && signedFor(verifyFormState(data._state)));
  if (!hasPow && !hasTicketOrState) {
    const strict = await rateLimit(`forms-nopow:${ip}`, RATE_LIMIT_NO_POW, RATE_LIMIT_WINDOW_MS);
    if (!strict.allowed) {
      return respond(wantsHtml, { error: formMessage('rate_limited', lang) }, 429, backUrl, lang);
    }
  }
  const perForm = await rateLimit(`forms-form:${orgId}:${formId}`, RATE_LIMIT_PER_FORM, RATE_LIMIT_WINDOW_MS, { scope: `organizations/${orgId}` });
  if (!perForm.allowed) {
    return respond(wantsHtml, { error: formMessage('form_busy', lang) }, 429, backUrl, lang);
  }

  const wantsProtocol =
    data._protocol === '1' || (request.headers.get('accept') ?? '').includes('application/json');
  // The forms-runtime shell always sets _protocol=1 and expects the v1 JSON
  // protocol ({ok, done, errors:[{field,code,message}]}). Keyed on the
  // explicit flag only — Accept: application/json alone keeps the legacy
  // {errors: string[]} shape so pre-runtime custom JS consumers don't break.
  const wantsRuntimeProtocol = data._protocol === '1';

  // 4. Load form & dispatch. Steps are the ONLY form model — a flat
  //    fields[] input converts to a single static step at write time
  //    (fieldsToSteps), so a stored form without steps is broken/empty,
  //    not a legacy shape.
  const form = await store.getDoc<Form>(`${paths.forms(orgId, siteId)}/${formId}`);
  if (!form) return respond(wantsHtml, { error: formMessage('form_not_found', lang) }, 404, backUrl, lang);
  // A form with an app or Extension target is an operation that app owns:
  // it posts to the app's endpoint and has no submission token of its own.
  // A token minted for it anyway must not store submissions or run actions.
  if (isAppTargetedForm(form)) {
    return respond(wantsHtml, { error: formMessage('form_not_found', lang) }, 404, backUrl, lang);
  }
  if (!Array.isArray(form.steps) || form.steps.length === 0) {
    return respond(wantsHtml, { error: formMessage('no_steps', lang) }, 422, backUrl, lang);
  }
  // 3. The first step's checks (a continuation carries its signed `_state`).
  // The ticket and the Turnstile answer are never stored.
  const turnstileAnswer = typeof data[TURNSTILE_RESPONSE_FIELD] === 'string' ? data[TURNSTILE_RESPONSE_FIELD] as string : '';
  delete data[TURNSTILE_RESPONSE_FIELD];
  const postedTicket = data._ticket;
  delete data._ticket;
  const continuing = (typeof data._state === 'string' && data._state !== '') || typeof data._retry === 'string';
  const protocol: SpamReason[] = [];
  let ticket: FormTicketParts | null = null;
  const site = await store.getDoc<Site>(paths.site(orgId, siteId));
  if (!continuing) {
    const refuse = (key: 'spam_check_required' | 'spam_check_failed' | 'bad_state' | 'too_fast', code: string = key, status = 403) => {
      const message = formMessage(key, lang);
      if (wantsRuntimeProtocol) return jsonCors({ v: 1, ok: false, errors: [{ field: null, code, message }] }, status);
      return respond(wantsHtml, { error: message, code }, status, backUrl, lang);
    };
    if (typeof postedTicket === 'string' && postedTicket) {
      ticket = verifyFormTicket(postedTicket);
      if (!ticket || !sameSite(ticket) || ticket.formId !== formId) return refuse('bad_state', 'ticket_invalid');
      const age = Date.now() - ticket.iat;
      // Sooner than any person fills a form in. The runtime waits this out itself.
      if (age < TICKET_MIN_AGE_MS) return refuse('too_fast', 'too_fast', 429);
      if (age > TICKET_MAX_AGE_MS) return refuse('bad_state', 'ticket_expired');
      if (ticket.turnstile) {
        if (turnstileAnswer) {
          const check = await verifyTicketTurnstile(ticket.turnstile, site, siteId, ticket.nonce, turnstileAnswer, address);
          if (check.result === 'invalid') return refuse('spam_check_failed');
          if (check.result === 'unavailable') console.warn(`[forms] Turnstile verification unavailable for site ${siteId} form ${formId} (${check.codes.join(',')}); accepted without it.`);
        } else protocol.push('turnstile_missing');
      }
    } else {
      // No ticket: a page before render version 35, a bot posting the form
      // directly, a browser without JavaScript or a custom embed. Once the
      // live pages carry tickets, it is kept as spam.
      const main = await store.getDoc<SiteVersion>(paths.version(orgId, siteId, MAIN_VERSION_ID));
      if (typeof main?.last_deployed_render_version === 'number' && main.last_deployed_render_version >= 35) protocol.push('no_ticket');
      // A plain form post that ran none of the runtime: how a page without
      // JavaScript posts, and how most form bots do.
      if (isFormBody && data._protocol !== '1' && !hasPow) protocol.push('unscripted_post');
      // The site's own widget on pages before render version 35.
      const turnstile = await turnstileForForm(orgId, siteId, formId);
      if (turnstile) {
        if (turnstileAnswer) {
          const check = await verifyTurnstileResponse(turnstile.secret, turnstileAnswer, address);
          if (check.result === 'invalid') return refuse('spam_check_failed');
          if (check.result === 'unavailable') console.warn(`[forms] Turnstile verification unavailable for site ${siteId} form ${formId} (${check.codes.join(',')}); accepted without it.`);
          else if (!turnstile.enforced) await enforceTurnstileForForm(orgId, siteId, formId, turnstile.siteKey);
        } else if (turnstile.enforced) protocol.push('turnstile_missing');
      }
    }
  }
  // Any form step's honeypot, named after fields the form does not have.
  const allFieldNames = form.steps.flatMap((step) => collectStepFields(step.blocks).map((field) => field.name));
  if (honeypotFilled(data, allFieldNames)) protocol.push('honeypot');
  return handleStepsMode({ request, form, orgId, siteId, sameSite, formId, data, wantsHtml, wantsProtocol, backUrl, lang, ip: address, userAgent: request.headers.get('user-agent'),
    protocol, ticket, contentFilter: contentFilterEnabled(site) });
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
  const { runBeforeActions } = await import('../../../lib/forms/actions');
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
  const { runFormActions: run } = await import('../../../lib/forms/actions');
  await run(form, { orgId, siteId, formId: form.id, data, subject: { kind: 'submission', id: submissionId } });
}

function jsonCors(data: unknown, status = 200, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders,
      ...extra,
    },
  });
}

interface SubmitOutcome {
  code?: string;
  success?: boolean;
  message?: string;
  error?: string;
  errors?: string[];
}

function respond(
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
async function siteLanguage(store: ReturnType<typeof getStore>, orgId: string, siteId: string): Promise<string> {
  try {
    const settings = await store.getDoc<{ language?: string }>(paths.settings(orgId, siteId));
    if (typeof settings?.language === 'string' && settings.language) return settings.language;
    const site = await store.getDoc<{ language?: string }>(paths.site(orgId, siteId));
    if (typeof site?.language === 'string' && site.language) return site.language;
  } catch { /* en */ }
  return 'en';
}

/**
 * The visitor's preferred language from Accept-Language, for refusals sent
 * before the token names the site: "sv" when Swedish is the first choice.
 */
export function requestLanguage(header: string | null): string {
  const first = (header ?? '').split(',')[0]?.split(';')[0]?.trim().toLowerCase() ?? '';
  return first.startsWith('sv') ? 'sv' : 'en';
}

// Only link back to http(s) URLs — Referer is attacker-controlled input and
// must never become a javascript:/data: href on our confirmation page.
function safeReferer(referer: string | null): string | null {
  if (!referer) return null;
  try {
    const u = new URL(referer);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
  } catch {
    /* malformed — drop */
  }
  return null;
}

// The submit endpoint is not the site's origin, so a root-relative redirect
// resolves against the page the visitor came from; without one it is skipped
// and the confirmation page shows instead.
function noScriptRedirect(target: string | undefined, backUrl: string | null): string | null {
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

interface StepsCtx {
  request: Request;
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
}

async function handleStepsMode(ctx: StepsCtx): Promise<Response> {
  const { form, orgId, siteId, formId, data, lang, sameSite } = ctx;
  const store = getStore();
  const protocolJson = (body: unknown, status = 200) =>
    jsonCors({ v: 1, ...(body as Record<string, unknown>) }, status);

  if(typeof data._retry==='string') {
    const retry=verifyFormState(data._retry);
    if(!retry||retry.step!=='$actions'||!sameSite(retry)||retry.formId!==formId||Date.now()-retry.iat>86_400_000)
      return protocolJson({ok:false,errors:[{field:null,code:'bad_retry',message:formMessage('bad_state',lang)}]},403);
    try { const results=await completeRequiredActions(orgId,siteId,formId,retry.submissionId);const saved=await store.getDoc<{data?:Record<string,unknown>;attribution?:unknown}>(`${paths.submissions(orgId,siteId)}/${retry.submissionId}`);return protocolJson({ok:true,done:true,form_id:formId,results,...await completionExtras(ctx,retry.submissionId,results,saved?.attribution,saved?.data??{})}); }
    catch {return protocolJson({ok:false,retry:data._retry,errors:[{field:null,code:'action_incomplete',message:'Your answers are saved, but the connected app has not completed your submission. Try again or contact the organizer.'}]},409);}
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
    catch {return protocolJson({ok:false,errors:[{field:null,code:'options_unavailable',message:'Choices could not be checked. Please try again.'}]},503);}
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
    existing = await store.getDoc<Record<string, unknown>>(`${subsPath}/${submissionId}`);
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
  // A ticket counts once: claimed when its first step is stored.
  if (!state && ctx.ticket) {
    const claimed = await store.createDocIfMissing(`${paths.site(orgId, siteId)}/form_tickets/${ctx.ticket.nonce}`, {
      form_id: formId, delete_at: new Date(ctx.ticket.iat + TICKET_MAX_AGE_MS + 60_000),
    });
    if (!claimed) return protocolJson({ ok: false, errors: [{ field: null, code: 'ticket_used', message: formMessage('bad_state', lang) }] }, 409);
  }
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
  if (state) {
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
        updated_at: now.toISOString(),
      },
    );
    if (!advanced) {
      return protocolJson({ ok: false, errors: [{ field: null, code: 'bad_state', message: formMessage('step_submitted', lang) }] }, 409);
    }
  } else {
    submissionId = await store.addDoc(subsPath, {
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
    });
  }

  // Opt-in follow-up for visitors who stop part-way: index when this partial
  // submission's abandoned-partial actions fall due. A newer step moves it.
  if (next && !spam && form.actions?.some((action) => action.trigger === 'partial_abandoned')) {
    try {
      const { scheduleAbandonedCheck } = await import('../../../lib/forms/abandoned');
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
      catch {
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
    } catch { /* core-only */ }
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
async function completionExtras(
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
