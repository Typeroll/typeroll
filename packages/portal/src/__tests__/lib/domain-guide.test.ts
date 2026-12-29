import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { getStore } from '../../lib/datastore';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getSiteDomains, saveSiteDomains } from '../../lib/publishing/domain-config';
const mocks = vi.hoisted(() => ({ provider: vi.fn(), ready: vi.fn(), launch: vi.fn(), previous: vi.fn(), repair: vi.fn(), owner: vi.fn() }));
vi.mock('../../lib/publishing/cloudflare-account-claims', async original => ({ ...await original<object>(), cloudflareResourceOwner: mocks.owner }));
vi.mock('node:dns/promises', () => ({ Resolver: class { async resolveNs() { return ['ns2.example.net', 'ns1.example.net']; } } }));
vi.mock('../../lib/publishing/host-checks', async original => ({ ...await original<object>(), siteZoneSources: async () => [{ account: 'hosting', accountId: 'account', provider: mocks.provider }] }));
vi.mock('../../lib/publishing/readiness', () => ({ publishingReadiness: mocks.ready }));
vi.mock('../../lib/publishing/publication-version', () => ({ resolvePublicationVersion: async () => ({ redirects: [], settings: {} }) }));
vi.mock('../../lib/publishing/cloudflare-capabilities', () => ({ cloudflarePermissionReport: async () => ({ capabilities: [] }) }));
vi.mock('../../lib/migration-launch-report', () => ({ buildMigrationLaunchReport: mocks.launch }));
// Public host observations never reach the network; by default they fail (inconclusive).
const network = vi.hoisted(() => ({ respond: (() => { throw new TypeError('no network in tests'); }) as (url: URL, init?: RequestInit) => Response }));
vi.mock('../../lib/net/safe-fetch', async load => ({ ...await load<object>(), createSafeFetch: () => (async (input: string | URL, init?: RequestInit) => network.respond(new URL(String(input)), init)) as typeof fetch }));
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({ cloudflareClient: async () => mocks.provider }));
vi.mock('../../lib/publishing/hosting-dns', () => ({ hostingDns: async () => ({ provider: mocks.provider, accountId: 'account', groupId: 'default' }) }));
vi.mock('../../lib/publishing/previous-hosts', async original => ({ ...await original<object>(), readPreviousHosts: mocks.previous, repairPreviousHostRedirects: mocks.repair }));
import { domainGuideAction, readDomainGuide } from '../../lib/publishing/domain-guide';
import { ProviderError } from '../../lib/publishing/providers.mjs';
beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore(); vi.clearAllMocks();
  network.respond = () => { throw new TypeError('no network in tests'); };
  mocks.ready.mockResolvedValue({ ready: true, required: [] });
  mocks.previous.mockResolvedValue([]);
  mocks.owner.mockResolvedValue(null);
  mocks.launch.mockResolvedValue({ launch_ready: false, issues: [{ detail: 'Verify the remaining legacy URLs.' }] });
  mocks.provider.mockImplementation(async route => route.startsWith('/zones?') ? [{ id: 'zone', name: 'example.com', status: 'active', account: { id: 'account' }, name_servers: ['ns1.example.net', 'ns2.example.net'] }] : [{ certificate_status: 'active', hosts: ['example.com', '*.example.com'] }]);
  await getStore().setDoc(paths.site('org', 'site'), { name: 'Site', publishing_mode: 'customer_git' });
  const config = await getSiteDomains('org', 'site');
  await saveSiteDomains('org', 'site', { revision: config.revision, website_host: 'example.com', dns_mode: 'automatic' });
});
afterEach(() => vi.restoreAllMocks());
it('reports observed prerequisites without provider writes and directs an unpublished site to first publication', async () => {
  const guide = await readDomainGuide('org', 'site');
  expect(guide).toMatchObject({ traffic_live: false, next_action: 'publish_first', current_phase: 'Ready to publish for the new domain' });
  expect(guide.checks).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 'nameservers:example.com', status: 'ready' }),
    expect.objectContaining({ id: 'certificate:example.com', status: 'ready' }),
    expect.objectContaining({ id: 'redirect_capacity', status: 'ready' }),
  ]));
  expect(mocks.provider.mock.calls.every(([, options]) => !options?.method)).toBe(true);
});
it('shows existing migration launch evidence separately from publishing connection readiness', async () => {
  await getStore().setDoc(paths.migrationUrl('org', 'site', 'url'), { source_url: 'https://old.example.com/' });
  await getStore().setDoc(`${paths.site('org', 'site')}/publishing_targets/main`, { last_publication: { publication_id: 'old' } });
  const guide = await readDomainGuide('org', 'site');
  expect(guide.next_action).toBe('prepare');
  expect(guide.checks.find(check => check.id === 'launch_ready')).toMatchObject({ status: 'action_required', message: 'Verify the remaining legacy URLs.' });
});
it('does not mistake a failed publishing readiness read for a redirect-capacity failure', async () => {
  mocks.ready.mockRejectedValue(new Error('Reconnect the hosting account.'));
  const guide = await readDomainGuide('org', 'site');
  expect(guide.can_prepare).toBe(false);
  expect(guide.checks.find(check => check.id === 'publishing_ready')).toMatchObject({ status: 'action_required', message: 'Reconnect the hosting account.' });
  expect(guide.checks.find(check => check.id === 'redirect_capacity')?.status).toBe('ready');
});
it('says on check that another Pages project of the account holds the future hostname, before a publication is spent on it', async () => {
  await getStore().setDoc(`${paths.site('org', 'site')}/publishing_targets/main`, { last_publication: { publication_id: 'first', project: 'typeroll-site', account_id: 'account' } });
  const base = mocks.provider.getMockImplementation()!;
  let holder = 'old-site';
  mocks.provider.mockImplementation(async (route: string, options?: unknown) => route === '/accounts/account/pages/projects'
    ? [{ name: 'typeroll-site', domains: ['typeroll-site.pages.dev'] }, { name: holder, domains: [`${holder}.pages.dev`, 'example.com'] }] : base(route, options));
  const guide = await readDomainGuide('org', 'site');
  const check = guide.checks.find(check => check.id === 'pages_domain_elsewhere:example.com');
  expect(check).toMatchObject({ status: 'action_required', details: { code: 'pages_domain_attached_elsewhere', attached_project: 'old-site' } });
  expect(check!.message).toContain('example.com is attached as a custom domain to the Cloudflare Pages project old-site in this Cloudflare account');
  expect(guide).toMatchObject({ can_prepare: false, next_action: 'prepare' });
  expect(mocks.provider.mock.calls.every(([, options]) => !options?.method)).toBe(true);
  // A project of another Organization in a shared account is not named.
  mocks.owner.mockResolvedValue('other-org');
  const foreign = (await readDomainGuide('org', 'site')).checks.find(check => check.id === 'pages_domain_elsewhere:example.com');
  expect(foreign).toMatchObject({ status: 'action_required', details: { code: 'hostname_used_by_other_organization' } });
  expect(JSON.stringify(foreign)).not.toContain('old-site');
  // The site's own project holding the hostname is the normal state after a preparation.
  holder = 'typeroll-site';
  const own = await readDomainGuide('org', 'site');
  expect(own.checks.some(check => check.id.startsWith('pages_domain_elsewhere:'))).toBe(false);
  expect(own.can_prepare).toBe(true);
});
it('reports the latest main publication failure instead of offering an older DNS approval', async () => {
  const {siteDomainConfigPath}=await import('../../lib/publishing/domain-config');
  const config=await getSiteDomains('org','site');
  await getStore().updateDoc(siteDomainConfigPath('org','site'),{state:'ready_to_switch',candidate:{id:'older',job_id:'old-job'},published:{hosts:config.desired,dns_mode:'automatic',publication_id:'latest'}});
  await getStore().setDoc(paths.deploy('org','site','old-job'),{status:'running',phase:'awaiting domain cutover approval'});
  await getStore().setDoc(paths.deploy('org','site','latest-job'),{status:'failed',phase:'failed',error:'Certificate setup failed.'});
  await getStore().setDoc(`${paths.site('org','site')}/publishing_targets/main`,{last_publication:{publication_id:'latest',snapshot_job_id:'latest-job'}});
  const guide=await readDomainGuide('org','site');
  expect(guide).toMatchObject({published_main:false,next_action:'prepare'});
  expect(guide.checks.find(check=>check.id==='candidate')).toMatchObject({status:'action_required',message:'Certificate setup failed.'});
});
it('shows verification failure for the replaced main artifact even before its public verification receipt', async () => {
  const {siteDomainConfigPath}=await import('../../lib/publishing/domain-config');
  const config=await getSiteDomains('org','site');
  await getStore().updateDoc(siteDomainConfigPath('org','site'),{state:'preparing',candidate:{id:'older',job_id:'old-job'},published:{hosts:config.desired,dns_mode:'automatic',publication_id:'latest',job_id:'latest-job'}});
  await getStore().setDoc(paths.deploy('org','site','old-job'),{status:'running',phase:'awaiting domain cutover approval'});
  await getStore().setDoc(paths.deploy('org','site','latest-job'),{status:'failed',phase:'failed',error:'Public verification timed out.'});
  await getStore().setDoc(`${paths.site('org','site')}/publishing_targets/main`,{last_publication:{publication_id:'older',snapshot_job_id:'old-job'}});
  const guide=await readDomainGuide('org','site');
  expect(guide).toMatchObject({published_main:false,next_action:'prepare'});
  expect(guide.checks.find(check=>check.id==='candidate')).toMatchObject({status:'action_required',message:'Public verification timed out.'});
});
it('falls back to the zone activation window when the connection may not read certificates', async () => {
  const zone = (activated: string) => ({ id: 'zone', name: 'example.com', status: 'active', account: { id: 'account' }, name_servers: ['ns1.example.net', 'ns2.example.net'], activated_on: activated });
  let activated = new Date(Date.now() - 48 * 3_600_000).toISOString();
  mocks.provider.mockImplementation(async route => { if (route.startsWith('/zones?')) return [zone(activated)]; throw new ProviderError('Cloudflare', 403, [10000]); });
  const certificate = async () => (await readDomainGuide('org', 'site')).checks.find(check => check.id === 'certificate:example.com');
  expect(await certificate()).toMatchObject({ status: 'ready', details: { source: 'zone_activation' } });
  activated = new Date(Date.now() - 3_600_000).toISOString();
  expect(await certificate()).toMatchObject({ status: 'waiting' });
  mocks.provider.mockImplementation(async route => { if (route.startsWith('/zones?')) return [zone(activated)]; throw new ProviderError('Cloudflare', 502); });
  expect(await certificate()).toMatchObject({ status: 'waiting', message: expect.stringContaining('Retry the check') });
});

it('does not read as a healthy live domain while another host serves it', async () => {
  const {siteDomainConfigPath}=await import('../../lib/publishing/domain-config');
  const config=await getSiteDomains('org','site');
  const issue={code:'domain_served_by_other_host',host:'example.com',remedy:"Remove the domain from the previous host's dashboard (for example MyKinsta → Domains); its Cloudflare for SaaS hostname outranks your own DNS.",message:'example.com is not served by Typeroll.'};
  await getStore().updateDoc(siteDomainConfigPath('org','site'),{state:'live',active:config.desired,published:{hosts:config.desired,dns_mode:'automatic',publication_id:'pub',job_id:'job'},
    serving_check:{status:'other_host',publication_id:'pub',website_host:'example.com',job_id:'job',live_at:new Date().toISOString(),checked_at:new Date().toISOString(),next_check_at:null,hosts:[],
      observed:{host:'example.com',publication:null,http_status:200,provider_hint:{provider:'kinsta',name:'Kinsta',evidence:'x-kinsta-cache: HIT',cloudflare_for_saas:true}},issue}});
  await getStore().setDoc(paths.deploy('org','site','job'),{status:'succeeded',phase:'served by another host'});
  await getStore().setDoc(`${paths.site('org','site')}/publishing_targets/main`,{last_publication:{publication_id:'pub',snapshot_job_id:'job'}});
  const guide=await readDomainGuide('org','site');
  expect(guide).toMatchObject({state:'live',traffic_live:false,next_action:'remove_other_host',current_phase:'Another host is serving example.com'});
  expect(guide.checks.find(check=>check.id==='serving:example.com')).toMatchObject({status:'action_required',message:issue.message,details:{code:'domain_served_by_other_host',remedy:issue.remedy}});
});

it('reports a live host whose Pages custom domain is not active and retries validation on request (CH-07)', async () => {
  const {siteDomainConfigPath}=await import('../../lib/publishing/domain-config');
  const config=await getSiteDomains('org','site');
  const route='/accounts/account/pages/projects/proj/domains/example.com';
  let pages: Record<string, unknown>={status:'deactivated',validation_data:{method:'http',status:'deactivated'}};
  mocks.provider.mockImplementation(async (path: string, options?: { method?: string }) => {
    if (path===route) { if (options?.method==='PATCH') pages={status:'pending'}; return pages; }
    if (path.startsWith('/zones?')) return [{ id: 'zone', name: 'example.com', status: 'active', account: { id: 'account' }, name_servers: ['ns1.example.net', 'ns2.example.net'] }];
    if (path.startsWith('/zones/zone/dns_records')) { if (options?.method) throw new Error('DNS must never be written'); return [{ id: 'dns', type: 'CNAME', name: 'example.com', content: 'proj.pages.dev', proxied: true }]; }
    return [{ certificate_status: 'active', hosts: ['example.com', '*.example.com'] }];
  });
  const issue={code:'pages_domain_not_active',host:'example.com',status:'deactivated',retryable:true,remedy:'Remove it from the previous host.',message:'The Cloudflare Pages custom domain example.com is deactivated, not active.'};
  await getStore().updateDoc(siteDomainConfigPath('org','site'),{state:'live',active:config.desired,published:{hosts:config.desired,dns_mode:'automatic',publication_id:'pub',job_id:'job'},
    serving_check:{status:'inconclusive',publication_id:'pub',website_host:'example.com',job_id:'job',live_at:new Date().toISOString(),checked_at:new Date().toISOString(),next_check_at:null,hosts:[],observed:null,issue:null,
      pages_domain:{host:'example.com',status:'deactivated',validation_method:'http',validation_status:'deactivated',error_message:null,checked_at:new Date().toISOString(),retried_at:null,retry:null},pages_issue:issue}});
  await getStore().setDoc(paths.deploy('org','site','job'),{status:'succeeded',phase:'Pages custom domain not active'});
  await getStore().setDoc(`${paths.site('org','site')}/publishing_targets/main`,{last_publication:{publication_id:'pub',snapshot_job_id:'job',account_id:'account',project:'proj',hosting_group_id:'default'}});
  const guide=await readDomainGuide('org','site');
  expect(guide).toMatchObject({state:'live',traffic_live:false,next_action:'retry_validation',current_phase:'Cloudflare Pages does not serve example.com (custom domain deactivated)'});
  expect(guide.checks.find(check=>check.id==='pages_domain:example.com')).toMatchObject({status:'action_required',message:issue.message,details:{code:'pages_domain_not_active',status:'deactivated',retryable:true}});
  // Reading never retries validation.
  expect(mocks.provider.mock.calls.some(([, options])=>options?.method)).toBe(false);

  network.respond = () => new Response(null, { status: 522 });
  const retried=await domainGuideAction('org','site',{action:'retry_validation'}) as Awaited<ReturnType<typeof readDomainGuide>>;
  expect(mocks.provider.mock.calls.filter(([path, options])=>path===route&&options?.method==='PATCH')).toHaveLength(1);
  expect(retried.serving_check).toMatchObject({pages_domain:{status:'pending',retry:'requested'},pages_issue:{status:'pending'}});
  expect(retried.next_action).toBe('retry_validation');
  // Idempotent: an immediate repeat does not retry again.
  await domainGuideAction('org','site',{action:'retry_validation'});
  expect(mocks.provider.mock.calls.filter(([path, options])=>path===route&&options?.method==='PATCH')).toHaveLength(1);

  pages={status:'active'};
  network.respond = () => new Response(null, { headers: { 'x-typeroll-publication': 'pub' } });
  const healed=await domainGuideAction('org','site',{action:'retry_validation'}) as Awaited<ReturnType<typeof readDomainGuide>>;
  expect(healed).toMatchObject({traffic_live:true,next_action:'none'});
  expect(healed.checks.find(check=>check.id==='pages_domain:example.com')).toMatchObject({status:'ready'});
});
it('rejects a validation retry for a host that is not live', async () => {
  await expect(domainGuideAction('org','site',{action:'retry_validation'})).rejects.toMatchObject({code:'pages_validation_not_applicable'});
});
it('warns before the switch that a previous Cloudflare for SaaS host must release the domain (CH-07)', async () => {
  const {siteDomainConfigPath}=await import('../../lib/publishing/domain-config');
  await getStore().updateDoc(siteDomainConfigPath('org','site'),{state:'ready_to_switch',candidate:{id:'cand',job_id:'job'},
    preparation:{hostname:'example.com',provider_status:'pending',certificate_ready:false,requirements:[],dns_fingerprint:'f',action:'complete_validation',has_existing_traffic:true,validation_blocker:null}});
  network.respond = () => new Response(null, { status: 200, headers: { 'x-kinsta-cache': 'HIT' } });
  const guide=await readDomainGuide('org','site');
  expect(guide.checks.find(check=>check.id==='previous_host_saas:example.com')).toMatchObject({status:'external',details:{code:'previous_host_saas_hostname',provider:{provider:'kinsta'}}});
  expect(guide.switch_summary.previous_host).toMatchObject({code:'previous_host_saas_hostname',message:expect.stringContaining('right before or right after approving the switch')});
  // A warning only: it never blocks preparation.
  expect(guide.checks.find(check=>check.id==='host_requirements')?.status).toBe('ready');
  expect(guide.can_prepare).toBe(true);
});
it('says while the domain is prepared that the www address has no DNS record, without blocking', async () => {
  const guide=await readDomainGuide('org','site');
  expect(guide.checks.filter(check=>check.id==='www_redirect:www.example.com')).toEqual([expect.objectContaining({status:'action_required',details:expect.objectContaining({code:'www_redirect_record_missing',remedy:expect.stringContaining('before the switch')})})]);
  expect(guide.can_prepare).toBe(true);
});
it('offers repair_previous_host_redirects when a live site has a previous address without its 301', async () => {
  const {siteDomainConfigPath}=await import('../../lib/publishing/domain-config');
  const config=await getSiteDomains('org','site');
  await getStore().updateDoc(siteDomainConfigPath('org','site'),{state:'live',active:config.desired,published:{hosts:config.desired,dns_mode:'automatic',publication_id:'pub',job_id:'job'}});
  await getStore().setDoc(paths.deploy('org','site','job'),{status:'succeeded',phase:'published'});
  await getStore().setDoc(`${paths.site('org','site')}/publishing_targets/main`,{last_publication:{publication_id:'pub',snapshot_job_id:'job'}});
  const issue={code:'redirect_rule_quota',message:'sites.example.com has 10 of 10 Single Redirect rules.',remedy:'Free a rule, then run repair_previous_host_redirects.'};
  mocks.previous.mockResolvedValue([{host:'site-1.sites.example.com',target_host:'example.com',mode:'noindex',status:'warning',message:issue.message,issue,next_action:'repair_previous_host_redirects'}]);
  const guide=await readDomainGuide('org','site');
  expect(guide).toMatchObject({state:'live',traffic_live:true,next_action:'repair_previous_host_redirects'});
  expect(guide.checks.find(check=>check.id==='previous:site-1.sites.example.com')).toMatchObject({status:'action_required',details:{code:'redirect_rule_quota',remedy:issue.remedy,next_action:'repair_previous_host_redirects'}});
  mocks.repair.mockResolvedValue({action:'repair_previous_host_redirects',repaired:[],remaining:[]});
  expect(await domainGuideAction('org','site',{action:'repair_previous_host_redirects'})).toMatchObject({action:'repair_previous_host_redirects'});
  expect(mocks.repair).toHaveBeenCalledWith('org','site');
  mocks.previous.mockResolvedValue([{host:'site-1.sites.example.com',target_host:'example.com',mode:'redirect',status:'verified',message:'301',issue:null,next_action:null}]);
  expect(await readDomainGuide('org','site')).toMatchObject({next_action:'none'});
});
it('puts an inactive Pages custom domain before a missing previous-address redirect', async () => {
  const {siteDomainConfigPath}=await import('../../lib/publishing/domain-config');
  const config=await getSiteDomains('org','site');
  const issue={code:'pages_domain_not_active',host:'example.com',status:'pending',retryable:true,remedy:'Remove it from the previous host.',message:'The Cloudflare Pages custom domain example.com is pending, not active.'};
  await getStore().updateDoc(siteDomainConfigPath('org','site'),{state:'live',active:config.desired,published:{hosts:config.desired,dns_mode:'automatic',publication_id:'pub',job_id:'job'},
    serving_check:{status:'inconclusive',publication_id:'pub',website_host:'example.com',job_id:'job',live_at:new Date().toISOString(),checked_at:new Date().toISOString(),next_check_at:null,hosts:[],observed:null,issue:null,
      pages_domain:{host:'example.com',status:'pending',validation_method:'http',validation_status:'pending',error_message:null,checked_at:new Date().toISOString(),retried_at:null,retry:null},pages_issue:issue}});
  await getStore().setDoc(paths.deploy('org','site','job'),{status:'succeeded',phase:'published'});
  await getStore().setDoc(`${paths.site('org','site')}/publishing_targets/main`,{last_publication:{publication_id:'pub',snapshot_job_id:'job'}});
  const redirectIssue={code:'redirect_rule_quota',message:'sites.example.com has 10 of 10 Single Redirect rules.',remedy:'Free a rule, then run repair_previous_host_redirects.'};
  mocks.previous.mockResolvedValue([{host:'site-1.sites.example.com',target_host:'example.com',mode:'noindex',status:'warning',message:redirectIssue.message,issue:redirectIssue,next_action:'repair_previous_host_redirects'}]);
  const guide=await readDomainGuide('org','site');
  expect(guide).toMatchObject({traffic_live:false,next_action:'retry_validation'});
  expect(guide.checks.find(check=>check.id==='previous:site-1.sites.example.com')).toMatchObject({status:'action_required'});
});

describe('a candidate that waits for approval', () => {
  const pagesRoute = '/accounts/account/pages/projects/proj/domains/example.com';
  let pages: Record<string, unknown>;
  let records: Array<Record<string, unknown>>;
  const domainReads = () => mocks.provider.mock.calls.filter(([path, options]) => path === pagesRoute && !options?.method).length;
  beforeEach(async () => {
    const { siteDomainConfigPath, domainPublicationRevision } = await import('../../lib/publishing/domain-config');
    pages = { status: 'initializing' };
    records = [{ id: 'wordpress', type: 'A', name: 'example.com', content: '192.0.2.10', proxied: false }];
    mocks.provider.mockImplementation(async (path: string, options?: { method?: string }) => {
      if (options?.method) throw new Error(`no provider writes: ${options.method} ${path}`);
      if (path === pagesRoute) return pages;
      if (path.startsWith('/zones?')) return [{ id: 'zone', name: 'example.com', status: 'active', account: { id: 'account' }, name_servers: ['ns1.example.net', 'ns2.example.net'] }];
      if (path.startsWith('/zones/zone/dns_records')) return records;
      return [{ certificate_status: 'active', hosts: ['example.com', '*.example.com'] }];
    });
    const config = await getSiteDomains('org', 'site');
    // What the preparation job stored once, while Cloudflare still initialized the custom domain (production, 2026-12-21).
    await getStore().updateDoc(siteDomainConfigPath('org', 'site'), { state: 'preparing',
      candidate: { id: 'cand', job_id: 'job', revision: domainPublicationRevision(config), commit: 'c', deployment_id: 'd', verified_at: new Date().toISOString() },
      published: { hosts: config.desired, dns_mode: 'automatic', publication_id: 'cand', job_id: 'job' },
      preparation: { hostname: 'example.com', provider_status: 'initializing', certificate_ready: false, requirements: [], dns_fingerprint: 'stale', action: 'complete_validation', has_existing_traffic: true, validation_blocker: null } });
    await getStore().setDoc(paths.deploy('org', 'site', 'job'), { status: 'running', phase: 'awaiting domain cutover approval', publication_intent: 'domain_prepare',
      git_publication: { publication_id: 'cand', account_id: 'account', project: 'proj' } });
    await getStore().setDoc(`${paths.site('org', 'site')}/publishing_targets/main`, { last_publication: { publication_id: 'cand', snapshot_job_id: 'job' } });
  });

  it('re-reads a stale preparation on check and offers the validation window from the facts', async () => {
    const guide = await readDomainGuide('org', 'site');
    expect(domainReads()).toBe(1);
    expect(guide).toMatchObject({ state: 'ready_to_switch', next_action: 'approve',
      preparation: { provider_status: 'initializing', certificate_ready: false, validation_blocker: { code: 'domain_prevalidation_unavailable', resolution: 'accept_validation_window' } } });
    expect(guide.switch_summary.interruption).toContain('its current record points elsewhere');
    expect(guide.switch_summary.validation_timeout_minutes).toBe(30);
    // Polling reads re-read Cloudflare at most once a minute.
    await readDomainGuide('org', 'site');
    expect(domainReads()).toBe(1);
  });

  it('accepts every next_action it returns: refresh re-reads without a build while validation is pending', async () => {
    pages = { status: 'pending', validation_data: { method: 'txt', txt_name: '_cf.example.com', txt_value: 'proof', status: 'pending' } };
    const guide = await readDomainGuide('org', 'site');
    expect(guide).toMatchObject({ state: 'preparing', next_action: 'refresh', preparation: { validation_blocker: null } });
    pages = { status: 'active' };
    const refreshed = await domainGuideAction('org', 'site', { action: 'refresh' }) as Awaited<ReturnType<typeof readDomainGuide>>;
    expect(domainReads()).toBe(2);
    expect(refreshed).toMatchObject({ state: 'ready_to_switch', next_action: 'approve', preparation: { certificate_ready: true } });
    expect((await getStore().listDocs(paths.deploys('org', 'site'))).map(job => job.id)).toEqual(['job']);
    const { siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
    await getStore().updateDoc(siteDomainConfigPath('org', 'site'), { state: 'failed' });
    await expect(domainGuideAction('org', 'site', { action: 'refresh' })).rejects.toMatchObject({ code: 'domain_refresh_not_applicable' });
    expect((await readDomainGuide('org', 'site')).next_action).toBe('prepare');
  });

  it('decides approval on a fresh read instead of the stored pending preparation', async () => {
    const { approveDomainCutover, siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
    const stored = await getSiteDomains('org', 'site');
    pages = { status: 'active' };
    // The queue is not part of this test; the decision before it is.
    // The name's record still leads to the old host, so the owning organization approves.
    await approveDomainCutover('org', 'site', { revision: stored.revision, candidate_id: 'cand' }, { owner: true }).catch(error => expect(error).toMatchObject({ code: 'cutover_enqueue_failed' }));
    expect(domainReads()).toBe(1);
    const approved = await getStore().getDoc<any>(siteDomainConfigPath('org', 'site'));
    expect(approved).toMatchObject({ state: 'distributing', validation_timeout_minutes: 30, approved_preparation: { certificate_ready: true, provider_status: 'active', owner_approval_required: true } });
  });

  it('refuses approval while www still leads to the old server without a decision, and lists every host in the guide', async () => {
    const { approveDomainCutover, saveSiteDomains: save, siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
    const stored = await getSiteDomains('org', 'site');
    pages = { status: 'active' };
    // The record appeared after the preparation: approval reads the zone again.
    records.push({ id: 'www', type: 'A', name: 'www.example.com', content: '192.0.2.10', proxied: false });
    await expect(approveDomainCutover('org', 'site', { revision: stored.revision, candidate_id: 'cand' }, { owner: true }))
      .rejects.toMatchObject({ status: 409, code: 'host_decision_required', details: { blockers: [expect.objectContaining({ host: 'www.example.com' })] } });
    expect((await getStore().getDoc<any>(siteDomainConfigPath('org', 'site'))).state).not.toBe('distributing');
    const guide = await readDomainGuide('org', 'site');
    expect(guide.host_plan).toMatchObject({ zone: 'example.com', undecided: ['www.example.com'] });
    expect(guide.checks.filter(check => check.id.startsWith('host_decision:'))).toEqual([
      expect.objectContaining({ id: 'host_decision:www.example.com', status: 'action_required', details: expect.objectContaining({ kind: 'www', decision: 'undecided', points_to: 'elsewhere', blocking: true }) }),
    ]);
    // Leaving the host where it is, with the reason, is a decision: the approval passes the host check.
    await save('org', 'site', { revision: stored.revision, website_host: 'example.com', dns_mode: 'automatic', excluded_hosts: [{ host: 'www.example.com', reason: 'Serves the webshop' }] });
    expect((await readDomainGuide('org', 'site')).checks.find(check => check.id === 'host_decision:www.example.com')).toMatchObject({ status: 'ready', message: 'www.example.com is left out of the domain switch: Serves the webshop' });
    await approveDomainCutover('org', 'site', { revision: stored.revision, candidate_id: 'cand' }, { owner: true }).catch(error => expect(error).toMatchObject({ code: 'cutover_enqueue_failed' }));
    expect((await getStore().getDoc<any>(siteDomainConfigPath('org', 'site'))).state).toBe('distributing');
  });
});

// A live site: the leftovers of a finished domain change, and a website record that is DNS only. The website host
// may be an apex, a www name or any other subdomain, also one several levels below the zone.
describe.each(['example.com', 'www.example.com', 'blog.example.com', 'docs.eu.example.com'])('a live site on %s', host => {
  let records: any[] = [];
  const pagesRecord = (proxied: boolean) => [{ id: 'own', type: 'CNAME', name: host, content: 'proj.pages.dev', proxied }];
  const check = (guide: Awaited<ReturnType<typeof readDomainGuide>>, id: string) => guide.checks.find(item => item.id === id);
  async function live(change: Record<string, unknown> = {}) {
    const { siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
    const saved = await getSiteDomains('org', 'site');
    const config = host === saved.desired.website_host ? saved : await saveSiteDomains('org', 'site', { revision: saved.revision, website_host: host, dns_mode: 'automatic' });
    await getStore().updateDoc(siteDomainConfigPath('org', 'site'), { state: 'live', active: config.desired, active_dns_mode: 'automatic',
      published: { hosts: config.desired, dns_mode: 'automatic', publication_id: 'current', job_id: 'current-job' },
      serving_check: { status: 'serving', publication_id: 'current', website_host: host, job_id: 'current-job', live_at: new Date().toISOString(), checked_at: new Date().toISOString(), next_check_at: null, hosts: [] },
      ...change });
    await getStore().setDoc(paths.deploy('org', 'site', 'current-job'), { version_id: 'main', status: 'succeeded', phase: 'live' });
    await getStore().setDoc(`${paths.site('org', 'site')}/publishing_targets/main`, { job_id: null, last_publication: { publication_id: 'current', snapshot_job_id: 'current-job' } });
    return siteDomainConfigPath('org', 'site');
  }
  const stale = () => ({
    candidate: { id: 'old', job_id: 'old-job', revision: 'old-revision', commit: 'c', deployment_id: 'd', verified_at: '2026-11-01T00:00:00.000Z' },
    preparation: { hostname: host, provider_status: 'active', certificate_ready: true, requirements: [], dns_fingerprint: 'reviewed', action: 'approve_cutover', has_existing_traffic: true, validation_blocker: null },
    cutover_approved_revision: null, approved_preparation: null });
  beforeEach(() => {
    records = pagesRecord(true);
    mocks.provider.mockImplementation(async (path: string, options?: { method?: string }) => {
      if (options?.method) throw new Error(`no provider writes: ${options.method} ${path}`);
      if (path.startsWith('/zones?')) return path.includes('name=example.com&') ? [{ id: 'zone', name: 'example.com', status: 'active', account: { id: 'account' }, name_servers: ['ns1.example.net', 'ns2.example.net'] }] : [];
      if (path.startsWith('/zones/zone/dns_records')) return records;
      return [{ certificate_status: 'active', hosts: ['example.com', '*.example.com'] }];
    });
  });

  it('with nothing pending is live, has nothing to do, and refresh is a no-op', async () => {
    const path = await live();
    const before = await getStore().getDoc(path);
    const guide = await readDomainGuide('org', 'site');
    expect(guide).toMatchObject({ traffic_live: true, next_action: 'none', can_prepare: true });
    // A recommended step outside Typeroll, never a blocker.
    expect(guide.checks.find(check => check.id === 'search_console_sitemap')).toMatchObject({ status: 'external', details: { sitemap_url: expect.stringMatching(/^https:\/\/.+\/sitemap\.xml$/), blocking: false } });
    expect(check(guide, 'stale_preparation')).toBeUndefined();
    expect(guide.checks.some(item => item.id.startsWith('website_record_not_proxied'))).toBe(false);
    const refreshed = await domainGuideAction('org', 'site', { action: 'refresh' }) as any;
    expect(refreshed).toMatchObject({ stale_preparation: { cleared: false, candidate_id: null }, traffic_live: true, next_action: 'none' });
    expect(await getStore().getDoc(path)).toEqual(before);
  });

  it('offers refresh for a stale preparation and clears it without a build, a publication or a provider write', async () => {
    const path = await live(stale());
    const guide = await readDomainGuide('org', 'site');
    expect(guide).toMatchObject({ traffic_live: true, next_action: 'refresh', can_prepare: true });
    expect(check(guide, 'stale_preparation')).toMatchObject({ status: 'waiting', details: { candidate_id: 'old', next_action: 'refresh' } });
    expect(guide.switch_summary.website).toMatchObject({ action: 'approve_cutover' });
    // Approval and preparation are no way out: one refuses a live site, the other would republish.
    const { approveDomainCutover } = await import('../../lib/publishing/domain-config');
    await expect(approveDomainCutover('org', 'site', { revision: guide.revision, candidate_id: 'old' }, { owner: true })).rejects.toMatchObject({ status: 409 });
    const refreshed = await domainGuideAction('org', 'site', { action: 'refresh' }) as any;
    expect(refreshed).toMatchObject({ stale_preparation: { cleared: true, candidate_id: 'old' }, state: 'live', traffic_live: true, next_action: 'none', candidate: null, preparation: null,
      switch_summary: { website: null }, cutover: null });
    expect(check(refreshed, 'stale_preparation')).toBeUndefined();
    expect(await getStore().getDoc(path)).toMatchObject({ state: 'live', revision: guide.revision, active: { website_host: host }, published: { publication_id: 'current' } });
    expect((await getStore().listDocs(paths.deploys('org', 'site'))).map(job => job.id)).toEqual(['current-job']);
    expect(mocks.provider.mock.calls.every(([, options]) => !options?.method)).toBe(true);
    // Idempotent.
    expect((await domainGuideAction('org', 'site', { action: 'refresh' }) as any).stale_preparation).toEqual({ cleared: false, candidate_id: null });
  });

  it('keeps a preparation whose switch can still be restored, and one of a running publication', async () => {
    const path = await live({ ...stale(), published: { hosts: { website_host: host, media_host: null, media_path_prefix: '' }, dns_mode: 'automatic', publication_id: 'old', job_id: 'old-job' } });
    await getStore().setDoc(`${paths.site('org', 'site')}/publishing_targets/main`, { job_id: null, last_publication: { publication_id: 'old', snapshot_job_id: 'old-job' } });
    await getStore().setDoc(paths.deploy('org', 'site', 'old-job'), { version_id: 'main', status: 'succeeded', phase: 'live' });
    await getStore().setDoc(`${paths.site('org', 'site')}/domain_cutovers/old`, { revision: 'r', candidate_id: 'old', state: 'live', deadline_at: 0, entries: [], errors: [], previous_active: null });
    const guide = await readDomainGuide('org', 'site');
    expect(guide).toMatchObject({ next_action: 'none', cutover: { state: 'live' } });
    expect(check(guide, 'stale_preparation')).toBeUndefined();
    await expect(domainGuideAction('org', 'site', { action: 'refresh' })).rejects.toMatchObject({ status: 409, code: 'domain_rollback_available' });
    await getStore().setDoc(paths.deploy('org', 'site', 'next-job'), { version_id: 'main', status: 'running', phase: 'building' });
    await getStore().updateDoc(`${paths.site('org', 'site')}/publishing_targets/main`, { job_id: 'next-job' });
    await expect(domainGuideAction('org', 'site', { action: 'refresh' })).rejects.toMatchObject({ status: 409, code: 'publication_in_progress' });
    expect(await getStore().getDoc(path)).toMatchObject({ candidate: { id: 'old' }, preparation: { action: 'approve_cutover' } });
  });

  // What existing live Sites look like: the change was approved and switched, and later publications replaced it.
  it('does not announce an approved domain change that later publications replaced, and still clears it on request', async () => {
    const approved = { ...stale(), cutover_approved_revision: 'old-revision', approved_preparation: stale().preparation };
    const path = await live(approved);
    const guide = await readDomainGuide('org', 'site');
    expect(guide).toMatchObject({ traffic_live: true, next_action: 'none', can_prepare: true });
    expect(check(guide, 'stale_preparation')).toBeUndefined();
    const refreshed = await domainGuideAction('org', 'site', { action: 'refresh', revision: guide.revision, candidate_id: 'old' }) as any;
    expect(refreshed).toMatchObject({ stale_preparation: { cleared: true, candidate_id: 'old' }, next_action: 'none', candidate: null });
    expect(await getStore().getDoc(path)).toMatchObject({ state: 'live', revision: guide.revision, published: { publication_id: 'current' } });
  });

  // Right after a switch with external DNS: no journal, and the candidate is the live publication.
  it.each(['external', 'automatic'] as const)('right after going live with %s DNS has nothing to do and keeps the DNS instructions of the live publication', async dns_mode => {
    const hosts = { website_host: host, media_host: null, media_path_prefix: '' };
    const requirements = [{ phase: 'traffic', type: 'CNAME', name: host, content: 'proj.pages.dev', proxied: dns_mode === 'automatic', status: 'required' }];
    const preparation = { ...stale().preparation, requirements };
    const path = await live({ ...stale(), preparation, cutover_approved_revision: 'old-revision', approved_preparation: preparation, dns_mode, active_dns_mode: dns_mode,
      redirect_preparations: [{ host: `r.${host}`, requirements: [{ phase: 'traffic', type: 'CNAME', name: `r.${host}`, content: host, proxied: true, status: 'required' }] }],
      published: { hosts, dns_mode, publication_id: 'old', job_id: 'old-job' } });
    await getStore().setDoc(`${paths.site('org', 'site')}/publishing_targets/main`, { job_id: null, last_publication: { publication_id: 'old', snapshot_job_id: 'old-job' } });
    await getStore().setDoc(paths.deploy('org', 'site', 'old-job'), { version_id: 'main', status: 'succeeded', phase: 'live' });
    const before = await getStore().getDoc(path);
    const guide = await readDomainGuide('org', 'site');
    expect(guide).toMatchObject({ traffic_live: true, next_action: 'none', switch_summary: { website: { requirements }, redirects: [{ host: `r.${host}` }] } });
    expect(check(guide, 'stale_preparation')).toBeUndefined();
    // Refresh is not offered, and asking for it anyway clears nothing.
    const refreshed = await domainGuideAction('org', 'site', { action: 'refresh', revision: guide.revision, candidate_id: 'old' }) as any;
    expect(refreshed).toMatchObject({ stale_preparation: { cleared: false, candidate_id: 'old', kept: 'current_publication' }, next_action: 'none', preparation: { requirements } });
    expect(await getStore().getDoc(path)).toEqual(before);
  });

  it('refuses a refresh that names another revision or candidate than the stored one', async () => {
    const path = await live(stale());
    const before = await getStore().getDoc(path);
    const guide = await readDomainGuide('org', 'site');
    await expect(domainGuideAction('org', 'site', { action: 'refresh', revision: 'earlier', candidate_id: 'old' })).rejects.toMatchObject({ status: 409, code: 'domain_revision_conflict' });
    await expect(domainGuideAction('org', 'site', { action: 'refresh', revision: guide.revision, candidate_id: 'another' })).rejects.toMatchObject({ status: 409, code: 'domain_revision_conflict' });
    expect(await getStore().getDoc(path)).toEqual(before);
  });

  it('notes a DNS-only website record under automatic DNS without asking for anything', async () => {
    await live();
    const proxied = await readDomainGuide('org', 'site');
    records = pagesRecord(false);
    const guide = await readDomainGuide('org', 'site');
    const id = `website_record_not_proxied:${host}`;
    // The same for a host at any depth: a note, not "action required", and no claim about certificates.
    expect(check(guide, id)).toMatchObject({ status: 'info',
      details: { code: 'website_record_not_proxied', zone: 'example.com', blocking: false, records: [{ type: 'CNAME', content: 'proj.pages.dev', proxied: false }] } });
    expect(check(guide, id)!.message).toContain(`${host} is live and its website record in example.com is DNS only`);
    expect(check(guide, id)!.message).toContain('No action is required.');
    expect(check(guide, id)!.message).not.toMatch(/certificate|Universal SSL|creates it proxied/i);
    if (!host.startsWith('www.')) expect(check(guide, id)!.message).not.toContain('www.');
    expect(guide.checks.filter(item => item.status === 'action_required').map(item => item.id)).toEqual(proxied.checks.filter(item => item.status === 'action_required').map(item => item.id));
    // Everything the site could do before, it still can: the same answers as with a proxied record.
    expect(guide).toMatchObject({ traffic_live: true, next_action: 'none', can_prepare: true, current_phase: proxied.current_phase });
    for (const other of proxied.checks) expect(check(guide, other.id)?.status, other.id).toBe(other.status);
    expect(guide.checks.map(item => item.id).filter(item => item !== id)).toEqual(proxied.checks.map(item => item.id));
    expect(guide.checks.filter(item => item.id.startsWith('www_redirect:')).map(item => item.id)).toEqual(proxied.checks.filter(item => item.id.startsWith('www_redirect:')).map(item => item.id));
  });

  it('does not flag a DNS-only record where DNS is managed outside Typeroll', async () => {
    await live({ dns_mode: 'external', active_dns_mode: 'external', published: { hosts: { website_host: host, media_host: null, media_path_prefix: '' }, dns_mode: 'external', publication_id: 'current', job_id: 'current-job' } });
    records = pagesRecord(false);
    const guide = await readDomainGuide('org', 'site');
    expect(guide.checks.some(item => item.id.startsWith('website_record_not_proxied'))).toBe(false);
    expect(guide).toMatchObject({ traffic_live: true, next_action: 'none' });
  });
});

it('does not clear a preparation that still waits for approval: refresh re-reads it instead', async () => {
  const { siteDomainConfigPath, domainPublicationRevision } = await import('../../lib/publishing/domain-config');
  const config = await getSiteDomains('org', 'site');
  mocks.provider.mockImplementation(async (path: string) => path.includes('/pages/projects/') ? { status: 'active' }
    : path.startsWith('/zones?') ? [{ id: 'zone', name: 'example.com', status: 'active', account: { id: 'account' }, name_servers: [] }]
      : path.startsWith('/zones/zone/dns_records') ? [{ id: 'old', type: 'A', name: 'example.com', content: '192.0.2.10', proxied: false }] : []);
  await getStore().updateDoc(siteDomainConfigPath('org', 'site'), { state: 'ready_to_switch',
    candidate: { id: 'cand', job_id: 'job', revision: domainPublicationRevision(config), commit: 'c', deployment_id: 'd', verified_at: new Date().toISOString() },
    published: { hosts: config.desired, dns_mode: 'automatic', publication_id: 'cand', job_id: 'job' },
    preparation: { hostname: 'example.com', provider_status: 'active', certificate_ready: true, requirements: [], dns_fingerprint: 'reviewed', action: 'approve_cutover', has_existing_traffic: true, validation_blocker: null } });
  await getStore().setDoc(paths.deploy('org', 'site', 'job'), { status: 'running', phase: 'awaiting domain cutover approval', publication_intent: 'domain_prepare', git_publication: { publication_id: 'cand', account_id: 'account', project: 'proj' } });
  await getStore().setDoc(`${paths.site('org', 'site')}/publishing_targets/main`, { last_publication: { publication_id: 'cand', snapshot_job_id: 'job' } });
  const refreshed = await domainGuideAction('org', 'site', { action: 'refresh' }) as any;
  expect(refreshed).toMatchObject({ state: 'ready_to_switch', next_action: 'approve', candidate: { id: 'cand' }, preparation: { action: 'approve_cutover' } });
  expect(refreshed).not.toHaveProperty('stale_preparation');
  expect(await getStore().getDoc(paths.deploy('org', 'site', 'job'))).toMatchObject({ status: 'running', phase: 'awaiting domain cutover approval' });
});
