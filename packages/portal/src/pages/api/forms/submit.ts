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
// While a site transfer runs, the site is frozen: a post passes the same
// checks and is held by the transfer instead of being stored, then
// delivered through the same pipeline (lib/forms/steps-pipeline.ts) once the
// move has finished (lib/site-transfer/held-posts.ts).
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
import { assertOrganizationAccess, OrganizationAccessError } from '../../../lib/organization-access';
import { paths, FORM_PREVIEW_FIELD, FORM_PREVIEW_UPGRADE_FIELD, formMessage, formLanguage, collectStepFields, MAIN_VERSION_ID } from '@typeroll/shared';
import type { Site } from '@typeroll/shared';
import { siteTransferFrozen } from '@typeroll/shared';
import { siteForToken } from '../../../lib/site-transfer/forwarding';
import {
  verifyFormToken,
  isFormsSigningConfigured,
  verifyPow,
  verifyFormState,
} from '../../../lib/forms-signing';
import { rateLimit, clientAddress, rateLimitAddress } from '../../../lib/rate-limit';
import { BodyTooLargeError, parseFormBody, parseJsonBody, readBoundedBody } from '../../../lib/forms/request-body';
import { contentFilterEnabled, TURNSTILE_RESPONSE_FIELD, turnstileForForm, verifyTicketTurnstile, verifyTurnstileResponse } from '../../../lib/forms/turnstile';
import { honeypotFilled, type SpamReason } from '@typeroll/shared';
import type { Form, SiteVersion } from '@typeroll/shared';
import { TICKET_MAX_AGE_MS, TICKET_MIN_AGE_MS, verifyFormTicket, type FormTicketParts } from '../../../lib/forms-signing';
import { corsHeaders, handleStepsMode, isAppTargetedForm, jsonCors, respond, siteLanguage } from '../../../lib/forms/steps-pipeline';

// The pipeline lives in lib/forms/steps-pipeline.ts so held form posts can be
// replayed after a site transfer; these stay importable from the route.
export { answerShapeError, isAppTargetedForm, postedStep, runFormGate } from '../../../lib/forms/steps-pipeline';

const RATE_LIMIT_PER_IP = 30;
const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;
// Submissions WITHOUT a valid proof-of-work get a much tighter budget —
// no-JS humans never notice, bulk bots must either burn CPU or throttle.
const RATE_LIMIT_NO_POW = 5;
// Per-form ceiling protects the shared service from one hot/abused form.
const RATE_LIMIT_PER_FORM = 120;
const MAX_BODY_BYTES = 64 * 1024;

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
  // While a site transfer runs, the site is frozen: a post passes every
  // check below as usual and is then held by the transfer instead of being
  // written beneath the site, and delivered once the move has finished
  // (lib/site-transfer/held-posts.ts).
  const frozen = located && siteTransferFrozen(located.site) ? located.site.transfer! : null;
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
  let enforceTurnstile: string | null = null;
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
          // Enforcing writes beneath the site: under the post's write fence, and not while it is frozen.
          else if (!turnstile.enforced && !frozen) enforceTurnstile = turnstile.siteKey;
        } else if (turnstile.enforced) protocol.push('turnstile_missing');
      }
    }
  }
  // Any form step's honeypot, named after fields the form does not have.
  const allFieldNames = form.steps.flatMap((step) => collectStepFields(step.blocks).map((field) => field.name));
  if (honeypotFilled(data, allFieldNames)) protocol.push('honeypot');
  return handleStepsMode({ request, form, orgId, siteId, sameSite, formId, data, wantsHtml, wantsProtocol, backUrl, lang, ip: address, userAgent: request.headers.get('user-agent'),
    protocol, ticket, contentFilter: contentFilterEnabled(site),
    identity: { orgId: parts.orgId, siteId: parts.siteId }, enforceTurnstile,
    held: frozen ? { transferId: frozen.id, identity: { orgId: parts.orgId, siteId: parts.siteId } } : null });
};

/**
 * The visitor's preferred language from Accept-Language, for refusals sent
 * before the token names the site: the form language of the first choice
 * (Swedish, Dutch, German, French or Spanish), English for any other. From
 * the token on the Site's language decides, whatever render version the page
 * was published at: these answers are not frozen in a publication.
 */
export function requestLanguage(header: string | null): string {
  const first = (header ?? '').split(',')[0]?.split(';')[0]?.trim().toLowerCase() ?? '';
  return formLanguage(first);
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
