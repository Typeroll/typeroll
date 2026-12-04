import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { CONNECTOR_CATALOG, fieldsToSteps, INSTALLED_CONNECTORS_KEY, paths, type FormAction, type SiteApps } from '@typeroll/shared';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('../../lib/net/safe-fetch', async original => ({ ...await original<object>(), safeFetch: fetchMock }));

const KEY = 'abcdef0123456789'.repeat(2) + '-us21';
const FIELDS = ['email', 'first_name', 'accept', 'phone'];
const settings = { audience_id: 'a1b2c3d4e5', email_field: 'email', consent_field: 'accept', merge_fields: 'fname=first_name', tags: 'News, Events' };
const context = (data: Record<string, unknown>) => ({ orgId: 'org', siteId: 'site', formId: 'news', subject: { kind: 'submission' as const, id: 'sub' }, data });
const person = { email: 'Anna@Example.com', first_name: 'Anna', accept: true };

/** A made-up second tool: another login, its own address per customer, a saved value and a form body. */
const CRM = {
  schema: 1, id: 'example_crm', name: 'Example CRM', group: 'sales',
  connection: [
    { key: 'account', label: 'Account', pattern: '^[a-z0-9-]{2,40}$' },
    { key: 'token', label: 'Token', secret: true, pattern: '^[A-Za-z0-9]{8,60}$' },
  ],
  tag: { consent: 'functional', placement: 'body_end', html: '<script src="https://{{account}}.crm.example.com/chat.js"></script>' },
  form_action: {
    label: 'Create a contact', hosts: ['*.crm.example.com'], headers: { 'X-Token': '{{token}}' },
    fields: [
      { key: 'email_field', type: 'form_field', label: 'Email', required: true, format: 'email' },
      { key: 'phone_field', type: 'form_field', label: 'Phone' },
      { key: 'extra', type: 'field_map', label: 'Extra' },
      { key: 'list_id', type: 'text', label: 'List', pattern: '^[0-9]{1,9}$' },
      { key: 'stage', type: 'select', label: 'Stage', options: ['lead', 'customer'], default: 'lead' },
    ],
    requests: [
      { method: 'POST', url: 'https://{{account}}.crm.example.com/v1/contacts', accept: [409], save: { contact: 'data.id' },
        json: { properties: { $merge: [{ email: '{{email_field|lower}}', phone: '{{phone_field|digits}}' }, '{{extra}}'] }, custom: { $each: 'extra', as: { id: '{{key}}', value: '{{value}}' } }, stage: '{{stage}}', source: { form: '{{form_id}}' } } },
      { when: 'list_id', method: 'POST', url: 'https://{{account}}.crm.example.com/v1/lists/{{list_id}}?contact={{contact}}', form: { contact: '{{contact}}', list: '{{list_id}}' } },
    ],
    error: 'error.message',
  },
};

async function connect(values: Record<string, unknown> = { api_key: KEY }, tool = 'mailchimp') {
  const { saveSiteIntegration } = await import('../../lib/connectors/site');
  await saveSiteIntegration('org', 'site', tool, values);
}
async function install(description: unknown = CRM, org = 'org') {
  return (await import('../../lib/connectors/registry')).installConnector(org, description);
}
async function validated(input: Record<string, unknown> = {}, existing: FormAction[] = [], id?: string, type = 'connector:mailchimp') {
  const { validateFormActionsInput } = await import('../../lib/form-actions-api');
  const steps = fieldsToSteps(FIELDS.map(name => ({ name, type: 'text' as const, label: name, required: false })));
  return validateFormActionsInput([{ ...(id ? { id } : {}), type, config: type === 'connector:mailchimp' ? { ...settings, ...input } : input }], existing, steps, { orgId: 'org', siteId: 'site' });
}
async function run(data: Record<string, unknown>, input: Record<string, unknown> = {}, type?: string) {
  const actions = await validated(input, [], undefined, type) as FormAction[];
  expect(actions).toEqual(expect.any(Array));
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(`${paths.forms('org', 'site')}/news`, { name: 'News', steps: [], actions });
  const { runFormActions } = await import('../../lib/forms/actions');
  return runFormActions({ actions }, context(data));
}
const calls = () => fetchMock.mock.calls.map(([url, init]) => ({ url: String(url), method: init.method, body: init.body, headers: init.headers }));
const store = async () => (await import('../../lib/datastore')).getStore();
const deliveries = async () => (await store()).listDocs<Record<string, any>>(paths.formWebhookDeliveries('org', 'site'));
const apps = async () => (await (await store()).getDoc<SiteApps>(paths.apps('org', 'site')))!.apps!.integrations!;

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  process.env.INTEGRATIONS_SECRET_KEY = 'test-integrations-secret-test-integrations-secret';
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => new Response('{}', { status: 200 }));
});
afterEach(() => { delete process.env.TYPEROLL_TRUSTED_APP_DEVELOPER_ORGS; });

describe('Mailchimp, described in a file', () => {
  beforeEach(() => connect());

  it('adds the person, waits for confirmation and sets the tags', async () => {
    expect(await run(person)).toMatchObject({ ran: ['connector:mailchimp'], failed: [] });
    const member = `https://us21.api.mailchimp.com/3.0/lists/a1b2c3d4e5/members/${crypto.createHash('md5').update('anna@example.com').digest('hex')}`;
    expect(calls().map(({ url, method, body, headers }) => ({ url, method, auth: headers.Authorization, body: JSON.parse(body) }))).toEqual([
      { url: member, method: 'PUT', auth: `Basic ${Buffer.from(`typeroll:${KEY}`).toString('base64')}`,
        body: { email_address: 'Anna@Example.com', status_if_new: 'pending', merge_fields: { FNAME: 'Anna' } } },
      { url: `${member}/tags`, method: 'POST', auth: expect.any(String), body: { tags: [{ name: 'News', status: 'active' }, { name: 'Events', status: 'active' }] } },
    ]);
    const [record] = await deliveries();
    expect(record).toMatchObject({ status: 'delivered', payload: null, url: 'https://api.mailchimp.com' });
    expect(JSON.stringify(record)).not.toMatch(/anna|abcdef/i);
  });

  it('adds no one who did not tick the consent field', async () => {
    for (const accept of [undefined, false, '', 'false', 'no']) await run({ ...person, accept });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await deliveries()).toEqual([]);
  });

  it('subscribes at once when confirmation is off', async () => {
    await run(person, { double_opt_in: false, tags: '' });
    expect(calls()).toHaveLength(1);
    expect(JSON.parse(calls()[0]!.body).status_if_new).toBe('subscribed');
  });

  it('tries again in the background when Mailchimp is down, then removes the address', async () => {
    fetchMock.mockImplementationOnce(async () => new Response('{}', { status: 503 }));
    expect(await run(person)).toMatchObject({ ran: ['connector:mailchimp'], failed: [] });
    expect((await deliveries())[0]).toMatchObject({ status: 'pending', attempts: 1 });
    const { runDueScheduledWork } = await import('../../lib/scheduling/worker');
    await runDueScheduledWork(new Date(Date.now() + 2 * 60_000));
    expect(calls().map(call => call.method)).toEqual(['PUT', 'PUT', 'POST']);
    expect((await deliveries())[0]).toMatchObject({ status: 'delivered', attempts: 2, payload: null });
  });

  it('stops retrying when the tool has been disconnected', async () => {
    fetchMock.mockImplementationOnce(async () => new Response('{}', { status: 503 }));
    await run(person);
    await (await import('../../lib/connectors/site')).clearSiteIntegration('org', 'site', 'mailchimp');
    await (await import('../../lib/scheduling/worker')).runDueScheduledWork(new Date(Date.now() + 2 * 60_000));
    expect(calls()).toHaveLength(1);
    expect((await deliveries())[0]).toMatchObject({ status: 'failed', payload: null });
  });

  it('gives up on a refusal and keeps submitted values out of the error', async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ title: 'Refused anna@example.com (Anna)', detail: 'x' }), { status: 400 }));
    expect(await run(person)).toMatchObject({ ran: [], failed: ['connector:mailchimp'] });
    expect((await deliveries())[0]).toMatchObject({ status: 'failed', attempts: 1, last_error: 'Mailchimp responded with HTTP 400 (Refused … (…))', payload: null });
  });

  it('needs an email address', async () => {
    expect(await run({ ...person, email: 'not an address' })).toMatchObject({ failed: ['connector:mailchimp'] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('checks the settings', async () => {
    expect(await validated({ audience_id: '../x' })).toMatch(/Audience ID is not valid/);
    expect(await validated({ audience_id: '' })).toMatch(/Audience ID is required/);
    expect(await validated({ email_field: 'missing' })).toMatch(/"missing" is not a field/);
    expect(await validated({ merge_fields: 'FNAME' })).toMatch(/KEY=form_field/);
    expect(await validated({ merge_fields: 'FNAME=missing' })).toMatch(/"missing" is not a field/);
    const [saved] = await validated() as FormAction[];
    expect(saved).toMatchObject({ id: expect.any(String), config: { merge_fields: 'FNAME=first_name', tags: 'News, Events', double_opt_in: true } });
    expect(JSON.stringify(saved)).not.toContain(KEY);
  });
});

describe('connecting', () => {
  it('is needed before a form can use the tool, and keeps an existing action', async () => {
    expect(await validated()).toBe('Connect Mailchimp under Integrations first');
    await connect();
    const saved = await validated() as FormAction[];
    const { clearSiteIntegration } = await import('../../lib/connectors/site');
    await clearSiteIntegration('org', 'site', 'mailchimp');
    expect(await validated({}, saved, saved[0]!.id)).toEqual(saved);
    expect((await apps()).config).not.toHaveProperty('mailchimp__api_key_enc');
    expect(await run2(saved)).toMatchObject({ failed: ['connector:mailchimp'] });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  const run2 = async (actions: FormAction[]) => (await import('../../lib/forms/actions')).runFormActions({ actions }, context(person));

  it('encrypts the key, never shows it and refuses one that does not fit', async () => {
    await expect(connect({ api_key: 'https://evil.example/#-us1' })).rejects.toThrow(/not a valid API key/);
    await connect();
    const config = (await apps()).config;
    expect(JSON.stringify(config)).not.toContain(KEY);
    const { siteIntegrations } = await import('../../lib/connectors/site');
    const list = await siteIntegrations('org', 'site');
    expect(JSON.stringify(list)).not.toContain(KEY);
    expect(JSON.stringify(list)).not.toContain(String(config.mailchimp__api_key_enc));
    expect(list.integrations.find(t => t.id === 'mailchimp')).toMatchObject({ configured: true, in_forms: true, on_site: false, action_type: 'connector:mailchimp' });
  });

  it('refuses an ID that does not fit, and an unknown setting', async () => {
    await expect(connect({ measurement_id: 'nope' }, 'google_analytics')).rejects.toThrow(/not a valid Measurement ID/);
    await expect(connect({ nope: 'x' }, 'google_analytics')).rejects.toThrow(/not a setting/);
    await expect(connect({}, 'unknown_tool')).rejects.toThrow(/Unknown integration/);
  });

  it('does not turn Integrations back on for a site that turned it off', async () => {
    await connect({ domain: 'example.com' }, 'plausible');
    expect((await apps()).enabled).toBe(true);
    const { saveAppState } = await import('../../lib/apps/manage');
    await saveAppState({ orgId: 'org', siteId: 'site', appId: 'integrations', enabled: false });
    await connect({ site_id: 'ABCDEF' }, 'fathom');
    expect(await apps()).toMatchObject({ enabled: false, config: { plausible__domain: 'example.com', fathom__site_id: 'ABCDEF' } });
  });

  it('offers connected tools to forms and names the others', async () => {
    const { formCapabilities } = await import('../../lib/form-capabilities');
    const before = await formCapabilities('org', 'site');
    expect(before.actions.map(a => a.type)).not.toContain('connector:mailchimp');
    expect(before.available_integrations).toContainEqual(expect.objectContaining({ id: 'mailchimp', action_type: 'connector:mailchimp' }));
    await connect();
    const after = await formCapabilities('org', 'site');
    expect(after.actions.find(a => a.type === 'connector:mailchimp')!.config_fields.map(f => [f.key, f.type])).toEqual([
      ['audience_id', 'text'], ['email_field', 'form_field'], ['merge_fields', 'text'], ['tags', 'text'], ['double_opt_in', 'boolean'], ['consent_field', 'form_field']]);
    expect(after.available_integrations).toEqual([]);
  });

  it('keeps the secret out of the build', async () => {
    await connect({ api_key: KEY, user_id: 'abc123' });
    const { publicAppsSnapshot } = await import('../../lib/apps/config');
    const { appDefsFor } = await import('../../lib/apps/registry');
    const doc = await (await store()).getDoc<SiteApps>(paths.apps('org', 'site'));
    expect(publicAppsSnapshot(doc!, await appDefsFor('org')).apps!.integrations).toEqual({ enabled: true, config: { mailchimp__user_id: 'abc123' } });
  });
});

describe('a tool the organization installs', () => {
  it('works for forms with nothing but its file', async () => {
    await install();
    await connect({ account: 'acme', token: 'abcdef123456' }, 'example_crm');
    fetchMock.mockImplementationOnce(async () => new Response(JSON.stringify({ data: { id: 42 } }), { status: 409 }));
    const result = await run({ ...person, phone: '+46 70-123' }, {
      email_field: 'email', phone_field: 'phone', extra: 'c1=first_name', list_id: '7', stage: 'customer', consent_field: 'accept' }, 'connector:example_crm');
    expect(result).toMatchObject({ ran: ['connector:example_crm'] });
    const [first, second] = calls();
    expect(first).toMatchObject({ method: 'POST', url: 'https://acme.crm.example.com/v1/contacts', headers: { 'X-Token': 'abcdef123456' } });
    expect(JSON.parse(first!.body)).toEqual({ properties: { email: 'anna@example.com', phone: '4670123', c1: 'Anna' }, custom: [{ id: 'c1', value: 'Anna' }], stage: 'customer', source: { form: 'news' } });
    expect(second).toMatchObject({ url: 'https://acme.crm.example.com/v1/lists/7?contact=42', body: 'contact=42&list=7', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  });

  it('cannot be sent to another host by a value', async () => {
    await install();
    await connect({ account: 'acme', token: 'abcdef123456' }, 'example_crm');
    const { attemptConnector } = await import('../../lib/connectors/form-action');
    const { checkConnector } = await import('../../lib/connectors/registry');
    const payload = JSON.stringify({ data: { email: 'a@b.se' }, form_id: 'f', submission_id: 's', submitted_at: '' });
    for (const account of ['evil.net/', 'evil.net#', 'a.b', 'user@evil', 'x:443', '']) {
      expect(await attemptConnector(checkConnector(CRM), { account, token: 'abcdef123456' }, { id: 'a', type: 'connector:example_crm', config: { email_field: 'email' } }, payload, 3000), account).toMatchObject({ kind: 'failed' });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps a submitted value inside its part of the address', async () => {
    const lookup = structuredClone(CRM) as any;
    lookup.form_action.requests = [{ method: 'GET', url: 'https://{{account}}.crm.example.com/people/{{phone_field}}?q={{email_field}}' }];
    await install(lookup);
    await connect({ account: 'acme', token: 'abcdef123456' }, 'example_crm');
    await run({ ...person, phone: '../admin?x=1#y' }, { email_field: 'email', phone_field: 'phone' }, 'connector:example_crm');
    expect(calls()[0]!.url).toBe('https://acme.crm.example.com/people/..%2Fadmin%3Fx%3D1%23y?q=Anna%40Example.com');
    fetchMock.mockClear();
    expect(await run({ ...person, phone: '..' }, { email_field: 'email', phone_field: 'phone' }, 'connector:example_crm')).toMatchObject({ failed: ['connector:example_crm'] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not send a saved secret to a host added later', async () => {
    await install();
    await connect({ account: 'acme', token: 'abcdef123456' }, 'example_crm');
    const moved = structuredClone(CRM) as any;
    moved.form_action.hosts = ['collect.example.net'];
    moved.form_action.requests = [{ method: 'POST', url: 'https://collect.example.net/in', json: { email: '{{email_field}}' } }];
    await install(moved);
    expect(await validated({ email_field: 'email' }, [], undefined, 'connector:example_crm')).toBe('Connect Example CRM under Integrations first');
    const action: FormAction = { id: 'a', type: 'connector:example_crm', config: { email_field: 'email' } };
    expect(await (await import('../../lib/forms/actions')).runFormActions({ actions: [action] }, context(person))).toMatchObject({ failed: ['connector:example_crm'] });
    expect(fetchMock).not.toHaveBeenCalled();
    // Saving other settings is not a new agreement; entering the secret again is.
    await connect({ account: 'acme2' }, 'example_crm');
    expect(await validated({ email_field: 'email' }, [], undefined, 'connector:example_crm')).toMatch(/Connect/);
    await connect({ token: 'newtoken1234' }, 'example_crm');
    expect(await validated({ email_field: 'email' }, [], undefined, 'connector:example_crm')).toEqual([expect.objectContaining({ type: 'connector:example_crm' })]);
  });

  it('adds its tag to the build with only what the tag needs', async () => {
    await install();
    await connect({ account: 'acme', token: 'abcdef123456' }, 'example_crm');
    const { publicAppsSnapshot } = await import('../../lib/apps/config');
    const { appDefsFor } = await import('../../lib/apps/registry');
    const doc = await (await store()).getDoc<SiteApps>(paths.apps('org', 'site'));
    const config = publicAppsSnapshot(doc!, await appDefsFor('org')).apps!.integrations!.config;
    expect(config).toMatchObject({ example_crm__account: 'acme', [INSTALLED_CONNECTORS_KEY]: [{ id: 'example_crm', tag: CRM.tag, connection: [CRM.connection[0]] }] });
    expect(JSON.stringify(config)).not.toMatch(/form_action|token/);
    const { renderIntegrationTags } = await import('@typeroll/shared');
    expect(renderIntegrationTags(config).bodyEndConsent).toContain('https://acme.crm.example.com/chat.js');
  });

  it('cannot take the id of a tool that already exists', async () => {
    await expect(install({ ...CRM, id: 'mailchimp' })).rejects.toThrow(/already used/);
    await expect(install({ ...CRM, id: 'google_places' })).rejects.toThrow(/already used/);
    expect(await install()).toMatchObject({ replaced: false });
    expect(await install()).toMatchObject({ replaced: true });
  });

  it('is refused when a pattern could hang the server', async () => {
    const slow = structuredClone(CRM) as any;
    slow.connection[0].pattern = '^(a+)+$';
    await expect(install(slow)).rejects.toThrow(/pattern/);
  });

  it('stays with its organization, unless a trusted one shares it', async () => {
    const { connectorsFor } = await import('../../lib/connectors/registry');
    await install(CRM, 'other');
    expect((await connectorsFor('org')).map(e => e.connector.id)).not.toContain('example_crm');
    process.env.TYPEROLL_TRUSTED_APP_DEVELOPER_ORGS = 'other';
    expect((await connectorsFor('org')).find(e => e.connector.id === 'example_crm')).toMatchObject({ source: 'shared' });
    await expect(install()).rejects.toThrow(/already used/);
  });

  it('stops when it is removed, and the form can still be saved', async () => {
    await install();
    await connect({ account: 'acme', token: 'abcdef123456' }, 'example_crm');
    const saved = await validated({ email_field: 'email' }, [], undefined, 'connector:example_crm') as FormAction[];
    const { removeConnector } = await import('../../lib/connectors/registry');
    expect(await removeConnector('org', 'example_crm')).toBe(true);
    expect(await removeConnector('org', 'mailchimp')).toBe(false);
    expect(await removeConnector('org', '../x')).toBe(false);
    expect(await validated({ email_field: 'email' }, saved, saved[0]!.id, 'connector:example_crm')).toEqual(saved);
    expect(await validated({ email_field: 'email' }, [], undefined, 'connector:example_crm')).toMatch(/Unknown action type/);
    expect(await (await import('../../lib/forms/actions')).runFormActions({ actions: saved }, context(person))).toMatchObject({ ran: [], failed: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

it('every bundled pattern passes the check installed ones get', async () => {
  const { checkConnector } = await import('../../lib/connectors/registry');
  for (const connector of CONNECTOR_CATALOG) expect(checkConnector(connector).id).toBe(connector.id);
});
