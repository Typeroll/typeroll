// POST /api/forms/ticket — a per-page-view ticket for a published form.
//
// Render version 35 forms ask for one when a visitor starts filling them in
// and send it with the first step (lib/forms-signing.ts). The request carries
// the form's public `_token` (form-encoded, so the browser sends no CORS
// preflight, or JSON `{ token }`). The answer names the Turnstile check the
// page must run: the site's own widget (`site_key`) or the installation's
// (`frame_url`), or none.
//
// Issuing a ticket stores nothing; it becomes single-use when the first step
// that carries it is accepted. The per-address limit bounds how fast one
// client can collect them.

import type { APIRoute } from 'astro';
import { randomBytes } from 'node:crypto';
import { paths, siteTransferFrozen, type Form, type Site } from '@typeroll/shared';
import { siteForToken } from '../../../lib/site-transfer/forwarding';
import { getStore } from '../../../lib/datastore';
import { isFormsSigningConfigured, signFormTicket, TICKET_MAX_AGE_MS, TICKET_MIN_AGE_MS, verifyFormToken } from '../../../lib/forms-signing';
import { BodyTooLargeError, parseFormBody, parseJsonBody, readBoundedBody } from '../../../lib/forms/request-body';
import { clientAddress, rateLimit, rateLimitAddress } from '../../../lib/rate-limit';
import { ticketTurnstile } from '../../../lib/forms/turnstile';
import { isAppTargetedForm } from './submit';

const RATE_LIMIT_PER_IP = 60;
const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;
const MAX_BODY_BYTES = 4096;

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
  const limited = await rateLimit(`forms-ticket:${ip}`, RATE_LIMIT_PER_IP, RATE_LIMIT_WINDOW_MS);
  if (!limited.allowed) return json({ v: 1, ok: false, code: 'rate_limited' }, 429);
  if (!isFormsSigningConfigured()) return json({ v: 1, ok: false, code: 'not_configured' }, 503);

  let raw: Uint8Array<ArrayBuffer>;
  try { raw = await readBoundedBody(request, MAX_BODY_BYTES); }
  catch (error) {
    if (error instanceof BodyTooLargeError) return json({ v: 1, ok: false, code: 'payload_too_large' }, 413);
    raw = new Uint8Array(0);
  }
  const contentType = request.headers.get('content-type') ?? '';
  let token: unknown;
  if (contentType.includes('application/x-www-form-urlencoded') || contentType.includes('multipart/form-data')) {
    token = (await parseFormBody(raw, contentType))?.get('_token');
  } else {
    token = (parseJsonBody(raw) as { token?: unknown } | null)?.token;
  }
  const parts = typeof token === 'string' ? verifyFormToken(token) : null;
  if (!parts) return json({ v: 1, ok: false, code: 'invalid_token' }, 403);

  const store = getStore();
  // After a site transfer the token names where the site was (lib/site-transfer/forwarding.ts).
  const located = await siteForToken<Site>(parts.orgId, parts.siteId);
  if (located && siteTransferFrozen(located.site)) return new Response(JSON.stringify({ v: 1, ok: false, code: 'site_transfer_in_progress' }), { status: 503, headers: { ...headers, 'Retry-After': '120' } });
  const orgId = located?.orgId ?? parts.orgId, siteId = located?.siteId ?? parts.siteId;
  const form = await store.getDoc<Form>(`${paths.forms(orgId, siteId)}/${parts.formId}`);
  const site = located?.site ?? null;
  if (!form || isAppTargetedForm(form)) return json({ v: 1, ok: false, code: 'form_not_found' }, 404);

  const nonce = randomBytes(16).toString('base64url');
  const turnstile = await ticketTurnstile(site, siteId, nonce);
  const { ticket } = signFormTicket({ ...parts, nonce, turnstile: turnstile?.kind ?? null });
  return json({
    v: 1,
    ok: true,
    ticket,
    nonce,
    min_submit_ms: TICKET_MIN_AGE_MS,
    expires_in_ms: TICKET_MAX_AGE_MS,
    turnstile: turnstile?.public ?? null,
  });
};
