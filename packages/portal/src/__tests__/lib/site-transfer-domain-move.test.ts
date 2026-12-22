// A site transfer that takes the live domain along (lib/site-transfer/domain-move.ts):
// the domain moves to the receiver's hosting account first and the site last.
// These pin that visitors' deployment is untouched until the receiver's account
// is proven to serve, who may decide each step, that a given-up move leaves the
// site whole with the sender, that an interruption anywhere is picked up again,
// and that nothing of the sender's that serves is removed before the public
// address answers with the receiver's own publication. Cloudflare, the public
// web and storage are fakes in memory; the store, scheduling and the transfer
// executor are real.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { MAIN_VERSION_ID, paths, siteTransferPaths, type Site } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { A, B, NS_A, NS_B, PUBLICATION, world as createWorld, worldRuntime, type World } from '../helpers/hosting-world';
import { generatedCloudflareNames } from '../../lib/publishing/cloudflare-account-claims';

const SOURCE = 'source-org';
const TARGET = 'target-org';
const SITE = 'shop';
const OLD = generatedCloudflareNames(SOURCE, SITE).pages_project!;
const NEW = generatedCloudflareNames(TARGET, SITE).pages_project!;
const DAY = 86_400_000;

const fake = vi.hoisted(() => ({ state: null as any }));
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({
  cloudflareClient: vi.fn(async (org: string) => fake.state.client(org === 'target-org' ? fake.state.B : fake.state.A)),
}));

async function store() { return (await import('../../lib/datastore')).getStore(); }
async function stored(id: string) { return (await import('../../lib/site-transfer/core')).readTransfer(id); }
async function events(id: string) { return (await (await import('../../lib/site-transfer/core')).listTransferAudit(SOURCE, id)).map(entry => entry.event); }
const sourceSite = async () => (await store()).getDoc<Site>(paths.site(SOURCE, SITE));

/** The world, both Organizations and the site as it is published: with a www redirect when the domain is an apex. */
async function prepare(options: { apex?: boolean; config?: Record<string, unknown>; site?: Record<string, unknown> } = {}): Promise<World> {
  const w: World = fake.state = createWorld({ apex: options.apex !== false, project: OLD });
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
async function token(user: string) { return tokenOf[user] ??= (await (await import('../../lib/api-keys')).createPersonalConnection(user, user)).token; }
async function call(handler: APIRoute, method: string, url: string, user: string, org: string, params: Record<string, string>, body?: unknown): Promise<Reply> {
  const request = new Request(url, { method, headers: { authorization: `Bearer ${await token(user)}`, 'Typeroll-Organization': org, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const response = await handler({ request, params, url: new URL(url), cookies: { get: () => undefined }, locals: {} } as never) as Response;
  return { status: response.status, json: await response.json().catch(() => null) };
}
async function inventory(user = 'owner', query: Record<string, string> = {}) {
  const { GET } = await import('../../pages/api/v1/sites/[siteId]/transfer');
  return call(GET, 'GET', `https://portal.test/api/v1/sites/${SITE}/transfer?${new URLSearchParams({ target_organization_id: TARGET, submissions: 'follow', move_domain: 'true', ...query })}`, user, SOURCE, { siteId: SITE });
}
async function propose(user = 'owner', extra: Record<string, unknown> = {}) {
  const read = await inventory(user);
  expect(read.json.blockers).toEqual([]);
  const { POST } = await import('../../pages/api/v1/sites/[siteId]/transfer');
  return call(POST, 'POST', `https://portal.test/api/v1/sites/${SITE}/transfer`, user, SOURCE, { siteId: SITE }, { ...read.json.confirm.body, ...extra });
}
async function action(id: string, name: string, user: string, org: string, body: Record<string, unknown> = {}) {
  const { POST } = await import('../../pages/api/v1/organization/site-transfers/[transferId]/[action]');
  return call(POST, 'POST', `https://portal.test/api/v1/organization/site-transfers/${id}/${name}`, user, org, { transferId: id, action: name }, body);
}
async function domain(id: string, user: string, org: string, body: Record<string, unknown>) {
  const { POST } = await import('../../pages/api/v1/organization/site-transfers/[transferId]/domain');
  return call(POST, 'POST', `https://portal.test/api/v1/organization/site-transfers/${id}/domain`, user, org, { transferId: id }, body);
}
async function status(id: string, user = 'owner', org = SOURCE, query = '') {
  const { GET } = await import('../../pages/api/v1/organization/site-transfers/[transferId]/domain');
  return call(GET, 'GET', `https://portal.test/api/v1/organization/site-transfers/${id}/domain${query}`, user, org, { transferId: id });
}

/** Deliver the migration's scheduled runs until it waits for someone. */
async function drain(id: string, at = 0, limit = 30) {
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
async function accepted(): Promise<string> {
  const created = await propose();
  expect(created.status).toBe(201);
  const id = created.json.transfer.id;
  const reply = await action(id, 'accept', 'tadmin', TARGET, { confirm_digest: created.json.transfer.digest, hosting_group_id: 'default' });
  expect(reply.status).toBe(200);
  expect(reply.json).toMatchObject({ status: 'executing', step: 'move_domain' });
  expect((await drain(id)).state).toBe('ready');
  return id;
}
/** The receiver prepares the zone and the sender's owner approves with the listed gap. */
async function armed(): Promise<string> {
  const id = await accepted();
  expect((await domain(id, 'tadmin', TARGET, { action: 'create_zone' })).status).toBe(200);
  const plan = (await domain(id, 'tadmin', TARGET, { action: 'review_dns' })).json.migration.zone.plan;
  expect((await domain(id, 'tadmin', TARGET, { action: 'apply_dns', plan_digest: plan.digest, acknowledge_manual_items: true })).status).toBe(200);
  const reply = await domain(id, 'owner', SOURCE, { action: 'approve', confirm_live_domains: true, accept_activation_gap: true });
  expect(reply.json.migration.state).toBe('armed');
  return id;
}
function activate(w: World) {
  w.publicNs['example.com'] = NS_B;
  w.zones.find(zone => zone.account === B)!.status = 'active';
  w.zones.find(zone => zone.account === A)!.status = 'moved';
}
async function proven(w: World): Promise<string> {
  const id = await armed();
  activate(w);
  await domain(id, 'owner', SOURCE, { action: 'expect_activation' });
  expect((await drain(id)).state).toBe('proven');
  return id;
}
const handOver = (id: string, user = 'owner') => domain(id, user, user === 'both' ? TARGET : SOURCE, { action: 'hand_over', confirm_live_domains: true });
async function finish(id: string) {
  const { continueSiteTransfer } = await import('../../lib/site-transfer/service');
  let outcome = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor: { kind: 'org_member', id: 'towner', role: 'owner', via: 'api' } });
  for (let i = 0; i < 100 && outcome.status === 202; i++) outcome = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor: { kind: 'org_member', id: 'towner', role: 'owner', via: 'api' } });
  return outcome;
}
async function postForm(name: string, org = SOURCE) {
  const { signFormToken } = await import('../../lib/forms-signing');
  const { POST: submit } = await import('../../pages/api/forms/submit');
  const body = new FormData();
  body.set('_token', signFormToken(org, SITE, 'contact')); body.set('_protocol', '1'); body.set('name', name);
  return submit({ request: new Request('http://localhost/api/forms/submit', { method: 'POST', headers: { 'x-forwarded-for': '10.0.0.22', accept: 'application/json' }, body }) } as never) as Promise<Response>;
}
const names = async (org: string) => (await (await store()).listDocs<{ data: { name: string } }>(paths.submissions(org, SITE))).map(item => item.data.name).sort();
/** What visitors depend on in the sender's account. */
const senderServes = (w: World) => ({ project: w.projects.has(`${A}/${OLD}`), domains: [...w.projects.get(`${A}/${OLD}`)?.domains.keys() ?? []], record: w.records['zone-a'].find(record => record.id === 'r-web') });

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  for (const key of Object.keys(tokenOf)) delete tokenOf[key];
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
  process.env.FORMS_HMAC_SECRET = 'f'.repeat(48);
});
afterEach(async () => {
  (await import('../../lib/publishing/hosting-migration')).setHostingMigrationRuntime(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('proposing and accepting', () => {
  it('puts the domain in the inventory and digest both sides approve, and leaves a transfer without it as it was', async () => {
    await prepare();
    const plain = await inventory('owner', { move_domain: '' });
    expect(plain.json).not.toHaveProperty('move_domain');
    expect(plain.json.stays.map((item: any) => item.kind)).toContain('custom_domain');
    expect(plain.json.confirm.body).not.toHaveProperty('move_domain');
    const withDomain = await inventory();
    expect(withDomain.json).toMatchObject({ move_domain: true, confirm: { body: { move_domain: true } } });
    expect(withDomain.json.moves.map((item: any) => item.kind)).toContain('custom_domain');
    expect(withDomain.json.digest).not.toBe(plain.json.digest);
    // The digest of one is not an approval of the other.
    const { POST } = await import('../../pages/api/v1/sites/[siteId]/transfer');
    const wrong = await call(POST, 'POST', `https://portal.test/api/v1/sites/${SITE}/transfer`, 'owner', SOURCE, { siteId: SITE }, { target_organization_id: TARGET, submissions: 'follow', move_domain: true, confirm_digest: plain.json.digest });
    expect(wrong).toMatchObject({ status: 409, json: { code: 'site_transfer_digest_stale' } });
  });

  it('refuses a site without a domain of its own', async () => {
    await prepare({ site: { domain: null, domain_status: null } });
    expect((await inventory()).json.blockers.map((item: any) => item.code)).toContain('custom_domain_required');
  });

  it('shows the receiver what moving into a Hosting Group needs before it accepts, and refuses an acceptance that cannot work', async () => {
    const w = await prepare();
    w.receiptAvailable = false;
    const created = await propose();
    const id = created.json.transfer.id;
    const check = await status(id, 'tadmin', TARGET, '?hosting_group_id=default');
    expect(check.json).toMatchObject({ next_action: 'resolve_blockers', check: { ready: false, mode: 'zone_moves' } });
    // The sender's people do not read the receiver's accounts.
    expect((await status(id, 'admin', SOURCE, '?hosting_group_id=default')).status).toBe(403);
    expect(await action(id, 'accept', 'tadmin', TARGET, { confirm_digest: created.json.transfer.digest })).toMatchObject({ status: 400, json: { code: 'hosting_group_required' } });
    const refused = await action(id, 'accept', 'tadmin', TARGET, { confirm_digest: created.json.transfer.digest, hosting_group_id: 'default' });
    expect(refused).toMatchObject({ status: 409, json: { code: 'site_transfer_domain_blocked' } });
    expect(refused.json.details.blockers.map((item: any) => item.code)).toEqual(['artifact_unavailable']);
    expect((await stored(id)).status).toBe('pending');
    expect((await sourceSite())!.hosting_migration ?? null).toBeNull();
    // Nothing was reserved in the receiver either.
    expect(await (await store()).getDoc(siteTransferPaths.hold(TARGET, SITE))).toBeNull();
  });

  it('refuses what would break images, a host the receiver already uses, and one shared account', async () => {
    const w = await prepare();
    const s = await store();
    const { siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
    const { connectionPath } = await import('../../lib/publishing/connections');
    const { checkDomainMove } = await import('../../lib/site-transfer/domain-move');
    const created = await propose();
    const transfer = await stored(created.json.transfer.id);
    const codes = async () => (await checkDomainMove(transfer, SITE, 'default')).blockers.map(item => item.code);
    expect(await codes()).toEqual([]);
    const hosts = { website_host: 'example.com', media_host: 'media.example.com', media_path_prefix: '' };
    const live = (await s.getDoc<any>(siteDomainConfigPath(SOURCE, SITE)))!;
    await s.updateDoc(siteDomainConfigPath(SOURCE, SITE), { active: hosts, published: { ...live.published, hosts } });
    expect(await codes()).toEqual(['media_host_zone_moves']);
    await s.updateDoc(siteDomainConfigPath(SOURCE, SITE), { active: live.active, published: live.published });
    await s.setDoc(paths.site(TARGET, 'other'), { name: 'Other', created_at: '2026-01-01' });
    await s.setDoc(siteDomainConfigPath(TARGET, 'other'), { revision: 'x', desired: { website_host: 'www.example.com', media_host: null, media_path_prefix: '' }, active: null, media_aliases: [], dns_mode: 'automatic', state: 'declared' });
    expect(await codes()).toEqual([]);
    await s.updateDoc(siteDomainConfigPath(TARGET, 'other'), { desired: { website_host: 'example.com', media_host: null, media_path_prefix: '' } });
    expect(await codes()).toEqual(['domain_host_in_use']);
    await s.deleteDoc(siteDomainConfigPath(TARGET, 'other'));
    await s.updateDoc(connectionPath(TARGET, 'cloudflare'), { cloudflare: { account_id: A, account_name: 'Shared' } });
    fake.state.B = A;
    expect(await codes()).toContain('same_hosting_account');
    expect(w.calls.filter(item => !item.startsWith('GET'))).toEqual([]);
  });

  it('expires like any proposal: an acceptance after 14 days moves nothing', async () => {
    const w = await prepare();
    const created = await propose();
    await (await store()).updateDoc(siteTransferPaths.transfer(created.json.transfer.id), { expires_at: new Date(Date.now() - 1000).toISOString() });
    expect(await action(created.json.transfer.id, 'accept', 'towner', TARGET, { confirm_digest: created.json.transfer.digest, hosting_group_id: 'default' })).toMatchObject({ status: 409, json: { code: 'site_transfer_expired' } });
    expect(w.calls.filter(item => !item.startsWith('GET'))).toEqual([]);
  });

  it('lets one person who runs both Organizations approve once, with the same digest', async () => {
    await prepare();
    // The sender's owner alone cannot accept for the receiver, and nothing is proposed by trying.
    expect(await propose('owner', { accept: true, hosting_group_id: 'default' })).toMatchObject({ status: 403, json: { code: 'site_transfer_permission' } });
    // A choice that cannot be accepted closes its own proposal, so the next attempt is not blocked by it.
    expect(await propose('both', { accept: true })).toMatchObject({ status: 400, json: { code: 'hosting_group_required' } });
    const reply = await propose('both', { accept: true, hosting_group_id: 'default' });
    expect(reply).toMatchObject({ status: 201, json: { status: 'executing', step: 'move_domain' } });
    const transfer = await stored(reply.json.transfer.id);
    expect(transfer).toMatchObject({ created_by: { id: 'both' }, accepted_by: { id: 'both' }, digest: transfer.inventory.digest });
    const { listSiteTransfers } = await import('../../lib/site-transfer/service');
    expect((await listSiteTransfers(SOURCE)).map(item => item.status).sort()).toEqual(['cancelled', 'executing']);
  });

  it('is not started by a platform operator, who could not approve the live steps', async () => {
    await prepare();
    const { createSiteTransfer } = await import('../../lib/site-transfer/service');
    await expect(createSiteTransfer({ orgId: SOURCE, site: (await sourceSite()) as Site & { id: string }, actor: { kind: 'platform_admin', id: 'op', via: 'operator' }, operator: { operator_id: 'op', reason: 'x', evidence: { kind: 'both_parties_approval', reference: 'T-1' } },
      body: { target_organization_id: TARGET, submissions: 'follow', move_domain: true } })).rejects.toMatchObject({ code: 'site_transfer_domain_needs_owner' });
  });
});

describe('moving an apex domain and then the site', () => {
  it('serves from the sender until the receiver is proven, hands the site over, and removes the old deployment only after the receiver\'s own publication answers', async () => {
    const w = await prepare();
    const untouched = senderServes(w);
    const id = await accepted();
    // The copy is on the receiver's own generated project, claimed for it; the site is not frozen and stays editable.
    expect(w.projects.get(`${B}/${NEW}`)!.deployments).toHaveLength(1);
    const { cloudflareResourceRecord } = await import('../../lib/publishing/cloudflare-account-claims');
    expect(await cloudflareResourceRecord(B, 'pages_project', NEW)).toEqual({ org_id: TARGET, site_id: SITE });
    expect((await sourceSite())!.transfer ?? null).toBeNull();
    expect((await postForm('Grace')).status).toBe(200);
    expect(await names(SOURCE)).toEqual(['Ada', 'Grace']);

    let view = (await status(id)).json;
    expect(view).toMatchObject({ next_action: 'create_zone', decided_by: 'receiver_manager', you_decide: false });
    view = (await domain(id, 'tadmin', TARGET, { action: 'create_zone' })).json;
    expect(view).toMatchObject({ next_action: 'review_dns', you_decide: true });
    view = (await domain(id, 'tadmin', TARGET, { action: 'review_dns' })).json;
    const plan = view.migration.zone.plan;
    // www redirects by default: its record follows to the new project, and its rule is copied.
    expect(plan.items.find((item: any) => item.record.name === 'www.example.com')).toMatchObject({ action: 'switch', record: { content: `${NEW}.pages.dev` } });
    view = (await domain(id, 'tadmin', TARGET, { action: 'apply_dns', plan_digest: plan.digest, acknowledge_manual_items: true })).json;
    expect(w.rulesets['zone-b/http_request_dynamic_redirect'].rules.map(rule => rule.ref)).toEqual(['typeroll_previous_t_1']);
    expect(view).toMatchObject({ next_action: 'approve', decided_by: 'sender_owner', you_decide: false });
    expect(view.migration.activation_gap.map((item: any) => [item.code, item.hosts])).toEqual([['validate_pages_domain', ['example.com']], ['edge_certificate', ['www.example.com']]]);

    // The live steps are the sender's owner's, each with its confirmation; nothing of the sender's changed so far.
    expect(await domain(id, 'tadmin', TARGET, { action: 'approve', confirm_live_domains: true, accept_activation_gap: true })).toMatchObject({ status: 403 });
    expect(await domain(id, 'admin', SOURCE, { action: 'approve', confirm_live_domains: true, accept_activation_gap: true })).toMatchObject({ status: 403 });
    expect(await domain(id, 'owner', SOURCE, { action: 'approve', accept_activation_gap: true })).toMatchObject({ status: 409, json: { code: 'live_domain_confirmation_required' } });
    expect(await domain(id, 'owner', SOURCE, { action: 'approve', confirm_live_domains: true })).toMatchObject({ status: 409, json: { code: 'activation_gap_acceptance_required' } });
    view = (await domain(id, 'owner', SOURCE, { action: 'approve', confirm_live_domains: true, accept_activation_gap: true })).json;
    expect(view).toMatchObject({ next_action: 'expect_activation', decided_by: 'either_manager' });
    expect(senderServes(w)).toEqual(untouched);
    expect(await handOver(id)).toMatchObject({ status: 409, json: { code: 'hosting_migration_state' } });

    activate(w);
    await domain(id, 'tadmin', TARGET, { action: 'expect_activation' });
    expect((await drain(id)).state).toBe('proven');
    view = (await status(id)).json;
    expect(view).toMatchObject({ next_action: 'hand_over', decided_by: 'sender_owner', you_decide: true, rollback_available: true });
    // Proven, not assigned: the site is still the sender's, publishing waits, and its publication is unchanged.
    expect((await sourceSite())!.hosting_group_id ?? null).toBeNull();
    const { holdsPublishing } = await import('../../lib/publishing/hosting-migration-guard');
    expect(holdsPublishing((await sourceSite())!.hosting_migration)).toBe(true);
    expect(await (await store()).getDoc(paths.site(TARGET, SITE))).toBeNull();

    expect(await domain(id, 'owner', SOURCE, { action: 'hand_over' })).toMatchObject({ status: 409, json: { code: 'live_domain_confirmation_required' } });
    expect((await domain(id, 'tadmin', TARGET, { action: 'hand_over', confirm_live_domains: true })).status).toBe(403);
    const handed = await handOver(id);
    expect([200, 202]).toContain(handed.status);
    expect((await finish(id)).body.status).toBe('completed');

    const s = await store();
    const { siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
    expect(await sourceSite()).toBeNull();
    expect(await names(TARGET)).toEqual(['Ada', 'Grace']);
    expect(await s.getDoc<any>(paths.site(TARGET, SITE))).toMatchObject({ domain: 'example.com', domain_status: 'live', hosting_group_id: 'default', transfer: null });
    expect(await s.getDoc<any>(siteDomainConfigPath(TARGET, SITE))).toMatchObject({ state: 'live', dns_mode: 'automatic', active: { website_host: 'example.com' } });
    expect((await s.getDoc<any>(`${paths.org(TARGET)}/domain_host_claims/example.com`)).holders).toEqual([expect.objectContaining({ site_id: SITE, confirmed: true })]);
    // The next publication of the receiver reaches the live domain, so it asks for that approval.
    const { publicationTargets } = await import('../../lib/publishing/publication-targets');
    expect(await publicationTargets(TARGET, SITE)).toMatchObject({ production: true, live_domains: ['https://example.com'] });

    // Cleanup: nothing that served goes while the address answers with the copied publication, whatever the receiver recorded.
    const { runSiteTransferUpkeep, siteTransferCleanupRuntime } = await import('../../lib/site-transfer/upkeep');
    const { observeWebsiteHost } = await import('../../lib/publishing/serving-host');
    vi.spyOn(siteTransferCleanupRuntime, 'serving').mockImplementation((host, publication) => observeWebsiteHost(host, publication, worldRuntime(w).servingFetch));
    const now = Date.now(), at = new Date(now + 60_000).toISOString();
    const kept = { ...untouched };
    await runSiteTransferUpkeep(id, { now: now + 30_000 });
    expect(senderServes(w)).toEqual(kept);
    await s.setDoc(paths.deploy(TARGET, SITE, 'd1'), { status: 'succeeded', environment: 'production', started_at: at, finished_at: at });
    await s.setDoc(`${paths.site(TARGET, SITE)}/publishing_targets/main`, { last_publication: { publication_id: 'pub-2' } });
    let transfer = await runSiteTransferUpkeep(id, { now: now + 120_000 });
    expect(transfer.cleanup!.serving_released ?? null).toBeNull();
    expect(senderServes(w)).toEqual(kept);
    // Now the address answers with the receiver's own publication: the old project gives the host up first…
    w.served = 'pub-2';
    transfer = await runSiteTransferUpkeep(id, { now: now + 180_000 });
    expect(transfer.cleanup!.serving_released).toMatchObject({ reason: 'target_serves' });
    expect(w.projects.has(`${A}/${OLD}`)).toBe(true);
    expect(senderServes(w).domains).toEqual([]);
    // …gets it back when the address then fails…
    w.served = PUBLICATION;
    transfer = await runSiteTransferUpkeep(id, { now: now + 600_000 });
    expect(senderServes(w)).toMatchObject({ project: true, domains: ['example.com'] });
    expect(transfer.cleanup!.items.find(item => item.kind === 'pages_project')).toMatchObject({ status: 'pending', message: expect.stringContaining('attached to it again') });
    // …and goes when it is proven again without it.
    w.served = 'pub-2';
    await runSiteTransferUpkeep(id, { now: now + 1_200_000 });
    transfer = await runSiteTransferUpkeep(id, { now: now + 1_800_000 });
    expect(w.projects.has(`${A}/${OLD}`)).toBe(false);
    expect(transfer.cleanup!.items.find(item => item.kind === 'pages_project')!.status).toBe('removed');
    expect(w.projects.has(`${B}/${NEW}`)).toBe(true);
    expect(await events(id)).toEqual(expect.arrayContaining(['domain_step', 'verified', 'completed', 'serving_released']));
  }, 30_000);

  it('asks again when the list of what waits for activation grew since it was shown', async () => {
    const w = await prepare();
    const id = await accepted();
    await domain(id, 'towner', TARGET, { action: 'create_zone' });
    const plan = (await domain(id, 'towner', TARGET, { action: 'review_dns' })).json.migration.zone.plan;
    await domain(id, 'towner', TARGET, { action: 'apply_dns', plan_digest: plan.digest, acknowledge_manual_items: true });
    w.refuse = new RegExp(`POST-DOMAIN ${NEW}`);
    const refused = await domain(id, 'owner', SOURCE, { action: 'approve', confirm_live_domains: true, accept_activation_gap: true });
    expect(refused).toMatchObject({ status: 409, json: { code: 'activation_gap_acceptance_required', details: { after_activation: ['attach_pages_domain'] } } });
    expect((await status(id)).json.migration).toMatchObject({ state: 'ready' });
    expect((await domain(id, 'owner', SOURCE, { action: 'approve', confirm_live_domains: true, accept_activation_gap: true })).json.migration.state).toBe('armed');
  });

  it('waits up to a day for the certificate of a redirect host while the website is served', async () => {
    const w = await prepare();
    const redirect = w.hosts['www.example.com'];
    const id = await armed();
    activate(w);
    w.hosts['www.example.com'] = () => { throw new Error('certificate'); };
    await domain(id, 'owner', SOURCE, { action: 'expect_activation' });
    const { setHostingMigrationRuntime } = await import('../../lib/publishing/hosting-migration');
    let now = Date.now();
    setHostingMigrationRuntime({ ...worldRuntime(w), now: () => now });
    now += 60_000; await drain(id, now);
    now += 60 * 60_000;
    const waiting = await drain(id, now, 2);
    expect(waiting).toMatchObject({ state: 'validating', error: { code: 'edge_certificate_pending' } });
    w.hosts['www.example.com'] = redirect;
    now += 60 * 60_000;
    expect((await drain(id, now)).state).toBe('proven');
  });

  it('stops with attention when the receiver is not proven to serve, never hands over, and says what a way back needs', async () => {
    const w = await prepare();
    w.registrations[A] = { 'example.com': { status: 'active', created_at: '2020-01-01T00:00:00Z' } };
    const id = await armed();
    expect((await status(id)).json.next_step).toContain('move the domain between Cloudflare accounts');
    activate(w);
    w.serving = 'down';
    await domain(id, 'owner', SOURCE, { action: 'expect_activation' });
    const { setHostingMigrationRuntime } = await import('../../lib/publishing/hosting-migration');
    let now = Date.now();
    setHostingMigrationRuntime({ ...worldRuntime(w), now: () => now });
    now += 60_000; await drain(id, now);
    now += 60 * 60_000;
    const stopped = await drain(id, now);
    expect(stopped).toMatchObject({ state: 'attention', error: { code: 'zone_activation_unproven' } });
    expect((await handOver(id)).status).toBe(409);
    expect(await action(id, 'cancel', 'owner', SOURCE)).toMatchObject({ status: 409, json: { code: 'site_transfer_domain_moved' } });
    // The refused cancellation is not left standing.
    expect((await stored(id)).cancel_requested ?? null).toBeNull();
    const back = await domain(id, 'owner', SOURCE, { action: 'rollback', confirm_live_domains: true });
    expect(back).toMatchObject({ status: 409, json: { code: 'zone_move_back_required' } });
    expect(back.json.error).toContain('30 days');
    // The zone is back in the old account: the rollback completes, and the transfer can be cancelled with the site intact.
    w.publicNs['example.com'] = NS_A;
    w.zones.find(zone => zone.account === A)!.status = 'active';
    w.zones.find(zone => zone.account === B)!.status = 'moved';
    expect((await domain(id, 'owner', SOURCE, { action: 'rollback', confirm_live_domains: true })).json.migration.state).toBe('ready');
    expect((await action(id, 'cancel', 'owner', SOURCE)).json.status).toBe('cancelled');
    expect(w.projects.has(`${B}/${NEW}`)).toBe(false);
    expect((await sourceSite())!.hosting_migration!.state).toBe('cancelled');
    expect(await names(SOURCE)).toEqual(['Ada']);
  });

  it('keeps the old deployment serving when the zone never becomes active, says so, and can be cancelled', async () => {
    const w = await prepare();
    const untouched = senderServes(w);
    const id = await armed();
    await domain(id, 'tadmin', TARGET, { action: 'expect_activation' });
    const { setHostingMigrationRuntime } = await import('../../lib/publishing/hosting-migration');
    let now = Date.now();
    setHostingMigrationRuntime({ ...worldRuntime(w), now: () => now });
    for (let hour = 0; hour < 27; hour++) { now += 60 * 60_000; await drain(id, now, 3); }
    const view = (await status(id)).json;
    expect(view).toMatchObject({ next_action: 'check_activation', migration: { state: 'armed' } });
    expect(view.next_step).toContain('is not active in the target account yet');
    expect(view.next_step).toContain(NS_B.join(', '));
    expect(senderServes(w)).toEqual(untouched);
    expect((await action(id, 'cancel', 'tadmin', TARGET)).json.status).toBe('cancelled');
    expect(senderServes(w)).toEqual(untouched);
    expect(await (await store()).getDoc(siteTransferPaths.hold(TARGET, SITE))).toBeNull();
    // The sender can propose again.
    expect((await inventory()).json.blockers).toEqual([]);
  });

  it('shows when Cloudflare deletes a pending zone that is not activated', async () => {
    const w = await prepare();
    const created = new Date(Date.now() - 11 * DAY).toISOString();
    w.zones.push({ id: 'zone-b', name: 'example.com', status: 'pending', account: B, name_servers: NS_B, created_on: created, plan: { legacy_id: 'free' } });
    w.records['zone-b'] = [];
    const id = await accepted();
    const view = (await domain(id, 'tadmin', TARGET, { action: 'create_zone' })).json;
    expect(view.pending_zone_expires_at).toBe(new Date(Date.parse(created) + 28 * DAY).toISOString());
  });
});

describe('the hand-over', () => {
  it('needs a proof taken now', async () => {
    const w = await prepare();
    const id = await proven(w);
    w.serving = 'down';
    expect(await handOver(id)).toMatchObject({ status: 409, json: { code: 'who_serves_unproven' } });
    expect((await stored(id)).domain!.hand_over ?? null).toBeNull();
    expect((await sourceSite())!.transfer ?? null).toBeNull();
  });

  it('stops when the inventory changed, until the receiver confirms the new one', async () => {
    const w = await prepare();
    const id = await proven(w);
    await (await store()).setDoc(paths.siteMember(SOURCE, SITE, 'person'), { user_id: 'person', site_id: SITE, owner_org_id: SOURCE, email: 'person@example.test', role: 'editor', capabilities: [], added_at: '2026-01-01', added_by: 'owner' });
    const refused = await handOver(id);
    expect(refused).toMatchObject({ status: 409, json: { code: 'site_transfer_inventory_changed' } });
    const view = (await status(id, 'tadmin', TARGET)).json;
    expect(view).toMatchObject({ next_action: 'confirm_inventory', decided_by: 'receiver_manager', you_decide: true });
    expect(view.current_inventory.members.map((item: any) => item.email)).toEqual(['person@example.test']);
    // The sender cannot confirm for the receiver, and only the digest shown is accepted.
    expect((await domain(id, 'owner', SOURCE, { action: 'confirm_inventory', confirm_digest: view.current_inventory.digest })).status).toBe(403);
    expect(await domain(id, 'tadmin', TARGET, { action: 'confirm_inventory', confirm_digest: view.transfer.digest })).toMatchObject({ status: 409, json: { code: 'site_transfer_digest_stale' } });
    expect((await domain(id, 'tadmin', TARGET, { action: 'confirm_inventory', confirm_digest: view.current_inventory.digest })).json.next_action).toBe('hand_over');
    expect([200, 202]).toContain((await handOver(id)).status);
    expect((await finish(id)).body.status).toBe('completed');
  });

  it('returns the content to the sender when it is cancelled before access is revoked, keeps the domain served, and can be done again', async () => {
    const w = await prepare();
    const id = await proven(w);
    const { runSiteTransfer } = await import('../../lib/site-transfer/execute');
    // The backup is verified and the content copied when the comparison stops.
    const spy = vi.spyOn(await import('../../lib/site-transfer/verify'), 'verifySlice');
    spy.mockRejectedValueOnce(new (await import('../../lib/site-transfer/core')).SiteTransferError('storage is away', 503, 'storage_unavailable'));
    expect((await handOver(id)).status).toBe(503);
    expect((await sourceSite())!.transfer?.id).toBe(id);
    expect(await (await store()).getDoc(paths.page(TARGET, SITE, 'page-1'))).not.toBeNull();
    const first = (await stored(id)).backup!;
    expect(first.status).toBe('verified');
    const answer = await action(id, 'cancel', 'tadmin', TARGET);
    expect(answer.json).toMatchObject({ status: 'executing', step: 'move_domain' });
    let transfer = await stored(id);
    expect(transfer).toMatchObject({ status: 'executing', domain: { hand_over: null } });
    expect(transfer.cancel_requested ?? null).toBeNull();
    expect((await sourceSite())!.transfer ?? null).toBeNull();
    expect(await (await store()).getDoc(paths.site(TARGET, SITE))).toBeNull();
    // The site id stays reserved for the next hand-over.
    expect(await (await store()).getDoc<any>(siteTransferPaths.hold(TARGET, SITE))).toMatchObject({ kind: 'incoming', transfer_id: id });
    expect((await status(id)).json).toMatchObject({ next_action: 'hand_over', migration: { state: 'proven' }, rollback_available: true });
    expect(await events(id)).toContain('hand_over_cancelled');
    // Content written meanwhile is in the next backup and arrives.
    await (await store()).setDoc(paths.page(SOURCE, SITE, 'late'), { title: 'Late', slug: 'late' });
    await handOver(id);
    expect((await finish(id)).body.status).toBe('completed');
    transfer = await stored(id);
    expect(transfer.backup).toMatchObject({ status: 'verified', attempt: first.attempt + 1, documents: first.documents + 1 });
    expect(await (await store()).getDoc(paths.page(TARGET, SITE, 'late'))).not.toBeNull();
    expect((await runSiteTransfer(id)).body.status).toBe('completed');
  });

  it('stops without freezing the site when the domain was rolled back in the same moment, and can be cancelled', async () => {
    const w = await prepare();
    const id = await proven(w);
    const domainMove = await import('../../lib/publishing/hosting-migration');
    // The rollback read the transfer before the hand-over was saved, and finished first.
    w.publicNs['example.com'] = NS_A;
    w.zones.find(zone => zone.account === A)!.status = 'active';
    w.zones.find(zone => zone.account === B)!.status = 'moved';
    await domainMove.hostingMigrationAction(SOURCE, SITE, { action: 'rollback', confirm_live_domains: true }, { transfer: id });
    const s = await store();
    await s.updateDoc(siteTransferPaths.transfer(id), { domain: { ...(await stored(id)).domain, hand_over: { at: new Date().toISOString(), actor: { kind: 'org_member', id: 'owner', via: 'api' } } } });
    expect(await action(id, 'continue', 'owner', SOURCE)).toMatchObject({ status: 409, json: { code: 'hosting_migration_state' } });
    expect((await sourceSite())!.transfer ?? null).toBeNull();
    expect((await action(id, 'cancel', 'owner', SOURCE)).json).toMatchObject({ status: 'executing', step: 'move_domain' });
    expect((await action(id, 'cancel', 'owner', SOURCE)).json.status).toBe('cancelled');
    expect((await sourceSite())!.hosting_migration!.state).toBe('cancelled');
  });

  it('goes on by itself when the run stopped right after the approval', async () => {
    const w = await prepare();
    const id = await proven(w);
    const execute = await import('../../lib/site-transfer/execute');
    const run = vi.spyOn(execute, 'runSiteTransfer').mockRejectedValueOnce(new Error('isolate evicted'));
    await expect(handOver(id)).rejects.toThrow('isolate evicted');
    run.mockRestore();
    expect((await stored(id)).domain!.hand_over).toMatchObject({ actor: { id: 'owner' } });
    // A second approval is refused, and the scheduled run is there.
    expect((await handOver(id)).status).toBe(409);
    const { workPath } = await import('../../lib/scheduling/index');
    const { executeScheduledWork } = await import('../../lib/scheduling/worker');
    const path = workPath(siteTransferPaths.run(SOURCE, id), 'site_transfer_run');
    for (let i = 0; i < 60 && (await stored(id)).status === 'executing'; i++) {
      const work = await (await store()).getDoc<any>(path);
      expect(work.due_at).toBeLessThan(Number.MAX_SAFE_INTEGER);
      await executeScheduledWork(path.split('/').pop()!, undefined, new Date(work.due_at));
    }
    expect((await stored(id)).status).toBe('completed');
  });
});

describe('interruptions and other doors', () => {
  it('freezes a site only for the transfer that owns its migration, and only once the hand-over was approved', async () => {
    const { migrationBlocksTransfer } = await import('../../lib/publishing/hosting-migration-guard');
    const marker = (state: string, id = 't1') => ({ id, state, updated_at: '' });
    for (const state of ['copying', 'ready', 'armed', 'switching', 'validating', 'proven', 'attention', 'failed']) expect(migrationBlocksTransfer(marker(state), 't1'), state).toBe(true);
    expect(migrationBlocksTransfer(marker('handing_over'), 't1')).toBe(false);
    expect(migrationBlocksTransfer(marker('handing_over', 'other'), 't1')).toBe(true);
    expect(migrationBlocksTransfer(marker('cancelled'), 't1')).toBe(false);
    expect(migrationBlocksTransfer(null, 't1')).toBe(false);
  });

  it('finds itself again when the start stopped between the site marker and the migration record', async () => {
    const w = await prepare();
    const created = await propose();
    const id = created.json.transfer.id;
    const s = await store();
    const original = s.setDoc.bind(s);
    const broken = vi.spyOn(s, 'setDoc').mockImplementation((async (path: string, value: never) => {
      if (path.includes('/hosting_migrations/')) throw new Error('store unavailable');
      return original(path, value);
    }) as never);
    await expect(action(id, 'accept', 'tadmin', TARGET, { confirm_digest: created.json.transfer.digest, hosting_group_id: 'default' })).rejects.toThrow('store unavailable');
    broken.mockRestore();
    expect((await sourceSite())!.hosting_migration).toMatchObject({ id, state: 'copying' });
    expect((await status(id)).json.migration.state).toBe('copying');
    expect((await drain(id)).state).toBe('ready');
    expect([...w.projects.keys()].filter(key => key.startsWith(B))).toEqual([`${B}/${NEW}`]);
  });

  it('leaves the marker of a start that never completed out of the way when the transfer is cancelled', async () => {
    await prepare();
    const created = await propose();
    const id = created.json.transfer.id;
    const s = await store();
    const original = s.setDoc.bind(s);
    vi.spyOn(s, 'setDoc').mockImplementation((async (path: string, value: never) => {
      if (path.includes('/hosting_migrations/')) throw new Error('store unavailable');
      return original(path, value);
    }) as never);
    await expect(action(id, 'accept', 'tadmin', TARGET, { confirm_digest: created.json.transfer.digest, hosting_group_id: 'default' })).rejects.toThrow();
    expect((await action(id, 'cancel', 'owner', SOURCE)).json.status).toBe('cancelled');
    expect((await sourceSite())!.hosting_migration ?? null).toBeNull();
  });

  it('is not steered through the hosting migration of one Organization, and not visible to a third one', async () => {
    await prepare();
    const id = await accepted();
    const { hostingMigrationAction } = await import('../../lib/publishing/hosting-migration');
    for (const name of ['create_zone', 'approve', 'cancel', 'finish', 'cleanup', 'rollback']) {
      await expect(hostingMigrationAction(SOURCE, SITE, { action: name, confirm_live_domains: true, accept_activation_gap: true })).rejects.toMatchObject({ code: 'site_transfer_move' });
    }
    expect((await hostingMigrationAction(SOURCE, SITE, { action: 'check' }) as any).migration.transfer_id).toBe(id);
    const s = await store();
    await s.setDoc(paths.org('third-org'), { name: 'Third' });
    await s.setDoc(`${paths.members('third-org')}/stranger`, { role: 'owner', email: 'stranger@third.test' });
    expect((await status(id, 'stranger', 'third-org')).status).toBe(404);
    expect((await status(id, 'teditor', TARGET)).status).toBe(403);
    expect(await domain(id, 'owner', SOURCE, { action: 'cancel' })).toMatchObject({ status: 400, json: { code: 'invalid_domain_move_action' } });
  });

  it('refuses domain steps on a transfer that leaves the domain behind', async () => {
    await prepare();
    const read = await inventory('owner', { move_domain: 'false' });
    const { POST } = await import('../../pages/api/v1/sites/[siteId]/transfer');
    const created = await call(POST, 'POST', `https://portal.test/api/v1/sites/${SITE}/transfer`, 'owner', SOURCE, { siteId: SITE }, read.json.confirm.body);
    expect(await status(created.json.transfer.id)).toMatchObject({ status: 409, json: { code: 'site_transfer_without_domain' } });
  });
});

describe('a subdomain', () => {
  it('moves by one record in the sender\'s zone, without a zone of the receiver, and leaves DNS external', async () => {
    const w = await prepare({ apex: false });
    const id = await accepted();
    let view = (await status(id)).json;
    expect(view).toMatchObject({ next_action: 'approve', decided_by: 'sender_owner', migration: { mode: 'dns_switch', zone: null } });
    expect(await domain(id, 'owner', SOURCE, { action: 'approve', confirm_live_domains: true })).toMatchObject({ status: 409, json: { code: 'validation_window_acceptance_required' } });
    view = (await domain(id, 'owner', SOURCE, { action: 'approve', confirm_live_domains: true, accept_validation_window: true })).json;
    expect(w.records['zone-a'].find(record => record.id === 'r-web')!.content).toBe(`${NEW}.pages.dev`);
    expect((await drain(id)).state).toBe('proven');
    expect(w.zones.filter(zone => zone.account === B)).toEqual([]);
    await handOver(id);
    expect((await finish(id)).body.status).toBe('completed');
    const { siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
    expect(await (await store()).getDoc<any>(siteDomainConfigPath(TARGET, SITE))).toMatchObject({ dns_mode: 'external', active_dns_mode: 'external', active: { website_host: 'www.example.com' } });
    expect((await stored(id)).execution!.notes.join(' ')).toContain('external DNS');
  });

  it('puts the record back by itself when the switch is not proven in time, and back on request once proven', async () => {
    const w = await prepare({ apex: false });
    const id = await accepted();
    w.serving = 'down';
    await domain(id, 'owner', SOURCE, { action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    const { setHostingMigrationRuntime } = await import('../../lib/publishing/hosting-migration');
    let now = Date.now() + 20 * 60_000;
    setHostingMigrationRuntime({ ...worldRuntime(w), now: () => now });
    expect(await drain(id, now)).toMatchObject({ state: 'ready', error: { code: 'validation_timeout' } });
    expect(w.records['zone-a'].find(record => record.id === 'r-web')!.content).toBe(`${OLD}.pages.dev`);
    w.serving = 'ok';
    now += 60_000;
    await domain(id, 'owner', SOURCE, { action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    expect((await drain(id, now)).state).toBe('proven');
    expect((await domain(id, 'owner', SOURCE, { action: 'rollback' })).json.code).toBe('live_domain_confirmation_required');
    expect((await domain(id, 'owner', SOURCE, { action: 'rollback', confirm_live_domains: true })).json.migration.state).toBe('ready');
    expect(w.records['zone-a'].find(record => record.id === 'r-web')!.content).toBe(`${OLD}.pages.dev`);
    expect(w.projects.get(`${B}/${NEW}`)!.domains.size).toBe(0);
  });

  it('uses the receiver\'s own zone when the record is there already', async () => {
    const w = await prepare({ apex: false, config: { dns_mode: 'external', active_dns_mode: 'external' } });
    Object.assign(w.zones.find(zone => zone.id === 'zone-a')!, { account: B });
    const id = await accepted();
    await domain(id, 'owner', SOURCE, { action: 'approve', confirm_live_domains: true, accept_validation_window: true });
    expect((await drain(id)).state).toBe('proven');
    await handOver(id);
    expect((await finish(id)).body.status).toBe('completed');
    expect((await stored(id)).domain!.result).toMatchObject({ mode: 'dns_switch', dns_mode: 'automatic', zone_name: 'example.com' });
  });
});
