import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import dns from 'node:dns/promises';
import { paths, type OrganizationEmailSettings } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { createApiKey, createPersonalConnection } from '../../lib/api-keys';
import { decryptSecret } from '../../lib/secret-crypto';
import { organizationEmailPath } from '../../lib/email/configuration';
import { organizationEmailCookie, organizationEmailPublicApi } from '../../lib/email/organization-email-api';

const cookies = { get: () => undefined, set: () => {}, delete: () => {} } as never;
const origin = 'https://portal.test';
beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore(); vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-email-settings-route-crypto-key');
  await getStore().setDoc(paths.org('default'), { name: 'Synthetic', roles_enforced: false });
  await getStore().setDoc(`${paths.members('default')}/dev-user`, { role: 'owner', email: 'owner@example.test' });
  await getStore().setDoc(paths.site('default', 'site-one'), { name: 'Synthetic site' });
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
const request = (method = 'GET', body?: unknown, token?: string, headers: Record<string, string> = {}) => new Request(origin + '/api/v1/organization/email', {
  method, headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
});
describe('Organization email owner authority', () => {
  it('lets the owner read and change explicit grants but refuses an admin even with legacy role enforcement off', async () => {
    const read = await organizationEmailCookie(request(), cookies); expect(read.status).toBe(200);
    const summary = await read.json();
    const update = await organizationEmailCookie(request('PUT', { expected_revision: summary.revision, allowed_site_ids: ['site-one'] }), cookies);
    expect(update.status).toBe(200); expect((await update.json()).allowed_site_ids).toEqual(['site-one']);
    await getStore().updateDoc(`${paths.members('default')}/dev-user`, { role: 'admin' });
    expect((await organizationEmailCookie(request(), cookies)).status).toBe(403);
  });
  it.each(['editor', 'builder', 'member', 'viewer'])('refuses %s without revealing the stored account', async role => {
    await getStore().updateDoc(`${paths.members('default')}/dev-user`, { role });
    const response = await organizationEmailCookie(request(), cookies);
    expect(response.status).toBe(403); expect(await response.text()).not.toContain('server_token');
  });
  it('accepts an owner-issued organization API key and rechecks the issuer’s current role', async () => {
    const { token } = await createApiKey({ orgId: 'default', siteId: null, name: 'Synthetic owner automation', createdBy: 'owner@example.test' });
    expect((await organizationEmailPublicApi(request('GET', undefined, token))).status).toBe(200);
    await getStore().updateDoc(`${paths.members('default')}/dev-user`, { role: 'admin' });
    expect((await organizationEmailPublicApi(request('GET', undefined, token))).status).toBe(403);
  });
  it('does not promote an admin-issued organization key or a Site-scoped key to owner authority', async () => {
    await getStore().setDoc(`${paths.members('default')}/admin-user`, { role: 'admin', email: 'admin@example.test' });
    const admin = await createApiKey({ orgId: 'default', siteId: null, name: 'Synthetic admin', createdBy: 'admin@example.test' });
    const site = await createApiKey({ orgId: 'default', siteId: 'site-one', name: 'Synthetic site', createdBy: 'owner@example.test' });
    expect((await organizationEmailPublicApi(request('GET', undefined, admin.token))).status).toBe(403);
    expect((await organizationEmailPublicApi(request('GET', undefined, site.token))).status).toBe(403);
  });
});

const personal = { 'Typeroll-Organization': 'default' };
async function revision() { return (await (await organizationEmailCookie(request(), cookies)).json()).revision as string; }
const writes = (expected: string) => [
  ['PUT', { expected_revision: expected, allowed_site_ids: ['site-one'] }],
  ['POST', { to: 'owner@example.test' }],
  ['DELETE', { expected_revision: expected }],
] as const;

describe('Organization email writes require a personal owner', () => {
  it.each(['PUT', 'POST', 'DELETE'])('refuses an owner-issued organization API key for %s', async method => {
    const { token } = await createApiKey({ orgId: 'default', siteId: null, name: 'Synthetic owner automation', createdBy: 'owner@example.test' });
    const [, body] = writes(await revision()).find(([candidate]) => candidate === method)!;
    const response = await organizationEmailPublicApi(request(method, body, token));
    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe('owner_authority_required');
    expect((await getStore().getDoc<OrganizationEmailSettings>(organizationEmailPath('default')))?.allowed_site_ids ?? []).toEqual([]);
  });
  it('lets an owner change grants, reach the test send and disconnect through a personal connection', async () => {
    const token = (await createPersonalConnection('dev-user', 'Synthetic connector')).token;
    const update = await organizationEmailPublicApi(request('PUT', { expected_revision: await revision(), allowed_site_ids: ['site-one'] }, token, personal));
    expect(update.status).toBe(200); expect((await update.json()).allowed_site_ids).toEqual(['site-one']);
    const test = await organizationEmailPublicApi(request('POST', { to: 'owner@example.test' }, token, personal));
    expect(test.status).toBe(400); expect((await test.json()).error).toBe('Configure an organization email account first');
    const removed = await organizationEmailPublicApi(request('DELETE', { expected_revision: await revision() }, token, personal));
    expect(removed.status).toBe(200); expect((await removed.json()).allowed_site_ids).toEqual([]);
  });
  it.each(['PUT', 'POST', 'DELETE'])('refuses %s through the personal connection of an administrator', async method => {
    await getStore().setDoc(`${paths.members('default')}/admin-user`, { role: 'admin', email: 'admin@example.test' });
    const token = (await createPersonalConnection('admin-user', 'Synthetic connector')).token;
    const [, body] = writes(await revision()).find(([candidate]) => candidate === method)!;
    const response = await organizationEmailPublicApi(request(method, body, token, personal));
    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe('owner_authority_required');
  });
});

describe('Organization email secret reuse', () => {
  const smtp = { host: 'smtp.example.test', port: 587, secure: false, user: 'mailer' };
  async function save(type: string, config: Record<string, unknown>) {
    return organizationEmailCookie(request('PUT', { expected_revision: await revision(), type, from: 'Synthetic <mail@example.test>', config }), cookies);
  }
  async function stored() { return (await getStore().getDoc<OrganizationEmailSettings>(organizationEmailPath('default')))!.email!; }
  beforeEach(async () => {
    vi.spyOn(dns, 'lookup').mockResolvedValue([{ address: '203.0.113.25', family: 4 }] as never);
    expect((await save('smtp', { ...smtp, password: 'synthetic-password-one' })).status).toBe(200);
  });
  it.each([
    ['host', { host: 'relay.attacker.test' }],
    ['port', { port: 2525 }],
    ['user', { user: 'someone-else' }],
    ['security mode', { port: 465, secure: true }],
  ])('requires the password again when the %s changes', async (_field, change) => {
    const response = await save('smtp', { ...smtp, ...change, password: '••••••••' });
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe('email_secret_required');
    const kept = await stored();
    expect(kept.config.host).toBe('smtp.example.test');
    expect(decryptSecret(kept.config.password_enc as string)).toBe('synthetic-password-one');
  });
  it('requires a secret when the provider type changes', async () => {
    const response = await save('postmark', { message_stream: 'outbound' });
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe('email_secret_required');
    expect((await stored()).type).toBe('smtp');
  });
  it('keeps the stored password while every connection field is unchanged', async () => {
    const { password: _omitted, ...withoutPassword } = { ...smtp, password: undefined };
    expect((await save('smtp', withoutPassword)).status).toBe(200);
    expect(decryptSecret((await stored()).config.password_enc as string)).toBe('synthetic-password-one');
  });
  it('accepts changed connection fields together with a new password', async () => {
    expect((await save('smtp', { ...smtp, host: 'relay.example.test', password: 'synthetic-password-two' })).status).toBe(200);
    const saved = await stored();
    expect(saved.config.host).toBe('relay.example.test');
    expect(decryptSecret(saved.config.password_enc as string)).toBe('synthetic-password-two');
  });
});
