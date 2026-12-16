// With an external access provider, the site capabilities it grants (forms,
// publish, dns) decide for every caller: the portal, the REST API (and MCP,
// which calls it), and organization and site keys created while it decides.
// Built-in access keeps today's rules (site-members-access.test.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths, type Site } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import {
  ACCESS_PROVIDER_API, ACCESS_PROVIDER_VERSION,
  type AccessGroup, type AccessMember, type AccessMembersQuery, type AccessProviderDescription, type AccessProviderMethods, type AccessResult, type PersonAccess,
} from '../../lib/access-provider/contract';

const mocks = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock('../../lib/auth', async (importOriginal) => ({ ...await importOriginal<typeof import('../../lib/auth')>(), getSession: mocks.session }));

import { getStore } from '../../lib/datastore';
import { withAccessRequest } from '../../lib/organization-access';
import { requireSiteAccess } from '../../lib/access';
import { setAccessProviderRuntime, accessDecisions, accessProviderDescription, apiKeyCapabilities } from '../../lib/access-provider';
import { _resetExternalAccessForTests } from '../../lib/access-provider/external';
import { createApiKey, createPersonalConnection } from '../../lib/api-keys';
import { personalToolAccess } from '../../lib/personal-tool-access';
import { workflowStartRefusal } from '../../lib/workflows/service';
import { sessionDnsActor } from '../../lib/publishing/site-dns/access';
import { listSiteDnsAccess } from '../../lib/publishing/site-dns/service';
import { GET as submissions } from '../../pages/api/sites/[siteId]/forms/[formId]/submissions';
import { GET as submission, DELETE as deleteSubmission } from '../../pages/api/sites/[siteId]/forms/[formId]/submissions/[submissionId]';
import { DELETE as deleteForm } from '../../pages/api/sites/[siteId]/forms/[formId]/index';
import { GET as apiSubmissions } from '../../pages/api/v1/sites/[siteId]/forms/[formId]/submissions';
import { GET as apiSubmission } from '../../pages/api/v1/sites/[siteId]/forms/[formId]/submissions/[submissionId]';
import { POST as deploy } from '../../pages/api/sites/[siteId]/deploy';
import { POST as apiDeploy } from '../../pages/api/v1/sites/[siteId]/deploy';
import { POST as startWorkflow } from '../../pages/api/sites/[siteId]/workflows/start';
import { POST as apiStartWorkflow } from '../../pages/api/v1/sites/[siteId]/workflows/index';
import { POST as declareDomain, DELETE as removeDomain } from '../../pages/api/sites/[siteId]/domain/index';
import { POST as activateDomain } from '../../pages/api/sites/[siteId]/domain/activate';
import { POST as apiDeclareDomain, DELETE as apiRemoveDomain } from '../../pages/api/v1/sites/[siteId]/domain/index';
import { POST as hostingMigration } from '../../pages/api/sites/[siteId]/publishing/hosting-migration';
import { POST as apiHostingMigration } from '../../pages/api/v1/sites/[siteId]/publishing/hosting-migration';
import { POST as apiActivateDomain } from '../../pages/api/v1/sites/[siteId]/domain/activate';
import { POST as prepareDomain } from '../../pages/api/sites/[siteId]/publishing/prepare';
import { POST as cutoverDomain } from '../../pages/api/sites/[siteId]/publishing/cutover';
import { GET as readGuide, POST as guideDomain } from '../../pages/api/sites/[siteId]/publishing/domain-guide';
import { GET as readPublishingDomains } from '../../pages/api/sites/[siteId]/publishing/domains';
import { POST as apiPrepareDomain } from '../../pages/api/v1/sites/[siteId]/publishing/prepare';
import { POST as apiCutoverDomain } from '../../pages/api/v1/sites/[siteId]/publishing/cutover';
import { POST as apiGuideDomain } from '../../pages/api/v1/sites/[siteId]/publishing/domain-guide';
import { GET as apiReadPublishingDomains } from '../../pages/api/v1/sites/[siteId]/publishing/domains';
import { POST as publishFile } from '../../pages/api/sites/[siteId]/media/[mediaId]/publish';
import { POST as apiPublishFile } from '../../pages/api/v1/sites/[siteId]/media/[mediaId]/publish';

type Handler = (context: never) => Promise<Response> | Response;
const cookies = { get: () => undefined, set: vi.fn(), delete: vi.fn() };
const SITE = 'main-site';

const READ_WRITE = ['typeroll.site.read', 'typeroll.site.write'] as const;
const group = (id: string, capabilities: readonly string[], extra: Partial<AccessGroup> = {}): AccessGroup =>
  ({ id, name: id, default: false, internal: true, capabilities: [...capabilities] as AccessGroup['capabilities'], ...extra });

/** u1's capabilities in acme's default group (main-site has no access_group). */
let granted: string[] = [];
let role: 'owner' | 'admin' | 'editor' = 'editor';
let members: (query: AccessMembersQuery) => AccessMember[] = () => [];

const service: AccessProviderMethods = {
  describe: vi.fn(async (): Promise<AccessResult<AccessProviderDescription>> => ({ ok: true, value: { api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url: 'https://accounts.example.test/people' } })),
  signedIn: vi.fn(async () => ({ ok: true as const, value: { stored: true } })),
  access: vi.fn(async (): Promise<AccessResult<PersonAccess>> => ({ ok: true, value: { organizations: [
    { id: 'acme', name: 'Acme', role, groups: [group('default', granted, { default: true })] },
  ] } })),
  members: vi.fn(async query => ({ ok: true as const, value: { members: members(query) } })),
  forget: vi.fn(async () => ({ ok: true as const, value: { forgotten: true } })),
};

function bind(grant: readonly string[], as: typeof role = 'editor') {
  granted = [...grant];
  role = as;
  _resetExternalAccessForTests();
  setAccessProviderRuntime(() => service);
}

async function call(handler: Handler, pathname: string, params: Record<string, string>, init: { method?: string; body?: unknown; token?: string; sameOrigin?: boolean } = {}): Promise<Response> {
  const headers: Record<string, string> = {};
  if (init.sameOrigin) headers.Origin = new URL(process.env.PORTAL_PUBLIC_URL || 'https://portal.test').origin;
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  if (init.token) { headers.Authorization = `Bearer ${init.token}`; headers['Typeroll-Organization'] = 'acme'; }
  const request = new Request(`https://portal.test${pathname}`, {
    method: init.method ?? 'GET', headers, ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  return withAccessRequest(request, async () => handler({ cookies, params, locals: { versionId: 'main' }, request } as never));
}
const code = async (response: Response) => ({ status: response.status, code: ((await response.clone().json().catch(() => ({}))) as { code?: string }).code });
const refusedFor = (capability: string) => ({ code: 'capability_required', capability });

beforeEach(async () => {
  vi.clearAllMocks();
  makeTmpFixtures();
  await resetDatastore();
  const store = getStore();
  await store.setDoc(paths.org('acme'), { id: 'acme', name: 'Acme', slug: 'acme', plan: 'free' });
  await store.setDoc(paths.site('acme', SITE), { name: 'Main site', slug: SITE });
  await store.setDoc(paths.site('acme', 'client-site'), { name: 'Client site', slug: 'client-site', access_group: 'client' });
  mocks.session.mockResolvedValue({ userId: 'u1', email: 'u1@example.test', orgId: 'acme' });
  members = () => [];
});
afterEach(() => {
  _resetExternalAccessForTests();
  setAccessProviderRuntime(null);
});

describe('form submissions need forms, also for an organization member', () => {
  const list = `/api/sites/${SITE}/forms/contact/submissions`;
  const one = `${list}/s1`;

  it('refuses read and write without forms, on every submission route', async () => {
    bind(READ_WRITE);
    for (const response of [
      await call(submissions as Handler, list, { siteId: SITE, formId: 'contact' }),
      await call(submission as Handler, one, { siteId: SITE, formId: 'contact', submissionId: 's1' }),
      await call(deleteSubmission as Handler, one, { siteId: SITE, formId: 'contact', submissionId: 's1' }, { method: 'DELETE' }),
    ]) {
      expect(await response.json()).toMatchObject(refusedFor('forms'));
    }
    // Deleting a form keeps working; erasing its submissions with it needs forms.
    await getStore().setDoc(`${paths.forms('acme', SITE)}/contact`, { id: 'contact', name: 'Contact', fields: [] });
    const erase = await call(deleteForm as Handler, `/api/sites/${SITE}/forms/contact?delete_submissions=true`, { siteId: SITE, formId: 'contact' }, { method: 'DELETE' });
    expect(await erase.json()).toMatchObject(refusedFor('forms'));
    expect(await getStore().getDoc(`${paths.forms('acme', SITE)}/contact`)).not.toBeNull();
  });

  it('refuses the API and MCP (a personal connection) without forms', async () => {
    bind(READ_WRITE);
    const { token } = await createPersonalConnection('u1', 'agent');
    const response = await call(apiSubmissions as Handler, `/api/v1/sites/${SITE}/forms/contact/submissions`, { siteId: SITE, formId: 'contact' }, { token });
    expect(await response.json()).toMatchObject({ code: 'capability_required' });
    const single = await call(apiSubmission as Handler, `/api/v1/sites/${SITE}/forms/contact/submissions/s1`, { siteId: SITE, formId: 'contact', submissionId: 's1' }, { token });
    expect(single.status).toBe(403);
  });

  it('lets a holder of forms through to the route', async () => {
    bind(['typeroll.site.read', 'typeroll.site.forms']);
    const response = await call(submissions as Handler, list, { siteId: SITE, formId: 'contact' });
    expect(await code(response)).toEqual({ status: 404, code: undefined });
    const { token } = await createPersonalConnection('u1', 'agent');
    expect((await call(apiSubmissions as Handler, `/api/v1/sites/${SITE}/forms/contact/submissions`, { siteId: SITE, formId: 'contact' }, { token })).status).toBe(404);
  });
});

describe('publishing needs publish, not admin', () => {
  it('refuses an administrator without publish on the portal deploy route and lets write with publish through', async () => {
    bind([...READ_WRITE, 'typeroll.site.admin'], 'admin');
    const refused = await call(deploy as Handler, `/api/sites/${SITE}/deploy`, { siteId: SITE }, { method: 'POST', body: {} });
    expect(await refused.json()).toMatchObject(refusedFor('publish'));
    bind([...READ_WRITE, 'typeroll.site.publish']);
    const allowed = await call(deploy as Handler, `/api/sites/${SITE}/deploy`, { siteId: SITE }, { method: 'POST', body: {} });
    // Past the gate: this Site has no publishing set up.
    expect(await code(allowed)).toEqual({ status: 409, code: 'publishing_setup_required' });
  });

  it('decides Rebuild & deploy by publish as well', async () => {
    expect(workflowStartRefusal('rebuild_deploy', 'admin', false)).toMatch(/publish capability/);
    expect(workflowStartRefusal('rebuild_deploy', 'write', true)).toBeNull();
    expect(workflowStartRefusal('rebuild_deploy', 'read', true)).toMatch(/publish capability/);
    // Built in, only admin permission holds publish: unchanged.
    expect(workflowStartRefusal('rebuild_deploy', 'admin')).toBeNull();
    expect(workflowStartRefusal('rebuild_deploy', 'write')).toMatch(/publish capability/);
    expect(workflowStartRefusal('seo_audit', 'write')).toBeNull();

    bind([...READ_WRITE, 'typeroll.site.admin'], 'admin');
    const portal = await call(startWorkflow as Handler, `/api/sites/${SITE}/workflows/start`, { siteId: SITE }, { method: 'POST', body: { type: 'rebuild_deploy', config: { environment: 'staging' } } });
    expect(portal.status).toBe(403);
    expect(await portal.json()).toMatchObject({ error: expect.stringMatching(/publish capability/) });
    const { token } = await createPersonalConnection('u1', 'agent');
    const api = await call(apiStartWorkflow as Handler, `/api/v1/sites/${SITE}/workflows`, { siteId: SITE }, { method: 'POST', body: { type: 'rebuild_deploy', config: { environment: 'staging' } }, token });
    expect(api.status).toBe(403);
  });

  it('gives an organization or site key what its creator held, never more', async () => {
    bind([...READ_WRITE, 'typeroll.site.admin'], 'admin');
    const site = { ...(await getStore().getDoc<Site>(paths.site('acme', SITE)))!, id: SITE };
    expect(await apiKeyCapabilities('u1', 'acme', site)).toEqual([]);
    const { token } = await createApiKey({ orgId: 'acme', siteId: SITE, name: 'ci', createdBy: 'u1@example.test', capabilities: await apiKeyCapabilities('u1', 'acme', site) });
    const deployed = await call(apiDeploy as Handler, `/api/v1/sites/${SITE}/deploy`, { siteId: SITE }, { method: 'POST', body: {}, token });
    expect(deployed.status).toBe(403);
    const read = await call(apiSubmissions as Handler, `/api/v1/sites/${SITE}/forms/contact/submissions`, { siteId: SITE, formId: 'contact' }, { token });
    expect(await read.json()).toMatchObject({ code: 'capability_required' });

    bind([...READ_WRITE, 'typeroll.site.admin', 'typeroll.site.publish', 'typeroll.site.forms'], 'admin');
    const organizationKey = await createApiKey({ orgId: 'acme', siteId: null, name: 'org', createdBy: 'u1@example.test', capabilities: await apiKeyCapabilities('u1', 'acme', null) });
    const published = await call(apiDeploy as Handler, `/api/v1/sites/${SITE}/deploy`, { siteId: SITE }, { method: 'POST', body: {}, token: organizationKey.token });
    expect(await code(published)).toEqual({ status: 409, code: 'publishing_setup_required' });
    expect((await call(apiSubmissions as Handler, `/api/v1/sites/${SITE}/forms/contact/submissions`, { siteId: SITE, formId: 'contact' }, { token: organizationKey.token })).status).toBe(404);
  });

  it('records nothing on a key without a provider', async () => {
    _resetExternalAccessForTests();
    setAccessProviderRuntime(null);
    expect(await apiKeyCapabilities('u1', 'acme', null)).toBeNull();
  });
});

describe('domain changes that publish, and PDF publication, need publish as well', () => {
  const ADMIN = [...READ_WRITE, 'typeroll.site.admin'];
  const domain = `/api/sites/${SITE}/domain`;
  const domainOf = async () => (await getStore().getDoc<Site>(paths.site('acme', SITE)))?.domain ?? null;

  it('refuses an administrator without publish before the domain changes, and says how to go without the deploy', async () => {
    bind(ADMIN, 'admin');
    const { token } = await createPersonalConnection('u1', 'agent');
    for (const response of [
      await call(declareDomain as Handler, domain, { siteId: SITE }, { method: 'POST', body: { hostname: 'shop.example.test' } }),
      await call(apiDeclareDomain as Handler, `/api/v1${domain}`, { siteId: SITE }, { method: 'POST', body: { hostname: 'shop.example.test' }, token }),
    ]) {
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ ...refusedFor('publish'), error: expect.stringContaining('auto_deploy: false') });
    }
    // Activation launches the site on the domain, which switches live traffic: refused with or without the deploy.
    for (const body of [{}, { auto_deploy: false }]) {
      for (const response of [
        await call(activateDomain as Handler, `${domain}/activate`, { siteId: SITE }, { method: 'POST', body }),
        await call(apiActivateDomain as Handler, `/api/v1${domain}/activate`, { siteId: SITE }, { method: 'POST', body, token }),
      ]) {
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ ...refusedFor('publish'), error: expect.stringContaining('switches its live traffic') });
      }
    }
    expect(await domainOf()).toBeNull();
    expect(await getStore().listDocs(paths.deploys('acme', SITE))).toEqual([]);

    // Declaring without the deploy is inert: admin permission is enough, as before (past every gate: this Site has no publishing set up).
    const declared = await call(declareDomain as Handler, domain, { siteId: SITE }, { method: 'POST', body: { hostname: 'shop.example.test', auto_deploy: false } });
    expect(declared.status).not.toBe(403);
  });

  it('refuses preparing, approving and rolling back a domain change to an administrator without publish', async () => {
    bind(ADMIN, 'admin');
    const { token } = await createPersonalConnection('u1', 'agent');
    const publishing = `/api/sites/${SITE}/publishing`;
    const body = { revision: 'r1', candidate_id: 'c1' };
    const refused = [
      await call(prepareDomain as Handler, `${publishing}/prepare`, { siteId: SITE }, { method: 'POST', body }),
      await call(cutoverDomain as Handler, `${publishing}/cutover`, { siteId: SITE }, { method: 'POST', body }),
      await call(apiPrepareDomain as Handler, `/api/v1${publishing}/prepare`, { siteId: SITE }, { method: 'POST', body, token }),
      await call(apiCutoverDomain as Handler, `/api/v1${publishing}/cutover`, { siteId: SITE }, { method: 'POST', body, token }),
    ];
    for (const action of ['prepare', 'approve', 'rollback']) {
      refused.push(await call(guideDomain as Handler, `${publishing}/domain-guide`, { siteId: SITE }, { method: 'POST', body: { ...body, action }, sameOrigin: true }));
      refused.push(await call(apiGuideDomain as Handler, `/api/v1${publishing}/domain-guide`, { siteId: SITE }, { method: 'POST', body: { ...body, action }, token }));
    }
    for (const response of refused) {
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ ...refusedFor('publish'), error: expect.stringContaining('needs the publish capability') });
    }
    expect(await getStore().listDocs(paths.deploys('acme', SITE))).toEqual([]);

    // Reading and the inert guide actions stay at admin permission (past every gate: this Site has no publishing set up).
    for (const response of [
      await call(readPublishingDomains as Handler, `${publishing}/domains`, { siteId: SITE }),
      await call(readGuide as Handler, `${publishing}/domain-guide`, { siteId: SITE }),
      await call(guideDomain as Handler, `${publishing}/domain-guide`, { siteId: SITE }, { method: 'POST', body: { action: 'check' }, sameOrigin: true }),
      await call(apiReadPublishingDomains as Handler, `/api/v1${publishing}/domains`, { siteId: SITE }, { token }),
      await call(apiGuideDomain as Handler, `/api/v1${publishing}/domain-guide`, { siteId: SITE }, { method: 'POST', body: { action: 'check' }, token }),
    ]) expect(response.status).not.toBe(403);
  });

  it('refuses removing the domain and approving or rolling back a hosting migration to an owner without publish', async () => {
    bind(ADMIN, 'owner');
    const { token } = await createPersonalConnection('u1', 'agent');
    const migration = `/api/sites/${SITE}/publishing/hosting-migration`;
    const refused = [
      await call(removeDomain as Handler, domain, { siteId: SITE }, { method: 'DELETE' }),
      await call(apiRemoveDomain as Handler, `/api/v1${domain}`, { siteId: SITE }, { method: 'DELETE', token }),
    ];
    for (const action of ['approve', 'rollback']) {
      refused.push(await call(hostingMigration as Handler, migration, { siteId: SITE }, { method: 'POST', body: { action, confirm_live_domains: true }, sameOrigin: true }));
      refused.push(await call(apiHostingMigration as Handler, `/api/v1${migration}`, { siteId: SITE }, { method: 'POST', body: { action, confirm_live_domains: true }, token }));
    }
    for (const response of refused) {
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ ...refusedFor('publish'), error: expect.stringContaining('needs the publish capability') });
    }
    // The other migration steps change nothing live and stay at owner admin (past every gate: this Site has no migration).
    for (const response of [
      await call(hostingMigration as Handler, migration, { siteId: SITE }, { method: 'POST', body: { action: 'check' }, sameOrigin: true }),
      await call(apiHostingMigration as Handler, `/api/v1${migration}`, { siteId: SITE }, { method: 'POST', body: { action: 'check' }, token }),
    ]) expect(await code(response)).not.toMatchObject({ status: 403, code: 'capability_required' });
  });

  it('lets an administrator with publish past the publish gate of domain traffic changes', async () => {
    bind([...ADMIN, 'typeroll.site.publish'], 'admin');
    const { token } = await createPersonalConnection('u1', 'agent');
    const publishing = `/api/sites/${SITE}/publishing`;
    for (const response of [
      await call(prepareDomain as Handler, `${publishing}/prepare`, { siteId: SITE }, { method: 'POST', body: {} }),
      await call(cutoverDomain as Handler, `${publishing}/cutover`, { siteId: SITE }, { method: 'POST', body: {} }),
      await call(apiPrepareDomain as Handler, `/api/v1${publishing}/prepare`, { siteId: SITE }, { method: 'POST', body: {}, token }),
      await call(apiGuideDomain as Handler, `/api/v1${publishing}/domain-guide`, { siteId: SITE }, { method: 'POST', body: { action: 'rollback' }, token }),
      await call(activateDomain as Handler, `/api/sites/${SITE}/domain/activate`, { siteId: SITE }, { method: 'POST', body: { auto_deploy: false } }),
      await call(removeDomain as Handler, domain, { siteId: SITE }, { method: 'DELETE' }),
      await call(apiRemoveDomain as Handler, `/api/v1${domain}`, { siteId: SITE }, { method: 'DELETE', token }),
    ]) {
      expect(response.status === 403 ? (await response.json()).code : 'passed').not.toBe('capability_required');
    }
  });

  it('lets an administrator with publish declare the domain and deploy', async () => {
    bind([...ADMIN, 'typeroll.site.publish'], 'admin');
    const declared = await call(declareDomain as Handler, domain, { siteId: SITE }, { method: 'POST', body: { hostname: 'shop.example.test' } });
    expect(declared.status).not.toBe(403);
    const { token } = await createPersonalConnection('u1', 'agent');
    const api = await call(apiDeclareDomain as Handler, `/api/v1${domain}`, { siteId: SITE }, { method: 'POST', body: { hostname: 'shop.example.test' }, token });
    expect(api.status).not.toBe(403);
  });

  it('refuses to publish a PDF to the live media host without publish', async () => {
    bind(ADMIN, 'admin');
    const portal = await call(publishFile as Handler, `/api/sites/${SITE}/media/file-1/publish`, { siteId: SITE, mediaId: 'file-1' }, { method: 'POST', body: {} });
    expect(portal.status).toBe(403);
    expect(await portal.json()).toMatchObject(refusedFor('publish'));
    const { token } = await createPersonalConnection('u1', 'agent');
    const api = await call(apiPublishFile as Handler, `/api/v1/sites/${SITE}/media/file-1/publish`, { siteId: SITE, mediaId: 'file-1' }, { method: 'POST', body: {}, token });
    expect(api.status).toBe(403);
    expect(await api.json()).toMatchObject(refusedFor('publish'));
  });
});

describe('DNS for people the provider grants dns', () => {
  it('lets an internal editor with dns edit records, and lists the default group', async () => {
    bind([...READ_WRITE, 'typeroll.site.dns']);
    const guard = await withAccessRequest(new Request(`https://portal.test/api/sites/${SITE}/dns`), () => requireSiteAccess(cookies as never, SITE, { versionId: 'main' }));
    if (!guard.ok) throw new Error('expected access');
    const actor = await sessionDnsActor(guard.value);
    expect(actor.ok && actor.value).toMatchObject({ kind: 'org_member', level: 'edit', canConfigure: false });

    const { getStore: store } = await import('../../lib/datastore');
    await store().setDoc('auth_user/u1', { email: 'u1@example.test', emailVerified: true });
    await store().setDoc('auth_user/u2', { email: 'u2@example.test', emailVerified: true });
    await store().setDoc('auth_user/u3', { email: 'u3@example.test', emailVerified: true });
    members = query => query.default_group
      ? [
        { user_id: 'u1', subject: 's1', name: null, role: 'editor', group: { internal: true, capabilities: [...READ_WRITE, 'typeroll.site.dns'] } },
        { user_id: 'u2', subject: 's2', name: null, role: 'admin', group: { internal: true, capabilities: ['typeroll.site.admin', 'typeroll.site.dns'] } },
        { user_id: 'u3', subject: 's3', name: null, role: 'owner', group: { internal: true, capabilities: ['typeroll.site.admin'] } },
      ]
      : [{ user_id: 'u2', subject: 's2', name: null, role: 'admin' }, { user_id: 'u3', subject: 's3', name: null, role: 'owner' }];
    const listed = await listSiteDnsAccess({ orgId: 'acme', siteId: SITE });
    expect(service.members).toHaveBeenCalledWith({ organization_id: 'acme', default_group: true });
    // The owner holds no dns here, so cannot act and is not listed.
    expect(listed.map(entry => [entry.user_id, entry.level])).toEqual([['u1', 'edit'], ['u2', 'manage']]);
  });

  it('still refuses an internal member without dns', async () => {
    bind(READ_WRITE);
    const guard = await withAccessRequest(new Request(`https://portal.test/api/sites/${SITE}/dns`), () => requireSiteAccess(cookies as never, SITE, { versionId: 'main' }));
    if (!guard.ok) throw new Error('expected access');
    const actor = await sessionDnsActor(guard.value);
    expect(actor.ok).toBe(false);
  });
});

describe('MCP tools follow the grant', () => {
  it('takes design and capabilities from the provider, not the role', () => {
    expect(personalToolAccess({ access: 'organization', permission: 'write', role: 'editor', design: true, capabilities: ['publish'] }))
      .toEqual({ design: true, capabilities: ['publish'] });
    expect(personalToolAccess({ access: 'organization', permission: 'admin', role: 'admin', design: true, capabilities: [] }))
      .toEqual({ design: true, capabilities: [] });
    expect(personalToolAccess({ access: 'organization', permission: 'read', design: true, capabilities: ['forms'] }).design).toBe(false);
    // Built in: the role decides, as before.
    expect(personalToolAccess({ access: 'organization', permission: 'write', role: 'editor' })).toEqual({ design: false, capabilities: ['forms'] });
  });
});

describe('Site lists follow the groups', () => {
  it('offers only the Sites the person may open', async () => {
    bind(READ_WRITE);
    const sites = await getStore().listDocs<Site & { id: string }>(paths.sites('acme'));
    expect((await accessDecisions().visibleOrganizationSites('u1', 'acme', sites)).map(site => site.id)).toEqual([SITE]);
  });
});

describe('the provider description', () => {
  it('asks again after a failure and keeps a success', async () => {
    bind(READ_WRITE);
    vi.mocked(service.describe).mockResolvedValueOnce({ ok: false, error: { code: 'provider_unavailable', status: 503, message: 'down' } });
    expect(await accessProviderDescription()).toBeNull();
    expect(await accessProviderDescription()).toMatchObject({ name: 'Example Accounts' });
    expect(await accessProviderDescription()).toMatchObject({ name: 'Example Accounts' });
    expect(service.describe).toHaveBeenCalledTimes(2);
  });
});
