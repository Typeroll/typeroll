// Visitors who could not send a form: the report endpoint, its validation,
// limits and privacy guarantees, the counters and their retention, the
// notice threshold and the operator listing.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import type { Site } from '@typeroll/shared';

process.env.AUTH_TRUST_PROXY_HOPS = '1';

const sendMock = vi.fn(async (..._args: unknown[]) => ({ ok: true, id: 'provider-1' }));
vi.mock('../../lib/email', () => ({ sendViaConnector: (...args: unknown[]) => sendMock(...args) }));

const ORG = 'orgone';
const SITE = 'mysite';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let ip = 0;
const nextIp = () => `198.51.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}`;

async function store() {
  const { getStore } = await import('../../lib/datastore');
  return getStore();
}

async function setup(options: { connector?: boolean } = {}) {
  makeTmpFixtures();
  await resetDatastore();
  process.env.FORMS_HMAC_SECRET = 'f'.repeat(48);
  process.env.FORMS_PUBLIC_URL = 'https://forms.example.test';
  process.env.PORTAL_PUBLIC_URL = 'https://portal.example.test';
  const db = await store();
  await db.setDoc(paths.org(ORG), { name: 'Org', created_at: 'x' });
  await db.setDoc(paths.site(ORG, SITE), { name: 'S', created_at: new Date().toISOString() } satisfies Partial<Site>);
  await db.setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: 'x', last_deployed_render_version: 45 });
  await db.setDoc(`${paths.forms(ORG, SITE)}/contact`, { name: 'Contact', created_at: 'x', steps: [{ id: 'main', blocks: [{ id: 'n', type: 'form/text', data: { name: 'name', label: 'Name' } }] }], actions: [] });
  await db.setDoc(`${paths.forms(ORG, SITE)}/owned`, { name: 'Owned by an app', created_at: 'x', steps: [{ id: 'main', blocks: [] }], target: { installation_id: 'inst-1', endpoint: 'submit' } });
  await db.setDoc(`${paths.members(ORG)}/u-owner`, { role: 'owner', email: 'owner@org.test', joined_at: '2026-01-01T00:00:00.000Z' });
  await db.setDoc(`${paths.members(ORG)}/u-admin`, { role: 'admin', email: 'admin@org.test', joined_at: '2026-01-01T00:00:00.000Z' });
  await db.setDoc(`${paths.members(ORG)}/u-editor`, { role: 'editor', email: 'editor@org.test', joined_at: '2026-01-01T00:00:00.000Z' });
  if (options.connector !== false) {
    await db.setDoc(paths.integrations(ORG, SITE), { email: { type: 'smtp', from: 'Site <no-reply@site.test>', config: { host: 'h', port: 587, secure: false, user: 'u', password_enc: '' } } });
  }
  const { signFormToken } = await import('../../lib/forms-signing');
  return signFormToken(ORG, SITE, 'contact');
}

async function report(fields: Record<string, string>, options: { json?: boolean; address?: string; raw?: BodyInit; headers?: Record<string, string> } = {}) {
  const { POST } = await import('../../pages/api/forms/failure');
  const body = options.raw ?? (options.json ? JSON.stringify(fields) : new URLSearchParams(fields));
  const response = await (POST({ request: new Request('http://localhost/api/forms/failure', { method: 'POST',
    headers: { 'x-forwarded-for': options.address ?? nextIp(), ...(options.json ? { 'content-type': 'application/json' } : {}), ...options.headers }, body }) } as never) as Promise<Response>);
  return { status: response.status, headers: response.headers, body: await response.json() as Record<string, any> };
}

const counters = async (form = 'contact') => (await store()).getDoc<Record<string, any>>(`${paths.site(ORG, SITE)}/form_failures/${form}`);

let warn: ReturnType<typeof vi.spyOn>;
const logged = (event: string): Array<Record<string, unknown>> => (warn.mock.calls as unknown[][]).map((call) => { try { return JSON.parse(String(call[0])) as Record<string, unknown>; } catch { return null; } })
  .filter((line): line is Record<string, unknown> => line?.event === event);

beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}); sendMock.mockClear(); });
afterEach(() => { warn.mockRestore(); vi.useRealTimers(); });

describe('POST /api/forms/failure', () => {
  it('counts a report and writes one log line with the form and the failure, nothing else', async () => {
    const token = await setup();
    const answer = await report({ _token: token, stage: 'ticket', kind: 'network', rv: '45', age: '1200', name: 'Ada Lovelace', message: 'my secret answer' });
    expect(answer).toMatchObject({ status: 200, body: { v: 1, ok: true, counted: true } });
    const lines = logged('form_client_failure');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ event: 'form_client_failure', org_id: ORG, site_id: SITE, form_id: 'contact', stage: 'ticket', kind: 'network', status: null, code: null, render_version: 45, late: false, age_seconds: 1 });
    expect(JSON.stringify(lines)).not.toMatch(/Ada|secret|198\.51/);
    // What is stored: counts by hour, receipt times and the retention. No visitor, no status, no code.
    const doc = (await counters())!;
    expect(Object.keys(doc).sort()).toEqual(['delete_at', 'form_id', 'hours', 'id', 'last_at', 'notification', 'notified_at', 'received']);
    expect(Object.values(doc.hours)).toEqual([{ 'ticket.network': 1 }]);
    expect(JSON.stringify(doc)).not.toMatch(/Ada|secret|198\.51/);
  });

  it('answers like the ticket endpoint: any origin, no preflight needed for a form post', async () => {
    const token = await setup();
    const answer = await report({ _token: token, stage: 'submit', kind: 'timeout' }, { headers: { origin: 'https://www.customer.test' } });
    expect(answer.headers.get('access-control-allow-origin')).toBe('*');
    expect(answer.headers.get('cache-control')).toBe('no-store');
    const { OPTIONS } = await import('../../pages/api/forms/failure');
    const preflight = OPTIONS({} as never) as Response;
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-methods')).toBe('POST, OPTIONS');
    // A page on a customer's domain may post it: the origin check does not apply.
    const { enforceCsrf } = await import('../../lib/csrf');
    const url = new URL('https://forms.example.test/api/forms/failure');
    expect(enforceCsrf({ request: new Request(url, { method: 'POST', headers: { origin: 'https://www.customer.test' } }), url })).toBeNull();
  });

  it('takes JSON too, with the status and whether it was delivered late', async () => {
    const token = await setup();
    expect((await report({ token, stage: 'submit', kind: 'http_error', status: '502', late: '1', age: String(2 * HOUR) }, { json: true })).body).toMatchObject({ ok: true });
    expect(logged('form_client_failure')[0]).toMatchObject({ stage: 'submit', kind: 'http_error', status: 502, late: true, age_seconds: 7200 });
    const { readFormDeliveryFailures } = await import('../../lib/forms/delivery-failures');
    expect(await readFormDeliveryFailures(ORG, SITE, 'contact')).toMatchObject({ last_24_hours: { total: 1, late: 1, by_kind: { http_error: 1 }, by_stage: { submit: 1 } } });
  });

  it('refuses a token it did not sign, an unknown form and a form an app owns', async () => {
    const token = await setup();
    const { signFormToken } = await import('../../lib/forms-signing');
    expect(await report({ _token: `${token}x`, stage: 'ticket', kind: 'network' })).toMatchObject({ status: 403, body: { code: 'invalid_token' } });
    expect(await report({ stage: 'ticket', kind: 'network' })).toMatchObject({ status: 403, body: { code: 'invalid_token' } });
    expect(await report({ _token: signFormToken(ORG, SITE, 'gone'), stage: 'ticket', kind: 'network' })).toMatchObject({ status: 404, body: { code: 'form_not_found' } });
    expect(await report({ _token: signFormToken(ORG, SITE, 'owned'), stage: 'ticket', kind: 'network' })).toMatchObject({ status: 404, body: { code: 'form_not_found' } });
    expect(await report({ _token: signFormToken('otherorg', 'othersite', 'contact'), stage: 'ticket', kind: 'network' })).toMatchObject({ status: 404 });
    expect(logged('form_client_failure')).toHaveLength(0);
    expect(await counters()).toBeNull();
  });

  it.each([
    [{ stage: 'page', kind: 'network' }, 'stage'],
    [{ stage: 'submit', kind: 'crashed' }, 'kind'],
    [{ stage: 'submit', kind: 'security_check_error' }, 'kind'],
    [{ stage: 'security_check', kind: 'network' }, 'kind'],
    [{ stage: 'submit', kind: 'http_error', status: '99' }, 'status'],
    [{ stage: 'submit', kind: 'http_error', status: '500 OR 1=1' }, 'status'],
    [{ stage: 'security_check', kind: 'timeout', status: '500' }, 'status'],
    [{ stage: 'security_check', kind: 'security_check_error', code: 'call me on 0701234567' }, 'code'],
    [{ stage: 'security_check', kind: 'security_check_error', code: 'x'.repeat(33) }, 'code'],
    [{ stage: 'submit', kind: 'network', code: '110200' }, 'code'],
    [{ stage: 'submit', kind: 'network', rv: 'latest' }, 'rv'],
    [{ stage: 'submit', kind: 'network', age: '-5' }, 'age'],
    [{ stage: 'submit', kind: 'network', age: String(8 * DAY) }, 'age'],
    [{ stage: 'submit', kind: 'network', late: 'yes' }, 'late'],
  ])('refuses %j (%s)', async (fields, field) => {
    const token = await setup();
    expect(await report({ _token: token, ...fields })).toMatchObject({ status: 400, body: { ok: false, code: 'invalid_report', field } });
    expect(await counters()).toBeNull();
    expect(logged('form_client_failure')).toHaveLength(0);
  });

  it('accepts a Turnstile error code and logs it without storing it', async () => {
    const token = await setup();
    expect((await report({ _token: token, stage: 'security_check', kind: 'security_check_error', code: '110200' })).status).toBe(200);
    expect(logged('form_client_failure')[0]).toMatchObject({ stage: 'security_check', kind: 'security_check_error', code: '110200' });
    expect(JSON.stringify(await counters())).not.toContain('110200');
  });

  it('refuses a body over the size limit', async () => {
    const token = await setup();
    expect(await report({}, { raw: new URLSearchParams({ _token: token, stage: 'ticket', kind: 'network', padding: 'x'.repeat(3000) }) })).toMatchObject({ status: 413, body: { code: 'payload_too_large' } });
    expect(await counters()).toBeNull();
  });

  it('limits reports per address', async () => {
    const token = await setup();
    const address = '203.0.113.9';
    for (let index = 0; index < 20; index++) expect((await report({ _token: token, stage: 'ticket', kind: 'network' }, { address })).status).toBe(200);
    expect(await report({ _token: token, stage: 'ticket', kind: 'network' }, { address })).toMatchObject({ status: 429, body: { code: 'rate_limited' } });
    expect((await report({ _token: token, stage: 'ticket', kind: 'network' })).status).toBe(200);
  });

  it('limits reports per form whatever the address, so a flood cannot drive the counters', async () => {
    const token = await setup();
    for (let index = 0; index < 60; index++) expect((await report({ _token: token, stage: 'ticket', kind: 'network' })).status).toBe(200);
    expect(await report({ _token: token, stage: 'ticket', kind: 'network' })).toMatchObject({ status: 429, body: { code: 'rate_limited' } });
    expect(logged('form_client_failure')).toHaveLength(60);
    const { readFormDeliveryFailures } = await import('../../lib/forms/delivery-failures');
    expect((await readFormDeliveryFailures(ORG, SITE, 'contact')).last_24_hours.total).toBe(60);
  });

  it('logs but counts nothing while a transfer has the site frozen', async () => {
    const token = await setup();
    const db = await store();
    const site = (await db.getDoc<Site>(paths.site(ORG, SITE)))!;
    await db.setDoc(paths.site(ORG, SITE), { ...site, transfer: { id: 't1', status: 'executing' } } as never);
    expect((await report({ _token: token, stage: 'ticket', kind: 'network' })).body).toMatchObject({ ok: true, counted: false });
    expect(logged('form_client_failure')).toHaveLength(1);
    expect(await counters()).toBeNull();
  });
});

describe('counters', () => {
  const failure = (overrides: Record<string, unknown> = {}) => ({ stage: 'submit' as const, kind: 'network' as const, status: null, code: null, render_version: 45, age_ms: 0, late: false, ...overrides });

  it('counts by kind and stage in the last 24 hours and seven days, by when it happened', async () => {
    await setup();
    const { countFormFailure, readFormDeliveryFailures } = await import('../../lib/forms/delivery-failures');
    const now = Date.parse('2026-12-25T12:30:00.000Z');
    await countFormFailure(ORG, SITE, 'contact', failure(), now);
    await countFormFailure(ORG, SITE, 'contact', failure({ stage: 'ticket', kind: 'timeout' }), now);
    await countFormFailure(ORG, SITE, 'contact', failure({ stage: 'security_check', kind: 'security_check_error', code: '110200', age_ms: 3 * DAY, late: true }), now);
    const read = await readFormDeliveryFailures(ORG, SITE, 'contact', now);
    expect(read).toEqual({
      form_id: 'contact',
      last_24_hours: { total: 2, late: 0, by_kind: { network: 1, timeout: 1 }, by_stage: { submit: 1, ticket: 1 }, by_reason: { 'submit.network': 1, 'ticket.timeout': 1 } },
      last_7_days: { total: 3, late: 1, by_kind: { network: 1, timeout: 1, security_check_error: 1 }, by_stage: { submit: 1, ticket: 1, security_check: 1 },
        by_reason: { 'submit.network': 1, 'ticket.timeout': 1, 'security_check.security_check_error': 1 } },
      // The third report was delivered late: it is counted, but not toward a notice.
      last_at: '2026-12-25T12:30:00.000Z', notified_at: null,
    });
    // A day and a half later the first two have left the last 24 hours.
    expect((await readFormDeliveryFailures(ORG, SITE, 'contact', now + 36 * HOUR)).last_24_hours.total).toBe(0);
    expect((await readFormDeliveryFailures(ORG, SITE, 'contact', now + 36 * HOUR)).last_7_days.total).toBe(3);
  });

  it('forgets a failure after seven days and lets the store remove counters nobody adds to', async () => {
    await setup();
    const { countFormFailure, readFormDeliveryFailures, listFormDeliveryFailures, FAILURE_RETENTION_MS } = await import('../../lib/forms/delivery-failures');
    const now = Date.parse('2026-12-01T08:00:00.000Z');
    await countFormFailure(ORG, SITE, 'contact', failure(), now);
    expect((await counters())!.delete_at).toBe(now + FAILURE_RETENTION_MS + 2 * HOUR);
    const later = now + 8 * DAY;
    expect(await readFormDeliveryFailures(ORG, SITE, 'contact', later)).toMatchObject({ last_7_days: { total: 0 }, last_at: null });
    expect(await listFormDeliveryFailures(ORG, SITE, later)).toEqual([]);
    // The next report drops the old hour from the stored counters.
    await countFormFailure(ORG, SITE, 'contact', failure(), later);
    expect(Object.keys((await counters())!.hours)).toEqual(['2026-12-09T08']);
  });

  it('stays bounded: one bucket per hour and at most ten receipt times', async () => {
    await setup();
    const { countFormFailure } = await import('../../lib/forms/delivery-failures');
    const now = Date.parse('2026-12-25T12:00:00.000Z');
    for (let index = 0; index < 30; index++) await countFormFailure(ORG, SITE, 'contact', failure(), now + index * 1000);
    const doc = (await counters())!;
    expect(doc.hours).toEqual({ '2026-12-25T12': { 'submit.network': 30 } });
    expect(doc.received).toHaveLength(10);
  });

  it('lists the forms of a site with failures, and says whether the live pages report them', async () => {
    await setup();
    const { countFormFailure, listFormDeliveryFailures, livePagesReportFailures } = await import('../../lib/forms/delivery-failures');
    expect(await listFormDeliveryFailures(ORG, SITE)).toEqual([]);
    await countFormFailure(ORG, SITE, 'contact', failure());
    expect(await listFormDeliveryFailures(ORG, SITE)).toMatchObject([{ form_id: 'contact', last_24_hours: { total: 1 } }]);
    expect(await livePagesReportFailures(ORG, SITE)).toBe(true);
    await (await store()).setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: 'x', last_deployed_render_version: 44 });
    expect(await livePagesReportFailures(ORG, SITE)).toBe(false);
    await (await store()).setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: 'x' });
    expect(await livePagesReportFailures(ORG, SITE)).toBeNull();
  });

  it('is a collection the site transfer registry knows', async () => {
    const { SITE_COLLECTIONS } = await import('../../lib/site-transfer/registry');
    expect(SITE_COLLECTIONS.form_failures).toBe('source');
  });
});

describe('notice', () => {
  it('tells the owners and administrators once three reports arrive within an hour, and then not again for a day', async () => {
    const token = await setup();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-25T09:00:00.000Z'));
    for (let index = 0; index < 2; index++) await report({ _token: token, stage: 'ticket', kind: 'network' });
    expect(sendMock).not.toHaveBeenCalled();
    expect(logged('form_client_failure_alert')).toHaveLength(0);
    await report({ _token: token, stage: 'submit', kind: 'timeout' });
    expect(sendMock).toHaveBeenCalledTimes(2);
    const messages = sendMock.mock.calls.map((call) => call[1] as { to: string; subject: string; text?: string; html?: string });
    expect(messages.map((message) => message.to).sort()).toEqual(['admin@org.test', 'owner@org.test']);
    expect(messages[0]!.subject).toBe('Attempts to send the form "Contact" failed');
    expect(JSON.stringify(messages[0])).toContain('3 attempts to send the form \\"Contact\\" failed within the last hour: 2 could not reach the form service');
    // What became of the answers, by where the attempts failed.
    expect(JSON.stringify(messages[0])).toContain('nothing was sent or stored');
    expect(JSON.stringify(messages[0])).toContain('the submission may have arrived all the same');
    expect(JSON.stringify(messages[0])).not.toContain('under Spam');
    expect(JSON.stringify(messages[0])).toContain('https://portal.example.test/app/sites/mysite/forms/contact');
    expect(logged('form_client_failure_alert')).toEqual([expect.objectContaining({ org_id: ORG, site_id: SITE, form_id: 'contact', last_hour: 3, last_24_hours: 3, notice: 'sent', recipients: 2, by_kind: { network: 2, timeout: 1 } })]);
    expect(await counters()).toMatchObject({ notified_at: Date.parse('2026-12-25T09:00:00.000Z'), notification: { status: 'sent', recipients: 2 } });
    // More reports the same day raise nothing.
    for (let index = 0; index < 5; index++) await report({ _token: token, stage: 'ticket', kind: 'network' });
    expect(sendMock).toHaveBeenCalledTimes(2);
    expect(logged('form_client_failure_alert')).toHaveLength(1);
    // The next day they do again.
    vi.setSystemTime(new Date('2026-12-26T09:30:00.000Z'));
    for (let index = 0; index < 3; index++) await report({ _token: token, stage: 'ticket', kind: 'network' });
    expect(sendMock).toHaveBeenCalledTimes(4);
    expect(logged('form_client_failure_alert')).toHaveLength(2);
  });

  it('raises nothing for three reports spread over more than an hour', async () => {
    const token = await setup();
    vi.useFakeTimers({ toFake: ['Date'] });
    for (const time of ['2026-12-25T09:00:00.000Z', '2026-12-25T09:40:00.000Z', '2026-12-25T10:10:00.000Z']) {
      vi.setSystemTime(new Date(time));
      await report({ _token: token, stage: 'ticket', kind: 'network' });
    }
    expect(sendMock).not.toHaveBeenCalled();
    expect(logged('form_client_failure_alert')).toHaveLength(0);
    expect((await counters())!.notified_at).toBeNull();
  });

  it('writes the alert line and sends no mail when the site has no e-mail connector', async () => {
    const token = await setup({ connector: false });
    for (let index = 0; index < 3; index++) expect((await report({ _token: token, stage: 'ticket', kind: 'network' })).body).toMatchObject({ ok: true, counted: true });
    expect(sendMock).not.toHaveBeenCalled();
    expect(logged('form_client_failure_alert')).toEqual([expect.objectContaining({ notice: 'not_configured', recipients: 0 })]);
    expect(await counters()).toMatchObject({ notification: { status: 'not_configured', recipients: 0 } });
  });
});

describe('operator alert', () => {
  type Mail = { to: string; subject: string; text: string; html: string };
  async function withSender(sender: (mail: Mail) => Promise<void>) {
    const { _setAccountMailSenderForTests } = await import('../../lib/identity/account-mail');
    _setAccountMailSenderForTests(sender);
  }
  afterEach(async () => {
    delete process.env.FORM_FAILURE_ALERT_EMAIL;
    delete process.env.MAIL_ALLOWED_RECIPIENT_DOMAINS;
    (await import('../../lib/identity/account-mail'))._setAccountMailSenderForTests(null);
  });
  const three = async (token: string) => { for (let index = 0; index < 3; index++) expect((await report({ _token: token, stage: 'ticket', kind: 'network' })).body).toMatchObject({ ok: true, counted: true }); };

  it('mails the operator through the platform sender, also for a site without an e-mail connector', async () => {
    const token = await setup({ connector: false });
    process.env.FORM_FAILURE_ALERT_EMAIL = 'ops@host.test, second@host.test, not-an-address';
    const mails: Mail[] = [];
    await withSender(async (mail) => { mails.push(mail); });
    await three(token);
    expect(mails.map((mail) => mail.to)).toEqual(['ops@host.test', 'second@host.test']);
    expect(mails[0]!.subject).toBe(`Typeroll: attempts to send a form failed (site ${SITE})`);
    for (const part of [`Organization: ${ORG}`, `Site: ${SITE}`, 'Form: contact', 'Reports in the last 24 hours: 3', 'Last hour, by step: ticket 3', 'Last hour, by kind: network 3', 'https://portal.example.test/app/sites/mysite/forms/contact']) expect(mails[0]!.text).toContain(part);
    expect(mails[0]!.text).not.toMatch(/198\.51\./);
    expect(sendMock).not.toHaveBeenCalled();
    expect(logged('form_client_failure_alert')).toEqual([expect.objectContaining({ notice: 'not_configured', operator: 'sent', by_stage: { ticket: 3 } })]);
  });

  it('sends nothing to an operator when the setting is unset', async () => {
    const token = await setup();
    const mails: Mail[] = [];
    await withSender(async (mail) => { mails.push(mail); });
    await three(token);
    expect(mails).toHaveLength(0);
    expect(logged('form_client_failure_alert')).toEqual([expect.objectContaining({ notice: 'sent', operator: 'unset' })]);
  });

  async function otherOrganization(org: string) {
    const db = await store();
    await db.setDoc(paths.org(org), { name: org, created_at: 'x' });
    await db.setDoc(paths.site(org, SITE), { name: 'S', created_at: new Date().toISOString() });
    await db.setDoc(`${paths.forms(org, SITE)}/contact`, { name: 'Contact', created_at: 'x', steps: [{ id: 'main', blocks: [] }], actions: [] });
    const { signFormToken } = await import('../../lib/forms-signing');
    return signFormToken(org, SITE, 'contact');
  }

  it('mails once per Organization per hour, so one Organization cannot use up the operator\'s mail', async () => {
    const token = await setup();
    const db = await store();
    await db.setDoc(`${paths.forms(ORG, SITE)}/second`, { name: 'Second', created_at: 'x', steps: [{ id: 'main', blocks: [] }], actions: [] });
    const { signFormToken } = await import('../../lib/forms-signing');
    const other = await otherOrganization('orgtwo');
    process.env.FORM_FAILURE_ALERT_EMAIL = 'ops@host.test';
    const mails: Mail[] = [];
    await withSender(async (mail) => { mails.push(mail); });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-25T09:00:00.000Z'));
    await three(token);
    await three(signFormToken(ORG, SITE, 'second'));
    expect(mails).toHaveLength(1);
    expect(logged('form_client_failure_alert').map((line) => [line.form_id, line.operator])).toEqual([['contact', 'sent'], ['second', 'capped']]);
    // Another Organization's form is mailed all the same, and the mail says what was left out before it.
    await three(other);
    expect(mails).toHaveLength(2);
    expect(mails[1]!.text).toContain('Organization: orgtwo');
    expect(mails[1]!.text).toContain('1 more alert was not mailed since the previous message');
    expect(mails[0]!.text).not.toContain('not mailed since');
    // The same form raises nothing more that day, whatever the hour.
    vi.setSystemTime(new Date('2026-12-25T11:00:00.000Z'));
    await three(token);
    expect(mails).toHaveLength(2);
    // The next day the operator is told again, without a count of what is long reported.
    vi.setSystemTime(new Date('2026-12-26T09:30:00.000Z'));
    await three(token);
    expect(mails).toHaveLength(3);
    expect(mails[2]!.text).not.toContain('not mailed since');
  });

  it('mails at most six times an hour for the whole installation and counts the rest', async () => {
    await setup();
    const { OPERATOR_ALERT_CEILING } = await import('../../lib/forms/delivery-failures');
    expect(OPERATOR_ALERT_CEILING).toBe(6);
    process.env.FORM_FAILURE_ALERT_EMAIL = 'ops@host.test';
    const mails: Mail[] = [];
    await withSender(async (mail) => { mails.push(mail); });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-25T09:00:00.000Z'));
    for (let index = 0; index < 8; index++) await three(await otherOrganization(`org${index}`));
    expect(mails).toHaveLength(6);
    expect(logged('form_client_failure_alert').map((line) => line.operator)).toEqual(['sent', 'sent', 'sent', 'sent', 'sent', 'sent', 'capped', 'capped']);
    vi.setSystemTime(new Date('2026-12-25T10:01:00.000Z'));
    await three(await otherOrganization('orglater'));
    expect(mails).toHaveLength(7);
    expect(mails[6]!.text).toContain('2 more alerts were not mailed since the previous message');
  });

  it('tolerates a sender that fails: the report is counted and the outcome logged', async () => {
    const token = await setup();
    process.env.FORM_FAILURE_ALERT_EMAIL = 'ops@host.test';
    await withSender(async () => { throw new Error('provider said no'); });
    await three(token);
    expect(logged('form_client_failure_alert')).toEqual([expect.objectContaining({ notice: 'sent', operator: 'failed' })]);
    expect(logged('form_failure_notice_failed')).toEqual([expect.objectContaining({ recipient: 'operator' })]);
    expect((await counters())!.hours).toBeTruthy();
  });

  it('says so when the platform sender is not configured, and respects the allowed recipient domains', async () => {
    let token = await setup();
    process.env.FORM_FAILURE_ALERT_EMAIL = 'ops@host.test';
    await withSender(async () => { throw new Error('Account email is not configured'); });
    await three(token);
    expect(logged('form_client_failure_alert').at(-1)).toMatchObject({ operator: 'not_configured' });
    token = await setup();
    process.env.MAIL_ALLOWED_RECIPIENT_DOMAINS = 'allowed.test';
    const mails: Mail[] = [];
    await withSender(async (mail) => { mails.push(mail); });
    await three(token);
    expect(mails).toHaveLength(0);
    expect(logged('form_client_failure_alert').at(-1)).toMatchObject({ operator: 'withheld' });
  });

  it('reads at most five addresses and drops what is not one', async () => {
    const { operatorAlertAddresses } = await import('../../lib/forms/delivery-failures');
    expect(operatorAlertAddresses({})).toEqual([]);
    expect(operatorAlertAddresses({ FORM_FAILURE_ALERT_EMAIL: ' a@x.test,a@x.test, b@x.test ,c,<d@x.test>,e@x.test,f@x.test,g@x.test,h@x.test' })).toEqual(['a@x.test', 'b@x.test', 'e@x.test', 'f@x.test', 'g@x.test']);
  });
});

describe('language', () => {
  it('answers a Dutch visitor in Dutch before the site is known, and offers Dutch defaults', async () => {
    const { requestLanguage } = await import('../../pages/api/forms/submit');
    expect(['nl-NL,nl;q=0.9,en;q=0.8', 'nl-BE', 'sv-SE,sv;q=0.9', 'de-DE,de', '', null].map(requestLanguage)).toEqual(['nl', 'nl', 'sv', 'en', 'en', 'en']);
    const { visitorEmailDefaults } = await import('../../lib/forms/success-email');
    expect(visitorEmailDefaults('nl-BE').subject).toBe('Bedankt voor je bericht');
    expect(visitorEmailDefaults('sv').subject).toBe('Tack för ditt meddelande');
    expect(visitorEmailDefaults('de').subject).toBe('Thanks for your message');
  });
});

describe('what counts toward a notice', () => {
  it('counts an address once per form and hour: one visitor who tries again and again raises none', async () => {
    const token = await setup();
    for (let index = 0; index < 5; index++) expect((await report({ _token: token, stage: 'submit', kind: 'network' }, { address: '203.0.113.9' })).body).toMatchObject({ ok: true, counted: true });
    expect(sendMock).not.toHaveBeenCalled();
    expect(logged('form_client_failure_alert')).toHaveLength(0);
    expect((await counters())!.received).toHaveLength(1);
    const { readFormDeliveryFailures } = await import('../../lib/forms/delivery-failures');
    expect((await readFormDeliveryFailures(ORG, SITE, 'contact')).last_24_hours.total).toBe(5);
    // Two more addresses make three.
    await report({ _token: token, stage: 'submit', kind: 'network' });
    await report({ _token: token, stage: 'submit', kind: 'network' });
    expect(logged('form_client_failure_alert')).toHaveLength(1);
    // Nothing about the address is in the counters.
    expect(JSON.stringify(await counters())).not.toContain('203.0.113');
  });

  it('counts a report delivered late, but not toward a notice: old failures raise none', async () => {
    const token = await setup();
    for (let index = 0; index < 4; index++) expect((await report({ _token: token, stage: 'ticket', kind: 'network', age: String(30 * HOUR), late: '1' })).body).toMatchObject({ ok: true, counted: true });
    expect(sendMock).not.toHaveBeenCalled();
    expect(logged('form_client_failure_alert')).toHaveLength(0);
    expect(logged('form_client_failure')).toHaveLength(4);
    const { readFormDeliveryFailures } = await import('../../lib/forms/delivery-failures');
    expect(await readFormDeliveryFailures(ORG, SITE, 'contact')).toMatchObject({ last_24_hours: { total: 0 }, last_7_days: { total: 4, late: 4 }, notified_at: null });
  });

  it('gives the numbers of the hour that raised the notice, also beside older failures', async () => {
    const token = await setup();
    for (let index = 0; index < 4; index++) await report({ _token: token, stage: 'ticket', kind: 'network', age: String(30 * HOUR), late: '1' });
    for (let index = 0; index < 3; index++) await report({ _token: token, stage: 'security_check', kind: 'timeout' });
    expect(logged('form_client_failure_alert')).toEqual([expect.objectContaining({ last_hour: 3, last_24_hours: 3, last_7_days: 7, by_kind: { timeout: 3 }, by_stage: { security_check: 3 } })]);
    const text = JSON.stringify(sendMock.mock.calls[0]![1]);
    expect(text).toContain('3 attempts to send the form');
    // A failed spam check: the answers were sent and are kept as spam. Nothing claims that they were not stored.
    expect(text).toContain('under Spam');
    expect(text).not.toContain('nothing was sent or stored');
  });

  it('claims the notice exactly once when reports arrive at the same time', async () => {
    await setup();
    const { countFormFailure } = await import('../../lib/forms/delivery-failures');
    const now = Date.parse('2026-12-25T12:30:00.000Z');
    const failure = () => ({ stage: 'submit' as const, kind: 'network' as const, status: null, code: null, render_version: 45, age_ms: 0, late: false });
    const results = await Promise.all(Array.from({ length: 6 }, () => countFormFailure(ORG, SITE, 'contact', failure(), now)));
    expect(results.filter((result) => result.notify)).toHaveLength(1);
    expect(results.find((result) => result.notify)!.recent.total).toBeGreaterThanOrEqual(3);
    expect((await counters())!.hours['2026-12-25T12']).toEqual({ 'submit.network': 6 });
  });

  it('counts and tells nothing for an Organization without Forms access, and does not say why', async () => {
    const token = await setup();
    const access = await import('../../lib/organization-access');
    const spy = vi.spyOn(access, 'assertOrganizationAccess').mockRejectedValue(new access.OrganizationAccessError({ state: 'ended', reason: 'organization_access_ended' } as never, 'forms'));
    try {
      for (let index = 0; index < 3; index++) expect(await report({ _token: token, stage: 'ticket', kind: 'network' })).toMatchObject({ status: 200, body: { v: 1, ok: true, counted: false } });
      expect(spy).toHaveBeenCalledWith(ORG, 'forms');
    } finally { spy.mockRestore(); }
    expect(await counters()).toBeNull();
    expect(logged('form_client_failure')).toHaveLength(0);
    expect(sendMock).not.toHaveBeenCalled();
  });
});

describe('API and operator API', () => {
  it('announces the operator feature and lists forms with failures across organizations, in bounded pages', async () => {
    await setup();
    const { createOperatorApi, OPERATOR_API_FEATURES, OPERATOR_API_METHOD_NAMES } = await import('../../lib/operator-api');
    expect(OPERATOR_API_FEATURES).toContain('form_delivery_failures');
    expect(OPERATOR_API_METHOD_NAMES).toContain('listFormDeliveryFailures');
    const db = await store();
    await db.setDoc(paths.org('orgtwo'), { name: 'Two', created_at: 'x' });
    await db.setDoc(paths.site('orgtwo', 'shop'), { name: 'Shop', created_at: 'x' });
    await db.setDoc(paths.site('orgtwo', 'quiet'), { name: 'Quiet', created_at: 'x' });
    const { countFormFailure } = await import('../../lib/forms/delivery-failures');
    const failure = { stage: 'submit' as const, kind: 'network' as const, status: null, code: null, render_version: 45, age_ms: 0, late: false };
    await countFormFailure(ORG, SITE, 'contact', failure);
    await countFormFailure('orgtwo', 'shop', 'order', { ...failure, stage: 'security_check', kind: 'timeout' });
    const api = createOperatorApi();
    const operator = { id: 'admin-1', email: 'admin@example.com' };
    const all = await api.listFormDeliveryFailures({ operator });
    expect(all).toMatchObject({ sites: 3, next: null });
    expect(all.forms).toEqual([
      expect.objectContaining({ org_id: ORG, site_id: SITE, form_id: 'contact', last_24_hours: expect.objectContaining({ total: 1, by_kind: { network: 1 } }) }),
      expect.objectContaining({ org_id: 'orgtwo', site_id: 'shop', form_id: 'order', last_7_days: expect.objectContaining({ total: 1, by_stage: { security_check: 1 } }) }),
    ]);
    // One Site per call, resumed with the cursor.
    const first = await api.listFormDeliveryFailures({ operator, limit: 1 });
    expect(first).toMatchObject({ sites: 1, next: 'orgtwo/quiet' });
    const second = await api.listFormDeliveryFailures({ operator, limit: 1, cursor: first.next });
    expect(second).toMatchObject({ sites: 1, forms: [], next: 'orgtwo/shop' });
    expect(await api.listFormDeliveryFailures({ operator, cursor: second.next })).toMatchObject({ sites: 1, forms: [expect.objectContaining({ form_id: 'order' })], next: null });
    expect((await api.listFormDeliveryFailures({ operator, orgId: 'orgtwo', siteId: 'shop' })).forms).toHaveLength(1);
    await expect(api.listFormDeliveryFailures({ operator: { id: '' } })).rejects.toThrow(/operator_api\/invalid_request/);
    await expect(api.listFormDeliveryFailures({ operator, siteId: 'shop' })).rejects.toThrow(/operator_api\/invalid_request/);
    await expect(api.listFormDeliveryFailures({ operator, orgId: ORG, cursor: 'orgtwo/shop' })).rejects.toThrow(/operator_api\/invalid_request/);
    await expect(api.listFormDeliveryFailures({ operator, limit: 0 })).rejects.toThrow(/operator_api\/invalid_request/);
  });

  it('names a second report address only when the portal and the forms service have different hosts', async () => {
    await setup();
    const { formFailureReportUrl } = await import('../../lib/forms-signing');
    expect(formFailureReportUrl()).toBe('https://portal.example.test/api/forms/failure');
    process.env.FORMS_PUBLIC_URL = 'https://portal.example.test';
    expect(formFailureReportUrl()).toBeNull();
    delete process.env.FORMS_PUBLIC_URL;
    expect(formFailureReportUrl()).toBeNull();
    process.env.FORMS_PUBLIC_URL = 'https://forms.example.test';
    process.env.PORTAL_PUBLIC_URL = 'http://localhost:4321';
    expect(formFailureReportUrl()).toBeNull();
  });

  it('replays the frame error on a reset when the Turnstile script never loaded', async () => {
    const { turnstileFrameHtml } = await import('../../pages/api/forms/turnstile-frame');
    const html = turnstileFrameHtml({ siteKey: '0x4AAAAAAAkey', cdata: 'nonce-number-1-abcdef', origin: 'https://www.customer.test', scriptNonce: 'n' });
    expect(html).toContain('s.onerror=function(){failed="script";send({event:"error",code:"script"})}');
    expect(html).toContain('else if(failed)send({event:"error",code:failed});');
  });
});
