// Hosting migration (lib/publishing/hosting-migration.ts): a published site
// moves to a Hosting Group in another Cloudflare account without a rebuild.
// These pin the order copy → verify → approve → switch → prove → commit →
// cleanup, that each guard refuses (falsified once each), that nothing
// changes for visitors before an approval with confirm_live_domains, and that
// rollback restores the previous assignment. Cloudflare, the public web and
// storage are fakes in memory: no test reaches the network.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { MAIN_VERSION_ID, paths, type Site } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { ProviderError } from '../../lib/publishing/providers.mjs';

const ORG = 'orgone';
const SITE = 'shop';
const A = 'a'.repeat(32);
const B = 'b'.repeat(32);
const PUBLICATION = 'pub-1';
const NS_A = ['ana.ns.cloudflare.com', 'bob.ns.cloudflare.com'];
const NS_B = ['cat.ns.cloudflare.com', 'dan.ns.cloudflare.com'];

const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const pagesHash = (value: string) => createHash('md5').update(value).digest('hex');

interface Zone { id: string; name: string; status: string; account: string; name_servers: string[] }
interface Project { name: string; account: string; production_branch: string; subdomain: string; source?: unknown; domains: Map<string, { status: string }>; deployments: any[] }

const fake = vi.hoisted(() => ({ state: null as any }));
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({
  cloudflareClient: vi.fn(async (_org: string, _fetch: unknown, _rev: unknown, group = 'default') => fake.state.client(group === 'group-b' ? fake.state.B : fake.state.A)),
}));

function world(options: { apex?: boolean } = {}) {
  const website = options.apex ? 'example.com' : 'www.example.com';
  const zones: Zone[] = [{ id: 'zone-a', name: 'example.com', status: 'active', account: A, name_servers: NS_A }];
  const records: Record<string, any[]> = {
    'zone-a': [
      { id: 'r-web', type: 'CNAME', name: website, content: 'oldproj.pages.dev', proxied: true, ttl: 1 },
      { id: 'r-mx', type: 'MX', name: 'example.com', content: 'mx.mail.test', priority: 10, proxied: false, ttl: 3600 },
      { id: 'r-txt', type: 'TXT', name: 'example.com', content: 'v=spf1 -all', proxied: false, ttl: 3600 },
      { id: 'r-ns', type: 'NS', name: 'example.com', content: NS_A[0], proxied: false, ttl: 3600 },
    ],
  };
  const projects = new Map<string, Project>();
  projects.set(`${A}/oldproj`, { name: 'oldproj', account: A, production_branch: 'main', subdomain: 'oldproj.pages.dev', domains: new Map([[website, { status: 'active' }]]), deployments: [{ id: 'dep-old' }] });
  const rulesets: Record<string, { id: string; rules: any[] }> = {
    'zone-a/http_config_settings': { id: 'rs-a', rules: [
      { id: 'x1', ref: 'typeroll_compression_shop', description: 'Typeroll: stream static HTML', expression: '(http.host eq "www.example.com")', action: 'set_config', action_parameters: { disable_zaraz: true }, enabled: true },
      { id: 'x2', ref: 'customer_rule', description: 'Customer rule', expression: 'true', action: 'set_config', action_parameters: {}, enabled: true },
    ] },
  };
  const files: Record<string, { body: string; route: string; status: number; type: string }> = {
    'index.html': { body: '<h1>Home</h1>', route: '/', status: 200, type: 'text/html; charset=utf-8' },
    'about.html': { body: '<h1>About</h1>', route: '/about', status: 200, type: 'text/html; charset=utf-8' },
    'assets/app.css': { body: 'body{color:red}', route: '/assets/app.css', status: 200, type: 'text/css' },
    '404.html': { body: '<h1>Missing</h1>', route: '__missing__', status: 404, type: 'text/html' },
  };
  const redirects = '/old /about 301\n';
  const receipt = {
    format: 1, target: { account: A, project: 'oldproj' },
    files: { ...Object.fromEntries(Object.entries(files).map(([name, file]) => [name, { sha256: sha(file.body), size: Buffer.byteLength(file.body) }])), _redirects: { sha256: sha(redirects), size: Buffer.byteLength(redirects) } },
    manifest: Object.fromEntries(Object.entries(files).map(([name, file]) => [`/${name}`, pagesHash(file.body)])),
    controls: { _redirects: Buffer.from(redirects).toString('base64') },
  };
  const state = {
    A, B, zones, records, projects, rulesets, files, receipt, website,
    calls: [] as string[], uploaded: new Set<string>(), uploads: [] as any[], storage: new Map<string, Buffer>(), scheduled: [] as any[],
    publicNs: { 'example.com': NS_A } as Record<string, string[]>,
    tamper: null as null | string, serving: 'ok' as 'ok' | 'down', verifyOk: true, receiptAvailable: true,
    refuse: null as null | RegExp,
    client(account: string) {
      return async (route: string, opts: any = {}) => {
        const method = opts.method ?? 'GET';
        state.calls.push(`${method} ${route}`);
        if (state.refuse?.test(`${method} ${route}`)) throw new ProviderError('Cloudflare', 400, [1000]);
        const missing = () => { if (opts.missing) return null; throw new ProviderError('Cloudflare', 404, [7003]); };
        let m = /^\/zones\?account\.id=([^&]+)&name=([^&]+)/.exec(route);
        if (m) return zones.filter(zone => zone.account === account && zone.account === decodeURIComponent(m![1]) && zone.name === decodeURIComponent(m![2]))
          .map(zone => ({ id: zone.id, name: zone.name, status: zone.status, account: { id: zone.account }, name_servers: zone.name_servers }));
        if (route === '/zones' && method === 'POST') {
          const zone = { id: 'zone-b', name: opts.body.name, status: 'pending', account: opts.body.account.id, name_servers: NS_B };
          zones.push(zone); records[zone.id] = []; return { id: zone.id };
        }
        m = /^\/zones\/([^/?]+)(.*)$/.exec(route);
        if (m) {
          const zoneId = m[1], rest = m[2];
          const zone = zones.find(item => item.id === zoneId && item.account === account);
          if (!zone) return missing();
          const list = records[zoneId];
          let r = /^\/dns_records\?name=([^&]+)/.exec(rest);
          if (r) return list.filter(record => record.name === decodeURIComponent(r![1]));
          if (rest.startsWith('/dns_records?per_page=')) return list;
          if (rest === '/dns_records' && method === 'POST') { const record = { id: `r-${list.length + 10}-${zoneId}`, ...opts.body }; list.push(record); return record; }
          r = /^\/dns_records\/([^/?]+)$/.exec(rest);
          if (r) {
            const index = list.findIndex(record => record.id === r![1]);
            if (index < 0) return missing();
            if (method === 'PATCH') { list[index] = { ...list[index], ...opts.body }; return list[index]; }
            if (method === 'DELETE') { list.splice(index, 1); return null; }
          }
          r = /^\/rulesets\/phases\/([a-z_]+)\/entrypoint$/.exec(rest);
          if (r) return rulesets[`${zoneId}/${r[1]}`] ?? missing();
          if (rest === '/rulesets' && method === 'POST') { const set = { id: `rs-${zoneId}-${opts.body.phase}`, rules: opts.body.rules }; rulesets[`${zoneId}/${opts.body.phase}`] = set; return set; }
          r = /^\/rulesets\/([^/]+)\/rules$/.exec(rest);
          if (r && method === 'POST') { Object.values(rulesets).find(set => set.id === r![1])!.rules.push(opts.body); return {}; }
        }
        m = /^\/accounts\/([a-f0-9]{32})\/pages\/projects(?:\/([a-z0-9-]+))?(.*)$/.exec(route);
        if (m && m[1] === account) {
          if (!m[2] && method === 'POST') {
            projects.set(`${account}/${opts.body.name}`, { name: opts.body.name, account, production_branch: opts.body.production_branch, subdomain: `${opts.body.name}.pages.dev`, domains: new Map(), deployments: [] });
            return {};
          }
          const project = projects.get(`${account}/${m[2]}`);
          const rest = m[3] ?? '';
          if (!project) return missing();
          if (!rest && method === 'GET') return { name: project.name, production_branch: project.production_branch, subdomain: project.subdomain, source: project.source, uses_functions: false,
            canonical_deployment: project.deployments.at(-1), latest_deployment: project.deployments.at(-1) };
          if (!rest && method === 'DELETE') { projects.delete(`${account}/${m[2]}`); return null; }
          if (rest === '/upload-token') return { jwt: `jwt-${project.name}` };
          if (rest === '/domains' && method === 'GET') return [...project.domains.keys()].map(name => ({ name }));
          if (rest === '/domains' && method === 'POST') {
            if (state.refuse?.test(`POST-DOMAIN ${project.name}`)) throw new ProviderError('Cloudflare', 400, [8000018]);
            project.domains.set(opts.body.name, { status: 'pending' }); return {};
          }
          const d = /^\/domains\/(.+)$/.exec(rest);
          if (d) {
            const host = decodeURIComponent(d[1]);
            if (method === 'DELETE') { project.domains.delete(host); return null; }
            const domain = project.domains.get(host);
            if (!domain) return missing();
            // Pages validates the host once an active zone sends it to this project.
            if (state.pointsAt(host) === `${project.name}.pages.dev`) domain.status = 'active';
            return { name: host, status: domain.status, validation_data: { method: 'http', status: domain.status === 'active' ? 'active' : 'pending' },
              verification_data: domain.status === 'active' ? {} : { error_message: 'CNAME record not set' } };
          }
          if (rest.startsWith('/deployments?')) return project.deployments;
          if (rest === '/deployments' && method === 'POST') {
            const form = opts.body as FormData;
            const deployment = { id: `dep-${project.name}`, url: `https://abcd1234.${project.name}.pages.dev`, project_name: project.name, environment: 'production', uses_functions: false, is_skipped: false,
              latest_stage: { name: 'deploy', status: 'success' }, aliases: [], short_id: 'abcd1234',
              deployment_trigger: { metadata: { commit_hash: form.get('commit_hash'), branch: form.get('branch') } }, manifest: JSON.parse(String(form.get('manifest'))) };
            project.deployments.push(deployment); return deployment;
          }
          const dep = /^\/deployments\/([^/?]+)$/.exec(rest);
          if (dep) return project.deployments.find(item => item.id === decodeURIComponent(dep[1])) ?? missing();
        }
        throw new Error(`Unexpected Cloudflare call ${method} ${route} for ${account}`);
      };
    },
    /** Where the active, publicly delegated zone sends a host. */
    pointsAt(host: string): string | null {
      const zone = zones.find(item => item.status === 'active' && (host === item.name || host.endsWith(`.${item.name}`)) && JSON.stringify(item.name_servers) === JSON.stringify(state.publicNs[item.name]));
      const record = zone && records[zone.id].find(item => item.name === host && item.type === 'CNAME');
      return record?.content ?? null;
    },
  };
  fake.state = state;
  return state;
}

type World = ReturnType<typeof world>;

async function store() { return (await import('../../lib/datastore')).getStore(); }
async function migration() { return import('../../lib/publishing/hosting-migration'); }

async function runtime(w: World, overrides: Record<string, unknown> = {}) {
  const { setHostingMigrationRuntime } = await migration();
  setHostingMigrationRuntime({
    publicFetch: (async (input: string) => {
      const url = new URL(input);
      if (url.hostname !== 'abc123.oldproj.pages.dev') throw new Error('unexpected source');
      const entry = Object.entries(w.files).find(([, file]) => file.route === url.pathname) ?? (url.pathname.includes('__typeroll-migration-missing-') ? Object.entries(w.files).find(([name]) => name === '404.html') : undefined);
      if (!entry) return new Response('no', { status: 404 });
      const [name, file] = entry;
      return new Response(w.tamper === name ? `${file.body} ` : file.body, { status: file.status, headers: { 'content-type': file.type } });
    }) as typeof fetch,
    assetsFetch: (async (input: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (input.endsWith('/check-missing')) return Response.json({ success: true, result: body.hashes.filter((hash: string) => !w.uploaded.has(hash)) });
      if (input.endsWith('/upload')) { for (const item of body) { w.uploaded.add(item.key); w.uploads.push(item); } return Response.json({ success: true, result: null }); }
      if (input.endsWith('/upsert-hashes')) return Response.json({ success: true, result: null });
      throw new Error(`unexpected assets call ${input}`);
    }) as typeof fetch,
    servingFetch: (async (input: string, init: RequestInit) => {
      const url = new URL(input);
      if (w.serving === 'down') return new Response('gone', { status: 404, headers: { server: 'nginx' } });
      const headers = { 'x-typeroll-publication': PUBLICATION, server: 'cloudflare', 'cf-ray': 'x' };
      if (url.pathname === '/.well-known/typeroll/publication.json') return new Response(init.method === 'HEAD' ? null : JSON.stringify({ id: PUBLICATION }), { status: 200, headers });
      return new Response(null, { status: 200, headers });
    }) as typeof fetch,
    nameServers: async zone => w.publicNs[zone] ?? null,
    liveReceipt: async () => w.receiptAvailable ? structuredClone(w.receipt) as any : null,
    storage: async (_org, work) => work({
      put: async (key, bytes) => { w.storage.set(key, bytes); },
      read: async key => { const value = w.storage.get(key); if (!value) throw new Error('NoSuchKey'); return value; },
      remove: async keys => { for (const key of keys) w.storage.delete(key); return { failed: [] }; },
    }),
    verifyStatic: async () => w.verifyOk,
    schedule: async (source, due) => { w.scheduled.push({ source, due }); },
    ...overrides,
  });
}

async function seed(w: World, extra: { site?: Partial<Site>; publication?: Record<string, unknown>; config?: Record<string, unknown> } = {}) {
  const s = await store();
  const { connectionPath } = await import('../../lib/publishing/connections');
  const { organizationDomainConfigPath, siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
  await s.setDoc(paths.org(ORG), { name: 'Org one' });
  await s.setDoc(paths.site(ORG, SITE), { name: 'Shop', created_at: '2026-01-01', hosting_adapter: 'cloudflare', hosting_assignment_locked: true, ...extra.site });
  await s.setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: '2026-01-01' });
  await s.setDoc(connectionPath(ORG, 'cloudflare'), { status: 'connected', revision: 'r1', cloudflare: { account_id: A, account_name: 'Old' } });
  await s.setDoc(connectionPath(ORG, 'cloudflare', 'group-b'), { status: 'connected', revision: 'r2', cloudflare: { account_id: B, account_name: 'New' } });
  await s.setDoc(organizationDomainConfigPath(ORG), { revision: 'o1', default_domain: null, sites_domain: 'sites.old-host.com', media_host: null, dns_mode: 'automatic', verified_at: null });
  await s.setDoc(`${paths.org(ORG)}/hosting_groups/group-b`, { name: 'Customer B', sites_domain: 'sites.new-host.com', dns_mode: 'automatic', revision: 'g1' });
  const hosts = { website_host: w.website, media_host: null, media_path_prefix: '' };
  await s.setDoc(siteDomainConfigPath(ORG, SITE), { revision: 'c1', desired: hosts, active: hosts, published: { hosts, dns_mode: 'automatic', publication_id: PUBLICATION, job_id: 'job-1' },
    dns_mode: 'automatic', state: 'live', media_aliases: [], ...extra.config });
  await s.setDoc(`${paths.site(ORG, SITE)}/publishing_targets/main`, { job_id: null, lease_id: null, lease_until: 0, last_publication: {
    publication_id: PUBLICATION, hosting_group_id: 'default', hosting_group_revision: 'o1', account_id: A, project: 'oldproj', owner: 'gh', repo: 'oldproj', branch: 'main',
    commit: 'c0ffee', deployment_id: 'dep-old', candidate_verified_id: 'dep-old', deployment_receipt: { id: 'dep-old', url: 'https://abc123.oldproj.pages.dev', uses_functions: false },
    build_engine_revision: 'e1', build_task_key: 'task-1', static_checks_key: `builds/${ORG}/checks/x.json`, website_host: w.website, ...extra.publication } });
  await s.setDoc(paths.deploy(ORG, SITE, 'job-1'), { status: 'succeeded', phase: 'live' });
}

async function act(input: Record<string, unknown>) { return (await migration()).hostingMigrationAction(ORG, SITE, input); }
/** Run scheduled steps until the migration stops making progress or waits for the owner. */
async function drain(limit = 20) {
  const { runScheduledHostingMigration, hostingMigrationPath } = await migration();
  const id = (await readSite()).hosting_migration!.id, path = hostingMigrationPath(ORG, SITE, id);
  for (let i = 0; i < limit; i++) {
    const before = (await (await store()).getDoc<any>(path))!;
    const next = await runScheduledHostingMigration(path, { id });
    const after = (await (await store()).getDoc<any>(path))!;
    if (next === null || after.revision === before.revision) return after;
  }
  return (await (await store()).getDoc<any>(path))!;
}
async function readSite() { return (await (await store()).getDoc<Site>(paths.site(ORG, SITE)))!; }
async function lastPublication() { return (await (await store()).getDoc<any>(`${paths.site(ORG, SITE)}/publishing_targets/main`))!.last_publication; }
const expectCode = async (promise: Promise<unknown>, code: string) => { await expect(promise).rejects.toMatchObject({ code }); };

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
});
afterEach(async () => {
  (await migration()).setHostingMigrationRuntime(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('check', () => {
  it('suggests dns_switch for a subdomain and lists the steps without changing anything', async () => {
    const w = world(); await runtime(w); await seed(w);
    const view: any = await act({ action: 'check', hosting_group_id: 'group-b' });
    expect(view.check.blockers).toEqual([]);
    expect(view.check.suggested_mode).toBe('dns_switch');
    expect(view.next_action).toBe('start');
    expect(w.calls.filter(call => !call.startsWith('GET'))).toEqual([]);
  });

  it.each([
    ['artifact_unavailable', (w: World) => { w.receiptAvailable = false; }, {}],
    ['same_hosting_account', async () => { const { connectionPath } = await import('../../lib/publishing/connections'); await (await store()).updateDoc(connectionPath(ORG, 'cloudflare', 'group-b'), { cloudflare: { account_id: A, account_name: 'Same' } }); }, {}],
    ['publication_in_progress', async () => { await (await store()).setDoc(paths.deploy(ORG, SITE, 'job-2'), { status: 'running' }); }, {}],
    ['bulk_redirects_unsupported', () => {}, { publication: { bulk_redirects: { chunks: 1, digest: 'd', count: 3 } } }],
    ['build_engine_required', () => {}, { publication: { build_engine_revision: undefined } }],
    ['domain_change_pending', () => {}, { config: { published: { hosts: { website_host: 'shop.example.com', media_host: null, media_path_prefix: '' }, dns_mode: 'automatic', publication_id: PUBLICATION, job_id: 'job-1' } } }],
    ['migrated_project_unsupported', () => {}, { site: { publishing_migration: { account_id: A, project: 'legacy', website_host: 'www.example.com', previous_deployment_id: 'x', hosting_group_id: 'default', migrated_at: '2026-01-01' } } }],
    ['site_transfer_in_progress', () => {}, { site: { transfer: { id: 't1' } } as any }],
  ])('refuses with %s', async (code, arrange, extra) => {
    const w = world(); await runtime(w); await seed(w, extra as any); await arrange(w);
    const view: any = await act({ action: 'check', hosting_group_id: 'group-b' });
    expect(view.check.blockers.map((item: any) => item.code)).toContain(code);
    await expectCode(act({ action: 'start', hosting_group_id: 'group-b', mode: 'dns_switch' }), code);
    expect((await readSite()).hosting_migration).toBeUndefined();
  });

  it('refuses dns_switch for an apex in another account and suggests zone_moves', async () => {
    const w = world({ apex: true }); await runtime(w); await seed(w);
    const view: any = await act({ action: 'check', hosting_group_id: 'group-b', mode: 'dns_switch' });
    expect(view.check.blockers.map((item: any) => item.code)).toContain('apex_zone_in_other_account');
    expect(view.check.suggested_mode).toBe('zone_moves');
  });

  it('refuses zone_moves when another site lives in the zone', async () => {
    const w = world({ apex: true }); await runtime(w); await seed(w);
    const { siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
    await (await store()).setDoc(paths.site(ORG, 'blog'), { name: 'Blog', hosting_adapter: 'cloudflare' });
    await (await store()).setDoc(siteDomainConfigPath(ORG, 'blog'), { revision: 'x', desired: { website_host: 'blog.example.com', media_host: null, media_path_prefix: '' }, active: { website_host: 'blog.example.com', media_host: null, media_path_prefix: '' }, dns_mode: 'automatic', state: 'live', media_aliases: [] });
    const view: any = await act({ action: 'check', hosting_group_id: 'group-b', mode: 'zone_moves' });
    expect(view.check.blockers.map((item: any) => item.code)).toContain('zone_shared_with_other_sites');
  });
});

describe('dns_switch', () => {
  async function toReady(w: World) {
    await runtime(w); await seed(w);
    const started: any = await act({ action: 'start', hosting_group_id: 'group-b', mode: 'dns_switch' });
    expect(started.migration.state).toBe('copying');
    return drain();
  }

  it('copies the exact output, switches only after approval, proves who serves, commits and cleans up', async () => {
    const w = world();
    const project = (await migration()).targetProjectName(ORG, SITE, B);
    const ready = await toReady(w);
    expect(ready.state).toBe('ready');
    // The copied bytes are the receipt's, each under its Pages content hash, and nothing switched yet.
    expect([...w.uploaded].sort()).toEqual(Object.values(w.receipt.manifest).sort());
    expect(w.projects.get(`${B}/${project}`)!.deployments[0].manifest).toEqual(w.receipt.manifest);
    expect(w.records['zone-a'].find(record => record.id === 'r-web')!.content).toBe('oldproj.pages.dev');
    expect(ready.hosts[0].preparation.validation_blocker.resolution).toBe('accept_validation_window');
    expect(w.storage.has(ready.receipt_key)).toBe(true);

    await expectCode(act({ action: 'approve' }), 'live_domain_confirmation_required');
    await expectCode(act({ action: 'approve', confirm_live_domains: true }), 'validation_window_acceptance_required');
    expect(w.records['zone-a'].find(record => record.id === 'r-web')!.content).toBe('oldproj.pages.dev');

    const approved: any = await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    expect(approved.migration.state).toBe('validating');
    expect(w.records['zone-a'].find(record => record.id === 'r-web')!.content).toBe(`${project}.pages.dev`);
    // Not committed until proven.
    expect((await readSite()).hosting_group_id).toBeUndefined();

    const live = await drain();
    expect(live.state).toBe('live');
    expect(live.proof.ok).toBe(true);
    const site = await readSite();
    expect(site.hosting_group_id).toBe('group-b');
    expect(site.hosting_project).toMatchObject({ hosting_group_id: 'group-b', account_id: B, project });
    const publication = await lastPublication();
    expect(publication).toMatchObject({ publication_id: PUBLICATION, account_id: B, project, hosting_group_id: 'group-b', deployment_id: `dep-${project}`, candidate_verified_id: `dep-${project}` });

    // Publishing may continue once live; domain changes and deletion still wait.
    const guard = await import('../../lib/publishing/hosting-migration-guard');
    expect(() => guard.assertNoOpenHostingMigration(site, 'publish')).not.toThrow();
    expect(() => guard.assertNoOpenHostingMigration(site, 'domain')).toThrow(/hosting migration/);

    await expectCode(act({ action: 'cleanup' }), 'live_domain_confirmation_required');
    w.serving = 'down';
    await expectCode(act({ action: 'cleanup', confirm_live_domains: true }), 'who_serves_unproven');
    expect(w.projects.has(`${A}/oldproj`)).toBe(true);
    w.serving = 'ok';
    const { claimCloudflareResource } = await import('../../lib/publishing/cloudflare-account-claims');
    await claimCloudflareResource(ORG, A, 'pages_project', 'oldproj', { siteId: SITE });
    const cleaning: any = await act({ action: 'cleanup', confirm_live_domains: true });
    expect(cleaning.migration.state).toBe('cleaning');
    expect(w.projects.get(`${A}/oldproj`)!.domains.has(w.website)).toBe(false);
    const done = await drain();
    expect(done.state).toBe('completed');
    expect(w.projects.has(`${A}/oldproj`)).toBe(false);
    expect(w.storage.has(done.receipt_key)).toBe(false);
    expect((await readSite()).hosting_migration).toMatchObject({ state: 'completed' });
    // The new project serves on: its record and domain are untouched.
    expect(w.records['zone-a'].find(record => record.id === 'r-web')!.content).toBe(`${project}.pages.dev`);
    expect(w.projects.get(`${B}/${project}`)!.domains.get(w.website)!.status).toBe('active');
  });

  it('stops on bytes that differ from the receipt and deploys nothing; cancel removes the new project', async () => {
    const w = world(); w.tamper = 'about.html';
    const failed = await toReady(w);
    expect(failed.state).toBe('failed');
    expect(failed.error.code).toBe('artifact_copy_mismatch');
    const project = (await migration()).targetProjectName(ORG, SITE, B);
    expect(w.projects.get(`${B}/${project}`)!.deployments).toEqual([]);
    const cancelled: any = await act({ action: 'cancel' });
    expect(cancelled.migration.state).toBe('cancelled');
    expect(w.projects.has(`${B}/${project}`)).toBe(false);
    expect(w.storage.size).toBe(0);
    expect(w.records['zone-a'].find(record => record.id === 'r-web')!.content).toBe('oldproj.pages.dev');
  });

  it('stops when a not-found page answers like a page', async () => {
    const w = world(); w.files['404.html'].status = 200;
    const failed = await toReady(w);
    expect(failed.state).toBe('failed');
    expect(failed.error.code).toBe('artifact_copy_mismatch');
    expect(w.projects.get(`${B}/${(await migration()).targetProjectName(ORG, SITE, B)}`)!.deployments).toEqual([]);
  });

  it('stops when the copied deployment fails the live publication\'s static checks', async () => {
    const w = world();
    // A failed check leaves a static probe on the record, as verifyStaticBatch does.
    await runtime(w, { verifyStatic: async (_org: string, path: string) => {
      await (await store()).updateDoc(path, { static_probe: { route: '/about' }, verification_message: 'Different content at /about.' }); return false;
    } });
    await seed(w);
    await act({ action: 'start', hosting_group_id: 'group-b', mode: 'dns_switch' });
    const record = await drain(40);
    expect(record.state).toBe('failed');
    expect(record.error.code).toBe('artifact_verification_failed');
    expect(record.copy.verify_attempts).toBe(9);
    expect(w.records['zone-a'].find(item => item.id === 'r-web')!.content).toBe('oldproj.pages.dev');
  });

  it('restores the previous record when Cloudflare does not validate before the deadline', async () => {
    const w = world();
    await toReady(w);
    await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true, validation_timeout_minutes: 5 });
    w.serving = 'down';
    const { hostingMigrationPath } = await migration();
    const id = (await readSite()).hosting_migration!.id;
    const record: any = await (await store()).getDoc(hostingMigrationPath(ORG, SITE, id));
    await (await store()).updateDoc(hostingMigrationPath(ORG, SITE, id), { approval: { ...record.approval, deadline_at: Date.now() - 1 } });
    const back = await drain();
    expect(back.state).toBe('ready');
    expect(back.error.code).toBe('validation_timeout');
    expect(w.records['zone-a'].find(record => record.id === 'r-web')!.content).toBe('oldproj.pages.dev');
    expect((await readSite()).hosting_group_id).toBeUndefined();
  });

  it('rolls back a committed move until cleanup, and refuses once the new account published again', async () => {
    const w = world();
    await toReady(w);
    await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    await drain();
    expect((await readSite()).hosting_group_id).toBe('group-b');
    await expectCode(act({ action: 'rollback' }), 'live_domain_confirmation_required');
    const s = await store();
    const target = `${paths.site(ORG, SITE)}/publishing_targets/main`;
    const committed = await lastPublication();
    await s.updateDoc(target, { last_publication: { ...committed, deployment_id: 'dep-newer' } });
    await expectCode(act({ action: 'rollback', confirm_live_domains: true }), 'rollback_superseded');
    await s.updateDoc(target, { last_publication: committed });
    const rolled: any = await act({ action: 'rollback', confirm_live_domains: true });
    expect(rolled.migration.state).toBe('ready');
    const site = await readSite();
    expect(site.hosting_group_id).toBe('default');
    expect(site.hosting_project ?? null).toBeNull();
    expect(await lastPublication()).toMatchObject({ account_id: A, project: 'oldproj', deployment_id: 'dep-old' });
    expect(w.records['zone-a'].find(record => record.id === 'r-web')!.content).toBe('oldproj.pages.dev');
  });

  it('refuses approval when the site was published after the copy', async () => {
    const w = world();
    await toReady(w);
    await (await store()).updateDoc(`${paths.site(ORG, SITE)}/publishing_targets/main`, { last_publication: { ...(await lastPublication()), publication_id: 'pub-2' } });
    await expectCode(act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true }), 'hosting_migration_outdated');
    expect(w.records['zone-a'].find(record => record.id === 'r-web')!.content).toBe('oldproj.pages.dev');
  });

  it('does not commit when the live publication changed during validation', async () => {
    const w = world();
    await toReady(w);
    await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    await (await store()).updateDoc(`${paths.site(ORG, SITE)}/publishing_targets/main`, { last_publication: { ...(await lastPublication()), deployment_id: 'dep-other' } });
    const stopped = await drain();
    expect(stopped.state).toBe('attention');
    expect(stopped.error.code).toBe('hosting_migration_outdated');
    expect(stopped.committed_at).toBeNull();
    expect((await readSite()).hosting_group_id).toBeUndefined();
    expect(await lastPublication()).toMatchObject({ account_id: A, deployment_id: 'dep-other' });
  });
});

describe('what waits while a migration is open', () => {
  it('holds publishing, domain changes and deletion, and points set_site_hosting_group at the migration', async () => {
    const w = world(); await runtime(w); await seed(w);
    const { assignHostingGroup } = await import('../../lib/publishing/hosting-groups');
    await expect(assignHostingGroup(ORG, SITE, { hosting_group_id: 'group-b', previous_group_id: 'default' })).rejects.toMatchObject({ code: 'hosting_migration_required', details: { next_tool: 'guide_site_hosting_migration' } });
    await act({ action: 'start', hosting_group_id: 'group-b', mode: 'dns_switch' });
    const { ScheduledDeployQueue } = await import('../../lib/deploy/queue');
    await expectCode(new ScheduledDeployQueue().enqueue({ jobId: 'j9', orgId: ORG, siteId: SITE, versionId: 'main', environment: 'production' }), 'hosting_migration_in_progress');
    const { domainGuideAction } = await import('../../lib/publishing/domain-guide');
    await expectCode(domainGuideAction(ORG, SITE, { action: 'save', revision: 'c1', website_host: 'www.other-shop.com' }), 'hosting_migration_in_progress');
    await expectCode(act({ action: 'start', hosting_group_id: 'group-b', mode: 'dns_switch' }), 'hosting_migration_in_progress');
    const { siteDeletionInventory } = await import('../../lib/site-deletion');
    const site = await readSite();
    const inventory = await siteDeletionInventory(ORG, { ...site, id: SITE, lifecycle: { status: 'archived', archived_at: '2026-01-02', archived_by: 'o' } } as any, `/api/v1/sites/${SITE}/deletion`);
    expect(inventory.blockers.map(blocker => blocker.code)).toContain('hosting_migration_in_progress');
  });
});

describe('zone_moves', () => {
  it('creates the zone pending, copies the reviewed records exactly, waits for the owner and commits after activation', async () => {
    const w = world({ apex: true }); await runtime(w); await seed(w);
    const project = (await migration()).targetProjectName(ORG, SITE, B);
    await act({ action: 'start', hosting_group_id: 'group-b', mode: 'zone_moves' });
    const ready = await drain();
    expect(ready.state).toBe('ready');
    let view: any = await act({ action: 'check' });
    expect(view.next_action).toBe('create_zone');
    view = await act({ action: 'create_zone' });
    expect(w.zones.find(zone => zone.account === B)).toMatchObject({ name: 'example.com', status: 'pending' });
    view = await act({ action: 'review_dns' });
    const plan = view.migration.zone.plan;
    expect(plan.items.find((item: any) => item.action === 'switch').record).toMatchObject({ type: 'CNAME', name: 'example.com', content: `${project}.pages.dev`, proxied: true });
    expect(plan.items.find((item: any) => item.record.type === 'MX')).toMatchObject({ action: 'copy', record: { content: 'mx.mail.test', priority: 10, proxied: false, ttl: 3600 } });
    expect(plan.items.find((item: any) => item.record.type === 'NS').action).toBe('skip');
    await expectCode(act({ action: 'apply_dns', plan_digest: 'wrong' }), 'dns_plan_stale');
    await expectCode(act({ action: 'approve', confirm_live_domains: true }), 'dns_plan_not_applied');
    // A record added to the live zone after review invalidates the plan; nothing is written.
    w.records['zone-a'].push({ id: 'r-late', type: 'TXT', name: 'example.com', content: 'late', proxied: false, ttl: 3600 });
    await expectCode(act({ action: 'apply_dns', plan_digest: plan.digest }), 'dns_revision_conflict');
    expect(w.records['zone-b']).toEqual([]);
    w.records['zone-a'].pop();
    // Cloudflare refuses the Pages domain while the zone is pending: listed for right after activation.
    w.refuse = new RegExp(`POST-DOMAIN ${project}`);
    view = await act({ action: 'apply_dns', plan_digest: plan.digest });
    expect(view.migration.after_activation).toContain('attach_pages_domain');
    expect(w.records['zone-b'].map(record => `${record.type} ${record.content} ${record.proxied}`).sort()).toEqual([`CNAME ${project}.pages.dev true`, 'MX mx.mail.test false', 'TXT v=spf1 -all false']);
    expect(w.rulesets['zone-b/http_config_settings'].rules.map(rule => rule.ref)).toEqual(['typeroll_compression_shop']);
    expect(view.migration.warnings.some((warning: string) => warning.includes('Customer rule'))).toBe(true);
    // The live zone is untouched.
    expect(w.records['zone-a'].find(record => record.id === 'r-web')!.content).toBe('oldproj.pages.dev');

    view = await act({ action: 'approve', confirm_live_domains: true });
    expect(view.migration.state).toBe('armed');
    expect(view.next_action).toBe('expect_activation');
    // No recurring monitor: a scheduled delivery in armed reads nothing.
    const callsBefore = w.calls.length;
    const { runScheduledHostingMigration, hostingMigrationPath } = await migration();
    expect(await runScheduledHostingMigration(hostingMigrationPath(ORG, SITE, view.migration.id), { id: view.migration.id })).toBeNull();
    expect(w.calls.length).toBe(callsBefore);

    view = await act({ action: 'expect_activation' });
    expect(view.migration.state).toBe('armed');
    expect(Date.parse(view.migration.activation.next_check_at)).toBeGreaterThan(Date.now() + 60_000);
    // Before the nameservers move, withdrawing the approval needs no confirmation.
    view = await act({ action: 'rollback' });
    expect(view.migration.state).toBe('ready');
    view = await act({ action: 'approve', confirm_live_domains: true });
    expect(view.migration.state).toBe('armed');
    // The owner moves the nameservers; Cloudflare activates the zone in the new account.
    w.publicNs['example.com'] = NS_B;
    w.zones.find(zone => zone.account === B)!.status = 'active';
    w.zones.find(zone => zone.account === A)!.status = 'moved';
    w.refuse = null;
    view = await act({ action: 'check_activation' });
    expect(view.migration.state).toBe('switching');
    const live = await drain();
    expect(live.state).toBe('live');
    expect((await readSite()).hosting_group_id).toBe('group-b');
    expect(w.projects.get(`${B}/${project}`)!.domains.get('example.com')!.status).toBe('active');

    // Rolling back needs the nameservers moved back first.
    await expectCode(act({ action: 'rollback', confirm_live_domains: true }), 'zone_move_back_required');
    expect((await readSite()).hosting_group_id).toBe('group-b');
  });
});
