// Visitors who could not send a form.
//
// A published form (render version 45) that cannot reach the forms service,
// whose spam check fails or that gets a server error tells the visitor so and
// reports it to POST /api/forms/failure (packages/shared/src/forms-runtime.ts).
// A request that never arrives leaves no trace on the server, so this report
// is the only way anyone but the visitor learns of it.
//
// A report says which form (its public token), where it failed (`stage`), how
// (`kind`), an HTTP status or Turnstile error code, the page's render version,
// how long ago and whether it was delivered late. It holds no answer and
// nothing the visitor typed. Each one:
//
//   - writes one log line, `form_client_failure`, for the operator's alerts;
//   - is counted per form and hour, by stage and kind, for seven days
//     (`form_failures/{formId}` beneath the site). Only counts are stored:
//     no address, no status, no code, nothing per visitor;
//   - may notify: FAILURE_NOTICE_THRESHOLD reports received for one form
//     within an hour write `form_client_failure_alert` and e-mail the
//     Organization's owners and administrators through the Site's own e-mail
//     connector, at most once per form in 24 hours. Without a connector the
//     log line, the portal notice and the operator API remain.
//
// Anyone who has read a page can post reports for its form, as with the
// submit endpoint. The endpoint's limits bound what that can do: the counters
// are capped by the per-form limit and a notice by its daily interval.

import { createHash } from 'node:crypto';
import { MAIN_VERSION_ID, paths, FORM_DELIVERY_FAILURE_RENDER_VERSION, type Form, type SiteVersion } from '@typeroll/shared';
import { getStore } from '../datastore';
import { accessDecisions } from '../access-provider';
import { DeliveryError, sendApplicationEmail } from '../email/delivery';
import { logFailure, logWarning } from '../runtime/error-log';
import { rateLimit, rateLimitPath } from '../rate-limit';
import { sendAccountMail } from '../identity/account-mail';
import type { InterfaceLanguage } from '@typeroll/shared';
import { translator } from '../../i18n';
import { siteMailLanguage } from '../mail-language';
import { formSiteLanguage } from './default-texts';
import { restrictRecipients } from '../email/recipient-policy';

export const FAILURE_STAGES = ['ticket', 'security_check', 'submit'] as const;
export const FAILURE_KINDS = ['network', 'timeout', 'http_error', 'bad_response', 'security_check_error'] as const;
export type FailureStage = (typeof FAILURE_STAGES)[number];
export type FailureKind = (typeof FAILURE_KINDS)[number];

/** How long a failure is counted, and the oldest one a report may tell of. */
export const FAILURE_RETENTION_MS = 7 * 24 * 3_600_000;
/** Reports received for one form within FAILURE_NOTICE_WINDOW_MS that raise a notice. */
export const FAILURE_NOTICE_THRESHOLD = 3;
export const FAILURE_NOTICE_WINDOW_MS = 3_600_000;
/** At most one notice per form in this time. */
export const FAILURE_NOTICE_INTERVAL_MS = 24 * 3_600_000;
const NOTICE_RECIPIENTS = 10;
const RECEIPTS_KEPT = 10;
const ATTEMPTS = 8;
const HOUR_MS = 3_600_000;

export interface FailureReport {
  stage: FailureStage;
  kind: FailureKind;
  /** The HTTP status the page got (http_error, bad_response). */
  status: number | null;
  /** Cloudflare Turnstile's error code, or `script` when its script did not load. */
  code: string | null;
  render_version: number | null;
  /** How long before the report arrived the failure happened. */
  age_ms: number;
  /** Delivered by a later page view, not when it happened. */
  late: boolean;
}

/** `organizations/{org}/sites/{site}/form_failures/{formId}`. */
interface FailureCounters {
  form_id: string;
  /** UTC hour (`2026-12-25T09`) → `stage.kind` → count, and `late` → count. Hours older than the retention are dropped. */
  hours: Record<string, Record<string, number>>;
  /**
   * The newest reports that count toward the notice threshold: when each
   * arrived and its `stage.kind`. A report delivered late, or a further one
   * from an address already counted for this form in the hour, is not here.
   */
  received: Array<{ at: number; reason: string }>;
  /** When the newest failure happened. */
  last_at: number;
  notified_at: number | null;
  notification?: { status: 'sent' | 'no_recipient' | 'not_configured' | 'failed'; recipients: number } | null;
  /** The store removes the counters once nothing in them is counted anymore. */
  delete_at: number;
}

export interface FailureWindow {
  total: number;
  /** Of them, delivered by a later page view. */
  late: number;
  by_kind: Partial<Record<FailureKind, number>>;
  by_stage: Partial<Record<FailureStage, number>>;
  /** `stage.kind` → count, e.g. `submit.timeout`. */
  by_reason: Partial<Record<string, number>>;
}

export interface FormDeliveryFailures {
  form_id: string;
  last_24_hours: FailureWindow;
  last_7_days: FailureWindow;
  /** When the newest counted failure happened. */
  last_at: string | null;
  /** When the Organization's administrators were last notified. */
  notified_at: string | null;
}

const countersPath = (orgId: string, siteId: string, formId: string) => `${paths.site(orgId, siteId)}/form_failures/${formId}`;
const hourKey = (time: number) => new Date(time).toISOString().slice(0, 13);
const hourStart = (key: string) => Date.parse(`${key}:00:00.000Z`);

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : null;
}

/** A whole number written in digits, within bounds; null for anything else. */
function wholeNumber(value: unknown, min: number, max: number): number | null {
  const raw = text(value);
  if (raw === null || !/^\d{1,15}$/.test(raw)) return null;
  const number = Number(raw);
  return number >= min && number <= max ? number : null;
}

/**
 * The report in a request's fields, or the name of the first field that is
 * not acceptable. Unknown fields are ignored, never kept: the report has no
 * place for free text.
 */
export function parseFailureReport(fields: Record<string, unknown>): { ok: true; report: FailureReport } | { ok: false; field: string } {
  const stage = text(fields.stage);
  if (!stage || !(FAILURE_STAGES as readonly string[]).includes(stage)) return { ok: false, field: 'stage' };
  const kind = text(fields.kind);
  if (!kind || !(FAILURE_KINDS as readonly string[]).includes(kind)) return { ok: false, field: 'kind' };
  // Only the check reports a check error, and it has no HTTP status.
  if ((kind === 'security_check_error') !== (stage === 'security_check' && kind !== 'timeout')) return { ok: false, field: 'kind' };
  let status: number | null = null;
  if (fields.status !== undefined && fields.status !== '') {
    status = wholeNumber(fields.status, 100, 599);
    if (status === null || stage === 'security_check') return { ok: false, field: 'status' };
  }
  let code: string | null = null;
  if (fields.code !== undefined && fields.code !== '') {
    code = text(fields.code);
    if (!code || !/^[A-Za-z0-9_.-]{1,32}$/.test(code) || stage !== 'security_check') return { ok: false, field: 'code' };
  }
  let renderVersion: number | null = null;
  if (fields.rv !== undefined && fields.rv !== '') {
    renderVersion = wholeNumber(fields.rv, 1, 9999);
    if (renderVersion === null) return { ok: false, field: 'rv' };
  }
  let age = 0;
  if (fields.age !== undefined && fields.age !== '') {
    const given = wholeNumber(fields.age, 0, Number.MAX_SAFE_INTEGER);
    if (given === null) return { ok: false, field: 'age' };
    if (given > FAILURE_RETENTION_MS) return { ok: false, field: 'age' };
    age = given;
  }
  const late = fields.late === '1' || fields.late === 1 || fields.late === true;
  if (!late && fields.late !== undefined && fields.late !== '' && fields.late !== '0' && fields.late !== 0 && fields.late !== false) return { ok: false, field: 'late' };
  return { ok: true, report: { stage: stage as FailureStage, kind: kind as FailureKind, status, code, render_version: renderVersion, age_ms: age, late } };
}

/** The line an operator's alert watches: one per report, ids and the report only. */
export function logFormFailure(scope: { orgId: string; siteId: string; formId: string }, report: FailureReport): void {
  logFailure('form_client_failure', `A visitor could not send a form (${report.stage}: ${report.kind})`, {
    org_id: scope.orgId, site_id: scope.siteId, form_id: scope.formId,
    stage: report.stage, kind: report.kind, status: report.status, code: report.code,
    render_version: report.render_version, late: report.late, age_seconds: Math.round(report.age_ms / 1000),
  }, 'warn');
}

function emptyWindow(): FailureWindow { return { total: 0, late: 0, by_kind: {}, by_stage: {}, by_reason: {} }; }

function addToWindow(window: FailureWindow, reason: string, count: number): void {
  const [stage, kind] = reason.split('.') as [FailureStage, FailureKind];
  if (!(FAILURE_STAGES as readonly string[]).includes(stage) || !(FAILURE_KINDS as readonly string[]).includes(kind) || !(count > 0)) return;
  window.total += count;
  window.by_kind[kind] = (window.by_kind[kind] ?? 0) + count;
  window.by_stage[stage] = (window.by_stage[stage] ?? 0) + count;
  window.by_reason[reason] = (window.by_reason[reason] ?? 0) + count;
}

/** The reports that count toward the threshold and arrived within the hour before `now`. */
function recentWindow(received: FailureCounters['received'], now: number): FailureWindow {
  const window = emptyWindow();
  for (const entry of received) if (entry && typeof entry.at === 'number' && entry.at > now - FAILURE_NOTICE_WINDOW_MS) addToWindow(window, String(entry.reason), 1);
  return window;
}

function summarize(formId: string, counters: FailureCounters | null, now: number): FormDeliveryFailures {
  const day = emptyWindow(), week = emptyWindow();
  for (const [hour, counts] of Object.entries(counters?.hours ?? {})) {
    const start = hourStart(hour);
    if (!Number.isFinite(start) || start <= now - FAILURE_RETENTION_MS - HOUR_MS || start > now) continue;
    for (const window of start > now - 24 * HOUR_MS - HOUR_MS ? [day, week] : [week]) {
      for (const [key, count] of Object.entries(counts)) {
        if (!Number.isSafeInteger(count) || count <= 0) continue;
        if (key === 'late') { window.late += count; continue; }
        addToWindow(window, key, count);
      }
    }
  }
  const lastAt = counters?.last_at && counters.last_at > now - FAILURE_RETENTION_MS ? new Date(counters.last_at).toISOString() : null;
  return { form_id: formId, last_24_hours: day, last_7_days: week, last_at: week.total ? lastAt : null,
    notified_at: counters?.notified_at ? new Date(counters.notified_at).toISOString() : null };
}

/** One form's failures of the last 24 hours and seven days (zeros when it has none). */
export async function readFormDeliveryFailures(orgId: string, siteId: string, formId: string, now = Date.now()): Promise<FormDeliveryFailures> {
  return summarize(formId, await getStore().getDoc<FailureCounters>(countersPath(orgId, siteId, formId)), now);
}

/** The forms of a site with a failure in the last seven days, newest first. */
export async function listFormDeliveryFailures(orgId: string, siteId: string, now = Date.now()): Promise<FormDeliveryFailures[]> {
  const docs = await getStore().listDocs<FailureCounters & { id: string }>(`${paths.site(orgId, siteId)}/form_failures`);
  return docs.map(doc => summarize(doc.id, doc, now)).filter(entry => entry.last_7_days.total > 0)
    .sort((a, b) => (b.last_at ?? '').localeCompare(a.last_at ?? ''));
}

/**
 * Whether the site's live pages report failures at all: they do from render
 * version 45. null when the site was never published or its publication
 * predates the record. Without it, "no failures" says nothing.
 */
export async function livePagesReportFailures(orgId: string, siteId: string): Promise<boolean | null> {
  const main = await getStore().getDoc<SiteVersion>(paths.version(orgId, siteId, MAIN_VERSION_ID));
  return typeof main?.last_deployed_render_version === 'number' ? main.last_deployed_render_version >= FORM_DELIVERY_FAILURE_RENDER_VERSION : null;
}

/**
 * Counts a report and says whether it raises a notice: three reports that
 * count toward the threshold within an hour (`recent` is that hour). The notice is claimed
 * in the same conditional write, so concurrent reports raise one.
 */
export async function countFormFailure(orgId: string, siteId: string, formId: string, report: FailureReport, now = Date.now(),
  options: { towardThreshold?: boolean } = {}): Promise<{ failures: FormDeliveryFailures; notify: boolean; recent: FailureWindow }> {
  // A report delivered late says nothing about now, and the caller counts an address once per form and hour.
  const counts = options.towardThreshold !== false && !report.late;
  const store = getStore();
  const path = countersPath(orgId, siteId, formId);
  const happened = now - report.age_ms;
  const hour = hourKey(happened);
  const key = `${report.stage}.${report.kind}`;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const current = await store.getDoc<FailureCounters>(path);
    const hours: FailureCounters['hours'] = {};
    for (const [name, counts] of Object.entries(current?.hours ?? {})) {
      if (hourStart(name) > now - FAILURE_RETENTION_MS - HOUR_MS) hours[name] = { ...counts };
    }
    const bucket = hours[hour] ?? (hours[hour] = {});
    bucket[key] = (bucket[key] ?? 0) + 1;
    if (report.late) bucket.late = (bucket.late ?? 0) + 1;
    const earlier = (Array.isArray(current?.received) ? current.received : []).filter(entry => entry && typeof entry.at === 'number' && entry.at > now - FAILURE_NOTICE_WINDOW_MS);
    const received = (counts ? [...earlier, { at: now, reason: key }] : earlier).slice(-RECEIPTS_KEPT);
    const notifiedAt = current?.notified_at ?? null;
    const notify = counts && received.length >= FAILURE_NOTICE_THRESHOLD && (notifiedAt === null || now - notifiedAt >= FAILURE_NOTICE_INTERVAL_MS);
    const next: FailureCounters = {
      form_id: formId, hours, received,
      last_at: Math.max(current?.last_at ?? 0, happened),
      notified_at: notify ? now : notifiedAt,
      notification: notify ? null : current?.notification ?? null,
      delete_at: now + FAILURE_RETENTION_MS + 2 * HOUR_MS,
    };
    if (await store.compareAndReplaceDoc(path, current, next as unknown as Record<string, unknown>)) return { failures: summarize(formId, next, now), notify, recent: recentWindow(received, now) };
  }
  throw new Error('Form failure counters are contended');
}

const KIND_TEXT: Record<FailureKind, string> = {
  network: 'could not reach the form service (no connection, or a content blocker or network filter stopped the request)',
  timeout: 'got no answer in time',
  http_error: 'got an error from the form service',
  bad_response: 'got an answer the form could not read',
  security_check_error: 'could not load or complete the spam check (Cloudflare Turnstile)',
};

/** "2 could not reach the form service …; 1 got no answer in time". */
export function describeFailureKinds(window: FailureWindow): string {
  return FAILURE_KINDS.filter(kind => window.by_kind[kind]).map(kind => `${window.by_kind[kind]} ${KIND_TEXT[kind]}`).join('; ');
}

/**
 * What became of the answers, by where the attempts failed: nothing reached
 * the service, the post may have arrived after all, or (a failed spam check)
 * the answers were sent and are kept as spam.
 */
export function describeFailureConsequences(window: FailureWindow): string[] {
  return failureConsequences(window).map(consequence => CONSEQUENCE_TEXT[consequence]);
}

const CONSEQUENCE_TEXT = {
  unsent: 'Where the form could not reach the form service or got an error from it, nothing was sent or stored: those attempts are not among the submissions.',
  maybe_arrived: 'Where the form got no answer in time, the submission may have arrived all the same: look for it among the submissions.',
  spam_check: 'Where the spam check failed, a form with one step was still sent without the check: those answers are under Spam, and you can release them there. A form with several steps was not sent.',
} as const;

function failureConsequences(window: FailureWindow): Array<keyof typeof CONSEQUENCE_TEXT> {
  const reasons = window.by_reason, out: Array<keyof typeof CONSEQUENCE_TEXT> = [];
  const count = (test: (reason: string) => boolean) => Object.entries(reasons).reduce((sum, [reason, n]) => sum + (test(reason) ? n ?? 0 : 0), 0);
  if (count(reason => reason.startsWith('ticket.') || (reason.startsWith('submit.') && reason !== 'submit.timeout'))) {
    out.push('unsent');
  }
  if (count(reason => reason === 'submit.timeout')) {
    out.push('maybe_arrived');
  }
  if (count(reason => reason.startsWith('security_check.'))) {
    out.push('spam_check');
  }
  return out;
}

/** The notice to an owner or administrator, in their language (`system.email.form_failure.*`; English is the text this file always wrote). */
function failureNotice(language: InterfaceLanguage, name: string, failures: FormDeliveryFailures, recent: FailureWindow, link: string | null): { subject: string; body: string } {
  const t = translator(language);
  const kinds = FAILURE_KINDS.filter(kind => recent.by_kind[kind]).map(kind => t(`system.email.form_failure.kind.${kind}`, { count: recent.by_kind[kind]! })).join('; ');
  return {
    subject: t('system.email.form_failure.subject', { name }),
    body: [
      `${t('system.email.form_failure.attempts', { count: recent.total, name, kinds })} ${t('system.email.form_failure.reports', { count: failures.last_24_hours.total })}`,
      t('system.email.form_failure.counted'),
      ...failureConsequences(recent).map(consequence => t(`system.email.form_failure.consequence.${consequence}`)),
      t('system.email.form_failure.advice'),
      ...(link ? [t('system.email.form_failure.link', { url: link })] : []),
      t('system.email.form_failure.limit'),
    ].join('\n\n'),
  };
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const attempts = (count: number) => `${count} ${count === 1 ? 'attempt' : 'attempts'}`;

const OPERATOR_ADDRESSES = 5;
/** Operator mail: at most one per Organization in this time, and OPERATOR_ALERT_CEILING for the whole installation. */
export const OPERATOR_ALERT_WINDOW_MS = 3_600_000;
export const OPERATOR_ALERT_CEILING = 6;

export type OperatorAlertOutcome = 'unset' | 'sent' | 'capped' | 'withheld' | 'not_configured' | 'failed';

/** The installation operator's addresses (FORM_FAILURE_ALERT_EMAIL, comma-separated, at most five). */
export function operatorAlertAddresses(env: Record<string, string | undefined> = process.env): string[] {
  return [...new Set((env.FORM_FAILURE_ALERT_EMAIL ?? '').split(',').map(address => address.trim()).filter(address => /^[^\s@<>,]+@[^\s@<>,]+$/.test(address)))]
    .slice(0, OPERATOR_ADDRESSES);
}

const countsText = (counts: Partial<Record<string, number>>) => Object.entries(counts).map(([name, count]) => `${name} ${count}`).join(', ') || 'none';

// How many alerts were not mailed since the last operator mail. A count only, kept with the limiter's counters.
const cappedPath = () => rateLimitPath('form-failure-operator-capped');
async function cappedAlerts(change: 'add' | 'read' | 'clear', now: number): Promise<number> {
  const store = getStore();
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const current = await store.getDoc<{ count: number; reset_at: number }>(cappedPath());
    const count = current && Number.isSafeInteger(current.count) && current.count > 0 ? current.count : 0;
    if (change === 'read' || (change === 'clear' && !count)) return count;
    const until = now + FAILURE_RETENTION_MS;
    const next = { count: change === 'add' ? count + 1 : 0, reset_at: until, delete_at: until };
    if (await store.compareAndReplaceDoc(cappedPath(), current, next)) return next.count;
  }
  return 0;
}

/**
 * Tells the person who runs the installation, through the platform's own
 * sender (ACCOUNT_EMAIL), whether or not the Site has an e-mail connector.
 * Bounds: a form raises an alert at most once in 24 hours (countFormFailure),
 * an Organization gets the operator mailed at most once an hour, and the
 * whole installation OPERATOR_ALERT_CEILING times an hour, so nobody with a
 * form of their own can use up the operator's mail for everyone else. An
 * alert that is not mailed is counted, and the next mail says how many were.
 * Never throws.
 */
export async function alertOperator(orgId: string, siteId: string, formId: string, failures: FormDeliveryFailures, recent: FailureWindow, now = Date.now()): Promise<OperatorAlertOutcome> {
  try {
    const addresses = operatorAlertAddresses();
    if (!addresses.length) return 'unset';
    const allowed = addresses.filter(address => restrictRecipients({ to: address }).message);
    if (!allowed.length) return 'withheld';
    const perOrganization = await rateLimit(`form-failure-operator-org:${orgId}`, 1, OPERATOR_ALERT_WINDOW_MS, { scope: `organizations/${orgId}` });
    if (!perOrganization.allowed || !(await rateLimit('form-failure-operator-alert', OPERATOR_ALERT_CEILING, OPERATOR_ALERT_WINDOW_MS)).allowed) {
      await cappedAlerts('add', now);
      return 'capped';
    }
    const capped = await cappedAlerts('read', now);
    const portal = (process.env.PORTAL_PUBLIC_URL ?? '').replace(/\/$/, '');
    const lines = [
      `Visitors' browsers reported failed attempts to send a form: ${attempts(recent.total)} within the last hour, each from a different address.`,
      [`Organization: ${orgId}`, `Site: ${siteId}`, `Form: ${formId}`,
        `Last hour, by step: ${countsText(recent.by_stage)}`, `Last hour, by kind: ${countsText(recent.by_kind)}`,
        `Reports in the last 24 hours: ${failures.last_24_hours.total} (${failures.last_24_hours.late} delivered late)`,
        ...(portal ? [`Form page: ${portal}/app/sites/${siteId}/forms/${formId}`] : [])].join('\n'),
      'The reports hold no visitor data. "network" and "timeout" on the ticket or submit step mean that browsers could not reach the forms service; "security_check" means that Cloudflare Turnstile could not be loaded or completed.',
      ...(capped ? [`${capped} more ${capped === 1 ? 'alert was' : 'alerts were'} not mailed since the previous message; they are in the log (event form_client_failure_alert, operator "capped").`] : []),
      `A form raises an alert at most once in 24 hours. This address gets at most one message per Organization per hour and ${OPERATOR_ALERT_CEILING} per hour for the whole installation.`,
    ];
    const text = lines.join('\n\n');
    const html = lines.map(line => `<p>${line.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`).replace(/\n/g, '<br>')}</p>`).join('');
    let sent = 0, unconfigured = false;
    for (const to of allowed) {
      try { await sendAccountMail({ to, subject: `Typeroll: attempts to send a form failed (site ${siteId})`, text, html }); sent++; }
      catch (error) {
        if (error instanceof Error && /not configured/i.test(error.message)) { unconfigured = true; break; }
        logWarning('form_failure_notice_failed', error, { org_id: orgId, site_id: siteId, form_id: formId, recipient: 'operator' });
      }
    }
    if (sent && capped) await cappedAlerts('clear', now);
    return sent ? 'sent' : unconfigured ? 'not_configured' : 'failed';
  } catch (error) {
    logWarning('form_failure_notice_failed', error, { org_id: orgId, site_id: siteId, form_id: formId, recipient: 'operator' });
    return 'failed';
  }
}

/**
 * Tells the Organization's owners and administrators, through the Site's own
 * e-mail connector, and the installation's operator (alertOperator). `recent`
 * is the hour of reports that raised the notice, so the numbers in the mail
 * are the ones that caused it. Never throws: the alert line is written either way.
 */
export async function notifyFormFailures(orgId: string, siteId: string, formId: string, failures: FormDeliveryFailures, recent: FailureWindow, now = Date.now(),
  send: typeof sendApplicationEmail = sendApplicationEmail): Promise<NonNullable<FailureCounters['notification']>> {
  const store = getStore();
  let outcome: NonNullable<FailureCounters['notification']> = { status: 'no_recipient', recipients: 0 };
  try {
    const form = await store.getDoc<Form>(`${paths.forms(orgId, siteId)}/${formId}`);
    const people = (await accessDecisions().organizationPeople(orgId))
      .filter(person => person.role && ['owner', 'admin'].includes(person.role) && person.email).slice(0, NOTICE_RECIPIENTS);
    const portal = (process.env.PORTAL_PUBLIC_URL ?? '').replace(/\/$/, '');
    const day = new Date(now).toISOString().slice(0, 10);
    const name = form?.name ?? formId;
    const link = portal ? `${portal}/app/sites/${siteId}/forms/${formId}` : null;
    // Each person reads it in their own language, else in the Site's (lib/mail-language.ts).
    const siteLanguage = people.length ? await formSiteLanguage(orgId, siteId) : null;
    let sent = 0, configured = true, failed = false;
    for (const person of people) {
      try {
        const notice = failureNotice(await siteMailLanguage({ recipientUserId: person.user_id, siteLanguage }), name, failures, recent, link);
        const receipt = await send({ orgId, siteId, installationId: 'core-form-failures' }, {
          idempotency_key: hash(JSON.stringify(['form-failures', orgId, siteId, formId, day, person.user_id])), to: person.email!, subject: notice.subject, text: notice.body,
        });
        // An uncertain send is not repeated (email/delivery.ts); only a definite failure counts as one.
        if (receipt.status === 'failed') failed = true; else sent++;
      } catch (error) {
        if (error instanceof DeliveryError && error.status === 409 && /not configured/i.test(error.message)) { configured = false; break; }
        failed = true;
        logWarning('form_failure_notice_failed', error, { org_id: orgId, site_id: siteId, form_id: formId });
      }
    }
    outcome = !people.length ? { status: 'no_recipient', recipients: 0 }
      : !configured ? { status: 'not_configured', recipients: 0 }
        : sent ? { status: 'sent', recipients: sent } : { status: failed ? 'failed' : 'no_recipient', recipients: 0 };
  } catch (error) {
    outcome = { status: 'failed', recipients: 0 };
    logWarning('form_failure_notice_failed', error, { org_id: orgId, site_id: siteId, form_id: formId });
  }
  const operator = await alertOperator(orgId, siteId, formId, failures, recent, now);
  logFailure('form_client_failure_alert', `Attempts to send a form failed: ${recent.total} within the last hour`, {
    org_id: orgId, site_id: siteId, form_id: formId, last_hour: recent.total, last_24_hours: failures.last_24_hours.total, last_7_days: failures.last_7_days.total,
    by_kind: recent.by_kind, by_stage: recent.by_stage, notice: outcome.status, recipients: outcome.recipients, operator,
  }, 'warn');
  try { await store.updateDoc(countersPath(orgId, siteId, formId), { notification: outcome }); }
  catch (error) { logWarning('form_failure_notice_failed', error, { org_id: orgId, site_id: siteId, form_id: formId }); }
  return outcome;
}
