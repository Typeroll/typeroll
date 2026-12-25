// Form spam protection on the submit endpoint: raw-value rules for every
// page, per-page-view tickets (render version 35), the installation's
// Turnstile widget in a frame, and spam kept out of the inbox without
// actions until an administrator releases it.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import type { Site } from '@typeroll/shared';

process.env.AUTH_TRUST_PROXY_HOPS = '1';

const sendMock = vi.fn();
vi.mock('../../lib/email', () => ({
  sendViaConnector: (...args: unknown[]) => sendMock(...args),
}));

const ORG = 'orgone';
const SITE = 'mysite';
const PLATFORM_KEY = '0x4AAAAAAAplatformsitekey';
const PLATFORM_SECRET = '0x4AAAAAAAplatformsecret000000';

let ip = 0;
const nextIp = () => `198.51.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}`;

async function setup(options: { liveRenderVersion?: number } = {}) {
  makeTmpFixtures();
  await resetDatastore();
  process.env.FORMS_HMAC_SECRET = 'f'.repeat(48);
  process.env.FORMS_PUBLIC_URL = 'https://forms.example.test';
  const { getStore } = await import('../../lib/datastore');
  const store = getStore();
  await store.setDoc(paths.site(ORG, SITE), { name: 'S', created_at: new Date().toISOString() } satisfies Partial<Site>);
  await store.setDoc(paths.settings(ORG, SITE), { language: 'sv' });
  await store.setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: 'x',
    ...(options.liveRenderVersion ? { last_deployed_render_version: options.liveRenderVersion, last_deployed_turnstile_site_key: null } : {}) });
  await store.setDoc(`${paths.forms(ORG, SITE)}/contact`, {
    name: 'Contact', created_at: new Date().toISOString(),
    steps: [{ id: 'main', blocks: [
      { id: 'n', type: 'form/text', data: { name: 'name', label: 'Namn', required: true } },
      { id: 'e', type: 'form/email', data: { name: 'email', label: 'E-post', required: true } },
      { id: 'm', type: 'form/textarea', data: { name: 'message', label: 'Meddelande' } },
      { id: 'u', type: 'form/hidden', data: { name: 'utm_source' } },
    ] }],
    actions: [{ type: 'email', config: { to: 'owner@site.test', subject: 'New lead', body: '<p>Lead</p>' } }],
  });
  await store.setDoc(paths.integrations(ORG, SITE), {
    email: { type: 'smtp', from: 'Site <no-reply@site.test>', config: { host: 'h', port: 587, secure: false, user: 'u', password_enc: '' } },
  });
  const { signFormToken } = await import('../../lib/forms-signing');
  return signFormToken(ORG, SITE, 'contact');
}

async function submit(body: BodyInit, headers: Record<string, string> = {}) {
  const { POST } = await import('../../pages/api/forms/submit');
  const response = await (POST({ request: new Request('http://localhost/api/forms/submit', { method: 'POST', headers: { 'x-forwarded-for': nextIp(), ...headers }, body }) } as never) as Promise<Response>);
  return response;
}

/** What the forms runtime posts: multipart with the protocol marker. */
async function runtimePost(fields: Record<string, string>) {
  const fd = new FormData();
  for (const [key, value] of Object.entries({ _protocol: '1', ...fields })) fd.set(key, value);
  const response = await submit(fd, { accept: 'application/json' });
  return { status: response.status, body: await response.json() as Record<string, any> };
}

async function ticketFor(token: string) {
  const { POST } = await import('../../pages/api/forms/ticket');
  const fd = new FormData();
  fd.set('_token', token);
  const response = await (POST({ request: new Request('http://localhost/api/forms/ticket', { method: 'POST', headers: { 'x-forwarded-for': nextIp() }, body: fd }) } as never) as Promise<Response>);
  return { status: response.status, body: await response.json() as Record<string, any> };
}

async function stored() {
  const { getStore } = await import('../../lib/datastore');
  return getStore().listDocs<Record<string, any>>(paths.submissions(ORG, SITE));
}

/** Let `ms` pass for the endpoint's clock. */
function later(ms: number) {
  const now = Date.now() + ms;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
}

const valid = { name: 'Ada Lovelace', email: 'ada@example.se', message: 'Hej!\r\nKan ni ringa mig?' };

describe('raw values', () => {
  beforeEach(() => { sendMock.mockReset(); sendMock.mockResolvedValue({ ok: true }); });

  it('refuses a line break in an e-mail or one-line field, which no browser sends', async () => {
    const token = await setup();
    const email = await runtimePost({ _token: token, ...valid, email: 'bot@example.com\r\n' });
    expect(email.status).toBe(400);
    expect(email.body.errors[0]).toMatchObject({ field: 'email', code: 'invalid_email' });
    const name = await runtimePost({ _token: token, ...valid, name: 'Robert\nBcc: x@y.z' });
    expect(name.body.errors[0]).toMatchObject({ field: 'name', code: 'pattern' });
    // The plain no-JS post gets the same refusal as a page.
    const plain = await submit(new URLSearchParams({ _token: token, ...valid, email: 'bot@example.com\r\n' }));
    expect(plain.status).toBe(400);
    expect(await stored()).toHaveLength(0);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('keeps line breaks in a multi-line answer, cleans hidden fields and stores the e-mail trimmed', async () => {
    const token = await setup();
    const ok = await runtimePost({ _token: token, ...valid, email: '  ada@example.se ', utm_source: 'news\nletter' });
    expect(ok.status).toBe(200);
    const [saved] = await stored();
    expect(saved!.data).toMatchObject({ email: 'ada@example.se', message: 'Hej!\r\nKan ni ringa mig?', utm_source: 'newsletter' });
    expect(saved!.spam).toBeFalsy();
  });
});

describe('per-page-view tickets', () => {
  beforeEach(() => { sendMock.mockReset(); sendMock.mockResolvedValue({ ok: true }); delete process.env.FORMS_TURNSTILE_SITE_KEY; delete process.env.FORMS_TURNSTILE_SECRET_KEY; });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('issues a ticket without a Turnstile check when the installation has none', async () => {
    const token = await setup();
    const ticket = await ticketFor(token);
    expect(ticket.status).toBe(200);
    expect(ticket.body).toMatchObject({ ok: true, min_submit_ms: 3000, turnstile: null });
    expect(ticket.body.ticket).toMatch(/^t1\./);
    expect((await ticketFor('orgone.mysite.contact.forged')).status).toBe(403);
  });

  it('accepts a ticket once, no sooner than 3 seconds and no later than 2 hours after it was issued', async () => {
    const token = await setup({ liveRenderVersion: 35 });
    const { ticket } = (await ticketFor(token)).body;
    const early = await runtimePost({ _token: token, _ticket: ticket, ...valid });
    expect(early.status).toBe(429);
    expect(early.body.errors[0].code).toBe('too_fast');
    later(3_100);
    const ok = await runtimePost({ _token: token, _ticket: ticket, ...valid });
    expect(ok.status).toBe(200);
    expect((await stored())[0]!.spam).toBeFalsy();
    expect(sendMock).toHaveBeenCalledTimes(1);
    const again = await runtimePost({ _token: token, _ticket: ticket, ...valid });
    expect(again.status).toBe(409);
    expect(again.body.errors[0].code).toBe('ticket_used');
    vi.useRealTimers();
    const { ticket: old } = (await ticketFor(token)).body;
    later(2 * 60 * 60 * 1000 + 1000);
    const expired = await runtimePost({ _token: token, _ticket: old, ...valid });
    expect(expired.body.errors[0].code).toBe('ticket_expired');
    expect(await stored()).toHaveLength(1);
  });

  it('gives posts with a ticket the normal per-address budget, as a proof-of-work does', async () => {
    const token = await setup({ liveRenderVersion: 35 });
    const address = { 'x-forwarded-for': '203.0.113.77', accept: 'application/json' };
    for (let i = 0; i < 7; i++) {
      const { ticket } = (await ticketFor(token)).body;
      later(3_100);
      const fd = new FormData();
      for (const [key, value] of Object.entries({ _protocol: '1', _token: token, _ticket: ticket, ...valid })) fd.set(key, value);
      expect((await submit(fd, address)).status, `post ${i + 1}`).toBe(200);
    }
    // Without a ticket or proof the strict budget applies.
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await submit(new URLSearchParams({ _token: token, ...valid }), { 'x-forwarded-for': '203.0.113.78' })).status);
    expect(statuses.slice(0, 5).every((status) => status === 200)).toBe(true);
    expect(statuses[5]).toBe(429);
  });

  it('refuses a forged ticket or one for another form', async () => {
    const token = await setup({ liveRenderVersion: 35 });
    const { signFormTicket, signFormToken } = await import('../../lib/forms-signing');
    const other = signFormTicket({ orgId: ORG, siteId: SITE, formId: 'other', turnstile: null, iat: Date.now() - 10_000 }).ticket;
    expect((await runtimePost({ _token: token, _ticket: other, ...valid })).body.errors[0].code).toBe('ticket_invalid');
    expect((await runtimePost({ _token: token, _ticket: 't1.e30.forged', ...valid })).body.errors[0].code).toBe('ticket_invalid');
    expect(signFormToken(ORG, SITE, 'contact')).toBe(token);
  });

  it('keeps a post without a ticket as spam once the live pages carry tickets, without e-mail', async () => {
    const token = await setup({ liveRenderVersion: 35 });
    // A bot posting the static form, or a browser without JavaScript.
    const plain = await submit(new URLSearchParams({ _token: token, _form_id: 'contact', ...valid }));
    expect(plain.status).toBe(200);
    expect(await plain.text()).toContain('Tack');
    const [saved] = await stored();
    expect(saved!.spam).toMatchObject({ status: 'flagged', held_actions: true, reasons: expect.arrayContaining(['no_ticket', 'unscripted_post']) });
    expect(saved!.expires_at).toBeTruthy();
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('does not ask older live pages for a ticket', async () => {
    const token = await setup({ liveRenderVersion: 34 });
    expect((await runtimePost({ _token: token, ...valid })).status).toBe(200);
    expect((await stored())[0]!.spam).toBeFalsy();
    expect(sendMock).toHaveBeenCalledTimes(1);
  });
});

describe("the installation's Turnstile widget", () => {
  beforeEach(() => {
    sendMock.mockReset(); sendMock.mockResolvedValue({ ok: true });
    process.env.FORMS_TURNSTILE_SITE_KEY = PLATFORM_KEY;
    process.env.FORMS_TURNSTILE_SECRET_KEY = PLATFORM_SECRET;
  });
  afterEach(() => {
    vi.useRealTimers(); vi.unstubAllGlobals();
    delete process.env.FORMS_TURNSTILE_SITE_KEY; delete process.env.FORMS_TURNSTILE_SECRET_KEY;
  });

  function cloudflare(reply: (form: URLSearchParams) => Record<string, unknown>) {
    const calls: URLSearchParams[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = init?.body as URLSearchParams;
      calls.push(body);
      return new Response(JSON.stringify(reply(body)), { status: 200, headers: { 'content-type': 'application/json' } });
    }));
    return calls;
  }

  it('names the frame for the page view, and the frame reports only to that page', async () => {
    const token = await setup({ liveRenderVersion: 35 });
    const { body } = await ticketFor(token);
    expect(body.turnstile.frame_url).toBe(`https://forms.example.test/api/forms/turnstile-frame?cdata=${body.nonce}`);
    const { GET } = await import('../../pages/api/forms/turnstile-frame');
    const frame = await (GET({ request: new Request(`${body.turnstile.frame_url}&origin=${encodeURIComponent('https://www.customer.test')}`) } as never) as Promise<Response>);
    expect(frame.status).toBe(200);
    const csp = frame.headers.get('content-security-policy')!;
    expect(csp).toContain('frame-ancestors https://www.customer.test');
    const html = await frame.text();
    expect(html).toContain(PLATFORM_KEY);
    expect(html).not.toContain(PLATFORM_SECRET);
    expect(html).toContain(`"cdata":"${body.nonce}"`);
    expect(html).toContain('"origin":"https://www.customer.test"');
    const bad = await (GET({ request: new Request(`${body.turnstile.frame_url}&origin=javascript:alert(1)`) } as never) as Promise<Response>);
    expect(bad.status).toBe(400);
  });

  it('requires an answer from the frame on the forms hostname carrying the ticket nonce', async () => {
    const token = await setup({ liveRenderVersion: 35 });
    const { body } = await ticketFor(token);
    later(5_000);
    // Missing: kept as spam.
    cloudflare(() => ({ success: true, hostname: 'forms.example.test', cdata: body.nonce }));
    const missing = await runtimePost({ _token: token, _ticket: body.ticket, ...valid });
    expect(missing.status).toBe(200);
    expect((await stored())[0]!.spam).toMatchObject({ reasons: ['turnstile_missing'] });
    vi.useRealTimers();

    // Solved on another hostname (a page with the key) or for another page view: refused.
    for (const reply of [{ success: true, hostname: 'evil.test', cdata: 'x' }, { success: true, hostname: 'forms.example.test', cdata: 'another-nonce-value' }]) {
      const next = (await ticketFor(token)).body;
      later(5_000);
      cloudflare(() => reply);
      const refused = await runtimePost({ _token: token, _ticket: next.ticket, 'cf-turnstile-response': 'answer', ...valid });
      expect(refused.status).toBe(403);
      expect(refused.body.errors[0].code).toBe('spam_check_failed');
      vi.useRealTimers();
    }

    const good = (await ticketFor(token)).body;
    later(5_000);
    const calls = cloudflare(() => ({ success: true, hostname: 'forms.example.test', cdata: good.nonce }));
    const accepted = await runtimePost({ _token: token, _ticket: good.ticket, 'cf-turnstile-response': 'answer', ...valid });
    expect(accepted.status).toBe(200);
    expect(calls[0]!.get('secret')).toBe(PLATFORM_SECRET);
    expect((await stored()).filter((item) => !item.spam)).toHaveLength(1);
  });

  it("prefers the site's own widget", async () => {
    const token = await setup({ liveRenderVersion: 35 });
    process.env.INTEGRATIONS_SECRET_KEY = 'k'.repeat(48);
    cloudflare(() => ({ success: false, 'error-codes': ['invalid-input-response'] }));
    const { saveFormSpamProtection } = await import('../../lib/forms/turnstile');
    await saveFormSpamProtection(ORG, SITE, { provider: 'turnstile', site_key: '0x4AAAAAAAownsitekey', secret_key: '0x4AAAAAAAownsecret0000000' });
    const { body } = await ticketFor(token);
    expect(body.turnstile).toEqual({ site_key: '0x4AAAAAAAownsitekey' });
  });
});

describe('spam in the inbox', () => {
  beforeEach(() => { sendMock.mockReset(); sendMock.mockResolvedValue({ ok: true }); });

  async function spamAndLead(token: string) {
    // Gibberish with links and the price template, posted without JavaScript.
    await submit(new URLSearchParams({ _token: token, name: 'Robertsib', email: 'rob@example.com', message: 'Hi, I wanted to know your price. http://a.test http://b.test http://c.test' }));
    await runtimePost({ _token: token, ...valid });
  }

  it('hides spam from the inbox, lists it on request for admins and lets them release it with its held e-mail', async () => {
    const token = await setup();
    await spamAndLead(token);
    expect(sendMock).toHaveBeenCalledTimes(1);
    const { listFormSubmissions, readFormSubmission, setSubmissionSpam } = await import('../../lib/form-submissions');
    const inbox = await listFormSubmissions(ORG, SITE, 'contact', { isAdmin: true });
    expect(inbox.submissions.map((item) => item.data.name)).toEqual(['Ada Lovelace']);
    expect(inbox.spam_count).toBe(1);
    const spam = await listFormSubmissions(ORG, SITE, 'contact', { isAdmin: true, spam: 'only' });
    expect(spam.submissions).toHaveLength(1);
    const held = spam.submissions[0]!;
    expect(held.spam).toMatchObject({ status: 'flagged', reasons: expect.arrayContaining(['links', 'price_template', 'unscripted_post']) });
    expect(JSON.stringify(held)).not.toContain('spam_signals');
    // Non-admins (installation credentials) never see spam.
    expect((await listFormSubmissions(ORG, SITE, 'contact', { isAdmin: false, spam: 'only' })).submissions.map((item) => item.data.name)).toEqual(['Ada Lovelace']);
    expect(await readFormSubmission(ORG, SITE, 'contact', held.id, false)).toBeNull();

    const released = await setSubmissionSpam(ORG, SITE, 'contact', held.id, { spam: false, by: 'user-1' });
    expect(released.actions_run).toBe(true);
    expect(released.submission.spam).toMatchObject({ status: 'cleared', reviewed_by: 'user-1', held_actions: false });
    expect(released.submission.expires_at ?? null).toBeNull();
    expect(sendMock).toHaveBeenCalledTimes(2);
    // Releasing again runs nothing.
    expect((await setSubmissionSpam(ORG, SITE, 'contact', held.id, { spam: false })).actions_run).toBe(false);
    expect(sendMock).toHaveBeenCalledTimes(2);
    expect((await listFormSubmissions(ORG, SITE, 'contact', { isAdmin: true })).submissions).toHaveLength(2);
  });

  it('marks a submission as spam by hand and releases without actions when asked', async () => {
    const token = await setup();
    await runtimePost({ _token: token, ...valid });
    const { listFormSubmissions, setSubmissionSpam } = await import('../../lib/form-submissions');
    const [lead] = (await listFormSubmissions(ORG, SITE, 'contact', { isAdmin: true })).submissions;
    const marked = await setSubmissionSpam(ORG, SITE, 'contact', lead!.id, { spam: true });
    expect(marked.submission.spam).toMatchObject({ status: 'marked', reasons: ['manual'] });
    expect((await listFormSubmissions(ORG, SITE, 'contact', { isAdmin: true })).submissions).toHaveLength(0);
    const released = await setSubmissionSpam(ORG, SITE, 'contact', lead!.id, { spam: false, runActions: false });
    expect(released.actions_run).toBe(false);
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it('exposes release over the v1 API for admins only', async () => {
    const token = await setup();
    await submit(new URLSearchParams({ _token: token, _hp: 'x', ...valid }));
    const { createApiKey } = await import('../../lib/api-keys');
    const { getStore } = await import('../../lib/datastore');
    const [held] = await getStore().listDocs<{ id: string }>(paths.submissions(ORG, SITE));
    const admin = (await createApiKey({ orgId: ORG, siteId: SITE, name: 'admin', createdBy: 'a' })).token;
    const route = await import('../../pages/api/v1/sites/[siteId]/forms/[formId]/submissions/[submissionId]');
    const call = (key: string, body: unknown) => route.PATCH!({ request: new Request(`http://localhost/api/v1/sites/${SITE}/forms/contact/submissions/${held!.id}`, {
      method: 'PATCH', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      params: { siteId: SITE, formId: 'contact', submissionId: held!.id } } as never) as Promise<Response>;
    expect((await call(admin, { spam: 'no' })).status).toBe(400);
    const ok = await call(admin, { spam: false });
    expect(ok.status).toBe(200);
    expect((await ok.json() as Record<string, any>).submission.spam.status).toBe('cleared');
    const list = await import('../../pages/api/v1/sites/[siteId]/forms/[formId]/submissions');
    const listed = await (list.GET!({ request: new Request(`http://localhost/api/v1/sites/${SITE}/forms/contact/submissions?spam=include`, { headers: { authorization: `Bearer ${admin}` } }),
      params: { siteId: SITE, formId: 'contact' } } as never) as Promise<Response>).then((r) => r.json()) as Record<string, any>;
    expect(listed).toMatchObject({ spam: 'include', spam_count: 0 });
  });

  it('turns the content filter off without turning off protocol checks', async () => {
    const token = await setup();
    process.env.INTEGRATIONS_SECRET_KEY = 'k'.repeat(48);
    const { saveFormSpamProtection } = await import('../../lib/forms/turnstile');
    const saved = await saveFormSpamProtection(ORG, SITE, { content_filter: 'off' });
    expect(saved.content_filter).toBe('off');
    await submit(new URLSearchParams({ _token: token, name: 'Crypto fan', email: 'c@example.com', message: 'bitcoin casino http://a.test http://b.test http://c.test' }));
    expect((await stored())[0]!.spam).toBeFalsy();
    await submit(new URLSearchParams({ _token: token, _hp: 'filled', ...valid }));
    expect((await stored()).filter((item) => item.spam)).toHaveLength(1);
  });
});

describe('markup in a submitted value', () => {
  beforeEach(() => { sendMock.mockReset(); sendMock.mockResolvedValue({ ok: true }); });

  it('keeps a submission with a script in any field as spam, sends nothing, and answers as usual', async () => {
    const token = await setup();
    const answer = await runtimePost({ _token: token, ...valid, name: '<script>alert(1)</script>' });
    expect(answer).toMatchObject({ status: 200, body: { ok: true, done: true } });
    const [held] = await stored();
    expect(held!.spam).toMatchObject({ status: 'flagged', reasons: ['script_markup'], held_actions: true });
    expect(held!.data.name).toBe('<script>alert(1)</script>');
    expect(sendMock).not.toHaveBeenCalled();
    const { listFormSubmissions, setSubmissionSpam } = await import('../../lib/form-submissions');
    expect((await listFormSubmissions(ORG, SITE, 'contact', { isAdmin: true })).submissions).toEqual([]);
    const spam = await listFormSubmissions(ORG, SITE, 'contact', { isAdmin: true, spam: 'only' });
    expect(spam.submissions[0]!.spam!.reasons).toEqual(['script_markup']);
    // An administrator can still release it; the notification escapes the value.
    expect((await setSubmissionSpam(ORG, SITE, 'contact', held!.id, { spam: false })).actions_run).toBe(true);
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it('reads hidden fields and encoded forms too, and plain HTML as a content signal', async () => {
    const token = await setup();
    await runtimePost({ _token: token, ...valid, utm_source: '"><img src=x onerror=alert(1)>' });
    await runtimePost({ _token: token, ...valid, message: 'Hi %3Cscript%3Ealert(1)%3C/script%3E' });
    await runtimePost({ _token: token, ...valid, message: 'Hello <b>there</b>' });
    await runtimePost({ _token: token, ...valid, message: 'Is a < b when c > d? Write to Ada <ada@example.se> <3' });
    // A tag's name or a script word in prose is an enquiry, not markup.
    await runtimePost({ _token: token, ...valid, message: 'The <p> tag is broken on my site' });
    await runtimePost({ _token: token, ...valid, message: 'My link shows javascript:void(0) when I hover', utm_source: 'https://www.google.com/search?q=javascript%3Avoid(0)+error' });
    const reasons = (await stored()).map((item) => [String(item.data.message).slice(0, 5), item.spam?.reasons ?? null]);
    expect(reasons).toEqual(expect.arrayContaining([
      ['Hej!\r', ['script_markup']], ['Hi %3', ['script_markup']], ['Hello', ['html_markup']], ['Is a ', null],
      ['The <', null], ['My li', null],
    ]));
    expect(sendMock).toHaveBeenCalledTimes(3);
  });

  it('keeps script markup as spam with the content filter off, and lets plain HTML through then', async () => {
    const token = await setup();
    process.env.INTEGRATIONS_SECRET_KEY = 'k'.repeat(48);
    const { saveFormSpamProtection } = await import('../../lib/forms/turnstile');
    await saveFormSpamProtection(ORG, SITE, { content_filter: 'off' });
    await runtimePost({ _token: token, ...valid, message: 'Use <b>bold</b> and <a href="https://example.se">a link</a>' });
    expect((await stored())[0]!.spam).toBeFalsy();
    expect(sendMock).toHaveBeenCalledTimes(1);
    await runtimePost({ _token: token, ...valid, message: 'Try <svg onload=alert(1)>' });
    const held = (await stored()).filter((item) => item.spam);
    expect(held).toHaveLength(1);
    expect(held[0]!.spam.reasons).toEqual(['script_markup']);
    expect(sendMock).toHaveBeenCalledTimes(1);
  });
});

describe('what the spam protection settings say about the live pages', () => {
  const read = async () => (await import('../../lib/forms/turnstile')).readFormSpamProtection(ORG, SITE);
  const main = async (data: Record<string, unknown>) => {
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: 'x', ...data });
  };

  it('tells a site that was never published from one published before its render version was recorded', async () => {
    await setup();
    expect(await read()).toMatchObject({ live_pages_published: false, live_render_version: null, live_pages_have_ticket: false, site_render_version: 1 });
    await main({ last_deployed_at: '2026-01-02T03:04:05.000Z' });
    expect(await read()).toMatchObject({ live_pages_published: true, live_render_version: null, live_pages_have_ticket: false });
  });

  it('reports the render version of the live pages and of the next publication', async () => {
    await setup({ liveRenderVersion: 34 });
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(paths.settings(ORG, SITE), { language: 'sv', render_version: 35 });
    expect(await read()).toMatchObject({ live_pages_published: true, live_render_version: 34, live_pages_have_ticket: false, site_render_version: 35 });
    await main({ last_deployed_at: '2026-01-02T03:04:05.000Z', last_deployed_render_version: 35, last_deployed_turnstile_site_key: null });
    expect(await read()).toMatchObject({ live_pages_published: true, live_render_version: 35, live_pages_have_ticket: true });
  });
});
