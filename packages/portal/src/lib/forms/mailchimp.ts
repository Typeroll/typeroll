// The Mailchimp form action: add the person who submitted to an audience.
//
// Delivery bookkeeping (one short attempt in the request, then background
// retries) is shared with form webhooks, see ./webhook. This file knows what
// to send. The host is built from the API key's data centre, never from input.

import crypto from 'node:crypto';
import type { FormAction } from '@typeroll/shared';
import { decryptSecret } from '../secret-crypto';
import { safeFetch, type OutboundPolicy } from '../net/safe-fetch';
import type { ActionContext } from './actions';
import type { AttemptOutcome } from './webhook';

const API_KEY_RE = /^[A-Za-z0-9]{10,64}-([a-z]{2,4}[0-9]{1,3})$/;
const AUDIENCE_RE = /^[A-Za-z0-9]{6,20}$/;
const FIELD_RE = /^[a-z][a-z0-9_-]{0,62}$/;
const MERGE_TAG_RE = /^[A-Z][A-Z0-9_]{0,9}$/;
const MAX_TAGS = 10;
const POLICY: OutboundPolicy = { label: 'Mailchimp', timeoutMs: 8_000, maxBytes: 64 * 1024 };

export interface MailchimpConfig {
  api_key_enc: string;
  audience_id: string;
  email_field: string;
  consent_field?: string;
  merge_fields?: string;
  tags?: string;
  double_opt_in?: boolean;
}

/** The host part of a key, e.g. "us21"; null when the key is not a Mailchimp API key. */
export function mailchimpDataCenter(apiKey: string): string | null {
  return API_KEY_RE.exec(apiKey.trim())?.[1] ?? null;
}

const list = (value: unknown) => (Array.isArray(value) ? value : String(value ?? '').split(','))
  .map(entry => String(entry).trim()).filter(Boolean);

function parseMergeFields(value: unknown): Array<[string, string]> | string {
  const pairs: Array<[string, string]> = [];
  for (const entry of list(value)) {
    const [tag = '', field = '', ...rest] = entry.split('=').map(part => part.trim());
    if (rest.length || !MERGE_TAG_RE.test(tag.toUpperCase()) || !FIELD_RE.test(field)) return 'Mailchimp fields are written as TAG=form_field, for example: FNAME=first_name, LNAME=last_name';
    pairs.push([tag.toUpperCase(), field]);
  }
  return pairs;
}

/** Everything but the API key, checked and normalized; a string is the reason it was refused. */
export function parseMailchimpConfig(input: Record<string, unknown>, formFields?: string[]): Omit<MailchimpConfig, 'api_key_enc'> | string {
  const audience_id = String(input.audience_id ?? '').trim();
  if (!AUDIENCE_RE.test(audience_id)) return 'Mailchimp needs an audience ID (Audience → Settings → Audience name and defaults)';
  const email_field = String(input.email_field ?? '').trim();
  if (!FIELD_RE.test(email_field)) return 'Mailchimp needs the name of the form field that holds the email address';
  const consent_field = String(input.consent_field ?? '').trim();
  if (consent_field && !FIELD_RE.test(consent_field)) return 'The Mailchimp consent field must be a field name';
  const merge = parseMergeFields(input.merge_fields);
  if (typeof merge === 'string') return merge;
  const unknown = formFields && [email_field, ...(consent_field ? [consent_field] : []), ...merge.map(([, field]) => field)].find(field => !formFields.includes(field));
  if (unknown) return `Mailchimp refers to "${unknown}", which is not a field of this form`;
  const tags = [...new Set(list(input.tags))];
  if (tags.length > MAX_TAGS || tags.some(tag => tag.length > 100)) return `Mailchimp takes at most ${MAX_TAGS} tags of 100 characters here`;
  return {
    audience_id, email_field,
    ...(consent_field ? { consent_field } : {}),
    ...(merge.length ? { merge_fields: merge.map(([tag, field]) => `${tag}=${field}`).join(', ') } : {}),
    ...(tags.length ? { tags: tags.join(', ') } : {}),
    double_opt_in: input.double_opt_in !== false && input.double_opt_in !== 'false',
  };
}

const refused = (value: unknown) => value == null || value === false || value === 0
  || ['', 'false', 'no', 'off', '0'].includes(String(value).trim().toLowerCase());

/** The subscriber to send, or null when the form's consent field was not ticked. */
export function mailchimpPayload(config: MailchimpConfig, data: ActionContext['data']): string | null {
  if (config.consent_field && refused(data[config.consent_field])) return null;
  const email = String(data[config.email_field] ?? '').trim();
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Mailchimp needs an email address, and the submission has none');
  const merge = parseMergeFields(config.merge_fields);
  const merge_fields = Object.fromEntries((typeof merge === 'string' ? [] : merge)
    .flatMap(([tag, field]) => ['string', 'number', 'boolean'].includes(typeof data[field]) && data[field] !== '' ? [[tag, String(data[field])]] : []));
  return JSON.stringify({ email_address: email, merge_fields, tags: list(config.tags), double_opt_in: config.double_opt_in !== false });
}

/** What the delivery record shows. It never holds an address. */
export function mailchimpAddress(config: MailchimpConfig): string {
  return `https://api.mailchimp.com/3.0/lists/${config.audience_id}/members`;
}

/**
 * Add or update the subscriber, then set the tags. Both calls can be repeated
 * safely. Only a new subscriber gets a status, so a person who unsubscribed
 * stays unsubscribed. Classifies the result; never throws.
 */
export async function attemptMailchimp(action: FormAction, payload: string, timeoutMs: number): Promise<AttemptOutcome> {
  const config = action.config as unknown as MailchimpConfig;
  const deadline = Date.now() + timeoutMs;
  let apiKey: string;
  try { apiKey = decryptSecret(config.api_key_enc).trim(); } catch { return { kind: 'failed', error: 'The Mailchimp API key could not be read' }; }
  const dataCenter = mailchimpDataCenter(apiKey);
  if (!dataCenter || !AUDIENCE_RE.test(config.audience_id)) return { kind: 'failed', error: 'The Mailchimp settings are incomplete' };
  const person = JSON.parse(payload) as { email_address: string; merge_fields: Record<string, string>; tags: string[]; double_opt_in: boolean };
  const member = `https://${dataCenter}.api.mailchimp.com/3.0/lists/${config.audience_id}/members/${crypto.createHash('md5').update(person.email_address.toLowerCase()).digest('hex')}`;
  const send = async (method: string, url: string, body: unknown): Promise<AttemptOutcome> => {
    try {
      const response = await safeFetch(new URL(url), {
        method, redirect: 'manual',
        headers: { 'Content-Type': 'application/json', Authorization: `Basic ${Buffer.from(`typeroll:${apiKey}`).toString('base64')}` },
        body: JSON.stringify(body),
      }, { ...POLICY, timeoutMs: Math.max(1, deadline - Date.now()) });
      if (response.ok) {
        void response.body?.cancel().catch(() => {});
        return { kind: 'delivered', status: response.status };
      }
      // Only the short title: the detail text often repeats the address.
      const title = await response.json().then((value: { title?: unknown }) => typeof value?.title === 'string' ? value.title.slice(0, 100) : '').catch(() => '');
      const retryable = response.status >= 500 || response.status === 408 || response.status === 429;
      return { kind: retryable ? 'retry' : 'failed', status: response.status, error: `Mailchimp responded with HTTP ${response.status}${title ? ` (${title})` : ''}` };
    } catch {
      return { kind: 'retry', error: 'Mailchimp could not be reached' };
    }
  };
  const saved = await send('PUT', member, {
    email_address: person.email_address,
    status_if_new: person.double_opt_in ? 'pending' : 'subscribed',
    ...(Object.keys(person.merge_fields).length ? { merge_fields: person.merge_fields } : {}),
  });
  if (saved.kind !== 'delivered' || !person.tags.length) return saved;
  return send('POST', `${member}/tags`, { tags: person.tags.map(name => ({ name, status: 'active' })) });
}
