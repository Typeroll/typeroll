// The submit handler fires a form's `email` actions after a submission is
// stored, using the site's configured connector. A missing connector or a
// failed send must never break the submission.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { paths } from '@typeroll/shared';
import type { Site, SiteIntegrations } from '@typeroll/shared';

// Requests carry one forwarded hop, as behind the deployment's single trusted proxy.
process.env.AUTH_TRUST_PROXY_HOPS = '1';

const sendMock = vi.fn();
vi.mock('../../lib/email', () => ({
  sendViaConnector: (...args: unknown[]) => sendMock(...args),
}));

const ORG = 'orgone';
const SITE = 'mysite';
const SECRET = 'test-secret-test-secret-test-secret-1234';

async function setup() {
  makeTmpFixtures();
  await resetDatastore();
  process.env.FORMS_HMAC_SECRET = SECRET;
  process.env.PORTAL_PUBLIC_URL = 'https://portal.example.com';
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(paths.site(ORG, SITE), {
    name: 'My Site', created_at: new Date().toISOString(),
  } satisfies Partial<Site>);
}

async function seedFormWithEmailAction() {
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(`${paths.forms(ORG, SITE)}/kontakt`, {
    name: 'Kontakt',
    steps: [{ id: 'main', blocks: [
      { id: 'f-email', type: 'form/email', data: { name: 'email', label: 'E-post', required: true } },
      { id: 'f-message', type: 'form/textarea', data: { name: 'message', label: 'Meddelande' } },
    ] }],
    actions: [
      { type: 'email', config: { to: 'admin@site.com', subject: 'New: {{email}}', body: '<p>got one</p>', include_all: true } },
      { type: 'email', config: { to: '{{email}}', subject: 'Thanks', body: '<p>Hi {{email}}</p>' } },
    ],
    success_message: 'Tack!',
    created_at: new Date().toISOString(),
  });
}

async function seedConnector() {
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(paths.integrations(ORG, SITE), {
    email: { type: 'smtp', from: 'Site <no-reply@site.com>', config: { host: 'h', port: 587, secure: false, user: 'u', password_enc: '' } },
  } satisfies SiteIntegrations);
}

function signedToken(formId = 'kontakt'): Promise<string> {
  return import('../../lib/forms-signing').then(({ signFormToken }) => signFormToken(ORG, SITE, formId));
}
async function callSubmit(request: Request): Promise<Response> {
  const mod = await import('../../pages/api/forms/submit');
  return mod.POST({ request } as any) as Promise<Response>;
}
let requestNumber = 0;
function submitReq(token: string, data: Record<string, string>): Request {
  return new Request('http://localhost/api/forms/submit', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': `192.0.2.${++requestNumber}` },
    body: JSON.stringify({ token, data }),
  });
}

describe('form email actions', () => {
  beforeEach(async () => {
    await resetDatastore();
    sendMock.mockReset();
    sendMock.mockResolvedValue({ ok: true, id: 'x' });
  });

  it('sends each email action through the connector after storing the submission', async () => {
    await setup();
    await seedFormWithEmailAction();
    await seedConnector();
    const res = await callSubmit(submitReq(await signedToken(), { email: 'user@x.com', message: 'Hej' }));
    expect(res.status).toBe(200);

    expect(sendMock).toHaveBeenCalledTimes(2);
    const recipients = sendMock.mock.calls.map((c) => (c[1] as { to: string }).to);
    expect(recipients).toContain('admin@site.com');
    expect(recipients).toContain('user@x.com');
    // include_all dumped the submitted message into the admin email.
    const adminMsg = sendMock.mock.calls.find((c) => (c[1] as { to: string }).to === 'admin@site.com')![1] as { html: string };
    expect(adminMsg.html).toContain('Hej');
    // ...under the form's labels, not the field names.
    expect(adminMsg.html).toContain('>Meddelande</th>');
    expect(adminMsg.html).not.toContain('>message</th>');

    const { getStore } = await import('../../lib/datastore');
    expect(await getStore().listDocs(paths.submissions(ORG, SITE))).toHaveLength(1);
  });

  it('skips email actions when no connector is configured (submission still stored)', async () => {
    await setup();
    await seedFormWithEmailAction();
    const res = await callSubmit(submitReq(await signedToken(), { email: 'user@x.com', message: 'Hej' }));
    expect(res.status).toBe(200);
    expect(sendMock).not.toHaveBeenCalled();
    const { getStore } = await import('../../lib/datastore');
    expect(await getStore().listDocs(paths.submissions(ORG, SITE))).toHaveLength(1);
  });

  it('still returns 200 when a send fails', async () => {
    await setup();
    await seedFormWithEmailAction();
    await seedConnector();
    sendMock.mockResolvedValue({ ok: false, error: 'boom' });
    const res = await callSubmit(submitReq(await signedToken(), { email: 'user@x.com', message: 'Hej' }));
    expect(res.status).toBe(200);
  });

  it('skips an action whose recipient cannot be resolved, sends the rest', async () => {
    await setup();
    await seedConnector();
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(`${paths.forms(ORG, SITE)}/kontakt`, {
      name: 'K',
      steps: [{ id: 'main', blocks: [
        { id: 'f-email', type: 'form/email', data: { name: 'email', label: 'E', required: true } },
      ] }],
      actions: [
        { type: 'email', config: { to: '{{nonexistent}}', subject: 's', body: 'b' } },
        { type: 'email', config: { to: 'admin@site.com', subject: 's', body: 'b' } },
      ],
      created_at: new Date().toISOString(),
    });
    const res = await callSubmit(submitReq(await signedToken(), { email: 'user@x.com' }));
    expect(res.status).toBe(200);
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect((sendMock.mock.calls[0]![1] as { to: string }).to).toBe('admin@site.com');
  });
});

afterEach(() => vi.unstubAllEnvs());
async function trialOrg(ended = false) {
  vi.stubEnv('TYPEROLL_ORGANIZATION_ACCESS_POLICY', JSON.stringify({ initial_days: 30, read_days: 90, own_smtp: true, contact_url: 'https://example.invalid' }));
  const { getStore } = await import('../../lib/datastore');
  const end = Date.now() + (ended ? -1000 : 86400000);
  await getStore().setDoc(paths.org(ORG), { service_access: { schema_version: 1, initial_period: {
    starts_at: new Date(end - 30 * 86400000).toISOString(), ends_at: new Date(end).toISOString(), read_until: new Date(end + 90 * 86400000).toISOString(),
  } } });
}
it('trial receives submissions without email and only sends through customer SMTP', async () => {
  await setup(); await seedFormWithEmailAction(); await trialOrg();
  sendMock.mockReset(); sendMock.mockResolvedValue({ ok: true });
  expect((await callSubmit(submitReq(await signedToken(), { email: 'a@example.invalid' }))).status).toBe(200);
  expect(sendMock).not.toHaveBeenCalled();
  await seedConnector();
  expect((await callSubmit(submitReq(await signedToken(), { email: 'b@example.invalid' }))).status).toBe(200);
  expect(sendMock).toHaveBeenCalledTimes(2);
});
it('trial does not send through a non-SMTP connector even if one was already stored', async () => {
  await setup(); await seedFormWithEmailAction(); await trialOrg();
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(paths.integrations(ORG, SITE), { email: { type: 'ses', from: 'test@example.invalid', config: {} } });
  sendMock.mockReset();
  expect((await callSubmit(submitReq(await signedToken(), { email: 'c@example.invalid' }))).status).toBe(200);
  expect(sendMock).not.toHaveBeenCalled();
});
it('expired trial refuses rather than silently accepting or storing a form submission', async () => {
  await setup(); await seedFormWithEmailAction(); await trialOrg(true);
  const response = await callSubmit(submitReq(await signedToken(), { email: 'd@example.invalid' }));
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ code: 'form_service_unavailable' });
  const { getStore } = await import('../../lib/datastore');
  expect(await getStore().listDocs(paths.submissions(ORG, SITE))).toHaveLength(0);
});
it('limits how often a submitted address receives the autoresponder, never the site owner', async () => {
  await setup(); await seedFormWithEmailAction(); await seedConnector();
  sendMock.mockReset(); sendMock.mockResolvedValue({ ok: true });
  for (let i = 0; i < 5; i++) {
    expect((await callSubmit(submitReq(await signedToken(), { email: 'Victim@Example.com', message: `spam ${i}` }))).status).toBe(200);
  }
  const recipients = sendMock.mock.calls.map((c) => (c[1] as { to: string }).to);
  expect(recipients.filter((to) => to === 'admin@site.com')).toHaveLength(5);
  expect(recipients.filter((to) => to.toLowerCase() === 'victim@example.com')).toHaveLength(3);
});
it('counts differently written forms of one submitted address against one autoresponder budget', async () => {
  await setup(); await seedFormWithEmailAction(); await seedConnector();
  sendMock.mockReset(); sendMock.mockResolvedValue({ ok: true });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  // A tab or line break is refused before any action (no browser e-mail field sends one).
  for (const email of ['A@x.com', ' a@X.com', 'a@x.com ', 'A@X.COM', '  a@x.Com']) {
    expect((await callSubmit(submitReq(await signedToken(), { email, message: 'hello' }))).status).toBe(200);
  }
  vi.mocked(console.warn).mockRestore();
  const recipients = sendMock.mock.calls.map((c) => (c[1] as { to: string }).to);
  expect(recipients.filter((to) => to === 'admin@site.com')).toHaveLength(5);
  expect(recipients.filter((to) => to.trim().toLowerCase() === 'a@x.com')).toHaveLength(3);
});
it('separates submitted recipient addresses from configured ones', async () => {
  const { visitorChosenRecipients } = await import('../../lib/forms/actions');
  expect(visitorChosenRecipients({ to: '{{email}}, Owner@Site.com' }, { to: 'a@x.com, b@y.com, owner@site.com' })).toEqual(['a@x.com', 'b@y.com']);
  expect(visitorChosenRecipients({ to: 'owner@site.com', bcc: '{{{email}}}' }, { to: 'owner@site.com', bcc: 'a@x.com' })).toEqual(['a@x.com']);
  expect(visitorChosenRecipients({ to: 'owner@site.com' }, { to: 'owner@site.com' })).toEqual([]);
});
it('counts mail to submitted addresses against the site daily quota and skips it at the limit', async () => {
  const { createHash } = await import('node:crypto');
  const { VISITOR_RECIPIENT_DAILY_LIMIT } = await import('../../lib/forms/actions');
  await setup(); await seedFormWithEmailAction(); await seedConnector();
  sendMock.mockReset(); sendMock.mockResolvedValue({ ok: true });
  const { getStore } = await import('../../lib/datastore');
  const quotaPath = `${paths.site(ORG, SITE)}/mail_quotas/${new Date().toISOString().slice(0, 10)}`;
  const sender = createHash('sha256').update('core:forms:submitted-recipients').digest('hex');

  expect((await callSubmit(submitReq(await signedToken(), { email: 'first@example.com' }))).status).toBe(200);
  // Only the autoresponder counts; the configured owner address does not.
  expect(await getStore().getDoc(quotaPath)).toMatchObject({ total: 1, installations: { [sender]: 1 } });

  await getStore().setDoc(quotaPath, { total: 1, installations: { [sender]: VISITOR_RECIPIENT_DAILY_LIMIT } });
  sendMock.mockClear();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  expect((await callSubmit(submitReq(await signedToken(), { email: 'second@example.com' }))).status).toBe(200);
  expect(sendMock.mock.calls.map((c) => (c[1] as { to: string }).to)).toEqual(['admin@site.com']);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('daily limit'));
  warn.mockRestore();
  expect(await getStore().listDocs(paths.submissions(ORG, SITE))).toHaveLength(2);
});
it('stops mail to submitted addresses when the site reached its daily transactional quota', async () => {
  const { DAILY_TRANSACTIONAL_SITE_LIMIT } = await import('../../lib/email/delivery');
  await setup(); await seedFormWithEmailAction(); await seedConnector();
  sendMock.mockReset(); sendMock.mockResolvedValue({ ok: true });
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(`${paths.site(ORG, SITE)}/mail_quotas/${new Date().toISOString().slice(0, 10)}`, { total: DAILY_TRANSACTIONAL_SITE_LIMIT, installations: {} });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  expect((await callSubmit(submitReq(await signedToken(), { email: 'third@example.com' }))).status).toBe(200);
  expect(sendMock.mock.calls.map((c) => (c[1] as { to: string }).to)).toEqual(['admin@site.com']);
  vi.mocked(console.warn).mockRestore();
});
it('sends a confirmation to a submitted address without the other submitted values, even with include_all', async () => {
  await setup(); await seedConnector();
  sendMock.mockReset(); sendMock.mockResolvedValue({ ok: true });
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(`${paths.forms(ORG, SITE)}/kontakt`, {
    name: 'Kontakt',
    steps: [{ id: 'main', blocks: [
      { id: 'f-email', type: 'form/email', data: { name: 'email', label: 'E-post', required: true } },
      { id: 'f-message', type: 'form/textarea', data: { name: 'message', label: 'Meddelande' } },
    ] }],
    actions: [
      { type: 'email', config: { to: 'admin@site.com', subject: 'New', body: '<p>got one</p>', include_all: true } },
      { type: 'email', config: { to: '{{email}}', subject: 'Thanks', body: '<p>Hi {{email}}</p>', include_all: true } },
    ],
    created_at: new Date().toISOString(),
  });
  expect((await callSubmit(submitReq(await signedToken(), { email: 'someone@example.com', message: 'Unsolicited text' }))).status).toBe(200);
  const byRecipient = new Map(sendMock.mock.calls.map((c) => [(c[1] as { to: string }).to, c[1] as { html: string }]));
  expect(byRecipient.get('someone@example.com')!.html).toBe('<p>Hi someone@example.com</p>');
  expect(byRecipient.get('admin@site.com')!.html).toContain('Unsolicited text');
});
