import { SITE_PREVIEW_BRANCH } from '../../../../../scripts/lib/static-publication.mjs';
import { resolvePublicationReferences } from '../../../../../scripts/fixtures/static-publication/references.mjs';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { BUILD_RUNTIME } from '../../lib/builds/contract.mjs';
import { paths } from '@typeroll/shared';
import { getStore } from '../../lib/datastore';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { connectionPath, ConnectionError, sealCredentials } from '../../lib/publishing/connections';
import { getSiteDomains, saveSiteDomains, siteDomainConfigPath } from '../../lib/publishing/domain-config';
import { executeCustomerPublication as executePublicationPhase, PAGES_ACTIVATION_WAIT_MS } from '../../lib/publishing/customer-runner';
import { captureImpact } from '../../lib/publishing/impact';
import { previewPublicationImpact } from '../../lib/publishing/impact-preview';
import { ProviderError } from '../../lib/publishing/providers.mjs';
import { checkLiveMedia } from '../../lib/publishing/media-serving';
import { cacheLayerProbe } from '../../lib/publishing/cache-recovery';
import { CLOUDFLARE_ENGINE_SOURCE } from '../../lib/builds/setup';

async function executeCustomerPublication(args: Parameters<typeof executePublicationPhase>[0]) {
  for (let step = 0; step < 4; step++) {
    const outcome = await executePublicationPhase(args);
    if (outcome !== 'continue') return outcome;
  }
  throw new Error('Publication did not yield to its build provider');
}

const mocks = vi.hoisted(() => ({ github: vi.fn(), cloudflare: vi.fn(), push: vi.fn(), probe: vi.fn(), source: vi.fn(), freezeRenderer: vi.fn(async (_commit: string) => {}), enqueue: vi.fn(), built: vi.fn(), prewarm: vi.fn(async () => ({ started: false, reason: 'engine_unsupported' })), verify: vi.fn(), candidateVerification: vi.fn(), verificationPlan: vi.fn(), direct: vi.fn(), runtime: { forms: [], apps: { apps: {} }, extensions: { installations: [] }, dependencies: [] } as any, derive: vi.fn(), deployment: null as any }));
vi.mock('../../lib/publishing/github-connection', () => ({ githubConfiguration: () => ({ appId: '12', privateKey: 'synthetic-only' }) }));
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({ cloudflareClient: async () => mocks.cloudflare }));
vi.mock('../../lib/publishing/providers.mjs', async importOriginal => ({ ...await importOriginal<object>(), githubInstallationClient: async () => mocks.github, publishTree: mocks.push }));
vi.mock('../../lib/publishing/source-tree', () => ({ publicationSourceTree: mocks.source, assertPublicationSourceSize: async (frozen: any) => { await mocks.source(frozen); }, freezePublicationRenderer: mocks.freezeRenderer, publicationRendererDigest: async () => undefined }));
const fonts = vi.hoisted(() => ({ freeze: vi.fn() }));
const fontPlan = { render_version: 1, families: [], google_css_url: null, service_stylesheets: [] };
// Publications freeze theme fonts from Google; tests never reach the network.
vi.mock('../../lib/publishing/theme-font-freeze', () => ({ freezeSiteFonts: fonts.freeze }));
vi.mock('../../lib/publishing/runtime-projection', () => ({ publicationRuntime: async () => { if (mocks.runtime instanceof Error) throw mocks.runtime; return mocks.runtime; } }));
vi.mock('../../lib/extensions/auth', async original => ({ ...await original<object>(), signInstallationAssertion: () => 'synthetic-proof' }));
vi.mock('../../lib/extensions/admin-request', async original => ({ ...await original<object>(), requestApprovedAdmin: mocks.derive }));
// The real enqueueBuild makes the build source from the frozen value; the mock does the same with the mocked source tree.
vi.mock('../../lib/builds/jobs', () => ({ completedBuild: mocks.built, prewarmBuildRunner: mocks.prewarm, frozenPublicationSource: (frozen: any) => ({ frozen_publication: frozen }),
  enqueueBuild: async (...args: any[]) => { if (args[2]?.frozen_publication) await mocks.source(args[2].frozen_publication); return mocks.enqueue(...args); } }));
// Engine updates replace provider resources; the runner tests drive their outcome through the engine state.
const engineSetup = vi.hoisted(() => vi.fn());
vi.mock('../../lib/builds/setup', async original => ({ ...await original<object>(), configureBuildEngine: engineSetup }));
vi.mock('../../lib/builds/upload', () => ({ finalizeDirectUpload: mocks.direct }));
vi.mock('../../lib/builds/publication', async original => ({ ...await original<object>(), saveStaticPublicationVerification: async (org: string, current: any, _files: any, previous: any, direct: any, verify: boolean, observe?: (lists: any) => void) => (observe?.({ checks: [{ route: '/', status: 200, sha256: 'a'.repeat(64), size: 5 }, { route: '/robots.txt', status: 200, sha256: 'b'.repeat(64), size: 3 }], previous: null, candidate_checks: null, public_probes: null }), { static_checks_key: 'builds/org/checks/verified.json', ...(direct && verify ? await mocks.verificationPlan(org, { ...current, static_checks_key: 'builds/org/checks/verified.json' }, direct, previous) : {}) }), verifyStaticBatch: mocks.verify, verifyCustomerCandidate: mocks.candidateVerification, saveCustomerVerification: mocks.verificationPlan }));
vi.mock('../../lib/deploy/availability', () => ({ probePublication: mocks.probe }));
const mediaReady = (checked = 1) => ({ ready: true as const, scope: 'scope', checked });
const mediaPending = (issue: string, host = 'media.example.org') => ({ ready: false as const, scope: 'scope', checked: 0,
  pending: { host, issue, url: `https://${host}/photo.png`, message: `${host} has no public DNS answer yet (${issue}).` } });
const mediaDomains = vi.hoisted(() => vi.fn(async (..._args: any[]): Promise<any> => ({ ready: true, scope: 'scope', checked: 1 })));
const mediaVerify = vi.hoisted(() => vi.fn(async (..._args: any[]): Promise<any> => ({ ready: true, scope: 'scope', checked: 1 })));
// A Pages Git build receives exact R2 grants; their signing is covered by the grant tests.
vi.mock('../../lib/publishing/r2-build-credentials', () => ({ customerBuildMediaAccess: vi.fn(async () => ({ grant_url: 'https://grants.invalid/grant', sha256: 'd'.repeat(64) })) }));
vi.mock('../../lib/publishing/media-domain', () => ({ preparePublicMediaDelivery: mediaDomains, checkPublicMediaDelivery: mediaVerify }));
const resanitize = vi.hoisted(() => vi.fn());
vi.mock('../../lib/media/svg-media', async original => ({ ...await original<object>(), resanitizeStoredSvgMedia: resanitize }));
const redirectProbe = vi.hoisted(() => vi.fn(async () => ({ ok: true, status: 301, location: null as string | null })));
vi.mock('../../lib/publishing/redirect-hosts', async original => ({ ...await original<object>(), verifyRedirectHost: redirectProbe, verifyRedirectPaths: async () => [] }));
// Previous website addresses are read through their own guarded fetch; tests answer for them here.
const previousFetch = vi.hoisted(() => vi.fn());
vi.mock('../../lib/net/safe-fetch', async original => {
  const actual = await original<any>();
  return { ...actual, createSafeFetch: (policy: any) => policy?.label === 'Previous website address' ? ((...input: any[]) => previousFetch(...input)) as typeof fetch
    // The one read of a compressed publication's home page after it went live.
    : policy?.label === 'Compression check' ? (async () => new Response('<html></html>', { status: 200, headers: { 'content-encoding': 'br' } })) as typeof fetch
    : actual.createSafeFetch(policy) };
});
const prefix = createHash('sha256').update('org\0site').digest('hex').slice(0, 16);
const project = `typeroll-${prefix}`;
const args = { orgId: 'org', siteId: 'site', versionId: 'main', jobId: 'job', environment: 'production' as const };
const jobPath = paths.deploy('org', 'site', 'job');

// A cache-key variant of a removed file reaches the deployment, which no longer has it.
cacheLayerProbe.status = async () => 404;
beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore(); vi.clearAllMocks();
  redirectProbe.mockResolvedValue({ ok: true, status: 301, location: null });
  fonts.freeze.mockResolvedValue({ plan: fontPlan, theme_fonts: null });
  mocks.runtime = { forms: [], apps: { apps: {} }, extensions: { installations: [] }, dependencies: [] };
  vi.stubEnv('TYPEROLL_SOURCE_SHA', 'a'.repeat(40));
  vi.stubEnv('PORTAL_PUBLIC_URL', 'https://cms.example.com');
  const store = getStore();
  await store.setDoc(paths.site('org', 'site'), { publishing_mode: 'customer_git', name: 'Synthetic site', media_id: 'abcdefghij' });
  await store.setDoc(paths.version('org', 'site', 'main'), { kind: 'main' });
  await store.setDoc(paths.settings('org', 'site'), { site_name: 'Synthetic site' });
  await store.setDoc(`${paths.pages('org', 'site')}/home`, { title: 'Home', slug: '', content_mode: 'html', html_content: '<h1>Frozen first version</h1>', status: 'published' });
  await store.setDoc(connectionPath('org', 'github'), { status: 'connected', revision: 'git', github: { owner: 'Synthetic', account_id: '123', installation_id: '456' } });
  // Every publication needs the Organization's own storage, with or without media.
  await store.setDoc(connectionPath('org', 'cloudflare'), { status: 'connected', revision: 'cf', media_ready: true, encrypted_credentials: 'synthetic-reference', cloudflare: { account_id: 'a'.repeat(32), bucket: 'originals', public_bucket: 'public' } });
  const domains = await getSiteDomains('org', 'site');
  await saveSiteDomains('org', 'site', { revision: domains.revision, website_host: 'www.example.com', dns_mode: 'automatic' });
  await store.updateDoc(siteDomainConfigPath('org','site'), {active:{website_host:'www.example.com',media_host:null,media_path_prefix:''},active_dns_mode:'automatic'});
  await store.setDoc(jobPath, { version_id: 'main', status: 'queued', environment: 'production', started_at: new Date().toISOString() });
  mocks.source.mockImplementation(async frozen => ({ 'publication.json': JSON.stringify(frozen), 'scripts/build.mjs': 'synthetic source' }));
  mocks.push.mockResolvedValue({ commit: 'b'.repeat(40), changed: true });
  mocks.probe.mockResolvedValue(false);
  mocks.deployment = null;
  mocks.github.mockImplementation(async () => ({ private: true, owner: { id: 123 }, id: 789, default_branch: 'main', description: `Generated Typeroll site ${prefix}` }));
  mocks.cloudflare.mockImplementation(async (route: string, options?: any) => {
    if (route.endsWith('/deployments/deployment')) return mocks.deployment;
    if (route.includes('/deployments?')) return mocks.deployment ? [mocks.deployment] : [];
    if (route.includes('/domains/')) return { status: 'active' };
    if (route.startsWith('/zones?')) return [{ id: 'zone', name: new URL('https://api.invalid'+route).searchParams.get('name'), status: 'active', account: { id: 'a'.repeat(32) } }];
    if (route.includes('/dns_records')) return options?.method ? {} : [{ id: 'dns', name: new URL('https://api.invalid'+route).searchParams.get('name') ?? 'www.example.com', type: 'CNAME', content: `${project}.pages.dev`, proxied: true }];
    return { source: { type: 'github', config: { owner: 'Synthetic', repo_name: project, repo_id: '789' } }, production_branch: 'main', build_config: { build_command: 'npm ci && npm run build' } };
  });
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
function complete(branch = 'main') {
  mocks.deployment = { id: 'deployment', project_name: project, url: `https://immutable.${project}.pages.dev`, environment: branch === 'main' ? 'production' : 'preview', deployment_trigger: { metadata: { commit_hash: 'b'.repeat(40), branch } }, latest_stage: { name: 'deploy', status: 'success' }, uses_functions: false };
}

async function prepareFromCurrentPublication() {
  const baselineArgs = {...args,jobId:'baseline'};
  await getStore().setDoc(paths.deploy('org','site','baseline'),{version_id:'main',status:'queued'});
  await executeCustomerPublication(baselineArgs); complete(); mocks.probe.mockResolvedValue(true);
  await executeCustomerPublication(baselineArgs);
  const target=await getStore().getDoc<any>(`${paths.site('org','site')}/publishing_targets/main`);
  expect(target.last_publication,JSON.stringify(await getStore().getDoc(paths.deploy('org','site','baseline')))).toBeTruthy();
  await getStore().updateDoc(jobPath,{publication_intent:'domain_prepare',domain_revision:((await getSiteDomains('org','site')).publication_revision ?? (await getSiteDomains('org','site')).revision),source_publication:target.last_publication});
  mocks.push.mockClear(); mocks.cloudflare.mockClear(); mocks.deployment=null; mocks.probe.mockResolvedValue(false);
}

it('freezes once, waits for the exact Git commit, and hides the live link until public verification', async () => {
  expect(await executeCustomerPublication(args)).toBe('waiting');
  const first = await getStore().getDoc<any>(jobPath);
  expect(first.status).toBe('running');
  expect(first.deploy_url).toBeUndefined();
  expect(first.git_publication.commit).toBe('b'.repeat(40));
  expect(mocks.push).toHaveBeenCalledTimes(1);
  await getStore().updateDoc(`${paths.pages('org', 'site')}/home`, { html_content: '<h1>Later edit</h1>' });
  complete();
  mocks.probe.mockImplementation(async origin => origin.includes('.pages.dev'));
  expect(await executeCustomerPublication(args)).toBe('waiting');
  expect((await getStore().getDoc<any>(jobPath)).deploy_url).toBeUndefined();
  expect(mocks.push).toHaveBeenCalledTimes(1);
  const frozen = JSON.parse(mocks.push.mock.calls[0][1].files['publication.json']);
  expect(frozen.pages[0].html_content).toContain('Frozen first version');
  expect(JSON.stringify(frozen)).not.toContain('Later edit');
  mocks.probe.mockResolvedValue(true);
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'succeeded', deploy_url: 'https://www.example.com' });
  expect(await getStore().getDoc<any>(paths.site('org', 'site'))).toMatchObject({ domain_status: 'live', domain: 'www.example.com' });
  expect(mocks.cloudflare.mock.calls.filter(([route]) => route.endsWith('/purge_cache'))).toHaveLength(1);
  // The later save must be compared with the frozen, verified source, not
  // whatever happened to be in the CMS when the build finally completed.
  expect(await previewPublicationImpact('org', 'site', 'main')).toMatchObject({ comparison: 'verified_snapshot', provisional: true, total: 1, changed_pages: 1, classification: 'page_content_only' });
});

// A site transfer that moved the live domain first leaves exactly these settings, and no publication of the new
// Organization's own (lib/site-transfer/domain-move.ts).
it.each(['automatic', 'external'] as const)('publishes a site whose live domain arrived with a transfer straight to that domain (%s DNS)', async dns_mode => {
  const { adoptSiteDomains } = await import('../../lib/publishing/domain-config');
  await adoptSiteDomains('org', 'site', { revision: 'moved', hosts: { website_host: 'www.example.com', media_host: null, media_path_prefix: '' }, dns_mode, www_redirect: true });
  expect(await executeCustomerPublication(args)).toBe('waiting');
  expect((await getStore().getDoc<any>(jobPath)).git_publication).toMatchObject({ website_host: 'www.example.com', project, destination: { dns_mode } });
  complete();
  mocks.probe.mockResolvedValue(true);
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'succeeded', deploy_url: 'https://www.example.com' });
  expect(await getSiteDomains('org', 'site')).toMatchObject({ state: 'live', active: { website_host: 'www.example.com' }, published: { hosts: { website_host: 'www.example.com' } } });
  // No record or custom domain was written: the address already leads to this project.
  expect(mocks.cloudflare.mock.calls.filter(([route, options]) => options?.method && /dns_records|\/domains/.test(route))).toEqual([]);
});

it('reuses completed same-job domain preparation while still verifying the current public identity', async () => {
  await executeCustomerPublication(args); complete();
  mocks.probe.mockImplementation(async origin => origin.includes('.pages.dev'));
  expect(await executeCustomerPublication(args)).toBe('waiting');
  const saved = (await getStore().getDoc<any>(jobPath)).git_publication;
  expect(saved).toMatchObject({ website_preparation: { action: 'verify', certificate_ready: true }, traffic_applied: true,
    cache_purged_deployment: 'deployment', cache_purged_hosts: ['www.example.com'] });
  mocks.cloudflare.mockClear(); mocks.probe.mockClear(); mocks.probe.mockResolvedValue(true);
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(mocks.cloudflare.mock.calls.filter(([route]) => route.startsWith('/zones?') || route.includes('/domains/'))).toHaveLength(0);
  expect(mocks.probe.mock.calls.some(([origin, , id]) => origin === 'https://www.example.com' && id === saved.publication_id)).toBe(true);
  expect(await getStore().getDoc(jobPath)).toMatchObject({ status: 'succeeded' });
});

it('does not omit DNS preparation or cache refresh for an unrecorded host purge', async () => {
  await executeCustomerPublication(args); complete();
  mocks.probe.mockImplementation(async origin => origin.includes('.pages.dev'));
  await executeCustomerPublication(args);
  const saved = (await getStore().getDoc<any>(jobPath)).git_publication;
  await getStore().updateDoc(jobPath, { git_publication: { ...saved, cache_purged_hosts: [] } });
  mocks.cloudflare.mockClear(); mocks.probe.mockResolvedValue(true);
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(mocks.cloudflare.mock.calls.some(([route]) => route.startsWith('/zones?'))).toBe(true);
  expect(mocks.cloudflare.mock.calls.filter(([route]) => route.endsWith('/purge_cache'))).toHaveLength(1);
});

it('checks the images of the live site once the publication is done and reports any that are not served', async () => {
  vi.mocked(checkLiveMedia).mockResolvedValueOnce({ status: 'failing', checked: 4, failing: [{ url: 'https://media.example.org/a.png', http_status: null, error: 'getaddrinfo ENOTFOUND media.example.org' }] });
  expect(await executeCustomerPublication(args)).toBe('waiting');
  complete(); mocks.probe.mockResolvedValue(true);
  expect(checkLiveMedia).not.toHaveBeenCalled();
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(checkLiveMedia).toHaveBeenCalledTimes(1);
  expect(checkLiveMedia).toHaveBeenCalledWith('www.example.com');
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'succeeded', phase: 'images not served',
    verification_message: expect.stringContaining('1 of 4 images on the home page are not served'), media_check: { status: 'failing', checked: 4 } });
});

it('reports removal and excludes new drafts using the last verified source', async () => {
  await executeCustomerPublication(args); complete(); mocks.probe.mockResolvedValue(true);
  await executeCustomerPublication(args);
  const store = getStore();
  await store.updateDoc(`${paths.pages('org', 'site')}/home`, { status: 'draft' });
  await store.setDoc(`${paths.pages('org', 'site')}/unpublished`, { title: 'Draft only', slug: 'draft-only', status: 'draft', content_mode: 'html', html_content: '<p>Not public</p>' });
  const impact = await previewPublicationImpact('org', 'site', 'main');
  expect(impact).toMatchObject({ total: 1, removed_pages: 1, changes: [{ id: 'home', action: 'removed', will_deploy: true }] });
  await store.updateDoc(`${paths.pages('org', 'site')}/home`, { status: 'published', date_updated: '2026-09-09T12:00:00.000Z' });
  expect(await previewPublicationImpact('org', 'site', 'main')).toMatchObject({ total: 0, metadata_only: 1 });
});

it('forwards the address of a page that is no longer published, until it is published again', async () => {
  const store = getStore(), notice = `${paths.pages('org', 'site')}/notice`;
  const publish = async (jobId: string) => {
    mocks.push.mockClear(); mocks.deployment = null; mocks.probe.mockResolvedValue(false);
    await store.setDoc(paths.deploy('org', 'site', jobId), { version_id: 'main', status: 'queued', environment: 'production', started_at: new Date().toISOString() });
    await executeCustomerPublication({ ...args, jobId });
    const frozen = JSON.parse(mocks.push.mock.calls[0][1].files['publication.json']);
    complete(); mocks.probe.mockResolvedValue(true);
    expect(await executeCustomerPublication({ ...args, jobId })).toBe('ran');
    return (frozen.redirects ?? []).map((rule: any) => [rule.from_path, rule.to_path, rule.status_code]);
  };
  await store.setDoc(notice, { title: 'Notice', slug: 'notice', content_mode: 'html', html_content: '<p>Short lived</p>', status: 'published' });
  expect(await publish('first')).toEqual([]);
  await store.updateDoc(notice, { status: 'draft' });
  const forwards = [['/notice/', '/', 302], ['/notice/index.md', '/', 302]];
  expect(await publish('second')).toEqual(forwards);
  expect(await publish('third')).toEqual(forwards);
  await store.updateDoc(notice, { status: 'published' });
  expect(await publish('fourth')).toEqual([]);
});

it('does not treat a failed candidate as the verified comparison baseline', async () => {
  await executeCustomerPublication(args);
  const store = getStore(), job = await store.getDoc<any>(jobPath);
  await store.setDoc(`${paths.site('org', 'site')}/publishing_targets/main`, { last_publication: job.git_publication });
  await store.updateDoc(jobPath, { status: 'failed' });
  expect(await previewPublicationImpact('org', 'site', 'main')).toMatchObject({ comparison: 'baseline_unavailable' });
});

it('keeps the public link hidden until this deployment has refreshed its own hostname cache', async () => {
  await executeCustomerPublication(args); complete(); mocks.probe.mockResolvedValue(true);
  const provider = mocks.cloudflare.getMockImplementation()!;
  mocks.cloudflare.mockImplementation(async (route, options) => {
    if (route.endsWith('/purge_cache')) throw new ProviderError('Cloudflare', 429);
    return provider(route, options);
  });
  expect(await executeCustomerPublication(args)).toBe('waiting');
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ phase: 'waiting for Cloudflare cache refresh' });
  expect((await getStore().getDoc<any>(jobPath)).deploy_url).toBeUndefined();
  mocks.cloudflare.mockImplementation(provider);
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'succeeded', git_publication: { cache_purged_deployment: 'deployment' } });
  expect(mocks.cloudflare).toHaveBeenCalledWith('/zones/zone/purge_cache', { method: 'POST', body: { hosts: ['www.example.com'] } });
});

it('never accepts a successful deployment of another commit or a failed customer build', async () => {
  await executeCustomerPublication(args); complete();
  mocks.deployment.deployment_trigger.metadata.commit_hash = 'c'.repeat(40);
  expect(await executeCustomerPublication(args)).toBe('waiting');
  expect(mocks.probe).not.toHaveBeenCalled();
  mocks.deployment.deployment_trigger.metadata.commit_hash = 'b'.repeat(40);
  mocks.deployment.latest_stage.status = 'failure';
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'failed', error: expect.stringContaining('Cloudflare build failed') });
});

it('reports the failing provider, stage and safe error codes without provider payloads', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  await executeCustomerPublication(args);
  mocks.cloudflare.mockRejectedValue(new ProviderError('Cloudflare', 403, [10000]));
  await executeCustomerPublication(args);
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'failed',
    error: expect.stringContaining('Cloudflare returned HTTP 403 (code 10000)'),
    failure: { stage: 'building on Cloudflare', code: 'provider_request_failed', provider: 'Cloudflare', http_status: 403, provider_codes: [10000] } });
  expect(log).toHaveBeenCalledWith(expect.stringContaining('customer_publication_failed'));
});

it('does not treat main plus staging as authorization to publish the live branch', async () => {
  expect(await executeCustomerPublication({ ...args, environment: 'staging' })).toBe('ran');
  expect(mocks.push).not.toHaveBeenCalled();
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'failed', error: expect.stringContaining('Select a site version') });
});

it('replaces main with future origins before DNS approval without creating a preview branch', async () => {
  const active = { website_host: 'old.example.com', media_host: null, media_path_prefix: '' };
  await getStore().updateDoc(siteDomainConfigPath('org', 'site'), { active });
  await prepareFromCurrentPublication();
  await executeCustomerPublication(args);
  const candidateBranch = mocks.push.mock.calls[0][1].branch;
  expect(candidateBranch).toBe('main');
  complete(candidateBranch); mocks.probe.mockResolvedValue(true);
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(mocks.push).toHaveBeenCalledTimes(1);
  expect((await getSiteDomains('org', 'site')).active).toEqual(active);
  expect((await getSiteDomains('org', 'site')).published).toMatchObject({ hosts: { website_host: 'www.example.com' } });
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ phase: 'awaiting domain cutover approval' });
  await getStore().updateDoc(jobPath, { started_at: '2020-01-01T00:00:00Z' });
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'running', phase: 'awaiting domain cutover approval' });
  expect(mocks.cloudflare.mock.calls.some(([, options]) => options?.method === 'PATCH' && options?.body?.type === 'CNAME')).toBe(false);
});

it('resolves the selected version without writing main and handles provider retries without another Git push', async () => {
  await getStore().setDoc(paths.version('org', 'site', 'design'), { kind: 'branch', base_version_id: 'main' });
  await getStore().setDoc(`${paths.pages('org', 'site', 'design')}/home`, { title: 'Design', slug: '', content_mode: 'html', html_content: '<h1>Design version</h1>', status: 'published' });
  const { getOrganizationDomains, saveOrganizationDomains } = await import('../../lib/publishing/domain-config');
  const organization = await getOrganizationDomains('org');
  await saveOrganizationDomains('org', { revision: organization.revision, sites_domain: 'sites.example.com', media_host: 'media.example.net', dns_mode: 'external' });
  const branchArgs = { ...args, versionId: 'design' };
  expect(await executeCustomerPublication(branchArgs)).toBe('waiting');
  const request = mocks.push.mock.calls[0][1];
  expect(request.branch).toBe(SITE_PREVIEW_BRANCH);
  expect((await getStore().getDoc<any>(jobPath)).git_publication.website_host).toMatch(/\.sites\.example\.com$/);
  expect((await getStore().getDoc<any>(jobPath)).git_publication.website_host).not.toContain('media.example.net');
  const frozen = JSON.parse(request.files['publication.json']);
  expect(frozen.pages[0].html_content).toContain('Design version');
  expect(frozen.settings.sitewide_noindex).toBe(true);
  expect(await executeCustomerPublication(branchArgs)).toBe('waiting');
  expect(mocks.push).toHaveBeenCalledTimes(1);
  expect((await getStore().getDoc<any>(paths.version('org', 'site', 'main'))).last_deployed_at).toBeUndefined();
  await getStore().updateDoc(jobPath, { version_id: 'design' });
  complete(SITE_PREVIEW_BRANCH); mocks.probe.mockResolvedValue(true);
  await executeCustomerPublication(branchArgs);
  expect(await previewPublicationImpact('org', 'site', 'design')).toMatchObject({ comparison: 'verified_snapshot', total: 0 });
  await getStore().updateDoc(`${paths.pages('org', 'site')}/home`, { html_content: '<p>Main change hidden by branch override</p>' });
  expect(await previewPublicationImpact('org', 'site', 'design')).toMatchObject({ total: 0 });
  await getStore().setDoc(paths.partial('org', 'site', 'header', 'main'), { name: 'header', kind: 'header', content_mode: 'html', html_content: '<nav>Inherited</nav>', status: 'published' });
  expect(await previewPublicationImpact('org', 'site', 'design')).toMatchObject({ total: 1, classification: 'site_wide', changes: [{ kind: 'partial', id: 'header' }] });
});

async function longVersion(id: string) {
  await getStore().setDoc(paths.version('org', 'site', id), { kind: 'branch', base_version_id: 'main' });
  await getStore().setDoc(`${paths.pages('org', 'site', id)}/home`, { title: 'Version', slug: '', content_mode: 'html', html_content: '<h1>Version</h1>', status: 'published' });
  const { getOrganizationDomains, saveOrganizationDomains } = await import('../../lib/publishing/domain-config');
  const organization = await getOrganizationDomains('org');
  await saveOrganizationDomains('org', { revision: organization.revision, sites_domain: 'sites.example.com', media_host: 'media.example.net', dns_mode: 'external' });
  await getStore().updateDoc(jobPath, { version_id: id });
  return { ...args, versionId: id };
}

it('serves different CMS versions at the same static preview address and clears the previous version’s link', async () => {
  const store = getStore();
  const firstVersion = 'seo-sharing-render-refresh-2026-11-04';
  const secondVersion = 'seo-sharing-render-refresh-2026-12-01';
  const first = await longVersion(firstVersion);
  const initial = await store.getDoc<any>(jobPath);
  await store.setDoc(paths.version('org', 'site', secondVersion), { kind: 'branch', base_version_id: 'main' });
  const second = { ...first, jobId: 'second-preview', versionId: secondVersion };
  const secondPath = paths.deploy('org', 'site', second.jobId);
  await store.setDoc(secondPath, { ...initial, id: second.jobId, version_id: secondVersion });
  expect(await executeCustomerPublication(first)).toBe('waiting');
  expect(await executeCustomerPublication(second)).toBe('deferred');
  expect(mocks.push.mock.calls[0][1].branch).toBe(SITE_PREVIEW_BRANCH);
  complete(SITE_PREVIEW_BRANCH); mocks.probe.mockResolvedValue(true);
  expect(await executeCustomerPublication(first)).toBe('ran');
  const firstAddress = (await store.getDoc<any>(paths.version('org', 'site', firstVersion))).deploy_url;
  expect(firstAddress).toMatch(/^https:\/\/preview-site-/);
  mocks.deployment = null;
  expect(await executeCustomerPublication(second)).toBe('waiting');
  expect(mocks.push.mock.calls[1][1].branch).toBe(SITE_PREVIEW_BRANCH);
  complete(SITE_PREVIEW_BRANCH);
  expect(await executeCustomerPublication(second)).toBe('ran');
  expect(await store.getDoc<any>(paths.version('org', 'site', firstVersion))).toMatchObject({ deploy_url: null });
  expect(await store.getDoc<any>(paths.version('org', 'site', secondVersion))).toMatchObject({ deploy_url: firstAddress });
  expect(await store.getDoc<any>(paths.version('org', 'site', 'main'))).not.toHaveProperty('last_deployed_at');
});

it.each([false, true])('keeps live redirect hosts out of a Version publication, including a resumed checkpoint (%s)', async staleCheckpoint => {
  const versionArgs = await longVersion('isolated-verification');
  const store = getStore();
  const domains = await getSiteDomains('org', 'site');
  await store.updateDoc(siteDomainConfigPath('org', 'site'), {
    desired: { ...domains.desired, redirect_hosts: ['www.future.example.com'] },
    active: { ...domains.active, redirect_hosts: ['www.future.example.com'] },
  });
  expect(await executeCustomerPublication(versionArgs)).toBe('waiting');
  const frozen = await store.getDoc<any>(jobPath);
  expect(frozen.git_publication.redirect_hosts ?? []).toEqual([]);
  if (staleCheckpoint) await store.updateDoc(jobPath, {
    git_publication: { ...frozen.git_publication, redirect_hosts: ['www.future.example.com'],
      redirect_preparations: [{ hostname: 'www.future.example.com' }] },
    redirect_checks: [{ host: 'www.future.example.com', ok: false, status: 301 }],
    verification_message: 'The live host does not redirect to the Version address.',
  });
  complete(mocks.push.mock.calls[0][1].branch);
  mocks.probe.mockResolvedValue(true);
  redirectProbe.mockResolvedValue({ ok: false, status: 301, location: 'https://future.example.com/' });
  expect(await executeCustomerPublication(versionArgs)).toBe('ran');
  const finished = await store.getDoc<any>(jobPath);
  expect(finished.status).toBe('succeeded');
  expect(finished.git_publication.redirect_hosts ?? []).toEqual([]);
  expect(finished.redirect_checks ?? []).toEqual([]);
  expect(redirectProbe).not.toHaveBeenCalled();
  expect(mocks.cloudflare.mock.calls.some(([route, options]) =>
    String(route).includes('name=www.future.example.com') || options?.body?.name === 'www.future.example.com')).toBe(false);
  expect((await getSiteDomains('org', 'site')).desired.redirect_hosts).toEqual(['www.future.example.com']);
});

it('stops with a clear error when an activated test address does not serve a build its branch alias serves', async () => {
  const versionArgs = await longVersion('seo-sharing-render-refresh-2026-11-04');
  expect(await executeCustomerPublication(versionArgs)).toBe('waiting');
  const branch = SITE_PREVIEW_BRANCH;
  complete(branch);
  mocks.deployment.aliases = [`https://${branch}.${project}.pages.dev`];
  // The build answers on Cloudflare's addresses; the test address does not.
  mocks.probe.mockImplementation(async origin => origin.includes('.pages.dev'));
  expect(await executeCustomerPublication(versionArgs)).toBe('waiting');
  const waiting = await getStore().getDoc<any>(jobPath);
  expect(waiting.status).toBe('running');
  expect(waiting.git_publication.deployment_receipt.aliases).toEqual([`https://${branch}.${project}.pages.dev`]);
  await getStore().updateDoc(jobPath, { git_publication: { ...waiting.git_publication, candidate_prepared_at: new Date(Date.now() - 11 * 60_000).toISOString() } });
  await executeCustomerPublication(versionArgs);
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'failed', failure: { code: 'test_address_unreachable' },
    error: expect.stringContaining(`answers at https://${branch}.${project}.pages.dev`) });
});

it('a domain-only preparation reuses the public snapshot and does not publish later saved content', async () => {
  await getStore().updateDoc(`${paths.pages('org', 'site')}/home`, { html_content: '<h1>Public</h1><a href="https://www.example.com/about?from=home#team">About</a>', canonical_url: 'https://www.example.com/' });
  // The link's target exists: the pre-build gate refuses a link to a missing page, as the build would.
  await getStore().setDoc(`${paths.pages('org', 'site')}/about`, { title: 'About', slug: 'about', content_mode: 'html', html_content: '<h1 id="team">About</h1>', status: 'published' });
  await executeCustomerPublication(args); complete(); mocks.probe.mockResolvedValue(true);
  await executeCustomerPublication(args);
  const previous = (await getStore().getDoc<any>(`${paths.site('org', 'site')}/publishing_targets/main`)).last_publication;
  expect(previous.snapshot_job_id).toBe('job');
  await getStore().updateDoc(`${paths.pages('org', 'site')}/home`, { html_content: '<h1>Unpublished edit</h1>' });
  const domains = await getSiteDomains('org', 'site');
  const next = await saveSiteDomains('org', 'site', { revision: domains.revision, website_host: 'new.example.com', dns_mode: 'external' });
  vi.stubEnv('TYPEROLL_SOURCE_SHA', 'c'.repeat(40));
  const nextArgs = { ...args, jobId: 'domain-job' };
  await getStore().setDoc(paths.deploy('org', 'site', nextArgs.jobId), { status: 'queued', publication_intent: 'domain_prepare', domain_revision: next.revision, source_publication: previous });
  mocks.deployment = null;
  expect(await executeCustomerPublication(nextArgs)).toBe('waiting');
  const source = resolvePublicationReferences(JSON.parse(mocks.push.mock.calls.at(-1)![1].files['publication.json']));
  expect(source.core_commit).toBe('c'.repeat(40));
  expect(source.pages.find((page: any) => page.id === 'home').html_content).toContain('https://new.example.com/about?from=home#team');
  expect(source.pages.find((page: any) => page.id === 'home').canonical_url).toBe('https://new.example.com/');
  expect(JSON.stringify(source)).not.toContain('Unpublished edit');
  expect((await getStore().getDoc<any>(paths.site('org', 'site'))).domain).toBe('www.example.com');
  // It keeps the prior source fingerprint with only its addresses replaced, so the next impact has a baseline.
  const origins = source.source_impact_snapshot.entries.find((entry: any) => entry.id === 'impact_origins');
  expect(origins).toBeDefined();
  expect((await getStore().getDoc<any>(paths.deploy('org', 'site', 'domain-job'))).build_impact).toMatchObject({ comparison: 'verified_snapshot', changes_known: true, total: 1,
    changes: [{ kind: 'configuration', id: 'impact_origins', action: 'changed' }] });
});


it('ends an observation whose switched website record stayed DNS only with the Bulk Redirect code, facts and a verification retry', async () => {
  const issue = { code: 'bulk_redirect_record_not_proxied', host: 'shop.example.org', zone: 'example.org', records: [{ type: 'CNAME', content: `${project}.pages.dev`, proxied: false }], count: 335, dns_mode: 'external',
    message: '335 static redirects of shop.example.org are Cloudflare Bulk Redirects, which act only on proxied traffic.', next_step: 'Turn on the Cloudflare proxy (orange cloud).', retry_after_fix: true };
  await getStore().updateDoc(jobPath, { started_at: new Date(Date.now() - 46 * 60_000).toISOString(),
    bulk_redirect_record: { host: 'shop.example.org', zone: 'example.org', status: 'proxied_at_cutover', records: [], count: 335, dns_mode: 'external', issue } });
  expect(await executeCustomerPublication(args)).toBe('ran');
  const job = await getStore().getDoc<any>(jobPath);
  expect(job).toMatchObject({ status: 'failed', failure: { code: 'bulk_redirect_record_not_proxied', next_step: issue.next_step, retry_after_fix: true,
    details: { host: 'shop.example.org', zone: 'example.org', count: 335, dns_mode: 'external', records: issue.records } } });
  expect(job.error).toContain('act only on proxied traffic');
  expect(job.failure.message).toBe(job.error);
});

it('terminates expired provider observation instead of leaving a job running after queue exhaustion', async () => {
  await getStore().updateDoc(jobPath, { started_at: new Date(Date.now() - 46 * 60_000).toISOString() });
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(mocks.push).not.toHaveBeenCalled();
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'failed', failure: { code: 'publication_observation_timeout' } });
});

it('keeps waiting for a static verification step that is still queued at the provider instead of timing out observation', async () => {
  const build = 'd'.repeat(64), verification = 'e'.repeat(64), now = Date.now();
  await getStore().updateDoc(jobPath, { status: 'running', phase: 'verifying static output on the organization build engine', started_at: new Date(now - 2 * 60 * 60_000).toISOString(), git_publication: { build_task_key: build, verification_task_key: verification } });
  await getStore().setDoc(`organizations/org/build_tasks/${build}`, { status: 'completed', created_at: now - 2 * 60 * 60_000, completed_at: now - 70 * 60_000, deadline: now - 60 * 60_000 });
  // Queued for 50 minutes behind other builds in the provider account; its own working time has not started.
  await getStore().setDoc(`organizations/org/build_tasks/${verification}`, { status: 'queued', attempt: 0, lease_until: 0, created_at: now - 50 * 60_000, queued_at: now - 50 * 60_000, deadline: now - 5 * 60_000,
    identity: { org_id: 'org', site_id: 'site', job_id: 'job', version_id: 'main' } });
  await getStore().setDoc(`organizations/org/build_inputs/${verification}`, { kind: 'static_verification', provider: 'cloudflare', provider_status: 'queued', source_key: 'source', storage_account_id: 'a'.repeat(32) });
  mocks.built.mockResolvedValue(null);
  expect(await executeCustomerPublication(args)).toBe('waiting');
  expect(mocks.built).toHaveBeenCalledWith('org', verification);
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'running',
    phase: 'waiting for Cloudflare to start the verification build (queued 50 min; Cloudflare starts it when this account has build capacity)',
    build_wait: { key: verification, resume_phase: 'verifying static output on the organization build engine' } });
});

it('preserves the build failure after long media preparation instead of reporting a verification timeout', async () => {
  const key = 'd'.repeat(64);
  await getStore().updateDoc(jobPath, { started_at: new Date(Date.now() - 70 * 60_000).toISOString(), git_publication: { build_task_key: key } });
  await getStore().setDoc(`organizations/org/build_tasks/${key}`, { status: 'failed', error_code: 'artifact_static_output_size_limit', deadline: Date.now() + 3600000 });
  mocks.built.mockRejectedValueOnce(new ConnectionError('The finished site exceeds the publication limit.', 413, 'artifact_static_output_size_limit'));
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(mocks.built).toHaveBeenCalledWith('org', key);
  expect(mocks.push).not.toHaveBeenCalled();
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'failed', failure: { code: 'artifact_static_output_size_limit' } });
});

it('names the picture that stopped the build, what uses it and what to do', async () => {
  const { saveSnapshot } = await import('../../lib/publishing/publication-snapshot');
  const key = 'e'.repeat(64), url = 'https://media.example.net/logo.png', diagnostic = { cause: 'Error: PNG animation could not be verified · step=inspect_image media="logo" file="/logo.png" object="logo.png" attempts=1', lines: [] };
  const reference = await saveSnapshot(args, { pages: [{ id: 'home', title: 'Home', html_content: `<img src="${url}">` }], media_manifest: { entries: [{ id: 'logo', sha256: 'a'.repeat(64), cdn_url: url, public_path: '/logo.png' }] } });
  await getStore().updateDoc(jobPath, { git_publication: { build_task_key: key, ...reference } });
  await getStore().setDoc(`organizations/org/build_tasks/${key}`, { status: 'failed', error_code: 'media_build_process_exit_1', error_detail: diagnostic, deadline: Date.now() + 3600000 });
  mocks.built.mockRejectedValueOnce(new ConnectionError('PNG animation could not be verified.', 502, 'media_build_process_exit_1', { build_diagnostic: diagnostic }));
  expect(await executeCustomerPublication(args)).toBe('ran');
  const job = await getStore().getDoc<any>(jobPath);
  expect(job).toMatchObject({ status: 'failed', failure: { code: 'media_unreadable', diagnostic, unreadable_media_total: 1, unreadable_media: [{ media_id: 'logo', filename: 'logo.png', used_by: [{ kind: 'page', id: 'home', title: 'Home' }] }] } });
  expect(job.error).toBe('The site was not published: the picture logo.png, used in “Home”, cannot be read. Its file is probably damaged or incomplete. Upload the picture again or choose another one, save, and publish again. The live site has not changed.');
});

it('keeps the cause a failed build step printed on the failed job', async () => {
  const key = 'd'.repeat(64), diagnostic = { cause: 'Error: Invalid media completion receipt', lines: ['Error: Invalid media completion receipt', '    at prepareEntry (file:///work/scripts/media.mjs:141:120)'] };
  await getStore().updateDoc(jobPath, { git_publication: { build_task_key: key } });
  await getStore().setDoc(`organizations/org/build_tasks/${key}`, { status: 'failed', error_code: 'media_build_process_exit_1', error_detail: diagnostic, deadline: Date.now() + 3600000 });
  mocks.built.mockRejectedValueOnce(new ConnectionError('The build failed while preparing images and files: the step exited with code 1. Cause: Error: Invalid media completion receipt.', 502, 'media_build_process_exit_1', { build_diagnostic: diagnostic }));
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'failed', error: expect.stringContaining('Cause: Error: Invalid media completion receipt.'),
    failure: { code: 'media_build_process_exit_1', diagnostic } });
});

it('publishes ordinary edits to main when datastore map ordering changes but hosts do not', async () => {
  await getStore().updateDoc(siteDomainConfigPath('org', 'site'), {
    active: { media_path_prefix: '', media_host: null, website_host: 'www.example.com' },
  });
  await executeCustomerPublication(args);
  expect(mocks.push.mock.calls[0][1].branch).toBe('main');
  expect((await getStore().getDoc<any>(jobPath)).git_publication.release_branch).toBeUndefined();
});

it('rejects legacy preview preparations without promoting or rebuilding them', async () => {
  await executeCustomerPublication(args);
  const store = getStore(), original = await store.getDoc<any>(jobPath);
  await store.updateDoc(jobPath, { git_publication: { ...original.git_publication, release_branch: 'main', branch: 'version-domain-legacy' } });
  mocks.push.mockClear();
  await executeCustomerPublication(args);
  expect(await store.getDoc(jobPath)).toMatchObject({ status: 'failed', failure: { code: 'domain_republication_required' } });
  expect(mocks.push).not.toHaveBeenCalled();
});

it('switches DNS for the same main artifact without a second push, build or upload', async () => {
  const store = getStore();
  await prepareFromCurrentPublication();
  const provider = mocks.cloudflare.getMockImplementation()!;
  mocks.cloudflare.mockImplementation(async (route, options) => {
    if (route === `/accounts/${'a'.repeat(32)}/pages/projects/${project}`) return { name: project, production_branch: 'main' };
    return provider(route, options);
  });
  await store.setDoc('organizations/org/publishing_private/build_engine', { status: 'ready', static_verification: true, node_version: BUILD_RUNTIME, revision: 'engine-1', account_id: 'a'.repeat(32) });
  await store.updateDoc(siteDomainConfigPath('org', 'site'), { active: { website_host: 'old.example.com', media_host: null, media_path_prefix: '' } });
  mocks.enqueue.mockResolvedValue({ key: 'same-task' }); mocks.built.mockResolvedValue(null);
  mocks.verify.mockResolvedValue(true); mocks.probe.mockResolvedValue(true);
  await executeCustomerPublication(args);
  const frozen = (await store.getDoc<any>(jobPath)).git_publication;
  complete(frozen.branch);
  const preview = mocks.deployment; mocks.deployment = null;
  mocks.built.mockResolvedValue({ task: {}, files: {}, direct: { format: 1, controls: {} } });
  mocks.direct.mockImplementation(async (_client, target) => {
    const deployment = { ...preview, id: target.branch === 'main' ? 'promoted' : 'deployment', environment: target.branch === 'main' ? 'production' : 'preview', deployment_trigger: { metadata: { commit_hash: target.commit, branch: target.branch } } };
    mocks.deployment = deployment; return deployment;
  });
  await executeCustomerPublication(args);
  expect((await store.getDoc<any>(jobPath)).phase).toBe('awaiting domain cutover approval');
  const domains = await getSiteDomains('org', 'site');
  await store.updateDoc(siteDomainConfigPath('org', 'site'), { cutover_approved_revision: domains.revision, approved_preparation: domains.preparation });
  await executeCustomerPublication(args);
  expect((await store.getDoc<any>(jobPath)).git_publication.build_task_key).toBe('same-task');
  mocks.deployment = null;
  await executeCustomerPublication(args);
  expect(mocks.enqueue).toHaveBeenCalledTimes(1);
  expect(mocks.direct).toHaveBeenCalledTimes(1);
  expect(mocks.push).toHaveBeenCalledTimes(1);
  expect((await store.getDoc<any>(jobPath)).status).toBe('succeeded');
});

it('freezes the Hosting Group and hosting account independently from the organization connection', async () => {
  const { saveHostingGroup } = await import('../../lib/publishing/hosting-groups');
  const group = await saveHostingGroup('org', { name: 'Second account', sites_domain: 'sites2.example.com', dns_mode: 'automatic' });
  await getStore().updateDoc(paths.site('org', 'site'), { hosting_group_id: group.id });
  await getStore().setDoc(connectionPath('org', 'cloudflare', group.id), { status: 'connected', revision: 'group-cf', cloudflare: { account_id: 'e'.repeat(32), bucket: '' } });
  await executeCustomerPublication(args);
  const job = await getStore().getDoc<any>(jobPath);
  expect(job.git_publication).toMatchObject({ hosting_group_id: group.id, hosting_group_revision: group.revision, account_id: 'e'.repeat(32), commit: 'b'.repeat(40) });
  expect(mocks.cloudflare.mock.calls.some(([route]) => route.startsWith('/accounts/' + 'e'.repeat(32) + '/pages/'))).toBe(true);
  await getStore().updateDoc(paths.site('org', 'site'), { hosting_group_id: 'default' });
  mocks.push.mockClear();
  await executeCustomerPublication(args);
  expect(mocks.push).not.toHaveBeenCalled();
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'failed', error: expect.stringContaining('settings changed') });
});

it.each([400, 403, 429, 503])('preserves Cloudflare project creation diagnostics for HTTP %s without misclassifying every failure as Git access', async status => {
  const provider = mocks.cloudflare.getMockImplementation()!;
  mocks.cloudflare.mockImplementation(async (route, options) => {
    if (route.endsWith(`/pages/projects/${project}`) && !options?.method) return null;
    if (route.endsWith('/pages/projects') && options?.method === 'POST') throw new ProviderError('Cloudflare', status, [8000001]);
    return provider(route, options);
  });
  await executeCustomerPublication(args);
  if (status === 429 || status >= 500) {
    expect(await getStore().getDoc(jobPath)).toMatchObject({ status: 'running', coordinator_retries: 1 });
    for (let attempt = 0; attempt < 5; attempt++) await executeCustomerPublication(args);
  }
  const failed = await getStore().getDoc<any>(jobPath);
  expect(failed).toMatchObject({ status: 'failed', failure: {
    provider: 'Cloudflare', http_status: status, provider_codes: [8000001],
    hosting_group_id: 'default', hosting_account_id: 'a'.repeat(32), project,
  } });
  expect(failed.error).toContain(`HTTP ${status}`);
  expect(failed.error).toContain('8000001');
  if (status === 400) expect(failed.error).toContain('Connect to Git');
  else expect(failed.error).not.toContain('Connect to Git');
  if (status === 403) expect(failed.error).toContain('Pages Edit');
  if (status === 429) expect(failed.error).toContain('rate limit');
  expect(failed.deploy_url).toBeUndefined();
  expect(mocks.push).not.toHaveBeenCalled();
});

it('identifies missing Git installation in an extra hosting account without asking to reconnect organization OAuth', async () => {
  const { saveHostingGroup } = await import('../../lib/publishing/hosting-groups');
  const group = await saveHostingGroup('org', { name: 'Second account', sites_domain: 'sites2.example.com', dns_mode: 'automatic' });
  await getStore().updateDoc(paths.site('org', 'site'), { hosting_group_id: group.id });
  await getStore().setDoc(connectionPath('org', 'cloudflare', group.id), { status: 'connected', revision: 'group-cf', cloudflare: { account_id: 'e'.repeat(32), bucket: '' } });
  const provider = mocks.cloudflare.getMockImplementation()!;
  mocks.cloudflare.mockImplementation(async (route, options) => {
    if (route.endsWith(`/pages/projects/${project}`) && !options?.method) return null;
    if (route.endsWith('/pages/projects') && options?.method === 'POST') throw new ProviderError('Cloudflare', 401, [8000011]);
    return provider(route, options);
  });
  await executeCustomerPublication(args);
  const failed = await getStore().getDoc<any>(jobPath);
  expect(failed).toMatchObject({ status: 'failed', failure: { hosting_group_id: group.id, hosting_account_id: 'e'.repeat(32), http_status: 401, provider_codes: [8000011] } });
  expect(failed.error).toContain('Git installation is missing');
  expect(failed.error).toContain('Connect to Git');
  expect(failed.error).not.toContain('renew authorization');
  expect(failed.deploy_url).toBeUndefined();
});

it.each(['cloudflare', 'github'] as const)('uses the %s engine and blocks the live link until actual static files are verified', async providerName => {
  let clock = 0;
  const timings: Array<Record<string, any>> = [];
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  vi.spyOn(console, 'info').mockImplementation(value => {
    const report = JSON.parse(String(value));
    if (report.event === 'publication_coordinator_timing') timings.push(report);
  });
  const source = mocks.source.getMockImplementation()!;
  mocks.source.mockImplementation(async (...values) => { clock += 19; return source(...values); });
  fonts.freeze.mockImplementation(async () => { clock += 11; return { plan: fontPlan, theme_fonts: null }; });
  mocks.push.mockImplementation(async () => { clock += 31; return { commit: 'b'.repeat(40), changed: true }; });
  await getStore().setDoc('organizations/org/publishing/build_selection', { provider: providerName, revision: 'selection' });
  await getStore().setDoc(`organizations/org/publishing_private/${providerName === 'github' ? 'github_build_engine' : 'build_engine'}`, { status: 'ready', static_verification: true, node_version: BUILD_RUNTIME, provider: providerName, revision: 'engine-1', account_id: 'a'.repeat(32) });
  const provider = mocks.cloudflare.getMockImplementation()!;
  mocks.cloudflare.mockImplementation(async (route, options) => {
    if (route === `/accounts/${'a'.repeat(32)}/pages/projects/${project}`) return { name: project, production_branch: 'main' };
    return provider(route, options);
  });
  mocks.enqueue.mockImplementation(async () => { clock += 43; return { key: 'task' }; }); mocks.built.mockResolvedValue(null);
  expect(await executeCustomerPublication(args)).toBe('waiting');
  // Only a Cloudflare engine's runner is started while Git publishes, once, from the source freeze.
  // The Site lets the prewarm leave a publication a ready local build agent will build alone.
  expect(mocks.prewarm.mock.calls).toEqual(providerName === 'cloudflare' ? [['org', expect.objectContaining({ revision: 'engine-1', status: 'ready' }), 'site']] : []);
  expect(mocks.enqueue).toHaveBeenCalledWith(expect.objectContaining({ revision: 'engine-1' }), expect.objectContaining({ org_id: 'org', site_id: 'site', version_id: 'main', branch: 'main', commit: 'b'.repeat(40) }), expect.any(Object), 'publication', { requeueFailed: false });
  expect(mocks.direct).not.toHaveBeenCalled();
  const frozen = timings.find(report => report.steps.font_prepare);
  expect(frozen).toMatchObject({ total_ms: 11, measured_ms: 11, unattributed_ms: 0,
    steps: { source_resolve: { count: 1 }, runtime_resolve: { count: 1 }, source_project: { count: 1 },
      derivation_run: { count: 1 }, extension_markup: { count: 1 }, media_manifest: { count: 1 },
      font_prepare: { count: 1, ms: 11, errors: 0 }, renderer_freeze: { count: 1 }, snapshot_save: { count: 1 },
      checkpoint_save: { count: 1 }, continuation_schedule: { count: 1 } } });
  expect(timings.find(report => report.steps.git_publish)).toMatchObject({ total_ms: 50, measured_ms: 50, unattributed_ms: 0,
    steps: { source_tree: { count: 1, ms: 19 }, git_publish: { count: 1, ms: 31, errors: 0 },
      github_auth: { count: 1 }, repository_prepare: { count: expect.any(Number) }, project_prepare: { count: 1 },
      checkpoint_save: { count: 1 }, continuation_schedule: { count: 1 } } });
  expect(timings.find(report => report.steps.build_enqueue)).toMatchObject({ total_ms: 62, measured_ms: 62, unattributed_ms: 0,
    // The build source is made while it is queued, so its time counts towards build_enqueue.
    steps: { snapshot_read: { count: 1 }, build_enqueue: { count: 1, ms: 62, errors: 0 },
      media_status: { count: 1 }, checkpoint_save: { count: 1 }, build_wait: { count: 1 } } });
  expect(mocks.push.mock.calls[0][1].files['publication.json']).not.toMatch(/invocation_id|publication_coordinator_timing|checkpoint_save/);
  await getStore().updateDoc(jobPath, { started_at: new Date(Date.now() - 2 * 60 * 60_000).toISOString() });
  await getStore().setDoc('organizations/org/build_tasks/task', { status: 'queued', deadline: Date.now() + 60_000, media_total: 1001, media_cursor: 750 });
  expect(await executeCustomerPublication(args)).toBe('waiting');
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'running', phase: 'preparing media: 750 of 1001 files ready; continuing automatically' });
  expect(mocks.direct).not.toHaveBeenCalled();
  await getStore().updateDoc('organizations/org/build_tasks/task', { status: 'completed', completed_at: Date.now(), media_cursor: 1001 });
  await getStore().updateDoc(`${paths.pages('org', 'site')}/home`, { html_content: 'New unsaved-to-Git version' });
  await getStore().updateDoc('organizations/org/publishing/build_selection', { provider: providerName === 'github' ? 'cloudflare' : 'github' });
  const renderReport = { format: 1, mode: 'partial', rendered: 1, reused: 49, total: 50, removed: 0, reason: 'unchanged_routes_reused' };
  mocks.built.mockResolvedValue({ task: { render_report: renderReport }, files: {}, direct: { format: 1, controls: {} } });
  complete(); const finished = mocks.deployment;
  // Disabled Pages Git integrations still emit a skipped deployment for this commit.
  mocks.deployment = { ...finished, id: 'skipped-git-build', is_skipped: true, latest_stage: { name: 'queued', status: 'idle' } };
  mocks.direct.mockImplementation(async () => { clock += 137; mocks.deployment = finished; return finished; });
  mocks.probe.mockResolvedValue(true); mocks.verify.mockResolvedValue(false);
  expect(await executeCustomerPublication(args)).toBe('waiting');
  // The first finalization cannot follow an accepted one: it creates the deployment without a history search.
  expect(mocks.direct).toHaveBeenCalledWith(mocks.cloudflare, expect.objectContaining({ account: 'a'.repeat(32), project, branch: 'main' }), { format: 1, controls: {} }, { recover: false });
  expect((await getStore().getDoc<any>(jobPath)).deploy_url).toBeUndefined();
  expect((await getStore().getDoc<any>(jobPath)).render_report).toEqual(renderReport);
  // The publication receipt's facts: the link check, the build's time and the file list summary of a first publication.
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ build_receipt_at: expect.any(String), link_check: { errors: 0, checked_at: expect.any(String) },
    published_files: { pages: 1, files: 1, bytes: 8, changes: null }, changed_pages: { compared: false, total: 0 } });
  mocks.verify.mockResolvedValue(true);
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'succeeded', execution_backend: providerName === 'github' ? 'organization_github' : 'organization_cloudflare' });
  expect(mocks.push).toHaveBeenCalledTimes(1); expect(mocks.enqueue).toHaveBeenCalledTimes(1); expect(mocks.direct).toHaveBeenCalledTimes(1);
  expect(mocks.push.mock.calls[0][1].files['publication.json']).not.toContain('New unsaved');
  const finalization = timings.find(report => report.steps.deployment_finalize);
  expect(finalization).toMatchObject({ job_id: args.jobId, total_ms: 137, measured_ms: 137, unattributed_ms: 0,
    steps: { deployment_finalize: { count: 1, ms: 137, max_ms: 137, errors: 0 }, static_verification_prepare: { count: 1 } } });
  expect(timings.at(-1)?.steps).toMatchObject({ finish_media_check: { count: 1 }, cleanup_retention: { count: 1 } });
  expect(JSON.stringify(timings)).not.toMatch(/example\.com|synthetic-reference|New unsaved|Frozen first version/);
});
it('records failed early Git publication timing without changing its failure or exposing provider detail', async () => {
  let clock = 0;
  const timings: Array<Record<string, any>> = [];
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  vi.spyOn(console, 'info').mockImplementation(value => {
    const report = JSON.parse(String(value));
    if (report.event === 'publication_coordinator_timing') timings.push(report);
  });
  const error = new ConnectionError('Synthetic private provider detail /customer-path', 503, 'source_push_failed');
  mocks.push.mockImplementation(async () => { clock += 23; throw error; });
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'failed', error: error.message,
    failure: { code: 'source_push_failed', stage: 'publishing to GitHub' } });
  expect(mocks.enqueue).not.toHaveBeenCalled();
  expect(mocks.direct).not.toHaveBeenCalled();
  expect(mocks.push).toHaveBeenCalledTimes(1);
  expect(timings.find(report => report.steps.git_publish)).toMatchObject({ job_id: args.jobId, total_ms: 23, measured_ms: 23,
    steps: { git_publish: { count: 1, ms: 23, max_ms: 23, errors: 1 } } });
  expect(JSON.stringify(timings)).not.toMatch(/Synthetic private|customer-path|Frozen first version|example\.com/);
});
it('refuses a whole-site artifact from an engine without direct uploads and uploads nothing', async () => {
  await getStore().setDoc('organizations/org/publishing_private/build_engine', { status: 'ready', static_verification: true, node_version: BUILD_RUNTIME, revision: 'engine-1', account_id: 'a'.repeat(32) });
  const provider = mocks.cloudflare.getMockImplementation()!;
  mocks.cloudflare.mockImplementation(async (route, options) => route === `/accounts/${'a'.repeat(32)}/pages/projects/${project}` ? { name: project, production_branch: 'main' } : provider(route, options));
  mocks.enqueue.mockResolvedValue({ key: 'task' }); mocks.built.mockResolvedValue(null);
  expect(await executeCustomerPublication(args)).toBe('waiting');
  await getStore().setDoc('organizations/org/build_tasks/task', { status: 'completed', completed_at: Date.now() });
  mocks.built.mockResolvedValue({ task: {}, files: { 'index.html': Buffer.from('whole site') }, direct: null });
  await executeCustomerPublication(args);
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'failed', failure: { code: 'build_engine_update_required' }, error: expect.stringContaining('Update the build engine') });
  expect(mocks.direct).not.toHaveBeenCalled();
});

it('logs what an unclassified error was, without secrets, when a publication stops with publication_internal_error', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  fonts.freeze.mockRejectedValue(new TypeError('Cannot read properties of undefined (reading \'family\') at https://fonts.example.invalid/css?key=do-not-log'));
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'failed' });
  const entry = logged.mock.calls.map(call => { try { return JSON.parse(String(call[0])); } catch { return null; } }).find(value => value?.event === 'customer_publication_failed');
  expect(entry).toMatchObject({ code: 'publication_internal_error', error_name: 'TypeError', error_message: expect.stringContaining("reading 'family'") });
  expect(entry.stack).toEqual(expect.any(String));
  expect(JSON.stringify(entry)).not.toContain('do-not-log');
  logged.mockRestore();
});

describe('keeping the organization build engine current', () => {
  const enginePath = 'organizations/org/publishing_private/build_engine';
  const outdated = { status: 'ready', static_verification: true, node_version: BUILD_RUNTIME, media_preparation: true, publication_validation: 1, provider: 'cloudflare', revision: 'engine-1', account_id: 'a'.repeat(32), engine_source_sha256: 'older-source' };
  const current = { ...outdated, revision: 'engine-2', engine_source_sha256: CLOUDFLARE_ENGINE_SOURCE };
  const procRefused = { cause: null, lines: ["bwrap: Can't mount proc on /newroot/proc: Operation not permitted"] };
  beforeEach(async () => {
    const provider = mocks.cloudflare.getMockImplementation()!;
    mocks.cloudflare.mockImplementation(async (route, options) => route === `/accounts/${'a'.repeat(32)}/pages/projects/${project}` ? { name: project, production_branch: 'main' } : provider(route, options));
    engineSetup.mockImplementation(async () => { await getStore().setDoc(enginePath, { ...current, status: 'qualifying', previous: outdated }); return {}; });
    mocks.enqueue.mockResolvedValue({ key: 'task' }); mocks.built.mockResolvedValue(null);
  });

  it('updates an outdated engine before the build and builds on the new revision', async () => {
    await getStore().setDoc('organizations/org/publishing/build_selection', { provider: 'cloudflare', revision: 'selection', auto_update: true });
    await getStore().setDoc(enginePath, outdated);
    expect(await executeCustomerPublication(args)).toBe('waiting');
    expect(mocks.enqueue).not.toHaveBeenCalled();
    // The due update changes the revision first, so no runner is started for the old one.
    expect(mocks.prewarm).not.toHaveBeenCalled();
    expect(engineSetup).toHaveBeenCalledWith('org', expect.objectContaining({ action: 'setup' }));
    expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'running', phase: 'updating the build engine', engine_update: { reason: 'update_available', state: 'started', from_revision: 'engine-1' } });
    await getStore().setDoc(enginePath, current);
    expect(await executeCustomerPublication(args)).toBe('waiting');
    expect(mocks.enqueue).toHaveBeenCalledWith(expect.objectContaining({ revision: 'engine-2' }), expect.anything(), expect.any(Object), 'publication', { requeueFailed: false });
    expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ git_publication: { build_engine_revision: 'engine-2', build_task_key: 'task' }, engine_update: { state: 'updated', to_revision: 'engine-2' } });
  });

  it('retries a build a current engine fixes once, on the updated engine, and reports a second failure', async () => {
    await getStore().setDoc('organizations/org/publishing/build_selection', { provider: 'cloudflare', revision: 'selection', auto_update: false });
    await getStore().setDoc(enginePath, outdated);
    expect(await executeCustomerPublication(args)).toBe('waiting');
    expect(mocks.enqueue).toHaveBeenCalledTimes(1);
    await getStore().updateDoc('organizations/org/publishing/build_selection', { auto_update: true });
    await getStore().setDoc('organizations/org/build_tasks/task', { status: 'failed', deadline: Date.now() + 60_000 });
    const failure = new ConnectionError('The build failed while installing the site’s build dependencies.', 502, 'dependencies_build_process_exit_1', { build_diagnostic: procRefused });
    mocks.built.mockRejectedValue(failure);
    expect(await executeCustomerPublication(args)).toBe('waiting');
    expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'running', git_publication: { build_task_key: null },
      engine_update: { reason: 'known_failure', failure_code: 'dependencies_build_process_exit_1' } });
    expect(await executeCustomerPublication(args)).toBe('waiting');
    expect(engineSetup).toHaveBeenCalledTimes(1);
    await getStore().setDoc(enginePath, current);
    mocks.built.mockResolvedValue(null);
    await getStore().setDoc('organizations/org/build_tasks/task', { status: 'queued', deadline: Date.now() + 60_000, lease_until: Date.now() + 60_000 });
    expect(await executeCustomerPublication(args)).toBe('waiting');
    expect(mocks.enqueue).toHaveBeenLastCalledWith(expect.objectContaining({ revision: 'engine-2' }), expect.anything(), expect.any(Object), 'publication', { requeueFailed: true });
    // The same failure on the updated engine is reported, not retried again.
    await getStore().setDoc('organizations/org/build_tasks/task', { status: 'failed', deadline: Date.now() + 60_000 });
    mocks.built.mockRejectedValue(failure);
    expect(await executeCustomerPublication(args)).toBe('ran');
    expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'failed', error: expect.stringContaining('installing the site’s build dependencies') });
    expect(mocks.enqueue).toHaveBeenCalledTimes(2);
  });

  it('refuses to build on an engine whose Node.js cannot build this Typeroll, instead of failing minutes into the build', async () => {
    await getStore().setDoc(enginePath, { ...current, node_version: '22.23.1' });
    expect(await executeCustomerPublication(args)).toBe('ran');
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'failed',
      error: expect.stringContaining(`The build engine runs Node.js 22.23.1; this Typeroll builds with Node.js ${BUILD_RUNTIME}.`) });
  });

  it('stops before building when a failed update restored an engine on an older Node.js', async () => {
    await getStore().setDoc('organizations/org/publishing/build_selection', { provider: 'cloudflare', revision: 'selection', auto_update: true });
    const legacy = { ...outdated, node_version: '22.23.1' };
    await getStore().setDoc(enginePath, legacy);
    expect(await executeCustomerPublication(args)).toBe('waiting');
    // The update failed its verification (transfer_timeout) and the previous engine was put back.
    await getStore().setDoc(enginePath, legacy);
    await getStore().updateDoc('organizations/org/publishing/build_engine', { issue: { code: 'build_engine_update_failed', message: 'The build engine update did not finish (Build verification failed during artifact (transfer_timeout)).' } });
    expect(await executeCustomerPublication(args)).toBe('ran');
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'failed', engine_update: { state: 'kept' },
      error: expect.stringContaining('transfer_timeout') });
  });

  it('reports a known failure as before when automatic updates are off', async () => {
    await getStore().setDoc(enginePath, outdated);
    expect(await executeCustomerPublication(args)).toBe('waiting');
    await getStore().setDoc('organizations/org/build_tasks/task', { status: 'failed', deadline: Date.now() + 60_000 });
    mocks.built.mockRejectedValue(new ConnectionError('Update the build engine.', 502, 'dependencies_build_process_exit_1', { build_diagnostic: procRefused }));
    expect(await executeCustomerPublication(args)).toBe('ran');
    expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'failed' });
    expect(engineSetup).not.toHaveBeenCalled();
  });
});

it('does not fall back to per-site Git builds when shared engine setup is unfinished', async () => {
  await getStore().setDoc('organizations/org/publishing_private/build_engine', { status: 'qualifying', revision: 'engine-1' });
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'failed', error: expect.stringContaining('Finish shared build setup') });
  expect(mocks.push).not.toHaveBeenCalled();
});

it('keeps the candidate and existing traffic when the provider cannot prevalidate several records', async () => {
  const active = { website_host: 'old.example.com', media_host: null, media_path_prefix: '' };
  await getStore().updateDoc(siteDomainConfigPath('org', 'site'), { active });
  await prepareFromCurrentPublication();
  await executeCustomerPublication(args);
  complete(mocks.push.mock.calls[0][1].branch); mocks.probe.mockResolvedValue(true);
  const provider = mocks.cloudflare.getMockImplementation()!;
  mocks.cloudflare.mockImplementation(async (route, options) => {
    if (route.includes('/domains/')) return { status: 'pending', validation_data: { method: 'http' }, verification_data: { error_message: 'CNAME record not set' } };
    if (route.includes('/dns_records')) return [{ id: 'existing', type: 'A', name: 'www.example.com', content: '192.0.2.10' }, { id: 'second', type: 'A', name: 'www.example.com', content: '192.0.2.11' }];
    return provider(route, options);
  });
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(await getStore().getDoc(jobPath)).toMatchObject({ status: 'running', phase: 'awaiting domain cutover approval' });
  expect((await getSiteDomains('org', 'site')).state).toBe('preparing');
  expect(await getSiteDomains('org', 'site')).toMatchObject({ active, candidate: { commit: 'b'.repeat(40) }, preparation: { validation_blocker: { code: 'domain_prevalidation_unavailable', resolution: 'external_dns_change' } } });
  expect(mocks.cloudflare.mock.calls.some(([, options]) => options?.method === 'PATCH' && options?.body?.type === 'CNAME')).toBe(false);
  mocks.cloudflare.mockImplementation(provider);
  const {prepareDomainTransition}=await import('../../lib/publishing/domain-transition');
  const beforeRefresh=await getSiteDomains('org','site');
  const pushCount=mocks.push.mock.calls.length;
  expect(await prepareDomainTransition('org','site',{revision:beforeRefresh.revision})).toMatchObject({reused_candidate:true,job_id:args.jobId});
  expect(await getSiteDomains('org','site')).toMatchObject({state:'ready_to_switch',candidate:{id:beforeRefresh.candidate!.id}});
  expect(mocks.push).toHaveBeenCalledTimes(pushCount);

});

it.each(['live', 'timeout', 'manual rollback', 'another server on one address'])('switches one reviewed record after acceptance and handles %s under the publication lease', async (outcome) => {
  const store = getStore();
  const active = { website_host: 'old.example.com', media_host: null, media_path_prefix: '' };
  await store.updateDoc(siteDomainConfigPath('org', 'site'), { active });
  await prepareFromCurrentPublication();
  await executeCustomerPublication(args);
  complete(mocks.push.mock.calls[0][1].branch);
  let validated = false;
  mocks.probe.mockImplementation(async origin => origin.includes('.pages.dev') || origin === 'https://old.example.com' || validated);
  const records: Array<Record<string, unknown>> = [{ id: 'existing', type: 'A', name: 'www.example.com', content: '192.0.2.10', proxied: false }];
  const provider = mocks.cloudflare.getMockImplementation()!;
  mocks.cloudflare.mockImplementation(async (route, options) => {
    if (route.includes('/domains/')) return validated ? { status: 'active' } : { status: 'pending', validation_data: { method: 'http' }, verification_data: { error_message: 'CNAME record not set' } };
    if (route === '/zones/zone/dns_records/existing' && ['PATCH', 'PUT'].includes(options?.method)) { records.splice(0, 1, { id: 'existing', ...options.body }); return {}; }
    if (route.includes('/dns_records') && !options?.method) return records;
    return provider(route, options);
  });
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(await store.getDoc<any>(jobPath)).toMatchObject({ status: 'running', phase: 'awaiting domain cutover approval', validation_blocker: { resolution: 'accept_validation_window' } });
  const prepared = await getSiteDomains('org', 'site');
  expect(prepared).toMatchObject({ state: 'ready_to_switch', preparation: { validation_blocker: { code: 'domain_prevalidation_unavailable', message: expect.stringContaining('restore A www.example.com 192.0.2.10 (DNS only)') } } });
  expect(prepared.preparation!.validation_blocker!.message).toContain('15 minutes to 24 hours');
  const { approveDomainCutover } = await import('../../lib/publishing/domain-config');
  // The record leads to another host, so the name is in use: the owning organization approves the switch.
  expect(prepared.preparation).toMatchObject({ owner_approval_required: true });
  await expect(approveDomainCutover('org', 'site', { revision: prepared.revision, candidate_id: prepared.candidate!.id })).rejects.toMatchObject({ status: 403, code: 'owner_approval_required' });
  await expect(approveDomainCutover('org', 'site', { revision: prepared.revision, candidate_id: prepared.candidate!.id }, { owner: true })).rejects.toMatchObject({ code: 'validation_window_acceptance_required' });
  expect(records[0]).toMatchObject({ type: 'A', content: '192.0.2.10' });
  // Approval with acceptance; the queue continuation is exercised by the next runner calls.
  await store.updateDoc(siteDomainConfigPath('org', 'site'), { cutover_approved_revision: prepared.revision, approved_preparation: prepared.preparation, approved_validation_window: true });
  await executeCustomerPublication(args);
  await executeCustomerPublication(args);
  complete('main');
  expect(await executeCustomerPublication(args)).toBe('waiting');
  expect(records[0]).toMatchObject({ type: 'CNAME', content: `${project}.pages.dev`, proxied: true });
  expect(await store.getDoc<any>(jobPath)).toMatchObject({ status: 'running', phase: 'waiting for Cloudflare to validate www.example.com after the approved switch',
    verification_message: expect.stringContaining('Previous destination: A www.example.com 192.0.2.10 (DNS only)'),
    // CH-07: the host is not live while its Pages custom domain is pending; validation is retried once the record points at Pages.
    pages_domain: { host: 'www.example.com', status: 'pending', retried_at: expect.any(String) } });
  expect((await store.getDoc<any>(jobPath)).verification_message).toContain('Cloudflare Pages custom domain www.example.com is pending');
  const retries = () => mocks.cloudflare.mock.calls.filter(([route, options]) => route.endsWith(`/pages/projects/${project}/domains/www.example.com`) && options?.method === 'PATCH').length;
  expect(retries()).toBe(1);
  // Rate-limited: the next attempt reads the status again without another retry.
  await executeCustomerPublication(args);
  expect(retries()).toBe(1);
  if (outcome === 'timeout') {
    await store.updateDoc(`${paths.site('org', 'site')}/domain_cutovers/${prepared.candidate!.id}`, { deadline_at: Date.now() - 1 });
    await executeCustomerPublication(args);
    expect(await store.getDoc<any>(jobPath)).toMatchObject({ status: 'failed', failure: { code: 'pages_domain_not_active' },
      error: expect.stringContaining('www.example.com was still pending, not active') });
    expect(records[0]).toMatchObject({ type: 'A', content: '192.0.2.10', proxied: false });
    expect(await getSiteDomains('org', 'site')).toMatchObject({ active, rollback_status: 'rolled_back' });
    return;
  }
  if (outcome === 'another server on one address') {
    // The home page is the publication, but the earlier server still answers its sign-in page: the host is not live.
    const { hostNetwork } = await import('../../lib/publishing/host-probes');
    const offline = hostNetwork.fetch;
    hostNetwork.fetch = (async (input: string | URL) => {
      const url = new URL(String(input));
      if (url.protocol === 'http:') return new Response(null, { status: 301, headers: { location: `https://${url.host}${url.pathname}` } });
      return url.pathname === '/wp-login.php' ? new Response('<form>', { status: 200 }) : new Response(null, { headers: { 'x-typeroll-publication': 'a'.repeat(64) } });
    }) as typeof fetch;
    try {
      validated = true;
      expect(await executeCustomerPublication(args)).toBe('waiting');
      expect(await store.getDoc<any>(jobPath)).toMatchObject({ status: 'running', phase: 'waiting for www.example.com to answer from Typeroll on every address',
        verification_message: expect.stringContaining('https://www.example.com/wp-login.php answered HTTP 200'),
        host_probes: { failing: 'www.example.com', hosts: [{ host: 'www.example.com', role: 'website', ok: false }] } });
      expect((await getSiteDomains('org', 'site')).state).not.toBe('live');
      await store.updateDoc(`${paths.site('org', 'site')}/domain_cutovers/${prepared.candidate!.id}`, { deadline_at: Date.now() - 1 });
      await executeCustomerPublication(args);
      expect(await store.getDoc<any>(jobPath)).toMatchObject({ status: 'failed', failure: { code: 'host_not_served_by_platform' },
        error: expect.stringContaining('www.example.com was still answered by another server') });
      expect(records[0]).toMatchObject({ type: 'A', content: '192.0.2.10', proxied: false });
      expect(await getSiteDomains('org', 'site')).toMatchObject({ active, rollback_status: 'rolled_back' });
    } finally { hostNetwork.fetch = offline; }
    return;
  }
  validated = true;
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(await store.getDoc<any>(jobPath)).toMatchObject({ status: 'succeeded', deploy_url: 'https://www.example.com', verification_message: null });
  // Verified once is not served for good: follow-up checks are indexed, not slept on.
  const { workPath } = await import('../../lib/scheduling/index');
  const servingWork = await store.getDoc<any>(workPath(siteDomainConfigPath('org', 'site'), 'domain_serving_check'));
  expect(servingWork).toMatchObject({ kind: 'domain_serving_check', due_at: expect.any(Number) });
  expect(servingWork.due_at - servingWork.payload.live_at).toBe(2 * 60_000);
  expect((await getSiteDomains('org', 'site')).serving_check).toMatchObject({ status: 'pending', website_host: 'www.example.com', job_id: 'job' });
  if (outcome === 'manual rollback') {
    await store.updateDoc(siteDomainConfigPath('org', 'site'), { rollback_requested: true, state: 'distributing' });
    await store.updateDoc(jobPath, { status: 'running', phase: 'restoring previous domain traffic' });
    await executeCustomerPublication(args);
    expect(await store.getDoc<any>(jobPath)).toMatchObject({ status: 'failed', phase: 'previous traffic restored' });
    expect(records[0]).toMatchObject({ type: 'A', content: '192.0.2.10', proxied: false });
    expect(await getSiteDomains('org', 'site')).toMatchObject({ active, rollback_status: 'rolled_back' });
  }
});

it.each(['before the deadline', 'at the deadline'])('marks the switched host live once it serves this publication %s, while Cloudflare still reports its Pages domain pending', async (when) => {
  const store = getStore();
  const active = { website_host: 'old.example.com', media_host: null, media_path_prefix: '' };
  await store.updateDoc(siteDomainConfigPath('org', 'site'), { active });
  await prepareFromCurrentPublication();
  await executeCustomerPublication(args);
  complete(mocks.push.mock.calls[0][1].branch);
  let serving = false;
  mocks.probe.mockImplementation(async origin => origin.includes('.pages.dev') || origin === 'https://old.example.com' || serving);
  const records: Array<Record<string, unknown>> = [{ id: 'existing', type: 'A', name: 'www.example.com', content: '192.0.2.10', proxied: false }];
  const provider = mocks.cloudflare.getMockImplementation()!;
  mocks.cloudflare.mockImplementation(async (route, options) => {
    // Cloudflare's API keeps reporting the custom domain initializing, then pending, minutes after Pages serves it.
    if (route.includes('/domains/')) return { status: options?.method === 'PATCH' || records[0].type === 'CNAME' ? 'pending' : 'initializing' };
    if (route === '/zones/zone/dns_records/existing' && ['PATCH', 'PUT'].includes(options?.method)) { records.splice(0, 1, { id: 'existing', ...options.body }); return {}; }
    if (route.includes('/dns_records') && !options?.method) return records;
    return provider(route, options);
  });
  expect(await executeCustomerPublication(args)).toBe('ran');
  const prepared = await getSiteDomains('org', 'site');
  // Without Cloudflare's error text, the facts (HTTP validation pending, one record elsewhere) offer the window.
  expect(prepared).toMatchObject({ state: 'ready_to_switch', preparation: { provider_status: 'initializing', validation_blocker: { resolution: 'accept_validation_window' } } });
  await store.updateDoc(siteDomainConfigPath('org', 'site'), { cutover_approved_revision: prepared.revision, approved_preparation: prepared.preparation, approved_validation_window: true });
  await executeCustomerPublication(args);
  await executeCustomerPublication(args);
  complete('main');
  expect(await executeCustomerPublication(args)).toBe('waiting');
  expect(records[0]).toMatchObject({ type: 'CNAME', content: `${project}.pages.dev`, proxied: true });
  const waiting = await store.getDoc<any>(jobPath);
  expect(waiting).toMatchObject({ status: 'running', pages_domain: { status: 'pending', retried_at: expect.any(String) } });
  expect(waiting.pages_domain.served_at).toBeUndefined();
  if (when === 'at the deadline') await store.updateDoc(`${paths.site('org', 'site')}/domain_cutovers/${prepared.candidate!.id}`, { deadline_at: Date.now() - 1 });
  serving = true;
  const homeProbes = () => mocks.probe.mock.calls.filter(([origin, route, id]) => origin === 'https://www.example.com' && route === '/' && id === waiting.git_publication.publication_id).length;
  const before = homeProbes();
  // The host serves the publication, which rules out a rollback; "live" still waits a bounded time for Cloudflare to
  // activate the address, because a new custom domain is pending while its certificate is issued.
  expect(await executeCustomerPublication(args)).toBe('waiting');
  const activating = await store.getDoc<any>(jobPath);
  expect(activating).toMatchObject({ status: 'running', phase: 'activating www.example.com', pages_domain: { status: 'pending', served_at: expect.any(String) } });
  expect(activating.verification_message).toContain('www.example.com answers with this publication, and Cloudflare is still activating the address');
  expect(activating.deploy_url).not.toBe('https://www.example.com');
  expect((await getSiteDomains('org', 'site')).state).not.toBe('live');
  expect(await executeCustomerPublication(args)).toBe('waiting');
  // Cloudflare's API status can stay behind: after the bounded wait the served host is live, and the job says what was not confirmed.
  await store.updateDoc(jobPath, { pages_domain: { ...activating.pages_domain, served_at: new Date(Date.now() - PAGES_ACTIVATION_WAIT_MS).toISOString() } });
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(await store.getDoc<any>(jobPath)).toMatchObject({ status: 'succeeded', phase: 'live', deploy_url: 'https://www.example.com',
    verification_message: expect.stringContaining('but Cloudflare still reported its Pages custom domain pending, not active, 3 minutes later'),
    pages_domain: { status: 'pending', served_at: expect.any(String) } });
  expect(homeProbes() - before).toBe(1);
  // Never rolled back: the switched record stays and the host is live.
  expect(records[0]).toMatchObject({ type: 'CNAME', content: `${project}.pages.dev`, proxied: true });
  expect(await getSiteDomains('org', 'site')).toMatchObject({ state: 'live', active: { website_host: 'www.example.com' } });
});

it('reports a first publication live once Cloudflare has activated its new address, not when the host first answers', async () => {
  const store = getStore();
  // Never published: the site goes to its generated address, whose custom domain Cloudflare registers during this publication.
  await store.updateDoc(siteDomainConfigPath('org', 'site'), { active: null });
  const { getOrganizationDomains, saveOrganizationDomains } = await import('../../lib/publishing/domain-config');
  await saveOrganizationDomains('org', { revision: (await getOrganizationDomains('org')).revision, sites_domain: 'sites.example.com', media_host: 'media.example.com', dns_mode: 'automatic' });
  const host = `site-${prefix}.sites.example.com`;
  await executeCustomerPublication(args);
  complete();
  // The portal's own probe is answered at once; Cloudflare still issues the certificate of the new custom domain.
  mocks.probe.mockResolvedValue(true);
  let status = 'pending';
  const provider = mocks.cloudflare.getMockImplementation()!;
  mocks.cloudflare.mockImplementation(async (route, options) => route.includes('/domains/') ? { status, validation_data: { method: 'http', status } } : provider(route, options));
  expect(await executeCustomerPublication(args)).toBe('waiting');
  const waiting = await store.getDoc<any>(jobPath);
  expect(waiting).toMatchObject({ status: 'running', phase: `activating ${host}`, pages_domain: { host, status: 'pending', served_at: expect.any(String) } });
  expect(waiting.verification_message).toContain('browsers may not be able to connect over HTTPS until its certificate is issued');
  expect(waiting.deploy_url).toBeUndefined();
  status = 'active';
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(await store.getDoc<any>(jobPath)).toMatchObject({ status: 'succeeded', phase: 'live', deploy_url: `https://${host}`, verification_message: null, pages_domain: { status: 'active' } });
});

it('does not mark the host live while its Pages custom domain is deactivated, even when something answers it (CH-07)', async () => {
  const store = getStore();
  const active = { website_host: 'old.example.com', media_host: null, media_path_prefix: '' };
  await store.updateDoc(siteDomainConfigPath('org', 'site'), { active });
  await prepareFromCurrentPublication();
  await executeCustomerPublication(args);
  complete(mocks.push.mock.calls[0][1].branch);
  // A previous host's Cloudflare for SaaS hostname keeps answering, so the public probe alone would pass;
  // its home page does not carry this publication's header, so it is no proof that Pages serves the host.
  mocks.probe.mockImplementation(async (_origin, route) => route !== '/');
  let pages: Record<string, unknown> = { status: 'pending', validation_data: { method: 'http' }, verification_data: { error_message: 'CNAME record not set' } };
  const records: Array<Record<string, unknown>> = [{ id: 'existing', type: 'A', name: 'www.example.com', content: '192.0.2.10', proxied: false }];
  const provider = mocks.cloudflare.getMockImplementation()!;
  mocks.cloudflare.mockImplementation(async (route, options) => {
    if (route.includes('/domains/')) return pages;
    if (route === '/zones/zone/dns_records/existing' && ['PATCH', 'PUT'].includes(options?.method)) { records.splice(0, 1, { id: 'existing', ...options.body }); return {}; }
    if (route.includes('/dns_records') && !options?.method) return records;
    return provider(route, options);
  });
  expect(await executeCustomerPublication(args)).toBe('ran');
  const prepared = await getSiteDomains('org', 'site');
  await store.updateDoc(siteDomainConfigPath('org', 'site'), { cutover_approved_revision: prepared.revision, approved_preparation: prepared.preparation, approved_validation_window: true });
  pages = { status: 'deactivated', validation_data: { method: 'http', status: 'deactivated' } };
  await executeCustomerPublication(args);
  await executeCustomerPublication(args);
  complete('main');
  expect(await executeCustomerPublication(args)).toBe('waiting');
  expect(records[0]).toMatchObject({ type: 'CNAME', content: `${project}.pages.dev`, proxied: true });
  const job = await store.getDoc<any>(jobPath);
  expect(job).toMatchObject({ status: 'running', pages_domain: { status: 'deactivated', retried_at: expect.any(String) } });
  expect(job.verification_message).toContain('MyKinsta → Domains');
  expect((await getSiteDomains('org', 'site')).state).not.toBe('live');
  expect(mocks.cloudflare.mock.calls.filter(([route, options]) => route.endsWith('/domains/www.example.com') && options?.method === 'PATCH')).toHaveLength(1);
  // Cloudflare blocks the hostname: the switch stops and the reviewed record is restored.
  pages = { status: 'blocked' };
  await executeCustomerPublication(args);
  expect(await store.getDoc<any>(jobPath)).toMatchObject({ status: 'failed', failure: { code: 'pages_domain_not_active' }, error: expect.stringContaining('is blocked, not active') });
  expect(records[0]).toMatchObject({ type: 'A', content: '192.0.2.10', proxied: false });
  expect(await getSiteDomains('org', 'site')).toMatchObject({ active, rollback_status: 'rolled_back' });
});

it('marks the host live once Cloudflare reports its Pages custom domain active after a retry', async () => {
  const store = getStore();
  await store.updateDoc(siteDomainConfigPath('org', 'site'), { active: { website_host: 'old.example.com', media_host: null, media_path_prefix: '' } });
  await prepareFromCurrentPublication();
  await executeCustomerPublication(args);
  complete(mocks.push.mock.calls[0][1].branch);
  // The home page does not answer with this publication until Cloudflare activates the domain.
  mocks.probe.mockImplementation(async (_origin, route) => route !== '/' || status === 'active');
  let status = 'active';
  const provider = mocks.cloudflare.getMockImplementation()!;
  mocks.cloudflare.mockImplementation(async (route, options) => {
    if (route.includes('/domains/')) { if (options?.method === 'PATCH') status = 'pending'; return { status }; }
    return provider(route, options);
  });
  expect(await executeCustomerPublication(args)).toBe('ran');
  const prepared = await getSiteDomains('org', 'site');
  await store.updateDoc(siteDomainConfigPath('org', 'site'), { cutover_approved_revision: prepared.revision, approved_preparation: prepared.preparation });
  status = 'deactivated';
  await executeCustomerPublication(args);
  await executeCustomerPublication(args);
  complete('main');
  expect(await executeCustomerPublication(args)).toBe('waiting');
  expect(await store.getDoc<any>(jobPath)).toMatchObject({ status: 'running', phase: 'waiting for Cloudflare Pages to validate www.example.com', pages_domain: { status: 'pending', retried_at: expect.any(String) } });
  status = 'active';
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(await store.getDoc<any>(jobPath)).toMatchObject({ status: 'succeeded', phase: 'live', pages_domain: { status: 'active' } });
  expect((await getSiteDomains('org', 'site')).state).toBe('live');
});

it('explains the observed verification failure when the observation window expires', async () => {
  await getStore().updateDoc(jobPath, { started_at: '2020-01-01T00:00:00Z', verification_message: 'The hosting service still returns HTTP 200 at /gone/; this deployment requires HTTP 404. Public verification will retry automatically.' });
  await executeCustomerPublication(args);
  const job = await getStore().getDoc<any>(jobPath);
  expect(job.error).toContain('HTTP 200 at /gone/');
  expect(job.error).not.toContain('retry automatically');
  expect(job.verification_message).toBe(job.error);
  expect(job.status).toBe('failed');
  expect(job.deploy_url).toBeUndefined();
});

it('captures media impact from the same records used in the frozen media manifest', async () => {
  const store = getStore();
  await store.updateDoc(connectionPath('org', 'cloudflare'), { media_ready: true, encrypted_credentials: 'synthetic-reference', cloudflare: { account_id: 'a'.repeat(32), bucket: 'originals', public_bucket: 'public' } });
  await store.updateDoc(`${paths.pages('org', 'site')}/home`, { html_content: '<img src="https://media.example.com/photo.png">' });
  const media = { id: 'photo', filename: 'photo.png', mime_type: 'image/png', cdn_url: 'https://media.example.com/photo.png', sha256: 'c'.repeat(64), size_bytes: 12, storage: { provider: 'organization_r2', state: 'ready', account_id: 'a'.repeat(32), bucket: 'originals', key: 'photo.png' } };
  await store.setDoc(`${paths.media('org', 'site')}/photo`, media);
  const domains = await getSiteDomains('org', 'site');
  await saveSiteDomains('org', 'site', { revision: domains.revision, website_host: 'future.example.com', media_host: 'future-media.example.com', media_path_prefix: '/future', dns_mode: 'automatic' });
  await store.updateDoc(siteDomainConfigPath('org','site'), {active:{website_host:'www.example.com',media_host:'media.example.com',media_path_prefix:''}});
  const list = vi.spyOn(store, 'listDocs');
  await executeCustomerPublication({ ...args, dryRun: true });
  expect((await store.getDoc<any>(jobPath)).error).toBeFalsy();
  const frozen = mocks.source.mock.calls[0][0];
  const observed = frozen.source_impact_snapshot.entries.find((entry: any) => entry.kind === 'media');
  const expected = captureImpact({ version_id: 'main', pages: [{ id: 'home', html_content: '<img src="https://media.example.com/photo.png">' }] }, 'org', 'site', [media]).entries.find(entry => entry.kind === 'media');
  expect(observed.fields).toEqual(expected?.fields);
  expect(frozen.media_manifest.entries[0].sha256).toBe(media.sha256);
  expect(frozen.media_manifest.media_host).toBe('media.example.com');
  expect(frozen.media_manifest.entries[0].cdn_url).not.toContain('/future');
  expect(frozen.site_url).toBe('https://www.example.com');
  // The records are read once for the manifest and the impact; readiness only asks whether any exist (limit 1),
  // once while freezing and once for the dry run's build outlook.
  const mediaReads = list.mock.calls.filter(([path]) => path === paths.media('org', 'site'));
  expect(mediaReads.filter(([, options]) => (options as { limit?: number } | undefined)?.limit !== 1)).toHaveLength(1);
  expect(mediaReads).toHaveLength(3);
});


// A deleted file that forwards (lib/media/forwarding.ts): its old website address becomes a frozen site
// redirect, its old media host address a Bulk Redirect item on that host; the target is published.
it('freezes forwarding of a deleted file into the publication, and warns about a media host it cannot redirect', async () => {
  const store = getStore();
  await store.updateDoc(connectionPath('org', 'cloudflare'), { media_ready: true, encrypted_credentials: 'synthetic-reference', cloudflare: { account_id: 'a'.repeat(32), bucket: 'originals', public_bucket: 'public' } });
  await store.updateDoc(`${paths.pages('org', 'site')}/home`, { html_content: '<p>No images</p>' });
  await store.setDoc(`${paths.media('org', 'site')}/photo`, { filename: 'photo.png', mime_type: 'image/png', cdn_url: 'https://cms.example.com/api/sites/site/media/photo/content', sha256: 'c'.repeat(64), size_bytes: 12,
    storage: { provider: 'organization_r2', state: 'ready', account_id: 'a'.repeat(32), bucket: 'originals', key: 'photo.png' } });
  await store.setDoc(`${paths.site('org', 'site')}/media_removals/oldphoto`, { media_id: 'oldphoto', state: 'complete', created_at: '', updated_at: '', attempts: 1, unpurged_urls: [],
    identity: { id: 'oldphoto', filename: 'old.png', source_aliases: ['https://media.example.com/old.png', 'https://www.example.com/media/old.png', 'https://elsewhere.example.org/old.png'] },
    forward_to: { media_id: 'photo' }, points_to: 'forward', deleted_at: '2026-12-01T00:00:00Z' });
  const domains = await getSiteDomains('org', 'site');
  await saveSiteDomains('org', 'site', { revision: domains.revision, website_host: 'www.example.com', media_host: 'media.example.com', media_path_prefix: '', dns_mode: 'automatic' });
  await store.updateDoc(siteDomainConfigPath('org', 'site'), { active: { website_host: 'www.example.com', media_host: 'media.example.com', media_path_prefix: '' } });
  const { mediaForwardRuntime } = await import('../../lib/media/forwarding');
  const runtime = { ...mediaForwardRuntime };
  mediaForwardRuntime.access = async () => 'granted';
  mediaForwardRuntime.zone = async () => ({ id: 'zone' });
  try { await executeCustomerPublication({ ...args, dryRun: true }); }
  finally { Object.assign(mediaForwardRuntime, runtime); }
  expect((await store.getDoc<any>(jobPath)).error).toBeFalsy();
  const frozen = mocks.source.mock.calls[0][0];
  const target = frozen.media_manifest.entries.find((entry: any) => entry.id === 'photo').cdn_url;
  expect(target).toMatch(/^https:\/\/media\.example\.com\//);
  expect(frozen.media_forward_redirects).toEqual([expect.objectContaining({ from_path: '/media/old.png', to_path: target, status_code: 301 })]);
  expect(frozen.redirects).toEqual(expect.arrayContaining([expect.objectContaining({ from_path: '/media/old.png', to_path: target })]));
  expect(frozen.media_forward_host_redirects).toEqual([{ media_id: 'oldphoto', host: 'media.example.com', from_path: '/old.png', to_path: target, status_code: 301 }]);
  // Without the hosting account's Bulk Redirect access the media host address is reported, and the publication goes on.
  mocks.source.mockClear();
  await store.deleteDoc(jobPath);
  await store.setDoc(jobPath, { status: 'queued', created_at: new Date().toISOString() });
  mediaForwardRuntime.access = async () => 'missing';
  try { await executeCustomerPublication({ ...args, dryRun: true }); }
  finally { Object.assign(mediaForwardRuntime, runtime); }
  const job = await store.getDoc<any>(jobPath);
  expect(job.error).toBeFalsy();
  expect(job.warnings).toEqual(expect.arrayContaining([expect.stringContaining('media host media.example.com are not forwarded')]));
  expect(mocks.source.mock.calls[0][0].media_forward_host_redirects).toBeUndefined();
});

// autopilot-sverige-ab-4 (2026-11-16): a dry run said "source verified" while the engine could not build.
it('says a dry run\'s publication would fail when the build engine cannot build it, without building', async () => {
  await getStore().setDoc('organizations/org/publishing/build_engine', { provider: 'cloudflare', state: 'ready', enabled: true, revision: 'doc' });
  await getStore().setDoc('organizations/org/publishing_private/build_engine', { status: 'ready', static_verification: true, media_preparation: true, publication_validation: 1, node_version: '22.23.1', provider: 'cloudflare', revision: 'engine-1',
    account_id: 'a'.repeat(32), installation_id: 'installation', owner: 'owner' });
  await executeCustomerPublication({ ...args, dryRun: true });
  const job = await getStore().getDoc<any>(jobPath);
  expect(job).toMatchObject({ status: 'succeeded', dry_run: true, would_fail: true, build_outlook: { would_fail: true, blockers: expect.arrayContaining([expect.objectContaining({ code: 'build_engine_update_required' })]) } });
  expect(job.phase).toMatch(/^publication would fail: .*Node\.js 22\.23\.1.* Source verified \(dry-run, no Git push\); the build itself was not run\.$/);
  // The build time budget is for the frozen pages.
  expect(job.build_outlook.build_budget).toMatchObject({ provider: 'cloudflare', run_limit_ms: 20 * 60_000, page_count_source: 'publication', fits: true, message: expect.stringContaining('stops after 20 minutes') });
  expect(job.build_outlook.build_budget.page_count).toBeGreaterThan(0);
  expect(mocks.enqueue).not.toHaveBeenCalled();
});

it('stops a dry run on an image link without an accessible name, as the build would', async () => {
  const store = getStore();
  await store.updateDoc(`${paths.pages('org', 'site')}/home`, { html_content: '<p><a href="/partner"><img src="/a.png" alt=""></a></p>' });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await executeCustomerPublication({ ...args, dryRun: true });
  const job = await store.getDoc<any>(jobPath);
  expect(job).toMatchObject({ status: 'failed', failure: expect.objectContaining({ code: 'publication_validation_failed' }) });
  // The link's target is missing too: the gate lists both findings, as the build's validator would.
  expect(job.error).toContain('Broken internal link: /partner');
  expect(job.failure).toMatchObject({ validation_issues_total: 2, validation_issues: [expect.objectContaining({ code: 'link_target_missing', page_id: 'home', field: 'html_content' }),
    { code: 'image_link_unnamed', message: 'Image link has no accessible name: /partner', page_id: 'home', block_id: null, block_type: null, field: 'html_content' }] });
});

// A 2,051-page site built for 20 minutes, then post-build validation refused one malformed link in an old news post.
it('refuses a publication with every malformed or broken link before media preparation, dry run or not', async () => {
  const store = getStore();
  await store.updateDoc(`${paths.pages('org', 'site')}/home`, { html_content: '<p><a href="http:// www.example.com">Old partner</a><a href="/gone/">Gone</a>'
    + '<a href="http://Http://shop.example">Shop</a><a href="news/post">Relative</a></p>' });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const dryRun of [true, false]) {
    await store.deleteDoc(jobPath);
    await store.setDoc(jobPath, { status: 'queued', created_at: new Date().toISOString() });
    mocks.source.mockClear(); mocks.enqueue.mockClear();
    await executeCustomerPublication({ ...args, dryRun });
    const job = await store.getDoc<any>(jobPath);
    expect(job).toMatchObject({ status: 'failed', failure: expect.objectContaining({ code: 'publication_validation_failed', validation_issues_total: 3 }) });
    expect(job.failure.validation_issues.map((issue: any) => [issue.code, issue.page_id, issue.field])).toEqual([
      ['link_invalid', 'home', 'html_content'], ['link_target_missing', 'home', 'html_content'], ['link_target_missing', 'home', 'html_content'],
    ]);
    expect(job.failure.validation_issues[0]).toMatchObject({ page_title: 'Home', path: '/', source: 'page:home' });
    expect(job.error).toContain('and 2 more');
    // Nothing was frozen into a source tree, prepared or queued.
    expect(mocks.source).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
  }
});

it('records the derivation receipt on a dry run, so it can be verified without publishing', async () => {
  const store = getStore();
  await executeCustomerPublication({ ...args, dryRun: true });
  const job = await store.getDoc<any>(jobPath);
  expect(job).toMatchObject({ status: 'succeeded', dry_run: true, derivation_receipt: { status: 'none', apps: [], data_digest: null, receipts: [] } });
  expect(job.derivation_receipt.content_revision).toMatch(/^[a-f0-9]{32}$/);
  expect(job.derivation_receipt).not.toHaveProperty('data');
});

it('freezes the theme fonts into the publication and stops before building when they cannot be copied', async () => {
  const store = getStore();
  const frozenFonts = { css_url: 'https://fonts.googleapis.com/css2?family=Inter', css: '@font-face{}', files: [{ name: `${'a'.repeat(32)}.woff2`, sha256: 'b'.repeat(64), data: 'AA==' }] };
  const plan = { render_version: 15, families: [{ family: 'Inter', roles: ['heading', 'body'], source: 'google', weights: [400], italic: [] }], google_css_url: frozenFonts.css_url, service_stylesheets: [] };
  fonts.freeze.mockResolvedValueOnce({ plan, theme_fonts: frozenFonts });
  await executeCustomerPublication({ ...args, dryRun: true });
  expect(mocks.source.mock.calls[0][0].theme_fonts).toEqual(frozenFonts);
  // The plan travels in the frozen settings, the only source the renderer and engines read.
  expect(mocks.source.mock.calls[0][0].settings.font_plan).toEqual(plan);
  expect(fonts.freeze).toHaveBeenCalledWith(expect.objectContaining({ pages: expect.any(Array) }), undefined, { orgId: args.orgId, siteId: args.siteId });
  const { ConnectionError } = await import('../../lib/publishing/connections');
  fonts.freeze.mockRejectedValueOnce(new ConnectionError('The theme fonts could not be copied', 503, 'theme_fonts_unavailable'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await store.updateDoc(jobPath, { status: 'queued', error: null });
  await executeCustomerPublication({ ...args, dryRun: true });
  expect(await store.getDoc<any>(jobPath)).toMatchObject({ status: 'failed', failure: expect.objectContaining({ code: 'theme_fonts_unavailable' }) });
  expect(mocks.source).toHaveBeenCalledTimes(1);
});

it('publishes without an SVG that cannot be made safe and reports it on the job', async () => {
  const store = getStore();
  await store.updateDoc(connectionPath('org', 'cloudflare'), { media_ready: true, encrypted_credentials: 'synthetic-reference', cloudflare: { account_id: 'a'.repeat(32), bucket: 'originals', public_bucket: 'public' } });
  const privateUrl = 'https://cms.example.com/api/sites/site/media/logo/content';
  await store.updateDoc(`${paths.pages('org', 'site')}/home`, { html_content: `<img src="${privateUrl}"><img src="https://media.example.com/photo.png">` });
  const storage = (key: string) => ({ provider: 'organization_r2', state: 'ready', account_id: 'a'.repeat(32), bucket: 'originals', key });
  await store.setDoc(`${paths.media('org', 'site')}/logo`, { filename: 'logo.svg', mime_type: 'image/svg+xml', cdn_url: privateUrl, sha256: 'd'.repeat(64), size_bytes: 12, storage: storage('logo.svg') });
  await store.setDoc(`${paths.media('org', 'site')}/photo`, { filename: 'photo.png', mime_type: 'image/png', cdn_url: 'https://media.example.com/photo.png', sha256: 'c'.repeat(64), size_bytes: 12, storage: storage('photo.png') });
  const domains = await getSiteDomains('org', 'site');
  await saveSiteDomains('org', 'site', { revision: domains.revision, website_host: 'www.example.com', media_host: 'media.example.com', media_path_prefix: '', dns_mode: 'automatic' });
  await store.updateDoc(siteDomainConfigPath('org', 'site'), { active: { website_host: 'www.example.com', media_host: 'media.example.com', media_path_prefix: '' } });
  resanitize.mockResolvedValue({ scanned: 1, svg: 1, unchanged: 0, sanitized: [], rejected: [{ media_id: 'logo', error: 'Not an SVG document.' }], skipped: [], mode: 'dry-run' });
  await executeCustomerPublication({ ...args, dryRun: true });
  // A dry run never writes media records.
  expect(resanitize).toHaveBeenCalledWith('org', 'site', { apply: false, mediaIds: ['logo'] });
  const job = await store.getDoc<any>(jobPath);
  expect(job).toMatchObject({ status: 'succeeded', dry_run: true });
  expect(job.warnings).toEqual([expect.stringContaining('Media logo (logo.svg) was not published')]);
  const frozen = mocks.source.mock.calls[0][0];
  expect(frozen.media_manifest.entries.map((entry: any) => entry.id)).toEqual(['photo']);
  // The builder resolves the reference to nothing instead of a private address.
  const resolved = resolvePublicationReferences(frozen);
  expect(JSON.stringify(resolved.pages)).not.toContain('/api/sites/site/media/logo/content');
  expect(JSON.stringify(resolved.pages)).toContain('<img src=\\"\\">');
});

describe('media missing from storage', () => {
  const privateUrl = 'https://cms.example.com/api/sites/site/media/lost/content';
  beforeEach(async () => {
    const store = getStore();
    await store.updateDoc(connectionPath('org', 'cloudflare'), { media_ready: true, encrypted_credentials: 'synthetic-reference', cloudflare: { account_id: 'a'.repeat(32), bucket: 'originals', public_bucket: 'public' } });
    await store.updateDoc(`${paths.pages('org', 'site')}/home`, { html_content: `<img src="${privateUrl}"><img src="https://media.example.com/photo.png">` });
    await store.setDoc(`${paths.media('org', 'site')}/photo`, { filename: 'photo.png', mime_type: 'image/png', cdn_url: 'https://media.example.com/photo.png', sha256: 'c'.repeat(64), size_bytes: 12,
      storage: { provider: 'organization_r2', state: 'ready', account_id: 'a'.repeat(32), bucket: 'originals', key: 'photo.png' } });
    // The media migration set the copy aside after the transfer Worker failed every attempt.
    await store.setDoc(`${paths.media('org', 'site')}/lost`, { filename: 'lost.png', mime_type: 'image/png', cdn_url: privateUrl, r2_key: 'legacy/lost.png', source_url: 'https://old.example.com/wp-content/uploads/lost.png?token=secret',
      migration_failed: true, migration_error: { code: 'media_transfer_unavailable', message: 'The transfer Worker exceeded its CPU limit.', at: '2026-11-01T00:00:00Z' } });
    const domains = await getSiteDomains('org', 'site');
    await saveSiteDomains('org', 'site', { revision: domains.revision, website_host: 'www.example.com', media_host: 'media.example.com', media_path_prefix: '', dns_mode: 'automatic' });
    await store.updateDoc(siteDomainConfigPath('org', 'site'), { active: { website_host: 'www.example.com', media_host: 'media.example.com', media_path_prefix: '' } });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('fails a dry run with the list of missing files on the job, before any source is produced', async () => {
    await executeCustomerPublication({ ...args, dryRun: true });
    const job = await getStore().getDoc<any>(jobPath);
    expect(job).toMatchObject({ status: 'failed', failure: { code: 'media_missing', missing_media_total: 1,
      missing_media: [{ media_id: 'lost', filename: 'lost.png', source_host: 'old.example.com', code: 'media_transfer_unavailable', reason: 'The transfer Worker exceeded its CPU limit.' }] } });
    expect(job.error).toContain('accept_missing_media: true');
    expect(JSON.stringify(job)).not.toContain('token=secret');
    expect(mocks.source).not.toHaveBeenCalled();
  });

  it('publishes without the missing files when the job accepts it, and warns', async () => {
    await getStore().updateDoc(jobPath, { accept_missing_media: true });
    await executeCustomerPublication({ ...args, dryRun: true });
    const job = await getStore().getDoc<any>(jobPath);
    expect(job).toMatchObject({ status: 'succeeded', dry_run: true });
    expect(job.warnings).toEqual(expect.arrayContaining([expect.stringContaining('Media lost (lost.png) was not published: it is missing')]));
    const frozen = mocks.source.mock.calls[0][0];
    expect(frozen.media_manifest.entries.map((entry: any) => entry.id)).toEqual(['photo']);
    const resolved = resolvePublicationReferences(frozen);
    expect(JSON.stringify(resolved.pages)).not.toContain('/api/sites/site/media/lost/content');
    expect(JSON.stringify(resolved.pages)).toContain('<img src=\\"\\">');
  });
});

it('keeps direct publication waiting for customer verification, then runs only bounded coordinator probes', async () => {
  await getStore().setDoc('organizations/org/publishing_private/build_engine', { status: 'ready', static_verification: true, node_version: BUILD_RUNTIME, revision: 'engine-1', account_id: 'a'.repeat(32) });
  const provider = mocks.cloudflare.getMockImplementation()!;
  mocks.cloudflare.mockImplementation(async (route, options) => route === `/accounts/${'a'.repeat(32)}/pages/projects/${project}` ? { name: project, production_branch: 'main' } : provider(route, options));
  mocks.enqueue.mockResolvedValue({ key: 'task' }); mocks.built.mockResolvedValue(null);
  expect(await executeCustomerPublication(args)).toBe('waiting');
  await getStore().setDoc('organizations/org/build_tasks/task', { status: 'completed', completed_at: Date.now() });
  mocks.built.mockResolvedValue({ task: {}, files: {}, direct: { format: 1, controls: {} } });
  mocks.verificationPlan.mockResolvedValue({ verification_checks_key: 'customer-checks', probe_checks_key: 'bounded-probes', static_controls_sha256: 'controls' });
  mocks.direct.mockImplementation(async () => { complete(); return mocks.deployment; });
  mocks.probe.mockResolvedValue(true); mocks.candidateVerification.mockResolvedValue(false);
  expect(await executeCustomerPublication(args)).toBe('waiting');
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'running', phase: 'verifying static output on the organization build engine' });
  expect((await getStore().getDoc<any>(jobPath)).deploy_url).toBeUndefined();
  expect(mocks.verify).not.toHaveBeenCalled();
  mocks.candidateVerification.mockResolvedValue(true); mocks.verify.mockResolvedValue(true);
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(mocks.verify.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(mocks.verify.mock.calls.every(call => call[2] === 'bounded-probes' && call[4] === true)).toBe(true);
  const candidateChecks = mocks.verify.mock.calls.filter(call => new URL(call[3]).hostname.endsWith('.pages.dev'));
  const publicChecks = mocks.verify.mock.calls.filter(call => call[3] === 'https://www.example.com');
  expect(candidateChecks.length).toBeGreaterThan(0);
  expect(candidateChecks.every(call => call[5] !== true)).toBe(true);
  expect(publicChecks.length).toBeGreaterThan(0);
  expect(publicChecks.every(call => call[5] === true)).toBe(true);
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'succeeded', deploy_url: 'https://www.example.com' });
});

it('does not discover Pages deployments before the shared engine returns its first result', async () => {
  await getStore().setDoc('organizations/org/publishing_private/build_engine', { status: 'ready', static_verification: true, node_version: BUILD_RUNTIME, revision: 'engine-1', account_id: 'a'.repeat(32) });
  const provider = mocks.cloudflare.getMockImplementation()!;
  mocks.cloudflare.mockImplementation(async (route, options) => route === `/accounts/${'a'.repeat(32)}/pages/projects/${project}` ? { name: project, production_branch: 'main' } : provider(route, options));
  mocks.enqueue.mockResolvedValue({ key: 'task' }); mocks.built.mockResolvedValue(null);
  expect(await executeCustomerPublication(args)).toBe('waiting');
  expect(mocks.enqueue).toHaveBeenCalledTimes(1);
  expect(mocks.cloudflare.mock.calls.filter(([route]) => route.includes('/deployments'))).toHaveLength(0);
});

it('validates an unprepared shared project with one read rather than duplicate discovery', async () => {
  const store = getStore();
  await store.setDoc('organizations/org/publishing_private/build_engine', { status: 'ready', static_verification: true, node_version: BUILD_RUNTIME, revision: 'engine-1', account_id: 'a'.repeat(32) });
  const provider = mocks.cloudflare.getMockImplementation()!;
  const root = `/accounts/${'a'.repeat(32)}/pages/projects/${project}`;
  mocks.cloudflare.mockImplementation(async (route, options) => route === root ? { name: project, production_branch: 'main' } : provider(route, options));
  mocks.enqueue.mockResolvedValue({ key: 'task' }); mocks.built.mockResolvedValue(null);
  await executeCustomerPublication(args);
  const saved = (await store.getDoc<any>(jobPath)).git_publication;
  await store.updateDoc(jobPath, { git_publication: { ...saved, project_prepared: false } });
  mocks.cloudflare.mockClear();
  expect(await executeCustomerPublication(args)).toBe('waiting');
  expect(mocks.cloudflare.mock.calls.filter(([route]) => route === root)).toHaveLength(1);
});

it('recovers a finalized deployment after receipt processing without requiring another build result', async () => {
  const store = getStore();
  await store.setDoc('organizations/org/publishing_private/build_engine', { status: 'ready', static_verification: true, node_version: BUILD_RUNTIME, revision: 'engine-1', account_id: 'a'.repeat(32) });
  const provider = mocks.cloudflare.getMockImplementation()!;
  mocks.cloudflare.mockImplementation(async (route, options) => route === `/accounts/${'a'.repeat(32)}/pages/projects/${project}` ? { name: project, production_branch: 'main' } : provider(route, options));
  mocks.enqueue.mockResolvedValue({ key: 'task' }); mocks.built.mockResolvedValue(null);
  await executeCustomerPublication(args);
  const saved = (await store.getDoc<any>(jobPath)).git_publication;
  // Receipt/checks were persisted, then the provider accepted finalization but
  // its response was lost before deployment_id could be recorded.
  await store.updateDoc(jobPath, { git_publication: { ...saved, static_checks_key: 'verified-checks' } });
  complete(); mocks.probe.mockResolvedValue(true); mocks.verify.mockResolvedValue(true);
  mocks.built.mockClear(); mocks.direct.mockClear(); mocks.cloudflare.mockClear();
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(mocks.cloudflare.mock.calls.some(([route]) => route.includes('/deployments?'))).toBe(true);
  expect(mocks.built).not.toHaveBeenCalled(); expect(mocks.direct).not.toHaveBeenCalled();
  expect(await store.getDoc(jobPath)).toMatchObject({ status: 'succeeded', git_publication: { deployment_id: 'deployment' } });
});

/** A shared engine publication whose build has finished; candidate verification waits for the engine. */
async function engineBuildFinished(projectResponse: () => any = () => ({ name: project, production_branch: 'main' })) {
  const store = getStore();
  await store.setDoc('organizations/org/publishing_private/build_engine', { status: 'ready', static_verification: true, node_version: BUILD_RUNTIME, revision: 'engine-1', account_id: 'a'.repeat(32) });
  const provider = mocks.cloudflare.getMockImplementation()!;
  const root = `/accounts/${'a'.repeat(32)}/pages/projects/${project}`;
  let prepared = false;
  mocks.cloudflare.mockImplementation(async (route, options) => route === root ? (prepared ? projectResponse() : { name: project, production_branch: 'main' }) : provider(route, options));
  mocks.enqueue.mockResolvedValue({ key: 'task' }); mocks.built.mockResolvedValue(null);
  expect(await executeCustomerPublication(args)).toBe('waiting');
  prepared = true;
  await store.setDoc('organizations/org/build_tasks/task', { status: 'completed', completed_at: Date.now() });
  mocks.built.mockResolvedValue({ task: {}, files: {}, direct: { format: 1, controls: {} } });
  mocks.verificationPlan.mockResolvedValue({ verification_checks_key: 'customer-checks', probe_checks_key: 'bounded-probes', static_controls_sha256: 'controls' });
  mocks.probe.mockResolvedValue(true); mocks.verify.mockResolvedValue(true);
  return root;
}

it('reads neither the shared engine project nor the checked deployment again while candidate verification resumes', async () => {
  const root = await engineBuildFinished();
  mocks.direct.mockImplementation(async () => { complete(); return mocks.deployment; });
  mocks.candidateVerification.mockResolvedValue(false);
  mocks.cloudflare.mockClear();
  expect(await executeCustomerPublication(args)).toBe('waiting');
  expect(mocks.direct).toHaveBeenCalledTimes(1);
  // The project was validated when the source was published; a deployment that reports uses_functions needs nothing else.
  expect(mocks.cloudflare.mock.calls.filter(([route]) => route === root)).toHaveLength(0);
  expect((await getStore().getDoc<any>(jobPath)).git_publication).toMatchObject({ deployment_id: 'deployment',
    deployment_checked: { id: 'deployment', project_name: project, environment: 'production', uses_functions: false, deployment_trigger: { metadata: { commit_hash: 'b'.repeat(40), branch: 'main' } } } });
  mocks.cloudflare.mockClear(); mocks.candidateVerification.mockResolvedValue(true);
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(mocks.cloudflare.mock.calls.filter(([route]) => route === root || route.startsWith(`${root}/deployments`))).toHaveLength(0);
  expect(mocks.direct).toHaveBeenCalledTimes(1); expect(mocks.built).toHaveBeenCalledTimes(1);
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'succeeded', git_publication: { candidate_verified_id: 'deployment', deployment_receipt: { id: 'deployment' } } });
});

it('fetches the deployment again when the checked record names another deployment', async () => {
  const root = await engineBuildFinished();
  mocks.direct.mockImplementation(async () => { complete(); return mocks.deployment; });
  mocks.candidateVerification.mockResolvedValue(false);
  expect(await executeCustomerPublication(args)).toBe('waiting');
  const saved = (await getStore().getDoc<any>(jobPath)).git_publication;
  await getStore().updateDoc(jobPath, { git_publication: { ...saved, deployment_checked: { ...saved.deployment_checked, id: 'older-deployment' } } });
  // The provider now reports a different commit for the recorded id: the identity check must see it.
  mocks.deployment = { ...mocks.deployment, deployment_trigger: { metadata: { commit_hash: 'c'.repeat(40), branch: 'main' } } };
  mocks.cloudflare.mockClear(); mocks.candidateVerification.mockResolvedValue(true);
  await executeCustomerPublication(args);
  expect(mocks.cloudflare.mock.calls.filter(([route]) => route === `${root}/deployments/deployment`)).toHaveLength(1);
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'failed', failure: { code: 'deployment_identity_mismatch' } });
});

it('proves a deployment without uses_functions from the project it reads at that point', async () => {
  const latest = { id: 'deployment', deployment_trigger: { metadata: { commit_hash: 'b'.repeat(40), branch: 'main' } } };
  const root = await engineBuildFinished(() => ({ name: project, production_branch: 'main', uses_functions: false, latest_deployment: latest }));
  mocks.direct.mockImplementation(async () => { complete(); mocks.deployment = { ...mocks.deployment, uses_functions: undefined }; return mocks.deployment; });
  mocks.candidateVerification.mockResolvedValue(true);
  mocks.cloudflare.mockClear();
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(mocks.cloudflare.mock.calls.filter(([route]) => route === root)).toHaveLength(1);
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'succeeded' });
});

it('refuses a deployment without uses_functions when its shared engine project is gone, and never recreates it from Git', async () => {
  const root = await engineBuildFinished(() => null);
  mocks.direct.mockImplementation(async () => { complete(); mocks.deployment = { ...mocks.deployment, uses_functions: undefined }; return mocks.deployment; });
  mocks.candidateVerification.mockResolvedValue(true);
  mocks.cloudflare.mockClear();
  await executeCustomerPublication(args);
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'failed', failure: { code: 'static_build_verification_required' } });
  expect(mocks.cloudflare.mock.calls.filter(([route, options]) => route.endsWith('/pages/projects') && options?.method === 'POST')).toHaveLength(0);
  expect(mocks.cloudflare.mock.calls.filter(([route]) => route === root)).toHaveLength(1);
  expect((await getStore().getDoc<any>(jobPath)).deploy_url).toBeUndefined();
});

// Staging qualification 48918014776: Cloudflare answered 404 (8000009) for a deployment it had just created.
describe('a deployment Cloudflare does not find right after creating it', () => {
  async function finalizedInProgress() {
    const root = await engineBuildFinished();
    const deploymentRoute = `${root}/deployments/deployment`;
    const provider = mocks.cloudflare.getMockImplementation()!;
    let readable = false;
    // The real client answers a 404 with null only when asked to (missing: true); otherwise it throws.
    mocks.cloudflare.mockImplementation(async (route, options) => {
      if (route !== deploymentRoute) return provider(route, options);
      if (readable) return mocks.deployment;
      if (options?.missing) return null;
      throw new ProviderError('Cloudflare', 404, [8000009]);
    });
    mocks.direct.mockImplementation(async () => { complete(); mocks.deployment = { ...mocks.deployment, latest_stage: { name: 'deploy', status: 'active' } }; return mocks.deployment; });
    mocks.candidateVerification.mockResolvedValue(true);
    expect(await executeCustomerPublication(args)).toBe('waiting');
    expect(mocks.direct).toHaveBeenCalledTimes(1);
    const saved = await getStore().getDoc<any>(jobPath);
    expect(saved.git_publication).toMatchObject({ deployment_id: 'deployment', deployment_recorded_at: expect.any(String) });
    return { saved, readable: () => { readable = true; complete(); } };
  }

  it('keeps waiting within the grace period and never finalizes again', async () => {
    const { saved, readable } = await finalizedInProgress();
    expect(await executeCustomerPublication(args)).toBe('waiting');
    expect(await executeCustomerPublication(args)).toBe('waiting');
    expect(mocks.direct).toHaveBeenCalledTimes(1);
    expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'running', phase: saved.phase, git_publication: { deployment_recorded_at: saved.git_publication.deployment_recorded_at } });
    // Found: the publication continues unchanged.
    readable();
    expect(await executeCustomerPublication(args)).toBe('ran');
    expect(mocks.direct).toHaveBeenCalledTimes(1);
    expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'succeeded', git_publication: { deployment_id: 'deployment' } });
  });

  it('fails clearly after the grace period, or at once for a job that recorded no time', async () => {
    const { saved } = await finalizedInProgress();
    await getStore().updateDoc(jobPath, { git_publication: { ...saved.git_publication, deployment_recorded_at: new Date(Date.now() - 6 * 60_000).toISOString() } });
    await executeCustomerPublication(args).catch(() => undefined);
    expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'failed', failure: { code: 'deployment_not_found' } });
    expect(mocks.direct).toHaveBeenCalledTimes(1);
    await getStore().updateDoc(jobPath, { status: 'running', failure: null, git_publication: { ...saved.git_publication, deployment_recorded_at: null } });
    await executeCustomerPublication(args).catch(() => undefined);
    expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'failed', failure: { code: 'deployment_not_found' }, error: expect.stringContaining('Cloudflare cannot find the deployment created for this publication') });
    expect(mocks.direct).toHaveBeenCalledTimes(1);
  });
});

it('searches for an accepted deployment before finalizing again once an earlier attempt saved its checks', async () => {
  await engineBuildFinished();
  const saved = (await getStore().getDoc<any>(jobPath)).git_publication;
  // The earlier attempt saved its checks and may have reached the POST; Pages lists nothing yet.
  await getStore().updateDoc(jobPath, { git_publication: { ...saved, static_checks_key: 'earlier-checks' } });
  mocks.direct.mockImplementation(async () => { complete(); return mocks.deployment; });
  mocks.candidateVerification.mockResolvedValue(true);
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(mocks.direct).toHaveBeenCalledTimes(1);
  expect(mocks.direct.mock.calls[0][3]).toEqual({ recover: true });
});

it('attaches and verifies the media host before the deployment replaces the live site', async () => {
  const store = getStore();
  await store.setDoc('organizations/org/publishing_private/build_engine', { status: 'ready', static_verification: true, node_version: BUILD_RUNTIME, revision: 'engine-1', account_id: 'a'.repeat(32) });
  await store.updateDoc(connectionPath('org', 'cloudflare'), { media_ready: true, encrypted_credentials: 'synthetic-reference', cloudflare: { account_id: 'a'.repeat(32), bucket: 'originals', public_bucket: 'public' } });
  await store.updateDoc(`${paths.pages('org', 'site')}/home`, { html_content: '<img src="https://media.example.com/photo.png" alt="Photo">' });
  await store.setDoc(`${paths.media('org', 'site')}/photo`, { filename: 'photo.png', mime_type: 'image/png', cdn_url: 'https://media.example.com/photo.png', sha256: 'c'.repeat(64), size_bytes: 12,
    storage: { provider: 'organization_r2', state: 'ready', account_id: 'a'.repeat(32), bucket: 'originals', key: 'photo.png' } });
  const domains = await getSiteDomains('org', 'site');
  await saveSiteDomains('org', 'site', { revision: domains.revision, website_host: 'www.example.com', media_host: 'media.example.org', media_path_prefix: '', dns_mode: 'automatic' });
  await store.updateDoc(siteDomainConfigPath('org', 'site'), { active: { website_host: 'www.example.com', media_host: 'media.example.org', media_path_prefix: '' } });
  const provider = mocks.cloudflare.getMockImplementation()!;
  mocks.cloudflare.mockImplementation(async (route, options) => route === `/accounts/${'a'.repeat(32)}/pages/projects/${project}` ? { name: project, production_branch: 'main' } : provider(route, options));
  mocks.enqueue.mockResolvedValue({ key: 'task' }); mocks.built.mockResolvedValue(null);
  expect(await executeCustomerPublication(args)).toBe('waiting');
  await store.setDoc('organizations/org/build_tasks/task', { status: 'completed', completed_at: Date.now() });
  mocks.built.mockResolvedValue({ task: {}, files: {}, direct: { format: 1, controls: {} } });
  mocks.verificationPlan.mockResolvedValue({ verification_checks_key: 'customer-checks', probe_checks_key: 'bounded-probes', static_controls_sha256: 'controls' });
  mocks.direct.mockImplementation(async () => { complete(); return mocks.deployment; });
  // The new media host does not serve the files yet: the live site must stay as it is.
  mediaDomains.mockResolvedValue(mediaPending('dns_missing'));
  expect(await executeCustomerPublication(args)).toBe('waiting');
  expect(mediaDomains).toHaveBeenCalledWith('org', expect.objectContaining({ media_host: 'media.example.org', delivery: 'r2' }), { reuseVerified: true, preparation: expect.stringMatching(/^[a-f0-9]{64}$/), domainRevision: expect.any(String), onProgress: expect.any(Function) });
  expect(mocks.direct).not.toHaveBeenCalled();
  const waiting = await store.getDoc<any>(jobPath);
  // The job names what remains instead of a bare phase.
  expect(waiting).toMatchObject({ status: 'running', phase: 'distributing media', media_delivery: { host: 'media.example.org', issue: 'dns_missing' },
    verification_message: expect.stringContaining('media.example.org has no public DNS answer yet') });
  expect(waiting.git_publication.public_media_receipt).toBeUndefined();
  // Once it serves them, the deployment goes ahead, and media is not prepared again.
  mediaDomains.mockClear(); mediaDomains.mockResolvedValue(mediaReady(3));
  mocks.probe.mockResolvedValue(true); mocks.candidateVerification.mockResolvedValue(true); mocks.verify.mockResolvedValue(true);
  await executeCustomerPublication(args);
  expect(mocks.direct).toHaveBeenCalledTimes(1);
  expect(mediaDomains).toHaveBeenCalledTimes(1);
  expect(mediaDomains.mock.invocationCallOrder[0]).toBeLessThan(mocks.direct.mock.invocationCallOrder[0]!);
  const done = await store.getDoc<any>(jobPath);
  expect(done.git_publication.public_media_receipt).toMatchObject({ scope: 'scope', checked: 3 });
  expect(done.media_delivery).toBeNull();
});

async function engineJobWithMedia() {
  const store = getStore();
  await store.setDoc('organizations/org/publishing_private/build_engine', { status: 'ready', static_verification: true, node_version: BUILD_RUNTIME, revision: 'engine-1', account_id: 'a'.repeat(32) });
  await store.updateDoc(connectionPath('org', 'cloudflare'), { media_ready: true, encrypted_credentials: 'synthetic-reference', cloudflare: { account_id: 'a'.repeat(32), bucket: 'originals', public_bucket: 'public' } });
  await store.updateDoc(`${paths.pages('org', 'site')}/home`, { html_content: '<img src="https://media.example.com/photo.png" alt="Photo">' });
  await store.setDoc(`${paths.media('org', 'site')}/photo`, { filename: 'photo.png', mime_type: 'image/png', cdn_url: 'https://media.example.com/photo.png', sha256: 'c'.repeat(64), size_bytes: 12,
    storage: { provider: 'organization_r2', state: 'ready', account_id: 'a'.repeat(32), bucket: 'originals', key: 'photo.png' } });
  const domains = await getSiteDomains('org', 'site');
  await saveSiteDomains('org', 'site', { revision: domains.revision, website_host: 'www.example.com', media_host: 'media.example.org', media_path_prefix: '', dns_mode: 'automatic' });
  await store.updateDoc(siteDomainConfigPath('org', 'site'), { active: { website_host: 'www.example.com', media_host: 'media.example.org', media_path_prefix: '' } });
  const provider = mocks.cloudflare.getMockImplementation()!;
  mocks.cloudflare.mockImplementation(async (route, options) => route === `/accounts/${'a'.repeat(32)}/pages/projects/${project}` ? { name: project, production_branch: 'main' } : provider(route, options));
  mocks.enqueue.mockResolvedValue({ key: 'task' }); mocks.built.mockResolvedValue(null);
  expect(await executeCustomerPublication(args)).toBe('waiting');
  await store.setDoc('organizations/org/build_tasks/task', { status: 'completed', completed_at: Date.now() });
  mocks.built.mockResolvedValue({ task: {}, files: {}, direct: { format: 1, controls: {} } });
  mocks.verificationPlan.mockResolvedValue({ verification_checks_key: 'customer-checks', probe_checks_key: 'bounded-probes', static_controls_sha256: 'controls' });
  mocks.direct.mockImplementation(async () => { complete(); return mocks.deployment; });
}

it('marks the site logo for its logo variants, and no other file', async () => {
  await getStore().updateDoc(paths.settings('org', 'site'), { logo: 'https://media.example.com/photo.png' });
  await engineJobWithMedia();
  const frozen = mocks.source.mock.calls[0][0];
  expect(frozen.media_manifest.entries).toEqual([expect.objectContaining({ id: 'photo', logo_source: true })]);
});

it('marks no logo source without a site logo', async () => {
  await engineJobWithMedia();
  const frozen = mocks.source.mock.calls[0][0];
  expect(frozen.media_manifest.entries.some((entry: any) => 'logo_source' in entry)).toBe(false);
});

it('marks a raster image for its mid variant, and not a vector or an image served as uploaded', async () => {
  const store = getStore();
  const stored = { sha256: 'd'.repeat(64), size_bytes: 12, storage: { provider: 'organization_r2', state: 'ready', account_id: 'a'.repeat(32), bucket: 'originals', key: 'mark.svg' } };
  await store.setDoc(`${paths.media('org', 'site')}/mark`, { ...stored, filename: 'mark.svg', mime_type: 'image/svg+xml', cdn_url: 'https://media.example.com/mark.svg' });
  await store.setDoc(`${paths.media('org', 'site')}/exact`, { ...stored, sha256: 'e'.repeat(64), filename: 'exact.png', mime_type: 'image/png', cdn_url: 'https://media.example.com/exact.png', use_original: true,
    storage: { ...stored.storage, key: 'exact.png' } });
  await engineJobWithMedia();
  await store.updateDoc(`${paths.pages('org', 'site')}/home`, {});
  const entries: any[] = mocks.source.mock.calls[0][0].media_manifest.entries;
  expect(entries.find(entry => entry.id === 'photo')).toMatchObject({ mid_source: true });
  for (const entry of entries.filter(entry => entry.id !== 'photo')) expect('mid_source' in entry).toBe(false);
});

it('freezes the share fallback plan into the source passed to any organization engine', async () => {
  await getStore().updateDoc(paths.page('org', 'site', 'home'), { og_image: 'https://media.example.com/photo.png' });
  await engineJobWithMedia();
  const frozen = mocks.source.mock.calls[0][0];
  expect(frozen.media_manifest.entries).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'photo', share_source: true })]));
  expect(frozen.media_manifest.share_fallback).toMatchObject({ format: 1, max_copies: 1, scope: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(frozen.publication_id).toMatch(/^[a-f0-9]{64}$/);
});

it('does not trust the earlier unchecked media flag when a job resumes', async () => {
  await engineJobWithMedia();
  // Core before this fix recorded the flag before preparing media (FC, November 2026).
  const job = await getStore().getDoc<any>(jobPath);
  await getStore().updateDoc(jobPath, { git_publication: { ...job.git_publication, public_media_prepared: true } });
  mediaDomains.mockResolvedValue(mediaPending('domain_pending'));
  expect(await executeCustomerPublication(args)).toBe('waiting');
  expect(mediaDomains).toHaveBeenCalledTimes(1);
  expect(mocks.direct).not.toHaveBeenCalled();
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'running', phase: 'distributing media', media_delivery: { issue: 'domain_pending' } });
  expect((await getSiteDomains('org', 'site')).state).not.toBe('live');
});

it('proves media before a Pages Git build is offered or marked live', async () => {
  const store = getStore();
  await store.updateDoc(connectionPath('org', 'cloudflare'), { media_ready: true, encrypted_credentials: 'synthetic-reference', cloudflare: { account_id: 'a'.repeat(32), bucket: 'originals', public_bucket: 'public' } });
  await store.updateDoc(`${paths.pages('org', 'site')}/home`, { html_content: '<img src="https://media.example.com/photo.png" alt="Photo">' });
  await store.setDoc(`${paths.media('org', 'site')}/photo`, { filename: 'photo.png', mime_type: 'image/png', cdn_url: 'https://media.example.com/photo.png', sha256: 'c'.repeat(64), size_bytes: 12,
    storage: { provider: 'organization_r2', state: 'ready', account_id: 'a'.repeat(32), bucket: 'originals', key: 'photo.png' } });
  const domains = await getSiteDomains('org', 'site');
  await saveSiteDomains('org', 'site', { revision: domains.revision, website_host: 'www.example.com', media_host: 'media.example.org', media_path_prefix: '', dns_mode: 'automatic' });
  await store.updateDoc(siteDomainConfigPath('org', 'site'), { active: { website_host: 'www.example.com', media_host: 'media.example.org', media_path_prefix: '' } });
  expect(await executeCustomerPublication(args)).toBe('waiting');
  complete(); mocks.probe.mockResolvedValue(true);
  // A certificate that is still being issued: the job waits and says so, the site is not marked live.
  mediaDomains.mockResolvedValue(mediaPending('certificate_pending'));
  expect(await executeCustomerPublication(args)).toBe('waiting');
  expect(await store.getDoc<any>(jobPath)).toMatchObject({ status: 'running', phase: 'distributing media', media_delivery: { issue: 'certificate_pending' } });
  expect(await store.getDoc<any>(paths.site('org', 'site'))).not.toMatchObject({ domain_status: 'live' });
  mediaDomains.mockResolvedValue(mediaReady(2));
  expect(await executeCustomerPublication(args)).toBe('ran');
  const done = await store.getDoc<any>(jobPath);
  expect(done).toMatchObject({ status: 'succeeded', media_delivery: null, verification_message: null });
  expect(done.git_publication.public_media_receipt).toMatchObject({ checked: 2 });
});

it('reports what remains when a failed media upload leaves the host without the file', async () => {
  await engineJobWithMedia();
  mediaDomains.mockResolvedValue(mediaPending('not_served'));
  expect(await executeCustomerPublication(args)).toBe('waiting');
  expect(mocks.direct).not.toHaveBeenCalled();
  // The observation limit fails the job with the remaining step, never as live.
  await getStore().updateDoc(jobPath, { observation_started_at: new Date(Date.now() - 46 * 60_000).toISOString() });
  await getStore().setDoc('organizations/org/build_tasks/task', { status: 'completed', completed_at: Date.now() - 46 * 60_000 });
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'failed', error: expect.stringContaining('media.example.org has no public DNS answer yet (not_served)') });
  expect(mocks.direct).not.toHaveBeenCalled();
});

it('names the public media check on the job, saves the redirect plan first and reads the snapshot once', async () => {
  await engineJobWithMedia();
  const store = getStore(), reads = vi.spyOn(store, 'getDoc');
  const phases: string[] = [];
  mediaDomains.mockImplementation(async (_org: string, _manifest: any, options: any) => {
    await options.onProgress({ done: 0, total: 1683 });
    phases.push((await store.getDoc<any>(jobPath)).phase);
    await options.onProgress({ done: 252, total: 1683 });
    const job = await store.getDoc<any>(jobPath);
    phases.push(job.phase);
    // Saved before the check: an attempt that dies during it does not plan the redirects again.
    expect(job.git_publication.bulk_redirects).toMatchObject({ count: 0 });
    return mediaPending('not_served');
  });
  expect(await executeCustomerPublication(args)).toBe('waiting');
  expect(phases).toEqual(['checking published media (0 of 1683)', 'checking published media (252 of 1683)']);
  expect(await store.getDoc<any>(jobPath)).toMatchObject({ phase: 'distributing media', media_delivery: { issue: 'not_served' } });
  const snapshotReads = () => reads.mock.calls.filter(([path]) => /\/snapshot_versions\/[a-f0-9]{64}\/chunks\/0000$/.test(String(path))).length;
  expect(snapshotReads()).toBe(1);
  // The next attempt checks media again (resuming from its saved checks) and then deploys.
  reads.mockClear(); mediaDomains.mockReset(); mediaDomains.mockResolvedValue(mediaReady(1683));
  mocks.probe.mockResolvedValue(true); mocks.candidateVerification.mockResolvedValue(true); mocks.verify.mockResolvedValue(true);
  await executeCustomerPublication(args);
  expect(mediaDomains).toHaveBeenCalledTimes(1);
  expect(mocks.direct).toHaveBeenCalledTimes(1);
  expect((await store.getDoc<any>(jobPath)).git_publication.public_media_receipt).toMatchObject({ checked: 1683 });
});

it('continues a media check that stopped at its per-run budget at once, and shows how far it is', async () => {
  await engineJobWithMedia();
  const info = vi.spyOn(console, 'info');
  mediaDomains.mockResolvedValue({ ready: false, scope: 'scope', checked: 1002, pending: { host: 'media.example.org', issue: 'checking', progress: { done: 1002, total: 3384 },
    message: 'Checked 1002 of 3384 media files; the check continues in a new run.' } });
  expect(await executeCustomerPublication(args)).toBe('waiting');
  expect(mocks.direct).not.toHaveBeenCalled();
  const job = await getStore().getDoc<any>(jobPath);
  // Progress, not a failure: no retry message, and the next run is due now without counting a poll.
  expect(job).toMatchObject({ status: 'running', phase: 'checking published media (1002 of 3384)', verification_message: null,
    media_delivery: { issue: 'checking', progress: { done: 1002, total: 3384 } }, continuation: { polls: 0 } });
  expect(job.continuation.due_at).toBeLessThanOrEqual(Date.now());
  const logged = info.mock.calls.map(([line]) => String(line)).find(line => line.includes('publication_media_pending'));
  expect(JSON.parse(logged!)).toMatchObject({ issue: 'checking', done: 1002, total: 3384, checked: 1002, error: null });
  info.mockRestore();
});

it('logs the request error of a media host that did not answer', async () => {
  await engineJobWithMedia();
  const info = vi.spyOn(console, 'info');
  mediaDomains.mockResolvedValue({ ready: false, scope: 'scope', checked: 0, pending: { host: 'media.example.org', issue: 'unreachable', url: 'https://media.example.org/photo.png',
    error: 'TimeoutError: The operation was aborted due to timeout', message: 'media.example.org did not answer https://media.example.org/photo.png (TimeoutError: The operation was aborted due to timeout).' } });
  expect(await executeCustomerPublication(args)).toBe('waiting');
  const logged = info.mock.calls.map(([line]) => String(line)).find(line => line.includes('publication_media_pending'));
  expect(JSON.parse(logged!)).toMatchObject({ host: 'media.example.org', issue: 'unreachable', http_status: null, error: 'TimeoutError: The operation was aborted due to timeout' });
  const job = await getStore().getDoc<any>(jobPath);
  expect(job).toMatchObject({ phase: 'distributing media', verification_message: expect.stringContaining('(TimeoutError: The operation was aborted due to timeout). Public verification will retry automatically.') });
  expect(job.continuation.polls).toBe(1);
  info.mockRestore();
});

it('stops a media check that keeps continuing after 45 minutes and says how far it got', async () => {
  await engineJobWithMedia();
  mediaDomains.mockResolvedValue({ ready: false, scope: 'scope', checked: 1002, pending: { host: 'media.example.org', issue: 'checking', progress: { done: 2004, total: 3384 },
    message: 'Checked 2004 of 3384 media files; the check continues in a new run.' } });
  expect(await executeCustomerPublication(args)).toBe('waiting');
  await getStore().updateDoc(jobPath, { observation_started_at: new Date(Date.now() - 46 * 60_000).toISOString() });
  await getStore().setDoc('organizations/org/build_tasks/task', { status: 'completed', completed_at: Date.now() - 46 * 60_000 });
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'failed', error: expect.stringContaining('while it checked published media (2004 of 3384 files)') });
});

it('stops the media check of an attempt that lost its lease', async () => {
  await engineJobWithMedia();
  let stopped: unknown;
  mediaDomains.mockImplementation(async (_org: string, _manifest: any, options: any) => {
    await getStore().updateDoc(`${paths.site('org', 'site')}/publishing_targets/main`, { lease_id: 'another-attempt' });
    try { await options.onProgress({ done: 0, total: 3 }); } catch (error) { stopped = error; throw error; }
    return mediaReady(3);
  });
  await executeCustomerPublication(args).catch(() => {});
  expect(stopped).toMatchObject({ code: 'publication_lease_lost' });
  expect(mocks.direct).not.toHaveBeenCalled();
});

it('requires an engine update before queuing a new shared publication on the legacy supervisor', async () => {
  await getStore().setDoc('organizations/org/publishing_private/build_engine', { status: 'ready', revision: 'old-engine', account_id: 'a'.repeat(32) });
  const provider = mocks.cloudflare.getMockImplementation()!;
  mocks.cloudflare.mockImplementation(async (route, options) => route === `/accounts/${'a'.repeat(32)}/pages/projects/${project}` ? { name: project, production_branch: 'main' } : provider(route, options));
  await executeCustomerPublication(args);
  expect(mocks.enqueue).not.toHaveBeenCalled();
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'failed', error: expect.stringContaining('Update the build engine') });
});

it('yields after freezing and Git publication and never recaptures intervening edits', async () => {
  expect(await executePublicationPhase(args)).toBe('continue');
  expect(mocks.push).not.toHaveBeenCalled();
  expect(mocks.github).not.toHaveBeenCalled();
  // Freezing only reads whether the Pages project adds a script to its HTML (Web Analytics).
  expect(mocks.cloudflare.mock.calls).toEqual([[expect.stringMatching(/\/pages\/projects\/[^/]+$/), { missing: true }]]);
  const first = await getStore().getDoc<any>(jobPath);
  expect(first).toMatchObject({ phase: 'source frozen', coordinator: { phase: 'source frozen', duration_ms: expect.any(Number) } });
  await getStore().updateDoc(paths.page('org', 'site', 'home'), { html_content: '<h1>Later draft edit</h1>' });
  expect(await executePublicationPhase(args)).toBe('continue');
  const uploaded = mocks.push.mock.calls[0][1].files['publication.json'];
  expect(uploaded).toContain('Frozen first version');
  expect(uploaded).not.toContain('Later draft edit');
  const frozen = await getStore().getDoc<any>(jobPath);
  expect(frozen.git_publication.snapshot_digest).toBe(first.git_publication.snapshot_digest);
  expect(await executePublicationPhase(args)).toBe('waiting');
  expect(mocks.push).toHaveBeenCalledTimes(1);
});

it('stops a stale attempt before pushing its prepared tree and preserves the new owner', async () => {
  await executePublicationPhase(args);
  const targetPath = `${paths.site('org', 'site')}/publishing_targets/main`;
  mocks.source.mockImplementationOnce(async frozen => {
    await getStore().updateDoc(targetPath, { lease_id: 'new-worker', lease_until: Date.now() + 300000 });
    return { 'publication.json': JSON.stringify(frozen) };
  });
  expect(await executePublicationPhase(args)).toBe('deferred');
  expect(mocks.push).not.toHaveBeenCalled();
  expect(await getStore().getDoc(jobPath)).toMatchObject({ status: 'running' });
  expect(await getStore().getDoc(targetPath)).toMatchObject({ lease_id: 'new-worker' });
});

it.each(['cloudflare', 'github'] as const)('observes a queued %s build without regenerating source or probing hosting', async provider => {
  await executePublicationPhase(args);
  const job = await getStore().getDoc<any>(jobPath);
  await getStore().updateDoc(jobPath, { git_publication: { ...job.git_publication, build_task_key: 'task', build_provider: provider } });
  const { buildTasksPath } = await import('../../lib/builds/queue');
  await getStore().setDoc(`${buildTasksPath('org')}/task`, { status: 'running', deadline: Date.now() + 600000, media_total: 337, media_cursor: 200 });
  mocks.built.mockResolvedValueOnce(null);
  vi.clearAllMocks();
  expect(await executePublicationPhase(args)).toBe('waiting');
  expect(mocks.built).toHaveBeenCalledWith('org', 'task');
  expect(mocks.github).not.toHaveBeenCalled(); expect(mocks.cloudflare).not.toHaveBeenCalled();
  expect(mocks.source).not.toHaveBeenCalled(); expect(mocks.push).not.toHaveBeenCalled();
  expect(await getStore().getDoc(jobPath)).toMatchObject({ phase: 'preparing media: 200 of 337 files ready; continuing automatically' });
});

it('retries temporary provider failures from the saved source instead of accepting later edits', async () => {
  await executePublicationPhase(args);
  const frozen = await getStore().getDoc<any>(jobPath);
  mocks.github.mockRejectedValueOnce(new ProviderError('GitHub', 503));
  expect(await executePublicationPhase(args)).toBe('waiting');
  expect(await getStore().getDoc(jobPath)).toMatchObject({ status: 'running', coordinator_retries: 1 });
  await getStore().updateDoc(paths.page('org', 'site', 'home'), { html_content: 'Must not leak into the retry' });
  expect(await executePublicationPhase(args)).toBe('continue');
  expect(mocks.push.mock.calls.at(-1)![1].files['publication.json']).not.toContain('Must not leak');
  expect(await getStore().getDoc(jobPath)).toMatchObject({ coordinator_retries: 0, git_publication: { snapshot_digest: frozen.git_publication.snapshot_digest } });
});

// moveria-de (2026-11-11, mwcbqz21w1hzdd): a new Worker release froze the job, the release it
// replaced took the next step and did not have the new renderer: publication_internal_error.
it('stores the renderer before the frozen source is saved, so any Worker release can continue the job', async () => {
  await executePublicationPhase(args);
  const frozen = await getStore().getDoc<any>(jobPath);
  expect(frozen.git_publication.snapshot_digest).toBeDefined();
  expect(mocks.freezeRenderer).toHaveBeenCalledWith('a'.repeat(40));
});
it('waits and retries a step that reached a Worker release without the frozen renderer', async () => {
  await executePublicationPhase(args);
  mocks.source.mockRejectedValueOnce(new ConnectionError('The original publication renderer is unavailable.', 503, 'publication_renderer_unavailable', { retryable: true }));
  expect(await executePublicationPhase(args)).toBe('waiting');
  expect(await getStore().getDoc(jobPath)).toMatchObject({ status: 'running', coordinator_retries: 1 });
  expect(await executePublicationPhase(args)).toBe('continue');
  expect(await getStore().getDoc(jobPath)).toMatchObject({ status: 'running', coordinator_retries: 0 });
});

it('resumes a timed-out public verification through the same job without provider mutations or a new build', async () => {
  await executeCustomerPublication(args); complete(); mocks.probe.mockResolvedValue(true);
  await executeCustomerPublication(args);
  const store = getStore(), original = await store.getDoc<any>(jobPath);
  const publication = { ...original.git_publication, build_task_key: 'finished-build', verification_task_key: 'finished-verification', static_checks_key: 'full', probe_checks_key: 'probes', project_prepared: true };
  await store.updateDoc(jobPath, { status: 'failed', phase: 'failed', failure: { code: 'publication_observation_timeout', stage: 'waiting for updated static files' }, git_publication: publication });
  for (const key of ['finished-build', 'finished-verification']) await store.setDoc(`organizations/org/build_tasks/${key}`, { status: 'completed', identity: { org_id: 'org', site_id: 'site', version_id: 'main', job_id: 'job', publication_id: publication.publication_id, commit: publication.commit } });
  const { retryPublicationVerification } = await import('../../lib/publishing/verification-retry');
  expect(await retryPublicationVerification('org', 'site', 'job', 'main')).toMatchObject({ job_id: 'job', verification_only: true });
  const resumed = await store.getDoc<any>(jobPath);
  expect(resumed).toMatchObject({ status: 'running', git_publication: publication });
  expect(resumed.started_at).toBe(original.started_at);
  expect(resumed.verification_retry.failure.code).toBe('publication_observation_timeout');
  expect(await retryPublicationVerification('org', 'site', 'job', 'main')).toMatchObject({ already_running: true });
  for (const mock of [mocks.push, mocks.source, mocks.enqueue, mocks.direct, mocks.cloudflare]) mock.mockClear();
  mocks.verify.mockResolvedValue(false);
  expect(await executePublicationPhase(args)).toBe('waiting');
  expect((await store.getDoc<any>(jobPath)).status).toBe('running');
  mocks.verify.mockResolvedValue(true);
  expect(await executePublicationPhase(args)).toBe('ran');
  expect(await store.getDoc<any>(jobPath)).toMatchObject({ status: 'succeeded', phase: 'live', git_publication: publication });
  expect(await store.getDoc<any>(paths.version('org', 'site', 'main'))).toMatchObject({ last_deployed_content_at: publication.content_cutoff });
  for (const mock of [mocks.push, mocks.source, mocks.enqueue, mocks.direct, mocks.cloudflare]) expect(mock).not.toHaveBeenCalled();
});

it('freezes a www redirect host, switches it after approval with the apex and verifies its 301 before going live', async () => {
  const store = getStore();
  const active = { website_host: 'old.example.com', media_host: null, media_path_prefix: '' };
  await store.updateDoc(siteDomainConfigPath('org', 'site'), { active });
  const saved = await getSiteDomains('org', 'site');
  await saveSiteDomains('org', 'site', { revision: saved.revision, website_host: 'moveria.se', redirect_hosts: ['www.moveria.se'], dns_mode: 'automatic' });
  const www: Array<Record<string, unknown>> = [{ id: 'www-a', type: 'A', name: 'www.moveria.se', content: '203.0.113.7', proxied: false }];
  let ruleset: any = null;
  const provider = mocks.cloudflare.getMockImplementation()!;
  mocks.cloudflare.mockImplementation(async (route: string, options?: any) => {
    if (route.startsWith('/zones?') && route.includes('moveria.se')) return route.includes('name=moveria.se') ? [{ id: 'zone', name: 'moveria.se', status: 'active', account: { id: 'a'.repeat(32) } }] : [];
    if (route === '/zones/zone/ssl/verification') return [{ certificate_status: 'active' }];
    if (route === '/zones/zone/rulesets/phases/http_request_dynamic_redirect/entrypoint') return ruleset;
    if (route === '/zones/zone/rulesets' && options?.method === 'POST') { ruleset = { id: 'rs', rules: options.body.rules }; return ruleset; }
    if (route.startsWith('/zones/zone/dns_records?name=www.moveria.se')) return www;
    if (route === '/zones/zone/dns_records/www-a' && options?.method === 'PATCH') { www.splice(0, 1, { ...www[0], ...options.body }); return {}; }
    if (route.startsWith('/zones/zone/dns_records?name=moveria.se')) return [{ id: 'apex', name: 'moveria.se', type: 'CNAME', content: `${project}.pages.dev`, proxied: true }];
    return provider(route, options);
  });
  await prepareFromCurrentPublication();
  await executeCustomerPublication(args);
  const frozen = JSON.parse(mocks.push.mock.calls[0][1].files['publication.json']);
  expect(frozen.reference_mapping.website_origins).toContain('https://www.moveria.se');
  expect((await store.getDoc<any>(jobPath)).git_publication.redirect_hosts).toEqual(['www.moveria.se']);
  complete(mocks.push.mock.calls[0][1].branch); mocks.probe.mockResolvedValue(true);
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(await store.getDoc<any>(jobPath)).toMatchObject({ phase: 'awaiting domain cutover approval', dns_requirements: expect.arrayContaining([expect.objectContaining({ type: 'A', name: 'www.moveria.se', content: '192.0.2.1', proxied: true })]) });
  // The rule exists while www is still DNS only at the old host; the record waits for approval.
  expect(ruleset.rules[0]).toMatchObject({ expression: 'http.host eq "www.moveria.se"', action: 'redirect' });
  expect(www[0]).toMatchObject({ content: '203.0.113.7', proxied: false });
  const prepared = await getSiteDomains('org', 'site');
  expect(prepared.redirect_preparations).toEqual([expect.objectContaining({ hostname: 'www.moveria.se', action: 'approve_cutover', certificate_ready: true, rule: expect.objectContaining({ status: 'configured' }) })]);
  await store.updateDoc(siteDomainConfigPath('org', 'site'), { cutover_approved_revision: prepared.revision, approved_preparation: prepared.preparation, approved_redirect_preparations: prepared.redirect_preparations });
  expect((await store.getDoc<any>(jobPath)).git_publication.branch).toBe('main');
  redirectProbe.mockResolvedValueOnce({ ok: false, status: 200, location: null });
  expect(await executeCustomerPublication(args)).toBe('waiting');
  expect(www[0]).toMatchObject({ type: 'A', content: '192.0.2.1', proxied: true });
  expect(await store.getDoc<any>(jobPath)).toMatchObject({ status: 'running', phase: 'waiting for www.moveria.se to redirect to moveria.se', verification_message: expect.stringContaining('must answer 301') });
  expect(redirectProbe).toHaveBeenLastCalledWith('www.moveria.se', 'moveria.se', expect.any(String));
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(await store.getDoc<any>(jobPath)).toMatchObject({ status: 'succeeded', deploy_url: 'https://moveria.se', redirect_checks: [expect.objectContaining({ host: 'www.moveria.se', ok: true })] });
  expect((await getSiteDomains('org', 'site')).active).toEqual({ website_host: 'moveria.se', media_host: null, media_path_prefix: '', redirect_hosts: ['www.moveria.se'] });
});

it('stops a redirect change with a conflicting zone rule before asking for approval', async () => {
  const store = getStore();
  await store.updateDoc(siteDomainConfigPath('org', 'site'), { active: { website_host: 'www.example.com', media_host: null, media_path_prefix: '' } });
  const saved = await getSiteDomains('org', 'site');
  await saveSiteDomains('org', 'site', { revision: saved.revision, website_host: 'www.example.com', redirect_hosts: ['example.com'], dns_mode: 'automatic' });
  const { redirectRuleSpec } = await import('../../lib/publishing/redirect-hosts');
  const spec = redirectRuleSpec('example.com', 'www.example.com', 'example.com');
  const provider = mocks.cloudflare.getMockImplementation()!;
  mocks.cloudflare.mockImplementation(async (route: string, options?: any) => {
    if (route.startsWith('/zones?')) return route.includes('name=example.com') ? [{ id: 'zone', name: 'example.com', status: 'active', account: { id: 'a'.repeat(32) } }] : [];
    if (route === '/zones/zone/ssl/verification') return [{ certificate_status: 'active' }];
    if (route === '/zones/zone/rulesets/phases/http_request_dynamic_redirect/entrypoint') return { id: 'rs', rules: [{ ref: spec.ref, action: 'redirect', expression: spec.expression, action_parameters: { from_value: { target_url: { value: 'https://elsewhere.example' }, status_code: 302 } } }] };
    if (route.startsWith('/zones/zone/dns_records?name=example.com')) return [{ id: 'apex', type: 'A', content: '192.0.2.44', proxied: false }];
    if (route.startsWith('/zones/zone/dns_records?name=www.example.com')) return [{ id: 'dns', name: new URL('https://api.invalid'+route).searchParams.get('name') ?? 'www.example.com', type: 'CNAME', content: `${project}.pages.dev`, proxied: true }];
    return provider(route, options);
  });
  await prepareFromCurrentPublication();
  await executeCustomerPublication(args);
  complete(mocks.push.mock.calls[0][1].branch); mocks.probe.mockResolvedValue(true);
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(await store.getDoc<any>(jobPath)).toMatchObject({ status: 'running', phase: 'awaiting domain cutover approval' });
  expect(await getSiteDomains('org','site')).toMatchObject({state:'preparing',redirect_preparations:[{blocker:{code:'redirect_rule_conflict'}}]});
  expect(mocks.cloudflare.mock.calls.some(([route, options]) => route.includes('/rulesets') && options?.method)).toBe(false);
  expect(mocks.cloudflare.mock.calls.some(([route, options]) => route.includes('/dns_records') && options?.method)).toBe(false);
});


async function installSyntheticDerivation() {
  const runtime = { installation_id: 'app', extension_id: 'org.example.provider', version: '1.0.0', public_config: { mapping: 'frozen' } };
  mocks.runtime.extensions.installations = [runtime];
  await getStore().setDoc(paths.extensionInstallation('org', 'site', 'app'), { id: 'app', developer_org_id: 'developer', extension_id: runtime.extension_id,
    status: 'enabled', granted_scopes: ['content:read'] });
  await getStore().setDoc(paths.extensionVersion('developer', runtime.extension_id, '1.0.0'), { status: 'published', manifest: {
    id: runtime.extension_id, version: '1.0.0', api: { base_url: 'https://provider.example/v1' },
    build_derivation: { input_format: 'frozen_publication_v1', path: '/derive', sources: ['example.records'], required: true },
  } });
  mocks.derive.mockImplementation(async (_url, request) => {
    const { derivationInputDigest } = await import('../../lib/publishing/build-derivation');
    const body = JSON.parse(request.bodyJson);
    return { status: 200, data: { input_digest: derivationInputDigest(body),
      sources: [{ id: 'example.records', records: [{ id: 'home', text: body.content.pages[0].title }] }],
      receipts: [{ kind: 'records', id: 'all', count: body.content.pages.length }] } };
  });
}
it.each(['cloudflare', 'github'] as const)('freezes derived output once before dispatch to %s and preserves live output on provider failure', async provider => {
  await installSyntheticDerivation();
  const store = getStore();
  await store.setDoc('organizations/org/publishing/build_selection', { provider, revision: 'selected' });
  await store.setDoc(`organizations/org/publishing_private/${provider === 'github' ? 'github_build_engine' : 'build_engine'}`, {
    status: 'ready', static_verification: true, node_version: BUILD_RUNTIME, provider, revision: 'engine', account_id: 'a'.repeat(32),
  });
  const cf = mocks.cloudflare.getMockImplementation()!;
  mocks.cloudflare.mockImplementation(async (route, options) => route === `/accounts/${'a'.repeat(32)}/pages/projects/${project}`
    ? { name: project, production_branch: 'main' } : cf(route, options));
  mocks.enqueue.mockResolvedValue({ key: 'derived-task' }); mocks.built.mockResolvedValue(null);
  expect(await executePublicationPhase(args)).toBe('continue');
  await store.updateDoc(paths.page('org', 'site', 'home'), { title: 'Concurrent edit' });
  expect(await executeCustomerPublication(args)).toBe('waiting');
  expect(mocks.derive).toHaveBeenCalledTimes(1);
  const frozen = JSON.parse(mocks.push.mock.calls[0][1].files['publication.json']);
  expect(frozen.derived['example.records']).toEqual([{ id: 'home', text: 'Home' }]);
  expect(frozen.pages[0].title).toBe('Home');
  expect(frozen.derivation.cache_keys.app).toMatch(/^[a-f0-9]{32}$/);
  // Finish the synthetic job without activating it, then exercise a new failure.
  await store.updateDoc(jobPath, { status: 'failed' });
  await store.updateDoc(`${paths.site('org', 'site')}/publishing_targets/main`, { job_id: null, lease_id: null, lease_until: 0 });
  const failedArgs = { ...args, jobId: 'failed-derivation' };
  await store.setDoc(paths.deploy('org', 'site', failedArgs.jobId), { version_id: 'main', status: 'queued', environment: 'production' });
  const before = await store.getDoc(paths.site('org', 'site'));
  mocks.derive.mockResolvedValue({ status: 422, data: { error: 'Mapped field is missing' } });
  await executePublicationPhase(failedArgs);
  expect(await store.getDoc(paths.deploy('org', 'site', failedArgs.jobId))).toMatchObject({ status: 'failed', failure: { code: 'publication_derivation_failed' }, error: expect.stringContaining('Mapped field is missing') });
  expect(await store.getDoc(paths.site('org', 'site'))).toEqual(before);
  expect(mocks.push).toHaveBeenCalledTimes(1); expect(mocks.enqueue).toHaveBeenCalledTimes(1);
});


it('publishes to the active host without touching declared future hosts', async () => {
  const store=getStore();
  await store.updateDoc(siteDomainConfigPath('org','site'),{active:{website_host:'old.example.com',media_host:null,media_path_prefix:''}});
  await executeCustomerPublication(args);
  const frozen=JSON.parse(mocks.push.mock.calls[0][1].files['publication.json']);
  expect(frozen.site_url).toBe('https://old.example.com');
  expect(mocks.push.mock.calls[0][1].branch).toBe('main');
  // Editing future configuration while this build is in flight cannot invalidate it.
  const initial=await getSiteDomains('org','site');
  await saveSiteDomains('org','site',{revision:initial.revision,website_host:'newer.example.com',dns_mode:'external'});
  complete();mocks.probe.mockResolvedValue(true);await executeCustomerPublication(args);
  expect(await store.getDoc(jobPath)).toMatchObject({status:'succeeded',deploy_url:'https://old.example.com'});
  expect(await getSiteDomains('org','site')).toMatchObject({active:{website_host:'old.example.com'},desired:{website_host:'newer.example.com'},candidate:null,state:'declared'});
  expect(mocks.cloudflare.mock.calls.some(([route])=>route.includes('newer.example.com'))).toBe(false);
});

it('publishes first to the temporary address even when future hosts have been entered', async () => {
  await getStore().updateDoc(siteDomainConfigPath('org','site'),{active:null});
  const {getOrganizationDomains,saveOrganizationDomains}=await import('../../lib/publishing/domain-config');
  const organization=await getOrganizationDomains('org');
  await saveOrganizationDomains('org',{revision:organization.revision,sites_domain:'sites.example.com',media_host:'media.example.com',dns_mode:'automatic'});
  await executeCustomerPublication(args);
  const frozen=JSON.parse(mocks.push.mock.calls[0][1].files['publication.json']);
  expect(frozen.site_url).toBe(`https://site-${prefix}.sites.example.com`);
  expect(frozen.robots_blocked).toBe(true);
  expect(frozen.settings.sitewide_noindex).toBe(true);
  expect((await getSiteDomains('org','site')).desired.website_host).toBe('www.example.com');
  complete(); mocks.probe.mockResolvedValue(true); await executeCustomerPublication(args);
  expect(await getStore().getDoc(jobPath)).toMatchObject({status:'succeeded'});
  await getStore().setDoc(paths.deploy('org','site','second-temporary'), {version_id:'main',status:'queued'});
  mocks.deployment=null; mocks.probe.mockResolvedValue(false);
  await executeCustomerPublication({...args,jobId:'second-temporary'});
  const next = JSON.parse(mocks.push.mock.lastCall![1].files['publication.json']);
  expect(next.site_url).toBe(frozen.site_url);
  expect(next.robots_blocked).toBe(true);
});

it('reports noindex from the prepared published snapshot rather than later CMS settings', async () => {
  await getStore().updateDoc(siteDomainConfigPath('org','site'),{active:{website_host:'old.example.com',media_host:null,media_path_prefix:''}});
  await getStore().updateDoc(paths.settings('org','site'),{sitewide_noindex:true});
  await prepareFromCurrentPublication();
  await getStore().updateDoc(paths.settings('org','site'),{sitewide_noindex:false});
  await executeCustomerPublication(args); complete(mocks.push.mock.calls[0][1].branch); mocks.probe.mockResolvedValue(true);
  await executeCustomerPublication(args);
  expect((await getSiteDomains('org','site')).candidate).toMatchObject({sitewide_noindex:true,robots_blocked:false});
});

it('clears authored noindex in the prepared snapshot when preparation was confirmed to disable it', async () => {
  await getStore().updateDoc(siteDomainConfigPath('org','site'),{active:{website_host:'old.example.com',media_host:null,media_path_prefix:''}});
  await getStore().updateDoc(paths.settings('org','site'),{sitewide_noindex:true,sitewide_nofollow:true,scripts_head:'<meta name="robots" content="noindex, noarchive">'});
  await prepareFromCurrentPublication();
  await getStore().updateDoc(jobPath,{clear_authored_noindex:true});
  await executeCustomerPublication(args);
  const frozen=JSON.parse(mocks.push.mock.calls[0][1].files['publication.json']);
  expect(frozen).toMatchObject({authored_noindex:false,robots_blocked:false});
  expect(frozen.settings).toMatchObject({sitewide_noindex:false,sitewide_nofollow:false,scripts_head:'<meta name="robots" content="noarchive">'});
});

it('keeps future origins in normal publications before DNS and refreshes the main receipt', async () => {
  const store=getStore();
  await store.updateDoc(siteDomainConfigPath('org','site'),{active:{website_host:'old.example.com',media_host:null,media_path_prefix:''}});
  await prepareFromCurrentPublication(); await executeCustomerPublication(args);
  complete(mocks.push.mock.calls[0][1].branch); mocks.probe.mockResolvedValue(true); await executeCustomerPublication(args);
  const prepared=await getSiteDomains('org','site');
  expect(prepared.state).toBe('ready_to_switch');
  const {prepareDomainTransition} = await import('../../lib/publishing/domain-transition');
  expect(await prepareDomainTransition('org','site',{revision:prepared.revision})).toMatchObject({job_id:args.jobId,reused_candidate:true});
  expect((await store.getDoc<any>(`${paths.site('org','site')}/publishing_targets/main`)).job_id).toBeNull();
  await store.updateDoc(paths.page('org','site','home'),{html_content:'<h1>New current content</h1>'});
  const next={...args,jobId:'current-update'};
  await store.setDoc(paths.deploy('org','site',next.jobId),{version_id:'main',status:'queued'});
  mocks.deployment=null; mocks.probe.mockResolvedValue(false);
  await executeCustomerPublication(next); complete(); mocks.probe.mockResolvedValue(true); await executeCustomerPublication(next);
  expect(await store.getDoc(paths.deploy('org','site',next.jobId))).toMatchObject({status:'running',phase:'awaiting domain cutover approval',deploy_url:'https://old.example.com'});
  const updated=await getSiteDomains('org','site');
  expect(updated).toMatchObject({state:'ready_to_switch',published:{hosts:{website_host:'www.example.com'}},candidate:{job_id:'current-update'}});
  expect(updated.candidate!.id).not.toBe(prepared.candidate!.id);
  expect(JSON.parse(mocks.push.mock.calls.at(-1)![1].files['publication.json']).site_url).toBe('https://www.example.com');
  expect(await prepareDomainTransition('org','site',{revision:updated.revision})).toMatchObject({job_id:'current-update',reused_candidate:true});
  const {approveDomainCutover}=await import('../../lib/publishing/domain-config');
  await expect(approveDomainCutover('org','site',{revision:prepared.revision,candidate_id:prepared.candidate!.id})).rejects.toMatchObject({code:'domain_revision_conflict'});
  expect(await store.getDoc(jobPath)).toMatchObject({status:'succeeded',phase:'replaced by newer publication'});
});


it('rejects a superseded source before freezing or pushing a domain preparation', async () => {
  await getStore().updateDoc(jobPath, { publication_intent: 'domain_prepare', source_publication: { publication_id: 'older' } });
  await getStore().setDoc(`${paths.site('org', 'site')}/publishing_targets/main`, { job_id: null, lease_until: 0, last_publication: { publication_id: 'newer' } });
  await executeCustomerPublication(args);
  expect(await getStore().getDoc(jobPath)).toMatchObject({ status: 'failed', failure: { code: 'domain_candidate_outdated' } });
  expect(mocks.push).not.toHaveBeenCalled();
});

it('requires explicit preparation instead of resuming an older automatically retargeted job', async () => {
  await getStore().updateDoc(siteDomainConfigPath('org', 'site'), { active: { website_host: 'old.example.com', media_host: null, media_path_prefix: '' } });
  await prepareFromCurrentPublication();
  await executeCustomerPublication(args);
  const current = await getStore().getDoc<any>(jobPath);
  await getStore().updateDoc(jobPath, { publication_intent: null, git_publication: { ...current.git_publication, destination: null } });
  mocks.push.mockClear();
  await executeCustomerPublication(args);
  expect(await getStore().getDoc(jobPath)).toMatchObject({ status: 'failed', failure: { code: 'explicit_domain_preparation_required' } });
  expect(mocks.push).not.toHaveBeenCalled();
});

it('does not apply newly saved origins during a normal edit of the pending main publication', async () => {
  const store = getStore();
  await store.updateDoc(siteDomainConfigPath('org','site'), {active:{website_host:'old.example.com',media_host:null,media_path_prefix:''}});
  await prepareFromCurrentPublication(); await executeCustomerPublication(args);
  complete(); mocks.probe.mockResolvedValue(true); await executeCustomerPublication(args);
  const prepared = await getSiteDomains('org','site');
  await saveSiteDomains('org','site', { revision: prepared.revision, website_host:'later.example.com', dns_mode:'automatic' });
  await store.updateDoc(paths.page('org','site','home'),{html_content:'<h1>Another update</h1>'});
  const next = {...args,jobId:'next-edit'};
  await store.setDoc(paths.deploy('org','site',next.jobId),{version_id:'main',status:'queued'});
  mocks.deployment=null; mocks.probe.mockResolvedValue(false); mocks.cloudflare.mockClear();
  await executeCustomerPublication(next); complete(); mocks.probe.mockResolvedValue(true); await executeCustomerPublication(next);
  expect(await store.getDoc(paths.deploy('org','site',next.jobId))).toMatchObject({status:'succeeded',deploy_url:'https://old.example.com'});
  expect(await getSiteDomains('org','site')).toMatchObject({desired:{website_host:'later.example.com'},published:{hosts:{website_host:'www.example.com'}},candidate:null});
  expect(JSON.parse(mocks.push.mock.calls.at(-1)![1].files['publication.json']).site_url).toBe('https://www.example.com');
  expect(mocks.cloudflare.mock.calls.some(([route,options])=>route.includes('/dns_records') && options?.method)).toBe(false);
});

it('waits for an actively approved DNS switch instead of replacing its artifact', async () => {
  const store = getStore();
  await store.updateDoc(siteDomainConfigPath('org','site'),{state:'distributing',candidate:{id:'approved',job_id:'dns-job'}});
  expect(await executeCustomerPublication(args)).toBe('deferred');
  expect(await store.getDoc(jobPath)).toMatchObject({waiting_for_job_id:'dns-job',phase:'waiting for the domain traffic switch'});
  expect((await store.getDoc<any>(`${paths.site('org','site')}/publishing_targets/main`)).job_id).toBeNull();
  expect(mocks.push).not.toHaveBeenCalled();
});

it('retains the main origins when domain setup fails after replacing the artifact', async () => {
  const store=getStore();
  await store.updateDoc(siteDomainConfigPath('org','site'),{active:{website_host:'old.example.com',media_host:null,media_path_prefix:''}});
  await prepareFromCurrentPublication(); await executeCustomerPublication(args);
  complete(); mocks.probe.mockResolvedValue(true);
  const provider=mocks.cloudflare.getMockImplementation()!;
  mocks.cloudflare.mockImplementation(async (route,options)=> {
    if(route.includes('/domains/')) throw new ProviderError('Cloudflare',403,[9109]);
    return provider(route,options);
  });
  await executeCustomerPublication(args);
  expect(await store.getDoc(jobPath)).toMatchObject({status:'failed'});
  const domains=await getSiteDomains('org','site');
  expect(domains).toMatchObject({active:{website_host:'old.example.com'},published:{hosts:{website_host:'www.example.com'}}});
  const {activePublicationDomains}=await import('../../lib/publishing/domain-config');
  expect(activePublicationDomains(domains).desired.website_host).toBe('www.example.com');
});

it('requires fresh approval after a failed switch even when the embedded origins are unchanged', async () => {
  const store=getStore();
  await store.updateDoc(siteDomainConfigPath('org','site'),{active:{website_host:'old.example.com',media_host:null,media_path_prefix:''}});
  await prepareFromCurrentPublication(); await executeCustomerPublication(args);
  complete(); mocks.probe.mockResolvedValue(true); await executeCustomerPublication(args);
  const before=await getSiteDomains('org','site');
  const previous=(await store.getDoc<any>(`${paths.site('org','site')}/publishing_targets/main`)).last_publication;
  await store.updateDoc(siteDomainConfigPath('org','site'),{state:'failed',rollback_status:'rolled_back',cutover_approved_revision:before.revision,approved_preparation:before.preparation});
  const next={...args,jobId:'after-rollback'};
  await store.setDoc(paths.deploy('org','site',next.jobId),{status:'queued',version_id:'main',publication_intent:'domain_prepare',domain_revision:before.revision,source_publication:previous});
  mocks.deployment=null; mocks.probe.mockResolvedValue(false); mocks.cloudflare.mockClear();
  await executeCustomerPublication(next); complete(); mocks.probe.mockResolvedValue(true); await executeCustomerPublication(next);
  const after=await getSiteDomains('org','site');
  expect(after.candidate!.id).not.toBe(before.candidate!.id);
  expect(after).toMatchObject({state:'ready_to_switch',cutover_approved_revision:null});
  expect(await store.getDoc(paths.deploy('org','site',next.jobId))).toMatchObject({phase:'awaiting domain cutover approval'});
  expect(mocks.cloudflare.mock.calls.some(([route,options])=>route.includes('/dns_records') && options?.method)).toBe(false);
});

it('finishes legacy previous-host redirects through normal publication after public verification', async () => {
  const old = 'site-123.sites.example.com';
  await getStore().updateDoc(siteDomainConfigPath('org', 'site'), { media_aliases: [{ website_host: old, media_host: null, media_path_prefix: '' }] });
  const provider = mocks.cloudflare.getMockImplementation()!;
  const rules: any[] = [];
  mocks.cloudflare.mockImplementation(async (route, options) => {
    if (route.includes('/rulesets')) {
      if (!options?.method) return { id: 'ruleset', rules: structuredClone(rules) };
      expect(mocks.probe.mock.calls.some(([origin]) => origin === 'https://www.example.com')).toBe(true);
      rules.push(options.body);
      return { id: 'new-rule' };
    }
    return provider(route, options);
  });
  await executeCustomerPublication(args);
  expect(rules).toHaveLength(0);
  complete(); mocks.probe.mockResolvedValue(true);
  await executeCustomerPublication(args);
  expect(await getStore().getDoc(jobPath)).toMatchObject({ status: 'succeeded' });
  expect(rules).toHaveLength(1);
  expect(rules[0]).toMatchObject({ ref: expect.stringMatching(/^typeroll_previous_t_/), expression: `http.host in {"${old}"}`, action_parameters: { from_value: { status_code: 301, preserve_query_string: true } } });
  expect((await getSiteDomains('org', 'site')).previous_hosts).toMatchObject([{ host: old, mode: 'redirect', status: 'verified' }]);
  expect(mocks.cloudflare.mock.calls.some(([route, options]) => route.includes('/dns_records') && options?.method)).toBe(false);
  expect(mocks.push).toHaveBeenCalledTimes(1);
  // Reach the stable unchanged snapshot, then model a permission repair after
  // an earlier noindex fallback. Finishing retirement must not push/build again.
  let unchanged = false;
  for (let i = 0; i < 3 && !unchanged; i++) {
    const next = { ...args, jobId: `repeat-${i}` };
    await getStore().setDoc(paths.deploy('org', 'site', next.jobId), { version_id: 'main', status: 'queued', environment: 'production', started_at: new Date().toISOString() });
    await executeCustomerPublication(next);
    unchanged = (await getStore().getDoc<any>(paths.deploy('org', 'site', next.jobId))).phase === 'unchanged';
  }
  expect(unchanged).toBe(true);
  rules.length = 0;
  await getStore().updateDoc(siteDomainConfigPath('org', 'site'), { previous_hosts: [{ host: old, target_host: 'www.example.com', mode: 'noindex', status: 'warning' }] });
  const repair = { ...args, jobId: 'repair' }, pushes = mocks.push.mock.calls.length;
  await getStore().setDoc(paths.deploy('org', 'site', repair.jobId), { version_id: 'main', status: 'queued', environment: 'production', started_at: new Date().toISOString() });
  await executeCustomerPublication(repair);
  expect((await getStore().getDoc<any>(paths.deploy('org', 'site', repair.jobId))).status).toBe('succeeded');
  expect(rules).toHaveLength(1);
  expect(mocks.push).toHaveBeenCalledTimes(pushes);
});

it('makes the www counterpart of the live website host redirect on a normal publication, without a rebuild or DNS change', async () => {
  // As on autopilot.se: the apex is a custom domain of the same Pages project and serves the site directly.
  const provider = mocks.cloudflare.getMockImplementation()!;
  const rules: any[] = [];
  mocks.cloudflare.mockImplementation(async (route, options) => {
    if (route.includes('/rulesets')) {
      if (!options?.method) return { id: 'ruleset', rules: structuredClone(rules) };
      rules.push({ ...(options.body.rules?.[0] ?? options.body), id: `rule-${rules.length}` });
      return {};
    }
    return provider(route, options);
  });
  redirectProbe.mockImplementation(async (...probe: unknown[]) => probe[0] === 'example.com' && !rules.some(item => item.expression.includes('"example.com"'))
    ? { ok: false, status: 200, location: null } : { ok: true, status: 301, location: null });
  await executeCustomerPublication(args);
  complete(); mocks.probe.mockResolvedValue(true);
  await executeCustomerPublication(args);
  expect(await getStore().getDoc(jobPath)).toMatchObject({ status: 'succeeded' });
  expect(rules).toEqual([expect.objectContaining({ ref: expect.stringMatching(/^typeroll_previous_t_/), expression: 'http.host in {"example.com"}',
    action_parameters: { from_value: { target_url: { expression: 'concat("https://www.example.com", http.request.uri.path)' }, status_code: 301, preserve_query_string: true } } })]);
  expect((await getSiteDomains('org', 'site')).implicit_redirects).toMatchObject([{ host: 'example.com', target_host: 'www.example.com', source: 'default', status: 'verified' }]);
  expect(mocks.cloudflare.mock.calls.some(([route, options]) => route.includes('/dns_records') && options?.method)).toBe(false);
  // Later publications write nothing; once verified, an unchanged publication stays unchanged.
  let unchanged = false;
  for (let i = 0; i < 3 && !unchanged; i++) {
    const next = { ...args, jobId: `again-${i}` };
    await getStore().setDoc(paths.deploy('org', 'site', next.jobId), { version_id: 'main', status: 'queued', environment: 'production', started_at: new Date().toISOString() });
    await executeCustomerPublication(next);
    unchanged = (await getStore().getDoc<any>(paths.deploy('org', 'site', next.jobId))).phase === 'unchanged';
  }
  expect(unchanged).toBe(true);
  expect(rules).toHaveLength(1);
});

it('finishes the www redirect of an unchanged publication and never fails it when the counterpart serves something else', async () => {
  const provider = mocks.cloudflare.getMockImplementation()!;
  mocks.cloudflare.mockImplementation(async (route, options) => {
    if (route.includes('/dns_records') && !options?.method && route.includes('name=example.com')) return [{ id: 'dns', name: 'example.com', type: 'A', content: '203.0.113.7', proxied: false }];
    if (route.includes('/rulesets')) { if (options?.method) throw new Error('No rule may be written'); return { id: 'ruleset', rules: [] }; }
    return provider(route, options);
  });
  redirectProbe.mockImplementation(async (...probe: unknown[]) => probe[0] === 'example.com' ? { ok: false, status: 200, location: null } : { ok: true, status: 301, location: null });
  await executeCustomerPublication(args);
  complete(); mocks.probe.mockResolvedValue(true);
  await executeCustomerPublication(args);
  expect(await getStore().getDoc(jobPath)).toMatchObject({ status: 'succeeded' });
  const [warning] = (await getSiteDomains('org', 'site')).implicit_redirects!;
  expect(warning).toMatchObject({ host: 'example.com', status: 'warning', issue: { code: 'www_redirect_host_in_use' } });
  // Each later publication checks once and succeeds; an unchanged one finishes without rebuilding.
  let unchanged = false;
  for (let i = 0; i < 3 && !unchanged; i++) {
    const pushes = mocks.push.mock.calls.length, checks = redirectProbe.mock.calls.length;
    const next = { ...args, jobId: `again-${i}` };
    await getStore().setDoc(paths.deploy('org', 'site', next.jobId), { version_id: 'main', status: 'queued', environment: 'production', started_at: new Date().toISOString() });
    await executeCustomerPublication(next);
    expect((await getStore().getDoc<any>(paths.deploy('org', 'site', next.jobId))).status).toBe('succeeded');
    expect(redirectProbe.mock.calls.slice(checks).filter(call => (call as unknown[])[0] === 'example.com')).toHaveLength(1);
    unchanged = mocks.push.mock.calls.length === pushes;
  }
  expect(unchanged).toBe(true);
});

it('records the actual replaced origins even if future settings change during the provider request', async () => {
  const store=getStore();
  await store.updateDoc(siteDomainConfigPath('org','site'),{active:{website_host:'old.example.com',media_host:null,media_path_prefix:''}});
  await prepareFromCurrentPublication(); await executeCustomerPublication(args);
  complete(); mocks.probe.mockResolvedValue(true);
  const before=await getSiteDomains('org','site');
  const provider=mocks.cloudflare.getMockImplementation()!;
  let changed=false;
  mocks.cloudflare.mockImplementation(async (route,options)=> {
    if(!changed) {
      changed=true;
      await saveSiteDomains('org','site',{revision:before.revision,website_host:'later.example.com',dns_mode:'automatic'});
    }
    return provider(route,options);
  });
  await executeCustomerPublication(args);
  expect(await store.getDoc(jobPath)).toMatchObject({status:'failed',failure:{code:'domain_revision_conflict'}});
  expect(await getSiteDomains('org','site')).toMatchObject({desired:{website_host:'later.example.com'},published:{hosts:{website_host:'www.example.com'},job_id:args.jobId},cutover_approved_revision:null});
});

it.each([{ corrected: true, legacy: false }, { corrected: false, legacy: false }, { corrected: true, legacy: true }])('recovers a stale public asset without rebuilding: %j', async ({ corrected, legacy }) => {
  await executeCustomerPublication(args); complete(); mocks.probe.mockResolvedValue(true);
  await executeCustomerPublication(args);
  const store = getStore(), original = await store.getDoc<any>(jobPath);
  const publication = { ...original.git_publication, build_task_key: 'finished-build', verification_task_key: 'finished-verification', static_checks_key: 'full', probe_checks_key: 'probes', project_prepared: true };
  await store.updateDoc(jobPath, { status: 'running', git_publication: publication });
  for (const key of ['finished-build', 'finished-verification']) await store.setDoc(`organizations/org/build_tasks/${key}`, { status: 'completed', identity: { org_id: 'org', site_id: 'site', version_id: 'main', job_id: 'job', publication_id: publication.publication_id, commit: publication.commit } });
  mocks.verify.mockImplementation(async (_org, path, _checks, origin) => {
    await store.updateDoc(path, { static_probe: { origin, route: '/media/removed.svg', expected_status: 404, actual_status: 200, reason: 'status_mismatch', response_headers: { cf_cache_status: 'MISS', age: 180000 } } });
    return false;
  });
  for (const mock of [mocks.push, mocks.source, mocks.enqueue, mocks.direct, mocks.cloudflare]) mock.mockClear();
  const { retryPublicationVerification } = await import('../../lib/publishing/verification-retry');
  if (legacy) {
    await store.updateDoc(jobPath, { status: 'failed', failure: { code: 'publication_observation_timeout' } });
    await retryPublicationVerification('org', 'site', 'job', 'main');
  }
  // One path-scoped purge on the site's own host, then bounded observation.
  expect(await executePublicationPhase(args)).toBe('waiting');
  expect(mocks.cloudflare).toHaveBeenCalledWith('/zones/zone/purge_cache', { method: 'POST', body: { prefixes: ['www.example.com/media/removed.svg'] } });
  for (let i = 0; i < 5; i++) expect(await executePublicationPhase(args)).toBe('waiting');
  expect(await executePublicationPhase(args)).toBe('ran');
  expect(await store.getDoc(jobPath)).toMatchObject({ status: 'failed', failure: { code: 'publication_cache_refresh_failed' },
    cache_recovery: { state: 'failed', layer: 'upstream_cache', variant_status: 404, targeted_attempts: 1 } });
  await expect(retryPublicationVerification('org', 'site', 'job', 'main', 'zone')).rejects.toMatchObject({ code: 'publication_cache_zone_refresh_retired' });
  // Resuming the same frozen publication later: no rebuild and no repeated purge of the same path.
  await retryPublicationVerification('org', 'site', 'job', 'main');
  if (corrected) mocks.verify.mockResolvedValue(true);
  expect(await executePublicationPhase(args)).toBe('ran');
  expect(await store.getDoc(jobPath)).toMatchObject({ status: corrected ? 'succeeded' : 'failed', git_publication: publication,
    ...(!corrected ? { failure: { code: 'publication_cache_refresh_failed' } } : {}) });
  expect(mocks.cloudflare.mock.calls.filter(([path]) => path.endsWith('/purge_cache'))).toHaveLength(1);
  expect(mocks.cloudflare.mock.calls.filter(([, opts]) => opts?.body?.purge_everything)).toHaveLength(0);
  expect(mocks.cloudflare.mock.calls.filter(([, opts]) => opts?.method && opts.method !== 'GET').every(([path]) => path.endsWith('/purge_cache'))).toBe(true);
  for (const mock of [mocks.push, mocks.source, mocks.enqueue, mocks.direct]) expect(mock).not.toHaveBeenCalled();
});

it('refreshes a stale cached file at the current address during domain preparation, path by path', async () => {
  const active = { website_host: 'old.example.com', media_host: null, media_path_prefix: '' };
  await getStore().updateDoc(siteDomainConfigPath('org', 'site'), { active });
  await prepareFromCurrentPublication();
  await executeCustomerPublication(args);
  complete(mocks.push.mock.calls[0][1].branch); mocks.probe.mockResolvedValue(true);
  const store = getStore();
  const pending = await store.getDoc<any>(jobPath);
  await store.updateDoc(jobPath, { git_publication: { ...pending.git_publication, static_checks_key: 'full', probe_checks_key: 'probes' } });
  let stale = true;
  mocks.verify.mockImplementation(async (_org, path, _checks, origin) => {
    if (!stale || origin !== 'https://old.example.com') return true;
    await store.updateDoc(path, { static_probe: { origin, route: '/_typeroll/fonts/removed.woff2', expected_status: 404, actual_status: 200, reason: 'status_mismatch', response_headers: { cf_cache_status: 'MISS', age: 22570 } } });
    return false;
  });
  expect(await executeCustomerPublication(args)).toBe('waiting');
  expect(mocks.cloudflare).toHaveBeenCalledWith('/zones/zone/purge_cache', { method: 'POST', body: { prefixes: ['old.example.com/_typeroll/fonts/removed.woff2'] } });
  expect(mocks.cloudflare.mock.calls.filter(([, opts]) => opts?.body?.purge_everything)).toHaveLength(0);
  stale = false;
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(await store.getDoc<any>(jobPath)).toMatchObject({ status: 'running', phase: 'awaiting domain cutover approval' });
  expect((await getSiteDomains('org', 'site')).candidate).toMatchObject({ job_id: args.jobId });
  expect(mocks.push).toHaveBeenCalledTimes(1);
});

it('lets a domain preparation blocked by a stale cache resume through a plain verification retry', async () => {
  await getStore().updateDoc(siteDomainConfigPath('org', 'site'), { active: { website_host: 'old.example.com', media_host: null, media_path_prefix: '' } });
  await prepareFromCurrentPublication();
  await executeCustomerPublication(args);
  complete(mocks.push.mock.calls[0][1].branch); mocks.probe.mockResolvedValue(true);
  const store = getStore(), pending = await store.getDoc<any>(jobPath);
  const publication = { ...pending.git_publication, build_task_key: 'finished-build', verification_task_key: 'finished-verification', static_checks_key: 'full', probe_checks_key: 'probes' };
  await store.updateDoc(jobPath, { git_publication: publication });
  let stale = true;
  mocks.verify.mockImplementation(async (_org, path, _checks, origin) => {
    if (!stale || origin !== 'https://old.example.com') return true;
    await store.updateDoc(path, { static_probe: { origin, route: '/_typeroll/fonts/removed.woff2', expected_status: 404, actual_status: 200, reason: 'status_mismatch', response_headers: { cf_cache_status: 'MISS', age: 22570 } } });
    return false;
  });
  let result: string;
  for (let i = 0; (result = await executeCustomerPublication(args)) === 'waiting' && i < 30; i++);
  const failed = await store.getDoc<any>(jobPath);
  expect(failed).toMatchObject({ status: 'failed', failure: { code: 'publication_cache_refresh_failed' }, cache_recovery: { state: 'failed', layer: 'upstream_cache', hostname: 'old.example.com' } });
  for (const key of ['finished-build', 'finished-verification']) await store.setDoc(`organizations/org/build_tasks/${key}`, { status: 'completed', identity: { org_id: 'org', site_id: 'site', version_id: 'main', job_id: 'job', publication_id: failed.git_publication.publication_id, commit: failed.git_publication.commit } });
  const { retryPublicationVerification } = await import('../../lib/publishing/verification-retry');
  await retryPublicationVerification('org', 'site', 'job', 'main');
  stale = false;
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(await store.getDoc<any>(jobPath)).toMatchObject({ status: 'running', phase: 'awaiting domain cutover approval' });
  expect(mocks.push).toHaveBeenCalledTimes(1);
  expect(mocks.cloudflare.mock.calls.filter(([, opts]) => opts?.body?.purge_everything)).toHaveLength(0);
  expect(mocks.cloudflare.mock.calls.some(([, options]) => options?.method === 'PATCH' && options?.body?.type === 'CNAME')).toBe(false);
});

it('tells the publication that background image preparation stopped and why (SE-07)', async () => {
  await getStore().setDoc(`media_preparations/${createHash('sha256').update('org\0site').digest('hex')}`, { state: 'failed', error: 'Background preparation stopped. Cause: the runner ran out of time (build_timeout)', error_code: 'build_timeout', failed_task: 'old-task' });
  await getStore().setDoc('organizations/org/publishing_private/build_engine', { status: 'ready', static_verification: true, node_version: BUILD_RUNTIME, revision: 'engine-1', account_id: 'a'.repeat(32) });
  const provider = mocks.cloudflare.getMockImplementation()!;
  mocks.cloudflare.mockImplementation(async (route, options) => route === `/accounts/${'a'.repeat(32)}/pages/projects/${project}` ? { name: project, production_branch: 'main' } : provider(route, options));
  mocks.enqueue.mockResolvedValue({ key: 'task' }); mocks.built.mockResolvedValue(null);
  expect(await executeCustomerPublication(args)).toBe('waiting');
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ media_preparation: { state: 'failed', error_code: 'build_timeout', failed_build_task: 'old-task' },
    warnings: expect.arrayContaining([expect.stringContaining('Background image preparation stopped (build_timeout)')]) });
});

// The private app host compares an app Worker's version with the one live pages were built with (2026-11-11).
const appRuntime = (version: string) => ({ forms: [], apps: { apps: {} }, dependencies: [], extensions: { runtime_version: '1', protocol_version: 1,
  installations: [{ installation_id: 'inst_events', extension_id: 'se.vendor.events', version, public_config: {}, components: [] }] } });
const mainTarget = () => getStore().getDoc<any>(`${paths.site('org', 'site')}/publishing_targets/main`);
async function seedAppInstallation() {
  await getStore().setDoc(paths.extensionInstallation('org', 'site', 'inst_events'), { extension_id: 'se.vendor.events', developer_org_id: 'dev', owner_org_id: 'org', status: 'enabled', granted_scopes: [] });
  for (const version of ['1.4.0', '2.0.0']) await getStore().setDoc(paths.extensionVersion('dev', 'se.vendor.events', version), { version, status: 'published', manifest: { id: 'se.vendor.events', version } });
}

it('records the app version of every installation on the live publication', async () => {
  const { publishedExtensionVersion } = await import('../../lib/extensions/published-version');
  expect(await publishedExtensionVersion('org', 'site', 'inst_events')).toBeNull();
  await seedAppInstallation(); mocks.runtime = appRuntime('1.4.0');
  await executeCustomerPublication(args); complete(); mocks.probe.mockResolvedValue(true);
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect((await mainTarget()).last_publication.extension_versions).toEqual({ inst_events: '1.4.0' });
  expect(await publishedExtensionVersion('org', 'site', 'inst_events')).toBe('1.4.0');
  expect(await publishedExtensionVersion('org', 'site', 'inst_other')).toBeNull();
});

it('keeps the live app versions on a domain-only candidate after the installation version changed', async () => {
  await seedAppInstallation(); mocks.runtime = appRuntime('1.4.0');
  await getStore().updateDoc(siteDomainConfigPath('org', 'site'), { active: { website_host: 'old.example.com', media_host: null, media_path_prefix: '' } });
  await prepareFromCurrentPublication();
  // The candidate is cloned from the live snapshot; the changed installation reaches visitors only with the next content publication.
  mocks.runtime = appRuntime('2.0.0');
  await executeCustomerPublication(args);
  complete(mocks.push.mock.calls[0][1].branch); mocks.probe.mockResolvedValue(true);
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ phase: 'awaiting domain cutover approval' });
  expect((await mainTarget()).last_publication).toMatchObject({ source_publication_id: expect.any(String), extension_versions: { inst_events: '1.4.0' } });
});

it('fails a publication whose form posts to an undeclared app endpoint with that reason, not publication_internal_error', async () => {
  const message = 'Form "Booking" (booking) posts to /book on app installation inst_events, but that endpoint is not declared by the installation\'s active version 1.4.0.';
  mocks.runtime = new ConnectionError(message, 409, 'form_app_endpoint_unavailable');
  expect(await executeCustomerPublication(args)).toBe('ran');
  expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'failed', error: message, failure: { code: 'form_app_endpoint_unavailable' } });
  expect(mocks.push).not.toHaveBeenCalled();
  expect((await mainTarget())?.last_publication).toBeUndefined();
});

it('freezes a new source without deleted unreferenced media from the live snapshot', async () => {
  const store = getStore();
  const { saveSnapshot } = await import('../../lib/publishing/publication-snapshot');
  const old = { site_url: 'https://www.example.com', publication_id: 'old-publication',
    media_manifest: { delivery: 'static', media_host: 'www.example.com', website_host: 'www.example.com',
      entries: [{ id: 'deleted', filename: 'deleted.png', public_path: '/media/deleted.png', cdn_url: 'https://www.example.com/media/deleted.png', mime_type: 'image/png', aliases: [] }] } };
  const snapshot = await saveSnapshot({ orgId: 'org', siteId: 'site', jobId: 'baseline' }, old);
  await store.setDoc(`${paths.site('org', 'site')}/publishing_targets/main`, { job_id: null, lease_until: 0,
    last_publication: { ...snapshot, snapshot_job_id: 'baseline', publication_id: old.publication_id } });
  mocks.source.mockClear();
  await executeCustomerPublication({ ...args, dryRun: true });
  const job = await store.getDoc<any>(jobPath);
  expect(job.status, job.error).toBe('succeeded');
  expect(job.warnings).toContainEqual(expect.stringContaining('1 deleted'));
  const frozen = mocks.source.mock.calls[0][0];
  expect(frozen.media_manifest).toBeNull();
  expect(frozen.retained_media_manifests).toEqual([]);
  // This is the actual frozen input handed to engines, including older engines.
  expect(JSON.stringify(frozen)).not.toContain('deleted.png');
  expect(job.accept_missing_media).not.toBe(true);
});

it('freezes equivalent media rules as one prefix while retaining authored rows and exceptions', async () => {
  const store = getStore();
  const rules = Array.from({ length: 20 }, (_, i) => ({ id: `photo-${i}`, from_path: `/wp-content/uploads/photo-${i}.jpg`, to_path: `https://images.example.com/wp-content/uploads/photo-${i}.jpg`, status_code: 301 }));
  rules.push({ id: 'media-prefix', from_path: '/wp-content/uploads/*', to_path: 'https://images.example.com/wp-content/uploads/:splat', status_code: 301 },
    { id: 'renamed', from_path: '/wp-content/uploads/renamed.jpg', to_path: 'https://images.example.com/unrelated-hash.jpg', status_code: 301 },
    { id: 'temporary', from_path: '/wp-content/uploads/temporary.jpg', to_path: 'https://images.example.com/wp-content/uploads/temporary.jpg', status_code: 302 });
  for (const { id, ...doc } of rules) await store.setDoc(`${paths.redirects('org', 'site')}/${id}`, doc);
  await executeCustomerPublication({ ...args, dryRun: true });
  const job = await store.getDoc<any>(jobPath);
  expect(job.status, job.error).toBe('succeeded');
  expect(mocks.source.mock.calls[0][0].redirects).toEqual(rules.slice(-3));
  expect(mocks.source.mock.calls[0][0].media_redirect_omissions).toHaveLength(20);
  expect(await store.listDocs(paths.redirects('org', 'site'))).toHaveLength(rules.length);
  expect(mocks.push).not.toHaveBeenCalled();
});

it('recovers a live publication whose verification runner could not start without rebuilding, uploading or changing DNS', async () => {
  await executeCustomerPublication(args); complete(); mocks.probe.mockResolvedValue(true);
  await executeCustomerPublication(args);
  const store = getStore(), original = (await store.getDoc<any>(jobPath))!;
  const publication = { ...original.git_publication, build_task_key: 'finished-build', verification_task_key: 'waiting-verification', static_checks_key: 'full', probe_checks_key: 'probes', verification_checks_key: 'checks', project_prepared: true,
    candidate_verified_id: null, deployment_receipt: null, public_media_prepared: false, traffic_applied: false };
  await store.updateDoc(jobPath, { status: 'failed', failure: { code: 'shared_runner_start_failed' }, git_publication: publication });
  const identity = { org_id: 'org', site_id: 'site', version_id: 'main', job_id: 'job', publication_id: publication.publication_id, commit: publication.commit };
  await store.setDoc('organizations/org/build_tasks/finished-build', { status: 'completed', identity });
  await store.setDoc('organizations/org/build_tasks/waiting-verification', { status: 'cancelled', identity });
  const { retryPublicationVerification } = await import('../../lib/publishing/verification-retry');
  await retryPublicationVerification('org', 'site', 'job', 'main');
  mocks.probe.mockImplementation(async (origin, _path, id, options) => {
    await options?.observe?.({ host: new URL(origin).hostname, ready: true, observed_publication: id, checked_at: new Date().toISOString() }); return true;
  });
  mocks.candidateVerification.mockResolvedValue(true); mocks.verify.mockResolvedValue(true);
  for (const mock of [mocks.push, mocks.source, mocks.enqueue, mocks.direct, mocks.cloudflare]) mock.mockClear();
  expect(await executePublicationPhase(args)).toBe('ran');
  expect(await store.getDoc(jobPath)).toMatchObject({ status: 'succeeded', serving: { state: 'verified', observed_publication: publication.publication_id } });
  expect(mocks.candidateVerification).toHaveBeenCalledWith('org', jobPath, expect.anything(), `https://immutable.${project}.pages.dev`, true);
  for (const mock of [mocks.push, mocks.source, mocks.enqueue, mocks.direct]) expect(mock).not.toHaveBeenCalled();
  expect(mocks.cloudflare.mock.calls.every(([, options]) => !options?.method || options.method === 'GET')).toBe(true);
});

it('requires a shared engine before publishing redirect overflow through a legacy Pages Git build', async () => {
  const store = getStore();
  for (let i = 0; i < 2001; i++) await store.setDoc(`${paths.redirects('org', 'site')}/r-${i}`, { from_path: `/old-${i}.html`, to_path: '/', status_code: 301 });
  await executeCustomerPublication(args);
  const job = await store.getDoc<any>(jobPath);
  expect(job).toMatchObject({ status: 'failed', failure: { code: 'bulk_redirect_build_engine_required' } });
  expect(mocks.push).not.toHaveBeenCalled();
});

describe('Bulk Redirect overflow and the website record it needs', () => {
  const overflow = Array.from({ length: 2001 }, (_, i) => ({ from_path: `/wp-content/uploads/old-${i}.jpg`, to_path: '/', status_code: 301 as const }));
  // The host's only address record points DNS only at the old website, as before a domain switch.
  function dnsOnly(host: string) {
    const provider = mocks.cloudflare.getMockImplementation()!;
    mocks.cloudflare.mockImplementation(async (route: string, options?: any) => route.includes('/dns_records') && !options?.method && new URL('https://api.invalid' + route).searchParams.get('name') === host
      ? [{ id: 'old', name: host, type: 'A', content: '192.0.2.10', proxied: false }] : provider(route, options));
  }
  const engineReady = () => getStore().setDoc('organizations/org/publishing_private/build_engine', { status: 'ready', static_verification: true, node_version: BUILD_RUNTIME, revision: 'engine-1', account_id: 'a'.repeat(32) });

  it('still refuses a publication to the active website host while its record is DNS only, and says why in failure', async () => {
    const store = getStore();
    for (const [i, rule] of overflow.entries()) await store.setDoc(`${paths.redirects('org', 'site')}/r-${i}`, rule);
    await engineReady(); dnsOnly('www.example.com');
    await executeCustomerPublication(args);
    const job = await store.getDoc<any>(jobPath);
    expect(job).toMatchObject({ status: 'failed', failure: { code: 'bulk_redirect_hostname_required', stage: 'freezing source', retry_after_fix: true,
      message: expect.stringContaining('www.example.com is not proxied'), next_step: expect.stringContaining('orange cloud'),
      details: { host: 'www.example.com', reason: 'record_not_proxied', cutover: false, records: [{ type: 'A', content: '192.0.2.10', proxied: false }] } } });
    expect(job.failure.message).toBe(job.error);
    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it('prepares a new website host whose record still serves the old website DNS only, recording the proxy as a cutover requirement', async () => {
    const store = getStore();
    await executeCustomerPublication(args); complete(); mocks.probe.mockResolvedValue(true);
    await executeCustomerPublication(args);
    const target = `${paths.site('org', 'site')}/publishing_targets/main`;
    const published = (await store.getDoc<any>(target)).last_publication;
    // The published snapshot carries generated media path redirects past the Pages limits (the incident's 335 rules).
    const { readSnapshot, saveSnapshot } = await import('../../lib/publishing/publication-snapshot');
    const snapshotArgs = { orgId: 'org', siteId: 'site', jobId: published.snapshot_job_id };
    const snapshot = await readSnapshot(snapshotArgs, published);
    const previous = { ...published, ...await saveSnapshot(snapshotArgs, { ...snapshot, redirects: [...snapshot.redirects ?? [], ...overflow] }) };
    await store.updateDoc(target, { last_publication: previous });
    await engineReady();
    const domains = await getSiteDomains('org', 'site');
    const next = await saveSiteDomains('org', 'site', { revision: domains.revision, website_host: 'shop.example.org', dns_mode: 'automatic' });
    dnsOnly('shop.example.org');
    const provider = mocks.cloudflare.getMockImplementation()!, root = `/accounts/${'a'.repeat(32)}/pages/projects/${project}`;
    mocks.cloudflare.mockImplementation(async (route: string, options?: any) => route === root ? { name: project, production_branch: 'main' } : provider(route, options));
    // The guide reads the same overflow and the same preflight, and does not block preparing.
    const { readDomainGuide } = await import('../../lib/publishing/domain-guide');
    const guide = await readDomainGuide('org', 'site');
    const { publicationRedirectOverflow } = await import('../../lib/publishing/bulk-redirects');
    const count = publicationRedirectOverflow({ ...snapshot, redirects: [...snapshot.redirects ?? [], ...overflow], site: { ...snapshot.site, domain: 'shop.example.org' } }).length;
    expect(count).toBeGreaterThan(0);
    expect(guide.checks.find(check => check.id === 'redirect_capacity')).toMatchObject({ status: 'ready', details: { bulk_redirects: count, source: 'last_publication' } });
    expect(guide.checks.find(check => check.id === 'bulk_redirects_need_proxied_record')).toMatchObject({ status: 'ready',
      details: { count, host: 'shop.example.org', cutover: true, record: 'proxied_at_cutover', blocker: null }, message: expect.stringContaining('approved switch makes it a proxied record') });
    const nextArgs = { ...args, jobId: 'domain-job' };
    await store.setDoc(paths.deploy('org', 'site', nextArgs.jobId), { status: 'queued', version_id: 'main', publication_intent: 'domain_prepare', domain_revision: next.publication_revision ?? next.revision, source_publication: previous });
    mocks.deployment = null; mocks.enqueue.mockResolvedValue({ key: 'task' }); mocks.built.mockResolvedValue(null);
    await executeCustomerPublication(nextArgs);
    const job = await store.getDoc<any>(paths.deploy('org', 'site', nextArgs.jobId));
    expect(job.status, job.error).not.toBe('failed');
    expect(job.bulk_redirect_record).toMatchObject({ host: 'shop.example.org', status: 'proxied_at_cutover', count, dns_mode: 'automatic', records: [{ type: 'A', proxied: false }] });
    // Nothing touched the old website's record.
    expect(mocks.cloudflare.mock.calls.filter(([route, options]) => String(route).includes('/dns_records') && options?.method)).toEqual([]);
  });
});

describe('Pages build command and media grant', () => {
  beforeEach(() => { mediaDomains.mockResolvedValue(mediaReady()); mediaVerify.mockResolvedValue(mediaReady()); });
  const patches = () => mocks.cloudflare.mock.calls.filter(([, options]) => options?.method === 'PATCH').map(([route, options]) => ({ route, body: options.body }));

  it('switches a project created by an earlier release to the install-script-free command before pushing', async () => {
    mocks.push.mockImplementation(async () => {
      // The build starts with the push: the command must already be replaced.
      expect(patches().some(({ body }) => body.build_config)).toBe(true);
      return { commit: 'b'.repeat(40), changed: true };
    });
    expect(await executeCustomerPublication(args)).toBe('waiting');
    expect(patches().filter(({ body }) => body.build_config)).toEqual([{ route: `/accounts/${'a'.repeat(32)}/pages/projects/${project}`,
      body: { build_config: { build_command: 'npm ci --ignore-scripts && npm run build', destination_dir: 'dist', root_dir: '/' } } }]);
  });

  it('leaves a project already on the current command unchanged and still accepts both commands while verifying', async () => {
    const current = { source: { type: 'github', config: { owner: 'Synthetic', repo_name: project, repo_id: '789' } }, production_branch: 'main', build_config: { build_command: 'npm ci --ignore-scripts && npm run build' } };
    const fallback = mocks.cloudflare.getMockImplementation()!;
    mocks.cloudflare.mockImplementation(async (route: string, options?: any) => route.endsWith(`/pages/projects/${project}`) ? current : fallback(route, options));
    expect(await executeCustomerPublication(args)).toBe('waiting');
    expect(patches().filter(({ body }) => body.build_config)).toEqual([]);
    complete(); mocks.probe.mockResolvedValue(true);
    expect(await executeCustomerPublication(args)).toBe('ran');
    expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'succeeded' });
  });

  it('refuses a project whose build command Typeroll did not configure', async () => {
    const fallback = mocks.cloudflare.getMockImplementation()!;
    expect(await executeCustomerPublication(args)).toBe('waiting');
    mocks.cloudflare.mockImplementation(async (route: string, options?: any) => route.endsWith(`/pages/projects/${project}`)
      ? { source: { type: 'github', config: { owner: 'Synthetic', repo_name: project, repo_id: '789' } }, production_branch: 'main', build_config: { build_command: 'npm install && npm run build' } }
      : fallback(route, options));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    complete();
    await executeCustomerPublication(args);
    expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'failed', error: expect.stringContaining('static build configuration') });
  });

  async function withMedia() {
    const store = getStore();
    await store.updateDoc(connectionPath('org', 'cloudflare'), { media_ready: true, encrypted_credentials: 'synthetic-reference', cloudflare: { account_id: 'a'.repeat(32), bucket: 'originals', public_bucket: 'public' } });
    await store.updateDoc(`${paths.pages('org', 'site')}/home`, { html_content: '<img src="https://media.example.com/photo.png">' });
    await store.setDoc(`${paths.media('org', 'site')}/photo`, { id: 'photo', filename: 'photo.png', mime_type: 'image/png', cdn_url: 'https://media.example.com/photo.png', sha256: 'c'.repeat(64), size_bytes: 12,
      storage: { provider: 'organization_r2', state: 'ready', account_id: 'a'.repeat(32), bucket: 'originals', key: 'photo.png' } });
    const domains = await getSiteDomains('org', 'site');
    await saveSiteDomains('org', 'site', { revision: domains.revision, website_host: 'www.example.com', media_host: 'media.example.com', media_path_prefix: '', dns_mode: 'automatic' });
    await store.updateDoc(siteDomainConfigPath('org', 'site'), { active: { website_host: 'www.example.com', media_host: 'media.example.com', media_path_prefix: '' } });
  }
  const grantPatches = () => patches().filter(({ body }) => body.deployment_configs?.production?.env_vars && 'TYPEROLL_BUILD_MEDIA_ACCESS' in body.deployment_configs.production.env_vars)
    .map(({ body }) => body.deployment_configs.production.env_vars.TYPEROLL_BUILD_MEDIA_ACCESS);
  const slot = () => getStore().getDoc<any>(`${paths.site('org', 'site')}/publishing_build_slots/production`);

  it('removes the media grant from the Pages environment once the build has finished, before releasing the build slot', async () => {
    await withMedia();
    expect(await executeCustomerPublication(args)).toBe('waiting');
    expect(grantPatches()).toEqual([{ type: 'secret_text', value: expect.stringContaining('grants.invalid') }]);
    expect(await slot()).toMatchObject({ job_id: 'job' });
    // Still building: the grant stays.
    expect(await executeCustomerPublication(args)).toBe('waiting');
    expect(grantPatches()).toHaveLength(1);
    const fallback = mocks.cloudflare.getMockImplementation()!;
    let slotWhenCleared: unknown;
    mocks.cloudflare.mockImplementation(async (route: string, options?: any) => {
      if (options?.method === 'PATCH' && options.body.deployment_configs?.production?.env_vars?.TYPEROLL_BUILD_MEDIA_ACCESS === null) slotWhenCleared = await slot();
      return fallback(route, options);
    });
    complete(); mocks.probe.mockResolvedValue(true);
    expect(await executeCustomerPublication(args)).toBe('ran');
    expect(grantPatches()).toEqual([expect.objectContaining({ type: 'secret_text' }), null]);
    expect(slotWhenCleared).toMatchObject({ job_id: 'job' });
    expect(await slot()).toMatchObject({ job_id: null });
    expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'succeeded' });
  });

  it('does not remove a grant held by another job and finishes when the removal fails', async () => {
    await withMedia();
    expect(await executeCustomerPublication(args)).toBe('waiting');
    const fallback = mocks.cloudflare.getMockImplementation()!;
    mocks.cloudflare.mockImplementation(async (route: string, options?: any) => {
      if (options?.method === 'PATCH' && options.body.deployment_configs?.production?.env_vars?.TYPEROLL_BUILD_MEDIA_ACCESS === null) throw new ProviderError('Cloudflare', 500, [8000000]);
      return fallback(route, options);
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    complete(); mocks.probe.mockResolvedValue(true);
    expect(await executeCustomerPublication(args)).toBe('ran');
    expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'succeeded' });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('pages_build_media_access_not_cleared'));
    expect(await slot()).toMatchObject({ job_id: null });

    // A job that never held the slot leaves the current holder's grant alone.
    await getStore().setDoc(`${paths.site('org', 'site')}/publishing_build_slots/production`, { job_id: 'other' });
    await getStore().setDoc(paths.deploy('org', 'site', 'second'), { version_id: 'main', status: 'queued', environment: 'production', started_at: new Date().toISOString() });
    await getStore().updateDoc(`${paths.pages('org', 'site')}/home`, { html_content: '<p>No images</p>' });
    mocks.cloudflare.mockClear(); mocks.deployment = null; mocks.probe.mockResolvedValue(false);
    const second = { ...args, jobId: 'second' };
    expect(await executeCustomerPublication(second)).toBe('waiting');
    complete(); mocks.probe.mockResolvedValue(true);
    expect(await executeCustomerPublication(second)).toBe('ran');
    expect(await getStore().getDoc<any>(paths.deploy('org', 'site', 'second'))).toMatchObject({ status: 'succeeded' });
    expect(grantPatches()).toEqual([]);
    expect(await slot()).toMatchObject({ job_id: 'other' });
  });
});

describe('compressed HTML on the website host', () => {
  const CONFIG_ENTRYPOINT = '/zones/zone/rulesets/phases/http_config_settings/entrypoint';
  async function grantConfigSettings() {
    vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
    await getStore().setDoc(connectionPath('org', 'cloudflare'), { status: 'connected', revision: 'cf', auth_method: 'oauth', media_ready: true, cloudflare: { account_id: 'a'.repeat(32), bucket: 'originals', public_bucket: 'public' },
      encrypted_credentials: sealCredentials('org', 'cloudflare', { oauth: { access_token: 'synthetic', refresh_token: 'synthetic', expires_at: Date.now() + 3_600_000,
        scope: 'account-settings.read page.read page.write offline_access zone.read dns.read dns.write config-settings.read config-settings.write' } }) });
  }
  /** The zone's Configuration Rules entrypoint, created on the first write. `change` edits it as a person in Cloudflare would. */
  function configurationRules(options: { onWrite?: () => Promise<void> } = {}) {
    let ruleset: any = null;
    const writes: string[] = [];
    const provider = mocks.cloudflare.getMockImplementation()!;
    mocks.cloudflare.mockImplementation(async (route: string, request?: any) => {
      if (route === CONFIG_ENTRYPOINT && !request?.method) return ruleset ? structuredClone(ruleset) : null;
      if (route === '/zones/zone/rulesets' && request?.method === 'POST') {
        writes.push(route);
        ruleset = { id: 'config', rules: request.body.rules.map((rule: any) => ({ ...rule, id: 'own' })) };
        await options.onWrite?.();
        return ruleset;
      }
      if (ruleset && route === `/zones/zone/rulesets/${ruleset.id}/rules/own` && request?.method === 'PATCH') {
        writes.push(`PATCH ${route}`);
        ruleset = { ...ruleset, rules: ruleset.rules.map((rule: any) => rule.id === 'own' ? { ...request.body, id: 'own' } : rule) };
        return ruleset;
      }
      return provider(route, request);
    });
    const change = (edit: (current: any) => any) => { ruleset = edit(ruleset); };
    return Object.defineProperty(writes, 'change', { value: change, enumerable: false }) as string[] & { change: typeof change };
  }
  const disableRule = (current: any) => ({ ...current, rules: current.rules.map((rule: any) => ({ ...rule, enabled: false })) });
  const entrypointReads = () => mocks.cloudflare.mock.calls.flatMap(([route, request], index) => route === CONFIG_ENTRYPOINT && !request?.method ? [mocks.cloudflare.mock.invocationCallOrder[index]!] : []);
  const pushed = (call = 0) => JSON.parse(mocks.push.mock.calls[call][1].files['publication.json']);
  /** Prepare the domain, approve the switch and run the publication until it is live. `prepared` checks the job after the freeze. */
  async function goLiveThroughDomainSwitch(options: { beforePrepare?: () => void; prepared?: (job: any) => void } = {}) {
    await prepareFromCurrentPublication();
    options.beforePrepare?.();
    await executeCustomerPublication(args);
    options.prepared?.(await getStore().getDoc<any>(jobPath));
    complete(mocks.push.mock.calls[0][1].branch); mocks.probe.mockResolvedValue(true);
    expect(await executeCustomerPublication(args)).toBe('ran');
    const prepared = await getSiteDomains('org', 'site');
    await getStore().updateDoc(siteDomainConfigPath('org', 'site'), { cutover_approved_revision: prepared.revision, approved_preparation: prepared.preparation });
    await executeCustomerPublication(args);
    complete('main');
    for (let attempt = 0; attempt < 4 && (await getStore().getDoc<any>(jobPath)).status === 'running'; attempt++) await executeCustomerPublication(args);
  }

  it('ensures the rule and freezes the website host when the connection grants Config Settings', async () => {
    await grantConfigSettings();
    const writes = configurationRules();
    expect(await executeCustomerPublication(args)).toBe('waiting');
    expect(writes).toEqual(['/zones/zone/rulesets']);
    const ref = `typeroll_compression_${createHash('sha256').update('org\0site').digest('hex').slice(0, 16)}`;
    expect(pushed().transport_compression).toEqual({ hosts: ['www.example.com'], zone_id: 'zone', rule_ref: ref });
    const job = await getStore().getDoc<any>(jobPath);
    expect(job.transport_compression).toMatchObject({ state: 'enabled', code: 'rule_verified', hosts: ['www.example.com'], rule_ref: ref });
    expect(job.coordinator).toBeDefined();
  });

  it.each([
    ['a project without Web Analytics', async (): Promise<unknown> => ({ name: 'p', build_config: { web_analytics_tag: null } }), true, 'compressed'],
    ['a project Typeroll creates with this publication', async (): Promise<unknown> => null, true, 'compressed'],
    ['a project with Web Analytics, which adds a script', async (): Promise<unknown> => ({ name: 'p', build_config: { web_analytics_tag: 'tag' } }), undefined, 'web_analytics'],
    ['a project that cannot be read', async (): Promise<unknown> => { throw new ProviderError('Cloudflare', 503, []); }, undefined, 'project_unreadable'],
  ] as const)('freezes compression on pages.dev addresses for %s', async (_name, project, frozenFlag, state) => {
    const provider = mocks.cloudflare.getMockImplementation()!;
    let reads = 0;
    mocks.cloudflare.mockImplementation(async (route: string, request?: any) => /\/pages\/projects\/[^/]+$/.test(route) && !request?.method && reads++ === 0 ? project() : provider(route, request));
    expect(await executeCustomerPublication(args)).toBe('waiting');
    expect(pushed().pages_dev_compression).toBe(frozenFlag);
    expect((await getStore().getDoc<any>(jobPath)).transport_compression.pages_dev).toBe(state);
  });

  it('says in the publication\'s warnings when a missing permission keeps its HTML uncompressed', async () => {
    expect(await executeCustomerPublication(args)).toBe('waiting');
    const job = await getStore().getDoc<any>(jobPath);
    expect(job.transport_compression.state).toBe('permission_required');
    expect(job.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/^HTML on www\.example\.com is sent uncompressed, .+ lacks the Config Settings permission\./)]));
  });

  it('records a rule changed before a Pages Git build goes live as degraded, without stopping the publication', async () => {
    await grantConfigSettings();
    const rules = configurationRules();
    // The freeze verified the rule; someone disables it in Cloudflare before the push that deploys.
    mocks.freezeRenderer.mockImplementationOnce(async () => { rules.change(disableRule); });
    expect(await executeCustomerPublication(args)).toBe('waiting');
    expect(mocks.push).toHaveBeenCalledTimes(1);
    const ref = `typeroll_compression_${createHash('sha256').update('org\0site').digest('hex').slice(0, 16)}`;
    expect(pushed().transport_compression).toEqual({ hosts: ['www.example.com'], zone_id: 'zone', rule_ref: ref });
    expect((await getStore().getDoc<any>(jobPath)).transport_compression).toMatchObject({ state: 'degraded', code: 'rule_changed', hosts: ['www.example.com'], zone_id: 'zone', rule_ref: ref,
      message: expect.stringContaining(ref) });
    // Read before the push and after the freeze's own write and read-back.
    const reads = entrypointReads();
    expect(reads).toHaveLength(3);
    expect(reads.at(-1)!).toBeLessThan(mocks.push.mock.invocationCallOrder[0]!);
  });

  it('rechecks the rule once right before a build engine deployment is finalized', async () => {
    await grantConfigSettings();
    await getStore().setDoc('organizations/org/publishing/build_selection', { provider: 'cloudflare', revision: 'selection' });
    await getStore().setDoc('organizations/org/publishing_private/build_engine', { status: 'ready', static_verification: true, node_version: BUILD_RUNTIME, provider: 'cloudflare', revision: 'engine-1', account_id: 'a'.repeat(32) });
    const provider = mocks.cloudflare.getMockImplementation()!;
    mocks.cloudflare.mockImplementation(async (route, options) => route === `/accounts/${'a'.repeat(32)}/pages/projects/${project}` ? { name: project, production_branch: 'main' } : provider(route, options));
    const rules = configurationRules();
    mocks.enqueue.mockResolvedValue({ key: 'task' }); mocks.built.mockResolvedValue(null);
    expect(await executeCustomerPublication(args)).toBe('waiting');
    // The Git push of an engine publication deploys nothing, so nothing is read again before it.
    expect(entrypointReads()).toHaveLength(2);
    await getStore().setDoc('organizations/org/build_tasks/task', { status: 'completed', completed_at: Date.now(), deadline: Date.now() + 60_000 });
    mocks.built.mockResolvedValue({ task: {}, files: {}, direct: { format: 1, controls: {} } });
    complete(); const finished = mocks.deployment; mocks.deployment = null;
    mocks.direct.mockImplementation(async () => { mocks.deployment = finished; return finished; });
    mocks.probe.mockResolvedValue(true); mocks.verify.mockResolvedValue(false);
    rules.change(current => ({ ...current, rules: current.rules.map((rule: any) => ({ ...rule, expression: '(http.host in {"other.example.com"})' })) }));
    expect(await executeCustomerPublication(args)).toBe('waiting');
    expect(mocks.direct).toHaveBeenCalledTimes(1);
    const reads = entrypointReads();
    expect(reads).toHaveLength(3);
    expect(reads.at(-1)!).toBeLessThan(mocks.direct.mock.invocationCallOrder[0]!);
    expect((await getStore().getDoc<any>(jobPath)).transport_compression).toMatchObject({ state: 'degraded', code: 'rule_changed' });
    // A recorded change is not read again on a resumed attempt.
    mocks.verify.mockResolvedValue(true);
    expect(await executeCustomerPublication(args)).toBe('ran');
    expect(entrypointReads()).toHaveLength(3);
    expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'succeeded', transport_compression: { state: 'degraded', code: 'rule_changed' } });
  });

  it('never records the report after the publication lost its lease', async () => {
    await grantConfigSettings();
    const target = `${paths.site('org', 'site')}/publishing_targets/main`;
    // Another coordinator takes the publication over while Cloudflare answers the rule write.
    configurationRules({ onWrite: async () => { await getStore().updateDoc(target, { lease_id: 'another-coordinator', lease_until: Date.now() + 300_000 }); } });
    expect(await executeCustomerPublication(args)).toBe('deferred');
    expect((await getStore().getDoc<any>(jobPath)).transport_compression).toBeUndefined();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('freezes nothing and records why when the permission is missing', async () => {
    expect(await executeCustomerPublication(args)).toBe('waiting');
    expect(pushed()).not.toHaveProperty('transport_compression');
    expect((await getStore().getDoc<any>(jobPath)).transport_compression).toMatchObject({ state: 'permission_required', code: 'permission_required' });
    expect(mocks.cloudflare.mock.calls.some(([route]) => String(route).includes('http_config_settings'))).toBe(false);
  });

  it('verifies the rule while a domain is prepared with automatic DNS, before the build, so the switched publication is sent compressed', async () => {
    await grantConfigSettings();
    const rules = configurationRules();
    const ref = `typeroll_compression_${createHash('sha256').update('org\0site').digest('hex').slice(0, 16)}`;
    await goLiveThroughDomainSwitch({
      // No rule in the zone yet: the preparation creates it for the future host.
      beforePrepare: () => { rules.change(() => null); rules.length = 0; },
      prepared: job => {
        expect(rules).toEqual(['/zones/zone/rulesets']);
        expect(mocks.cloudflare.mock.invocationCallOrder[mocks.cloudflare.mock.calls.findIndex(([route, request]) => route === '/zones/zone/rulesets' && request?.method === 'POST')]!)
          .toBeLessThan(mocks.push.mock.invocationCallOrder[0]!);
        expect(job.transport_compression).toMatchObject({ state: 'enabled', code: 'rule_verified', hosts: ['www.example.com'], rule_ref: ref });
      },
    });
    expect(pushed().transport_compression).toEqual({ hosts: ['www.example.com'], zone_id: 'zone', rule_ref: ref });
    expect(rules).toEqual(['/zones/zone/rulesets']);
    expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'succeeded', phase: 'live', transport_compression: { state: 'enabled', code: 'rule_verified', hosts: ['www.example.com'] } });
  });

  it('leaves a rule that still serves the live host alone while preparing, and verifies it when the switch makes the host live', async () => {
    await grantConfigSettings();
    const rules = configurationRules();
    const ref = `typeroll_compression_${createHash('sha256').update('org\0site').digest('hex').slice(0, 16)}`;
    await goLiveThroughDomainSwitch({
      beforePrepare: () => { rules.change(current => ({ ...current, rules: current.rules.map((rule: any) => ({ ...rule, expression: '(http.host in {"old.example.com"})' })) })); rules.length = 0; },
      prepared: job => {
        expect(rules).toEqual([]);
        expect(job.transport_compression).toMatchObject({ state: 'not_applicable', code: 'domain_not_active', message: expect.stringContaining('still serves the live host') });
      },
    });
    expect(pushed()).not.toHaveProperty('transport_compression');
    expect(rules).toEqual(['PATCH /zones/zone/rulesets/config/rules/own']);
    expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'succeeded', phase: 'live',
      transport_compression: { state: 'not_applicable', code: 'next_publication', hosts: ['www.example.com'], zone_id: 'zone', rule_ref: ref,
        message: expect.stringContaining('keeps no-transform') } });
  });

  it('reports a missing permission after a domain switch as a normal publication does, without stopping it', async () => {
    await goLiveThroughDomainSwitch({ prepared: job => expect(job.transport_compression).toMatchObject({ state: 'permission_required' }) });
    expect(pushed()).not.toHaveProperty('transport_compression');
    expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'succeeded', phase: 'live',
      // Measured once also without a rule: the readiness report reads it.
      transport_compression: { state: 'permission_required', code: 'permission_required', hosts: ['www.example.com'], observed: { url: 'https://www.example.com/' } } });
  });
});

// A site may publish on a subdomain only, such as a blog or documentation host, also several levels below the zone.
// It has no www name and no apex of its own; a DNS-only website record there is reported, never a reason to stop.
describe.each(['blog.example.com', 'docs.eu.example.com'])('a site whose only website host is %s', host => {
  const ref = `typeroll_compression_${createHash('sha256').update('org\0site').digest('hex').slice(0, 16)}`;
  const hosts = { website_host: host, media_host: null, media_path_prefix: '' };
  async function onSubdomain(dns_mode: 'automatic' | 'external' = 'automatic') {
    const domains = await getSiteDomains('org', 'site');
    await saveSiteDomains('org', 'site', { revision: domains.revision, website_host: host, dns_mode });
    await getStore().updateDoc(siteDomainConfigPath('org', 'site'), { active: hosts, active_dns_mode: dns_mode });
  }
  async function grantConfigSettings() {
    vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
    await getStore().setDoc(connectionPath('org', 'cloudflare'), { status: 'connected', revision: 'cf', auth_method: 'oauth', media_ready: true, cloudflare: { account_id: 'a'.repeat(32), bucket: 'originals', public_bucket: 'public' },
      encrypted_credentials: sealCredentials('org', 'cloudflare', { oauth: { access_token: 'synthetic', refresh_token: 'synthetic', expires_at: Date.now() + 3_600_000,
        scope: 'account-settings.read page.read page.write offline_access zone.read dns.read dns.write config-settings.read config-settings.write' } }) });
  }
  /** The zone example.com with the host's website record (`proxied`) and a Configuration Rules entrypoint. */
  function zone(proxied: boolean) {
    let ruleset: any = null;
    let record: any = { id: 'dns', name: host, type: 'CNAME', content: `${project}.pages.dev`, proxied };
    const provider = mocks.cloudflare.getMockImplementation()!;
    mocks.cloudflare.mockImplementation(async (route: string, request?: any) => {
      if (route.startsWith('/zones?')) return route.includes('name=example.com&') ? [{ id: 'zone', name: 'example.com', status: 'active', account: { id: 'a'.repeat(32) } }] : [];
      if (route.includes('/dns_records') && !request?.method) return [record];
      // An approved switch writes the reviewed record; the zone then holds what was written.
      if (route.includes('/dns_records') && request?.body?.name === host) { record = { ...record, ...request.body }; return {}; }
      if (route === '/zones/zone/rulesets/phases/http_config_settings/entrypoint' && !request?.method) return ruleset ? structuredClone(ruleset) : null;
      if (route === '/zones/zone/rulesets' && request?.method === 'POST') { ruleset = { id: 'config', rules: request.body.rules.map((rule: any) => ({ ...rule, id: 'own' })) }; return ruleset; }
      return provider(route, request);
    });
  }
  const dnsWrites = () => mocks.cloudflare.mock.calls.filter(([route, request]) => request?.method && String(route).includes('/dns_records'));
  async function publish() {
    expect(await executeCustomerPublication(args)).toBe('waiting');
    complete(); mocks.probe.mockResolvedValue(true);
    expect(await executeCustomerPublication(args)).toBe('ran');
    return getStore().getDoc<any>(jobPath);
  }
  const pushed = () => JSON.parse(mocks.push.mock.calls[0][1].files['publication.json']);

  it('publishes and goes live with a proxied record, with nothing to report', async () => {
    await onSubdomain(); await grantConfigSettings(); zone(true);
    const job = await publish();
    expect(job).toMatchObject({ status: 'succeeded', deploy_url: `https://${host}`, transport_compression: { state: 'enabled', code: 'rule_verified', proxied: true, hosts: [host] } });
    expect(job.warnings ?? []).toEqual([]);
    expect(await getSiteDomains('org', 'site')).toMatchObject({ state: 'live', active: hosts, published: { hosts } });
  });

  it('publishes and goes live with a DNS-only record under automatic DNS, and says what that means', async () => {
    await onSubdomain(); await grantConfigSettings(); zone(false);
    const job = await publish();
    // The publication is exactly what it is with a proxied record: live, succeeded and without no-transform on the host.
    expect(job).toMatchObject({ status: 'succeeded', deploy_url: `https://${host}` });
    expect(pushed().transport_compression).toEqual({ hosts: [host], zone_id: 'zone', rule_ref: ref });
    expect(await getSiteDomains('org', 'site')).toMatchObject({ state: 'live', active: hosts, published: { hosts } });
    // The report no longer claims a verified rule and says what a DNS-only record means. DNS only is a working choice,
    // so no publication carries a warning for it, the first as little as the next.
    expect(job.transport_compression).toMatchObject({ state: 'enabled', code: 'host_not_proxied', proxied: false, hosts: [host], records: [{ type: 'CNAME', proxied: false }],
      next_step: expect.stringMatching(/^No action is required\./), observed: { url: `https://${host}/` } });
    expect(job.warnings ?? []).toEqual([]);
    expect(JSON.stringify([job.transport_compression.message, job.transport_compression.next_step])).not.toContain('www.');
    // Typeroll reported it; it did not change the record.
    expect(dnsWrites()).toEqual([]);
  });

  it('publishes and goes live with a DNS-only record where DNS is managed outside Typeroll, without a warning', async () => {
    await onSubdomain('external'); await grantConfigSettings(); zone(false);
    const job = await publish();
    expect(job).toMatchObject({ status: 'succeeded', deploy_url: `https://${host}`, transport_compression: { state: 'not_applicable', code: 'external_dns' } });
    expect(job.transport_compression).not.toHaveProperty('proxied');
    expect(job.warnings ?? []).toEqual([]);
    expect(await getSiteDomains('org', 'site')).toMatchObject({ state: 'live', active: hosts });
    expect(dnsWrites()).toEqual([]);
  });

  it('prepares a domain change, takes its approval and goes live, also from a DNS-only record', async () => {
    await onSubdomain(); await grantConfigSettings(); zone(false);
    await getStore().setDoc(paths.deploy('org', 'site', 'baseline'), { version_id: 'main', status: 'queued' });
    const baseline = { ...args, jobId: 'baseline' };
    await executeCustomerPublication(baseline); complete(); mocks.probe.mockResolvedValue(true);
    expect(await executeCustomerPublication(baseline)).toBe('ran');
    expect(await getStore().getDoc<any>(paths.deploy('org', 'site', 'baseline'))).toMatchObject({ status: 'succeeded', transport_compression: { code: 'host_not_proxied' } });
    expect(dnsWrites()).toEqual([]);
    // Prepare: the same publication again as a candidate that waits for approval.
    const target = await getStore().getDoc<any>(`${paths.site('org', 'site')}/publishing_targets/main`);
    const saved = await getSiteDomains('org', 'site');
    await getStore().updateDoc(jobPath, { publication_intent: 'domain_prepare', domain_revision: saved.publication_revision ?? saved.revision, source_publication: target.last_publication });
    mocks.push.mockClear(); mocks.deployment = null; mocks.probe.mockResolvedValue(false);
    await executeCustomerPublication(args);
    complete(mocks.push.mock.calls[0][1].branch); mocks.probe.mockResolvedValue(true);
    expect(await executeCustomerPublication(args)).toBe('ran');
    const prepared = await getSiteDomains('org', 'site');
    expect(prepared).toMatchObject({ state: 'ready_to_switch', candidate: { job_id: 'job' }, preparation: { hostname: host, action: 'approve_cutover', certificate_ready: true } });
    expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'running', phase: 'awaiting domain cutover approval' });
    expect(dnsWrites()).toEqual([]);
    // Approve: the reviewed record is switched, proxied, and the host goes live.
    await getStore().updateDoc(siteDomainConfigPath('org', 'site'), { cutover_approved_revision: prepared.revision, approved_preparation: prepared.preparation });
    await executeCustomerPublication(args);
    complete('main');
    for (let attempt = 0; attempt < 4 && (await getStore().getDoc<any>(jobPath)).status === 'running'; attempt++) await executeCustomerPublication(args);
    expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'succeeded', phase: 'live', deploy_url: `https://${host}` });
    expect(await getSiteDomains('org', 'site')).toMatchObject({ state: 'live', active: hosts, candidate: { job_id: 'job' } });
    expect(dnsWrites().map(([, request]) => [request.method, request.body.name, request.body.proxied])).toEqual([['PATCH', host, true]]);
  });

  const staleChange = () => ({ state: 'live',
    candidate: { id: 'old', job_id: 'old-job', revision: 'old-revision', commit: 'c', deployment_id: 'd', verified_at: '2026-11-01T00:00:00.000Z', source_publication_id: 'older' },
    preparation: { hostname: host, provider_status: 'active', certificate_ready: true, requirements: [], dns_fingerprint: 'reviewed', action: 'approve_cutover', has_existing_traffic: true },
    cutover_approved_revision: null, approved_preparation: null });

  it('clears a stale domain change when a later publication goes live, and keeps publishing', async () => {
    await onSubdomain(); zone(false);
    await getStore().updateDoc(siteDomainConfigPath('org', 'site'), staleChange());
    // The candidate's job still waits for an approval that a live site cannot give.
    await getStore().setDoc(paths.deploy('org', 'site', 'old-job'), { version_id: 'main', status: 'running', phase: 'awaiting domain cutover approval', publication_intent: 'domain_prepare' });
    const revision = (await getSiteDomains('org', 'site')).revision;
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const job = await publish();
    expect(job).toMatchObject({ status: 'succeeded', deploy_url: `https://${host}` });
    const domains = await getSiteDomains('org', 'site');
    expect(domains).toMatchObject({ state: 'live', revision, active: hosts, published: { hosts, job_id: 'job' }, candidate: null, preparation: null });
    expect(domains.hidden_launch_accepted ?? null).toBeNull();
    expect(info.mock.calls.map(([line]) => { try { return JSON.parse(String(line)); } catch { return null; } }))
      .toContainEqual({ event: 'domain_stale_preparation_cleared', org_id: 'org', site_id: 'site', candidate_id: 'old', by: 'publication', publication_id: domains.published!.publication_id });
    // Its job is closed in words that fit a live site: nothing is to be prepared again.
    const closed = await getStore().getDoc<any>(paths.deploy('org', 'site', 'old-job'));
    expect(closed).toMatchObject({ status: 'failed', phase: 'superseded', error: expect.stringContaining('The site is live') });
    expect(closed.error).not.toMatch(/Prepare for domain switch again/);
    expect(dnsWrites()).toEqual([]);
  });

  it('keeps the choice to launch hidden from search engines when a publication clears the stale domain change', async () => {
    await onSubdomain(); zone(true);
    await getStore().updateDoc(siteDomainConfigPath('org', 'site'), staleChange());
    await getStore().setDoc(paths.deploy('org', 'site', 'old-job'), { version_id: 'main', status: 'failed', phase: 'superseded', publication_intent: 'domain_prepare', allow_noindex_launch: true });
    const { hiddenLaunchAccepted } = await import('../../lib/publishing/launch-robots');
    expect((await publish()).status).toBe('succeeded');
    const domains = await getSiteDomains('org', 'site');
    expect(domains).toMatchObject({ state: 'live', candidate: null, preparation: null, hidden_launch_accepted: true });
    expect(await hiddenLaunchAccepted('org', 'site', domains)).toBe(true);
    // The job that carried the choice can go; the choice stays with the live site.
    await getStore().deleteDoc(paths.deploy('org', 'site', 'old-job'));
    expect(await hiddenLaunchAccepted('org', 'site', domains)).toBe(true);
  });

  it('does not clear a candidate that waits for approval when a normal publication runs', async () => {
    await onSubdomain(); await grantConfigSettings(); zone(false);
    await getStore().setDoc(paths.deploy('org', 'site', 'baseline'), { version_id: 'main', status: 'queued' });
    const baseline = { ...args, jobId: 'baseline' };
    await executeCustomerPublication(baseline); complete(); mocks.probe.mockResolvedValue(true);
    expect(await executeCustomerPublication(baseline)).toBe('ran');
    // A domain change to another host of the zone is prepared and waits for approval.
    const next = host.replace(/^[^.]+/, 'new');
    const before = await getSiteDomains('org', 'site');
    const saved = await saveSiteDomains('org', 'site', { revision: before.revision, website_host: next, dns_mode: 'automatic' });
    const target = await getStore().getDoc<any>(`${paths.site('org', 'site')}/publishing_targets/main`);
    await getStore().setDoc(paths.deploy('org', 'site', 'cand-job'), { version_id: 'main', status: 'running', phase: 'awaiting domain cutover approval', publication_intent: 'domain_prepare' });
    await getStore().updateDoc(siteDomainConfigPath('org', 'site'), { state: 'ready_to_switch',
      candidate: { id: 'cand', job_id: 'cand-job', revision: saved.publication_revision ?? saved.revision, commit: 'c', deployment_id: 'd', verified_at: new Date().toISOString(), source_publication_id: target.last_publication.publication_id },
      preparation: { hostname: next, provider_status: 'active', certificate_ready: true, requirements: [], dns_fingerprint: 'reviewed', action: 'approve_cutover', has_existing_traffic: false } });
    // A normal publication at the current address: the waiting change is not a leftover and is not cleared.
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    await getStore().setDoc(paths.deploy('org', 'site', 'normal'), { version_id: 'main', status: 'queued' });
    const normal = { ...args, jobId: 'normal' };
    mocks.push.mockClear(); mocks.deployment = null; mocks.probe.mockResolvedValue(false);
    await executeCustomerPublication(normal);
    if (mocks.push.mock.calls.length) complete(mocks.push.mock.calls[0][1].branch);
    mocks.probe.mockResolvedValue(true);
    for (let attempt = 0; attempt < 4 && ['queued', 'running'].includes((await getStore().getDoc<any>(paths.deploy('org', 'site', 'normal')))!.status); attempt++) await executeCustomerPublication(normal);
    expect(await getStore().getDoc<any>(paths.deploy('org', 'site', 'normal'))).toMatchObject({ status: 'succeeded', deploy_url: `https://${host}` });
    const after = await getSiteDomains('org', 'site');
    expect(after.state).not.toBe('live');
    expect(after).toMatchObject({ candidate: { id: expect.any(String) }, preparation: { hostname: next } });
    expect(after.active).toEqual(hosts);
    expect(info.mock.calls.map(([line]) => String(line)).some(line => line.includes('domain_stale_preparation_cleared'))).toBe(false);
    info.mockRestore();
  });
});

describe('repositories with "Only select repositories"', () => {
  const repository = { private: true, owner: { id: 123 }, id: 789, default_branch: 'main', description: `Generated Typeroll site ${prefix}` };
  let delays: readonly number[];
  beforeEach(async () => {
    const { githubRepositoryTiming } = await import('../../lib/publishing/github-repositories');
    delays = githubRepositoryTiming.delays; githubRepositoryTiming.delays = [1, 1, 1];
  });
  afterEach(async () => { (await import('../../lib/publishing/github-repositories')).githubRepositoryTiming.delays = delays; });

  it('creates the site repository once and waits while GitHub does not show it yet', async () => {
    // The name was settled by an earlier attempt; the repository does not exist yet.
    await getStore().updateDoc(paths.site('org', 'site'), { git_repository: project });
    let created = 0, visible = false;
    mocks.github.mockImplementation(async (route: string, options?: { method?: string; missing?: boolean }) => {
      if (route === '/orgs/Synthetic/repos' && options?.method === 'POST') { created++; return { ...repository, name: project }; }
      if (route.startsWith('/repos/Synthetic/') && !options?.method && !route.includes('/branches/')) {
        // Before creation nothing exists; right after it, the new repository is not in the selection yet (404, then 403).
        if (!created || !visible) { if (options?.missing && !created) return null; throw new ProviderError('GitHub', created % 2 ? 404 : 403); }
      }
      return repository;
    });
    expect(await executeCustomerPublication(args)).toBe('waiting');
    let job = await getStore().getDoc<any>(jobPath);
    expect(created).toBe(1);
    expect(job.git_publication).toMatchObject({ repo: project, repository_created_at: expect.any(String) });
    expect(job.git_publication.commit).toBeFalsy();
    expect(job.status).toBe('running');
    expect(mocks.push).not.toHaveBeenCalled();
    // The next attempt mints a new token and reads it: no second repository.
    visible = true;
    await executeCustomerPublication(args);
    job = await getStore().getDoc<any>(jobPath);
    expect(created).toBe(1);
    expect(job.git_publication.commit).toBe('b'.repeat(40));
    expect(mocks.push).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ owner: 'Synthetic', repo: project }));
    expect(job.status).not.toBe('failed');
  });

  it('names an existing repository outside the selection and never creates another', async () => {
    await getStore().updateDoc(paths.site('org', 'site'), { git_repository: project });
    mocks.github.mockImplementation(async (route: string, options?: { method?: string; missing?: boolean }) => {
      if (route === '/orgs/Synthetic/repos') throw new ProviderError('GitHub', 422, [], { reason: 'validation_failed', errorTypes: [{ resource: 'Repository', code: 'custom', field: 'name' }] });
      if (route.startsWith(`/repos/Synthetic/${project}`)) { if (options?.missing) return null; throw new ProviderError('GitHub', 404); }
      return repository;
    });
    await executeCustomerPublication(args);
    const job = await getStore().getDoc<any>(jobPath);
    expect(job).toMatchObject({ status: 'failed', error: expect.stringContaining(`Typeroll cannot reach Synthetic/${project}. Add it to the repositories Typeroll can access on GitHub`) });
    expect(mocks.push).not.toHaveBeenCalled();
  });
});

describe('previous website addresses after go-live', () => {
  const old = 'site-old.sites.old-host.com';
  // The old project of a hosting migration still serves the copied publication there, blocked from indexing.
  const servedByOldProject = () => new Response(null, { status: 200, headers: { 'x-robots-tag': 'noindex, nofollow', 'x-typeroll-publication': 'copied' } });
  const migrated = () => getStore().setDoc(`${paths.site('org', 'site')}/hosting_migrations/m1`, { id: 'm1', state: 'live', committed_at: '2026-12-13T19:00:00Z',
    source: { hosting_group_id: 'default', account_id: 'c'.repeat(32), project: 'oldproj', publication_id: 'copied' } });
  beforeEach(async () => {
    await getStore().updateDoc(siteDomainConfigPath('org', 'site'), { media_aliases: [{ website_host: old, media_host: null, media_path_prefix: '' }] });
    redirectProbe.mockImplementation((async (host: string) => host === old ? { ok: false, status: 200, location: null } : { ok: true, status: 301, location: null }) as any);
    previousFetch.mockReset().mockImplementation(async () => servedByOldProject());
    // The token lacks Single Redirect: the address keeps its noindex fallback.
    const original = mocks.cloudflare.getMockImplementation()!;
    mocks.cloudflare.mockImplementation(async (route: string, options?: any) => {
      if (route.includes('/rulesets')) throw new ProviderError('Cloudflare', 403, [10000]);
      return original(route, options);
    });
    // The website answers with this publication once it is deployed.
    mocks.probe.mockImplementation(async (_origin: string, _path: string, id: string, opts?: any) => {
      if (!mocks.deployment) return false;
      await opts?.observe?.({ ready: true, observed_publication: id, checked_at: new Date().toISOString() });
      return true;
    });
  });
  async function deploy() {
    expect(await executeCustomerPublication(args)).toBe('waiting');
    complete();
    return executeCustomerPublication(args);
  }

  it('finishes the first publication after a hosting migration while the old project protects the previous address', async () => {
    await migrated();
    expect(await deploy()).toBe('ran');
    expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'succeeded', phase: 'live', verification_message: null });
    const config = await getSiteDomains('org', 'site');
    expect(config.previous_hosts).toMatchObject([{ host: old, mode: 'noindex', status: 'warning', retained_by: { migration_id: 'm1', project: 'oldproj', publication_id: 'copied' },
      issue: { code: 'redirect_permission_missing' }, next_action: 'repair_previous_host_redirects' }]);
    expect(config.previous_hosts![0].message).toContain('until the hosting migration\'s cleanup removes that project');
  });

  it('records a previous address that stays unprotected after a bounded wait instead of holding a publication the website serves', async () => {
    expect(await deploy()).toBe('waiting');
    const waiting = await getStore().getDoc<any>(jobPath);
    expect(waiting).toMatchObject({ status: 'running', phase: 'verifying previous website addresses', previous_hosts_waiting_since: expect.any(String) });
    expect(waiting.verification_message).toContain(`The previous address ${old} is neither redirected`);
    await getStore().updateDoc(jobPath, { previous_hosts_waiting_since: new Date(Date.now() - 11 * 60_000).toISOString() });
    expect(await executeCustomerPublication(args)).toBe('ran');
    const job = await getStore().getDoc<any>(jobPath);
    expect(job).toMatchObject({ status: 'succeeded', phase: 'previous address unprotected', deploy_url: 'https://www.example.com' });
    expect(job.verification_message).toContain(`The website serves this publication, but ${old} is neither redirected nor blocked from indexing.`);
    expect((await getSiteDomains('org', 'site')).previous_hosts).toMatchObject([{ host: old, status: 'pending', next_action: 'repair_previous_host_redirects' }]);
  });

  it('never says the live site is unchanged when it serves the stopped publication, and resumes that publication once its status is read', async () => {
    expect(await deploy()).toBe('waiting');
    // The observation window ends while the old project's noindex is not accepted (releases before 0.3.120).
    await getStore().updateDoc(jobPath, { started_at: new Date(Date.now() - 46 * 60_000).toISOString() });
    expect(await executeCustomerPublication(args)).toBe('ran');
    const failed = await getStore().getDoc<any>(jobPath);
    expect(failed).toMatchObject({ status: 'failed', failure: { code: 'publication_observation_timeout', stage: 'verifying previous website addresses' }, serving: { state: 'live_unverified' } });
    expect(failed.error).toContain('www.example.com already serves this publication, but Typeroll stopped before recording it as live. Retry verification to finish it.');
    expect(failed.error).not.toMatch(/unchanged/i);
    // Verification-only recovery needs the job's finished build steps.
    const publication = { ...failed.git_publication, build_task_key: 'finished-build', verification_task_key: 'finished-verification', static_checks_key: 'full', probe_checks_key: 'probes', project_prepared: true };
    await getStore().updateDoc(jobPath, { git_publication: publication });
    for (const key of ['finished-build', 'finished-verification']) await getStore().setDoc(`organizations/org/build_tasks/${key}`, { status: 'completed', identity: { org_id: 'org', site_id: 'site', version_id: 'main', job_id: 'job', publication_id: publication.publication_id, commit: publication.commit } });
    await migrated();
    const { refreshBuildFailure } = await import('../../lib/builds/failure-status');
    const read = await refreshBuildFailure('org', 'site', { ...await getStore().getDoc<any>(jobPath), id: 'job' });
    expect(read).toMatchObject({ status: 'running', phase: 'retrying public verification', verification_retry: { failure: { code: 'publication_observation_timeout' } } });
    for (const mock of [mocks.push, mocks.source, mocks.enqueue, mocks.direct]) mock.mockClear();
    mocks.verify.mockResolvedValue(true);
    expect(await executePublicationPhase(args)).toBe('ran');
    expect(await getStore().getDoc<any>(jobPath)).toMatchObject({ status: 'succeeded', phase: 'live' });
    expect((await getSiteDomains('org', 'site')).published?.publication_id).toBe(publication.publication_id);
    for (const mock of [mocks.push, mocks.source, mocks.enqueue, mocks.direct]) expect(mock).not.toHaveBeenCalled();
    // Once only: a second read of a job that failed again resumes nothing.
    await getStore().updateDoc(jobPath, { status: 'failed' });
    expect((await refreshBuildFailure('org', 'site', { ...await getStore().getDoc<any>(jobPath), id: 'job' })).status).toBe('failed');
  });

  it('drops a claim that the live site is unchanged from a failure text', async () => {
    const { withoutUnchangedClaim } = await import('../../lib/publishing/customer-runner');
    expect(withoutUnchangedClaim('Cloudflare could not deploy the copied output. Retry; the live site is unchanged.')).toBe('Cloudflare could not deploy the copied output. Retry.');
    expect(withoutUnchangedClaim('The fonts could not be copied. Nothing was published and the live site is unchanged. Retry the publication.')).toBe('The fonts could not be copied. Retry the publication.');
    expect(withoutUnchangedClaim('Polled 2000 times. The live site has not changed.')).toBe('Polled 2000 times.');
  });
});
