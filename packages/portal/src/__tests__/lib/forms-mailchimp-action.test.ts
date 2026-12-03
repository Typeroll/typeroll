import crypto from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { paths, type FormAction } from '@typeroll/shared';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('../../lib/net/safe-fetch', async original => ({ ...await original<object>(), safeFetch: fetchMock }));

const KEY = 'abcdef0123456789'.repeat(2) + '-us21';
const FIELDS = ['email', 'first_name', 'accept'];
const settings = { api_key: KEY, audience_id: 'a1b2c3d4e5', email_field: 'email', consent_field: 'accept', merge_fields: 'fname=first_name', tags: 'News, Events' };
const context = (data: Record<string, unknown>) => ({ orgId: 'org', siteId: 'site', formId: 'news', subject: { kind: 'submission' as const, id: 'sub' }, data });
const person = { email: 'Anna@Example.com', first_name: 'Anna', accept: true };

async function validated(input: Record<string, unknown> = {}, existing: FormAction[] = [], id?: string) {
  const { validateEmailActions } = await import('../../lib/forms-admin');
  return validateEmailActions([{ ...(id ? { id } : {}), type: 'mailchimp', config: { ...settings, ...input } }], ['mailchimp'], existing, FIELDS);
}
async function run(data: Record<string, unknown>, input: Record<string, unknown> = {}) {
  const actions = await validated(input) as FormAction[];
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(`${paths.forms('org', 'site')}/news`, { name: 'News', steps: [], actions });
  const { runFormActions } = await import('../../lib/forms/actions');
  return runFormActions({ actions }, context(data));
}
const calls = () => fetchMock.mock.calls.map(([url, init]) => ({ url: String(url), method: init.method, body: JSON.parse(init.body), auth: init.headers.Authorization }));
async function deliveries() {
  const { getStore } = await import('../../lib/datastore');
  return getStore().listDocs<Record<string, any>>(paths.formWebhookDeliveries('org', 'site'));
}

describe('Mailchimp form action', () => {
  beforeEach(async () => {
    makeTmpFixtures(); await resetDatastore();
    process.env.INTEGRATIONS_SECRET_KEY = 'test-integrations-secret-test-integrations-secret';
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => new Response('{}', { status: 200 }));
  });

  it('adds the person, waits for confirmation and sets the tags', async () => {
    expect(await run(person)).toMatchObject({ ran: ['mailchimp'], failed: [] });
    const member = `https://us21.api.mailchimp.com/3.0/lists/a1b2c3d4e5/members/${crypto.createHash('md5').update('anna@example.com').digest('hex')}`;
    expect(calls()).toEqual([
      { url: member, method: 'PUT', auth: `Basic ${Buffer.from(`typeroll:${KEY}`).toString('base64')}`,
        body: { email_address: 'Anna@Example.com', status_if_new: 'pending', merge_fields: { FNAME: 'Anna' } } },
      { url: `${member}/tags`, method: 'POST', auth: expect.any(String), body: { tags: [{ name: 'News', status: 'active' }, { name: 'Events', status: 'active' }] } },
    ]);
    const [record] = await deliveries();
    expect(record).toMatchObject({ status: 'delivered', payload: null });
    expect(JSON.stringify(record)).not.toMatch(/example\.com/i);
  });

  it('adds no one who did not tick the consent field', async () => {
    for (const accept of [undefined, false, '', 'false', 'no']) await run({ ...person, accept });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await deliveries()).toEqual([]);
  });

  it('subscribes at once when confirmation is off', async () => {
    await run(person, { double_opt_in: false, tags: '' });
    expect(calls()).toHaveLength(1);
    expect(calls()[0]!.body.status_if_new).toBe('subscribed');
  });

  it('tries again in the background when Mailchimp is down, then removes the address', async () => {
    fetchMock.mockImplementationOnce(async () => new Response('{}', { status: 503 }));
    expect(await run(person)).toMatchObject({ ran: ['mailchimp'], failed: [] });
    expect((await deliveries())[0]).toMatchObject({ status: 'pending', attempts: 1 });
    const { runDueScheduledWork } = await import('../../lib/scheduling/worker');
    await runDueScheduledWork(new Date(Date.now() + 2 * 60_000));
    expect(calls().map(call => call.method)).toEqual(['PUT', 'PUT', 'POST']);
    expect((await deliveries())[0]).toMatchObject({ status: 'delivered', attempts: 2, payload: null });
  });

  it('gives up on a refusal and keeps the address out of the error', async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ title: 'Member In Compliance State', detail: 'anna@example.com was unsubscribed' }), { status: 400 }));
    expect(await run(person)).toMatchObject({ ran: [], failed: ['mailchimp'] });
    const [record] = await deliveries();
    expect(record).toMatchObject({ status: 'failed', attempts: 1, last_error: 'Mailchimp responded with HTTP 400 (Member In Compliance State)', payload: null });
  });

  it('checks the settings, encrypts the key, masks it and keeps it on the next save', async () => {
    expect(await validated({ api_key: 'https://evil.example/#-us1' })).toMatch(/not a Mailchimp API key/);
    expect(await validated({ api_key: '' })).toMatch(/needs an API key/);
    expect(await validated({ audience_id: '../x' })).toMatch(/audience ID/);
    expect(await validated({ email_field: 'missing' })).toMatch(/"missing", which is not a field/);
    expect(await validated({ merge_fields: 'FNAME' })).toMatch(/TAG=form_field/);
    const saved = await validated() as FormAction[];
    expect(JSON.stringify(saved)).not.toContain(KEY);
    const { maskFormActionsForAdmin } = await import('../../lib/forms-admin');
    const { SECRET_MASK, decryptSecret } = await import('../../lib/secret-crypto');
    const shown = maskFormActionsForAdmin(saved)[0]!;
    expect(shown.config.api_key).toBe(SECRET_MASK);
    expect(shown.config).not.toHaveProperty('api_key_enc');
    const again = await validated({ ...shown.config }, saved, saved[0]!.id) as FormAction[];
    expect(decryptSecret(String(again[0]!.config.api_key_enc))).toBe(KEY);
  });
});
