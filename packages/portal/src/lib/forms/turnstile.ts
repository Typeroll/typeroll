// Cloudflare Turnstile for forms, and the site's spam protection settings.
//
// Two widgets can protect a form:
//
//   - The site's own widget. The site administrator creates it in their own
//     Cloudflare account (with the site's hostnames) and stores its site key
//     and secret here. The secret is encrypted at rest and never returned.
//   - The installation's widget (FORMS_TURNSTILE_SITE_KEY and
//     FORMS_TURNSTILE_SECRET_KEY, set by the operator; Typeroll Cloud sets
//     them). Its only hostname is the forms service's: published pages
//     (render version 35) show it in a frame that the forms service serves
//     (/api/forms/turnstile-frame), so it works on every site and domain
//     without per-site setup. The server checks that an answer came from
//     that hostname and carries the page view's ticket nonce.
//
// The site's widget wins when it has one. Without either, forms rely on the
// server-side checks (ticket, honeypot, raw values, spam score).
//
// When a form requires an answer:
//   - Render version 35 pages: whenever the page view's ticket names a check.
//   - Earlier pages carry only the site's own widget, and only when they were
//     built with it. A form requires its answer once the site's last live
//     deployment carried the current site key (recorded at deployment, or,
//     for deployments before that record, built after the key was saved),
//     or once a valid answer has arrived from its pages.
// A missing answer keeps the submission as spam; an invalid one is refused.

import { logSkipped } from '../runtime/error-log';
import { MAIN_VERSION_ID, paths, resolveRenderVersion, type Site, type SiteSettings, type SiteVersion } from '@typeroll/shared';
import { getStore } from '../datastore';
import { decryptSecret, encryptSecret, isSecretCryptoConfigured } from '../secret-crypto';
import { withoutRedirects } from '../net/no-redirect.mjs';
import { formSubmitUrl } from '../forms-signing';

export const TURNSTILE_RESPONSE_FIELD = 'cf-turnstile-response';
export const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const KEY_PATTERN = /^[0-9A-Za-z_-]{10,128}$/;
const MAX_RESPONSE_CHARS = 2048;

export interface SiteTurnstile {
  site_key: string;
  secret_encrypted: string;
  updated_at: string;
}

interface FormProtection {
  site_key: string;
  enforced_at: string;
}

export class FormSpamProtectionError extends Error {
  constructor(message: string, readonly status = 400, readonly code = 'invalid_spam_protection') { super(message); }
}

const protectionPath = (orgId: string, siteId: string, formId: string) => `${paths.site(orgId, siteId)}/form_protection/${formId}`;

/** The public site key that published forms render, or null when the site has no widget of its own. */
export function publicTurnstileSiteKey(site: Pick<Site, 'form_turnstile'> | null | undefined): string | null {
  const key = site?.form_turnstile?.site_key;
  return typeof key === 'string' && KEY_PATTERN.test(key) ? key : null;
}

/** The installation's widget, or null when the operator has not configured one. */
export function platformTurnstile(): { siteKey: string; secret: string } | null {
  const siteKey = process.env.FORMS_TURNSTILE_SITE_KEY?.trim() ?? '';
  const secret = process.env.FORMS_TURNSTILE_SECRET_KEY?.trim() ?? '';
  return KEY_PATTERN.test(siteKey) && KEY_PATTERN.test(secret) ? { siteKey, secret } : null;
}

/** The forms service's hostname: the only hostname of the installation's widget. */
export function formsServiceHostname(): string | null {
  try { return new URL(formSubmitUrl()).hostname || null; } catch { return null; }
}

/** The frame that shows the installation's widget for one page view (its ticket nonce is the cData). */
export function turnstileFrameUrl(nonce: string): string {
  const url = new URL('turnstile-frame', formSubmitUrl());
  url.searchParams.set('cdata', nonce);
  return url.href;
}

/** The site's content filter: on unless the site turned it off. */
export function contentFilterEnabled(site: Pick<Site, 'form_spam_filter'> | null | undefined): boolean {
  return site?.form_spam_filter !== 'off';
}

export type SpamProtectionMode = 'own_widget' | 'platform' | 'server_only';

function modeFor(site: Pick<Site, 'form_turnstile'> | null | undefined): SpamProtectionMode {
  if (publicTurnstileSiteKey(site)) return 'own_widget';
  return platformTurnstile() ? 'platform' : 'server_only';
}

export async function readFormSpamProtection(orgId: string, siteId: string) {
  const store = getStore();
  const [site, main, settings] = await Promise.all([
    store.getDoc<Site>(paths.site(orgId, siteId)),
    store.getDoc<SiteVersion>(paths.version(orgId, siteId, MAIN_VERSION_ID)),
    store.getDoc<SiteSettings>(paths.settings(orgId, siteId)),
  ]);
  const config = site?.form_turnstile ?? null;
  const enforced = config
    ? (await store.listDocs<FormProtection & { id: string }>(`${paths.site(orgId, siteId)}/form_protection`))
      .filter(entry => entry.site_key === config.site_key)
      .map(entry => ({ form_id: entry.id, enforced_at: entry.enforced_at }))
    : [];
  const liveVersion = typeof main?.last_deployed_render_version === 'number' ? main.last_deployed_render_version : null;
  return {
    // The check that forms on render version 35 pages run.
    mode: modeFor(site),
    platform_turnstile_available: platformTurnstile() !== null,
    // The site's own widget (null: none).
    provider: config ? 'turnstile' as const : null,
    site_key: config?.site_key ?? null,
    secret_key: config ? { set: true } : null,
    updated_at: config?.updated_at ?? null,
    crypto_configured: isSecretCryptoConfigured(),
    content_filter: contentFilterEnabled(site) ? 'standard' as const : 'off' as const,
    // Whether the site has live pages at all. A site that was never published has none to upgrade.
    live_pages_published: liveVersion !== null || Boolean(main?.last_deployed_at),
    // The render version the next publication is built with.
    site_render_version: resolveRenderVersion(settings?.render_version),
    // What the live pages carry. null: never published, or deployed before Typeroll recorded it (live_pages_published tells which).
    live_render_version: liveVersion,
    live_pages_have_ticket: liveVersion !== null && liveVersion >= 35,
    // Pages before render version 35 that carry the site's widget require
    // its answer; these forms required one because an answer arrived.
    own_widget_required_on_older_pages: config ? await ownWidgetPublished(orgId, siteId, config) : false,
    enforced_forms: enforced,
  };
}

type Verify = 'ok' | 'invalid' | 'unavailable';

export interface TurnstileVerification {
  result: Verify;
  codes: string[];
  hostname?: string;
  cdata?: string;
}

/** Ask Cloudflare whether a widget answer is valid. Network or provider failure is 'unavailable', never 'invalid'. */
export async function verifyTurnstileResponse(secret: string, response: string, remoteIp: string | null, fetchImpl: typeof fetch = fetch): Promise<TurnstileVerification> {
  if (!response || response.length > MAX_RESPONSE_CHARS) return { result: 'invalid', codes: ['invalid-input-response'] };
  const body = new URLSearchParams({ secret, response });
  if (remoteIp) body.set('remoteip', remoteIp);
  try {
    const reply = await withoutRedirects(fetchImpl)(TURNSTILE_VERIFY_URL, { method: 'POST', body, redirect: 'manual', signal: AbortSignal.timeout(8000) });
    if (!reply.ok) return { result: 'unavailable', codes: [`http_${reply.status}`] };
    const json = await reply.json() as { success?: boolean; 'error-codes'?: unknown; hostname?: unknown; cdata?: unknown };
    const codes = Array.isArray(json['error-codes']) ? json['error-codes'].filter((code): code is string => typeof code === 'string') : [];
    const details = {
      ...(typeof json.hostname === 'string' ? { hostname: json.hostname } : {}),
      ...(typeof json.cdata === 'string' ? { cdata: json.cdata } : {}),
    };
    if (json.success === true) return { result: 'ok', codes, ...details };
    // Cloudflare's own failure says nothing about the visitor.
    if (codes.includes('internal-error')) return { result: 'unavailable', codes };
    return { result: 'invalid', codes, ...details };
  } catch (error) {
    logSkipped('turnstile/verifyTurnstileResponse/withoutRedirects', error);
    return { result: 'unavailable', codes: ['network'] };
  }
}

export async function saveFormSpamProtection(orgId: string, siteId: string, body: unknown, fetchImpl: typeof fetch = fetch) {
  const input = body as { provider?: unknown; site_key?: unknown; secret_key?: unknown; content_filter?: unknown } | null;
  if (!input || typeof input !== 'object') throw new FormSpamProtectionError('Send { provider: "turnstile", site_key, secret_key } for the site\'s own Turnstile widget, or { content_filter: "standard" | "off" }.');
  const store = getStore();
  const path = paths.site(orgId, siteId);
  const site = await store.getDoc<Site>(path);
  if (!site) throw new FormSpamProtectionError('Site not found.', 404, 'not_found');
  const patch: Partial<Site> = {};
  if (input.content_filter !== undefined) {
    if (input.content_filter !== 'standard' && input.content_filter !== 'off') throw new FormSpamProtectionError('content_filter must be "standard" or "off".');
    patch.form_spam_filter = input.content_filter === 'off' ? 'off' : null;
  }
  if (input.provider !== undefined || input.site_key !== undefined || input.secret_key !== undefined) {
    if (input.provider !== 'turnstile') throw new FormSpamProtectionError('provider must be "turnstile".');
    if (typeof input.site_key !== 'string' || !KEY_PATTERN.test(input.site_key.trim())) throw new FormSpamProtectionError('site_key must be the Turnstile widget\'s site key.');
    if (!isSecretCryptoConfigured()) throw new FormSpamProtectionError('This server cannot store secrets (INTEGRATIONS_SECRET_KEY is missing).', 503, 'crypto_not_configured');
    const siteKey = input.site_key.trim();
    const masked = input.secret_key && typeof input.secret_key === 'object' && (input.secret_key as { set?: unknown }).set === true;
    let secretEncrypted: string;
    if (input.secret_key === undefined || masked) {
      if (!site.form_turnstile || site.form_turnstile.site_key !== siteKey) throw new FormSpamProtectionError('secret_key is required for a new site key.');
      secretEncrypted = site.form_turnstile.secret_encrypted;
    } else {
      if (typeof input.secret_key !== 'string' || !KEY_PATTERN.test(input.secret_key.trim())) throw new FormSpamProtectionError('secret_key must be the Turnstile widget\'s secret key.');
      const secret = input.secret_key.trim();
      // A made-up answer tells a wrong secret apart from a valid one without a visitor.
      const check = await verifyTurnstileResponse(secret, 'typeroll-secret-check', null, fetchImpl);
      if (check.codes.includes('invalid-input-secret')) throw new FormSpamProtectionError('Cloudflare does not recognize this secret key. Copy it again from the Turnstile widget.', 400, 'invalid_turnstile_secret');
      secretEncrypted = encryptSecret(secret);
    }
    const unchanged = site.form_turnstile?.site_key === siteKey && site.form_turnstile.secret_encrypted === secretEncrypted;
    patch.form_turnstile = unchanged ? site.form_turnstile! : { site_key: siteKey, secret_encrypted: secretEncrypted, updated_at: new Date().toISOString() };
  }
  if (!Object.keys(patch).length) throw new FormSpamProtectionError('Send { provider: "turnstile", site_key, secret_key } or { content_filter }.');
  await store.updateDoc(path, patch);
  return {
    ...(await readFormSpamProtection(orgId, siteId)),
    ...(patch.form_turnstile ? {
      next_step: 'Publish the site. Forms on render version 35 use this widget from their next page view; earlier render versions render it after the publication and require its answer from then on. Make sure the widget lists every hostname the site is served on.',
    } : {}),
  };
}

export async function removeFormSpamProtection(orgId: string, siteId: string) {
  await getStore().updateDoc(paths.site(orgId, siteId), { form_turnstile: null });
  return readFormSpamProtection(orgId, siteId);
}

/** True when the site's last live deployment carried this widget (see the header). */
async function ownWidgetPublished(orgId: string, siteId: string, config: SiteTurnstile): Promise<boolean> {
  const main = await getStore().getDoc<SiteVersion>(paths.version(orgId, siteId, MAIN_VERSION_ID));
  if (!main) return false;
  if (main.last_deployed_turnstile_site_key !== undefined) return main.last_deployed_turnstile_site_key === config.site_key;
  // Deployed before the key was recorded: the content cutoff is taken before
  // the build reads the key, so a key saved earlier is in its pages.
  const builtAt = Date.parse(main.last_deployed_content_at ?? main.last_deployed_at ?? '');
  const savedAt = Date.parse(config.updated_at);
  return Number.isFinite(builtAt) && Number.isFinite(savedAt) && savedAt < builtAt;
}

export interface SubmissionTurnstile { siteKey: string; secret: string; enforced: boolean }

/** The site's own widget for a submission from a page before render version 35, or null when the site has none. */
export async function turnstileForForm(orgId: string, siteId: string, formId: string): Promise<SubmissionTurnstile | null> {
  const store = getStore();
  const site = await store.getDoc<Site>(paths.site(orgId, siteId));
  const own = await ownTurnstile(site, siteId);
  if (!own) return null;
  const protection = await store.getDoc<FormProtection>(protectionPath(orgId, siteId, formId));
  const enforced = protection?.site_key === own.siteKey || await ownWidgetPublished(orgId, siteId, site!.form_turnstile!);
  return { ...own, enforced };
}

/** The site's own widget with its secret, or null. */
export async function ownTurnstile(site: Pick<Site, 'form_turnstile'> | null | undefined, siteId: string): Promise<{ siteKey: string; secret: string } | null> {
  const config = site?.form_turnstile;
  if (!config?.site_key || !config.secret_encrypted) return null;
  try { return { siteKey: config.site_key, secret: decryptSecret(config.secret_encrypted) }; }
  catch (error) {
    console.error(`[forms] Turnstile secret for site ${siteId} cannot be decrypted:`, error instanceof Error ? error.message : error);
    return null;
  }
}

/** Which check a new ticket asks for, and the public part the page needs. */
export async function ticketTurnstile(site: Pick<Site, 'form_turnstile'> | null | undefined, siteId: string, nonce: string): Promise<{ kind: 'site' | 'platform'; public: { site_key: string } | { frame_url: string } } | null> {
  const own = await ownTurnstile(site, siteId);
  if (own) return { kind: 'site', public: { site_key: own.siteKey } };
  if (platformTurnstile()) return { kind: 'platform', public: { frame_url: turnstileFrameUrl(nonce) } };
  return null;
}

/**
 * Verify the answer a render version 35 page sent for its ticket. The
 * installation's widget must have run on the forms service's hostname, and
 * either widget must carry the ticket's nonce when Cloudflare returns one.
 */
export async function verifyTicketTurnstile(kind: 'site' | 'platform', site: Pick<Site, 'form_turnstile'> | null | undefined, siteId: string, nonce: string, answer: string, remoteIp: string | null): Promise<TurnstileVerification> {
  const secret = kind === 'site' ? (await ownTurnstile(site, siteId))?.secret : platformTurnstile()?.secret;
  // The widget the ticket named is gone (removed or rotated since): nothing to verify against.
  if (!secret) return { result: 'unavailable', codes: ['widget_removed'] };
  const check = await verifyTurnstileResponse(secret, answer, remoteIp);
  if (check.result !== 'ok') return check;
  if (kind === 'platform') {
    const host = formsServiceHostname();
    if (!host || check.hostname !== host) return { ...check, result: 'invalid', codes: [...check.codes, 'hostname_mismatch'] };
  }
  // The frame always sets the nonce; a page's own widget does from render version 35.
  if (kind === 'platform' ? check.cdata !== nonce : check.cdata !== undefined && check.cdata !== nonce) return { ...check, result: 'invalid', codes: [...check.codes, 'cdata_mismatch'] };
  return check;
}

/** Called after a valid answer: this form's published pages carry the widget, so it is required from now on. */
export async function enforceTurnstileForForm(orgId: string, siteId: string, formId: string, siteKey: string) {
  await getStore().setDoc(protectionPath(orgId, siteId, formId), { site_key: siteKey, enforced_at: new Date().toISOString() });
}
