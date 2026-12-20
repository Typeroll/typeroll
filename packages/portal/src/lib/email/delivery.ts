import { logError, logFailure } from '../runtime/error-log';
import { createHash } from 'node:crypto';
import { readOrganizationAccess } from '../organization-access';
import { paths, type EmailConnector, type Site } from '@typeroll/shared';
import { getStore } from '../datastore';
import { sendViaConnector } from './index';
import type { EmailMessage, SendResult } from './types';
import { EMAIL_BODY_FORMATS, linkedTextToHtml, linkedTextToPlain, type EmailBodyFormat } from './linked-text';
import { DEFAULT_DELIVERY_GROUP, queueOptoutPath, queueRecipientDigest } from './optouts';
import { readSiteEmailConfiguration } from './configuration';

export type DeliveryStatus = 'dispatching' | 'accepted' | 'delivered' | 'failed' | 'unknown' | 'bounced' | 'complained';
export interface MailScope { orgId: string; siteId: string; installationId: string }
export interface DeliveryReceipt extends MailScope {
  category?: 'transactional' | 'bulk';
  id: string; fingerprint: string; recipient_digest: string; provider: string;
  provider_id?: string; status: DeliveryStatus; attempts: number; created_at: string;
  updated_at: string; events: Array<{ id: string; type: string; at: string }>;
}
export class DeliveryError extends Error {
  constructor(message: string, readonly status: number, readonly retry_after?: number) { super(message); }
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const base = (scope: Pick<MailScope, 'orgId' | 'siteId'>) => paths.site(scope.orgId, scope.siteId);
const receiptPath = (scope: MailScope, id: string) => `${base(scope)}/mail_deliveries/${id}`;
const suppressionPath = (scope: MailScope, digest: string) => `${base(scope)}/mail_suppressions/${digest}`;
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/**
 * Whether a bounce or complaint suppressed this address for the site. A
 * suppression's id digests the Organization and site it was recorded under,
 * and its body holds no address to re-key it with, so a site moved by a
 * transfer also checks the identities it had before (`Site.transferred_from`).
 */
export async function isSuppressedRecipient(scope: Pick<MailScope, 'orgId' | 'siteId'>, address: string): Promise<boolean> {
  const store = getStore();
  const email = address.trim().toLowerCase();
  if (await store.getDoc(`${base(scope)}/mail_suppressions/${hash(`${scope.orgId}\0${scope.siteId}\0${email}`)}`)) return true;
  const site = await store.getDoc<Site>(paths.site(scope.orgId, scope.siteId));
  for (const before of site?.transferred_from ?? []) {
    if (await store.getDoc(`${base(scope)}/mail_suppressions/${hash(`${before.org_id}\0${before.site_id}\0${email}`)}`)) return true;
  }
  return false;
}
/** Transactional mail one site may send per UTC day, across all senders. */
export const DAILY_TRANSACTIONAL_SITE_LIMIT = 500;
/** Transactional mail one sender (an app installation, or Forms to submitted addresses) may send per site per UTC day. */
export const DAILY_TRANSACTIONAL_SENDER_LIMIT = 100;
const dailyQuotaPath = (scope: Pick<MailScope, 'orgId' | 'siteId'>, bulk: boolean, day: string) =>
  `${base(scope)}/${bulk ? 'mail_bulk_quotas' : 'mail_quotas'}/${day}`;

export function publicReceipt(receipt: DeliveryReceipt) {
  return { message_id: receipt.id, status: receipt.status,
    category: receipt.category ?? 'transactional',
    accepted: ['accepted', 'delivered', 'bounced', 'complained'].includes(receipt.status),
    delivered: receipt.status === 'delivered', attempts: receipt.attempts,
    created_at: receipt.created_at, updated_at: receipt.updated_at, events: receipt.events };
}

export async function readDelivery(scope: MailScope, id: string): Promise<DeliveryReceipt | null> {
  if (!/^[a-f0-9]{64}$/.test(id)) return null;
  const receipt = await getStore().getDoc<DeliveryReceipt>(receiptPath(scope, id));
  return receipt?.installationId === scope.installationId ? receipt : null;
}

/** The receipt id of an idempotency key: it digests the Organization and site the mail was sent from. */
export const deliveryId = (scope: MailScope, key: string) => hash(JSON.stringify([scope.orgId, scope.siteId, scope.installationId, key]));

/**
 * Every receipt id the key may have had on this site, the current one first.
 * Receipts keep their ids when a transfer moves the site, so a site moved by a
 * transfer also derives the ids from the identities it had before
 * (`Site.transferred_from`), as isSuppressedRecipient does for suppressions.
 */
export async function deliveryIds(scope: MailScope, key: string): Promise<string[]> {
  const site = await getStore().getDoc<Site>(paths.site(scope.orgId, scope.siteId));
  const ids = [deliveryId(scope, key)];
  for (const before of [...site?.transferred_from ?? []].reverse()) {
    if (typeof before?.org_id !== 'string' || typeof before.site_id !== 'string') continue;
    const id = deliveryId({ ...scope, orgId: before.org_id, siteId: before.site_id }, key);
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

async function firstDelivery(scope: MailScope, ids: string[]): Promise<DeliveryReceipt | null> {
  for (const id of ids) {
    const receipt = await readDelivery(scope, id);
    if (receipt) return receipt;
  }
  return null;
}

/** The receipt of an idempotency key on this site, also one sent before the site was transferred here. */
export async function readDeliveryByKey(scope: MailScope, key: string): Promise<DeliveryReceipt | null> {
  return firstDelivery(scope, await deliveryIds(scope, key));
}

/** One durable reservation, one sender. Uncertain sends are never reclaimed by a timer. */
export async function sendApplicationEmail(scope: MailScope,
  input: { idempotency_key: string; to: string; subject: string; text: string; format?: EmailBodyFormat; calendar?: EmailMessage['calendar'] },
  dependencies: { send?: (connector: EmailConnector, message: EmailMessage) => Promise<SendResult>; sleep?: typeof pause; forwarding?: { replyTo: string }; deliveryGroup?: string; category?: 'transactional' | 'bulk' } = {},
): Promise<DeliveryReceipt> {
  if (typeof input.idempotency_key !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/.test(input.idempotency_key)) throw new DeliveryError('idempotency_key must contain 16–100 letters, digits, underscores or hyphens', 400);
  if(input.calendar && (typeof input.calendar!=='object'||typeof input.calendar.content!=='string'||Buffer.byteLength(input.calendar.content)>64*1024||
    typeof input.calendar.filename!=='string'||!/^[A-Za-z0-9_-]{1,80}\.ics$/.test(input.calendar.filename)||
    !input.calendar.content.startsWith('BEGIN:VCALENDAR\r\n')||!input.calendar.content.endsWith('END:VCALENDAR\r\n')||/[\u0000]/.test(input.calendar.content)))throw new DeliveryError('Invalid calendar attachment',400);
  if (input.format !== undefined && !EMAIL_BODY_FORMATS.includes(input.format)) throw new DeliveryError(`format must be one of: ${EMAIL_BODY_FORMATS.join(', ')}`, 400);
  const linked = input.format === 'linked_text';
  // Structural callers can contain routing metadata. Persist only the scope IDs.
  scope = { orgId: scope.orgId, siteId: scope.siteId, installationId: scope.installationId };
  const store = getStore();
  const configuration = await readSiteEmailConfiguration(scope.orgId, scope.siteId);
  if (!configuration.connector) throw new DeliveryError('Site email delivery is not configured', 409);
  const connector = configuration.connector, bulk = dependencies.category === 'bulk';
  // A key used before the site was transferred here finds that receipt, never a second send.
  const ids = await deliveryIds(scope, input.idempotency_key), id = ids[0]!;
  const path = receiptPath(scope, id);
  const fingerprint = hash(JSON.stringify([input.to.trim().toLowerCase(), input.subject, input.text, ...(input.calendar ? [input.calendar] : []), ...(dependencies.forwarding ? [dependencies.forwarding] : []), ...(linked ? ['format:linked_text'] : []), ...(bulk ? ['category:bulk', dependencies.deliveryGroup ?? null] : [])]));
  const recipient = hash(`${scope.orgId}\0${scope.siteId}\0${input.to.trim().toLowerCase()}`);
  // Bulk mail always checks an opt-out, in the default group when it names
  // none. Transactional mail checks one only when it names a group. The
  // fingerprint keeps the group as given, so existing receipts stay idempotent.
  const optoutGroup = dependencies.deliveryGroup ?? (bulk ? DEFAULT_DELIVERY_GROUP : undefined);
  const groupOptout = optoutGroup ? queueOptoutPath(scope, queueRecipientDigest(scope, optoutGroup, input.to)) : null;
  const now = new Date().toISOString();
  const receipt: DeliveryReceipt = { ...scope, id, fingerprint, category: bulk ? 'bulk' : 'transactional', recipient_digest: recipient, provider: connector.type,
    status: 'dispatching', attempts: 0, created_at: now, updated_at: now, events: [] };
  let reserved = false;
  for (let attempt = 0; attempt < 8; attempt++) {
    const existing = await firstDelivery(scope, ids);
    if (existing) {
      if (existing.fingerprint !== fingerprint) throw new DeliveryError('idempotency_key was already used for a different message', 409);
      return existing;
    }
    // Enforce at the shared sender too: app intake/review mail must not bypass
    // the host's own-SMTP requirement. Existing receipts remain readable.
    if ((await readOrganizationAccess(scope.orgId)).own_smtp && connector.type !== 'smtp') {
      throw new DeliveryError('Configure your own SMTP account to send email with free Cloud access. Saved form answers and webhooks are unaffected.', 409);
    }
    if (await isSuppressedRecipient(scope, input.to)) throw new DeliveryError('This destination is suppressed after a bounce or complaint', 409);
    if (groupOptout && await store.getDoc(groupOptout)) throw new DeliveryError('This destination opted out of this email category', 409);
    const quotaPath = dailyQuotaPath(scope, bulk, now.slice(0, 10));
    const quota = await store.getDoc<{ total: number; installations: Record<string, number> }>(quotaPath);
    const installationKey = hash(scope.installationId);
    const total = quota?.total ?? 0;
    const count = quota?.installations?.[installationKey] ?? 0;
    if (bulk ? total >= configuration.policy.daily_limit : total >= DAILY_TRANSACTIONAL_SITE_LIMIT || count >= DAILY_TRANSACTIONAL_SENDER_LIMIT) throw new DeliveryError(bulk ? 'Daily campaign mail limit reached' : 'Daily transactional mail limit reached', 429);
    const pacingPath = `${base(scope)}/mail_bulk_pacing/default`;
    const pacing = bulk ? await store.getDoc<{ next_at: number }>(pacingPath) : null;
    if (pacing && pacing.next_at > Date.now()) throw new DeliveryError('Campaign email interval has not elapsed', 429, Math.ceil((pacing.next_at - Date.now()) / 1000));
    // The event route lives in the global object and cannot share the site's
    // conditional commit. Its content is derived from the id, so writing it
    // first is safe to repeat; a route without a receipt matches no event.
    await store.createDocIfMissing(`mail_delivery_routes/${id}`, { ...scope, id });
    reserved = await store.compareAndReplaceDoc(path, null, receipt, [
      { path: quotaPath, expected: quota, replace: true, data: { total: total + 1, installations: { ...quota?.installations, [installationKey]: count + 1 } } },
      { path: suppressionPath(scope, recipient), expected: null, data: {}, guardOnly: true },
      ...(groupOptout ? [{ path: groupOptout, expected: null, data: {}, guardOnly: true }] : []),
      ...(bulk ? [
        { path: pacingPath, expected: pacing, replace: true, data: { next_at: Date.now() + configuration.policy.minimum_interval_minutes * 60000 } },
        { path: paths.integrations(scope.orgId, scope.siteId), expected: configuration.document, data: {}, guardOnly: true },
      ] : []),
    ]);
    if (reserved) break;
  }
  if (!reserved) throw new DeliveryError('Mail reservation is busy; retry with the same idempotency_key', 409);
  const mail = { org_id: scope.orgId, site_id: scope.siteId, delivery: id };
  const send = dependencies.send ?? sendViaConnector;
  for (let attempt = 1; attempt <= 3; attempt++) {
    await store.updateDoc(path, { attempts: attempt });
    let result: SendResult, threw = false;
    try { result = await send(connector, { from: '', to: input.to, subject: input.subject, text: linked ? linkedTextToPlain(input.text) : input.text, ...(linked ? { html: linkedTextToHtml(input.text) } : {}), ...(input.calendar?{calendar:input.calendar}:{}), deliveryId: id, ...(dependencies.forwarding ? { replyTo: dependencies.forwarding.replyTo, forwarded: true } : {}) }); }
    catch (error) { logError('mail_send_failed', error, { ...mail, attempt }); threw = true; result = { ok: false, failure: 'unknown' }; }
    if (!result.ok && !threw) logFailure('mail_send_failed', result.error ?? result.failure, { ...mail, attempt, failure: result.failure });
    if (!result.ok && result.failure === 'retryable_rejection' && attempt < 3) {
      await (dependencies.sleep ?? pause)(attempt * 250);
      continue;
    }
    const status: DeliveryStatus = result.ok ? 'accepted' : result.failure === 'rejected' || result.failure === 'retryable_rejection' ? 'failed' : 'unknown';
    // A signed provider event may win the race against this HTTP response.
    await store.compareAndUpdateDoc<DeliveryReceipt>(path, current => current.status === 'dispatching', {
      status, updated_at: new Date().toISOString(), ...(result.id ? { provider_id: result.id } : {}),
    });
    return (await readDelivery(scope, id))!;
  }
  throw new DeliveryError('Mail dispatch did not complete', 502);
}

/**
 * Count one message from `sender` against the site's daily transactional
 * quota, the record sendApplicationEmail uses. False when the site or the
 * sender has reached its limit. For mail sent outside sendApplicationEmail.
 */
export async function reserveDailyTransactionalMail(scope: Pick<MailScope, 'orgId' | 'siteId'>, sender: string,
  senderLimit = DAILY_TRANSACTIONAL_SENDER_LIMIT, now = new Date()): Promise<boolean> {
  const store = getStore();
  const path = dailyQuotaPath(scope, false, now.toISOString().slice(0, 10));
  const key = hash(sender);
  for (let attempt = 0; attempt < 8; attempt++) {
    const quota = await store.getDoc<{ total: number; installations: Record<string, number> }>(path);
    const total = quota?.total ?? 0;
    const count = quota?.installations?.[key] ?? 0;
    if (total >= DAILY_TRANSACTIONAL_SITE_LIMIT || count >= senderLimit) return false;
    if (await store.compareAndReplaceDoc(path, quota, { total: total + 1, installations: { ...quota?.installations, [key]: count + 1 } })) return true;
  }
  throw new DeliveryError('Mail quota is busy', 409);
}

/** Called only after the provider's event envelope has been authenticated. */
export async function applyDeliveryEvent(event: { id: string; deliveryId: string; providerId: string; provider: string;
  type: 'delivered' | 'bounced' | 'complained' | 'failed'; at: string; suppress?: boolean }): Promise<boolean> {
  const store = getStore();
  if (!/^[a-f0-9]{64}$/.test(event.deliveryId)) return false;
  const route = await store.getDoc<MailScope>(`mail_delivery_routes/${event.deliveryId}`);
  if (!route) return false;
  const path = receiptPath(route, event.deliveryId);
  const eventPath = `${path}/events/${hash(event.id)}`;
  for (let attempt = 0; attempt < 8; attempt++) {
    if (await store.getDoc(eventPath)) return true;
    const current = await readDelivery(route, event.deliveryId);
    if (!current || current.provider !== event.provider || (current.provider_id && current.provider_id !== event.providerId)) return false;
    if (current.events.some(item => item.id === event.id)) return true;
    const rank: Record<DeliveryStatus, number> = { dispatching: 0, unknown: 0, accepted: 1, failed: 2, delivered: 3, bounced: 4, complained: 5 };
    const status = rank[event.type] > rank[current.status] ? event.type : current.status;
    const changed = await store.compareAndReplaceDoc(path, current, { ...current, status, provider_id: event.providerId,
      updated_at: new Date().toISOString(), events: [...current.events, { id: event.id, type: event.type, at: event.at }].slice(-40) },
    [{ path: eventPath, expected: null, data: { type: event.type, at: event.at } },
      ...(event.suppress ? [{ path: suppressionPath(route, current.recipient_digest), data: { reason: event.type, created_at: event.at } }] : [])]);
    if (changed) return true;
  }
  throw new DeliveryError('Mail event is busy; retry the same event', 503);
}
