// The consent wording a visitor agreed to is stored with the submission,
// resolved on the server from the form definition (never from the post), and
// the inbox names answers by their field labels. Real submit endpoint over
// tmp fixtures.
import { beforeEach, describe, expect, it } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { paths } from '@typeroll/shared';
import type { Form } from '@typeroll/shared';

process.env.AUTH_TRUST_PROXY_HOPS = '1';

const ORG = 'orgone';
const SITE = 'mysite';
const CONSENT_HTML = 'Jag godkänner att föreningen sparar mina uppgifter enligt <a href="/integritet/">integritets&shy;policyn</a> &amp; stadgarna.<script>alert(1)</script>';

const FORM: Omit<Form, 'id'> = {
  name: 'Anmälan',
  actions: [],
  created_at: '2026-01-01T00:00:00.000Z',
  steps: [{ id: 'step1', blocks: [
    { id: 'b1', type: 'form/text', data: { name: 'namn', label: 'Namn', required: true } },
    { id: 'b2', type: 'form/consent', data: { name: 'samtycke', text: CONSENT_HTML } },
  ] }],
};

const TWO_STEPS: Omit<Form, 'id'> = {
  name: 'Två steg',
  actions: [],
  created_at: '2026-01-01T00:00:00.000Z',
  steps: [
    { id: 'first', blocks: [{ id: 'c1', type: 'form/consent', data: { name: 'villkor', text: '<p>I accept the terms.</p>' } }] },
    { id: 'second', blocks: [{ id: 'e1', type: 'form/email', data: { name: 'epost', label: 'E-post', required: true } }] },
  ],
};

async function setup(form: Omit<Form, 'id'>, formId: string) {
  makeTmpFixtures();
  await resetDatastore();
  process.env.FORMS_HMAC_SECRET = 'a'.repeat(48);
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(paths.site(ORG, SITE), { name: 'S', language: 'sv', created_at: new Date().toISOString() });
  await getStore().setDoc(`${paths.forms(ORG, SITE)}/${formId}`, form);
  const { signFormToken } = await import('../../lib/forms-signing');
  return signFormToken(ORG, SITE, formId);
}

async function post(body: Record<string, string>): Promise<Response> {
  const { POST } = await import('../../pages/api/forms/submit');
  const req = new Request('http://localhost/api/forms/submit', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', 'x-forwarded-for': `10.0.1.${Math.floor(Math.random() * 250)}` },
    body: new URLSearchParams(body).toString(),
  });
  return POST({ request: req } as never) as Promise<Response>;
}

async function storedSubmissions(): Promise<Array<Record<string, any>>> {
  const { getStore } = await import('../../lib/datastore');
  return getStore().listDocs<Record<string, any>>(paths.submissions(ORG, SITE));
}

describe('consent wording stored with a submission', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('records the rendered wording from the form definition, not from the post', async () => {
    const token = await setup(FORM, 'anmalan');
    const res = await post({ _token: token, _protocol: '1', namn: 'Eva', samtycke: 'yes', consents: 'forged', _consent_text: 'forged' });
    expect(res.status).toBe(200);
    const [stored] = await storedSubmissions();
    expect(stored!.data).toEqual({ namn: 'Eva', samtycke: 'yes' });
    const consent = stored!.consents.samtycke;
    expect(consent.step).toBe('step1');
    expect(consent.accepted_at).toBe(stored!.created_at);
    expect(consent.text).toBe('Jag godkänner att föreningen sparar mina uppgifter enligt integritets­policyn & stadgarna.');
    expect(consent.html).toContain('<a href="/integritet/">');
    expect(consent.html).not.toContain('<script');
    expect(Object.keys(stored!.consents)).toEqual(['samtycke']);
  });

  it('keeps the wording of an earlier step when a multi-step form completes', async () => {
    const token = await setup(TWO_STEPS, 'tva');
    const first = await (await post({ _token: token, _protocol: '1', villkor: 'yes' })).json();
    expect(first.ok).toBe(true);
    const { verifyFormState, signFormState } = await import('../../lib/forms-signing');
    const aged = signFormState({ ...verifyFormState(first.state)!, iat: Date.now() - 5000 });
    const done = await (await post({ _token: token, _protocol: '1', _state: aged, epost: 'a@b.se' })).json();
    expect(done).toMatchObject({ ok: true, done: true });
    const [stored] = await storedSubmissions();
    expect(stored!.status).toBe('complete');
    expect(stored!.consents).toEqual({ villkor: { text: 'I accept the terms.', html: '<p>I accept the terms.</p>', step: 'first', accepted_at: expect.any(String) } });
  });

  it('lists field labels and returns older submissions unchanged', async () => {
    await setup(FORM, 'anmalan');
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(`${paths.submissions(ORG, SITE)}/old`, { form_id: 'anmalan', data: { namn: 'Bo', samtycke: 'yes', removed: 'x' }, status: 'complete', created_at: '2026-01-02T00:00:00.000Z' });
    const { listFormSubmissions, readFormSubmission } = await import('../../lib/form-submissions');
    const page = await listFormSubmissions(ORG, SITE, 'anmalan', { isAdmin: false });
    expect(page.fields).toEqual([
      { name: 'namn', label: 'Namn', type: 'text', step: 'step1' },
      { name: 'samtycke', label: expect.stringMatching(/^Jag godkänner .* stadgarna\.$/), type: 'gdpr_consent', step: 'step1' },
    ]);
    expect(page.submissions[0]).not.toHaveProperty('consents');
    expect(page.submissions[0]!.data).toEqual({ namn: 'Bo', samtycke: 'yes', removed: 'x' });
    expect(await readFormSubmission(ORG, SITE, 'anmalan', 'old', false)).not.toHaveProperty('consents');
  });
});

describe('consent helpers', () => {
  it('leaves out unticked checkboxes and checkboxes without text', async () => {
    makeTmpFixtures();
    const { consentRecords } = await import('../../lib/form-submissions');
    const step = { id: 's', blocks: [
      { id: 'a', type: 'form/consent', data: { name: 'one', text: 'First' } },
      { id: 'g', type: 'core/group', data: {}, children: [{ id: 'b', type: 'form/consent', data: { name: 'two', text: '<b>Second</b>' } }] },
      { id: 'c', type: 'form/consent', data: { name: 'three', text: '   ' } },
    ] };
    expect(consentRecords(step, { one: 'yes', two: 'yes', three: 'yes' }, 'T')).toEqual({
      one: { text: 'First', html: 'First', step: 's', accepted_at: 'T' },
      two: { text: 'Second', html: '<b>Second</b>', step: 's', accepted_at: 'T' },
    });
    expect(consentRecords(step, { one: '' }, 'T')).toEqual({});
  });

  it('suggests a form ID from its name and names field types in words', async () => {
    const { formIdFromName } = await import('../../lib/forms/form-id');
    expect(formIdFromName('Anmälan till höstmöte')).toBe('anmalan-till-hostmote');
    expect(formIdFromName('  Kontakt / Offert!  ')).toBe('kontakt-offert');
    expect(formIdFromName('2027 event')).toBe('form-2027-event');
    expect(formIdFromName('???')).toBe('');
    expect(formIdFromName('x'.repeat(80))).toHaveLength(63);
    const { fieldTypeLabel } = await import('../../lib/forms/field-type-labels');
    expect(fieldTypeLabel('gdpr_consent')).toBe('Consent checkbox');
    expect(fieldTypeLabel('tel')).toBe('Phone number');
    expect(fieldTypeLabel('app/custom')).toBe('app/custom');
  });
});
