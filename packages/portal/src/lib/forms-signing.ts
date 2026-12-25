// HMAC-signed form submission tokens.
//
// Why: /api/forms/submit is the only public, unauthenticated endpoint that
// writes to the database (form submissions). Without a signature, anyone can
// POST arbitrary `{orgId, siteId, formId}` triples and either spam a
// submission inbox or hammer downstream action handlers (email, webhook,
// Mailchimp).
//
// The token is a base64url-encoded HMAC of `orgId.siteId.formId` with a
// platform secret. The portal generates one per form when the user views the
// form's submit URL (via `/api/sites/{siteId}/forms/{formId}/token`); the
// static site embeds it as a hidden input on the rendered form. The submit
// endpoint recomputes the HMAC and uses crypto.timingSafeEqual to compare.
//
// Token rotation: see forms-secrets.ts. Changing FORMS_HMAC_SECRET alone
// rejects every token embedded in published pages until they are rebuilt.

import crypto from 'node:crypto';
import { signatureMatches } from './forms-secrets';

const SEPARATOR = '.';

function getSecret(): string {
  const secret = process.env.FORMS_HMAC_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error(
      'FORMS_HMAC_SECRET is not set or is shorter than 32 characters. ' +
        'Generate one with `node -e "console.log(require(\'node:crypto\').randomBytes(32).toString(\'base64url\'))"`.'
    );
  }
  return secret;
}

export function isFormsSigningConfigured(): boolean {
  const s = process.env.FORMS_HMAC_SECRET;
  return Boolean(s && s.length >= 32);
}

// Other token kinds signed with the same FORMS_HMAC_SECRET that share the
// `a.b.c.signature` shape. Legacy analytics event tokens sign
// `analytics-v1.<orgId>.<siteId>`, which is byte-identical to a form token
// for an organization whose id is `analytics-v1`. Neither kind may ever be
// accepted as the other, so that organization id is reserved here.
const RESERVED_ORG_SEGMENTS = new Set(['analytics-v1']);

/** True when a form token may be minted or accepted for this organization id. */
export function formTokenOrgAllowed(orgId: string): boolean {
  return !RESERVED_ORG_SEGMENTS.has(orgId);
}

export function signFormToken(orgId: string, siteId: string, formId: string): string {
  if (!formTokenOrgAllowed(orgId)) throw new Error('This organization id cannot receive form tokens');
  const payload = `${orgId}${SEPARATOR}${siteId}${SEPARATOR}${formId}`;
  const sig = crypto.createHmac('sha256', getSecret()).update(payload).digest('base64url');
  return `${payload}${SEPARATOR}${sig}`;
}

// Embed info returned alongside a form by the v1 API (read/create/update).
// Agents need both halves to build a working embed: the signed `_token`
// hidden-input value and the absolute action URL. submit_token is null when
// the server has no FORMS_HMAC_SECRET (dev without secrets) — embedding
// without it produces a form the submit endpoint will reject, so callers
// surface the null instead of silently omitting the field.
export interface FormEmbedInfo {
  submit_token: string | null;
  submit_url: string;
}

/** Absolute URL of the core submit endpoint. */
export function formSubmitUrl(): string {
  // The dedicated forms service (tr-forms / forms.typeroll.com) wins when
  // configured; the portal serves the same route as fallback (same image).
  const apiBase = (process.env.FORMS_PUBLIC_URL ?? process.env.PORTAL_PUBLIC_URL ?? '').replace(/\/$/, '');
  return `${apiBase}/api/forms/submit`;
}

/**
 * A second address for a published form's failure reports (render version 45,
 * pages/api/forms/failure.ts): the portal's, when the forms service has a host
 * of its own. A visitor who cannot reach the forms host may still reach this
 * one. Null when the installation serves both from one host.
 */
export function formFailureReportUrl(): string | null {
  const forms = (process.env.FORMS_PUBLIC_URL ?? '').trim();
  const portal = (process.env.PORTAL_PUBLIC_URL ?? '').trim();
  if (!forms || !portal) return null;
  try {
    const second = new URL('/api/forms/failure', portal);
    return second.protocol === 'https:' && second.origin !== new URL(forms).origin ? second.href : null;
  } catch { return null; }
}

export function formEmbedInfo(orgId: string, siteId: string, formId: string): FormEmbedInfo {
  return {
    submit_token: isFormsSigningConfigured() && formTokenOrgAllowed(orgId) ? signFormToken(orgId, siteId, formId) : null,
    submit_url: formSubmitUrl(),
  };
}

export interface FormTokenParts {
  orgId: string;
  siteId: string;
  formId: string;
}

export function verifyFormToken(token: string): FormTokenParts | null {
  if (typeof token !== 'string') return null;
  const parts = token.split(SEPARATOR);
  if (parts.length !== 4) return null;
  const [orgId, siteId, formId, sig] = parts;
  if (!orgId || !siteId || !formId || !sig) return null;
  if (!formTokenOrgAllowed(orgId)) return null;

  const payload = `${orgId}${SEPARATOR}${siteId}${SEPARATOR}${formId}`;
  if (!signatureMatches(sig, secret => crypto.createHmac('sha256', secret).update(payload).digest('base64url'))) return null;

  return { orgId, siteId, formId };
}

// ─── Forms 2.0: continuation state + proof-of-work ───────────────────────

export interface FormStateParts {
  orgId: string;
  siteId: string;
  formId: string;
  submissionId: string;
  /** Last completed step id. */
  step: string;
  /** Issued-at (ms). Server enforces a minimum interval between steps. */
  iat: number;
}

const STATE_PREFIX = 'v1';

export function signFormState(parts: Omit<FormStateParts, 'iat'> & { iat?: number }): string {
  const payload = Buffer.from(
    JSON.stringify({ ...parts, iat: parts.iat ?? Date.now() }),
    'utf8',
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', getSecret()).update(`${STATE_PREFIX}.${payload}`).digest('base64url');
  return `${STATE_PREFIX}.${payload}.${sig}`;
}

export function verifyFormState(state: string): FormStateParts | null {
  if (typeof state !== 'string') return null;
  const parts = state.split('.');
  if (parts.length !== 3 || parts[0] !== STATE_PREFIX) return null;
  const [prefix, payload, sig] = parts;
  if (!signatureMatches(sig, secret => crypto.createHmac('sha256', secret).update(`${prefix}.${payload}`).digest('base64url'))) return null;
  try {
    const d = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as FormStateParts;
    if (!d.orgId || !d.siteId || !d.formId || !d.submissionId || typeof d.iat !== 'number') return null;
    return d;
  } catch { return null; }
}

// Proof-of-work: the runtime brute-forces a nonce so
// sha256(`${token}.${bucket}.${nonce}`) has >= POW_BITS leading zero bits.
// `bucket` is a 10-minute window (floor(now/600000)) so precomputed nonces
// go stale; we accept the current and previous bucket (clock skew + slow
// fills). Verification is one hash — the asymmetry is the point.

export const POW_BITS = 15; // ~30k hashes avg ≈ <100 ms on a phone, per submission

export function verifyPow(token: string, pow: string, bits = POW_BITS): boolean {
  const m = /^(\d+)\.(\d+)$/.exec(String(pow ?? ''));
  if (!m) return false;
  const bucket = Number(m[1]);
  const nowBucket = Math.floor(Date.now() / 600_000);
  if (bucket !== nowBucket && bucket !== nowBucket - 1) return false;
  const digest = crypto.createHash('sha256').update(`${token}.${bucket}.${m[2]}`).digest();
  let zeros = 0;
  for (const byte of digest) {
    if (byte === 0) { zeros += 8; continue; }
    let b = byte;
    while ((b & 0x80) === 0) { zeros++; b = (b << 1) & 0xff; }
    break;
  }
  return zeros >= bits;
}

// ─── Render version 35: per-page-view tickets ────────────────────────────
//
// The static `_token` names the form and never expires, so anyone who has
// read the page can post to it forever. From render version 35 the runtime
// also asks for a ticket when a visitor starts filling the form in
// (/api/forms/ticket): signed like the token, it carries when it was
// issued, a random nonce that makes it single-use (form_tickets/{nonce}) and
// which Turnstile check the page must pass. The submit endpoint requires it
// to be at least TICKET_MIN_AGE_MS old and at most TICKET_MAX_AGE_MS.

export const TICKET_MIN_AGE_MS = 3_000;
export const TICKET_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const TICKET_PREFIX = 't1';

/** Which Turnstile check a ticket asks for: the site's widget, the installation's, or none. */
export type TicketTurnstile = 'site' | 'platform' | null;

export interface FormTicketParts {
  orgId: string;
  siteId: string;
  formId: string;
  /** Issued at (ms). */
  iat: number;
  /** Random, single-use. Also the Turnstile cData. */
  nonce: string;
  turnstile: TicketTurnstile;
}

export function signFormTicket(parts: Omit<FormTicketParts, 'iat' | 'nonce'> & { iat?: number; nonce?: string }): { ticket: string; parts: FormTicketParts } {
  const full: FormTicketParts = {
    orgId: parts.orgId, siteId: parts.siteId, formId: parts.formId,
    iat: parts.iat ?? Date.now(), nonce: parts.nonce ?? crypto.randomBytes(16).toString('base64url'), turnstile: parts.turnstile ?? null,
  };
  const payload = Buffer.from(JSON.stringify({ o: full.orgId, s: full.siteId, f: full.formId, i: full.iat, n: full.nonce, t: full.turnstile }), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSecret()).update(`${TICKET_PREFIX}.${payload}`).digest('base64url');
  return { ticket: `${TICKET_PREFIX}.${payload}.${sig}`, parts: full };
}

/** The ticket's parts when its signature is valid, else null. Age is checked by the caller. */
export function verifyFormTicket(ticket: unknown): FormTicketParts | null {
  if (typeof ticket !== 'string' || ticket.length > 1024) return null;
  const parts = ticket.split('.');
  if (parts.length !== 3 || parts[0] !== TICKET_PREFIX) return null;
  const [prefix, payload, sig] = parts as [string, string, string];
  if (!signatureMatches(sig, secret => crypto.createHmac('sha256', secret).update(`${prefix}.${payload}`).digest('base64url'))) return null;
  try {
    const d = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (typeof d.o !== 'string' || typeof d.s !== 'string' || typeof d.f !== 'string' || typeof d.i !== 'number' || typeof d.n !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(d.n)) return null;
    const turnstile = d.t === 'site' || d.t === 'platform' ? d.t : null;
    return { orgId: d.o, siteId: d.s, formId: d.f, iat: d.i, nonce: d.n, turnstile };
  } catch { return null; }
}
