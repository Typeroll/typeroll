import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { BUILD_RUNTIME } from '../../lib/builds/contract.mjs';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { publishingReadiness } from '../../lib/publishing/readiness';
import { setSiteHostingRuntime } from '../../lib/publishing/site-hosting';
import { FakeSiteHosting } from '../helpers/fake-site-hosting';
import { readBuildSettings, selectionPath } from '../../lib/builds/selection';
import { engineConfigurationPath } from '../../lib/builds/state';
import { enginePath } from '../../lib/builds/cloudflare';
import { connectionPath } from '../../lib/publishing/connections';
import { organizationDomainConfigPath, siteDomainConfigPath } from '../../lib/publishing/domain-config';
import { ScheduledDeployQueue } from '../../lib/deploy/queue';
import { workPath } from '../../lib/scheduling/index';
import { generatedCloudflareNames } from '../../lib/publishing/cloudflare-account-claims';
import { POST as deployUi } from '../../pages/api/sites/[siteId]/deploy';
import { POST as deployApi } from '../../pages/api/v1/sites/[siteId]/deploy';
vi.mock('../../lib/access', async original => ({ ...await original<typeof import('../../lib/access')>(), requireSiteAccess: async () => ({ ok: true, value: { owner_org_id: 'org', site: { id: 'site' }, versionId: 'main', permission: 'admin', session: {} } }), requirePermission: () => ({ ok: true }) }));
vi.mock('../../lib/api-auth', async original => ({ ...await original<typeof import('../../lib/api-auth')>(), requireApiKey: async (request: Request) => ({ ok: true, value: { request, keyPrefix: 'synthetic', path: '/deploy', orgId: 'org', siteId: 'site', versionId: 'main', permission: 'admin' } }) }));
async function engine(provider: 'cloudflare' | 'github' = 'cloudflare', extra = {}) {
  await getStore().setDoc(enginePath('org', provider), { provider, state: 'ready', enabled: true });
  await getStore().setDoc(engineConfigurationPath('org', provider), { provider, status: 'ready', revision: 'engine', account_id: 'cf-account', installation_id: 'installation', owner: 'owner', github: { owner_id: 'github-account' }, static_verification: true, media_preparation: true, publication_validation: 1, node_version: BUILD_RUNTIME, ...extra });
}
/** The Organization's Cloudflare connection, with or without its own R2 media storage set up. */
async function storage(ready: boolean) {
  await getStore().setDoc(connectionPath('org', 'cloudflare'), { status: 'connected', cloudflare: { account_id: 'cf-account', ...ready ? { bucket: 'originals', public_bucket: 'public' } : {} },
    ...ready ? { media_ready: true, encrypted_credentials: 'synthetic-reference' } : {} });
}
const STORAGE_REQUIRED = { code: 'media_storage_required', message: 'Complete R2 media storage setup for your organization.', settings_url: '/app/settings/publishing#media-title' };
beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore(); const store = getStore();
  await store.setDoc(paths.site('org', 'site'), { publishing_mode: 'customer_git' });
  await store.setDoc(connectionPath('org', 'github'), { status: 'connected', github: { installation_id: 'installation', account_id: 'github-account', owner: 'owner' } });
  await storage(true);
  await store.setDoc(organizationDomainConfigPath('org'), { revision: 'domains', sites_domain: 'sites.example.com' });
  await engine();
});
afterEach(() => setSiteHostingRuntime(null));
it('blocks an outdated engine even when its saved visible status says ready', async () => {
  await engine('cloudflare', { static_verification: false });
  const result = await publishingReadiness('org', 'site');
  expect(result.ready).toBe(false);
  expect(result.required).toEqual([{ code: 'build_engine_update_required', message: expect.stringContaining('Update the build engine'), settings_url: '/app/settings/publishing#publishing-builds' }]);
  expect(await readBuildSettings('org')).toMatchObject({ enabled: false, state: 'setup_required', update_available: true, update_reason: 'capability_missing' });
});
it('offers an update to a ready engine running older generated code without blocking publishing', async () => {
  const { CLOUDFLARE_ENGINE_SOURCE } = await import('../../lib/builds/setup');
  const { GITHUB_ENGINE_SOURCE } = await import('../../lib/builds/github-source');
  expect(CLOUDFLARE_ENGINE_SOURCE).toMatch(/^[a-f0-9]{64}$/);
  expect(GITHUB_ENGINE_SOURCE).not.toBe(CLOUDFLARE_ENGINE_SOURCE);
  // Engines set up before the digest was recorded are older by definition.
  const outdated = await readBuildSettings('org');
  expect(outdated).toMatchObject({ state: 'ready', enabled: true, update_available: true, update_reason: 'engine_source_changed' });
  expect(outdated.engines.cloudflare).toMatchObject({ update_available: true, update_reason: 'engine_source_changed' });
  // An engine that is not set up has nothing to update.
  expect(outdated.engines.github).toMatchObject({ update_available: false, update_reason: null });
  expect((await publishingReadiness('org', 'site')).ready).toBe(true);
  await engine('cloudflare', { engine_source_sha256: CLOUDFLARE_ENGINE_SOURCE });
  const current = await readBuildSettings('org');
  expect(current).toMatchObject({ update_available: false, update_reason: null });
  expect(JSON.stringify(current)).not.toMatch(/token_hash|api_token|secret/);
});
it('requires an update before publishing on an engine that runs an older Node.js than the build runtime', async () => {
  const { CLOUDFLARE_ENGINE_SOURCE } = await import('../../lib/builds/setup');
  // Installed by Core 0.3.33 or earlier: no runtime recorded, so Node.js 22.23.1.
  await engine('cloudflare', { engine_source_sha256: CLOUDFLARE_ENGINE_SOURCE, node_version: undefined });
  const legacy = await readBuildSettings('org');
  expect(legacy.engines.cloudflare).toMatchObject({ update_available: true, update_reason: 'capability_missing', state: 'setup_required', issue: { code: 'build_engine_update_required' } });
  await engine('cloudflare', { engine_source_sha256: CLOUDFLARE_ENGINE_SOURCE, node_version: '22.23.1' });
  expect((await readBuildSettings('org')).engines.cloudflare).toMatchObject({ update_reason: 'capability_missing' });
  await engine('cloudflare', { engine_source_sha256: CLOUDFLARE_ENGINE_SOURCE });
  expect((await readBuildSettings('org')).engines.cloudflare).toMatchObject({ update_available: false, update_reason: null });
});
it('reports the Node.js version builds run on, not the one the engine document was first created with', async () => {
  const { CLOUDFLARE_ENGINE_SOURCE } = await import('../../lib/builds/setup');
  // An engine document created under Core 0.3.33 keeps node_version 22.23.1 after every later setup.
  await getStore().setDoc(enginePath('org'), { provider: 'cloudflare', state: 'ready', enabled: true, node_version: '22.23.1' });
  await getStore().setDoc(engineConfigurationPath('org'), { provider: 'cloudflare', status: 'ready', revision: 'engine', account_id: 'cf-account', installation_id: 'installation', owner: 'owner',
    static_verification: true, media_preparation: true, publication_validation: 1, node_version: BUILD_RUNTIME, engine_source_sha256: CLOUDFLARE_ENGINE_SOURCE });
  expect((await readBuildSettings('org')).engines.cloudflare).toMatchObject({ state: 'ready', node_version: BUILD_RUNTIME, required_node_version: BUILD_RUNTIME, update_available: false });
  // During an update, builds still run on the engine it replaces.
  await getStore().updateDoc(engineConfigurationPath('org'), { status: 'qualifying', previous: { status: 'ready', node_version: '22.23.1' } });
  expect((await readBuildSettings('org')).engines.cloudflare).toMatchObject({ node_version: '22.23.1', required_node_version: BUILD_RUNTIME });
});
it('refuses a publication on an older Node.js engine unless the publication may update it first', async () => {
  const { CLOUDFLARE_ENGINE_SOURCE } = await import('../../lib/builds/setup');
  await engine('cloudflare', { engine_source_sha256: CLOUDFLARE_ENGINE_SOURCE, node_version: '22.23.1' });
  await getStore().setDoc(selectionPath('org'), { provider: 'cloudflare', revision: 'selection', auto_update: false });
  const refused = await publishingReadiness('org', 'site');
  expect(refused.required).toEqual([{ code: 'build_engine_update_required', settings_url: '/app/settings/publishing#publishing-builds',
    message: `The build engine runs Node.js 22.23.1; this Typeroll builds with Node.js ${BUILD_RUNTIME}. Update the build engine in Publishing → Builds (setup_organization_build_engine), or turn on automatic engine updates, before publishing.` }]);
  expect((await readBuildSettings('org')).engines.cloudflare.issue).toMatchObject({ message: expect.stringContaining('Node.js 22.23.1') });
  // With automatic updates the publication updates the engine before it builds.
  await getStore().setDoc(selectionPath('org'), { provider: 'cloudflare', revision: 'selection', auto_update: true });
  expect((await publishingReadiness('org', 'site')).ready).toBe(true);
  expect((await readBuildSettings('org')).engines.cloudflare.issue).toMatchObject({ message: expect.stringContaining('The next publication updates the engine before it builds.') });
});
it.each(['preparing', 'qualifying', 'disabled'])('blocks an engine in %s state', async status => {
  await engine('cloudflare', { status });
  expect((await publishingReadiness('org', 'site')).required).toContainEqual(expect.objectContaining({ code: 'build_setup_required' }));
});
it('requires the selected provider and its current connections', async () => {
  await getStore().setDoc(selectionPath('org'), { provider: 'github', revision: 'selection' });
  expect((await publishingReadiness('org', 'site')).ready).toBe(false);
  await engine('github'); expect((await publishingReadiness('org', 'site')).ready).toBe(true);
  await engine('github', { account_id: 'old-account' });
  expect((await publishingReadiness('org', 'site')).required).toContainEqual(expect.objectContaining({ code: 'build_connection_changed' }));
});
it('requires a temporary base for first publication and keeps saved future hosts inert', async () => {
  await getStore().setDoc(organizationDomainConfigPath('org'), { sites_domain: null });
  await getStore().setDoc(siteDomainConfigPath('org', 'site'), { desired: { website_host: 'www.example.com' }, state: 'declared' });
  expect((await publishingReadiness('org', 'site')).required).toContainEqual(expect.objectContaining({ code: 'publishing_domain_required' }));
  await getStore().updateDoc(siteDomainConfigPath('org', 'site'), { active: { website_host: 'current.example.com', media_host: null, media_path_prefix: '' } });
  expect((await publishingReadiness('org', 'site')).ready).toBe(true);
  expect((await publishingReadiness('org', 'site', 'new-version')).required).toContainEqual(expect.objectContaining({ code: 'publishing_domain_required' }));
});
it('requires media setup where needed, also for a site without a publishing mode or with the former managed one', async () => {
  await storage(false);
  await getStore().setDoc(`${paths.media('org', 'site')}/image`, { filename: 'image.png' });
  expect((await publishingReadiness('org', 'site')).required.map(item => item.code)).toEqual(['media_storage_required', 'media_domain_required']);
  for (const site of [{}, { publishing_mode: 'managed' }]) {
    await getStore().setDoc(paths.site('org', 'site'), site);
    const result = await publishingReadiness('org', 'site');
    expect(result).toMatchObject({ ready: false, mode: 'customer_git' });
    expect(result.required.map(item => item.code)).toEqual(['media_storage_required', 'media_domain_required']);
  }
});
it('refuses a site without media until the organization has its own storage, and asks for a media host only with media', async () => {
  await storage(false);
  const refused = await publishingReadiness('org', 'site');
  expect(refused).toMatchObject({ ready: false, mode: 'customer_git' });
  expect(refused.required).toEqual([STORAGE_REQUIRED]);
  // An accepted publication is checked again when it continues.
  expect((await publishingReadiness('org', 'site', 'main', { checkBuild: false })).required).toEqual([STORAGE_REQUIRED]);
  // Buckets without verified keys are not storage that is set up.
  await getStore().updateDoc(connectionPath('org', 'cloudflare'), { cloudflare: { account_id: 'cf-account', bucket: 'originals', public_bucket: 'public' }, encrypted_credentials: 'synthetic-reference' });
  expect((await publishingReadiness('org', 'site')).required).toEqual([STORAGE_REQUIRED]);
  await storage(true);
  expect(await publishingReadiness('org', 'site')).toMatchObject({ ready: true, required: [] });
  await getStore().setDoc(`${paths.media('org', 'site')}/image`, { filename: 'image.png' });
  expect((await publishingReadiness('org', 'site')).required.map(item => item.code)).toEqual(['media_domain_required']);
});
it.each([['UI', deployUi], ['API/MCP', deployApi]] as const)('refuses %s publication of a site without media until storage is set up, then accepts it', async (_label, route) => {
  const queue = await import('../../lib/deploy/queue');
  const enqueue = vi.fn();
  const spy = vi.spyOn(queue, 'getDeployQueue').mockReturnValue({ enqueue } as never);
  const deploy = () => route({ params: { siteId: 'site' }, request: new Request('http://localhost/deploy', { method: 'POST', body: '{}' }), cookies: {}, locals: {} } as any);
  try {
    await storage(false);
    const refused = await deploy();
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: 'publishing_setup_required', required: [STORAGE_REQUIRED] });
    expect(await getStore().listDocs(paths.deploys('org', 'site'))).toEqual([]);
    expect(enqueue).not.toHaveBeenCalled();
    await storage(true);
    expect((await deploy()).status).toBeLessThan(300);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(await getStore().listDocs(paths.deploys('org', 'site'))).toHaveLength(1);
  } finally { spy.mockRestore(); }
});
it('holds a hosted site without media to the same storage requirement', async () => {
  setSiteHostingRuntime(() => new FakeSiteHosting());
  await getStore().setDoc(paths.site('org', 'site'), { publishing_mode: 'hosted' });
  await storage(false);
  const refused = await publishingReadiness('org', 'site');
  expect(refused).toMatchObject({ ready: false, mode: 'hosted' });
  expect(refused.required).toEqual([STORAGE_REQUIRED]);
  expect((await publishingReadiness('org', 'site', 'main', { checkBuild: false })).required).toEqual([STORAGE_REQUIRED]);
  await storage(true);
  expect(await publishingReadiness('org', 'site')).toMatchObject({ ready: true, mode: 'hosted', required: [] });
  // A hosted site has no media host of its own to set up.
  await getStore().setDoc(`${paths.media('org', 'site')}/image`, { filename: 'image.png' });
  expect((await publishingReadiness('org', 'site')).ready).toBe(true);
});
it.each([['UI', deployUi], ['API/MCP', deployApi]] as const)('rejects %s deployment before creating a job', async (_label, route) => {
  await engine('cloudflare', { static_verification: false });
  const response = await route({ params: { siteId: 'site' }, request: new Request('http://localhost/deploy', { method: 'POST', body: '{}' }), cookies: {}, locals: {} } as any);
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ code: 'publishing_setup_required', required: [{ code: 'build_engine_update_required' }] });
  expect(await getStore().listDocs(paths.deploys('org', 'site'))).toEqual([]);
});

it('blocks queue admissions but allows an accepted publication continuation to use its frozen engine', async () => {
  await engine('cloudflare', { static_verification: false });
  const queue = new ScheduledDeployQueue();
  const args = { orgId: 'org', siteId: 'site', versionId: 'main', jobId: 'accepted', environment: 'production' as const };
  const dispatch = workPath(paths.deploy('org', 'site', 'accepted'), 'deploy_dispatch');
  await expect(queue.enqueue(args)).rejects.toMatchObject({ code: 'publishing_setup_required' });
  expect(await getStore().getDoc(dispatch)).toBeNull();
  await queue.enqueue({ ...args, dispatchKey: 'a'.repeat(16) });
  expect(await getStore().getDoc(dispatch)).toMatchObject({ kind: 'deploy_dispatch' });
  await getStore().setDoc(connectionPath('org', 'github'), { status: 'disconnected' });
  await expect(queue.enqueue({ ...args, dispatchKey: 'b'.repeat(16) })).rejects.toMatchObject({ code: 'publishing_setup_required' });
});

it('reads the saved content once when the caller already does, and only then trusts it', async () => {
  const store = getStore();
  const lists = vi.spyOn(store, 'listDocs');
  const pageReads = () => lists.mock.calls.filter(([path]) => path === paths.pages('org', 'site', 'main')).length;
  expect((await publishingReadiness('org', 'site', 'main', { contentRead: Promise.resolve(true) })).ready).toBe(true);
  expect((await publishingReadiness('org', 'site', 'main', { checkContent: false })).ready).toBe(true);
  expect(pageReads()).toBe(0);
  await store.setDoc(`${paths.pages('org', 'site', 'main')}/broken`, { content_mode: 'blocks', status: 'published', blocks: [{ type: 'core/prose', data: {} }] });
  for (const read of [async () => false, async () => { throw new Error('comparison failed'); }, undefined]) {
    const contentRead = read?.();
    expect((await publishingReadiness('org', 'site', 'main', { contentRead })).required).toEqual([expect.objectContaining({ code: 'content_export_invalid' })]);
  }
  lists.mockRestore();
});

it('blocks invalid IDs and unknown block exports before a job is created', async () => {
  const store = getStore();
  const pagePath = `${paths.pages('org', 'site', 'main')}/broken`;
  await store.setDoc(pagePath, { content_mode: 'blocks', status: 'published', blocks: [{ type: 'core/prose', data: {} }] });
  let result = await publishingReadiness('org', 'site');
  expect(result.ready).toBe(false);
  expect(result.required).toContainEqual(expect.objectContaining({ code: 'content_export_invalid', message: expect.stringContaining('pages/broken.blocks[0].id') }));
  await store.updateDoc(pagePath, { blocks: [{ id: 'b', type: 'missing/block', data: {} }] });
  expect((await publishingReadiness('org', 'site')).required[0].message).toContain('Unsupported publication block type');
  await store.updateDoc(pagePath, { blocks: [{ id: 'b', type: 'core/repeater', data: { item_block: 'missing-card' } }] });
  expect((await publishingReadiness('org', 'site')).required[0].message).toContain('blocks[0].data.item_block');
  await store.updateDoc(pagePath, { blocks: [{ id: 'b', type: 'core/prose', data: { html: '<p>Ready</p>' } }] });
  expect((await publishingReadiness('org', 'site')).ready).toBe(true);
});

it('checks the inherited template and block arrays without treating drafts as public content', async () => {
  const store = getStore(), pagePath = `${paths.pages('org', 'site', 'main')}/profile`;
  await store.setDoc(pagePath, { content_mode: 'blocks', status: 'draft', blocks: [null] });
  expect((await publishingReadiness('org', 'site')).ready).toBe(true);
  await store.setDoc(pagePath, { content_mode: 'blocks', status: 'published' });
  expect((await publishingReadiness('org', 'site')).required[0].message).toContain('blocks must be an array');
  await store.updateDoc(pagePath, { blocks: [], template: 'missing' });
  expect((await publishingReadiness('org', 'site')).required[0].message).toContain('page_templates/missing');
});

it('exposes missing artifact-validation capability before publication on either provider', async () => {
  for (const provider of ['cloudflare', 'github'] as const) {
    await engine(provider, { publication_validation: 0 });
    await getStore().setDoc(selectionPath('org'), { provider, revision: 'selection' });
    expect((await publishingReadiness('org', 'site')).required).toContainEqual(expect.objectContaining({ code: 'build_engine_update_required' }));
    expect((await readBuildSettings('org')).engines[provider]).toMatchObject({ enabled: false, state: 'setup_required' });
  }
});


it.each([['UI', deployUi], ['API/MCP', deployApi]] as const)('accepts %s normal publication while a future-domain candidate waits', async (_label, route) => {
  const queue = await import('../../lib/deploy/queue');
  const enqueue = vi.fn();
  const spy = vi.spyOn(queue, 'getDeployQueue').mockReturnValue({ enqueue } as never);
  try {
    await getStore().setDoc(siteDomainConfigPath('org', 'site'), {
      revision: 'future', desired: { website_host: 'pending-zone.example.com', media_host: 'pending-media.example.com', media_path_prefix: '' },
      // The generated temporary address: the site is not cut over, so no live-domain confirmation applies.
      active: { website_host: `${generatedCloudflareNames('org', 'site').site_label}.sites.example.com`, media_host: null, media_path_prefix: '' },
      dns_mode: 'automatic', active_dns_mode: 'automatic', state: 'preparing', media_aliases: [],
    });
    await getStore().setDoc(paths.deploy('org', 'site', 'candidate'), {
      version_id: 'main', status: 'running', execution_backend: 'customer_git', publication_intent: 'domain_prepare', phase: 'waiting for domain validation', started_at: new Date().toISOString(),
    });
    const response = await route({ params: { siteId: 'site' }, request: new Request('http://localhost/deploy', { method: 'POST', body: '{}' }), cookies: {}, locals: {} } as any);
    expect(response.status).toBeLessThan(300);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0][0].jobId).not.toBe('candidate');
    const { GET } = await import('../../pages/api/sites/[siteId]/deploy');
    const progress = await GET({ params: { siteId: 'site' }, cookies: {}, locals: {} } as any);
    const result = await progress.json();
    expect(result.active_job.id).toBe(enqueue.mock.calls[0][0].jobId);
    expect(result.latest_job.id).not.toBe('candidate');
  } finally { spy.mockRestore(); }
});
describe('the build outlook a dry run reports', () => {
  it('says the publication would fail, and why, when the engine cannot build this Typeroll', async () => {
    const { publicationBuildOutlook } = await import('../../lib/publishing/build-outlook');
    const { CLOUDFLARE_ENGINE_SOURCE } = await import('../../lib/builds/setup');
    await engine('cloudflare', { engine_source_sha256: CLOUDFLARE_ENGINE_SOURCE, node_version: '22.23.1' });
    await getStore().setDoc(selectionPath('org'), { provider: 'cloudflare', revision: 'selection', auto_update: false });
    expect(await publicationBuildOutlook('org', 'site', 'main')).toMatchObject({ would_fail: true,
      blockers: [{ code: 'build_engine_update_required', message: expect.stringContaining('Node.js 22.23.1') }],
      build_engine: { node_version: '22.23.1', required_node_version: BUILD_RUNTIME, blocks_publication: true } });
  });
  it('lets the publication run but says it updates the engine first and prepares images itself', async () => {
    const { publicationBuildOutlook } = await import('../../lib/publishing/build-outlook');
    const { CLOUDFLARE_ENGINE_SOURCE } = await import('../../lib/builds/setup');
    await engine('cloudflare', { engine_source_sha256: CLOUDFLARE_ENGINE_SOURCE, node_version: '22.23.1' });
    await getStore().setDoc(selectionPath('org'), { provider: 'cloudflare', revision: 'selection', auto_update: true });
    await getStore().setDoc(`media_preparations/${createHash('sha256').update('org\0site').digest('hex')}`, { org: 'org', site: 'site', state: 'running', completed: 2, total: 6, request: 'r', lease: null, lease_until: 0, next_at: 0 });
    const outlook = await publicationBuildOutlook('org', 'site', 'main');
    expect(outlook.would_fail).toBe(false);
    expect(outlook.notes.map(note => note.code)).toEqual(['build_engine_update_first', 'media_preparation_running']);
    expect(outlook.notes[0].message).toContain(`Node.js 22.23.1 → ${BUILD_RUNTIME}`);
  });
  it('has nothing to say about a ready, current engine', async () => {
    const { publicationBuildOutlook } = await import('../../lib/publishing/build-outlook');
    const { CLOUDFLARE_ENGINE_SOURCE } = await import('../../lib/builds/setup');
    await engine('cloudflare', { engine_source_sha256: CLOUDFLARE_ENGINE_SOURCE });
    expect(await publicationBuildOutlook('org', 'site', 'main')).toMatchObject({ would_fail: false, blockers: [], notes: [] });
  });
  it('shows the build time budget for the frozen pages, from the site’s last measured publication', async () => {
    const { publicationBuildOutlook } = await import('../../lib/publishing/build-outlook');
    const { CLOUDFLARE_ENGINE_SOURCE } = await import('../../lib/builds/setup');
    await engine('cloudflare', { engine_source_sha256: CLOUDFLARE_ENGINE_SOURCE });
    // Without a page count or an earlier publication nothing is estimated.
    expect((await publicationBuildOutlook('org', 'site', 'main')).build_budget).toMatchObject({ provider: 'cloudflare', run_limit_ms: 20 * 60_000, page_count: null, fits: null, page_count_source: null });
    await getStore().setDoc(paths.deploy('org', 'site', 'measured'), { version_id: 'main', status: 'succeeded', finished_at: '2026-12-01T10:00:00Z',
      render_report: { format: 1, mode: 'full', rendered: 2051, reused: 0, total: 2051, removed: 0, reason: 'no_valid_cache' },
      build_report: { format: 1, source: 'runner', phases: {}, media: { reused_files: 0, reused_bytes: 0, materialization_ms: 0, rendering_ms: 2051 * 320 } } });
    // 656 s of rendering fits the 14 minutes a run leaves only without the 25 % margin and the checks after rendering.
    expect((await publicationBuildOutlook('org', 'site', 'main')).build_budget).toMatchObject({ page_count: 2051, page_count_source: 'last_publication', ms_per_page: 320, rate_source: 'measured', fits: false, runs: 2 });
    expect((await publicationBuildOutlook('org', 'site', 'main', { pageCount: 1900 })).build_budget).toMatchObject({ page_count: 1900, ms_per_page: 320, rate_source: 'measured' });
    expect((await publicationBuildOutlook('org', 'site', 'main', { pageCount: 1000 })).build_budget).toMatchObject({ page_count: 1000, ms_per_page: 320, rate_source: 'measured', fits: true, runs: 1 });
    // A site three times the measured one is not planned at the smaller site's rate.
    const large = await publicationBuildOutlook('org', 'site', 'main', { pageCount: 6000 });
    expect(large.would_fail).toBe(false);
    expect(large.build_budget).toMatchObject({ page_count: 6000, page_count_source: 'publication', fits: false, rate_source: 'measured_smaller', estimated_render_ms: 6000 * 400 });
    expect(large.notes).toEqual([{ code: 'render_time_exceeds_run', message: expect.stringMatching(/about \d+ runs at this rate/) }]);
  });
});
