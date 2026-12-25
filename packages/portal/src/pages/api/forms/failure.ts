// POST /api/forms/failure — a published form reports that a visitor could not
// send it.
//
// Render version 45 forms post here when the forms service could not be
// reached, the spam check failed or the service answered with an error
// (packages/shared/src/forms-runtime.ts), at once or with a later page view.
// The same route is served by the portal host, which the page tries when the
// forms host does not answer (lib/forms-signing.ts formFailureReportUrl).
//
// The body is form-encoded (so the browser sends no CORS preflight) or JSON:
//   _token (or `token`)  the form's public token: says which form, and is verified
//   stage                ticket | security_check | submit
//   kind                 network | timeout | http_error | bad_response | security_check_error
//   status               the HTTP status the page got, if any
//   code                 Cloudflare Turnstile's error code, if any
//   rv                   the page's render version
//   age                  milliseconds since it happened (at most seven days)
//   late                 1 when a later page view delivers it
// Any other field is ignored. There is no field for an answer or free text.
//
// Each accepted report writes one `form_client_failure` log line and is
// counted for the form (lib/forms/delivery-failures.ts). Nothing about the
// visitor is stored. Limits: per address, and per form so that one form's
// counters and notices cannot be driven by a flood.

import type { APIRoute } from 'astro';
import { paths, siteTransferFrozen, type Form, type Site } from '@typeroll/shared';
import { siteForToken } from '../../../lib/site-transfer/forwarding';
import { getStore } from '../../../lib/datastore';
import { assertOrganizationAccess, OrganizationAccessError } from '../../../lib/organization-access';
import { isFormsSigningConfigured, verifyFormToken } from '../../../lib/forms-signing';
import { BodyTooLargeError, parseFormBody, parseJsonBody, readBoundedBody } from '../../../lib/forms/request-body';
import { clientAddress, rateLimit, rateLimitAddress } from '../../../lib/rate-limit';
import { countFormFailure, logFormFailure, notifyFormFailures, parseFailureReport } from '../../../lib/forms/delivery-failures';
import { logWarning } from '../../../lib/runtime/error-log';
import { isAppTargetedForm } from './submit';

const RATE_LIMIT_PER_IP = 20;
const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;
const RATE_LIMIT_PER_FORM = 60;
const RATE_LIMIT_FORM_WINDOW_MS = 60 * 60 * 1000;
const MAX_BODY_BYTES = 2048;

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers });

export const OPTIONS: APIRoute = () => new Response(null, { status: 204, headers });

export const POST: APIRoute = async (context) => {
  const { request } = context;
  let socket: string | undefined;
  try { socket = context.clientAddress; } catch { /* adapter without a socket address */ }
  const ip = rateLimitAddress(clientAddress(request.headers, socket));
  const limited = await rateLimit(`forms-failure:${ip}`, RATE_LIMIT_PER_IP, RATE_LIMIT_WINDOW_MS);
  if (!limited.allowed) return json({ v: 1, ok: false, code: 'rate_limited' }, 429);
  if (!isFormsSigningConfigured()) return json({ v: 1, ok: false, code: 'not_configured' }, 503);

  let raw: Uint8Array<ArrayBuffer>;
  try { raw = await readBoundedBody(request, MAX_BODY_BYTES); }
  catch (error) {
    if (error instanceof BodyTooLargeError) return json({ v: 1, ok: false, code: 'payload_too_large' }, 413);
    raw = new Uint8Array(0);
  }
  const contentType = request.headers.get('content-type') ?? '';
  let fields: Record<string, unknown> = {};
  if (contentType.includes('application/x-www-form-urlencoded') || contentType.includes('multipart/form-data')) {
    const form = await parseFormBody(raw, contentType);
    // Text fields only: a file has no place in a report.
    for (const [name, value] of form ?? []) if (typeof value === 'string') fields[name] = value;
  } else {
    const body = parseJsonBody(raw);
    if (body && typeof body === 'object' && !Array.isArray(body)) fields = body as Record<string, unknown>;
  }
  const token = fields._token ?? fields.token;
  const parts = typeof token === 'string' ? verifyFormToken(token) : null;
  if (!parts) return json({ v: 1, ok: false, code: 'invalid_token' }, 403);
  const parsed = parseFailureReport(fields);
  if (!parsed.ok) return json({ v: 1, ok: false, code: 'invalid_report', field: parsed.field }, 400);

  const store = getStore();
  // After a site transfer the token names where the site was (lib/site-transfer/forwarding.ts).
  const located = await siteForToken<Site>(parts.orgId, parts.siteId);
  const orgId = located?.orgId ?? parts.orgId, siteId = located?.siteId ?? parts.siteId;
  const form = await store.getDoc<Form>(`${paths.forms(orgId, siteId)}/${parts.formId}`);
  if (!form || isAppTargetedForm(form)) return json({ v: 1, ok: false, code: 'form_not_found' }, 404);
  const perForm = await rateLimit(`forms-failure-form:${orgId}:${siteId}:${parts.formId}`, RATE_LIMIT_PER_FORM, RATE_LIMIT_FORM_WINDOW_MS, { scope: `organizations/${orgId}` });
  if (!perForm.allowed) return json({ v: 1, ok: false, code: 'rate_limited' }, 429);

  // As for a submission (submit.ts): an Organization without Forms access gets no counters and no notices.
  // The answer does not say why.
  try { await assertOrganizationAccess(orgId, 'forms'); }
  catch (error) {
    if (!(error instanceof OrganizationAccessError)) throw error;
    return json({ v: 1, ok: true, counted: false });
  }

  const scope = { orgId, siteId, formId: parts.formId };
  logFormFailure(scope, parsed.report);
  // While a transfer has the site frozen nothing is written beneath it; the log line stands.
  if (located && siteTransferFrozen(located.site)) return json({ v: 1, ok: true, counted: false });
  try {
    // One address counts once per form and hour toward the notice, so one visitor who tries again and again
    // raises none. The limiter keeps a hash of the key, as for the limits above; nothing else is stored.
    const towardThreshold = !parsed.report.late
      && (await rateLimit(`forms-failure-once:${orgId}:${siteId}:${parts.formId}:${ip}`, 1, RATE_LIMIT_FORM_WINDOW_MS, { scope: `organizations/${orgId}` })).allowed;
    const { failures, notify, recent } = await countFormFailure(orgId, siteId, parts.formId, parsed.report, Date.now(), { towardThreshold });
    if (notify) await notifyFormFailures(orgId, siteId, parts.formId, failures, recent);
  } catch (error) {
    logWarning('form_client_failure_not_counted', error, { org_id: orgId, site_id: siteId, form_id: parts.formId });
    return json({ v: 1, ok: true, counted: false });
  }
  return json({ v: 1, ok: true, counted: true });
};
