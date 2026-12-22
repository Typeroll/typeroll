// Generic, provider-agnostic connector config handling. Drives encryption,
// masking, and decryption purely from a provider's declared field schema, so
// none of this needs to change when a new provider is added.

import type { EmailConnector } from '@typeroll/shared';
import { encryptSecret, decryptSecret, SECRET_MASK } from '../secret-crypto';
import { getProvider, type EmailProviderField, type ResolvedEmailConfig } from './provider';
import './providers'; // ensure built-in providers are registered

/** A submitted secret is "new" only when it's a real value, not the echoed mask. */
function isNewSecret(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v !== SECRET_MASK;
}

/** Stable error code: the change needs its secrets entered again. */
export const EMAIL_SECRET_REQUIRED = 'email_secret_required';

/** A refusal of connector input, with an optional stable code for API callers. */
export class EmailConnectorInputError extends Error {
  constructor(message: string, readonly code?: string) { super(message); }
}

/** Compare a non-secret field as it would be used, so defaults and absent values match. */
function normalizedField(field: EmailProviderField, value: unknown): string {
  if (field.type === 'number') return String(value === '' || value == null ? field.default : Number(value));
  if (field.type === 'boolean') return String(Boolean(value ?? field.default));
  return String(value ?? field.default ?? '');
}

/**
 * Build a stored EmailConnector from UI input, encrypting new secrets.
 *
 * A stored secret is reused (when the client re-sends the mask sentinel or
 * omits the field) only while the provider type and every non-secret field are
 * unchanged. Otherwise a caller who cannot read the secret could point it at a
 * host or account they control, so the secret must be entered again and the
 * input is refused with code `email_secret_required`.
 */
export function buildConnector(
  type: string,
  from: string,
  replyTo: string | undefined,
  incoming: Record<string, unknown>,
  existing: EmailConnector | undefined,
): EmailConnector | EmailConnectorInputError {
  const provider = getProvider(type);
  if (!provider) return new EmailConnectorInputError(`Unknown email provider "${type}"`);
  if (!from.trim()) return new EmailConnectorInputError('A "from" address is required');

  const config: Record<string, unknown> = {};
  for (const f of provider.fields) {
    if (f.secret) continue;
    const raw = incoming[f.key];
    let v: unknown = raw;
    if (f.type === 'number') v = raw === '' || raw == null ? f.default : Number(raw);
    else if (f.type === 'boolean') v = Boolean(raw);
    if (f.required && (v === undefined || v === null || v === '')) return new EmailConnectorInputError(`${f.label} is required`);
    if (v !== undefined) config[f.key] = v;
  }
  const sameConnection = existing?.type === type && provider.fields.every(f =>
    f.secret || normalizedField(f, config[f.key]) === normalizedField(f, existing.config?.[f.key]));
  for (const f of provider.fields) {
    if (!f.secret) continue;
    const raw = incoming[f.key];
    const encKey = `${f.key}_enc`;
    const stored = existing?.config?.[encKey];
    if (isNewSecret(raw)) config[encKey] = encryptSecret(raw);
    else if (stored !== undefined && sameConnection) config[encKey] = stored;
    else if (stored !== undefined || f.required) {
      return new EmailConnectorInputError(stored !== undefined
        ? `Enter the ${f.label.toLowerCase()} again: the stored one is kept only while the provider and its connection settings are unchanged`
        : `${f.label} is required`, EMAIL_SECRET_REQUIRED);
    }
  }

  // Optional provider hook for checks the field schema cannot express (e.g. SMTP ports).
  const invalid = (provider as { validateConfig?: (values: Record<string, unknown>) => string | null }).validateConfig?.(config);
  if (invalid) return new EmailConnectorInputError(invalid);

  const connector: EmailConnector = { type, from: from.trim(), config };
  if (replyTo && replyTo.trim()) connector.reply_to = replyTo.trim();
  return connector;
}

/** Stable error code: a secret was sent where only the other fields are accepted. */
export const EMAIL_SECRET_NOT_ACCEPTED = 'email_secret_not_accepted';

export interface PreparedConnector { type: string; from: string; reply_to?: string; config: Record<string, unknown> }

/**
 * The connector's settings without its secrets, validated as when it is saved. A secret is refused rather than
 * dropped: the caller must know that it was sent somewhere it may be read again.
 */
export function prepareConnector(type: string, from: string, replyTo: string | undefined, incoming: Record<string, unknown>): PreparedConnector | EmailConnectorInputError {
  const secrets = (getProvider(type)?.fields ?? []).filter(field => field.secret);
  const sent = secrets.find(field => isNewSecret(incoming[field.key]));
  if (sent) return new EmailConnectorInputError(`${sent.label} cannot be sent with enter_secrets_in_portal. Leave it out; it is entered in the portal. Replace it if it was shared in a conversation.`, EMAIL_SECRET_NOT_ACCEPTED);
  const connector = buildConnector(type, from, replyTo, { ...incoming, ...Object.fromEntries(secrets.map(field => [field.key, 'entered in the portal'])) }, undefined);
  if (connector instanceof EmailConnectorInputError) return connector;
  return { ...connector, config: Object.fromEntries(Object.entries(connector.config).filter(([key]) => !secrets.some(field => `${field.key}_enc` === key))) };
}

/** Labels and keys of the secrets a prepared connector waits for. */
export function connectorSecrets(type: string): Array<{ key: string; label: string; required: boolean }> {
  return (getProvider(type)?.fields ?? []).filter(field => field.secret).map(field => ({ key: field.key, label: field.label, required: field.required === true }));
}

export interface MaskedConnector {
  type: string;
  from: string;
  reply_to: string;
  /** field key → raw value (non-secret) or { set: boolean } (secret). */
  config: Record<string, unknown>;
}

/** Connector → UI-safe shape: never includes ciphertext or plaintext secrets. */
export function maskConnector(c: EmailConnector | undefined): MaskedConnector | null {
  if (!c) return null;
  const provider = getProvider(c.type);
  const config: Record<string, unknown> = {};
  for (const f of provider?.fields ?? []) {
    if (f.secret) config[f.key] = { set: Boolean(c.config?.[`${f.key}_enc`]) };
    else config[f.key] = c.config?.[f.key] ?? '';
  }
  return { type: c.type, from: c.from, reply_to: c.reply_to ?? '', config };
}

/** Connector → decrypted config for sending. Throws if a secret can't decrypt. */
export function resolveConnector(c: EmailConnector): ResolvedEmailConfig | string {
  const provider = getProvider(c.type);
  if (!provider) return `Unknown email provider "${c.type}"`;
  const values: Record<string, unknown> = {};
  for (const f of provider.fields) {
    if (f.secret) {
      const enc = c.config?.[`${f.key}_enc`];
      values[f.key] = typeof enc === 'string' && enc ? decryptSecret(enc) : '';
    } else {
      values[f.key] = c.config?.[f.key] ?? f.default ?? '';
    }
  }
  return { from: c.from, replyTo: c.reply_to, values };
}
