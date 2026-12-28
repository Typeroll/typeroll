import { readOrganizationAccess } from '../organization-access';
// Site email settings shared by the portal (Settings → Email & notifications), the v1 API and
// MCP: the outgoing email connector used for form notifications, its test
// send, and incoming email forwarding. Each surface checks admin permission
// itself and then calls these functions, so validation, secret handling and
// masking cannot drift between them.
//
// Secrets are encrypted at rest with INTEGRATIONS_SECRET_KEY and never
// returned: reads mask them as `{ set: boolean }`. A write keeps a stored
// secret when the field is omitted or carries the mask, but only while the
// provider type and every non-secret field are unchanged; otherwise the write
// is refused with code `email_secret_required` until the secret is re-entered.

import { escapeHtml, paths, type SiteIntegrations } from '@typeroll/shared';
import { getStore } from '../datastore';
import { isSecretCryptoConfigured } from '../secret-crypto';
import { providerDescriptors, sendViaConnector } from './index';
import { buildConnector, connectorSecrets, EmailConnectorInputError, maskConnector, prepareConnector } from './connector-config';
import { DeliveryError, reserveDailyTransactionalMail } from './delivery';
import { setInboundRoute, siteInboundRoutes } from './inbound';
import { resolveSmtpHost, SmtpConfigError } from './providers/smtp';
import { bulkEmailPolicy, readSiteEmailConfiguration, resolveSiteEmailConnector } from './configuration';
import { translator } from '../../i18n';
import { siteMailLanguage } from '../mail-language';
import { formSiteLanguage } from '../forms/default-texts';

/** A refusal with the HTTP status every surface reports it with. */
export class EmailSettingsError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) { super(message); }
}

/** The connector (secrets masked), the available providers and whether secrets can be saved. */
export async function readEmailSettings(orgId: string, siteId: string) {
  const configuration = await readSiteEmailConfiguration(orgId, siteId);
  const doc = configuration.document;
  const access = await readOrganizationAccess(orgId);
  return {
    own_smtp_required: access.own_smtp,
    email: configuration.source === 'organization' && configuration.connector ? { type: configuration.connector.type, from: configuration.connector.from, reply_to: configuration.connector.reply_to ?? '', config: {} } : maskConnector(configuration.connector ?? undefined),
    source: configuration.source,
    site_email: maskConnector(doc?.email),
    organization_email: { available: configuration.organization_available, from: configuration.organization_from },
    bulk_email: configuration.policy,
    providers: providerDescriptors().filter(provider => !access.own_smtp || provider.type === 'smtp'),
    crypto_configured: isSecretCryptoConfigured(),
    // Omitted when nothing is prepared, so other answers keep their shape.
    ...(doc?.prepared_email ? { prepared_email: { ...doc.prepared_email, reply_to: doc.prepared_email.reply_to ?? '', secrets: connectorSecrets(doc.prepared_email.type) } } : {}),
  };
}

export interface EmailSettingsInput {
  source?: unknown;
  bulk_email?: unknown;
  type?: unknown;
  from?: unknown;
  reply_to?: unknown;
  config?: unknown;
  /** Store the account without its secrets; a person enters them in the portal. The current account keeps sending until then. */
  enter_secrets_in_portal?: unknown;
  /** Remove a prepared account. The current account is not touched. */
  discard_prepared?: unknown;
}

const emailHostError = async (host: unknown): Promise<EmailSettingsError | null> => {
  // Refuse internal relays up front; sending re-resolves and pins the address.
  try { await resolveSmtpHost(String(host ?? '')); return null; }
  catch (error) { return new EmailSettingsError(error instanceof SmtpConfigError ? error.message : 'SMTP host is not allowed', 400); }
};

/** Validate and store the connector; returns it masked. */
export async function saveEmailSettings(orgId: string, siteId: string, body: EmailSettingsInput | null) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new EmailSettingsError('Invalid JSON body', 400);
  if (body.type === undefined && [body.from, body.reply_to, body.config].some(value => value !== undefined)) throw new EmailSettingsError('Supply the provider type when changing account details', 400);
  const store = getStore(), path = paths.integrations(orgId, siteId), existing = await store.getDoc<SiteIntegrations>(path);
  if (body.discard_prepared === true) {
    if (Object.keys(body).length > 1) throw new EmailSettingsError('Send discard_prepared on its own', 400);
    if (!existing?.prepared_email) return readEmailSettings(orgId, siteId);
    const { prepared_email: _discarded, ...rest } = existing;
    if (!await store.compareAndReplaceDoc(path, existing, { ...rest, updated_at: new Date().toISOString() })) throw new EmailSettingsError('Email settings changed. Reload before saving.', 409);
    return readEmailSettings(orgId, siteId);
  }
  const preparing = body.enter_secrets_in_portal === true;
  if (preparing && body.type === undefined) throw new EmailSettingsError('Supply the provider type, the sender and the settings that are not secret', 400);
  if (preparing && (body.source !== undefined || body.bulk_email !== undefined)) throw new EmailSettingsError('Change the account source or campaign limits in a separate call', 400);
  let policy = existing?.bulk_email;
  if (body.bulk_email !== undefined) {
    const input = body.bulk_email as Record<string, unknown> | null;
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['daily_limit', 'minimum_interval_minutes'].includes(key)) ||
        input.daily_limit !== undefined && (!Number.isSafeInteger(input.daily_limit) || Number(input.daily_limit) < 0 || Number(input.daily_limit) > 10000) ||
        input.minimum_interval_minutes !== undefined && (!Number.isSafeInteger(input.minimum_interval_minutes) || Number(input.minimum_interval_minutes) < 1 || Number(input.minimum_interval_minutes) > 1440)) throw new EmailSettingsError('Use a daily campaign limit from 0 to 10000 and a sending interval from 1 to 1440 minutes', 400);
    policy = { ...bulkEmailPolicy(existing?.bulk_email), ...input } as NonNullable<SiteIntegrations['bulk_email']>;
  }
  const source = body.source ?? (body.type === undefined ? existing?.email_source ?? 'site' : 'site');
  if (!['site', 'organization', 'none'].includes(String(source))) throw new EmailSettingsError('Choose a site account or an authorized organization account', 400);
  if (body.source === 'organization' && !(await readSiteEmailConfiguration(orgId, siteId)).organization_available) throw new EmailSettingsError('The organization owner has not allowed this site to use the shared email account', 403);
  if (body.type === undefined) {
    if (body.bulk_email === undefined && body.source === undefined) throw new EmailSettingsError('Supply an email source or campaign sending policy', 400);
    if (!await store.compareAndReplaceDoc(path, existing, { ...(existing ?? {}), email_source: source, ...(policy ? { bulk_email: policy } : {}), updated_at: new Date().toISOString() })) throw new EmailSettingsError('Email settings changed. Reload before saving.', 409);
    return readEmailSettings(orgId, siteId);
  }
  if (source !== 'site') throw new EmailSettingsError('Shared account credentials can only be changed in Organization email settings', 400);
  if (!isSecretCryptoConfigured()) throw new EmailSettingsError('Email secrets cannot be saved: INTEGRATIONS_SECRET_KEY is not configured on the server.', 503);
  if ((await readOrganizationAccess(orgId)).own_smtp && body.type !== 'smtp') throw new EmailSettingsError('With free Cloud access, use your own SMTP account. Form submissions and webhooks work without email.', 400);
  const config = body.config ?? {};
  if (typeof config !== 'object' || Array.isArray(config) || config === null) {
    throw new EmailSettingsError('config must be an object of provider fields', 400);
  }
  if (preparing) {
    let prepared;
    try { prepared = prepareConnector(String(body.type), String(body.from ?? ''), body.reply_to != null ? String(body.reply_to) : undefined, config as Record<string, unknown>); }
    catch (error) { throw new EmailSettingsError(error instanceof Error ? error.message : 'The settings could not be checked', 500); }
    if (prepared instanceof EmailConnectorInputError) throw new EmailSettingsError(prepared.message, 400, prepared.code);
    const refused = prepared.type === 'smtp' ? await emailHostError(prepared.config.host) : null;
    if (refused) throw refused;
    const now = new Date().toISOString();
    if (!await store.compareAndReplaceDoc(path, existing, { ...(existing ?? {}), prepared_email: { ...prepared, prepared_at: now }, updated_at: now } satisfies SiteIntegrations)) throw new EmailSettingsError('Email settings changed. Reload before saving.', 409);
    return readEmailSettings(orgId, siteId);
  }
  let connector;
  try {
    connector = buildConnector(
      String(body.type ?? ''),
      String(body.from ?? ''),
      body.reply_to != null ? String(body.reply_to) : undefined,
      config as Record<string, unknown>,
      existing?.email,
    );
  } catch (error) {
    throw new EmailSettingsError(error instanceof Error ? error.message : 'Failed to encrypt secret', 500);
  }
  if (connector instanceof EmailConnectorInputError) throw new EmailSettingsError(connector.message, 400, connector.code);
  if (connector.type === 'smtp') {
    const refused = await emailHostError(connector.config.host);
    if (refused) throw refused;
  }
  // A saved account replaces a prepared one.
  const { prepared_email: _prepared, ...kept } = existing ?? {};
  if (!await store.compareAndReplaceDoc(path, existing, {
    ...kept,
    email: connector,
    email_source: 'site',
    ...(policy ? { bulk_email: policy } : {}),
    updated_at: new Date().toISOString(),
  } satisfies SiteIntegrations)) throw new EmailSettingsError('Email settings changed. Reload before saving.', 409);
  return readEmailSettings(orgId, siteId);
}

/** Disconnect the connector. Form email actions are skipped until one is configured again. */
export async function removeEmailSettings(orgId: string, siteId: string) {
  const store = getStore();
  const path = paths.integrations(orgId, siteId);
  const existing = await store.getDoc<SiteIntegrations>(path);
  if (!existing?.email && existing?.email_source !== 'organization') return { removed: false, email: null };
  if (existing.email_source === 'organization') {
    if (!await store.compareAndReplaceDoc(path, existing, { ...existing, email_source: 'none', updated_at: new Date().toISOString() })) throw new EmailSettingsError('Email settings changed. Reload before disconnecting.', 409);
    return { removed: true, email: null };
  }
  const { email: _removed, ...rest } = existing;
  if (!await store.compareAndReplaceDoc(path, existing, { ...rest, email_source: 'none', updated_at: new Date().toISOString() } satisfies SiteIntegrations)) throw new EmailSettingsError('Email settings changed. Reload before disconnecting.', 409);
  return { removed: true, email: null };
}

/** Stable error code: the test recipient is not exactly one email address. */
export const INVALID_TEST_RECIPIENT = 'invalid_test_recipient';
/** Quota sender for test sends, counted with the site's other transactional mail. */
const TEST_EMAIL_QUOTA_SENDER = 'site-settings-test-email';
const SINGLE_ADDRESS = /^[^\s@,;:<>"()[\]\\]+@[^\s@,;:<>"()[\]\\]+\.[^\s@,;:<>"()[\]\\]+$/;

/**
 * Send a test message through the stored connector: exactly one recipient
 * address, counted against the site's daily transactional mail quota, so the
 * test cannot relay mail to lists or bypass the limits other sends obey.
 */
export async function sendTestEmail(orgId: string, site: { id: string; name: string }, input: unknown) {
  const raw = (input as { to?: unknown } | null)?.to;
  if (raw === undefined || raw === null || raw === '') throw new EmailSettingsError('A recipient "to" is required for the test', 400, INVALID_TEST_RECIPIENT);
  const to = typeof raw === 'string' ? raw.trim() : '';
  if (typeof raw !== 'string' || /[\r\n]/.test(raw) || to.length > 254 || !SINGLE_ADDRESS.test(to)) {
    throw new EmailSettingsError('Enter exactly one email address as the test recipient', 400, INVALID_TEST_RECIPIENT);
  }
  const connector = await resolveSiteEmailConnector(orgId, site.id);
  if (!connector) throw new EmailSettingsError('No authorized email connector configured yet', 400);
  if ((await readOrganizationAccess(orgId)).own_smtp && connector.type !== 'smtp') throw new EmailSettingsError('Configure your own SMTP account with free Cloud access.', 400);
  let reserved: boolean;
  try { reserved = await reserveDailyTransactionalMail({ orgId, siteId: site.id }, TEST_EMAIL_QUOTA_SENDER); }
  catch (error) { throw new EmailSettingsError(error instanceof DeliveryError ? error.message : 'Mail quota is busy', error instanceof DeliveryError ? error.status : 503); }
  if (!reserved) throw new EmailSettingsError('Daily transactional mail limit reached', 429);
  try {
    // In the recipient's language, else the Site's (lib/mail-language.ts).
    const t = translator(await siteMailLanguage({ recipientEmail: to, siteLanguage: await formSiteLanguage(orgId, site.id) }));
    const res = await sendViaConnector(connector, {
      from: connector.from,
      to,
      subject: t('system.email.test.subject', { name: site.name }),
      html: `<p>${t('system.email.test.html_intro', { name: `<strong>${escapeHtml(site.name)}</strong>` })}</p><p>${t('system.email.test.html_working')}</p>`,
      text: t('system.email.test.text', { name: site.name }),
    });
    // Provider errors are fixed, classified messages (no raw transport text).
    if (!res.ok) throw new EmailSettingsError(res.error ?? 'Send failed', 502);
    return { ok: true as const, id: res.id };
  } catch (error) {
    if (error instanceof EmailSettingsError) throw error;
    throw new EmailSettingsError('Send failed', 502);
  }
}

function inboundError(error: unknown, fallback: string): EmailSettingsError {
  return error instanceof DeliveryError
    ? new EmailSettingsError(error.message, error.status)
    : new EmailSettingsError(fallback, 503);
}

/** Host-approved incoming email routes for the site and whether forwarding is enabled. */
export async function readIncomingEmailSettings(orgId: string, siteId: string, installationId?: string) {
  try {
    return { routes: await siteInboundRoutes(orgId, siteId, installationId) };
  } catch (error) {
    throw inboundError(error, 'Incoming email configuration is unavailable');
  }
}

/** Enable or disable forwarding for one approved route revision. */
export async function saveIncomingEmailSetting(orgId: string, siteId: string, body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new EmailSettingsError('Invalid incoming email settings', 400);
  try {
    await setInboundRoute(orgId, siteId, body as Record<string, unknown>);
  } catch (error) {
    throw inboundError(error, 'Could not save incoming email settings');
  }
  return readIncomingEmailSettings(orgId, siteId);
}
