// Site transfer between Organizations (lib/site-transfer, the /api/v1 routes
// and the operator API). These pin who decides, that both parties confirm
// one inventory, the fail-closed refusals, that execution is bounded,
// resumable and complete on the fixture and the sharded store, and that
// already published pages keep working through the forwarding hold.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import fs from 'node:fs';
import path from 'node:path';
import { MAIN_VERSION_ID, SITE_TRANSFER_STEPS as SITE_STEPS, paths, siteTransferPaths } from '@typeroll/shared';
import type { Site, SiteShare } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const SOURCE = 'source-org';
const TARGET = 'target-org';
const SITE = 'shop';

async function store() { return (await import('../../lib/datastore')).getStore(); }

async function seed() {
  const s = await store();
  await s.setDoc(paths.org(SOURCE), { name: 'Source agency' });
  await s.setDoc(paths.org(TARGET), { name: 'Customer AB' });
  await s.setDoc(`${paths.members(SOURCE)}/owner`, { role: 'owner', email: 'owner@source.test' });
  await s.setDoc(`${paths.members(SOURCE)}/admin`, { role: 'admin', email: 'admin@source.test' });
  await s.setDoc(`${paths.members(TARGET)}/towner`, { role: 'owner', email: 'owner@target.test' });
  await s.setDoc(`${paths.members(TARGET)}/tadmin`, { role: 'admin', email: 'admin@target.test' });
  await s.setDoc(`${paths.members(TARGET)}/teditor`, { role: 'editor', email: 'editor@target.test' });
  await s.setDoc(paths.site(SOURCE, SITE), { name: 'Shop', created_at: '2026-01-01T00:00:00Z', hosting_adapter: 'cloudflare', domain: 'shop.example.test' });
  await s.setDoc(paths.version(SOURCE, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: '2026-01-01' });
  for (let i = 0; i < 12; i++) await s.setDoc(paths.page(SOURCE, SITE, `page-${i}`), { title: `Page ${i}`, slug: `p${i}`, owner_org_id: SOURCE, site_id: SITE });
  await s.setDoc(paths.partial(SOURCE, SITE, 'header'), { name: 'Header' });
  await s.setDoc(`${paths.forms(SOURCE, SITE)}/contact`, {
    name: 'Contact', actions: [], created_at: '2026-01-01T00:00:00Z',
    steps: [{ id: 'main', blocks: [{ id: 'n', type: 'form/text', data: { name: 'name', label: 'Name' } }] }],
  });
  await s.setDoc(`${paths.submissions(SOURCE, SITE)}/sub-1`, { form_id: 'contact', status: 'complete', data: { name: 'Ada' }, created_at: '2026-02-01T00:00:00Z' });
  await s.setDoc(paths.extensionInstallation(SOURCE, SITE, 'inst-1'), { extension_id: 'acme-app', developer_org_id: 'acme', owner_org_id: SOURCE, site_id: SITE, status: 'enabled' });
  await s.setDoc(paths.siteMember(SOURCE, SITE, 'person'), {
    user_id: 'person', site_id: SITE, owner_org_id: SOURCE, email: 'person@example.test', role: 'editor', capabilities: [], added_at: '2026-01-01', added_by: 'owner',
  });
}

async function tokens() {
  const { createApiKey, createPersonalConnection } = await import('../../lib/api-keys');
  return {
    owner: (await createPersonalConnection('owner', 'Owner agent')).token,
    admin: (await createPersonalConnection('admin', 'Admin agent')).token,
    towner: (await createPersonalConnection('towner', 'Target owner')).token,
    tadmin: (await createPersonalConnection('tadmin', 'Target admin')).token,
    teditor: (await createPersonalConnection('teditor', 'Target editor')).token,
    orgKey: (await createApiKey({ orgId: SOURCE, siteId: null, name: 'org', createdBy: 'owner@source.test' })).token,
    targetOrgKey: (await createApiKey({ orgId: TARGET, siteId: null, name: 'org', createdBy: 'owner@target.test' })).token,
    siteKey: (await createApiKey({ orgId: SOURCE, siteId: SITE, name: 'site', createdBy: 'owner@source.test', createdByOrgId: SOURCE })).token,
  };
}

type Reply = { status: number; json: any; headers: Headers };

async function respond(response: Response): Promise<Reply> {
  return { status: response.status, json: await response.json().catch(() => null), headers: response.headers };
}

function request(method: string, url: string, token: string, org: string, body?: unknown) {
  return new Request(url, {
    method,
    headers: { authorization: `Bearer ${token}`, 'Typeroll-Organization': org, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function siteRoute(method: 'GET' | 'POST', token: string, options: { query?: Record<string, string>; body?: unknown; site?: string } = {}): Promise<Reply> {
  const handler = (await import('../../pages/api/v1/sites/[siteId]/transfer'))[method] as APIRoute;
  const site = options.site ?? SITE;
  const url = new URL(`https://portal.test/api/v1/sites/${site}/transfer`);
  for (const [key, value] of Object.entries(options.query ?? {})) url.searchParams.set(key, value);
  return respond(await handler({ request: request(method, url.toString(), token, SOURCE, options.body), params: { siteId: site }, url, cookies: { get: () => undefined }, locals: {} } as never) as Response);
}

async function action(name: string, token: string, transferId: string, body: unknown = {}, org = TARGET): Promise<Reply> {
  const { POST } = await import('../../pages/api/v1/organization/site-transfers/[transferId]/[action]');
  const url = `https://portal.test/api/v1/organization/site-transfers/${transferId}/${name}`;
  return respond(await POST({ request: request('POST', url, token, org, body), params: { transferId, action: name } } as never) as Response);
}

async function readTransfer(token: string, transferId: string, org = TARGET): Promise<Reply> {
  const { GET } = await import('../../pages/api/v1/organization/site-transfers/[transferId]');
  const url = `https://portal.test/api/v1/organization/site-transfers/${transferId}`;
  return respond(await GET({ request: request('GET', url, token, org), params: { transferId } } as never) as Response);
}

async function propose(token: string, submissions = 'follow'): Promise<Reply> {
  const inventory = await siteRoute('GET', token, { query: { target_organization_id: TARGET, submissions } });
  expect(inventory.status).toBe(200);
  expect(inventory.json.blockers).toEqual([]);
  return siteRoute('POST', token, { body: inventory.json.confirm.body });
}

/** Accept, then continue until the transfer has finished. */
async function acceptAndFinish(token: string, transferId: string, body: Record<string, unknown> = {}): Promise<Reply> {
  const view = await readTransfer(token, transferId);
  let reply = await action('accept', token, transferId, { confirm_digest: view.json.digest, ...body });
  for (let i = 0; i < 200 && reply.status === 202; i++) reply = await action('continue', token, transferId);
  return reply;
}

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  process.env.FORMS_HMAC_SECRET = 'f'.repeat(48);
});
afterEach(async () => {
  vi.restoreAllMocks();
  const { setRuntimeStore } = await import('../../lib/datastore');
  setRuntimeStore(null);
});

describe('who decides', () => {
  it('lets only an owner of the source propose, through a personal connection', async () => {
    await seed();
    const t = await tokens();
    for (const token of [t.admin, t.orgKey, t.siteKey]) {
      const read = await siteRoute('GET', token, { query: { target_organization_id: TARGET } });
      expect(read.status).toBe(403);
      expect(read.json.code).toBe('owner_authority_required');
    }
    const read = await siteRoute('GET', t.owner, { query: { target_organization_id: TARGET } });
    expect(read.status).toBe(200);
    expect(read.json.moves.map((item: { kind: string }) => item.kind)).toContain('content');
    expect(read.json.revoked.map((item: { kind: string }) => item.kind)).toContain('site_api_keys');
    expect(read.json.digest).toMatch(/^sha256:/);
  });

  it('lets only an owner or administrator of the target accept, and never the source', async () => {
    await seed();
    const t = await tokens();
    const created = await propose(t.owner);
    expect(created.status).toBe(201);
    const id = created.json.transfer.id;
    expect((await action('accept', t.teditor, id, { confirm_digest: created.json.transfer.digest })).status).toBe(403);
    const orgKey = await action('accept', t.targetOrgKey, id, { confirm_digest: created.json.transfer.digest });
    expect(orgKey.status).toBe(403);
    expect(orgKey.json.code).toBe('personal_connection_required');
    const source = await action('accept', t.owner, id, { confirm_digest: created.json.transfer.digest }, SOURCE);
    expect(source.status).toBe(404);
    expect((await (await store()).getDoc<Site>(paths.site(SOURCE, SITE)))?.transfer).toBeUndefined();
    // The service reads the live role itself, whatever the caller claims.
    const { acceptSiteTransfer } = await import('../../lib/site-transfer/service');
    await expect(acceptSiteTransfer({ transferId: id, orgId: TARGET, actor: { kind: 'org_member', id: 'teditor', role: 'owner', via: 'portal' }, body: { confirm_digest: created.json.transfer.digest } }))
      .rejects.toMatchObject({ status: 403 });
    const accepted = await acceptAndFinish(t.tadmin, id);
    expect(accepted.status).toBe(200);
    expect(accepted.json.status).toBe('completed');
  });
});

describe('fails closed before anything moves', () => {
  it('refuses a target that does not exist and the own Organization', async () => {
    await seed();
    const t = await tokens();
    // The inventory does not say whether the id names an Organization; proposing it does.
    const missing = await siteRoute('GET', t.owner, { query: { target_organization_id: 'nobody' } });
    expect(missing.json.blockers).toEqual([]);
    const self = await siteRoute('GET', t.owner, { query: { target_organization_id: SOURCE } });
    expect(self.json.blockers.map((b: { code: string }) => b.code)).toContain('same_organization');
    expect(self.json).toMatchObject({ target_organization_verified: true, target_organization_name: 'Source agency' });
    const forced = await siteRoute('POST', t.owner, { body: missing.json.confirm.body });
    expect(forced.status).toBe(409);
    expect(forced.json.code).toBe('site_transfer_blocked');
    expect((forced.json.details?.blockers ?? forced.json.blockers).map((b: { code: string }) => b.code)).toEqual(['target_not_found']);
    expect(await (await store()).listDocs('site_transfers')).toEqual([]);
  });

  it('answers the same for an Organization the owner is not in and for an id that names none', async () => {
    await seed();
    const t = await tokens();
    const foreign = await siteRoute('GET', t.owner, { query: { target_organization_id: TARGET } });
    const unknown = await siteRoute('GET', t.owner, { query: { target_organization_id: 'nobody' } });
    for (const [answer, id] of [[foreign, TARGET], [unknown, 'nobody']] as const) {
      expect(answer.status).toBe(200);
      expect(answer.json).toMatchObject({ status: 'ready', target_organization_id: id, target_organization_name: id, target_organization_verified: false, blockers: [] });
      expect(answer.json.message).toContain('checked when the transfer is proposed');
      expect(JSON.stringify(answer.json)).not.toContain('Customer AB');
    }
    // Apart from the id asked about, the two answers are the same.
    const neutral = (answer: Reply, id: string) => JSON.stringify({ ...answer.json, digest: null, confirm: null }).replaceAll(id, 'ID');
    expect(neutral(unknown, 'nobody')).toBe(neutral(foreign, TARGET));
    // The digest confirms the real proposal all the same.
    const proposed = await siteRoute('POST', t.owner, { body: foreign.json.confirm.body });
    expect(proposed.status).toBe(201);
  });

  it('shows the receiving Organization to a person who works in it', async () => {
    await seed();
    const s = await store();
    await s.setDoc(`${paths.members(TARGET)}/owner`, { role: 'editor', email: 'owner@source.test' });
    const t = await tokens();
    const inventory = await siteRoute('GET', t.owner, { query: { target_organization_id: TARGET } });
    expect(inventory.json).toMatchObject({ status: 'ready', target_organization_name: 'Customer AB', target_organization_verified: true });
    expect(inventory.json.message).not.toContain('checked when the transfer is proposed');
    // The same digest as a person outside it gets: the proposal is one and the same.
    await s.deleteDoc(`${paths.members(TARGET)}/owner`);
    const outside = await siteRoute('GET', t.owner, { query: { target_organization_id: TARGET } });
    expect(outside.json.target_organization_name).toBe(TARGET);
    expect(outside.json.digest).toBe(inventory.json.digest);
    // The platform operator, who reads every Organization, is told as before.
    const { readSiteTransferInventory } = await import('../../lib/site-transfer/service');
    const site = { ...(await s.getDoc<Site>(paths.site(SOURCE, SITE)))!, id: SITE };
    const operator = (id: string) => readSiteTransferInventory({ orgId: SOURCE, site, query: { target_organization_id: id }, confirmPath: '', viewer: 'operator' });
    expect(await operator(TARGET)).toMatchObject({ target_organization_name: 'Customer AB', target_organization_verified: true });
    expect((await operator('nobody')).blockers.map(blocker => blocker.code)).toEqual(['target_not_found']);
  });

  it('requires the digest of the current inventory to propose, and of the proposal to accept', async () => {
    await seed();
    const t = await tokens();
    const inventory = await siteRoute('GET', t.owner, { query: { target_organization_id: TARGET } });
    expect((await siteRoute('POST', t.owner, { body: { target_organization_id: TARGET, submissions: 'follow' } })).json.code).toBe('confirm_digest_required');
    const stale = await siteRoute('POST', t.owner, { body: { ...inventory.json.confirm.body, confirm_digest: 'sha256:other' } });
    expect(stale.status).toBe(409);
    expect(stale.json.code).toBe('site_transfer_digest_stale');
    // The submissions choice is part of what is confirmed.
    const otherChoice = await siteRoute('POST', t.owner, { body: { ...inventory.json.confirm.body, submissions: 'export_then_delete' } });
    expect(otherChoice.json.code).toBe('site_transfer_digest_stale');
    const created = await siteRoute('POST', t.owner, { body: inventory.json.confirm.body });
    expect(created.status).toBe(201);
    const again = await siteRoute('POST', t.owner, { body: inventory.json.confirm.body });
    expect(again.status).toBe(409);
    expect(again.json.code).toBe('site_transfer_blocked');
    const mismatch = await action('accept', t.towner, created.json.transfer.id, { confirm_digest: 'sha256:other' });
    expect(mismatch.status).toBe(409);
    expect(mismatch.json.code).toBe('site_transfer_digest_mismatch');
  });

  it('refuses to accept when the site changed since the proposal', async () => {
    await seed();
    const t = await tokens();
    const created = await propose(t.owner);
    const { createApiKey } = await import('../../lib/api-keys');
    await createApiKey({ orgId: SOURCE, siteId: SITE, name: 'late key', createdBy: 'owner@source.test', createdByOrgId: SOURCE });
    const view = await readTransfer(t.towner, created.json.transfer.id);
    expect(view.json.inventory_changed).toBe(true);
    const refused = await action('accept', t.towner, created.json.transfer.id, { confirm_digest: created.json.transfer.digest });
    expect(refused.status).toBe(409);
    expect(refused.json.code).toBe('site_transfer_inventory_changed');
    expect((await (await store()).getDoc<Site>(paths.site(SOURCE, SITE)))?.transfer).toBeUndefined();
  });

  it('requires a new id when the target has the site id, and suggests one', async () => {
    await seed();
    const t = await tokens();
    await (await store()).setDoc(paths.site(TARGET, SITE), { name: 'Their own shop', created_at: '2026-01-01T00:00:00Z' });
    const created = await propose(t.owner);
    const view = await readTransfer(t.towner, created.json.transfer.id);
    expect(view.json.requirements).toMatchObject({ site_id_available: false, suggested_site_id: 'shop-2' });
    const taken = await action('accept', t.towner, created.json.transfer.id, { confirm_digest: created.json.transfer.digest });
    expect(taken.status).toBe(409);
    expect(taken.json.code).toBe('site_id_taken');
    const done = await acceptAndFinish(t.towner, created.json.transfer.id, { new_site_id: 'shop-2' });
    expect(done.status).toBe(200);
    expect(await (await store()).getDoc(paths.site(TARGET, 'shop-2'))).toMatchObject({ name: 'Shop' });
    expect(await (await store()).getDoc(paths.site(TARGET, SITE))).toMatchObject({ name: 'Their own shop' });
  });

  it('expires a pending transfer after 14 days', async () => {
    await seed();
    const { createSiteTransfer, readSiteTransferInventory, acceptSiteTransfer } = await import('../../lib/site-transfer/service');
    const site = (await (await store()).getDoc<Site>(paths.site(SOURCE, SITE)))!;
    const actor = { kind: 'org_member' as const, id: 'owner', role: 'owner' as const, via: 'api' as const };
    const inventory = await readSiteTransferInventory({ orgId: SOURCE, site, query: { target_organization_id: TARGET }, confirmPath: '' });
    const created = await createSiteTransfer({ orgId: SOURCE, site, actor, body: { target_organization_id: TARGET, submissions: 'follow', confirm_digest: inventory.digest }, now: Date.now() - 15 * 86_400_000 });
    const transfer = created.body.transfer as { id: string; digest: string };
    const t = await tokens();
    expect((await readTransfer(t.towner, transfer.id)).json.status).toBe('expired');
    await expect(acceptSiteTransfer({ transferId: transfer.id, orgId: TARGET, actor: { kind: 'org_member', id: 'towner', role: 'owner', via: 'api' }, body: { confirm_digest: transfer.digest } }))
      .rejects.toMatchObject({ code: 'site_transfer_expired' });
    // The site can be proposed again.
    expect((await propose(t.owner)).status).toBe(201);
  });

  it('lets either party cancel or the target decline before execution, and nothing moves', async () => {
    await seed();
    const t = await tokens();
    const first = await propose(t.owner);
    expect((await action('cancel', t.owner, first.json.transfer.id, { reason: 'Wrong customer' }, SOURCE)).json.status).toBe('cancelled');
    expect((await action('accept', t.towner, first.json.transfer.id, { confirm_digest: first.json.transfer.digest })).json.code).toBe('site_transfer_cancelled');
    const second = await propose(t.owner);
    expect((await action('decline', t.tadmin, second.json.transfer.id)).json.status).toBe('declined');
    const third = await propose(t.owner);
    expect((await action('cancel', t.towner, third.json.transfer.id)).json.status).toBe('cancelled');
    const audit = (await readTransfer(t.owner, first.json.transfer.id, SOURCE)).json.audit.map((entry: { event: string }) => entry.event);
    expect(audit).toEqual(expect.arrayContaining(['created', 'cancelled']));
    expect(await (await store()).getDoc(paths.site(SOURCE, SITE))).toMatchObject({ name: 'Shop' });
    expect(await (await store()).getDoc(paths.site(TARGET, SITE))).toBeNull();
  });
});

describe('execution', () => {
  it('freezes the site and waits while a publication holds it', async () => {
    await seed();
    const t = await tokens();
    const s = await store();
    await s.setDoc(`${paths.site(SOURCE, SITE)}/publishing_targets/production`, { job_id: 'job-1', lease_until: 0 });
    const created = await propose(t.owner);
    const waiting = await action('accept', t.towner, created.json.transfer.id, { confirm_digest: created.json.transfer.digest });
    expect(waiting.status).toBe(409);
    expect(waiting.json.code).toBe('publication_in_progress');
    expect(waiting.json.details.retryable).toBe(true);
    expect((await s.getDoc<Site>(paths.site(SOURCE, SITE)))?.transfer?.id).toBe(created.json.transfer.id);
    // Frozen: the site's own key cannot write, and a deploy cannot be queued.
    const { requireApiKey } = await import('../../lib/api-auth');
    const write = await requireApiKey(new Request(`https://portal.test/api/v1/sites/${SITE}/pages`, { method: 'POST', headers: { authorization: `Bearer ${t.siteKey}` } }), SITE);
    expect(write.ok).toBe(false);
    if (!write.ok) expect((await write.response.json() as { code: string }).code).toBe('site_transfer_in_progress');
    const read = await requireApiKey(new Request(`https://portal.test/api/v1/sites/${SITE}/pages`, { headers: { authorization: `Bearer ${t.siteKey}` } }), SITE);
    expect(read.ok).toBe(true);
    // Nor can it be archived (and so deleted) while it moves.
    const { changeSiteLifecycle } = await import('../../lib/site-lifecycle');
    const frozen = (await s.getDoc<Site>(paths.site(SOURCE, SITE)))!;
    expect(await changeSiteLifecycle({ ownerOrgId: SOURCE, site: frozen, action: 'archive', actor: 'owner' })).toMatchObject({ status: 409, body: { code: 'site_transfer_in_progress' } });
    expect((await action('continue', t.owner, created.json.transfer.id, {}, SOURCE)).json.code).toBe('publication_in_progress');
    await s.updateDoc(`${paths.site(SOURCE, SITE)}/publishing_targets/production`, { job_id: null });
    let reply = await action('continue', t.owner, created.json.transfer.id, {}, SOURCE);
    for (let i = 0; i < 50 && reply.status === 202; i++) reply = await action('continue', t.owner, created.json.transfer.id, {}, SOURCE);
    expect(reply.status).toBe(200);
    expect((await s.getDoc<Site>(paths.site(TARGET, SITE)))?.transfer ?? null).toBeNull();
  });

  it('moves every document in bounded slices that resume where they stopped', async () => {
    await seed();
    const t = await tokens();
    const s = await store();
    const { writeShare } = await import('../../lib/shares');
    await s.setDoc(paths.org('partner'), { name: 'Partner' });
    await writeShare({ id: 'share-1', site_id: SITE, owner_org_id: SOURCE, shared_with_org_id: 'partner', permission: 'admin', created_at: 1, created_by: 'owner@source.test' } satisfies SiteShare);
    const created = await propose(t.owner);
    const id = created.json.transfer.id;
    const { acceptSiteTransfer, continueSiteTransfer } = await import('../../lib/site-transfer/service');
    const actor = { kind: 'org_member' as const, id: 'towner', role: 'owner' as const, via: 'api' as const };
    let outcome = await acceptSiteTransfer({ transferId: id, orgId: TARGET, actor, body: { confirm_digest: created.json.transfer.digest }, run: { budget: 5 } });
    let slices = 1;
    while (outcome.status === 202) {
      outcome = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor, run: { budget: 5 } });
      slices++;
      expect(slices).toBeLessThan(200);
    }
    expect(outcome.status).toBe(200);
    expect(slices).toBeGreaterThan(3);

    expect(await s.listTree!(paths.site(SOURCE, SITE))).toEqual([]);
    expect(await s.getDoc(paths.site(SOURCE, SITE))).toBeNull();
    const moved = await s.getDoc<Site>(paths.site(TARGET, SITE));
    expect(moved).toMatchObject({ name: 'Shop', transferred_from: [expect.objectContaining({ org_id: SOURCE, site_id: SITE, transfer_id: id })] });
    expect(await s.getDoc(paths.page(TARGET, SITE, 'page-11'))).toMatchObject({ title: 'Page 11', owner_org_id: TARGET, site_id: SITE });
    expect(await s.getDoc(paths.extensionInstallation(TARGET, SITE, 'inst-1'))).toMatchObject({ owner_org_id: TARGET, site_id: SITE });
    expect(await s.getDoc(`${paths.submissions(TARGET, SITE)}/sub-1`)).toMatchObject({ data: { name: 'Ada' } });
    expect(await s.getDoc(paths.siteMember(TARGET, SITE, 'person'))).toMatchObject({ role: 'editor' });
    expect(await s.getDoc(paths.userSiteMembership('person', TARGET, SITE))).toMatchObject({ owner_org_id: TARGET });
    // Revoked: keys and shares do not follow.
    expect(await s.listDocs(paths.apiKeys(TARGET, SITE))).toEqual([]);
    expect(await s.listDocs(paths.shares(TARGET, SITE))).toEqual([]);
    expect(await s.getDoc(paths.sharesWithOrgEntry('partner', 'share-1'))).toBeNull();
    const { requireApiKey } = await import('../../lib/api-auth');
    expect((await requireApiKey(new Request(`https://portal.test/api/v1/sites/${SITE}`, { headers: { authorization: `Bearer ${t.siteKey}` } }), SITE)).ok).toBe(false);
    // The id stays reserved in the source, and forwards there.
    expect(await s.getDoc(siteTransferPaths.hold(SOURCE, SITE))).toMatchObject({ kind: 'forwarding', to_org_id: TARGET, to_site_id: SITE, previous_hosts: expect.arrayContaining(['shop.example.test']) });
    const view = (await readTransfer(t.towner, id)).json;
    expect(view.status).toBe('completed');
    expect(view.execution.counts.copied).toBeGreaterThan(14);
    expect(view.audit.map((entry: { event: string }) => entry.event)).toEqual(expect.arrayContaining(['created', 'accepted', 'step', 'completed']));
  });

  it('exports the submissions for the source before deleting them when the sender chose so', async () => {
    await seed();
    await (await store()).setDoc(`${paths.submissions(SOURCE, SITE)}/loose`, {
      status: 'complete', data: { note: 'no form' }, created_at: '2026-02-02T00:00:00Z',
      submitted_from_ip: '203.0.113.7', spam_signals: { score: 1 }, required_completion: { state: 'done', secret_enc: 'enc:value' },
    });
    const t = await tokens();
    const created = await propose(t.owner, 'export_then_delete');
    const done = await acceptAndFinish(t.towner, created.json.transfer.id);
    expect(done.status).toBe(200);
    const s = await store();
    expect(await s.listDocs(paths.submissions(TARGET, SITE))).toEqual([]);
    expect(await s.getDoc(`${paths.forms(TARGET, SITE)}/contact`)).toMatchObject({ name: 'Contact' });
    const { GET } = await import('../../pages/api/v1/organization/site-transfers/[transferId]/submissions-export');
    const url = `https://portal.test/api/v1/organization/site-transfers/${created.json.transfer.id}/submissions-export`;
    const download = await GET({ request: request('GET', url, t.owner, SOURCE), params: { transferId: created.json.transfer.id } } as never) as Response;
    expect(download.status).toBe(200);
    const exported = await download.json() as { format: string; submissions: number; parts: Array<{ form_id: string; submissions: Array<{ data: unknown }> }> };
    expect(exported.format).toBe('typeroll-form-submissions-export/1');
    expect(exported.submissions).toBe(2);
    expect(exported.parts[0]).toMatchObject({ form_id: 'contact', submissions: [expect.objectContaining({ data: { name: 'Ada' } })] });
    // A submission that names no form is exported too, as the administrator's view of it.
    expect(exported.parts[1]).toMatchObject({ form_id: null, submissions: [expect.objectContaining({ id: 'loose', data: { note: 'no form' } })] });
    const loose = exported.parts[1]!.submissions[0] as Record<string, unknown>;
    expect(loose).not.toHaveProperty('submitted_from_ip');
    expect(loose).not.toHaveProperty('spam_signals');
    expect(loose).not.toHaveProperty('required_completion');
    expect(JSON.stringify(exported)).not.toMatch(/203\.0\.113\.7|secret_enc/);
    const forTarget = await GET({ request: request('GET', url, t.towner, TARGET), params: { transferId: created.json.transfer.id } } as never) as Response;
    expect(forTarget.status).toBe(404);
  });

  it('keeps the store object of the site on the sharded store', async () => {
    const { SqlDocumentEngine } = await import('../../lib/store/sql-engine');
    const { nodeSqliteDriver } = await import('../../lib/store/node-sqlite');
    const { localTransport } = await import('../../lib/store/sql-store');
    const { ShardedStore, ownerPath } = await import('../../lib/store/sharded-store');
    const { setRuntimeStore } = await import('../../lib/datastore');
    const engines = new Map<string, InstanceType<typeof SqlDocumentEngine>>();
    let n = 0;
    const sharded = new ShardedStore({ transport: name => {
      if (!engines.has(name)) engines.set(name, new SqlDocumentEngine(nodeSqliteDriver(':memory:')));
      return localTransport(engines.get(name)!);
    } }, () => `id${n++}`);
    setRuntimeStore(() => sharded);
    await seed();
    const uid = await sharded.siteUid(SOURCE, SITE);
    const t = await tokens();
    const created = await propose(t.owner);
    const done = await acceptAndFinish(t.towner, created.json.transfer.id);
    expect(done.status).toBe(200);
    expect(await sharded.getDoc(ownerPath(TARGET, SITE))).toMatchObject({ uid });
    expect(await sharded.getDoc(ownerPath(SOURCE, SITE))).toMatchObject({ uid, moved_to: { org: TARGET, site: SITE } });
    expect(await sharded.listTree!(paths.site(SOURCE, SITE))).toEqual([]);
    expect(await sharded.getDoc(paths.page(TARGET, SITE, 'page-3'))).toMatchObject({ title: 'Page 3' });
    expect((await sharded.listDocs<Site>(paths.sites(TARGET))).map(site => site.id)).toEqual([SITE]);
    expect((await sharded.listDocs<Site>(paths.sites(SOURCE))).map(site => site.id)).toEqual([]);
  });

  it('keeps application mail idempotent across the move: a repeated key finds its receipt, a new key sends', async () => {
    await seed();
    const s = await store();
    await s.setDoc(paths.integrations(SOURCE, SITE), { email: { type: 'ses', from: 'Shop <mail@shop.example.test>', config: {} } });
    const { sendApplicationEmail, readDeliveryByKey, deliveryId, isSuppressedRecipient } = await import('../../lib/email/delivery');
    const send = vi.fn().mockResolvedValue({ ok: true, id: 'ses-1' });
    const message = { idempotency_key: 'order-confirmation-0001', to: 'buyer@example.test', subject: 'Your order', text: 'Thank you' };
    const before = { orgId: SOURCE, siteId: SITE, installationId: 'inst-1' };
    const sent = await sendApplicationEmail(before, message, { send });
    expect(send).toHaveBeenCalledTimes(1);

    const t = await tokens();
    const created = await propose(t.owner);
    expect((await acceptAndFinish(t.towner, created.json.transfer.id)).status).toBe(200);

    const after = { orgId: TARGET, siteId: SITE, installationId: 'inst-1' };
    // The receipt moved under its old id, which the target's own derivation does not produce.
    expect(deliveryId(after, message.idempotency_key)).not.toBe(sent.id);
    expect(await s.getDoc(`${paths.site(TARGET, SITE)}/mail_deliveries/${sent.id}`)).not.toBeNull();
    // The app repeats the same key in the target: the moved receipt answers, nothing is sent again.
    const repeated = await sendApplicationEmail(after, message, { send });
    expect(send).toHaveBeenCalledTimes(1);
    expect(repeated).toMatchObject({ id: sent.id, status: 'accepted', orgId: TARGET, siteId: SITE });
    expect(await readDeliveryByKey(after, message.idempotency_key)).toMatchObject({ id: sent.id });
    // The same key with a different message is still refused, as before the move.
    await expect(sendApplicationEmail(after, { ...message, text: 'Changed' }, { send })).rejects.toMatchObject({ status: 409 });
    // A new key to the same recipient sends: nothing is suppressed by the move.
    expect(await isSuppressedRecipient(after, message.to)).toBe(false);
    const fresh = await sendApplicationEmail(after, { ...message, idempotency_key: 'order-confirmation-0002' }, { send });
    expect(send).toHaveBeenCalledTimes(2);
    expect(fresh).toMatchObject({ id: deliveryId(after, 'order-confirmation-0002'), status: 'accepted' });
    // Another installation's identical key never borrows this receipt.
    expect(await readDeliveryByKey({ ...after, installationId: 'inst-2' }, message.idempotency_key)).toBeNull();
  });
});

describe('races and the steps after the copy', () => {
  const actor = { kind: 'org_member' as const, id: 'towner', role: 'owner' as const, via: 'api' as const };

  it('keeps what the later steps change in the target when the source is removed', async () => {
    await seed();
    const s = await store();
    // A site member who is already a member of the target Organization: write_indexes drops the site membership.
    await s.setDoc(paths.siteMember(SOURCE, SITE, 'tadmin'), {
      user_id: 'tadmin', site_id: SITE, owner_org_id: SOURCE, email: 'admin@target.test', role: 'editor', capabilities: [], added_at: '2026-01-01', added_by: 'owner',
    });
    const t = await tokens();
    const created = await propose(t.owner);
    const done = await acceptAndFinish(t.towner, created.json.transfer.id);
    expect(done.status).toBe(200);
    expect(await s.getDoc(paths.siteMember(TARGET, SITE, 'tadmin'))).toBeNull();
    expect(await s.getDoc(paths.siteMember(TARGET, SITE, 'person'))).toMatchObject({ role: 'editor' });
  });

  it('never writes back progress over a run that took the lease over', async () => {
    await seed();
    const t = await tokens();
    const created = await propose(t.owner);
    const id = created.json.transfer.id;
    const s = await store();
    const { registerSiteTransferHook } = await import('../../lib/site-transfer/hooks');
    // Another run takes the lease while this one is in the hooks step.
    const remove = registerSiteTransferHook('intruder', async () => {
      const current = await s.getDoc<any>(siteTransferPaths.transfer(id));
      await s.updateDoc(siteTransferPaths.transfer(id), { execution: { ...current.execution, lease_id: 'other-run', lease_until: Date.now() + 60_000, step: 'hooks' } });
    });
    try {
      const { acceptSiteTransfer } = await import('../../lib/site-transfer/service');
      const outcome = await acceptSiteTransfer({ transferId: id, orgId: TARGET, actor, body: { confirm_digest: created.json.transfer.digest } });
      expect(outcome.status).toBe(409);
      expect(outcome.body.code).toBe('site_transfer_running');
      const stored = await s.getDoc<any>(siteTransferPaths.transfer(id));
      expect(stored.execution).toMatchObject({ lease_id: 'other-run', step: 'hooks' });
      expect(stored.status).toBe('executing');
    } finally { remove(); }
  });

  it('takes the lease only on the progress it read', async () => {
    await seed();
    const t = await tokens();
    const created = await propose(t.owner);
    const id = created.json.transfer.id;
    const { acceptSiteTransfer } = await import('../../lib/site-transfer/service');
    expect((await acceptSiteTransfer({ transferId: id, orgId: TARGET, actor, body: { confirm_digest: created.json.transfer.digest }, run: { budget: 3 } })).status).toBe(202);
    const s = await store();
    const coreModule = await import('../../lib/site-transfer/core');
    const stale = await coreModule.readTransfer(id);
    // A run finishes a slice between this run's read and its lease.
    const original = s.compareAndUpdateDoc.bind(s);
    let advanced = false;
    vi.spyOn(s, 'compareAndUpdateDoc').mockImplementation(async (docPath: string, check: any, data: any) => {
      if (!advanced && docPath === siteTransferPaths.transfer(id) && data?.execution?.lease_id) {
        advanced = true;
        await s.updateDoc(docPath, {
          execution: { ...stale.execution, step: 'copy_documents', done: ['freeze', 'drain', 'backup', 'export_submissions', 'revoke_access'], counts: { ...stale.execution!.counts, copied: 999 } },
          backup: { ...stale.backup, status: 'verified' },
        });
      }
      return original(docPath, check, data);
    });
    const { runSiteTransfer } = await import('../../lib/site-transfer/execute');
    await runSiteTransfer(id, { budget: 1 });
    const after = await coreModule.readTransfer(id);
    // The newer progress survives: the count only grows from it.
    expect(after.execution!.counts.copied).toBeGreaterThanOrEqual(999);
    expect(SITE_STEPS.indexOf(after.execution!.step as never)).toBeGreaterThanOrEqual(SITE_STEPS.indexOf('copy_documents'));
  });

  it('removes only what a losing accept created, and keeps what the winner holds', async () => {
    await seed();
    const t = await tokens();
    const s = await store();
    const { acceptSiteTransfer } = await import('../../lib/site-transfer/service');
    const race = async (meanwhile: (transferPath: string) => Promise<void>) => {
      const created = await propose(t.owner);
      const id = created.json.transfer.id;
      const original = s.compareAndUpdateDoc.bind(s);
      const spy = vi.spyOn(s, 'compareAndUpdateDoc').mockImplementation(async (docPath: string, check: any, data: any) => {
        if (docPath === siteTransferPaths.transfer(id) && data?.status === 'executing') await meanwhile(docPath);
        return original(docPath, check, data);
      });
      const outcome = await acceptSiteTransfer({ transferId: id, orgId: TARGET, actor, body: { confirm_digest: created.json.transfer.digest } }).catch(error => error);
      spy.mockRestore();
      return { id, outcome };
    };
    // Declined meanwhile: the hold this accept wrote goes.
    const declined = await race(path => s.updateDoc(path, { status: 'declined' }));
    expect(declined.outcome.code).toBe('site_transfer_changed');
    expect(await s.getDoc(siteTransferPaths.hold(TARGET, SITE))).toBeNull();
    await s.deleteDoc(siteTransferPaths.active(SOURCE, SITE));
    // Another accept of the same transfer won meanwhile: its hold stays.
    const won = await race(path => s.updateDoc(path, { status: 'executing', target_site_id: SITE }));
    expect(won.outcome.code).toBe('site_transfer_changed');
    expect(await s.getDoc(siteTransferPaths.hold(TARGET, SITE))).toMatchObject({ transfer_id: won.id });
  });

  it('does not create a site on an id an unfinished transfer claimed', async () => {
    await seed();
    const s = await store();
    const { reserveSite } = await import('../../lib/site-create');
    const { ownerPath } = await import('../../lib/store/sharded-store');
    await s.setDoc(siteTransferPaths.transfer('00000000-0000-4000-8000-000000000001'), { status: 'cancelled' });
    await s.setDoc(ownerPath(TARGET, 'claimed'), { uid: 'source-uid', org: TARGET, site: 'claimed', transfer_id: '00000000-0000-4000-8000-000000000001' });
    await expect(reserveSite(TARGET, 'Claimed', { id: 'claimed' })).rejects.toThrow();
    expect(await s.getDoc(paths.site(TARGET, 'claimed'))).toBeNull();
    // A hold that appears while the site is written: the site gives way.
    const original = s.createDocIfMissing.bind(s);
    vi.spyOn(s, 'createDocIfMissing').mockImplementation(async (docPath: string, data: any) => {
      const created = await original(docPath, data);
      if (docPath === paths.site(TARGET, 'raced')) await s.setDoc(siteTransferPaths.hold(TARGET, 'raced'), { kind: 'incoming', transfer_id: 'x' });
      return created;
    });
    await expect(reserveSite(TARGET, 'Raced', { id: 'raced' })).rejects.toThrow();
    expect(await s.getDoc(paths.site(TARGET, 'raced'))).toBeNull();
  });

  it('keeps a moving site from being archived, deleted or promoted, and ends a pending transfer with its site', async () => {
    await seed();
    const t = await tokens();
    const s = await store();
    const created = await propose(t.owner);
    const id = created.json.transfer.id;
    const unfrozen = { ...(await s.getDoc<Site>(paths.site(SOURCE, SITE)))!, id: SITE };
    await s.updateDoc(paths.site(SOURCE, SITE), { transfer: { id, status: 'executing', started_at: '2026-12-01T00:00:00Z' } });
    const frozen = { ...(await s.getDoc<Site>(paths.site(SOURCE, SITE)))!, id: SITE };
    // Archiving with a site read before the freeze still loses to it.
    const { changeSiteLifecycle } = await import('../../lib/site-lifecycle');
    expect(await changeSiteLifecycle({ ownerOrgId: SOURCE, site: { ...unfrozen, domain: undefined } as never, action: 'archive', actor: 'owner' })).toMatchObject({ status: 409, body: { code: 'site_transfer_in_progress' } });
    expect((await s.getDoc<Site>(paths.site(SOURCE, SITE)))?.lifecycle ?? null).toBeNull();
    const { runSiteDeletionStep } = await import('../../lib/site-deletion-run');
    expect(await runSiteDeletionStep({ orgId: SOURCE, userId: 'owner', site: frozen, body: { confirm_name: 'Shop' } } as never)).toMatchObject({ status: 409, body: { code: 'site_transfer_in_progress' } });
    const { promoteDemoSite } = await import('../../lib/site-promotion');
    expect(await promoteDemoSite({ ownerOrgId: SOURCE, site: { ...frozen, kind: 'demo' } as never })).toMatchObject({ status: 409, body: { code: 'site_transfer_in_progress' } });
    // Deleted while still pending: the transfer ends with it.
    await s.updateDoc(paths.site(SOURCE, SITE), { transfer: null });
    const { cancelTransferOfDeletedSite } = await import('../../lib/site-transfer/core');
    await cancelTransferOfDeletedSite(SOURCE, SITE, { kind: 'org_member', id: 'owner', via: 'portal' });
    expect(await s.getDoc(siteTransferPaths.transfer(id))).toMatchObject({ status: 'cancelled', close_reason: expect.stringContaining('deleted') });
    expect(await s.getDoc(siteTransferPaths.active(SOURCE, SITE))).toBeNull();
  });
});

describe('already published pages', () => {
  it('keep their form and analytics tokens working through the forwarding hold', async () => {
    await seed();
    const t = await tokens();
    const s = await store();
    await s.setDoc(paths.apps(SOURCE, SITE), { apps: { analytics: { enabled: true, config: { event_rules: [{ id: 'lead', name: 'lead', destination: 'thanks', parameters: [] }] } } } });
    const { signFormToken } = await import('../../lib/forms-signing');
    const { signAnalyticsEventToken } = await import('../../lib/apps/analytics-events');
    const formToken = signFormToken(SOURCE, SITE, 'contact');
    const analyticsToken = signAnalyticsEventToken(SOURCE, SITE);
    const created = await propose(t.owner);
    expect((await acceptAndFinish(t.towner, created.json.transfer.id)).status).toBe(200);

    const { POST: submit } = await import('../../pages/api/forms/submit');
    const body = new FormData();
    body.set('_token', formToken);
    body.set('_protocol', '1');
    body.set('name', 'Grace');
    const posted = await submit({ request: new Request('http://localhost/api/forms/submit', { method: 'POST', headers: { 'x-forwarded-for': '10.0.0.9', accept: 'application/json' }, body }) } as never) as Response;
    expect(posted.status).toBe(200);
    const stored = await s.listDocs<{ data: { name: string } }>(paths.submissions(TARGET, SITE));
    expect(stored.map(item => item.data.name)).toContain('Grace');
    expect(await s.listDocs(paths.submissions(SOURCE, SITE))).toEqual([]);

    const { POST: events } = await import('../../pages/api/analytics/events');
    const event = (origin: string) => events({ request: new Request('https://portal.test/api/analytics/events', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ token: analyticsToken, event: { name: 'lead', funnel_id: 'lead', destination: 'thanks', path: '/' } }),
    }), clientAddress: '10.0.0.10' } as never) as Promise<Response>;
    expect((await event('https://shop.example.test')).status).toBe(202);
    expect((await event('https://elsewhere.example.test')).status).toBe(403);
    expect(await s.listDocs(paths.analyticsEvents(TARGET, SITE))).toHaveLength(1);
  });

  it('forwards while the source still serves, and ends 30 days after the target first publishes and 7 after the serving release', async () => {
    await seed();
    const t = await tokens();
    const created = await propose(t.owner);
    expect((await acceptAndFinish(t.towner, created.json.transfer.id)).status).toBe(200);
    const { resolveSiteForwarding } = await import('../../lib/site-transfer/forwarding');
    const s = await store();
    const now = Date.now();
    const day = 86_400_000;
    expect(await resolveSiteForwarding(SOURCE, SITE, now)).toMatchObject({ orgId: TARGET, siteId: SITE });
    const published = new Date(now + 60_000).toISOString();
    await s.setDoc(`${paths.deploys(TARGET, SITE)}/d1`, { status: 'succeeded', environment: 'production', started_at: published, finished_at: published });
    expect(await resolveSiteForwarding(SOURCE, SITE, now + 2 * 3_600_000)).not.toBeNull();
    // The source's deployment still serves its pages: their forms keep working past the 30 days.
    expect(await resolveSiteForwarding(SOURCE, SITE, now + 31 * day)).not.toBeNull();
    // Released on day 40: forwarding lasts 7 more days.
    await s.updateDoc(siteTransferPaths.hold(SOURCE, SITE), { serving_released_at: new Date(now + 40 * day).toISOString() });
    expect(await resolveSiteForwarding(SOURCE, SITE, now + 46 * day)).not.toBeNull();
    expect(await resolveSiteForwarding(SOURCE, SITE, now + 48 * day)).toBeNull();
  });

  it('holds public form posts while the site is frozen and delivers them to the target once it has moved', async () => {
    await seed();
    const t = await tokens();
    const s = await store();
    await s.setDoc(`${paths.site(SOURCE, SITE)}/publishing_targets/production`, { job_id: 'job-1' });
    const created = await propose(t.owner);
    await action('accept', t.towner, created.json.transfer.id, { confirm_digest: created.json.transfer.digest });
    const { signFormToken } = await import('../../lib/forms-signing');
    const { POST: submit } = await import('../../pages/api/forms/submit');
    const body = new FormData();
    body.set('_token', signFormToken(SOURCE, SITE, 'contact'));
    body.set('_protocol', '1');
    body.set('name', 'Grace');
    const posted = await submit({ request: new Request('http://localhost/api/forms/submit', { method: 'POST', headers: { 'x-forwarded-for': '10.0.0.11', accept: 'application/json' }, body }) } as never) as Response;
    expect(posted.status).toBe(200);
    expect(((await s.listDocs<{ data: { name: string } }>(paths.submissions(SOURCE, SITE))).map(item => item.data.name))).not.toContain('Grace');
    await s.updateDoc(`${paths.site(SOURCE, SITE)}/publishing_targets/production`, { job_id: null });
    let reply = await action('continue', t.owner, created.json.transfer.id, {}, SOURCE);
    for (let i = 0; i < 200 && reply.status === 202; i++) reply = await action('continue', t.owner, created.json.transfer.id, {}, SOURCE);
    expect(reply.status).toBe(200);
    const delivered = await s.listDocs<{ data: { name: string } }>(paths.submissions(TARGET, SITE));
    expect(delivered.map(item => item.data.name)).toEqual(expect.arrayContaining(['Ada', 'Grace']));
    expect((await readTransfer(t.towner, created.json.transfer.id)).json.held_posts).toMatchObject({ held: 1, delivered: 1, failed: 0 });
  });
});

describe('the operator', () => {
  const operator = { id: 'ops-1', email: 'ops@typeroll.test' };
  const authority = { reason: 'Customer and agency both signed off', evidence: { kind: 'both_parties_approval' as const, reference: 'TICKET-42' } };

  it('executes a pending transfer only with a reason and evidence, audited in both Organizations', async () => {
    await seed();
    const t = await tokens();
    const created = await propose(t.owner);
    const { createOperatorApi } = await import('../../lib/operator-api');
    const api = createOperatorApi();
    expect((await api.describe()).features).toContain('site_transfers');
    await expect(api.executeSiteTransfer({ operator, authority: { ...authority, reason: '' }, transferId: created.json.transfer.id })).rejects.toThrow(/operator_api\/invalid_request/);
    await expect(api.executeSiteTransfer({ operator, authority: { reason: 'x', evidence: { kind: 'hunch' as never, reference: 'x' } }, transferId: created.json.transfer.id })).rejects.toThrow(/operator_api\/invalid_request/);
    let result = await api.executeSiteTransfer({ operator, authority, transferId: created.json.transfer.id });
    for (let i = 0; i < 50 && result.ok && result.value.http_status === 202; i++) result = await api.continueSiteTransfer({ operator, transferId: created.json.transfer.id });
    expect(result).toMatchObject({ ok: true, value: { status: 'completed' } });
    for (const org of [SOURCE, TARGET]) {
      const { listTransferAudit } = await import('../../lib/site-transfer/core');
      const entries = await listTransferAudit(org, created.json.transfer.id);
      expect(entries.find(entry => entry.event === 'operator_executed')).toMatchObject({ actor: { kind: 'platform_admin', id: 'ops-1' }, detail: expect.stringContaining('TICKET-42') });
    }
  });

  it('cancels with a reason and returns refusals as results', async () => {
    await seed();
    const t = await tokens();
    const created = await propose(t.owner);
    const { createOperatorApi } = await import('../../lib/operator-api');
    const api = createOperatorApi();
    await expect(api.cancelSiteTransfer({ operator, transferId: created.json.transfer.id, reason: ' ' })).rejects.toThrow(/reason/);
    expect(await api.cancelSiteTransfer({ operator, transferId: created.json.transfer.id, reason: 'Duplicate' })).toMatchObject({ ok: true, value: { status: 'cancelled' } });
    expect(await api.cancelSiteTransfer({ operator, transferId: created.json.transfer.id, reason: 'Again' })).toMatchObject({ ok: false, status: 409, code: 'site_transfer_cancelled' });
    expect(await api.listSiteTransfers({ operator, orgId: TARGET })).toMatchObject({ ok: true, value: { transfers: [expect.objectContaining({ id: created.json.transfer.id })] } });
  });
});

describe('path coverage', () => {
  it('knows how to transfer every collection Core stores beneath a site', async () => {
    const { SITE_COLLECTIONS } = await import('../../lib/site-transfer/registry');
    const roots = [path.resolve(__dirname, '../../../src'), path.resolve(__dirname, '../../../../shared/src')];
    const found = new Map<string, string>();
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { if (entry.name !== '__tests__' && entry.name !== 'node_modules') walk(full); continue; }
        if (!/\.(ts|astro)$/.test(entry.name) || entry.name.endsWith('.test.ts')) continue;
        const text = fs.readFileSync(full, 'utf8');
        // `${paths.site(org, site)}/collection`, `${site(org, site)}/collection` and `${base(scope)}/collection`.
        // And literal `organizations/${org}/sites/${site}/collection` paths.
        const patterns = [
          /\$\{(?:(?:paths\.)?site\([^),]+,[^)]*\)|base\([^)]*\))\}\/([a-z][a-z0-9_]*)/g,
          /organizations\/\$\{[^}]+\}\/sites\/\$\{[^}]+\}\/([a-z][a-z0-9_]*)/g,
        ];
        for (const pattern of patterns) {
          for (const match of text.matchAll(pattern)) if (!found.has(match[1]!)) found.set(match[1]!, path.relative(roots[0]!, full));
        }
      }
    };
    for (const root of roots) walk(root);
    expect(found.size).toBeGreaterThan(40);
    const unknown = [...found].filter(([name]) => !(name in SITE_COLLECTIONS)).map(([name, file]) => `${name} (${file})`);
    expect(unknown).toEqual([]);
  });

  it('knows the collections built by path helpers', async () => {
    const { collectionHandling } = await import('../../lib/site-transfer/registry');
    const { transferPath } = await import('../../lib/media/transfer');
    const { rateLimitPath } = await import('../../lib/rate-limit');
    const site = 'organizations/org/sites/site';
    // Request counters scoped to a site are left behind, never a reason to refuse a transfer.
    expect(collectionHandling(rateLimitPath('key', { scope: site }).slice(site.length + 1), 'follow')).toBe('source');
    for (const full of [transferPath(site, 'storage:acct:bucket:media')]) {
      expect(collectionHandling(full.slice(site.length + 1), 'follow'), full).not.toBe('unknown');
    }
  });
});

describe('backup, verification and removal from the source', () => {
  const actor = { kind: 'org_member' as const, id: 'towner', role: 'owner' as const, via: 'api' as const };

  async function start(): Promise<string> {
    const t = await tokens();
    const created = await propose(t.owner);
    const { acceptSiteTransfer } = await import('../../lib/site-transfer/service');
    const accepted = await acceptSiteTransfer({ transferId: created.json.transfer.id, orgId: TARGET, actor, body: { confirm_digest: created.json.transfer.digest }, run: { budget: 1 } });
    expect(accepted.status).toBe(202);
    return created.json.transfer.id;
  }

  /** Continue one small slice at a time until `stop` holds for the stored transfer. */
  async function runUntil(id: string, stop: (transfer: any) => boolean) {
    const { continueSiteTransfer } = await import('../../lib/site-transfer/service');
    const { readTransfer: read } = await import('../../lib/site-transfer/core');
    for (let i = 0; i < 500; i++) {
      const transfer = await read(id);
      if (stop(transfer)) return transfer;
      const outcome = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor, run: { budget: 1 } });
      if (outcome.status !== 202 && outcome.status !== 200) throw new Error(`stopped: ${JSON.stringify(outcome.body)}`);
    }
    throw new Error('never reached');
  }

  async function finish(id: string) {
    const { continueSiteTransfer } = await import('../../lib/site-transfer/service');
    let outcome = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor });
    for (let i = 0; i < 100 && outcome.status === 202; i++) outcome = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor });
    return outcome;
  }

  async function sourceTree() {
    return (await store()).listTree!(paths.site(SOURCE, SITE));
  }

  it('takes and verifies a complete backup before anything moves, and starts over when a part does not read back', async () => {
    await seed();
    const id = await start();
    const s = await store();
    const atVerify = await runUntil(id, transfer => transfer.execution.step === 'backup' && String(transfer.execution.cursor ?? '').startsWith('verify:'));
    // Nothing has moved yet: the copy waits for the verified backup.
    expect(atVerify.execution!.done).toEqual(['freeze', 'drain']);
    expect(await s.getDoc(paths.site(TARGET, SITE))).toBeNull();
    expect(await s.listDocs(paths.pages(TARGET, SITE, MAIN_VERSION_ID))).toEqual([]);
    const tree = await sourceTree();
    expect(atVerify.backup).toMatchObject({ status: 'in_progress', attempt: 1 });

    // A chunk of a documents part no longer holds what was written.
    const parts = await s.listDocs<{ kind: string }>(siteTransferPaths.backupParts(SOURCE, id));
    const first = parts.find(part => part.kind === 'documents')!;
    const chunks = await s.listDocs<{ data: string }>(`${siteTransferPaths.backupPart(SOURCE, id, first.id)}/bytes`);
    expect(chunks.length).toBeGreaterThan(0);
    const bytes = Buffer.from(chunks[0]!.data, 'base64');
    bytes[10] = bytes[10] === 0x41 ? 0x42 : 0x41;
    await s.setDoc(`${siteTransferPaths.backupPart(SOURCE, id, first.id)}/bytes/${chunks[0]!.id}`, { ...chunks[0], data: bytes.toString('base64') });

    const { continueSiteTransfer } = await import('../../lib/site-transfer/service');
    const failed = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor });
    expect(failed.status).toBe(409);
    expect(failed.body.code).toBe('site_transfer_backup_failed');
    const stored = await (await import('../../lib/site-transfer/core')).readTransfer(id);
    expect(stored.backup).toMatchObject({ status: 'failed', problems: [expect.stringContaining('sha256')] });
    expect(stored.execution!.step).toBe('backup');
    expect(await s.getDoc(paths.site(TARGET, SITE))).toBeNull();
    expect(await sourceTree()).toEqual(tree);

    // The next run takes the backup again, and the transfer finishes on it.
    expect((await finish(id)).status).toBe(200);
    const done = await (await import('../../lib/site-transfer/core')).readTransfer(id);
    expect(done.backup).toMatchObject({ status: 'verified', attempt: 2, documents: tree.length + 1, digest: expect.stringMatching(/^sha256:/) });
    expect(done.verification).toMatchObject({ status: 'passed', site_document: 'matched', members: { ok: true }, forwarding: { ok: true }, submissions: { ok: true } });
    const { listTransferAudit } = await import('../../lib/site-transfer/core');
    expect((await listTransferAudit(SOURCE, id)).map(entry => entry.event)).toEqual(expect.arrayContaining(['backup_failed', 'backup_verified', 'verified', 'completed']));
  });

  it('lets the source download the backup and the target only see it', async () => {
    await seed();
    const t = await tokens();
    const created = await propose(t.owner);
    const id = created.json.transfer.id;
    expect((await acceptAndFinish(t.towner, id)).status).toBe(200);
    const { GET } = await import('../../pages/api/v1/organization/site-transfers/[transferId]/backup');
    const get = async (token: string, org: string, query = '') => {
      const url = new URL(`https://portal.test/api/v1/organization/site-transfers/${id}/backup${query}`);
      return GET({ request: request('GET', url.toString(), token, org), params: { transferId: id }, url } as never) as Promise<Response>;
    };
    const manifest = await (await get(t.owner, SOURCE)).json();
    expect(manifest).toMatchObject({ format: 'typeroll-site-transfer-backup/1', status: 'verified' });
    const part = manifest.files.find((file: any) => file.kind === 'documents');
    const download = await get(t.owner, SOURCE, `?part=${part.id}`);
    const text = await download.text();
    expect(download.headers.get('x-content-sha256')).toBe(part.sha256);
    expect(text.split('\n')[0]).toContain('"path":""');
    expect(text).toContain('"title":"Page 3"');
    const zip = new Uint8Array(await (await get(t.owner, SOURCE, '?format=zip')).arrayBuffer());
    expect([zip[0], zip[1]]).toEqual([0x50, 0x4b]);
    expect((await get(t.towner, TARGET)).status).toBe(403);
    const view = await readTransfer(t.towner, id);
    expect(view.json.backup).toMatchObject({ status: 'verified', download: false });
    expect((await readTransfer(t.owner, id, SOURCE)).json.backup).toMatchObject({ download: true });
  });

  it('removes nothing from the source when the target fails verification, and verifies again after copying again', async () => {
    await seed();
    const id = await start();
    const s = await store();
    await runUntil(id, transfer => transfer.execution.step === 'verify');
    const before = await sourceTree();
    await s.updateDoc(paths.page(TARGET, SITE, 'page-3'), { title: 'Changed in the target' });
    const { continueSiteTransfer } = await import('../../lib/site-transfer/service');
    const failed = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor });
    expect(failed.status).toBe(409);
    expect(failed.body.code).toBe('site_transfer_verification_failed');
    const stored = await (await import('../../lib/site-transfer/core')).readTransfer(id);
    expect(stored.verification).toMatchObject({ status: 'failed', attempt: 1, problems: expect.arrayContaining([expect.objectContaining({ path: expect.stringContaining('page-3') })]) });
    expect(stored.execution!.step).toBe('copy_documents');
    expect(stored.execution!.done).not.toContain('remove_source');
    expect(await sourceTree()).toEqual(before);
    expect(await s.getDoc(paths.site(SOURCE, SITE))).not.toBeNull();

    expect((await finish(id)).status).toBe(200);
    const done = await (await import('../../lib/site-transfer/core')).readTransfer(id);
    expect(done.verification).toMatchObject({ status: 'passed', attempt: 2 });
    expect(await s.getDoc(paths.page(TARGET, SITE, 'page-3'))).toMatchObject({ title: 'Page 3' });
    expect(await sourceTree()).toEqual([]);
  });

  it('never deletes the source without a passed verification of the current copy', async () => {
    await seed();
    const id = await start();
    const s = await store();
    const { continueSiteTransfer } = await import('../../lib/site-transfer/service');
    const core = await import('../../lib/site-transfer/core');
    const tamper = async (status: string) => {
      const stored = await s.getDoc<any>(siteTransferPaths.transfer(id));
      await s.updateDoc(siteTransferPaths.transfer(id), { verification: { ...stored.verification, status } });
    };

    // Before the commit, a report that did not pass sends the transfer back to copy and verify.
    await runUntil(id, transfer => transfer.execution.step === 'revoke_access');
    const before = await sourceTree();
    await tamper('failed');
    const back = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor });
    expect(back.status).toBe(409);
    expect(back.body.code).toBe('site_transfer_not_verified');
    expect((await core.readTransfer(id)).execution!.step).toBe('copy_documents');
    expect(await sourceTree()).toEqual(before);

    // After the commit, it stops for good without removing anything.
    await runUntil(id, transfer => transfer.execution.step === 'remove_source');
    expect((await core.readTransfer(id)).execution!.committed_at).toBeTruthy();
    const committed = await sourceTree();
    await tamper('failed');
    const refused = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('site_transfer_not_verified');
    expect((refused.body.details as { retryable?: boolean }).retryable).toBe(false);
    expect((await core.readTransfer(id)).execution!.step).toBe('remove_source');
    expect(await sourceTree()).toEqual(committed);

    await tamper('passed');
    expect((await finish(id)).status).toBe(200);
    expect(await sourceTree()).toEqual([]);
  });

  it('brings a document written during the removal to the target before it deletes it', async () => {
    await seed();
    const id = await start();
    const s = await store();
    const core = await import('../../lib/site-transfer/core');
    await runUntil(id, transfer => transfer.execution.step === 'remove_source' && String(transfer.execution.cursor ?? '').startsWith('delete') && transfer.execution.counts.removed >= 1);
    const remaining = (await sourceTree()).filter(path => path.includes('/pages/'));
    expect(remaining.length).toBeGreaterThan(0);
    const later = remaining[remaining.length - 1]!;
    // A late background write to a page still to be removed, and a document created meanwhile.
    await s.updateDoc(later, { title: 'Late write' });
    await s.setDoc(`${paths.submissions(SOURCE, SITE)}/late-1`, { form_id: 'contact', status: 'complete', data: { name: 'Late' }, created_at: '2026-03-01T00:00:00Z' });

    expect((await finish(id)).status).toBe(200);
    const targetOf = later.replace(paths.site(SOURCE, SITE), paths.site(TARGET, SITE));
    expect(await s.getDoc(targetOf)).toMatchObject({ title: 'Late write' });
    expect(await s.getDoc(`${paths.submissions(TARGET, SITE)}/late-1`)).toMatchObject({ data: { name: 'Late' } });
    expect(await sourceTree()).toEqual([]);
    const done = await core.readTransfer(id);
    expect(done.verification).toMatchObject({ status: 'passed', attempt: 1 });
    expect(done.execution!.counts.reconciled).toBeGreaterThanOrEqual(2);
    expect((await core.listTransferAudit(SOURCE, id)).map(entry => entry.event)).toContain('reconciled');
  });

  async function publishedSource() {
    await seed();
    const s = await store();
    await s.updateDoc(paths.site(SOURCE, SITE), { git_repository: 'shop-site', domain_status: 'live' });
    await s.setDoc('organizations/source-org/publishing_connections/github', { status: 'connected', github: { app_id: '1', installation_id: '9', account_id: '7', owner: 'agency-gh' } });
  }

  async function upkeepSeams(prune: { settled: boolean }) {
    const { siteTransferCleanupRuntime } = await import('../../lib/site-transfer/upkeep');
    const { generatedRepositoryDescription } = await import('../../lib/publishing/site-repository');
    const calls: string[] = [];
    let exists = true;
    vi.spyOn(siteTransferCleanupRuntime, 'github').mockImplementation(async () => ({
      owner: 'agency-gh',
      client: (async (route: string, options: { method?: string } = {}) => {
        calls.push(`${options.method ?? 'GET'} ${route}`);
        if (options.method === 'DELETE') { exists = false; return null; }
        return exists ? { description: generatedRepositoryDescription(SOURCE, SITE) } : null;
      }) as never,
    }));
    vi.spyOn(siteTransferCleanupRuntime, 'pruneBulkRedirects').mockImplementation(async () => prune.settled);
    return calls;
  }

  it('keeps what serves the published site until the target serves it, and reports what it cannot remove', async () => {
    await publishedSource();
    const prune = { settled: false };
    const calls = await upkeepSeams(prune);
    const t = await tokens();
    const created = await propose(t.owner);
    const id = created.json.transfer.id;
    expect((await acceptAndFinish(t.towner, id)).status).toBe(200);
    const core = await import('../../lib/site-transfer/core');
    const { runSiteTransferUpkeep } = await import('../../lib/site-transfer/upkeep');
    const byKind = (transfer: any) => Object.fromEntries(transfer.cleanup.items.map((item: any) => [item.kind, item]));

    let transfer = await core.readTransfer(id);
    expect(transfer.cleanup).toMatchObject({ status: 'waiting_for_target', serving_released: null, plan: { live_custom_host: 'shop.example.test', git_repository: { owner: 'agency-gh', name: 'shop-site' } } });
    expect(byKind(transfer)).toMatchObject({
      source_documents: { status: 'removed' }, git_repository: { status: 'waiting' }, pages_project: { status: 'waiting', instruction: expect.stringContaining('Cloudflare') },
      bulk_redirects: { status: 'waiting' }, forwarding_alias: { status: 'waiting' }, backup: { status: 'waiting' },
    });
    // The upkeep is scheduled.
    const { workPath } = await import('../../lib/scheduling');
    const work = await (await store()).getDoc<any>(workPath(siteTransferPaths.upkeep(SOURCE, id), 'site_transfer_upkeep'));
    expect(work).toMatchObject({ kind: 'site_transfer_upkeep', payload: { transfer_id: id } });
    const { executeScheduledWork } = await import('../../lib/scheduling/worker');
    await executeScheduledWork(workPath(siteTransferPaths.upkeep(SOURCE, id), 'site_transfer_upkeep').split('/').pop()!, undefined, new Date(work.due_at + 1));
    const next = await (await store()).getDoc<any>(workPath(siteTransferPaths.upkeep(SOURCE, id), 'site_transfer_upkeep'));
    expect(next.due_at).toBeGreaterThan(work.due_at);
    expect(next.due_at).toBeLessThan(Number.MAX_SAFE_INTEGER);

    // The target publishes, but the custom domain still points at the source's deployment.
    const now = Date.now();
    const published = new Date(now + 60_000).toISOString();
    await (await store()).setDoc(`${paths.deploys(TARGET, SITE)}/d1`, { status: 'succeeded', environment: 'production', started_at: published, finished_at: published });
    transfer = await runSiteTransferUpkeep(id, { now: now + 120_000 });
    expect(transfer.cleanup!.status).toBe('waiting_for_target');
    expect(calls).toEqual([]);

    // Only the source confirms the domain moved, only with the domain named, and only once the live check finds it moved.
    expect(transfer.cleanup!.plan.served_hosts).toEqual(['shop.example.test']);
    expect(transfer.cleanup!.plan.release_snapshot).toMatchObject({ website_hosts: ['shop.example.test'] });
    expect((await action('confirm_domain_moved', t.towner, id, { confirm: true, domain: 'shop.example.test' }, TARGET)).status).toBe(403);
    expect((await action('confirm_domain_moved', t.owner, id, { confirm: true }, SOURCE)).status).toBe(400);
    const { siteTransferCleanupRuntime } = await import('../../lib/site-transfer/upkeep');
    const live = vi.spyOn(siteTransferCleanupRuntime, 'domainMoved').mockResolvedValue({ allowed: false, status: 409, code: 'domain_still_serving_site', message: 'shop.example.test still serves this deployment.', host: 'shop.example.test' } as never);
    const still = await action('confirm_domain_moved', t.owner, id, { confirm: true, domain: 'shop.example.test', reason: 'Moved to another host' }, SOURCE);
    expect(still.status).toBe(409);
    expect(still.json.code).toBe('domain_still_serving_site');
    expect((await core.readTransfer(id)).cleanup!.domain_moved_confirmed ?? null).toBeNull();
    expect(calls).toEqual([]);
    live.mockResolvedValue({ allowed: true, nothing_held: false });
    const confirmed = await action('confirm_domain_moved', t.owner, id, { confirm: true, domain: 'shop.example.test', reason: 'Moved to another host' }, SOURCE);
    expect(confirmed.status).toBe(200);
    transfer = await core.readTransfer(id);
    expect(transfer.cleanup).toMatchObject({ status: 'remaining', serving_released: { reason: 'confirmed' } });
    expect(calls).toEqual(['GET /repos/agency-gh/shop-site', 'DELETE /repos/agency-gh/shop-site']);
    expect(byKind(transfer)).toMatchObject({
      git_repository: { status: 'removed' },
      pages_project: { status: 'remaining', instruction: expect.stringContaining('Delete the project') },
      bulk_redirects: { status: 'remaining', instruction: expect.stringContaining('Bulk Redirect') },
    });
    expect(confirmed.json.message).toContain('could not be removed');

    // Continuing tries again; what is settled now goes, and it is still not clean.
    prune.settled = true;
    const again = await action('continue', t.towner, id);
    expect(again.status).toBe(200);
    transfer = await core.readTransfer(id);
    expect(byKind(transfer)).toMatchObject({ bulk_redirects: { status: 'removed' }, pages_project: { status: 'remaining' } });
    expect(transfer.cleanup!.status).toBe('remaining');
    expect(transfer.cleanup!.next_run_at).not.toBeNull();
  });

  it('does not take a repository outside the selected repositories for deleted', async () => {
    await publishedSource();
    await upkeepSeams({ settled: true });
    const { siteTransferCleanupRuntime } = await import('../../lib/site-transfer/upkeep');
    const { generatedRepositoryDescription } = await import('../../lib/publishing/site-repository');
    let selected = false;
    const calls: string[] = [];
    vi.spyOn(siteTransferCleanupRuntime, 'github').mockImplementation(async () => ({ owner: 'agency-gh', client: (async (route: string, options: { method?: string } = {}) => {
      calls.push(`${options.method ?? 'GET'} ${route}`);
      if (route.startsWith('/installation/repositories')) return { total_count: 1, repository_selection: 'selected', repositories: [] };
      if (options.method === 'DELETE') return null;
      return selected ? { description: generatedRepositoryDescription(SOURCE, SITE) } : null;
    }) as never }));
    const t = await tokens();
    const id = (await propose(t.owner)).json.transfer.id;
    expect((await acceptAndFinish(t.towner, id)).status).toBe(200);
    const s = await store();
    const { runSiteTransferUpkeep } = await import('../../lib/site-transfer/upkeep');
    const { siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
    const now = Date.now();
    const published = new Date(now + 60_000).toISOString();
    await s.setDoc(`${paths.deploys(TARGET, SITE)}/d1`, { status: 'succeeded', environment: 'production', started_at: published, finished_at: published });
    await s.setDoc(siteDomainConfigPath(TARGET, SITE), { active: { website_host: 'shop.example.test' } });
    const item = (transfer: any) => transfer.cleanup.items.find((entry: any) => entry.kind === 'git_repository');
    let transfer = await runSiteTransferUpkeep(id, { now: now + 120_000 });
    expect(item(transfer)).toMatchObject({ status: 'remaining', message: expect.stringContaining('not among the repositories Typeroll can access in agency-gh'),
      instruction: expect.stringContaining('add it to the repositories Typeroll can access') });
    expect(calls).not.toContain('DELETE /repos/agency-gh/shop-site');
    // Selected on GitHub: the next run deletes it.
    selected = true;
    transfer = await runSiteTransferUpkeep(id, { now: now + 240_000 });
    expect(item(transfer)).toMatchObject({ status: 'removed' });
    expect(calls).toContain('DELETE /repos/agency-gh/shop-site');
  });

  it('releases serving resources once the target serves the custom domain, then retires forwarding and the backup', async () => {
    await publishedSource();
    await upkeepSeams({ settled: true });
    const t = await tokens();
    const created = await propose(t.owner);
    const id = created.json.transfer.id;
    expect((await acceptAndFinish(t.towner, id)).status).toBe(200);
    const s = await store();
    const { runSiteTransferUpkeep, runScheduledSiteTransferUpkeep } = await import('../../lib/site-transfer/upkeep');
    const { siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
    const now = Date.now();
    const published = new Date(now + 60_000).toISOString();
    await s.setDoc(`${paths.deploys(TARGET, SITE)}/d1`, { status: 'succeeded', environment: 'production', started_at: published, finished_at: published });
    await s.setDoc(siteDomainConfigPath(TARGET, SITE), { active: { website_host: 'shop.example.test' } });
    let transfer = await runSiteTransferUpkeep(id, { now: now + 120_000 });
    expect(transfer.cleanup!.serving_released).toMatchObject({ reason: 'target_serves' });
    const parts = await s.listDocs(siteTransferPaths.backupParts(SOURCE, id));
    expect(parts.length).toBeGreaterThan(0);

    // 31 days on: forwarding ended (the id stays reserved) and the backup's retention is over.
    const later = now + 31 * 86_400_000;
    expect(await runScheduledSiteTransferUpkeep(id, later)).not.toBeNull();
    transfer = await (await import('../../lib/site-transfer/core')).readTransfer(id);
    const items = Object.fromEntries(transfer.cleanup!.items.map(item => [item.kind, item]));
    expect(items.forwarding_alias.status).toBe('removed');
    expect(items.backup.status).toBe('removed');
    expect(transfer.backup).toMatchObject({ status: 'deleted' });
    expect(await s.listDocs(siteTransferPaths.backupParts(SOURCE, id))).toEqual([]);
    expect(await s.getDoc(siteTransferPaths.hold(SOURCE, SITE))).toMatchObject({ kind: 'retired' });
    const { resolveSiteForwarding } = await import('../../lib/site-transfer/forwarding');
    expect(await resolveSiteForwarding(SOURCE, SITE, later)).toBeNull();
    // The Pages project could not be proven Typeroll's: still remaining, never clean.
    expect(transfer.cleanup!.status).toBe('remaining');
  });
});

describe('private apps of trusted developers', () => {
  const APP_PATH = paths.extension('acme', 'acme-app');
  async function seedPrivateApp(lists: { allowed_site_ids?: string[]; allowed_org_ids?: string[] }) {
    await (await store()).setDoc(APP_PATH, {
      developer_org_id: 'acme', name: 'Acme', distribution: 'private', status: 'active', client_id: 'c', trusted_origins: [],
      created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', ...lists,
    });
  }
  // The deployment's site transfer hook, as the portal Worker registers it: in effect only while a service is bound.
  let bound: { siteTransferred: () => Promise<void> } | null = null;
  let removeHook: (() => void) | null = null;
  beforeEach(async () => {
    const { registerSiteTransferHook, serviceSiteTransferHook } = await import('../../lib/site-transfer/hooks');
    bound = { siteTransferred: async () => {} };
    removeHook = registerSiteTransferHook('deployment', serviceSiteTransferHook(() => bound, () => 'https://portal.test'));
  });
  afterEach(() => { delete process.env.TYPEROLL_TRUSTED_APP_DEVELOPER_ORGS; removeHook?.(); removeHook = null; });

  it('moves the site grant of a trusted developer\'s private app with the site, and says so in the inventory', async () => {
    process.env.TYPEROLL_TRUSTED_APP_DEVELOPER_ORGS = 'acme';
    await seed();
    await seedPrivateApp({ allowed_site_ids: [`${SOURCE}/${SITE}`, 'elsewhere/blog'] });
    const t = await tokens();
    const inventory = await siteRoute('GET', t.owner, { query: { target_organization_id: TARGET } });
    expect(inventory.json.needs_reconnect.find((item: { kind: string }) => item.kind === 'private_app').message).toContain('follows the site');
    const created = await propose(t.owner);
    expect((await acceptAndFinish(t.towner, created.json.transfer.id)).status).toBe(200);
    const app = await (await store()).getDoc<any>(APP_PATH);
    expect(app.allowed_site_ids).toEqual(['elsewhere/blog', `${TARGET}/${SITE}`]);
    expect(app.allowed_org_ids).toBeUndefined();
    const { listTransferAudit } = await import('../../lib/site-transfer/core');
    expect((await listTransferAudit(TARGET, created.json.transfer.id)).map(entry => entry.detail)).toContainEqual(expect.stringContaining('acme-app'));
  });

  it('leaves the grants of other developers\' private apps to their developer', async () => {
    await seed();
    await seedPrivateApp({ allowed_site_ids: [`${SOURCE}/${SITE}`], allowed_org_ids: [SOURCE] });
    const t = await tokens();
    const inventory = await siteRoute('GET', t.owner, { query: { target_organization_id: TARGET } });
    expect(inventory.json.needs_reconnect.find((item: { kind: string }) => item.kind === 'private_app').message).toContain('has to allow the site');
    const created = await propose(t.owner);
    expect((await acceptAndFinish(t.towner, created.json.transfer.id)).status).toBe(200);
    const app = await (await store()).getDoc<any>(APP_PATH);
    expect(app.allowed_site_ids).toEqual([`${SOURCE}/${SITE}`]);
    expect(app.allowed_org_ids).toEqual([SOURCE]);
  });

  it('retries the step when the developer changes the list during the move', async () => {
    process.env.TYPEROLL_TRUSTED_APP_DEVELOPER_ORGS = 'acme';
    await seed();
    await seedPrivateApp({ allowed_org_ids: [SOURCE] });
    const t = await tokens();
    const created = await propose(t.owner);
    const s = await store();
    const original = s.compareAndUpdateDoc.bind(s);
    let raced = false;
    vi.spyOn(s, 'compareAndUpdateDoc').mockImplementation(async (path: string, check: any, data: any) => {
      if (path === APP_PATH && !raced) {
        raced = true;
        await s.updateDoc(APP_PATH, { allowed_site_ids: ['elsewhere/blog'] });
      }
      return original(path, check, data);
    });
    const stopped = await acceptAndFinish(t.towner, created.json.transfer.id);
    expect(stopped.status).toBe(503);
    expect(stopped.json.code).toBe('site_transfer_app_grant_conflict');
    let reply = await action('continue', t.towner, created.json.transfer.id);
    for (let i = 0; i < 20 && reply.status === 202; i++) reply = await action('continue', t.towner, created.json.transfer.id);
    expect(reply.status).toBe(200);
    const app = await s.getDoc<any>(APP_PATH);
    expect(app.allowed_site_ids).toEqual(['elsewhere/blog', `${TARGET}/${SITE}`]);
    expect(app.allowed_org_ids).toEqual([SOURCE]);
  });

  it('is blocked in the inventory, at proposal and at acceptance while no site transfer hook is in effect', async () => {
    process.env.TYPEROLL_TRUSTED_APP_DEVELOPER_ORGS = 'acme';
    await seed();
    await seedPrivateApp({ allowed_site_ids: [`${SOURCE}/${SITE}`] });
    const t = await tokens();
    // Registered but not bound counts as no hook (Typeroll Cloud before the hook switch).
    bound = null;
    const inventory = await siteRoute('GET', t.owner, { query: { target_organization_id: TARGET } });
    expect(inventory.status).toBe(200);
    const blocker = inventory.json.blockers.find((item: { code: string }) => item.code === 'site_transfer_hook_required');
    expect(blocker.message).toContain('acme-app');
    expect(blocker.details).toEqual({ apps: [{ installation_id: 'inst-1', extension_id: 'acme-app', developer_org_id: 'acme' }] });
    expect(inventory.json.confirm).toBeUndefined();
    const refused = await siteRoute('POST', t.owner, { body: { target_organization_id: TARGET, submissions: 'follow', confirm_digest: inventory.json.digest } });
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ code: 'site_transfer_blocked', details: { blockers: [expect.objectContaining({ code: 'site_transfer_hook_required' })] } });
    // Proposed while the hook was bound, accepted after it went away: refused, nothing moved.
    bound = { siteTransferred: async () => {} };
    const created = await propose(t.owner);
    bound = null;
    const view = await readTransfer(t.towner, created.json.transfer.id);
    const accepted = await action('accept', t.towner, created.json.transfer.id, { confirm_digest: view.json.digest });
    expect(accepted.status).toBe(409);
    expect(accepted.json.details.blockers).toContainEqual(expect.objectContaining({ code: 'site_transfer_hook_required' }));
    expect(await (await store()).getDoc(paths.site(TARGET, SITE))).toBeNull();
  });

  it('waits before the point of no return when the hook goes away, and goes on past it', async () => {
    process.env.TYPEROLL_TRUSTED_APP_DEVELOPER_ORGS = 'acme';
    await seed();
    await seedPrivateApp({ allowed_site_ids: [`${SOURCE}/${SITE}`] });
    const t = await tokens();
    const created = await propose(t.owner);
    const id = created.json.transfer.id;
    const { acceptSiteTransfer, continueSiteTransfer } = await import('../../lib/site-transfer/service');
    const actor = { kind: 'org_member' as const, id: 'towner', role: 'owner' as const, via: 'api' as const };
    expect((await acceptSiteTransfer({ transferId: id, orgId: TARGET, actor, body: { confirm_digest: created.json.transfer.digest }, run: { budget: 1 } })).status).toBe(202);
    bound = null;
    const waiting = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor });
    expect(waiting.status).toBe(409);
    expect(waiting.body).toMatchObject({ code: 'site_transfer_hook_required', details: { retryable: false, apps: [expect.objectContaining({ extension_id: 'acme-app' })] } });
    const { readTransfer: stored } = await import('../../lib/site-transfer/core');
    expect((await stored(id)).execution!.committed_at ?? null).toBeNull();
    // Bound again: it runs on, and once past the point of no return a missing hook no longer stops it.
    bound = { siteTransferred: async () => {} };
    let outcome = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor, run: { budget: 1 } });
    for (let i = 0; i < 400 && outcome.status === 202 && !(await stored(id)).execution!.committed_at; i++) outcome = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor, run: { budget: 1 } });
    expect((await stored(id)).execution!.committed_at).toBeTruthy();
    bound = null;
    for (let i = 0; i < 100 && (await stored(id)).status === 'executing'; i++) await continueSiteTransfer({ transferId: id, orgId: TARGET, actor });
    expect((await stored(id)).status).toBe('completed');
  });

  it('does not affect a site without apps of trusted developers, even with no hook', async () => {
    await seed();
    await seedPrivateApp({ allowed_site_ids: [`${SOURCE}/${SITE}`] });
    bound = null;
    removeHook?.(); removeHook = null;
    const t = await tokens();
    const inventory = await siteRoute('GET', t.owner, { query: { target_organization_id: TARGET } });
    expect(inventory.json.blockers).toEqual([]);
    const created = await propose(t.owner);
    expect((await acceptAndFinish(t.towner, created.json.transfer.id)).status).toBe(200);
  });
});
