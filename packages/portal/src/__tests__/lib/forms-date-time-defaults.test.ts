// UX audit F035/F062: the Forms manager offers date and time fields, a new
// form's default texts follow the site language, and the editor warns when a
// success message promises an email the form never sends.

import { describe, it, expect, beforeEach } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import type { APIRoute } from 'astro';
import type { Site, SiteVersion } from '@typeroll/shared';
import { validateFields } from '../../lib/forms-admin';
import { emailsVisitor, promisesEmail, successEmailWarning, visitorEmailDefaults } from '../../lib/forms/success-email';

const ORG = 'orgone';
const SITE = 'mysite';
const SECRET = 'test-secret-test-secret-test-secret-1234';

async function setup(language?: string): Promise<{ token: string }> {
  makeTmpFixtures();
  await resetDatastore();
  process.env.FORMS_HMAC_SECRET = SECRET;
  process.env.PORTAL_PUBLIC_URL = 'https://portal.example.com';
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(paths.site(ORG, SITE), { name: 'My Site', created_at: new Date().toISOString() } satisfies Partial<Site>);
  await getStore().setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), {
    name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false,
  } satisfies Partial<SiteVersion>);
  if (language) await getStore().setDoc(paths.settings(ORG, SITE), { language });
  const { createApiKey } = await import('../../lib/api-keys');
  const { token } = await createApiKey({ orgId: ORG, siteId: SITE, name: 'test', createdBy: 'admin' });
  return { token };
}

async function createForm(token: string, body: Record<string, unknown>): Promise<Response> {
  const mod = await import('../../pages/api/v1/sites/[siteId]/forms/index') as { POST: APIRoute };
  return mod.POST({
    request: new Request(`https://portal.example.com/api/v1/sites/${SITE}/forms`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body),
    }),
    params: { siteId: SITE },
  } as never) as Promise<Response>;
}

async function submit(formId: string, values: Record<string, string>): Promise<Response> {
  const { signFormToken } = await import('../../lib/forms-signing');
  const token = await signFormToken(ORG, SITE, formId);
  const mod = await import('../../pages/api/forms/submit');
  return mod.POST({
    request: new Request('https://portal.example.com/api/forms/submit', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ _token: token, _hp: '', _protocol: '1', ...values }).toString(),
    }),
    clientAddress: '203.0.113.7',
  } as never) as Promise<Response>;
}

describe('date and time fields', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('are accepted field types', () => {
    const fields = validateFields([{ name: 'day', type: 'date', label: 'Datum' }, { name: 'at', type: 'time', label: 'Tid', required: true }]);
    expect(fields).toMatchObject([{ name: 'day', type: 'date' }, { name: 'at', type: 'time', required: true }]);
  });

  it('become date and time blocks and are stored when submitted', async () => {
    const { token } = await setup();
    const res = await createForm(token, {
      id: 'boka', name: 'Boka bord',
      fields: [{ name: 'day', type: 'date', label: 'Datum', required: true }, { name: 'at', type: 'time', label: 'Tid', required: true }],
    });
    expect(res.status).toBe(201);
    const { form } = await res.json() as { form: { steps: Array<{ blocks: Array<{ type: string }> }> } };
    expect(form.steps[0].blocks.map((block) => block.type)).toEqual(['form/date', 'form/time']);

    const missing = await submit('boka', { day: '2026-12-24' });
    expect(missing.status).toBe(400);
    expect((await missing.json()).errors).toEqual([expect.objectContaining({ field: 'at', code: 'required' })]);

    const ok = await submit('boka', { day: '2026-12-24', at: '18:30' });
    expect(ok.status).toBe(200);
    const { getStore } = await import('../../lib/datastore');
    const [stored] = await getStore().listDocs<{ data: Record<string, unknown> }>(paths.submissions(ORG, SITE));
    expect(stored.data).toMatchObject({ day: '2026-12-24', at: '18:30' });
  });
});

describe('default texts of a new form', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('are Swedish on a Swedish site', async () => {
    const { token } = await setup('sv');
    const res = await createForm(token, { id: 'kontakt', name: 'Kontakt', fields: [{ name: 'email', type: 'email', label: 'E-post' }] });
    const { form } = await res.json() as { form: Record<string, unknown> };
    expect(form).toMatchObject({ submit_text: 'Skicka', success_message: 'Tack! Vi har tagit emot ditt meddelande.' });
  });

  it('stay English on other sites and never replace texts that are given', async () => {
    const { token } = await setup();
    const res = await createForm(token, { id: 'contact', name: 'Contact', fields: [{ name: 'email', type: 'email', label: 'Email' }], submit_text: 'Go' });
    const { form } = await res.json() as { form: Record<string, unknown> };
    expect(form).toMatchObject({ submit_text: 'Go', success_message: 'Thanks — your message has been received.' });
  });
});

describe('a success message that promises an email', () => {
  const autoresponder = { type: 'email', config: { to: '{{email}}', subject: 'Tack', body: '<p>Tack</p>' } };
  const notification = { type: 'email', config: { to: 'owner@example.com', subject: 'New', body: '<p>New</p>' } };

  it('recognises email words in English and Swedish', () => {
    for (const message of ['Tack! Vi bekräftar din bokning via e-post.', 'We will email you', 'Check your inbox', 'Du får ett mejl', 'Vi skickar ett mail']) {
      expect(promisesEmail(message)).toBe(true);
    }
    for (const message of ['Tack! Vi hör av oss inom en arbetsdag.', 'Thanks!', '']) expect(promisesEmail(message)).toBe(false);
  });

  it('warns only when no email goes to the visitor', () => {
    const message = 'Tack! Vi bekräftar din bokning via e-post.';
    expect(successEmailWarning({ success_message: message, actions: [] })).toMatch(/sends no email to the visitor/);
    expect(successEmailWarning({ success_message: message, actions: [notification] })).toMatch(/sends no email to the visitor/);
    expect(successEmailWarning({ success_message: message, actions: [autoresponder] })).toBeNull();
    expect(successEmailWarning({ success_message: message, success_redirect_url: '/tack/', actions: [] })).toBeNull();
    expect(successEmailWarning({ success_message: 'Tack!', actions: [] })).toBeNull();
  });

  it('does not count an email sent only when a started form is abandoned', () => {
    expect(emailsVisitor([{ ...autoresponder, trigger: 'partial_abandoned' }])).toBe(false);
  });

  it('writes a new email to the visitor in the site language', () => {
    expect(visitorEmailDefaults('sv').subject).toBe('Tack för ditt meddelande');
    expect(visitorEmailDefaults('en').subject).toBe('Thanks for your message');
    expect(visitorEmailDefaults('nl-BE')).toEqual({ subject: 'Bedankt voor je bericht', body: '<p>Bedankt! We hebben je bericht ontvangen en nemen contact met je op.</p>' });
    expect(visitorEmailDefaults('de-AT')).toEqual({ subject: 'Vielen Dank für Ihre Nachricht', body: '<p>Vielen Dank! Wir haben Ihre Nachricht erhalten und melden uns bei Ihnen.</p>' });
    expect(visitorEmailDefaults('fr-CA')).toEqual({ subject: 'Merci pour votre message', body: '<p>Merci\u00a0! Nous avons bien reçu votre message et nous vous répondrons.</p>' });
    expect(visitorEmailDefaults('es-MX')).toEqual({ subject: 'Gracias por su mensaje', body: '<p>¡Gracias! Hemos recibido su mensaje y nos pondremos en contacto con usted.</p>' });
    for (const language of ['fi', 'pt-BR', '', undefined]) expect(visitorEmailDefaults(language).subject).toBe('Thanks for your message');
  });
});
