// Two Organizations, a published site of the first and the steps of a transfer that takes its live domain along,
// for the tests of site transfers (site-transfer-domain-move, site-transfer-media-host). Cloudflare, R2 and the
// public web are the world of hosting-world.ts; the store, scheduling and the transfer executor are real.
//
// A test file mocks the Cloudflare client with cloudflareClientFor, since module mocks are hoisted.

import { createHash } from 'node:crypto';
import { expect, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { MAIN_VERSION_ID, paths, siteTransferPaths, type Site } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from './tmp-fixtures';
import { A, B, NS_A, NS_B, PUBLICATION, installR2, world as createWorld, worldRuntime, type StoredObject, type World } from './hosting-world';
import { generatedCloudflareNames } from '../../lib/publishing/cloudflare-account-claims';

export const SOURCE = 'source-org';
export const TARGET = 'target-org';
export const SITE = 'shop';
export const OLD = generatedCloudflareNames(SOURCE, SITE).pages_project!;
export const NEW = generatedCloudflareNames(TARGET, SITE).pages_project!;
export const DAY = 86_400_000;

/** The world of the running test. */
export const moving: { state: World } = { state: null as never };
export const cloudflareClientFor = async (org: string) => moving.state.client(org === TARGET ? moving.state.B : moving.state.A);

export async function store() { return (await import('../../lib/datastore')).getStore(); }
export async function stored(id: string) { return (await import('../../lib/site-transfer/core')).readTransfer(id); }
export async function events(id: string) { return (await (await import('../../lib/site-transfer/core')).listTransferAudit(SOURCE, id)).map(entry => entry.event); }
export const sourceSite = async () => (await store()).getDoc<Site>(paths.site(SOURCE, SITE));

/** The site's media namespace, its public buckets and what they hold before the move. */
export const MEDIA = 'media/shopmedia1';
export const OLD_BUCKET = 'old-public';
export const NEW_BUCKET = 'new-public';
export const MEDIA_HOST = 'media.example.com';
const pathRule = (host: string) => ({ id: `m-${host}`, ref: `typeroll_media_${host.length}`, description: 'Typeroll site media path', expression: `http.host eq "${host}"`, action: 'rewrite', enabled: true,
  action_parameters: { uri: { path: { expression: `concat("/${MEDIA}", http.request.uri.path)` } } } });

/** Both Organizations' media storage, and media hosts of the sender in the moving zone with files behind them. */
export async function prepareMedia(w: World, options: { host?: string | null; shared?: string | null; aliases?: string[] } = {}) {
  installR2(w);
  const { mediaMoveRuntime } = await import('../../lib/publishing/media-host-move');
  vi.spyOn(mediaMoveRuntime, 'fetch').mockImplementation((async (url: string) => w.visitMedia(url)) as never);
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ success: true, result: { rules: [] } })));
  const s = await store(), host = options.host === undefined ? MEDIA_HOST : options.host;
  const { connectionPath, sealCredentials } = await import('../../lib/publishing/connections');
  const { organizationDomainConfigPath, siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
  for (const [org, account, name] of [[SOURCE, A, 'old'], [TARGET, B, 'new']] as const) {
    await s.updateDoc(connectionPath(org, 'cloudflare'), { media_ready: true, auth_method: 'api_token', cloudflare: { account_id: account, account_name: name, bucket: `${name}-private`, public_bucket: `${name}-public`, endpoint: `https://${account}.r2.test` },
      encrypted_credentials: sealCredentials(org, 'cloudflare', { api_token: 'synthetic-cf', access_key_id: 'synthetic-key', secret_access_key: 'synthetic-secret' }) });
  }
  if (options.shared) await s.updateDoc(organizationDomainConfigPath(SOURCE), { media_host: options.shared });
  await s.updateDoc(paths.site(SOURCE, SITE), { media_id: MEDIA.slice(6) });
  const config = (await s.getDoc<any>(siteDomainConfigPath(SOURCE, SITE)))!;
  const hosts = { ...config.active, media_host: host, media_path_prefix: '' };
  await s.updateDoc(siteDomainConfigPath(SOURCE, SITE), { desired: hosts, active: hosts, published: { ...config.published, hosts }, media_aliases: (options.aliases ?? []).map(alias => ({ website_host: w.website, media_host: alias, media_path_prefix: '' })) });
  for (const name of [host, options.shared, ...(options.aliases ?? [])].filter((value): value is string => !!value)) {
    if (!name.endsWith('.example.com')) continue;
    w.mediaDomains.set(`${A}/${OLD_BUCKET}/${name}`, { zoneId: 'zone-a', enabled: true });
    w.records['zone-a'].push({ id: `r2-${name}-zone-a`, type: 'CNAME', name, content: 'public.r2.dev', proxied: true, ttl: 1, meta: { read_only: true } });
    if (name !== options.shared) (w.rulesets['zone-a/http_request_transform'] ??= { id: 'rs-media', rules: [] }).rules.push(pathRule(name));
  }
  const put = (key: string, body: string, extra: Partial<StoredObject> = {}) => w.bucket(A, OLD_BUCKET).set(`${MEDIA}/${key}`, { body: new TextEncoder().encode(body), etag: createHash('md5').update(body).digest('hex'), ...extra });
  put('v3/hero.webp', 'IMAGE', { type: 'image/webp', cache: 'public, max-age=31536000, immutable' });
  put('files/report.pdf', 'PDF', { type: 'application/pdf', disposition: 'attachment; filename="report.pdf"' });
  put('live/calendar-main.ics', 'BEGIN:VCALENDAR 1', { type: 'text/calendar; charset=utf-8', cache: 'public, max-age=60', disposition: 'inline; filename="calendar-main.ics"' });
  w.bucket(A, OLD_BUCKET).set('media/othersite1/v3/theirs.webp', { body: new TextEncoder().encode('OTHER'), etag: 'x' });
  return { put };
}
/** The keys below the site's namespace in one account's public bucket. */
export const publicFiles = (w: World, account: string) => [...w.bucket(account, account === A ? OLD_BUCKET : NEW_BUCKET).keys()].filter(key => key.startsWith(`${MEDIA}/`)).map(key => key.slice(MEDIA.length + 1)).sort();
/** What a visitor reads on the media host. */
export async function visit(w: World, path: string, host = MEDIA_HOST): Promise<string> {
  const response = w.visitMedia(`https://${host}/${path}`);
  return response.ok ? response.text() : `HTTP ${response.status}`;
}

/** The world, both Organizations and the site as it is published: with a www redirect when the domain is an apex. */
export async function prepare(options: { apex?: boolean; config?: Record<string, unknown>; site?: Record<string, unknown> } = {}): Promise<World> {
  const w: World = moving.state = createWorld({ apex: options.apex !== false, project: OLD });
  if (options.apex !== false) {
    w.records['zone-a'].push({ id: 'r-www', type: 'CNAME', name: 'www.example.com', content: `${OLD}.pages.dev`, proxied: true, ttl: 1 });
    w.rulesets['zone-a/http_request_dynamic_redirect'] = { id: 'rs-redirect', rules: [{ id: 'y1', ref: 'typeroll_previous_t_1', description: 'Typeroll: www', expression: 'http.host in {"www.example.com"}', action: 'redirect', action_parameters: {}, enabled: true }] };
    w.hosts['www.example.com'] = url => new Response(null, { status: 301, headers: { location: `https://example.com${url.pathname}${url.search}` } });
  }
  const { setHostingMigrationRuntime } = await import('../../lib/publishing/hosting-migration');
  setHostingMigrationRuntime(worldRuntime(w));
  const s = await store();
  const { connectionPath } = await import('../../lib/publishing/connections');
  const { organizationDomainConfigPath, siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
  const { claimCloudflareResource } = await import('../../lib/publishing/cloudflare-account-claims');
  await s.setDoc(paths.org(SOURCE), { name: 'Source agency' });
  await s.setDoc(paths.org(TARGET), { name: 'Customer AB' });
  for (const [org, id, role] of [[SOURCE, 'owner', 'owner'], [SOURCE, 'admin', 'admin'], [TARGET, 'towner', 'owner'], [TARGET, 'tadmin', 'admin'], [TARGET, 'teditor', 'editor'], [SOURCE, 'both', 'owner'], [TARGET, 'both', 'admin']] as const) {
    await s.setDoc(`${paths.members(org)}/${id}`, { role, email: `${id}@${org}.test` });
  }
  await s.setDoc(connectionPath(SOURCE, 'cloudflare'), { status: 'connected', revision: 'r1', cloudflare: { account_id: A, account_name: 'Old' } });
  await s.setDoc(connectionPath(TARGET, 'cloudflare'), { status: 'connected', revision: 'r2', cloudflare: { account_id: B, account_name: 'New' } });
  await s.setDoc(organizationDomainConfigPath(SOURCE), { revision: 'o1', default_domain: null, sites_domain: 'sites.old-host.com', media_host: null, dns_mode: 'automatic', verified_at: null });
  await s.setDoc(organizationDomainConfigPath(TARGET), { revision: 'o2', default_domain: null, sites_domain: 'sites.new-host.com', media_host: null, dns_mode: 'automatic', verified_at: null });
  await s.setDoc(paths.site(SOURCE, SITE), { name: 'Shop', created_at: '2026-01-01', hosting_adapter: 'cloudflare', hosting_assignment_locked: true, domain: w.website, domain_status: 'live', ...options.site });
  await s.setDoc(paths.version(SOURCE, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: '2026-01-01' });
  for (let i = 0; i < 5; i++) await s.setDoc(paths.page(SOURCE, SITE, `page-${i}`), { title: `Page ${i}`, slug: `p${i}` });
  await s.setDoc(`${paths.forms(SOURCE, SITE)}/contact`, { name: 'Contact', actions: [], created_at: '2026-01-01T00:00:00Z', steps: [{ id: 'main', blocks: [{ id: 'n', type: 'form/text', data: { name: 'name', label: 'Name' } }] }] });
  await s.setDoc(`${paths.submissions(SOURCE, SITE)}/sub-1`, { form_id: 'contact', status: 'complete', data: { name: 'Ada' }, created_at: '2026-02-01T00:00:00Z' });
  const hosts = { website_host: w.website, media_host: null, media_path_prefix: '' };
  await s.setDoc(siteDomainConfigPath(SOURCE, SITE), { revision: 'c1', desired: hosts, active: hosts, published: { hosts, dns_mode: 'automatic', publication_id: PUBLICATION, job_id: 'job-1' }, dns_mode: 'automatic', state: 'live', media_aliases: [],
    ...(options.apex !== false ? { implicit_redirects: [{ host: 'www.example.com', target_host: 'example.com', source: 'default', status: 'verified', message: '', issue: null, next_action: null }] } : {}), ...options.config });
  await s.setDoc(`${paths.site(SOURCE, SITE)}/publishing_targets/main`, { job_id: null, lease_id: null, lease_until: 0, last_publication: {
    publication_id: PUBLICATION, hosting_group_id: 'default', hosting_group_revision: 'o1', account_id: A, project: OLD, owner: 'gh', repo: OLD, branch: 'main', commit: 'c0ffee', deployment_id: 'dep-old', candidate_verified_id: 'dep-old',
    deployment_receipt: { id: 'dep-old', url: `https://abc123.${OLD}.pages.dev`, uses_functions: false }, build_engine_revision: 'e1', build_task_key: 'task-1', static_checks_key: 'x.json', website_host: w.website } });
  await s.setDoc(paths.deploy(SOURCE, SITE, 'job-1'), { status: 'succeeded', phase: 'live', environment: 'production' });
  await claimCloudflareResource(SOURCE, A, 'pages_project', OLD, { siteId: SITE });
  return w;
}

type Reply = { status: number; json: any };
const tokenOf: Record<string, string> = {};
export async function token(user: string) { return tokenOf[user] ??= (await (await import('../../lib/api-keys')).createPersonalConnection(user, user)).token; }
export async function call(handler: APIRoute, method: string, url: string, user: string, org: string, params: Record<string, string>, body?: unknown): Promise<Reply> {
  const request = new Request(url, { method, headers: { authorization: `Bearer ${await token(user)}`, 'Typeroll-Organization': org, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const response = await handler({ request, params, url: new URL(url), cookies: { get: () => undefined }, locals: {} } as never) as Response;
  return { status: response.status, json: await response.json().catch(() => null) };
}
export async function inventory(user = 'owner', query: Record<string, string> = {}) {
  const { GET } = await import('../../pages/api/v1/sites/[siteId]/transfer');
  return call(GET, 'GET', `https://portal.test/api/v1/sites/${SITE}/transfer?${new URLSearchParams({ target_organization_id: TARGET, submissions: 'follow', move_domain: 'true', ...query })}`, user, SOURCE, { siteId: SITE });
}
export async function propose(user = 'owner', extra: Record<string, unknown> = {}) {
  const read = await inventory(user);
  expect(read.json.blockers).toEqual([]);
  const { POST } = await import('../../pages/api/v1/sites/[siteId]/transfer');
  return call(POST, 'POST', `https://portal.test/api/v1/sites/${SITE}/transfer`, user, SOURCE, { siteId: SITE }, { ...read.json.confirm.body, ...extra });
}
export async function action(id: string, name: string, user: string, org: string, body: Record<string, unknown> = {}) {
  const { POST } = await import('../../pages/api/v1/organization/site-transfers/[transferId]/[action]');
  return call(POST, 'POST', `https://portal.test/api/v1/organization/site-transfers/${id}/${name}`, user, org, { transferId: id, action: name }, body);
}
export async function domain(id: string, user: string, org: string, body: Record<string, unknown>) {
  const { POST } = await import('../../pages/api/v1/organization/site-transfers/[transferId]/domain');
  return call(POST, 'POST', `https://portal.test/api/v1/organization/site-transfers/${id}/domain`, user, org, { transferId: id }, body);
}
export async function status(id: string, user = 'owner', org = SOURCE, query = '') {
  const { GET } = await import('../../pages/api/v1/organization/site-transfers/[transferId]/domain');
  return call(GET, 'GET', `https://portal.test/api/v1/organization/site-transfers/${id}/domain${query}`, user, org, { transferId: id });
}

/** Deliver the migration's scheduled runs until it waits for someone. */
export async function drain(id: string, at = 0, limit = 30) {
  const { hostingMigrationPath, readHostingMigration } = await import('../../lib/publishing/hosting-migration');
  const { workPath } = await import('../../lib/scheduling/index');
  const { executeScheduledWork } = await import('../../lib/scheduling/worker');
  const path = workPath(hostingMigrationPath(SOURCE, SITE, id), 'hosting_migration_run');
  for (let i = 0; i < limit; i++) {
    const before = await readHostingMigration(SOURCE, SITE, id);
    const work = await (await store()).getDoc<any>(path);
    if (!work || work.due_at >= Number.MAX_SAFE_INTEGER) return before!;
    await executeScheduledWork(path.split('/').pop()!, work.generation, new Date(Math.max(Date.now(), work.due_at, at)));
    if ((await readHostingMigration(SOURCE, SITE, id))?.revision === before?.revision) return before!;
  }
  return (await readHostingMigration(SOURCE, SITE, id))!;
}

/** Propose and accept; the copy is done and the move waits for people. */
export async function accepted(choice: { domain_mode?: string } = {}): Promise<string> {
  const created = await propose();
  expect(created.status).toBe(201);
  const id = created.json.transfer.id;
  const reply = await action(id, 'accept', 'tadmin', TARGET, { confirm_digest: created.json.transfer.digest, hosting_group_id: 'default', ...choice });
  expect(reply.status).toBe(200);
  expect(reply.json).toMatchObject({ status: 'executing', step: 'move_domain' });
  expect((await drain(id)).state).toBe('ready');
  return id;
}
/** The receiver prepares the zone and the sender's owner approves with the listed gap. */
export async function armed(): Promise<string> {
  const id = await accepted();
  expect((await domain(id, 'tadmin', TARGET, { action: 'create_zone' })).status).toBe(200);
  const plan = (await domain(id, 'tadmin', TARGET, { action: 'review_dns' })).json.migration.zone.plan;
  expect((await domain(id, 'tadmin', TARGET, { action: 'apply_dns', plan_digest: plan.digest, acknowledge_manual_items: true })).status).toBe(200);
  const reply = await domain(id, 'owner', SOURCE, { action: 'approve', confirm_live_domains: true, accept_activation_gap: true });
  expect(reply.json.migration.state).toBe('armed');
  return id;
}
export function activate(w: World) {
  w.publicNs['example.com'] = NS_B;
  w.zones.find(zone => zone.account === B)!.status = 'active';
  w.zones.find(zone => zone.account === A)!.status = 'moved';
}
export async function proven(w: World): Promise<string> {
  const id = await armed();
  activate(w);
  await domain(id, 'owner', SOURCE, { action: 'expect_activation' });
  expect((await drain(id)).state).toBe('proven');
  return id;
}
export const handOver = (id: string, user = 'owner') => domain(id, user, user === 'both' ? TARGET : SOURCE, { action: 'hand_over', confirm_live_domains: true });
export async function finish(id: string) {
  const { continueSiteTransfer } = await import('../../lib/site-transfer/service');
  let outcome = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor: { kind: 'org_member', id: 'towner', role: 'owner', via: 'api' } });
  for (let i = 0; i < 100 && outcome.status === 202; i++) outcome = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor: { kind: 'org_member', id: 'towner', role: 'owner', via: 'api' } });
  return outcome;
}
export async function postForm(name: string, org = SOURCE) {
  const { signFormToken } = await import('../../lib/forms-signing');
  const { POST: submit } = await import('../../pages/api/forms/submit');
  const body = new FormData();
  body.set('_token', signFormToken(org, SITE, 'contact')); body.set('_protocol', '1'); body.set('name', name);
  return submit({ request: new Request('http://localhost/api/forms/submit', { method: 'POST', headers: { 'x-forwarded-for': '10.0.0.22', accept: 'application/json' }, body }) } as never) as Promise<Response>;
}
export const names = async (org: string) => (await (await store()).listDocs<{ data: { name: string } }>(paths.submissions(org, SITE))).map(item => item.data.name).sort();
/** What visitors depend on in the sender's account. */
export const senderServes = (w: World) => ({ project: w.projects.has(`${A}/${OLD}`), domains: [...w.projects.get(`${A}/${OLD}`)?.domains.keys() ?? []], record: w.records['zone-a'].find(record => record.id === 'r-web') });


export async function begin() {
  makeTmpFixtures();
  await resetDatastore();
  for (const key of Object.keys(tokenOf)) delete tokenOf[key];
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
  process.env.FORMS_HMAC_SECRET = 'f'.repeat(48);
}
export async function end() {
  (await import('../../lib/publishing/hosting-migration')).setHostingMigrationRuntime(null);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
}
