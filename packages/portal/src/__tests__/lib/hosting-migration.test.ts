// Hosting migration (lib/publishing/hosting-migration.ts): a published site
// moves to a Hosting Group in another Cloudflare account without a rebuild.
// These pin the order copy → verify → approve → switch → prove → commit →
// cleanup, that each guard refuses (falsified once each), that nothing
// changes for visitors before an approval with confirm_live_domains, and that
// rollback restores the previous assignment. Cloudflare, the public web and
// storage are fakes in memory: no test reaches the network. Scheduling is
// real: actions write the migration's scheduled-work entry through
// putScheduledWork, and drain() delivers only what is actually pending
// through the scheduled-work executor, so a transition that forgets to
// schedule its run leaves the migration where it stopped.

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
      { id: 'r-r2', type: 'CNAME', name: 'files.example.com', content: 'public.r2.dev', proxied: true, ttl: 1, meta: { read_only: true } },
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
    calls: [] as string[], uploaded: new Set<string>(), uploads: [] as any[], storage: new Map<string, Buffer>(),
    publicNs: { 'example.com': NS_A } as Record<string, string[]>,
    tamper: null as null | string, serving: 'ok' as 'ok' | 'down', verifyOk: true, receiptAvailable: true,
    refuse: null as null | RegExp,
    /** What the website answers as its publication. */
    served: PUBLICATION,
    /** Hosts that answer differently from the website (previous addresses). */
    hosts: {} as Record<string, (url: URL) => Response>,
    dnssec: 'disabled', ds: [] as string[] | null, emailRouting: false, deployStage: 'success',
    /** Reads of a deployment that Cloudflare answers 404 for after creating it (read-after-write lag). */
    hiddenDeploymentReads: 0,
    settings: {} as Record<string, unknown>, pageRules: [] as any[],
    /** What Cloudflare answers to POST /zones instead of creating the zone. */
    zoneCreateError: null as null | ProviderError,
    /** Cloudflare Registrar registrations per account (absent: 404, a number: that HTTP error). */
    registrar: {} as Record<string, Record<string, any>>,
    client(account: string) {
      return async (route: string, opts: any = {}) => {
        const method = opts.method ?? 'GET';
        state.calls.push(`${method} ${route}`);
        if (state.refuse?.test(`${method} ${route}`)) throw new ProviderError('Cloudflare', 400, [1000]);
        const missing = () => { if (opts.missing) return null; throw new ProviderError('Cloudflare', 404, [7003]); };
        let m = /^\/zones\?account\.id=([^&]+)&status=pending/.exec(route);
        if (m) return zones.filter(zone => zone.account === account && zone.account === decodeURIComponent(m![1]) && zone.status === 'pending').map(zone => ({ id: zone.id, name: zone.name, status: zone.status, account: { id: zone.account } }));
        m = /^\/accounts\/([a-f0-9]{32})\/registrar\/domains\/([^/?]+)$/.exec(route);
        if (m) {
          if (m[1] !== account) throw new ProviderError('Cloudflare', 403, [10000]);
          const entry = state.registrar[account]?.[decodeURIComponent(m[2])];
          if (typeof entry === 'number') throw new ProviderError('Cloudflare', entry, [10000]);
          return entry ? structuredClone(entry) : missing();
        }
        m = /^\/zones\?account\.id=([^&]+)&name=([^&]+)/.exec(route);
        if (m) return zones.filter(zone => zone.account === account && zone.account === decodeURIComponent(m![1]) && zone.name === decodeURIComponent(m![2]))
          .map(zone => ({ id: zone.id, name: zone.name, status: zone.status, account: { id: zone.account }, name_servers: zone.name_servers }));
        if (route === '/zones' && method === 'POST') {
          if (state.zoneCreateError) throw state.zoneCreateError;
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
          if (rest === '/dnssec') return { status: state.dnssec };
          if (rest === '/pagerules') return state.pageRules;
          if (rest === '/workers/routes') return [];
          if (rest === '/email/routing') return { enabled: state.emailRouting };
          r = /^\/settings\/([a-z_]+)$/.exec(rest);
          if (r) return { id: r[1], value: r[1] in state.settings ? state.settings[r[1]] : ({ ssl: 'full', security_header: { strict_transport_security: { enabled: false } }, always_use_https: 'off', min_tls_version: '1.0' } as Record<string, unknown>)[r[1]] };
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
              latest_stage: { name: 'deploy', status: state.deployStage }, aliases: [], short_id: 'abcd1234',
              deployment_trigger: { metadata: { commit_hash: form.get('commit_hash'), branch: form.get('branch') } }, manifest: JSON.parse(String(form.get('manifest'))) };
            project.deployments.push(deployment); return deployment;
          }
          const dep = /^\/deployments\/([^/?]+)$/.exec(rest);
          if (dep && state.hiddenDeploymentReads > 0) { state.hiddenDeploymentReads--; return missing(); }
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
      if (w.hosts[url.hostname]) return w.hosts[url.hostname](url);
      if (w.serving === 'down') return new Response('gone', { status: 404, headers: { server: 'nginx' } });
      const headers = { 'x-typeroll-publication': w.served, server: 'cloudflare', 'cf-ray': 'x' };
      if (url.pathname === '/.well-known/typeroll/publication.json') return new Response(init.method === 'HEAD' ? null : JSON.stringify({ id: w.served }), { status: 200, headers });
      return new Response(null, { status: 200, headers });
    }) as typeof fetch,
    nameServers: async zone => w.publicNs[zone] ?? null,
    dsRecords: async () => w.ds,
    liveReceipt: async () => w.receiptAvailable ? structuredClone(w.receipt) as any : null,
    storage: async (_org, work) => work({
      put: async (key, bytes) => { w.storage.set(key, bytes); },
      read: async key => { const value = w.storage.get(key); if (!value) throw new Error('NoSuchKey'); return value; },
      remove: async keys => { for (const key of keys) w.storage.delete(key); return { failed: [] }; },
    }),
    verifyStatic: async () => w.verifyOk,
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
/** The migration's scheduled-work entry while a run is pending, or null. */
async function pendingRun(): Promise<{ id: string; due_at: number; generation: string; payload: any } | null> {
  const { hostingMigrationPath } = await migration();
  const { workPath } = await import('../../lib/scheduling/index');
  const path = workPath(hostingMigrationPath(ORG, SITE, (await readSite()).hosting_migration!.id), 'hosting_migration_run');
  const work = await (await store()).getDoc<any>(path);
  return work && work.due_at < Number.MAX_SAFE_INTEGER ? { ...work, id: path.split('/').pop() } : null;
}
/**
 * Deliver the pending scheduled runs, as the store object's alarm does, until
 * none is pending (the migration waits for the owner or has ended) or a run
 * changes nothing. Only what an action or a previous run actually scheduled
 * runs here.
 */
async function drain(limit = 20) {
  const { hostingMigrationPath } = await migration();
  const { executeScheduledWork } = await import('../../lib/scheduling/worker');
  const path = hostingMigrationPath(ORG, SITE, (await readSite()).hosting_migration!.id);
  for (let i = 0; i < limit; i++) {
    const before = (await (await store()).getDoc<any>(path))!;
    const work = await pendingRun();
    if (!work) return before;
    await executeScheduledWork(work.id, work.generation, new Date(Math.max(Date.now(), work.due_at)));
    const after = (await (await store()).getDoc<any>(path))!;
    if (after.revision === before.revision) return after;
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
    // Only the record is reviewed: nothing is registered on the new project before approval.
    expect(ready.hosts[0].before).toMatchObject([{ type: 'CNAME', content: 'oldproj.pages.dev' }]);
    expect(ready.hosts[0].fingerprint).toEqual(expect.any(String));
    expect(w.projects.get(`${B}/${project}`)!.domains.size).toBe(0);
    expect(w.calls.some(call => call.startsWith(`POST /accounts/${B}/pages/projects/${project}/domains`))).toBe(false);
    expect(w.storage.has(ready.receipt_key)).toBe(true);

    await expectCode(act({ action: 'approve' }), 'live_domain_confirmation_required');
    await expectCode(act({ action: 'approve', confirm_live_domains: true }), 'validation_window_acceptance_required');
    expect(w.records['zone-a'].find(record => record.id === 'r-web')!.content).toBe('oldproj.pages.dev');

    const approved: any = await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    expect(approved.migration.state).toBe('validating');
    expect(approved.migration.target.domain_attached).toBe(true);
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
    // A publication in the new account after commit: cleanup and its proof follow it.
    const s = await store();
    await s.updateDoc(`${paths.site(ORG, SITE)}/publishing_targets/main`, { last_publication: { ...publication, publication_id: 'pub-later', deployment_id: 'dep-later' } });
    w.served = 'pub-later';
    await expectCode(act({ action: 'rollback', confirm_live_domains: true }), 'rollback_superseded');

    await expectCode(act({ action: 'cleanup' }), 'live_domain_confirmation_required');
    w.serving = 'down';
    await expectCode(act({ action: 'cleanup', confirm_live_domains: true }), 'who_serves_unproven');
    expect(w.projects.has(`${A}/oldproj`)).toBe(true);
    w.serving = 'ok';
    const { claimCloudflareResource } = await import('../../lib/publishing/cloudflare-account-claims');
    await claimCloudflareResource(ORG, A, 'pages_project', 'oldproj', { siteId: SITE });
    const cleaning: any = await act({ action: 'cleanup', confirm_live_domains: true });
    expect(cleaning.migration.state).toBe('cleaning');
    expect(guard.holdsPublishing((await readSite()).hosting_migration)).toBe(true);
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
    w.settings.security_header = { strict_transport_security: { enabled: true, max_age: 31536000 } };
    w.emailRouting = true;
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
    // What does not move is listed for the owner: other owners' rules, managed records, settings.
    expect(plan.manual.map((item: any) => item.item)).toEqual(expect.arrayContaining(['http_config_settings: Customer rule', 'CNAME files.example.com → public.r2.dev', expect.stringContaining('HSTS'), 'Email Routing']));
    await expectCode(act({ action: 'apply_dns', plan_digest: 'wrong' }), 'dns_plan_stale');
    await expectCode(act({ action: 'apply_dns', plan_digest: plan.digest }), 'manual_items_acknowledgement_required');
    expect(w.records['zone-b']).toEqual([]);
    await expectCode(act({ action: 'approve', confirm_live_domains: true }), 'dns_plan_not_applied');
    // A record added to the live zone after review invalidates the plan; nothing is written.
    w.records['zone-a'].push({ id: 'r-late', type: 'TXT', name: 'example.com', content: 'late', proxied: false, ttl: 3600 });
    await expectCode(act({ action: 'apply_dns', plan_digest: plan.digest, acknowledge_manual_items: true }), 'dns_revision_conflict');
    expect(w.records['zone-b']).toEqual([]);
    w.records['zone-a'].pop();
    view = await act({ action: 'apply_dns', plan_digest: plan.digest, acknowledge_manual_items: true });
    expect(w.records['zone-b'].map(record => `${record.type} ${record.content} ${record.proxied}`).sort()).toEqual([`CNAME ${project}.pages.dev true`, 'MX mx.mail.test false', 'TXT v=spf1 -all false']);
    expect(w.rulesets['zone-b/http_config_settings'].rules.map(rule => rule.ref)).toEqual(['typeroll_compression_shop']);
    // The live zone is untouched, and nothing is registered on the new project before approval.
    expect(w.records['zone-a'].find(record => record.id === 'r-web')!.content).toBe('oldproj.pages.dev');
    expect(w.projects.get(`${B}/${project}`)!.domains.size).toBe(0);

    // DNSSEC turned on meanwhile: the move would take the domain down.
    w.dnssec = 'active';
    await expectCode(act({ action: 'approve', confirm_live_domains: true }), 'dnssec_enabled');
    w.dnssec = 'disabled';
    // Cloudflare refuses the Pages domain while the zone is pending: the owner must accept the gap until activation.
    w.refuse = new RegExp(`POST-DOMAIN ${project}`);
    await expectCode(act({ action: 'approve', confirm_live_domains: true }), 'activation_gap_acceptance_required');
    view = await act({ action: 'check' });
    expect(view.migration.state).toBe('ready');
    expect(view.migration.after_activation).toContain('attach_pages_domain');
    view = await act({ action: 'approve', confirm_live_domains: true, accept_activation_gap: true });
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
    view = await act({ action: 'approve', confirm_live_domains: true, accept_activation_gap: true });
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

describe('review fixes', () => {
  async function toReady(w: World, overrides: Record<string, unknown> = {}) {
    await runtime(w, overrides); await seed(w);
    await act({ action: 'start', hosting_group_id: 'group-b', mode: 'dns_switch' });
    return drain();
  }
  async function toLive(w: World) {
    await toReady(w);
    await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    return drain();
  }

  it('refuses every domain write path while a migration is open, whichever route reaches it', async () => {
    const w = world(); await toReady(w);
    const { saveSiteDomains, approveDomainCutover } = await import('../../lib/publishing/domain-config');
    const { requestDomainRollback } = await import('../../lib/publishing/domain-cutover-journal');
    const { retryPagesValidation } = await import('../../lib/publishing/serving-check');
    const { releaseSiteDomain } = await import('../../lib/publishing/domain-release');
    const { prepareDomainTransition } = await import('../../lib/publishing/domain-transition');
    const { repairPreviousHostRedirects } = await import('../../lib/publishing/previous-hosts');
    const { getSiteDomains } = await import('../../lib/publishing/domain-config');
    const config = await getSiteDomains(ORG, SITE);
    await expectCode(saveSiteDomains(ORG, SITE, { revision: 'c1', website_host: 'www.other-shop.com', dns_mode: 'automatic' }), 'hosting_migration_in_progress');
    await expectCode(approveDomainCutover(ORG, SITE, { revision: 'c1' }), 'hosting_migration_in_progress');
    await expectCode(requestDomainRollback(ORG, SITE, config, { revision: 'c1' }), 'hosting_migration_in_progress');
    await expectCode(retryPagesValidation(ORG, SITE), 'hosting_migration_in_progress');
    await expectCode(releaseSiteDomain(ORG, SITE, { confirm_website_host: w.website } as any, 'owner'), 'hosting_migration_in_progress');
    await expectCode(prepareDomainTransition(ORG, SITE, { revision: 'c1' }), 'hosting_migration_in_progress');
    await expectCode(repairPreviousHostRedirects(ORG, SITE), 'hosting_migration_in_progress');
    expect((await getSiteDomains(ORG, SITE)).revision).toBe('c1');
  });

  it('fails a publication at run time while the migration holds publishing, also one dispatched without the enqueue check', async () => {
    const w = world(); await toReady(w);
    const s = await store();
    await s.setDoc(paths.deploy(ORG, SITE, 'job-held'), { status: 'queued', phase: 'queued', created_at: '2026-01-02' });
    const { executeCustomerPublication } = await import('../../lib/publishing/customer-runner');
    expect(await executeCustomerPublication({ jobId: 'job-held', orgId: ORG, siteId: SITE, versionId: 'main', environment: 'production', dispatchKey: 'cutover' } as any)).toBe('ran');
    expect(await s.getDoc<any>(paths.deploy(ORG, SITE, 'job-held'))).toMatchObject({ status: 'failed', phase: 'held by hosting migration' });
    expect(await s.getDoc<any>(`${paths.site(ORG, SITE)}/publishing_targets/main`)).toMatchObject({ job_id: null, lease_until: 0, last_publication: { deployment_id: 'dep-old' } });
  });

  it.each([
    ['publication_in_progress', async () => { await (await store()).setDoc(paths.deploy(ORG, SITE, 'job-race'), { status: 'queued' }); }],
    ['domain_change_pending', async () => { const { siteDomainConfigPath } = await import('../../lib/publishing/domain-config'); await (await store()).updateDoc(siteDomainConfigPath(ORG, SITE), { revision: 'c2' }); }],
  ])('start sets its marker first and re-checks, so a change during the preflight is caught (%s)', async (code, race) => {
    const w = world();
    // The receipt is read after the preflight read jobs and domains: the race happens there.
    await runtime(w, { liveReceipt: async () => { await race(); return structuredClone(w.receipt); } });
    await seed(w);
    await expectCode(act({ action: 'start', hosting_group_id: 'group-b', mode: 'dns_switch' }), code);
    expect((await readSite()).hosting_migration ?? null).toBeNull();
    expect(w.storage.size).toBe(0);
  });

  it.each([
    ['dnssec_enabled', (w: World) => { w.dnssec = 'active'; }],
    ['ds_record_present', (w: World) => { w.ds = ['2371 13 2 abcdef']; }],
    ['dnssec_unverified', (w: World) => { w.ds = null; }],
  ])('refuses to move a zone with %s', async (code, arrange) => {
    const w = world({ apex: true }); await runtime(w); await seed(w); arrange(w);
    const view: any = await act({ action: 'check', hosting_group_id: 'group-b', mode: 'zone_moves' });
    expect(view.check.blockers.map((item: any) => item.code)).toContain(code);
  });

  it('checks activation for up to a day after the owner’s signal, then stops and says so', async () => {
    const w = world({ apex: true }); let now = Date.parse('2026-12-01T10:00:00Z');
    await runtime(w, { now: () => now }); await seed(w);
    await act({ action: 'start', hosting_group_id: 'group-b', mode: 'zone_moves' });
    await drain();
    await act({ action: 'create_zone' });
    const plan = (await act({ action: 'review_dns' }) as any).migration.zone.plan;
    await act({ action: 'apply_dns', plan_digest: plan.digest, acknowledge_manual_items: true });
    await act({ action: 'approve', confirm_live_domains: true });
    const started = now;
    let view: any = await act({ action: 'expect_activation' });
    expect(Date.parse(view.migration.activation.next_check_at)).toBe(started + 2 * 60_000);
    const { runScheduledHostingMigration, hostingMigrationPath } = await migration();
    const path = hostingMigrationPath(ORG, SITE, view.migration.id);
    now = started + 23.5 * 3_600_000;
    await runScheduledHostingMigration(path, { id: view.migration.id }, now);
    view = await act({ action: 'check' });
    expect(Date.parse(view.migration.activation.next_check_at)).toBe(started + 24 * 3_600_000);
    now = started + 24 * 3_600_000 + 1;
    expect(await runScheduledHostingMigration(path, { id: view.migration.id }, now)).toBeNull();
    view = await act({ action: 'check' });
    expect(view.migration.activation.next_check_at).toBeNull();
    expect(view.next_action).toBe('check_activation');
    expect(view.next_step).toMatch(/checked for a day/);
  });

  it('refuses to withdraw the approval once the nameservers point at the new zone', async () => {
    const w = world({ apex: true }); await runtime(w); await seed(w);
    await act({ action: 'start', hosting_group_id: 'group-b', mode: 'zone_moves' });
    await drain();
    await act({ action: 'create_zone' });
    const plan = (await act({ action: 'review_dns' }) as any).migration.zone.plan;
    await act({ action: 'apply_dns', plan_digest: plan.digest, acknowledge_manual_items: true });
    await act({ action: 'approve', confirm_live_domains: true });
    w.publicNs['example.com'] = NS_B;
    await expectCode(act({ action: 'rollback' }), 'zone_move_back_required');
    expect((await act({ action: 'check' }) as any).migration.state).toBe('armed');
  });

  it('finishes a committed migration without cleanup, keeping the old project', async () => {
    const w = world(); const live = await toLive(w);
    expect(live.state).toBe('live');
    await expectCode(act({ action: 'finish' }), 'live_domain_confirmation_required');
    const done: any = await act({ action: 'finish', confirm_live_domains: true });
    expect(done.migration.state).toBe('completed');
    expect(done.migration.leftovers.some((item: string) => item.includes('oldproj'))).toBe(true);
    expect(w.projects.has(`${A}/oldproj`)).toBe(true);
    expect(w.storage.size).toBe(0);
    expect((await readSite()).hosting_group_id).toBe('group-b');
  });

  it('stops in attention when the old domain cannot be attached again after a failed cleanup proof, and resumes on retry', async () => {
    const w = world(); await toLive(w);
    const { claimCloudflareResource } = await import('../../lib/publishing/cloudflare-account-claims');
    await claimCloudflareResource(ORG, A, 'pages_project', 'oldproj', { siteId: SITE });
    await act({ action: 'cleanup', confirm_live_domains: true });
    w.serving = 'down';
    w.refuse = new RegExp(`^POST /accounts/${A}/pages/projects/oldproj/domains$`);
    const stopped = await drain(40);
    expect(stopped.state).toBe('attention');
    expect(stopped.error.code).toBe('cleanup_reattach_failed');
    expect(w.projects.has(`${A}/oldproj`)).toBe(true);
    w.refuse = null; w.serving = 'ok';
    const resumed: any = await act({ action: 'retry' });
    expect(resumed.migration.state).toBe('live');
  });

  it('rolls back a committed move only while no publication holds the target', async () => {
    const w = world(); await toLive(w);
    const s = await store(), target = `${paths.site(ORG, SITE)}/publishing_targets/main`;
    await s.updateDoc(target, { job_id: 'job-busy', lease_id: 'l', lease_until: Date.now() + 60_000 });
    await expectCode(act({ action: 'rollback', confirm_live_domains: true }), 'publication_in_progress');
    await expectCode(act({ action: 'cleanup', confirm_live_domains: true }), 'publication_in_progress');
    expect((await readSite()).hosting_group_id).toBe('group-b');
    await s.updateDoc(target, { job_id: null, lease_id: null, lease_until: 0 });
    const project = (await migration()).targetProjectName(ORG, SITE, B);
    const rolled: any = await act({ action: 'rollback', confirm_live_domains: true });
    expect(rolled.migration.state).toBe('ready');
    expect(await s.getDoc<any>(target)).toMatchObject({ job_id: null, lease_until: 0, last_publication: { deployment_id: 'dep-old' } });
    // The new project gives the host up again.
    expect(w.projects.get(`${B}/${project}`)!.domains.has(w.website)).toBe(false);
  });

  it('refuses approval when the domain settings changed after the start', async () => {
    const w = world(); await toReady(w);
    const { siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
    await (await store()).updateDoc(siteDomainConfigPath(ORG, SITE), { revision: 'c9' });
    await expectCode(act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true }), 'domain_change_pending');
    expect(w.records['zone-a'].find(record => record.id === 'r-web')!.content).toBe('oldproj.pages.dev');
  });

  it('switches nothing when the reviewed record changed before the switch', async () => {
    const w = world(); await toReady(w);
    w.records['zone-a'].find(record => record.id === 'r-web')!.content = 'elsewhere.example.net';
    const view: any = await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    expect(view.migration.state).toBe('ready');
    expect(view.migration.error.code).toBe('dns_revision_conflict');
    expect(w.records['zone-a'].find(record => record.id === 'r-web')!.content).toBe('elsewhere.example.net');
    expect(w.projects.get(`${B}/${(await migration()).targetProjectName(ORG, SITE, B)}`)!.domains.has(w.website)).toBe(false);
  });

  it('reviews the changed record again on retry after a refused switch, and switches after a new approval', async () => {
    const w = world(); await toReady(w);
    const project = (await migration()).targetProjectName(ORG, SITE, B);
    w.records['zone-a'].find(record => record.id === 'r-web')!.content = 'elsewhere.example.net';
    const refused: any = await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    expect(refused.migration.error.code).toBe('dns_revision_conflict');
    expect(refused.next_action).toBe('retry');
    expect(refused.next_step).toMatch(/Review the record again \(retry\)/);
    // Approving the old review again is still refused; retry is the way on.
    expect((await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true }) as any).migration.error.code).toBe('dns_revision_conflict');
    const retried: any = await act({ action: 'retry' });
    expect(retried.migration.state).toBe('preparing');
    expect(retried.migration.error).toBeNull();
    expect(await pendingRun()).not.toBeNull();
    const reviewed = await drain();
    expect(reviewed.state).toBe('ready');
    expect(reviewed.error).toBeNull();
    expect(reviewed.hosts[0].before).toMatchObject([{ type: 'CNAME', content: 'elsewhere.example.net' }]);
    expect((await act({ action: 'check' }) as any).next_action).toBe('approve');
    // Nothing changed for visitors until the owner approves the new review.
    expect(w.records['zone-a'].find(record => record.id === 'r-web')!.content).toBe('elsewhere.example.net');
    const approved: any = await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    expect(approved.migration.state).toBe('validating');
    expect(w.records['zone-a'].find(record => record.id === 'r-web')!.content).toBe(`${project}.pages.dev`);
    expect((await drain()).state).toBe('live');
  });

  it('refuses retry in ready without a refused switch', async () => {
    const w = world(); await toReady(w);
    await expectCode(act({ action: 'retry' }), 'hosting_migration_state');
  });

  it('removes the host from the new project when the switch is not proven in time', async () => {
    const w = world(); await toReady(w);
    await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true, validation_timeout_minutes: 5 });
    const project = (await migration()).targetProjectName(ORG, SITE, B);
    expect(w.projects.get(`${B}/${project}`)!.domains.has(w.website)).toBe(true);
    w.serving = 'down';
    const { hostingMigrationPath } = await migration();
    const id = (await readSite()).hosting_migration!.id;
    const record: any = await (await store()).getDoc(hostingMigrationPath(ORG, SITE, id));
    await (await store()).updateDoc(hostingMigrationPath(ORG, SITE, id), { approval: { ...record.approval, deadline_at: Date.now() - 1 } });
    const back = await drain();
    expect(back.state).toBe('ready');
    expect(w.projects.get(`${B}/${project}`)!.domains.has(w.website)).toBe(false);
  });

  it('stops after a bounded number of provider outages instead of retrying for ever', async () => {
    const w = world();
    await toReady(w, { assetsFetch: (async () => new Response('busy', { status: 503 })) as typeof fetch });
    const stopped = await drain(40);
    expect(stopped.state).toBe('failed');
    expect(stopped.error.code).toBe('provider_unavailable');
    expect(stopped.transient_failures).toBe(7);
  });

  it('stops when Cloudflare never finishes the copied deployment', async () => {
    const w = world(); w.deployStage = 'active';
    const stopped = await toReady(w).then(() => drain(200));
    expect(stopped.state).toBe('failed');
    expect(stopped.error.code).toBe('artifact_deploy_timeout');
  });

  it('waits for a copied deployment Cloudflare does not find right after creating it, and never deploys twice', async () => {
    const w = world(); w.hiddenDeploymentReads = 3;
    const ready = await toReady(w);
    expect(ready.state).toBe('ready');
    expect(ready.target.deployment_recorded_at).toEqual(expect.any(String));
    expect(w.calls.filter(call => /^POST \/accounts\/[^/]+\/pages\/projects\/[^/]+\/deployments$/.test(call))).toHaveLength(1);
    expect(w.hiddenDeploymentReads).toBe(0);
  });

  it('stops with deployment_not_found when the copied deployment stays missing past the grace period', async () => {
    const w = world(); w.hiddenDeploymentReads = Number.POSITIVE_INFINITY;
    let now = Date.parse('2026-12-12T10:00:00Z');
    await runtime(w, { now: () => now }); await seed(w);
    await act({ action: 'start', hosting_group_id: 'group-b', mode: 'dns_switch' });
    const waiting = await drain(8);
    expect(waiting.state).toBe('copying');
    expect(waiting.step).toBe('wait_deploy');
    now += 6 * 60_000;
    const stopped = await drain();
    expect(stopped.state).toBe('failed');
    expect(stopped.error.code).toBe('deployment_not_found');
    expect(w.calls.filter(call => /^POST \/accounts\/[^/]+\/pages\/projects\/[^/]+\/deployments$/.test(call))).toHaveLength(1);
  });

  it('brings a stale site marker up to date', async () => {
    const w = world(); await toReady(w);
    await (await store()).updateDoc(paths.site(ORG, SITE), { hosting_migration: { ...(await readSite()).hosting_migration!, state: 'copying' } });
    expect((await act({ action: 'check' }) as any).migration.state).toBe('ready');
    expect((await readSite()).hosting_migration!.state).toBe('ready');
  });

  it('cancel keeps a target project that existed before the migration', async () => {
    const w = world();
    const project = (await migration()).targetProjectName(ORG, SITE, B);
    w.projects.set(`${B}/${project}`, { name: project, account: B, production_branch: 'main', subdomain: `${project}.pages.dev`, domains: new Map(), deployments: [] });
    await toReady(w);
    const cancelled: any = await act({ action: 'cancel' });
    expect(cancelled.migration.state).toBe('cancelled');
    expect(w.projects.has(`${B}/${project}`)).toBe(true);
  });
});

describe('scheduling', () => {
  async function toReady(w: World, overrides: Record<string, unknown> = {}) {
    await runtime(w, overrides); await seed(w);
    await act({ action: 'start', hosting_group_id: 'group-b', mode: 'dns_switch' });
    return drain();
  }
  /** What 0.3.118 left behind: the copy chain's entry delivered, nothing pending for the next state. */
  async function loseRun() {
    const { hostingMigrationPath } = await migration();
    const { workPath } = await import('../../lib/scheduling/index');
    await (await store()).updateDoc(workPath(hostingMigrationPath(ORG, SITE, (await readSite()).hosting_migration!.id), 'hosting_migration_run'), { due_at: Number.MAX_SAFE_INTEGER, lease_until: 0, lease_owner: null });
    expect(await pendingRun()).toBeNull();
  }
  async function zoneArmed(w: World, overrides: Record<string, unknown> = {}) {
    await runtime(w, overrides); await seed(w);
    await act({ action: 'start', hosting_group_id: 'group-b', mode: 'zone_moves' });
    await drain();
    await act({ action: 'create_zone' });
    const plan = (await act({ action: 'review_dns' }) as any).migration.zone.plan;
    await act({ action: 'apply_dns', plan_digest: plan.digest, acknowledge_manual_items: true });
    return act({ action: 'approve', confirm_live_domains: true }) as Promise<any>;
  }

  it('start schedules the copy, and the chain ends when the migration waits for the owner', async () => {
    const w = world(); await runtime(w); await seed(w);
    const started: any = await act({ action: 'start', hosting_group_id: 'group-b', mode: 'dns_switch' });
    const work = await pendingRun();
    expect(work).toMatchObject({ kind: 'hosting_migration_run', payload: { id: started.migration.id } });
    expect(started.next_run_at).toBe(new Date(work!.due_at).toISOString());
    expect((await drain()).state).toBe('ready');
    expect(await pendingRun()).toBeNull();
  });

  it('approve (dns_switch) schedules the proof of who serves', async () => {
    const w = world(); await toReady(w);
    const approved: any = await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    expect(approved.migration.state).toBe('validating');
    const work = await pendingRun();
    expect(work).not.toBeNull();
    expect(work!.due_at).toBeLessThanOrEqual(Date.parse(approved.migration.updated_at) + 60_000);
    expect(approved.next_run_at).toBe(new Date(work!.due_at).toISOString());
    expect((await drain()).state).toBe('live');
    expect(await pendingRun()).toBeNull();
  });

  it('a transient failure of the switch inside approve keeps a run scheduled', async () => {
    const w = world(); await toReady(w);
    const project = (await migration()).targetProjectName(ORG, SITE, B);
    // The domain registration answers 503 once.
    let failures = 1;
    const original = w.client.bind(w);
    w.client = (account: string) => { const client = original(account); return async (route: string, opts: any = {}) => {
      if (failures > 0 && (opts.method ?? 'GET') === 'POST' && route.endsWith(`/pages/projects/${project}/domains`)) { failures--; throw new ProviderError('Cloudflare', 503, [1000]); }
      return client(route, opts);
    }; };
    const approved: any = await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    expect(approved.migration.state).toBe('switching');
    expect(approved.migration.transient_failures).toBe(1);
    expect(await pendingRun()).not.toBeNull();
    expect((await drain()).state).toBe('live');
  });

  it('expect_activation schedules the next activation check, and check_activation hands the switch to the scheduler', async () => {
    const w = world({ apex: true }); let now = Date.now();
    const armed = await zoneArmed(w, { now: () => now });
    expect(armed.migration.state).toBe('armed');
    // Nothing polls before the owner says the nameservers moved.
    expect(await pendingRun()).toBeNull();
    expect(armed.next_run_at).toBeNull();
    const expecting: any = await act({ action: 'expect_activation' });
    expect((await pendingRun())!.due_at).toBe(Date.parse(expecting.migration.activation.next_check_at));
    expect(expecting.next_run_at).toBe(expecting.migration.activation.next_check_at);
    // The scheduled check runs when due and schedules the following one.
    now = Date.parse(expecting.migration.activation.next_check_at);
    const checked = await drain(1);
    expect(checked.activation.checks).toBe(2);
    expect((await pendingRun())!.due_at).toBe(Date.parse(checked.activation.next_check_at));
    // The owner checks once by hand after the zone became active: the switch runs from the scheduler.
    w.publicNs['example.com'] = NS_B;
    w.zones.find(zone => zone.account === B)!.status = 'active';
    w.zones.find(zone => zone.account === A)!.status = 'moved';
    const switching: any = await act({ action: 'check_activation' });
    expect(switching.migration.state).toBe('switching');
    expect((await pendingRun())!.due_at).toBeLessThanOrEqual(now + 1_000);
    expect((await drain()).state).toBe('live');
  });

  it('expect_activation on a zone that is already active schedules the switch', async () => {
    const w = world({ apex: true });
    await zoneArmed(w);
    w.publicNs['example.com'] = NS_B;
    w.zones.find(zone => zone.account === B)!.status = 'active';
    w.zones.find(zone => zone.account === A)!.status = 'moved';
    const view: any = await act({ action: 'expect_activation' });
    expect(view.migration.state).toBe('switching');
    expect(await pendingRun()).not.toBeNull();
    expect((await drain()).state).toBe('live');
  });

  it('cleanup schedules the detach proof and removal', async () => {
    const w = world(); await toReady(w);
    await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    expect((await drain()).state).toBe('live');
    const { claimCloudflareResource } = await import('../../lib/publishing/cloudflare-account-claims');
    await claimCloudflareResource(ORG, A, 'pages_project', 'oldproj', { siteId: SITE });
    const cleaning: any = await act({ action: 'cleanup', confirm_live_domains: true });
    expect(cleaning.migration.state).toBe('cleaning');
    expect(cleaning.migration.cleanup.step).toBe('verify');
    expect(await pendingRun()).not.toBeNull();
    expect(cleaning.next_run_at).toEqual(expect.any(String));
    const done = await drain();
    expect(done.state).toBe('completed');
    expect(w.projects.has(`${A}/oldproj`)).toBe(false);
    expect(await pendingRun()).toBeNull();
  });

  it('retry of a failed copy schedules it again', async () => {
    const w = world(); w.tamper = 'about.html';
    expect((await toReady(w)).state).toBe('failed');
    expect(await pendingRun()).toBeNull();
    w.tamper = null;
    const retried: any = await act({ action: 'retry' });
    expect(retried.migration.state).toBe('copying');
    expect(await pendingRun()).not.toBeNull();
    expect((await drain()).state).toBe('ready');
  });

  it('a status read schedules nothing and calls no provider while the migration waits for the owner', async () => {
    const w = world(); await toReady(w);
    const calls = w.calls.length;
    const view: any = await act({ action: 'check' });
    expect(view.migration.state).toBe('ready');
    expect(view.next_run_at).toBeNull();
    expect(await pendingRun()).toBeNull();
    expect(w.calls.length).toBe(calls);
  });

  it('frequent status reads never postpone a pending run', async () => {
    const w = world(); let now = Date.now();
    await toReady(w, { now: () => now });
    await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    const work = (await pendingRun())!;
    for (const step of [5_000, 20_000, 50_000]) {
      now += step;
      const view: any = await act({ action: 'check' });
      expect(view.next_run_at).toBe(new Date(work.due_at).toISOString());
      expect(await pendingRun()).toMatchObject({ due_at: work.due_at, generation: work.generation });
    }
  });

  it('a status read recovers a validating migration that lost its run, and it commits within the window', async () => {
    const w = world(); let now = Date.now();
    await toReady(w, { now: () => now });
    await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    await loseRun();
    now += 5 * 60_000;
    // Overdue: the run is due right away, not one more interval later.
    const view: any = await act({ action: 'check' });
    expect(view.migration.state).toBe('validating');
    expect(view.next_run_at).toBe(new Date(now).toISOString());
    expect((await pendingRun())!.due_at).toBe(now);
    const live = await drain();
    expect(live.state).toBe('live');
    expect((await readSite()).hosting_group_id).toBe('group-b');
  });

  it('any action on a stranded migration schedules its run as well', async () => {
    const w = world(); await toReady(w);
    await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    await loseRun();
    // A refused action still leaves the migration with its run.
    await expectCode(act({ action: 'cancel' }), 'hosting_migration_state');
    expect(await pendingRun()).not.toBeNull();
    expect((await drain()).state).toBe('live');
  });

  it('a stranded dns_switch past its deadline restores the previous record on recovery, even if the new project serves by now', async () => {
    // The staging case: approved, switched, then no run until long after the 15-minute deadline.
    const w = world(); let now = Date.now();
    await toReady(w, { now: () => now });
    const project = (await migration()).targetProjectName(ORG, SITE, B);
    await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    expect(w.records['zone-a'].find(record => record.id === 'r-web')!.content).toBe(`${project}.pages.dev`);
    await loseRun();
    now += 2 * 3_600_000;
    const read: any = await act({ action: 'check' });
    expect(read.migration.state).toBe('validating');
    expect(read.next_run_at).toBe(new Date(now).toISOString());
    const back = await drain();
    expect(back.state).toBe('ready');
    expect(back.approval).toBeNull();
    expect(back.committed_at).toBeNull();
    expect(back.error.code).toBe('validation_timeout');
    expect(back.error.message).toMatch(/not proven before the deadline/);
    // The reviewed record is back, the new project gave the host up, the old project serves it.
    const web = w.records['zone-a'].find(record => record.id === 'r-web')!;
    expect(web).toMatchObject({ type: 'CNAME', content: 'oldproj.pages.dev', proxied: true });
    expect(w.projects.get(`${B}/${project}`)!.domains.has(w.website)).toBe(false);
    expect(w.projects.get(`${A}/oldproj`)!.domains.get(w.website)!.status).toBe('active');
    expect(back.proof.items.find((item: any) => item.id === `restored:${w.website}`)).toMatchObject({ ok: true });
    expect(back.hosts[0].switched_at).toBeNull();
    // Nothing moved: the site and its publication stay with the old account, and nothing runs any more.
    expect((await readSite()).hosting_group_id).toBeUndefined();
    expect((await readSite()).hosting_migration).toMatchObject({ state: 'ready' });
    expect(await lastPublication()).toMatchObject({ account_id: A, project: 'oldproj', deployment_id: 'dep-old' });
    expect(await pendingRun()).toBeNull();
    // The owner can approve again.
    const again: any = await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    expect(again.migration.error).toBeNull();
    expect(again.migration.state).toBe("validating");
    expect((await drain()).state).toBe('live');
  });

  it.each([
    ['without a comment', undefined],
    ['with Typeroll\'s own comment', 'Typeroll static publication'],
  ])('restores a record reviewed by Core 0.3.118 (no comment kept) exactly, %s, so approving again matches', async (_label, comment) => {
    const w = world(); let now = Date.now();
    if (comment) w.records['zone-a'].find(record => record.id === 'r-web')!.comment = comment;
    await toReady(w, { now: () => now });
    const { hostingMigrationPath } = await migration();
    const path = hostingMigrationPath(ORG, SITE, (await readSite()).hosting_migration!.id);
    const record: any = await (await store()).getDoc(path);
    // 0.3.118 kept only these fields of the reviewed record.
    await (await store()).updateDoc(path, { hosts: record.hosts.map((host: any) => ({ ...host, before: host.before.map(({ id, type, name, content, proxied, ttl }: any) => ({ id, type, name, content, proxied, ttl })) })) });
    await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    expect(w.records['zone-a'].find(item => item.id === 'r-web')!.comment).toBe('Typeroll static publication');
    await loseRun();
    now += 3_600_000;
    await act({ action: 'check' });
    expect((await drain()).state).toBe('ready');
    const web = w.records['zone-a'].find(item => item.id === 'r-web')!;
    expect(web).toMatchObject({ type: 'CNAME', content: 'oldproj.pages.dev', proxied: true });
    expect(web.comment || undefined).toBe(comment);
    const again: any = await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    expect(again.migration.error).toBeNull();
    expect(again.migration.state).toBe('validating');
  });

  it('restores only what the switch changed and keeps owner edits made during the window', async () => {
    const w = world(); let now = Date.now();
    await toReady(w, { now: () => now });
    await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    const web = w.records['zone-a'].find(item => item.id === 'r-web')!;
    web.tags = ['owner:keep']; web.settings = { flatten_cname: false };
    now += 3_600_000;
    await act({ action: 'check' });
    expect((await drain()).state).toBe('ready');
    expect(w.records['zone-a'].find(item => item.id === 'r-web')).toMatchObject({ content: 'oldproj.pages.dev', proxied: true, ttl: 1, tags: ['owner:keep'], settings: { flatten_cname: false } });
  });

  it('finishes a commit that stopped part-way instead of restoring it after the deadline', async () => {
    const w = world(); let now = Date.now();
    await toReady(w, { now: () => now });
    await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    // The commit dies after moving the publication, before the site and the state.
    const s = await store();
    const original = s.compareAndUpdateDoc.bind(s);
    const spy = vi.spyOn(s, 'compareAndUpdateDoc').mockImplementation(async (path: string, ...rest: any[]) => {
      if (path === paths.site(ORG, SITE) && (rest[1] as any)?.hosting_group_id === 'group-b') throw new Error('worker died');
      return (original as any)(path, ...rest);
    });
    const stopped = await drain(1);
    spy.mockRestore();
    expect(stopped.journal).not.toBeNull();
    expect(stopped.committed_at).toBeNull();
    expect(await lastPublication()).toMatchObject({ account_id: B, migrated_from: { migration_id: stopped.id } });
    expect((await readSite()).hosting_group_id).toBeUndefined();
    // Long past the deadline, and the new project no longer even answers: the started commit is finished, not undone.
    now += 3_600_000; w.serving = 'down';
    await act({ action: 'check' });
    const live = await drain();
    expect(live.state).toBe('live');
    expect((await readSite()).hosting_group_id).toBe('group-b');
    expect(await lastPublication()).toMatchObject({ account_id: B, deployment_id: live.target.deployment_id });
    expect(w.records['zone-a'].find(item => item.id === 'r-web')!.content).toBe(`${live.target.project}.pages.dev`);
    expect(w.projects.get(`${B}/${live.target.project}`)!.domains.has(w.website)).toBe(true);
  });

  it('rolls back a commit that stopped after its journal', async () => {
    const w = world();
    await toReady(w);
    await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    const s = await store();
    const original = s.compareAndUpdateDoc.bind(s);
    const spy = vi.spyOn(s, 'compareAndUpdateDoc').mockImplementation(async (path: string, ...rest: any[]) => {
      if (path === `${paths.site(ORG, SITE)}/publishing_targets/main` && (rest[1] as any)?.last_publication?.migrated_from) throw new Error('worker died');
      return (original as any)(path, ...rest);
    });
    await drain(1);
    spy.mockRestore();
    const rolled: any = await act({ action: 'rollback', confirm_live_domains: true });
    expect(rolled.migration.state).toBe('ready');
    expect(await lastPublication()).toMatchObject({ account_id: A, deployment_id: 'dep-old' });
    expect((await readSite()).hosting_group_id).toBe('default');
    expect(w.records['zone-a'].find(item => item.id === 'r-web')!.content).toBe('oldproj.pages.dev');
  });

  it('does not restore automatically when the live publication changed', async () => {
    const w = world(); let now = Date.now();
    await toReady(w, { now: () => now });
    await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    await (await store()).updateDoc(`${paths.site(ORG, SITE)}/publishing_targets/main`, { last_publication: { ...(await lastPublication()), deployment_id: 'dep-other' } });
    now += 3_600_000;
    const stopped = await drain();
    expect(stopped.state).toBe('attention');
    expect(stopped.error.code).toBe('hosting_migration_outdated');
    const project = (await migration()).targetProjectName(ORG, SITE, B);
    expect(w.records['zone-a'].find(item => item.id === 'r-web')!.content).toBe(`${project}.pages.dev`);
  });

  it('treats a record written before switched_at was saved as switched, not as a changed record', async () => {
    const w = world(); await toReady(w);
    const project = (await migration()).targetProjectName(ORG, SITE, B);
    // The run dies right after Cloudflare accepted the record change.
    const { hostingMigrationPath } = await migration();
    const path = hostingMigrationPath(ORG, SITE, (await readSite()).hosting_migration!.id);
    const s = await store();
    const original = s.compareAndUpdateDoc.bind(s);
    const spy = vi.spyOn(s, 'compareAndUpdateDoc').mockImplementation(async (target: string, ...rest: any[]) => {
      if (target === path && (rest[1] as any)?.hosts?.some((host: any) => host.switched_at)) throw new Error('worker died');
      return (original as any)(target, ...rest);
    });
    const approved: any = await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    spy.mockRestore();
    expect(approved.migration.transient_failures).toBe(1);
    expect(w.records['zone-a'].find(item => item.id === 'r-web')!.content).toBe(`${project}.pages.dev`);
    const record: any = await s.getDoc(path);
    expect(record.state).toBe('switching');
    expect(record.hosts[0].switched_at ?? null).toBeNull();
    // The scheduled run picks it up: no dns_revision_conflict, no detach while DNS points at the new project.
    expect(await pendingRun()).not.toBeNull();
    const live = await drain();
    expect(live.state).toBe('live');
    expect(live.hosts[0].switched_at).toEqual(expect.any(String));
    expect(w.projects.get(`${B}/${project}`)!.domains.has(w.website)).toBe(true);
  });

  it('stops in attention, not "nothing changed", when a refused switch already points at the new project, and retry restores', async () => {
    const w = world(); let now = Date.now();
    await toReady(w, { now: () => now });
    const project = (await migration()).targetProjectName(ORG, SITE, B);
    // Someone pointed the record at the new project before approval, outside the switch.
    w.records['zone-a'].find(item => item.id === 'r-web')!.content = `${project}.pages.dev`;
    const view: any = await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    expect(view.migration.state).toBe('attention');
    expect(view.migration.error.message).toMatch(/already points at the new project/);
    expect(w.projects.get(`${B}/${project}`)!.domains.has(w.website)).toBe(true);
    const retried: any = await act({ action: 'retry' });
    expect(retried.migration.state).toBe('ready');
    expect(w.records['zone-a'].find(item => item.id === 'r-web')!.content).toBe('oldproj.pages.dev');
    expect(w.projects.get(`${B}/${project}`)!.domains.has(w.website)).toBe(false);
  });

  it('a re-review never takes a record that points at the new project as the one to restore', async () => {
    const w = world(); await toReady(w);
    const project = (await migration()).targetProjectName(ORG, SITE, B);
    w.records['zone-a'].find(item => item.id === 'r-web')!.content = 'elsewhere.example.net';
    await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    w.records['zone-a'].find(item => item.id === 'r-web')!.content = `${project}.pages.dev`;
    await act({ action: 'retry' });
    const stopped = await drain();
    expect(stopped.state).toBe('failed');
    expect(stopped.error.code).toBe('website_record_points_at_target');
    expect(stopped.hosts[0].before).toMatchObject([{ content: 'oldproj.pages.dev' }]);
  });

  it('replaces a run that is being delivered, so its park cannot lose the next one', async () => {
    const w = world(); await toReady(w);
    const { workPath } = await import('../../lib/scheduling/index');
    const { hostingMigrationPath } = await migration();
    const path = workPath(hostingMigrationPath(ORG, SITE, (await readSite()).hosting_migration!.id), 'hosting_migration_run');
    const s = await store();
    // The copy chain's last delivery is still leased by the worker (it ended at ready and is about to be parked).
    await s.updateDoc(path, { due_at: Date.now() - 1_000, lease_until: Date.now() + 300_000, lease_owner: 'worker' });
    const leased: any = await s.getDoc(path);
    const approved: any = await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    expect(approved.migration.state).toBe('validating');
    const replaced: any = await s.getDoc(path);
    expect(replaced.generation).not.toBe(leased.generation);
    // The worker's park compares the old generation and changes nothing.
    expect(await s.compareAndUpdateDoc<any>(path, value => value.generation === leased.generation && value.lease_owner === 'worker', { due_at: Number.MAX_SAFE_INTEGER, lease_until: 0, lease_owner: null })).toBeFalsy();
    expect(await pendingRun()).not.toBeNull();
    expect((await drain()).state).toBe('live');
  });

  describe('cancel never removes a target project in use', () => {
    async function inState(w: World, state: string) {
      await toReady(w);
      const { hostingMigrationPath } = await migration();
      const path = hostingMigrationPath(ORG, SITE, (await readSite()).hosting_migration!.id);
      await (await store()).updateDoc(path, { state });
      await (await store()).updateDoc(paths.site(ORG, SITE), { hosting_migration: { ...(await readSite()).hosting_migration!, state } });
      return (await migration()).targetProjectName(ORG, SITE, B);
    }
    const kept = (w: World, project: string) => {
      expect(w.projects.has(`${B}/${project}`)).toBe(true);
      expect(w.calls.some(call => call.startsWith('DELETE') && call.includes(project))).toBe(false);
    };

    it.each(['copying', 'preparing', 'ready', 'armed', 'failed'])('refuses in %s while live DNS points at it', async state => {
      const w = world();
      const project = await inState(w, state);
      w.projects.get(`${B}/${project}`)!.domains.set(w.website, { status: 'active' });
      w.records['zone-a'].find(item => item.id === 'r-web')!.content = `${project}.pages.dev`;
      const calls = w.calls.length;
      await expect(act({ action: 'cancel' })).rejects.toMatchObject({ code: 'target_project_in_use', message: expect.stringMatching(/Nothing was removed/) });
      kept(w, project);
      expect(w.projects.get(`${B}/${project}`)!.domains.has(w.website)).toBe(true);
      expect(w.calls.slice(calls).every(call => call.startsWith('GET'))).toBe(true);
      expect((await act({ action: 'check' }) as any).migration.state).toBe(state);
    });

    it('refuses when DNS cannot be read, and cancels once it can', async () => {
      const w = world();
      const project = await inState(w, 'ready');
      w.refuse = /^GET \/zones\/zone-a\/dns_records\?name=/;
      await expectCode(act({ action: 'cancel' }), 'target_project_unverified');
      kept(w, project);
      w.refuse = null;
      expect((await act({ action: 'cancel' }) as any).migration.state).toBe('cancelled');
      expect(w.projects.has(`${B}/${project}`)).toBe(false);
    });

    it.each([
      ['the live publication is its deployment', async (project: string) => { await (await store()).updateDoc(`${paths.site(ORG, SITE)}/publishing_targets/main`, { last_publication: { ...(await lastPublication()), account_id: B, project, deployment_id: `dep-${project}` } }); }],
      ['the site is assigned to its Hosting Group', async () => { await (await store()).updateDoc(paths.site(ORG, SITE), { hosting_group_id: 'group-b' }); }],
    ])('refuses when %s', async (_label, arrange) => {
      const w = world();
      const project = await inState(w, 'failed');
      await arrange(project);
      await expectCode(act({ action: 'cancel' }), 'target_project_in_use');
      kept(w, project);
    });

    it('a zone move refuses when the nameservers cannot be read', async () => {
      const w = world({ apex: true }); await runtime(w); await seed(w);
      await act({ action: 'start', hosting_group_id: 'group-b', mode: 'zone_moves' });
      await drain();
      await act({ action: 'create_zone' });
      delete w.publicNs['example.com'];
      await expectCode(act({ action: 'cancel' }), 'nameservers_unreadable');
      expect(w.projects.has(`${B}/${(await migration()).targetProjectName(ORG, SITE, B)}`)).toBe(true);
    });
  });

  it('a check after the deadline restores instead of waiting', async () => {
    const w = world(); let now = Date.now();
    await toReady(w, { now: () => now });
    await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true, validation_timeout_minutes: 5 });
    now += 6 * 60_000;
    const view: any = await act({ action: 'check_activation' });
    expect(view.migration.state).toBe('ready');
    expect(view.migration.error.code).toBe('validation_timeout');
    expect(view.next_run_at).toBeNull();
    expect(w.records['zone-a'].find(record => record.id === 'r-web')!.content).toBe('oldproj.pages.dev');
  });

  it('a restore that cannot read the zone retries from the scheduler and keeps the switch until it succeeds', async () => {
    const w = world(); let now = Date.now();
    await toReady(w, { now: () => now });
    await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    await loseRun();
    now += 2 * 3_600_000;
    let outages = 2;
    const original = w.client.bind(w);
    w.client = (account: string) => { const client = original(account); return async (route: string, opts: any = {}) => {
      if (outages > 0 && /^\/zones\/zone-a\/dns_records\?name=/.test(route)) { outages--; throw new ProviderError('Cloudflare', 503, [1000]); }
      return client(route, opts);
    }; };
    await act({ action: 'check' });
    const back = await drain();
    expect(back.state).toBe('ready');
    expect(back.error.code).toBe('validation_timeout');
    expect(w.records['zone-a'].find(record => record.id === 'r-web')!.content).toBe('oldproj.pages.dev');
  });
});

describe('previous addresses', () => {
  // The site's old generated address is a custom domain of the old project. The migration moves only
  // the website host, so that address keeps serving the copied publication until cleanup.
  async function generatedHost() {
    const { generatedCloudflareNames } = await import('../../lib/publishing/cloudflare-account-claims');
    const { publicationAddressLabel } = await import('../../lib/publishing/site-preview');
    return `${publicationAddressLabel(generatedCloudflareNames(ORG, SITE).site_label!, 'main')}.sites.old-host.com`;
  }
  async function withPreviousAddress(w: World) {
    const host = await generatedHost();
    w.zones.push({ id: 'zone-old', name: 'old-host.com', status: 'active', account: A, name_servers: NS_A });
    w.publicNs['old-host.com'] = NS_A;
    w.records['zone-old'] = [{ id: 'r-gen', type: 'CNAME', name: host, content: 'oldproj.pages.dev', proxied: true, ttl: 1 }];
    w.projects.get(`${A}/oldproj`)!.domains.set(host, { status: 'active' });
    // The old project answers with the copied publication, blocked from indexing; without its record nothing answers.
    w.hosts[host] = () => { if (!w.pointsAt(host)) throw new TypeError('fetch failed'); return new Response(null, { status: 200, headers: { 'x-robots-tag': 'noindex, nofollow', 'x-typeroll-publication': PUBLICATION } }); };
    return host;
  }
  const issue = { code: 'redirect_permission_missing', message: 'The connected Cloudflare authorization cannot read or create redirect rules in old-host.com, so the old address answers with noindex instead of a 301.',
    remedy: 'Give the connection Zone → Single Redirect → Edit (OAuth scopes dynamic-redirect.read and dynamic-redirect.write). Then run repair_previous_host_redirects.' };
  const previousConfig = (host: string, extra: any[] = []) => ({ media_aliases: [{ website_host: host, media_host: null, media_path_prefix: '' }],
    previous_hosts: [{ host, target_host: 'www.example.com', mode: 'noindex', status: 'warning', message: issue.message, issue, next_action: 'repair_previous_host_redirects', checked_at: '2026-12-13T20:32:53.707Z' }, ...extra] });
  const publicFetch = (w: World) => (async (input: string) => w.hosts[new URL(input).hostname]?.(new URL(input)) ?? new Response(null, { status: 200, headers: { 'x-typeroll-publication': w.served } })) as typeof fetch;
  async function toLive(w: World) {
    await act({ action: 'start', hosting_group_id: 'group-b', mode: 'dns_switch' });
    expect((await drain()).state).toBe('ready');
    await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    const live = await drain();
    expect(live.state).toBe('live');
    return live;
  }
  /** The first publication in the new account: the website serves it, the previous address still the copied one. */
  async function publishAgain(w: World) {
    const s = await store();
    await s.updateDoc(`${paths.site(ORG, SITE)}/publishing_targets/main`, { last_publication: { ...await lastPublication(), publication_id: 'pub-later', deployment_id: 'dep-later' } });
    w.served = 'pub-later';
  }
  async function cleanUp() {
    const { claimCloudflareResource } = await import('../../lib/publishing/cloudflare-account-claims');
    await claimCloudflareResource(ORG, A, 'pages_project', 'oldproj', { siteId: SITE });
    expect((await act({ action: 'cleanup', confirm_live_domains: true }) as any).migration.state).toBe('cleaning');
    return drain(40);
  }

  it('names the previous address and its missing redirect permission before approval, accepts its protection after the switch and retires it at cleanup', async () => {
    const w = world(); await runtime(w); const host = await withPreviousAddress(w); await seed(w, { config: previousConfig(host) });
    const checked: any = await act({ action: 'check', hosting_group_id: 'group-b' });
    expect(checked.check.blockers).toEqual([]);
    expect(checked.check.warnings.map((item: any) => item.code)).toEqual(['previous_hosts_stay_on_old_project', 'previous_host_redirect_permission_missing']);
    expect(checked.check.warnings[0]).toMatchObject({ message: expect.stringContaining(`${host} (noindex, no 301) stays a custom domain of the old Pages project oldproj`),
      details: { hosts: [{ host, mode: 'noindex', status: 'warning', issue: 'redirect_permission_missing' }] } });
    expect(checked.check.warnings[1]).toMatchObject({ details: { hosts: [host], remedy: issue.remedy }, message: expect.stringContaining('Zone → Single Redirect → Edit') });
    expect(checked.check.warnings[1].message).not.toContain('Then run repair_previous_host_redirects');

    const live = await toLive(w);
    expect(live.previous_hosts).toEqual([{ host, mode: 'noindex', status: 'warning', issue: 'redirect_permission_missing' }]);
    expect(live.warnings).toHaveLength(2);
    const view: any = await act({ action: 'check' });
    expect(view.next_step).toContain(`${host} stays on the old project oldproj until cleanup, without a 301 (see warnings).`);

    await publishAgain(w);
    const guard = await import('../../lib/publishing/hosting-migration-guard');
    const previous = await import('../../lib/publishing/previous-hosts');
    const retained = await guard.retainedSourceProjects(ORG, SITE);
    expect(retained).toEqual([{ migration_id: live.id, hosting_group_id: 'default', account_id: A, project: 'oldproj', publication_id: PUBLICATION }]);
    // The new publication's own noindex can never appear there; the copied one counts until cleanup.
    await expectCode(previous.checkPreviousHost(host, w.website, 'pub-later', publicFetch(w)), 'previous_host_unprotected');
    expect(await previous.checkPreviousHost(host, w.website, 'pub-later', publicFetch(w), retained)).toMatchObject({ mode: 'noindex', status: 'warning', retained_by: { migration_id: live.id, project: 'oldproj' } });

    const done = await cleanUp();
    expect(done.state).toBe('completed');
    expect(done.source_removed_at).toEqual(expect.any(String));
    expect(w.projects.has(`${A}/oldproj`)).toBe(false);
    expect(w.records['zone-old']).toEqual([]);
    expect(done.history.map((item: any) => item.note)).toContain(`Previous addresses after removal: gone ${host}.`);
    expect(done.leftovers.join(' ')).not.toContain(host);
    const { getSiteDomains } = await import('../../lib/publishing/domain-config');
    const config = await getSiteDomains(ORG, SITE);
    expect(config.retired_previous_hosts).toMatchObject([{ host, migration_id: live.id, project: 'oldproj' }]);
    expect(config.previous_hosts).toEqual([]);
    // No later publication checks the retired address, and nothing is retained any more.
    expect(previous.previousWebsiteHosts(config, w.website)).toEqual([]);
    expect(await guard.retainedSourceProjects(ORG, SITE)).toEqual([]);
  });

  it('lists an address that still serves pages after the old project was removed as a leftover, and keeps checking it', async () => {
    const w = world(); await runtime(w); const host = await withPreviousAddress(w);
    // An older address another service answers, without a 301 or noindex.
    w.hosts['legacy.example.net'] = () => new Response('<h1>Old copy</h1>', { status: 200 });
    await seed(w, { config: previousConfig(host, [{ host: 'legacy.example.net', target_host: 'www.example.com', mode: 'noindex', status: 'pending', message: 'Not verified.' }]) });
    await toLive(w);
    const done = await cleanUp();
    expect(done.state).toBe('completed');
    expect(done.cleanup).toBeNull();
    expect(done.leftovers.join(' ')).toContain('legacy.example.net still answers after the old project oldproj was removed, without a 301 to www.example.com.');
    const { getSiteDomains } = await import('../../lib/publishing/domain-config');
    const config = await getSiteDomains(ORG, SITE);
    expect(config.retired_previous_hosts!.map(item => item.host)).toEqual([host]);
    expect((await import('../../lib/publishing/previous-hosts')).previousWebsiteHosts(config, w.website)).toEqual(['legacy.example.net']);
  });

  it('keeps accepting the copied publication while a kept old project serves the address, and not after a rollback', async () => {
    const w = world(); await runtime(w); const host = await withPreviousAddress(w); await seed(w, { config: previousConfig(host) });
    await toLive(w);
    const guard = await import('../../lib/publishing/hosting-migration-guard');
    expect(await act({ action: 'rollback', confirm_live_domains: true })).toMatchObject({ migration: { state: 'ready', committed_at: null } });
    expect(await guard.retainedSourceProjects(ORG, SITE)).toEqual([]);
    await act({ action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    expect((await drain()).state).toBe('live');
    expect((await act({ action: 'finish', confirm_live_domains: true }) as any).migration.state).toBe('completed');
    expect(await guard.retainedSourceProjects(ORG, SITE)).toMatchObject([{ project: 'oldproj', publication_id: PUBLICATION }]);
  });
});

describe('zone_moves preparation (staging qualification of 0.3.121)', () => {
  /** A migration whose copy is verified and which waits for create_zone. */
  async function readyForZone(w: World) {
    await runtime(w); await seed(w);
    await act({ action: 'start', hosting_group_id: 'group-b', mode: 'zone_moves' });
    expect((await drain()).state).toBe('ready');
  }
  const migrationRecord = async () => (await act({ action: 'check' }) as any).migration;

  it('names the account\'s pending-zone limit (Cloudflare 1118), lists the pending zones and records the refusal', async () => {
    const w = world({ apex: true });
    w.zones.push({ id: 'zone-p1', name: 'contentcolumns.com', status: 'pending', account: B, name_servers: NS_B },
      { id: 'zone-p2', name: 'missionlobby.com', status: 'pending', account: B, name_servers: NS_B });
    w.zoneCreateError = new ProviderError('Cloudflare', 429, [1118], { rateLimited: true });
    await readyForZone(w);
    await expect(act({ action: 'create_zone' })).rejects.toMatchObject({ status: 409, code: 'target_zone_limit',
      message: expect.stringContaining('pending now: contentcolumns.com, missionlobby.com'), details: { cloudflare_code: 1118, pending_zones: ['contentcolumns.com', 'missionlobby.com'] } });
    expect(w.zones.filter(zone => zone.name === 'example.com' && zone.account === B)).toEqual([]);
    const record = await migrationRecord();
    expect(record.state).toBe('ready');
    expect(record.zone.create_refusal).toMatchObject({ code: 'target_zone_limit', retry_after_seconds: null });
    expect(record.history.at(-1).note).toContain('create_zone refused (target_zone_limit)');
    const view: any = await act({ action: 'check' });
    expect(view).toMatchObject({ next_action: 'create_zone', next_step: expect.stringContaining('Activate some of them') });
    // Once a zone is activated or removed, create_zone succeeds and the refusal is gone.
    w.zoneCreateError = null;
    const created: any = await act({ action: 'create_zone' });
    expect(created.migration.zone).toMatchObject({ target_zone_id: 'zone-b', created_by_migration: true, create_refusal: null });
  });

  it('treats any other 429 as retryable and passes Cloudflare\'s Retry-After on', async () => {
    const { createProviderClient } = await import('../../lib/publishing/providers.mjs');
    const limited = createProviderClient('Cloudflare', 'token', (async () => new Response(JSON.stringify({ success: false, errors: [{ code: 10000, message: 'rate limited' }] }),
      { status: 429, headers: { 'retry-after': '120', 'content-type': 'application/json' } })) as typeof fetch);
    const error = await limited('/zones', { method: 'POST', body: {} }).catch(caught => caught);
    expect(error).toMatchObject({ status: 429, codes: [10000], rateLimited: true, retryAfter: 120 });

    const w = world({ apex: true });
    w.zoneCreateError = error;
    await readyForZone(w);
    await expect(act({ action: 'create_zone' })).rejects.toMatchObject({ status: 503, code: 'zone_create_rate_limited',
      message: expect.stringContaining('again in 120 seconds'), details: { retry_after_seconds: 120, retryable: true } });
    expect((await migrationRecord()).zone.create_refusal).toMatchObject({ code: 'zone_create_rate_limited', retry_after_seconds: 120 });
    // The REST answer carries the wait as a Retry-After header too.
    const { connectionFailure } = await import('../../lib/publishing/http');
    const response = connectionFailure(await act({ action: 'create_zone' }).catch(caught => caught));
    expect(response.status).toBe(503);
    expect(response.headers.get('Retry-After')).toBe('120');
    expect(await response.json()).toMatchObject({ code: 'zone_create_rate_limited', details: { retry_after_seconds: 120 } });
  });

  it('adopts a pending zone added outside Typeroll and reviews the records already in it', async () => {
    const w = world({ apex: true });
    // As for employedagents.com in Pulsello: a pending zone with records staged before the migration.
    w.zones.push({ id: 'zone-staged', name: 'example.com', status: 'pending', account: B, name_servers: NS_B });
    w.records['zone-staged'] = [
      { id: 's-txt', type: 'TXT', name: 'example.com', content: 'v=spf1 -all', proxied: false, ttl: 3600 },
      { id: 's-verify', type: 'TXT', name: 'example.com', content: 'google-site-verification=abc', proxied: false, ttl: 3600 },
      { id: 's-ns', type: 'NS', name: 'example.com', content: NS_B[0], proxied: false, ttl: 3600 },
    ];
    await readyForZone(w);
    const calls = w.calls.length;
    let view: any = await act({ action: 'create_zone' });
    expect(w.calls.slice(calls)).not.toContain('POST /zones');
    expect(view.migration.zone).toMatchObject({ target_zone_id: 'zone-staged', created_by_migration: false });
    expect(view.migration.history.at(-1).note).toBe('Using the pending zone example.com in the target account.');

    view = await act({ action: 'review_dns' });
    const plan = view.migration.zone.plan;
    // The staged record the plan does not have is listed for acknowledgement; the identical one and the zone's own NS are not.
    const staged = plan.manual.filter((item: any) => item.item.includes('already in the new zone'));
    expect(staged.map((item: any) => item.item)).toEqual(['TXT example.com → google-site-verification=abc (already in the new zone)']);
    await expectCode(act({ action: 'apply_dns', plan_digest: plan.digest }), 'manual_items_acknowledgement_required');
    // A record staged after the review makes the plan stale.
    w.records['zone-staged'].push({ id: 's-late', type: 'TXT', name: 'late.example.com', content: 'late', proxied: false, ttl: 1 });
    await expectCode(act({ action: 'apply_dns', plan_digest: plan.digest, acknowledge_manual_items: true }), 'dns_revision_conflict');
    w.records['zone-staged'].pop();
    view = await act({ action: 'apply_dns', plan_digest: plan.digest, acknowledge_manual_items: true });
    // Identical records are kept, not duplicated; the staged extra stays; nothing staged was deleted.
    expect(view.migration.zone.applied.kept).toBe(1);
    expect(w.records['zone-staged'].map(record => record.id)).toEqual(expect.arrayContaining(['s-txt', 's-verify', 's-ns']));
    expect(w.records['zone-staged'].filter(record => record.content === 'v=spf1 -all')).toHaveLength(1);

    // Cancelling keeps the zone and the records Typeroll did not create.
    await act({ action: 'cancel' });
    expect(w.zones.find(zone => zone.id === 'zone-staged')).toBeTruthy();
    expect(w.records['zone-staged'].map(record => record.id)).toEqual(expect.arrayContaining(['s-txt', 's-verify', 's-ns']));
  });

  it('names a staged record that clashes at review, and apply_dns refuses without deleting it', async () => {
    const w = world({ apex: true });
    w.zones.push({ id: 'zone-staged', name: 'example.com', status: 'pending', account: B, name_servers: NS_B });
    w.records['zone-staged'] = [{ id: 's-web', type: 'A', name: 'example.com', content: '192.0.2.9', proxied: true, ttl: 1 }];
    await readyForZone(w);
    await act({ action: 'create_zone' });
    const view: any = await act({ action: 'review_dns' });
    expect(view.migration.zone.plan.warnings).toEqual(expect.arrayContaining([expect.stringContaining('already has different records for example.com')]));
    await expectCode(act({ action: 'apply_dns', plan_digest: view.migration.zone.plan.digest, acknowledge_manual_items: true }), 'target_zone_records_conflict');
    expect(w.records['zone-staged']).toEqual([{ id: 's-web', type: 'A', name: 'example.com', content: '192.0.2.9', proxied: true, ttl: 1 }]);
  });

  it('guides a Cloudflare Registrar domain through the move between accounts and compares the registration\'s nameservers', async () => {
    const w = world({ apex: true });
    w.registrar[A] = { 'example.com': { current_registrar: 'Cloudflare', cloudflare_registration: true, name_servers: NS_A, domain_move: { ineligibility_reasons: [] } } };
    await runtime(w); await seed(w);
    const check: any = await act({ action: 'check', hosting_group_id: 'group-b', mode: 'zone_moves' });
    expect(check.check.zone.registrar).toMatchObject({ registrar: 'cloudflare' });
    expect(check.check.warnings.find((item: any) => item.code === 'cloudflare_registrar_move').message).toMatch(/accept it under Domain Registration within 5 days.*30 days.*expect_activation after accepting.*Leave DNSSEC off/);
    expect(check.check.steps.join(' ')).toContain('Move the domain to the target Cloudflare account');
    expect(check.check.steps.join(' ')).not.toContain('at the registrar');

    await act({ action: 'start', hosting_group_id: 'group-b', mode: 'zone_moves' });
    await drain();
    await act({ action: 'create_zone' });
    const plan = (await act({ action: 'review_dns' }) as any).migration.zone.plan;
    await act({ action: 'apply_dns', plan_digest: plan.digest, acknowledge_manual_items: true });
    let view: any = await act({ action: 'approve', confirm_live_domains: true, accept_activation_gap: true });
    expect(view.next_action).toBe('expect_activation');
    expect(view.next_step).toContain('move the domain between Cloudflare accounts');
    expect(view.next_step).toContain(NS_B.join(', '));

    // Not accepted yet: the registration is still in the current account with the old nameservers.
    view = await act({ action: 'check_activation' });
    expect(view.migration.state).toBe('armed');
    expect(view.migration.activation.last.registrar).toMatchObject({ account: 'source', matches_target: false, message: expect.stringContaining('has not been accepted in the target account') });

    // Accepted: the registration is in the target account and uses the new zone's nameservers.
    delete w.registrar[A];
    w.registrar[B] = { 'example.com': { current_registrar: 'Cloudflare', cloudflare_registration: true, name_servers: NS_B } };
    w.publicNs['example.com'] = NS_B;
    w.zones.find(zone => zone.account === B)!.status = 'active';
    w.zones.find(zone => zone.account === A)!.status = 'moved';
    w.refuse = null;
    view = await act({ action: 'check_activation' });
    expect(view.migration.state).toBe('switching');
    expect(view.migration.activation.last.registrar).toMatchObject({ account: 'target', matches_target: true });
    const live = await drain();
    expect(live.state).toBe('live');
    // DNSSEC only after commit, in the new zone.
    expect((await act({ action: 'check' }) as any).next_step).toContain('DNSSEC can now be enabled in the new zone');
  });

  it('blocks a Cloudflare Registrar domain that cannot move now, and hints at the move when the registration is unreadable', async () => {
    const w = world({ apex: true });
    w.registrar[A] = { 'example.com': { current_registrar: 'Cloudflare', cloudflare_registration: true, name_servers: NS_A, domain_move: { ineligibility_reasons: ['Domain transferred less than 30 days ago'] } } };
    await runtime(w); await seed(w);
    let check: any = await act({ action: 'check', hosting_group_id: 'group-b', mode: 'zone_moves' });
    expect(check.check.blockers.map((item: any) => item.code)).toContain('registrar_move_ineligible');
    w.registrar[A] = { 'example.com': 403 } as any;
    check = await act({ action: 'check', hosting_group_id: 'group-b', mode: 'zone_moves' });
    expect(check.check.warnings.map((item: any) => item.code)).toContain('registrar_unverified');
    expect(check.check.steps.join(' ')).toContain('Change the nameservers at the registrar');
  });
});
