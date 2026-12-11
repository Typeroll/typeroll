// Form submissions inbox shared by the portal's Forms UI, the v1 API and MCP:
// list (newest first, cursor-paginated), read one, delete one or all of a
// form's. Admins also see each submission's webhook delivery
// status, as in the portal. Deleting a submission removes its webhook
// delivery records with it.
//
// Privacy:
//   - Submissions no longer store the visitor's IP address or browser. Older
//     documents may still carry `submitted_from_ip` and `user_agent`; the
//     views below never return the IP, and only admins see the (truncated)
//     legacy user agent.
//   - Retention is opt-in per site (`Site.form_submission_retention_days`,
//     null = keep, the default). With it set, a completed submission expires
//     that many days after it was completed. Expiry is enforced three ways:
//       1. reads never return an expired submission, computed from the
//          current setting, so a new or shorter period applies at once to
//          existing submissions;
//       2. reads delete the expired submissions they meet (at most
//          LAZY_PURGE_LIMIT per call), and setting the period deletes the
//          already-expired ones and stamps the rest;
//       3. each completed submission carries `delete_at`, the store's TTL
//          field: the site's store object removes it on its alarm once that
//          time has passed, so nothing depends on someone opening the inbox.
//          Clearing the setting clears `delete_at` again.
//   - Partial submissions (a multi-step form the visitor has not finished,
//     or an app questionnaire nobody answered) are not affected by that
//     setting. Each carries its own `expires_at`: the form's
//     `partial_ttl_days` after its last step, or a day after its last
//     abandoned-partial follow-up is due if that is later (an unanswered
//     questionnaire: 30 days after it started). They are deleted the same
//     three ways: reads hide and delete expired ones, a resumed step past the
//     expiry starts over, and `delete_at` (set with `expires_at`, cleared on
//     completion) lets the store's TTL remove them. Partials saved before
//     `delete_at` existed get it when a read meets them.
//   - Spam (`spam.status` flagged or marked) is hidden from the inbox unless
//     asked for, and expires SPAM_RETENTION_DAYS after it was kept as spam,
//     or sooner under the site's retention. Releasing it restores the
//     site's retention and runs the actions that were held back.

import { Parser } from 'htmlparser2';
import { createHash } from 'node:crypto';
import { canonicalJson, collectStepFields, paths, siteTransferFrozen, SPAM_RETENTION_DAYS } from '@typeroll/shared';
import type { Block, Form, FormStep, FormSubmission, FormSubmissionConsent, FormSubmissionSpam, FormWebhookDelivery, Site } from '@typeroll/shared';
import { getStore } from './datastore';
import { sanitizeBody } from './sanitize';

export const SUBMISSIONS_DEFAULT_LIMIT = 50;
export const SUBMISSIONS_MAX_LIMIT = 200;

export const SUBMISSION_RETENTION_MIN_DAYS = 30;
export const SUBMISSION_RETENTION_MAX_DAYS = 3650;
/** Expired submissions a single read deletes; the rest wait for the next read or the TTL policy. */
export const LAZY_PURGE_LIMIT = 100;
const USER_AGENT_MAX = 256;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

export type SubmissionView = FormSubmission & { webhook_deliveries?: Partial<FormWebhookDelivery>[] };

/** A stored submission: the view plus fields that never leave the server. */
type StoredSubmission = FormSubmission & {
  submitted_from_ip?: unknown;
  user_agent?: unknown;
  delete_at?: unknown;
  intake?: unknown;
};

// ─── Consent wording ────────────────────────────────────────────────────────
// A ticked consent checkbox stores "yes"; as proof of what the visitor agreed
// to, the submission also records the checkbox's wording (`consents`, keyed
// by field name). The submit endpoint resolves it on the server from the
// form definition it validates the posted step against, at the moment the
// step is accepted, so nothing the browser sends can change it and the
// published forms runtime stays as it is. Forms have no revision number, so
// the text itself is the record. Older submissions have no `consents` and
// read as before.

/** Visible text of consent markup on one line: tags dropped, entities decoded, whitespace collapsed. */
export function consentPlainText(html: string): string {
  let text = '';
  const parser = new Parser({
    onopentag(name) { if (name === 'br' || name === 'p' || name === 'li') text += ' '; },
    ontext(value) { text += value; },
  }, { decodeEntities: true });
  parser.end(html);
  return text.replace(/\s+/g, ' ').trim();
}

function consentBlocks(blocks: Block[] | undefined, out: Block[] = []): Block[] {
  for (const block of blocks ?? []) {
    if (block.type === 'form/consent') out.push(block);
    consentBlocks(block.children, out);
    for (const slot of block.slots ?? []) consentBlocks(slot, out);
  }
  return out;
}

/**
 * The wording of every consent checkbox on `step` that the accepted answers
 * tick, keyed by field name: the text as the form renders it (sanitized
 * markup, links included) and as plain text. A checkbox without text is
 * left out rather than recorded with a made-up wording.
 */
export function consentRecords(step: Pick<FormStep, 'id' | 'blocks'>, accepted: Record<string, unknown>, acceptedAt: string): Record<string, FormSubmissionConsent> {
  const records: Record<string, FormSubmissionConsent> = {};
  for (const block of consentBlocks(step.blocks)) {
    const data = (block.data ?? {}) as Record<string, unknown>;
    const name = String(data.name ?? '').trim();
    const value = name ? accepted[name] : undefined;
    if (!name || value === undefined || value === null || value === '' || value === false) continue;
    const html = typeof data.text === 'string' ? sanitizeBody(data.text).trim() : '';
    const text = consentPlainText(html);
    if (!text) continue;
    records[name] = { text, html, step: step.id, accepted_at: acceptedAt };
  }
  return records;
}

/** A form field as the submissions inbox names it: its label, with the field name the data is keyed by. */
export interface SubmissionField {
  name: string;
  label: string;
  /** The wire type (text, email, tel, gdpr_consent, …). */
  type: string;
  step: string;
}

/**
 * The form's current fields in step order, so a reader can show labels for
 * the field names a submission's `data` is keyed by. A consent checkbox's
 * label is its text without markup. A name that is no longer on the form has
 * no entry; show the name itself then.
 */
export function submissionFields(form: Pick<Form, 'steps'> | null | undefined): SubmissionField[] {
  const seen = new Set<string>();
  const fields: SubmissionField[] = [];
  for (const step of form?.steps ?? []) {
    for (const field of collectStepFields(step.blocks)) {
      if (seen.has(field.name)) continue;
      seen.add(field.name);
      const label = field.type === 'gdpr_consent' ? consentPlainText(sanitizeBody(String(field.label ?? ''))) : String(field.label ?? '').trim();
      fields.push({ name: field.name, label: label || field.name, type: String(field.type), step: step.id });
    }
  }
  return fields;
}

/** The fields of a stored form (empty when it does not exist). */
export async function loadSubmissionFields(orgId: string, siteId: string, formId: string): Promise<SubmissionField[]> {
  return submissionFields(await getStore().getDoc<Form>(`${paths.forms(orgId, siteId)}/${formId}`));
}

/** Validation message for a retention value, or null when it is valid (null clears). */
export function submissionRetentionError(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value === 'number' && Number.isInteger(value)
    && value >= SUBMISSION_RETENTION_MIN_DAYS && value <= SUBMISSION_RETENTION_MAX_DAYS) return null;
  return `form_submission_retention_days must be a whole number of days from ${SUBMISSION_RETENTION_MIN_DAYS} to ${SUBMISSION_RETENTION_MAX_DAYS}, or null to keep submissions until they are deleted`;
}

/** The site's retention period in days, or null (keep). Invalid stored values count as unset. */
export function siteSubmissionRetentionDays(site: Pick<Site, 'form_submission_retention_days'> | null | undefined): number | null {
  const days = site?.form_submission_retention_days;
  return days != null && submissionRetentionError(days) === null ? days : null;
}

export async function loadRetentionDays(orgId: string, siteId: string): Promise<number | null> {
  return siteSubmissionRetentionDays(await getStore().getDoc<Site>(paths.site(orgId, siteId)));
}

/**
 * Expiry fields for a submission completed at `completedAt`. Without
 * retention: `expires_at: null` and no TTL timestamp, as before.
 */
export function completedRetentionFields(days: number | null, completedAt: Date): { expires_at: string | null; delete_at?: Date } {
  if (days === null) return { expires_at: null };
  const deadline = new Date(completedAt.getTime() + days * DAY_MS);
  return { expires_at: deadline.toISOString(), delete_at: deadline };
}

/** Expiry fields for a submission kept as spam at `at`. */
export function spamRetentionFields(at: Date): { expires_at: string; delete_at: Date } {
  const deadline = new Date(at.getTime() + SPAM_RETENTION_DAYS * DAY_MS);
  return { expires_at: deadline.toISOString(), delete_at: deadline };
}

/** True for a submission kept as spam (flagged by the check or marked by an administrator). */
export function isSpam(submission: Pick<FormSubmission, 'spam'>): boolean {
  return submission.spam?.status === 'flagged' || submission.spam?.status === 'marked';
}

/** When a stored submission expires under `days`, in ms; null when it is kept. */
export function submissionRetentionDeadline(submission: StoredSubmission, days: number | null): number | null {
  if (submission.status === 'partial' || 'intake' in submission) return null;
  const spamAt = isSpam(submission) ? Date.parse(submission.spam!.at) : NaN;
  const spamDeadline = Number.isFinite(spamAt) ? spamAt + SPAM_RETENTION_DAYS * DAY_MS : null;
  if (days === null) return spamDeadline;
  const completedAt = Date.parse(submission.updated_at ?? submission.created_at ?? '');
  const deadline = Number.isFinite(completedAt) ? completedAt + days * DAY_MS : null;
  return deadline !== null && spamDeadline !== null ? Math.min(deadline, spamDeadline) : deadline ?? spamDeadline;
}

export const PARTIAL_TTL_DEFAULT_DAYS = 30;

/**
 * Days a form keeps a partial submission after its last step: the form's
 * `partial_ttl_days`, or 30 when it is unset or not a usable number of days.
 */
export function partialTtlDays(form: Pick<Form, 'partial_ttl_days'> | null | undefined): number {
  const days = form?.partial_ttl_days;
  return typeof days === 'number' && Number.isFinite(days) && days >= 1
    ? Math.min(days, SUBMISSION_RETENTION_MAX_DAYS) : PARTIAL_TTL_DEFAULT_DAYS;
}

/**
 * How long a form keeps a partial submission after its last step, in ms:
 * `partial_ttl_days`, extended to a day after the form's last
 * abandoned-partial follow-up is due, so a follow-up never finds its
 * submission already deleted.
 */
export function partialLifetimeMs(form: Partial<Pick<Form, 'partial_ttl_days' | 'actions'>> | null | undefined): number {
  const followUps = (form?.actions ?? [])
    .filter((action) => action.trigger === 'partial_abandoned' && typeof action.after_hours === 'number' && action.after_hours > 0)
    .map((action) => action.after_hours! * HOUR_MS + DAY_MS);
  return Math.min(Math.max(partialTtlDays(form) * DAY_MS, ...followUps), SUBMISSION_RETENTION_MAX_DAYS * DAY_MS);
}

/**
 * Expiry fields for a partial submission whose last step was saved at
 * `savedAt`: `expires_at` for callers and `delete_at`, the store's TTL field.
 */
export function partialExpiryFields(form: Partial<Pick<Form, 'partial_ttl_days' | 'actions'>> | null | undefined, savedAt: Date): { expires_at: string; delete_at: Date } {
  const deadline = new Date(savedAt.getTime() + partialLifetimeMs(form));
  return { expires_at: deadline.toISOString(), delete_at: deadline };
}

/** When a partial submission expires, in ms; null for completed ones or a partial without an expiry. */
export function partialDeadline(submission: object): number | null {
  const { status, expires_at: expiresAt } = submission as { status?: unknown; expires_at?: unknown };
  if (status !== 'partial' || typeof expiresAt !== 'string') return null;
  const deadline = Date.parse(expiresAt);
  return Number.isFinite(deadline) ? deadline : null;
}

/** Whether a partial submission is past its expiry and counts as deleted. */
export function isExpiredPartial(submission: object, now = Date.now()): boolean {
  const deadline = partialDeadline(submission);
  return deadline !== null && deadline <= now;
}

function isExpired(submission: StoredSubmission, days: number | null, now: number): boolean {
  if (isExpiredPartial(submission, now)) return true;
  const deadline = submissionRetentionDeadline(submission, days);
  return deadline !== null && deadline <= now;
}

/**
 * Give partials saved before they carried `delete_at` the store's TTL
 * timestamp (bounded per call), so they are removed without another read.
 * Only a still-unstamped partial with the same expiry is changed. Never fails the read.
 */
async function stampPartialTtl(orgId: string, siteId: string, submissions: StoredSubmission[]): Promise<void> {
  const pending = submissions.filter((submission) => submission.delete_at == null && partialDeadline(submission) !== null)
    .slice(0, LAZY_PURGE_LIMIT);
  if (pending.length === 0 || await siteFrozen(orgId, siteId)) return;
  try {
    const store = getStore();
    for (const submission of pending) {
      await store.compareAndUpdateDoc<StoredSubmission>(`${paths.submissions(orgId, siteId)}/${submission.id}`,
        (saved) => saved.status === 'partial' && saved.delete_at == null && saved.expires_at === submission.expires_at,
        { delete_at: new Date(partialDeadline(submission)!) });
    }
  } catch (error) {
    console.error('[forms] stamping partial submission expiry failed:', error);
  }
}

async function siteFrozen(orgId: string, siteId: string): Promise<boolean> {
  return siteTransferFrozen(await getStore().getDoc<Site>(paths.site(orgId, siteId)));
}

/** Whether a stored submission is past its partial TTL or the site's retention period. */
export function submissionExpired(submission: Record<string, unknown>, days: number | null, now = Date.now()): boolean {
  return isExpired(submission as unknown as StoredSubmission, days, now);
}

/**
 * A digest of what a submission shows an administrator (its view without the
 * webhook deliveries), to tell whether an export still holds it as it is.
 */
export function submissionFingerprint(view: Record<string, unknown>): string {
  const { webhook_deliveries: _deliveries, ...rest } = view;
  return createHash('sha256').update(canonicalJson(rest)).digest('hex');
}

/** The administrator's view of a stored submission, with its webhook deliveries. */
export async function adminSubmissionViews(orgId: string, siteId: string, stored: Array<Record<string, unknown> & { id: string }>): Promise<SubmissionView[]> {
  return withDeliveries(orgId, siteId, stored.map(item => submissionView(item as unknown as StoredSubmission, true)));
}

/**
 * What a caller sees of a stored submission. The legacy IP address and the
 * TTL timestamp are never returned; the legacy user agent only to admins.
 */
export function submissionView(submission: StoredSubmission, isAdmin: boolean): FormSubmission {
  const { required_completion: _completion, submitted_from_ip: _ip, user_agent: userAgent, delete_at: _deleteAt, spam_signals: _signals, ...view } = submission as StoredSubmission & {required_completion?:unknown; spam_signals?: unknown};
  if(_completion && typeof _completion==='object' && 'state' in _completion && ['pending','running','failed','notifying','done'].includes(String(_completion.state)))view.action_status=String(_completion.state) as FormSubmission['action_status'];
  if (isAdmin && typeof userAgent === 'string' && userAgent) {
    return { ...view, user_agent: userAgent.slice(0, USER_AGENT_MAX) };
  }
  return view;
}

/** Delete expired submissions (bounded) with their delivery records. Never fails the read. */
async function purgeExpired(orgId: string, siteId: string, expired: StoredSubmission[]): Promise<void> {
  // A site frozen by a transfer is not written: the transfer keeps or exports what it holds.
  if (expired.length === 0 || await siteFrozen(orgId, siteId)) return;
  const batch = expired.slice(0, LAZY_PURGE_LIMIT);
  try {
    const store = getStore();
    await deleteDeliveries(orgId, siteId, new Set(batch.map((submission) => submission.id)));
    for (const submission of batch) await store.deleteDoc(`${paths.submissions(orgId, siteId)}/${submission.id}`);
  } catch (error) {
    console.error('[forms] deleting expired submissions failed:', error);
  }
}

function encodeCursor(afterId: string): string {
  return Buffer.from(JSON.stringify({ after_id: afterId }), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string | null | undefined): string | null {
  if (!cursor) return null;
  try {
    const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    return typeof decoded?.after_id === 'string' ? decoded.after_id : null;
  } catch {
    return null;
  }
}

/** Clamp a requested page size to 1..200, defaulting to 50. */
export function submissionsLimit(raw: unknown): number {
  const limit = Number(raw ?? SUBMISSIONS_DEFAULT_LIMIT);
  return Math.max(1, Math.min(SUBMISSIONS_MAX_LIMIT, Number.isFinite(limit) ? Math.floor(limit) : SUBMISSIONS_DEFAULT_LIMIT));
}

async function withDeliveries(orgId: string, siteId: string, submissions: FormSubmission[]): Promise<SubmissionView[]> {
  const deliveries = await getStore().listDocs<FormWebhookDelivery>(paths.formWebhookDeliveries(orgId, siteId));
  return submissions.map((submission) => ({
    ...submission,
    webhook_deliveries: deliveries
      .filter((delivery) => delivery.submission_id === submission.id)
      .map((delivery) => ({
        webhook_id: delivery.webhook_id,
        status: delivery.status,
        attempts: delivery.attempts,
        response_status: delivery.response_status,
        last_error: delivery.last_error,
        updated_at: delivery.updated_at,
      })),
  }));
}

export async function formExists(orgId: string, siteId: string, formId: string): Promise<boolean> {
  return Boolean(await getStore().getDoc(`${paths.forms(orgId, siteId)}/${formId}`));
}

/** Which submissions a list shows: the inbox (no spam, the default), only spam, or both. */
export type SpamFilter = 'exclude' | 'only' | 'include';

/** The spam filter from a request value; unknown values read as the default. */
export function spamFilter(raw: unknown): SpamFilter {
  return raw === 'only' || raw === 'include' ? raw : 'exclude';
}

/** One page of a form's submissions. The caller checks the form exists. Only admins may list spam. */
export async function listFormSubmissions(
  orgId: string,
  siteId: string,
  formId: string,
  options: { limit?: unknown; cursor?: string | null; isAdmin: boolean; spam?: SpamFilter },
): Promise<{ submissions: SubmissionView[]; next_cursor: string | null; form_id: string; fields: SubmissionField[]; spam: SpamFilter; spam_count?: number }> {
  const filter: SpamFilter = options.isAdmin ? options.spam ?? 'exclude' : 'exclude';
  const limit = submissionsLimit(options.limit);
  const after = decodeCursor(options.cursor);
  const [all, days, fields] = await Promise.all([
    getStore().listDocs<StoredSubmission>(paths.submissions(orgId, siteId)),
    loadRetentionDays(orgId, siteId),
    loadSubmissionFields(orgId, siteId, formId),
  ]);
  const now = Date.now();
  const expired = all.filter((submission) => isExpired(submission, days, now));
  await purgeExpired(orgId, siteId, expired);
  const expiredIds = new Set(expired.map((submission) => submission.id));
  await stampPartialTtl(orgId, siteId, all.filter((submission) => !expiredIds.has(submission.id)));
  const ofForm = all.filter((submission) => submission.form_id === formId && !expiredIds.has(submission.id)
    && (options.isAdmin || !('intake' in submission)));
  let submissions = ofForm
    .filter((submission) => filter === 'include' || (filter === 'only') === isSpam(submission))
    .sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? '') || a.id.localeCompare(b.id));
  if (after) {
    const index = submissions.findIndex((submission) => submission.id === after);
    if (index >= 0) submissions = submissions.slice(index + 1);
  }
  const slice = submissions.slice(0, limit).map((submission) => submissionView(submission, options.isAdmin));
  const next_cursor = submissions.length > limit ? encodeCursor(slice[slice.length - 1]!.id) : null;
  return {
    submissions: options.isAdmin ? await withDeliveries(orgId, siteId, slice) : slice,
    next_cursor,
    form_id: formId,
    fields,
    spam: filter,
    // Kept as spam and not shown in the inbox: admins only.
    ...(options.isAdmin ? { spam_count: ofForm.filter(isSpam).length } : {}),
  };
}

/** One submission of this form, or null (a submission of another form is not found). */
export async function readFormSubmission(
  orgId: string,
  siteId: string,
  formId: string,
  submissionId: string,
  isAdmin: boolean,
): Promise<SubmissionView | null> {
  const [stored, days] = await Promise.all([
    getStore().getDoc<StoredSubmission>(`${paths.submissions(orgId, siteId)}/${submissionId}`),
    loadRetentionDays(orgId, siteId),
  ]);
  if (!stored || stored.form_id !== formId || !isAdmin && ('intake' in stored || isSpam(stored))) return null;
  if (isExpired(stored, days, Date.now())) {
    await purgeExpired(orgId, siteId, [stored]);
    return null;
  }
  await stampPartialTtl(orgId, siteId, [stored]);
  const submission = submissionView(stored, isAdmin);
  return isAdmin ? (await withDeliveries(orgId, siteId, [submission]))[0]! : submission;
}

export interface SubmissionRetentionResult {
  form_submission_retention_days: number | null;
  /** Completed submissions whose expiry was set, moved or cleared. */
  updated: number;
  /** Completed submissions that were already past the new period and were deleted. */
  deleted: number;
}

/**
 * Set (days) or clear (null) the site's retention and apply it to the
 * existing completed submissions: delete the ones already past it, stamp or
 * clear `expires_at`/`delete_at` on the rest. Idempotent — sending the same
 * value again finishes an interrupted run. The caller validates `days` and
 * the caller's permission (site admin).
 */
export async function setSubmissionRetention(orgId: string, siteId: string, days: number | null): Promise<SubmissionRetentionResult> {
  const store = getStore();
  await store.updateDoc(paths.site(orgId, siteId), { form_submission_retention_days: days });
  const now = Date.now();
  const expired: string[] = [];
  const updates: Array<{ id: string; data: Record<string, unknown> }> = [];
  for (const submission of await store.listDocs<StoredSubmission>(paths.submissions(orgId, siteId))) {
    if (submission.status === 'partial' || 'intake' in submission) continue;
    const deadline = submissionRetentionDeadline(submission, days);
    if (deadline !== null && deadline <= now) { expired.push(submission.id); continue; }
    const expiresAt = deadline === null ? null : new Date(deadline).toISOString();
    const hasTtl = submission.delete_at != null;
    if ((submission.expires_at ?? null) === expiresAt && hasTtl === (deadline !== null)) continue;
    updates.push({ id: submission.id, data: { expires_at: expiresAt, delete_at: deadline === null ? null : new Date(deadline) } });
  }
  const CHUNK = 20;
  for (let i = 0; i < updates.length; i += CHUNK) {
    await Promise.all(updates.slice(i, i + CHUNK).map(({ id, data }) => store.updateDoc(`${paths.submissions(orgId, siteId)}/${id}`, data)));
  }
  if (expired.length) {
    await deleteDeliveries(orgId, siteId, new Set(expired));
    for (let i = 0; i < expired.length; i += CHUNK) {
      await Promise.all(expired.slice(i, i + CHUNK).map((id) => store.deleteDoc(`${paths.submissions(orgId, siteId)}/${id}`)));
    }
  }
  return { form_submission_retention_days: days, updated: updates.length, deleted: expired.length };
}

async function deleteDeliveries(orgId: string, siteId: string, submissionIds: Set<string>): Promise<void> {
  if (submissionIds.size === 0) return;
  const store = getStore();
  const deliveries = await store.listDocs<{ id: string; submission_id?: string }>(paths.formWebhookDeliveries(orgId, siteId));
  for (const delivery of deliveries) {
    if (delivery.submission_id && submissionIds.has(delivery.submission_id)) {
      await store.deleteDoc(`${paths.formWebhookDeliveries(orgId, siteId)}/${delivery.id}`);
    }
  }
}

/** Delete one submission of this form with its webhook delivery records. False when not found. */
export async function deleteFormSubmission(orgId: string, siteId: string, formId: string, submissionId: string): Promise<boolean> {
  const store = getStore();
  const path = `${paths.submissions(orgId, siteId)}/${submissionId}`;
  const submission = await store.getDoc<FormSubmission>(path);
  // Submissions live in one per-site collection keyed by form_id, so an id
  // under the wrong form must not delete another form's entry.
  if (!submission || submission.form_id !== formId) return false;
  await deleteDeliveries(orgId, siteId, new Set([submissionId]));
  await store.deleteDoc(path);
  return true;
}

/** Delete every submission of a form with their webhook delivery records. Returns the count. */
export async function deleteAllFormSubmissions(orgId: string, siteId: string, formId: string): Promise<number> {
  const store = getStore();
  const submissions = await store.listDocs<{ id: string; form_id?: string }>(paths.submissions(orgId, siteId));
  const deleted = new Set<string>();
  for (const submission of submissions) {
    if (submission.form_id === formId) {
      deleted.add(submission.id);
      await store.deleteDoc(`${paths.submissions(orgId, siteId)}/${submission.id}`);
    }
  }
  await deleteDeliveries(orgId, siteId, deleted);
  return deleted.size;
}

export class SubmissionSpamError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

/**
 * Mark a submission as spam (`spam: true`) or release it (`spam: false`).
 * Releasing restores the site's retention and, unless `runActions` is
 * false, runs the actions held back when it was kept as spam: the form's
 * e-mail, webhook and app actions, as if it had just been completed. A
 * released submission is never flagged again by the spam check. Admins
 * only; the caller checks permission.
 */
export async function setSubmissionSpam(
  orgId: string,
  siteId: string,
  formId: string,
  submissionId: string,
  input: { spam: boolean; runActions?: boolean; by?: string | null },
): Promise<{ submission: SubmissionView; actions_run: boolean }> {
  const store = getStore();
  const path = `${paths.submissions(orgId, siteId)}/${submissionId}`;
  const stored = await store.getDoc<StoredSubmission>(path);
  if (!stored || stored.form_id !== formId) throw new SubmissionSpamError('Submission not found.', 404);
  const now = new Date();
  const was = stored.spam ?? null;
  let actionsRun = false;
  if (input.spam) {
    if (!isSpam(stored)) {
      const spam: FormSubmissionSpam = { status: 'marked', score: 0, reasons: ['manual'], at: now.toISOString(), reviewed_at: now.toISOString(), ...(input.by ? { reviewed_by: input.by } : {}) };
      await store.updateDoc(path, { spam, ...(stored.status === 'partial' ? {} : spamRetentionFields(now)) });
    }
  } else if (isSpam(stored)) {
    const days = await loadRetentionDays(orgId, siteId);
    const completedAt = new Date(Date.parse(stored.updated_at ?? stored.created_at ?? '') || now.getTime());
    const retention = stored.status === 'partial' ? {} : (() => {
      const fields = completedRetentionFields(days, completedAt);
      return { expires_at: fields.expires_at, delete_at: fields.delete_at ?? null };
    })();
    const held = was?.held_actions === true && stored.status !== 'partial';
    const spam: FormSubmissionSpam = { ...was!, status: 'cleared', held_actions: false, reviewed_at: now.toISOString(), ...(input.by ? { reviewed_by: input.by } : {}) };
    // One release runs the held actions: the first to clear the flag claims them.
    const claimed = await store.compareAndUpdateDoc<StoredSubmission>(path, (current) => isSpam(current), { spam, ...retention });
    if (claimed && held && input.runActions !== false) {
      const { hasRequiredActions, completeRequiredActions } = await import('./forms/required-completion');
      const form = await store.getDoc<Form>(`${paths.forms(orgId, siteId)}/${formId}`);
      if ((stored as { required_completion?: unknown }).required_completion || (form && hasRequiredActions(form))) {
        await completeRequiredActions(orgId, siteId, formId, submissionId);
      } else if (form) {
        const { runFormActions } = await import('./forms/actions');
        await runFormActions(form, { orgId, siteId, formId, data: stored.data ?? {}, subject: { kind: 'submission', id: submissionId } });
      }
      actionsRun = true;
    }
  }
  const saved = await store.getDoc<StoredSubmission>(path);
  return { submission: submissionView(saved!, true), actions_run: actionsRun };
}
