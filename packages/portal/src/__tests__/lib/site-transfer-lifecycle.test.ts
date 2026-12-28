// The lifecycle of a site transfer around the copy (lib/site-transfer):
// cancelling until the point of no return and rolling back, continuing by
// itself through scheduled work, revoking access only after the
// verification, the backup's retention, releasing what serves the published
// site only when every host moved, the media sweep's refusals, and the
// backup download's refusals.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { MAIN_VERSION_ID, SITE_TRANSFER_STEPS as SITE_STEPS, paths, siteTransferPaths } from '@typeroll/shared';
import type { Site } from '@typeroll/shared';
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

// The media sweep of the upkeep, replaceable per test (net/s3-batch.ts).
const sweepSeam = vi.hoisted(() => ({ fn: null as null | ((...args: unknown[]) => unknown) }));
vi.mock('../../lib/net/s3-batch', async importOriginal => {
  const actual = await importOriginal<typeof import('../../lib/net/s3-batch')>();
  return { ...actual, sweepPrefix: (...args: Parameters<typeof actual.sweepPrefix>) => sweepSeam.fn ? sweepSeam.fn(...args) as ReturnType<typeof actual.sweepPrefix> : actual.sweepPrefix(...args) };
});


const DAY = 86_400_000;
const actor = { kind: 'org_member' as const, id: 'towner', role: 'owner' as const, via: 'api' as const };

async function core() { return import('../../lib/site-transfer/core'); }
async function stored(id: string) { return (await core()).readTransfer(id); }
async function events(id: string) { return (await (await core()).listTransferAudit(SOURCE, id)).map(entry => entry.event); }

/** Propose and accept with a budget of one operation, so the transfer stops after its first slice. */
async function start(submissions = 'follow'): Promise<string> {
  const t = await tokens();
  const created = await propose(t.owner, submissions);
  const { acceptSiteTransfer } = await import('../../lib/site-transfer/service');
  const accepted = await acceptSiteTransfer({ transferId: created.json.transfer.id, orgId: TARGET, actor, body: { confirm_digest: created.json.transfer.digest }, run: { budget: 1 } });
  expect(accepted.status).toBe(202);
  return created.json.transfer.id;
}

async function runUntil(id: string, stop: (transfer: any) => boolean) {
  const { continueSiteTransfer } = await import('../../lib/site-transfer/service');
  for (let i = 0; i < 500; i++) {
    const transfer = await stored(id);
    if (stop(transfer)) return transfer;
    const outcome = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor, run: { budget: 1 } });
    if (outcome.status !== 202 && outcome.status !== 200) throw new Error(`stopped: ${JSON.stringify(outcome.body)}`);
  }
  throw new Error('never reached');
}

async function finish(id: string, run: Record<string, unknown> = {}) {
  const { continueSiteTransfer } = await import('../../lib/site-transfer/service');
  let outcome = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor, run });
  for (let i = 0; i < 100 && outcome.status === 202; i++) outcome = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor, run });
  return outcome;
}

async function tree(org: string, site = SITE) { return (await store()).listTree!(paths.site(org, site)); }

/** Post the contact form with a token signed for the source's identity. */
async function postForm(name: string) {
  const { signFormToken } = await import('../../lib/forms-signing');
  const { POST: submit } = await import('../../pages/api/forms/submit');
  const body = new FormData();
  body.set('_token', signFormToken(SOURCE, SITE, 'contact'));
  body.set('_protocol', '1');
  body.set('name', name);
  return submit({ request: new Request('http://localhost/api/forms/submit', { method: 'POST', headers: { 'x-forwarded-for': '10.0.0.21', accept: 'application/json' }, body }) } as never) as Promise<Response>;
}

async function scheduled(source: string, kind: 'site_transfer_run' | 'site_transfer_upkeep') {
  const { workPath } = await import('../../lib/scheduling');
  return (await store()).getDoc<{ kind: string; due_at: number; payload: Record<string, unknown> }>(workPath(source, kind));
}

async function runScheduled(source: string, kind: 'site_transfer_run' | 'site_transfer_upkeep', at: number) {
  const { workPath } = await import('../../lib/scheduling');
  const { executeScheduledWork } = await import('../../lib/scheduling/worker');
  await executeScheduledWork(workPath(source, kind).split('/').pop()!, undefined, new Date(at));
}

describe('cancelling an executing transfer', () => {
  it('rolls back before the point of no return: the target copy goes, the source is unfrozen and gets the posts held meanwhile', async () => {
    await seed();
    const t = await tokens();
    const s = await store();
    const id = await start();
    // Past the copy and the target's indexes: the verification has begun.
    await runUntil(id, transfer => transfer.execution.step === 'verify');
    const source = await tree(SOURCE);
    expect(await s.getDoc(paths.site(TARGET, SITE))).not.toBeNull();
    expect(await s.getDoc(paths.userSiteMembership('person', TARGET, SITE))).not.toBeNull();
    expect((await readTransfer(t.towner, id)).json).toMatchObject({ cancellable: true });
    // A visitor posts the form while the site is frozen: it is held.
    expect((await postForm('Grace')).status).toBe(200);
    expect((await s.listDocs<{ data: { name: string } }>(paths.submissions(SOURCE, SITE))).map(item => item.data.name)).not.toContain('Grace');

    const before = Date.now();
    const cancelled = await action('cancel', t.towner, id, { reason: 'Wrong site' });
    expect([200, 202]).toContain(cancelled.status);
    expect(['cancelled', 'cancelling']).toContain(cancelled.json.status);
    let transfer = await stored(id);
    for (let i = 0; i < 20 && transfer.status === 'executing'; i++) { await action('continue', t.owner, id, {}, SOURCE); transfer = await stored(id); }

    expect(transfer.status).toBe('cancelled');
    expect(transfer.cancel_requested).toMatchObject({ actor: { id: 'towner' }, reason: 'Wrong site' });
    expect(transfer.execution!.committed_at ?? null).toBeNull();
    // The target holds nothing of the site.
    expect(await s.getDoc(paths.site(TARGET, SITE))).toBeNull();
    expect(await tree(TARGET)).toEqual([]);
    expect(await s.getDoc(`site_owners/${TARGET}:${SITE}`)).toBeNull();
    expect(await s.getDoc(paths.userSiteMembership('person', TARGET, SITE))).toBeNull();
    expect(await s.getDoc(paths.orgSiteMemberIndexEntry(TARGET, SITE, 'person'))).toBeNull();
    expect(await s.getDoc(siteTransferPaths.hold(SOURCE, SITE))).toBeNull();
    expect(await s.getDoc(siteTransferPaths.hold(TARGET, SITE))).toBeNull();
    // The source is as it was, unfrozen, with the held post.
    expect((await s.getDoc<Site>(paths.site(SOURCE, SITE)))?.transfer ?? null).toBeNull();
    const after = await tree(SOURCE);
    expect(after.filter(path => !path.startsWith(paths.submissions(SOURCE, SITE)))).toEqual(source.filter(path => !path.startsWith(paths.submissions(SOURCE, SITE))));
    expect((await s.listDocs<{ data: { name: string } }>(paths.submissions(SOURCE, SITE))).map(item => item.data.name)).toEqual(expect.arrayContaining(['Ada', 'Grace']));
    expect(transfer.held_posts).toMatchObject({ held: 1, delivered: 1, failed: 0 });
    expect(await events(id)).toEqual(expect.arrayContaining(['cancel_requested', 'rolled_back']));
    // The backup is kept for 30 days from the cancellation, and the upkeep that deletes it is scheduled.
    const expires = Date.parse(transfer.backup!.expires_at);
    expect(expires).toBeGreaterThanOrEqual(before + 30 * DAY);
    expect(expires).toBeLessThanOrEqual(Date.now() + 30 * DAY);
    const upkeep = await scheduled(siteTransferPaths.upkeep(SOURCE, id), 'site_transfer_upkeep');
    expect(upkeep).toMatchObject({ kind: 'site_transfer_upkeep', payload: { transfer_id: id } });
    expect(Math.abs(upkeep!.due_at - expires)).toBeLessThan(60 * 60_000);
    // A second cancel is a result, not a second rollback.
    expect((await action('cancel', t.owner, id, {}, SOURCE)).json.code).toBe('site_transfer_cancelled');
  }, 20_000); // The first test in the file also pays for loading the transfer code and the interface catalogs.

  it('lets the source cancel too, and deletes the backup of a cancelled transfer once its retention ends', async () => {
    await seed();
    const t = await tokens();
    const s = await store();
    const id = await start();
    await runUntil(id, transfer => transfer.execution.step === 'copy_documents');
    const cancelled = await action('cancel', t.owner, id, {}, SOURCE);
    expect(['cancelled', 'cancelling']).toContain(cancelled.json.status);
    expect((await finish(id)).body.status).toBe('cancelled');
    const transfer = await stored(id);
    expect(transfer.status).toBe('cancelled');
    expect(await s.listDocs(siteTransferPaths.backupParts(SOURCE, id))).not.toEqual([]);

    const { runScheduledSiteTransferUpkeep } = await import('../../lib/site-transfer/upkeep');
    const now = Date.now();
    // Within the retention it is kept, and the next run is at its end.
    const next = await runScheduledSiteTransferUpkeep(id, now + DAY);
    expect(next).toBe(Date.parse(transfer.backup!.expires_at));
    expect((await stored(id)).backup!.status).toBe('verified');
    // After it, it is deleted.
    expect(await runScheduledSiteTransferUpkeep(id, now + 31 * DAY)).toBeNull();
    expect((await stored(id)).backup).toMatchObject({ status: 'deleted' });
    expect(await s.listDocs(siteTransferPaths.backupParts(SOURCE, id))).toEqual([]);
    expect(await events(id)).toContain('backup_deleted');
  });

  it('refuses to cancel once the transfer has committed, and changes nothing', async () => {
    await seed();
    const t = await tokens();
    const id = await start();
    const at = await runUntil(id, transfer => transfer.execution.step === 'remove_source');
    expect(at.execution!.committed_at).toBeTruthy();
    expect((await readTransfer(t.towner, id)).json).toMatchObject({ cancellable: false });
    const before = await tree(SOURCE);
    for (const [token, org] of [[t.towner, TARGET], [t.owner, SOURCE]] as const) {
      const refused = await action('cancel', token, id, { reason: 'Too late' }, org);
      expect(refused.status).toBe(409);
      expect(refused.json.code).toBe('site_transfer_committed');
    }
    const { requestSiteTransferCancel } = await import('../../lib/site-transfer/execute');
    await expect(requestSiteTransferCancel(id, actor, null)).rejects.toMatchObject({ code: 'site_transfer_committed' });
    const transfer = await stored(id);
    expect(transfer.cancel_requested ?? null).toBeNull();
    expect(await tree(SOURCE)).toEqual(before);
    expect(await events(id)).not.toContain('cancel_requested');
    expect((await finish(id)).status).toBe(200);
    expect((await stored(id)).status).toBe('completed');
  });

  it('records a cancellation while another run holds the transfer, and rolls back on the next run', async () => {
    await seed();
    const t = await tokens();
    const s = await store();
    const id = await start();
    await runUntil(id, transfer => transfer.execution.step === 'copy_documents');
    const current = await s.getDoc<any>(siteTransferPaths.transfer(id));
    await s.updateDoc(siteTransferPaths.transfer(id), { execution: { ...current.execution, lease_id: 'other-run', lease_until: Date.now() + 60_000 } });
    const cancelled = await action('cancel', t.towner, id, { reason: 'Changed our minds' });
    expect(cancelled.status).toBe(202);
    expect(cancelled.json.status).toBe('cancelling');
    expect((await stored(id)).cancel_requested).toMatchObject({ reason: 'Changed our minds' });
    expect((await scheduled(siteTransferPaths.run(SOURCE, id), 'site_transfer_run'))!.due_at).toBeLessThan(Number.MAX_SAFE_INTEGER);
    const after = await s.getDoc<any>(siteTransferPaths.transfer(id));
    await s.updateDoc(siteTransferPaths.transfer(id), { execution: { ...after.execution, lease_until: 0 } });
    expect((await finish(id)).body.status).toBe('cancelled');
    expect(await s.getDoc(paths.site(TARGET, SITE))).toBeNull();
  });

  it('lets a cancellation that lands while the run commits win: the commit fails and the transfer rolls back', async () => {
    await seed();
    const s = await store();
    const id = await start();
    await runUntil(id, transfer => transfer.execution.step === 'revoke_access');
    const path = siteTransferPaths.transfer(id);
    const original = s.compareAndUpdateDoc.bind(s);
    let landed = false;
    vi.spyOn(s, 'compareAndUpdateDoc').mockImplementation((async (docPath: string, condition: never, patch: any) => {
      // The cancellation is written between the run's read and its commit.
      if (!landed && docPath === path && patch?.execution?.committed_at) {
        landed = true;
        await s.updateDoc(path, { cancel_requested: { at: new Date().toISOString(), actor, reason: 'Raced' } });
      }
      return original(docPath, condition, patch);
    }) as never);
    const { continueSiteTransfer } = await import('../../lib/site-transfer/service');
    const outcome = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor, run: { budget: 1 } });
    expect(landed).toBe(true);
    expect(outcome.body.status).toBe('cancelling');
    expect((await stored(id)).execution!.committed_at ?? null).toBeNull();
    vi.restoreAllMocks();
    expect((await finish(id)).body.status).toBe('cancelled');
    expect(await s.getDoc(paths.site(TARGET, SITE))).toBeNull();
    expect((await s.getDoc<Site>(paths.site(SOURCE, SITE)))?.transfer ?? null).toBeNull();
    expect(await s.getDoc(paths.page(SOURCE, SITE, 'page-3'))).toMatchObject({ title: 'Page 3' });
  });
});

describe('continuing by itself', () => {
  it('schedules the next slice after each run and finishes through scheduled work alone', async () => {
    await seed();
    const s = await store();
    const before = Date.now();
    const id = await start();
    const source = siteTransferPaths.run(SOURCE, id);
    let work = await scheduled(source, 'site_transfer_run');
    expect(work).toMatchObject({ kind: 'site_transfer_run', payload: { transfer_id: id } });
    // A slice that stopped part-way continues 30 seconds later.
    expect(work!.due_at).toBeGreaterThanOrEqual(before + 30_000);
    expect(work!.due_at).toBeLessThanOrEqual(Date.now() + 30_000);
    for (let i = 0; i < 50 && (await stored(id)).status === 'executing'; i++) {
      work = await scheduled(source, 'site_transfer_run');
      expect(work!.due_at).toBeLessThan(Number.MAX_SAFE_INTEGER);
      await runScheduled(source, 'site_transfer_run', work!.due_at + 1);
    }
    expect((await stored(id)).status).toBe('completed');
    expect(await s.getDoc(paths.site(TARGET, SITE))).not.toBeNull();
    // Nothing is left to run.
    expect((await scheduled(source, 'site_transfer_run'))!.due_at).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('looks again in two minutes while it waits for something, and in thirty when it cannot go on by itself', async () => {
    await seed();
    const s = await store();
    const id = await start();
    const source = siteTransferPaths.run(SOURCE, id);
    const { runSiteTransfer } = await import('../../lib/site-transfer/execute');
    // A publication holds the site: retryable.
    await s.setDoc(`${paths.site(SOURCE, SITE)}/publishing_targets/production`, { job_id: 'job-1', lease_until: 0 });
    await runUntil(id, transfer => transfer.execution.step === 'drain' || transfer.execution.step === 'backup');
    let now = Date.now();
    const waiting = await runSiteTransfer(id, { now: () => now });
    if ((await stored(id)).execution!.step === 'drain') {
      expect(waiting.body.code).toBe('publication_in_progress');
      expect((await scheduled(source, 'site_transfer_run'))!.due_at).toBe(now + 2 * 60_000);
    }
    await s.updateDoc(`${paths.site(SOURCE, SITE)}/publishing_targets/production`, { job_id: null });
    // Past the point of no return, a verification that did not pass stops it for a person.
    await runUntil(id, transfer => transfer.execution.step === 'remove_source');
    const current = await s.getDoc<any>(siteTransferPaths.transfer(id));
    await s.updateDoc(siteTransferPaths.transfer(id), { verification: { ...current.verification, status: 'failed' } });
    now = Date.now();
    const stopped = await runSiteTransfer(id, { now: () => now });
    expect(stopped.body.code).toBe('site_transfer_not_verified');
    expect((await scheduled(source, 'site_transfer_run'))!.due_at).toBe(now + 30 * 60_000);
    await s.updateDoc(siteTransferPaths.transfer(id), { verification: current.verification });
    expect((await finish(id)).status).toBe(200);
  });

  it('keeps a next run scheduled when a run stops on an unexpected error', async () => {
    await seed();
    const s = await store();
    const id = await start();
    const source = siteTransferPaths.run(SOURCE, id);
    await (await import('../../lib/scheduling')).putScheduledWork({ kind: 'site_transfer_run', source, due_at: Number.MAX_SAFE_INTEGER - 1, payload: { transfer_id: id } });
    const original = s.getDoc.bind(s);
    vi.spyOn(s, 'getDoc').mockImplementation((async (docPath: string) => {
      if (docPath === paths.site(SOURCE, SITE)) throw new Error('store unavailable');
      return original(docPath);
    }) as never);
    const { runSiteTransfer } = await import('../../lib/site-transfer/execute');
    const now = Date.now();
    await expect(runSiteTransfer(id, { now: () => now })).rejects.toThrow('store unavailable');
    vi.restoreAllMocks();
    expect((await scheduled(source, 'site_transfer_run'))!.due_at).toBe(now + 2 * 60_000);
    expect((await finish(id)).status).toBe(200);
  });

  it('waits two minutes while a publication holds the source at the drain', async () => {
    await seed();
    const s = await store();
    await s.setDoc(`${paths.site(SOURCE, SITE)}/publishing_targets/production`, { job_id: 'job-1', lease_until: 0 });
    const t = await tokens();
    const created = await propose(t.owner);
    const { acceptSiteTransfer } = await import('../../lib/site-transfer/service');
    const now = Date.now();
    const accepted = await acceptSiteTransfer({ transferId: created.json.transfer.id, orgId: TARGET, actor, body: { confirm_digest: created.json.transfer.digest }, run: { now: () => now } });
    expect(accepted.body.code).toBe('publication_in_progress');
    expect((await scheduled(siteTransferPaths.run(SOURCE, created.json.transfer.id), 'site_transfer_run'))!.due_at).toBe(now + 2 * 60_000);
  });
});

describe('the order of the steps', () => {
  it('revokes access in the source only after the verification passed', async () => {
    await seed();
    const t = await tokens();
    expect(SITE_STEPS.indexOf('revoke_access')).toBe(SITE_STEPS.indexOf('verify') + 1);
    const id = await start();
    const { requireApiKey } = await import('../../lib/api-auth');
    const read = () => requireApiKey(new Request(`https://portal.test/api/v1/sites/${SITE}/pages`, { headers: { authorization: `Bearer ${t.siteKey}` } }), SITE);
    await runUntil(id, transfer => transfer.execution.step === 'verify');
    expect((await read()).ok).toBe(true);
    const verified = await runUntil(id, transfer => transfer.execution.step === 'revoke_access');
    expect(verified.verification!.status).toBe('passed');
    expect((await read()).ok).toBe(true);
    await runUntil(id, transfer => transfer.execution.step === 'remove_source');
    expect((await read()).ok).toBe(false);
  });
});

describe('the backup\'s retention', () => {
  it('counts 30 days from the completion, not from when the backup was taken', async () => {
    await seed();
    const id = await start();
    const taken = await runUntil(id, transfer => transfer.backup?.status === 'verified');
    const later = 5 * DAY;
    expect((await finish(id, { now: () => Date.now() + later })).status).toBe(200);
    const done = await stored(id);
    const completed = Date.parse(done.completed_at!);
    expect(completed - Date.parse(taken.backup!.created_at)).toBeGreaterThanOrEqual(later);
    expect(Math.abs(Date.parse(done.backup!.expires_at) - (completed + 30 * DAY))).toBeLessThan(1000);
  });
});

describe('downloading the backup', () => {
  async function get(id: string, token: string, org: string, query = '') {
    const { GET } = await import('../../pages/api/v1/organization/site-transfers/[transferId]/backup');
    const url = new URL(`https://portal.test/api/v1/organization/site-transfers/${id}/backup${query}`);
    return GET({ request: request('GET', url.toString(), token, org), params: { transferId: id }, url } as never) as Promise<Response>;
  }

  it('is refused for a backup that failed its verification', async () => {
    await seed();
    const t = await tokens();
    const s = await store();
    const id = await start();
    await runUntil(id, transfer => transfer.execution.step === 'backup' && String(transfer.execution.cursor ?? '').startsWith('verify:'));
    const part = (await s.listDocs<{ kind: string }>(siteTransferPaths.backupParts(SOURCE, id))).find(item => item.kind === 'documents')!;
    const chunks = await s.listDocs<{ data: string }>(`${siteTransferPaths.backupPart(SOURCE, id, part.id)}/bytes`);
    const bytes = Buffer.from(chunks[0]!.data, 'base64');
    bytes[10] = bytes[10] === 0x41 ? 0x42 : 0x41;
    await s.setDoc(`${siteTransferPaths.backupPart(SOURCE, id, part.id)}/bytes/${chunks[0]!.id}`, { ...chunks[0], data: bytes.toString('base64') });
    const { continueSiteTransfer } = await import('../../lib/site-transfer/service');
    expect((await continueSiteTransfer({ transferId: id, orgId: TARGET, actor })).body.code).toBe('site_transfer_backup_failed');
    const refused = await get(id, t.owner, SOURCE);
    expect(refused.status).toBe(409);
    expect((await refused.json()).code).toBe('site_transfer_backup_failed');
    expect((await get(id, t.owner, SOURCE, `?part=${part.id}`)).status).toBe(409);
    expect((await readTransfer(t.owner, id, SOURCE)).json.backup).toMatchObject({ status: 'failed', download: false });
  });

  it('gives the submissions that moved with the site to owners only', async () => {
    await seed();
    const t = await tokens();
    const created = await propose(t.owner, 'follow');
    const id = created.json.transfer.id;
    expect((await acceptAndFinish(t.towner, id)).status).toBe(200);
    const owner = await (await get(id, t.owner, SOURCE)).json();
    const submissions = owner.files.find((file: any) => file.kind === 'submissions');
    expect(submissions).toBeTruthy();
    expect(owner.withheld).toBeUndefined();
    expect((await get(id, t.owner, SOURCE, `?part=${submissions.id}`)).status).toBe(200);

    const admin = await (await get(id, t.admin, SOURCE)).json();
    expect(admin.files.some((file: any) => file.kind === 'submissions')).toBe(false);
    expect(admin.files.some((file: any) => file.kind === 'documents')).toBe(true);
    expect(admin.withheld).toMatchObject({ submissions: 1 });
    const refused = await get(id, t.admin, SOURCE, `?part=${submissions.id}`);
    expect(refused.status).toBe(403);
    expect((await refused.json()).code).toBe('site_transfer_backup_owner_only');
    expect((await readTransfer(t.admin, id, SOURCE)).json.backup).toMatchObject({ submissions_owner_only: true });
  });

  it('gives an administrator the exported submissions, which stay with the source', async () => {
    await seed();
    const t = await tokens();
    const created = await propose(t.owner, 'export_then_delete');
    const id = created.json.transfer.id;
    expect((await acceptAndFinish(t.towner, id)).status).toBe(200);
    const admin = await (await get(id, t.admin, SOURCE)).json();
    expect(admin.withheld).toBeUndefined();
    const submissions = admin.files.find((file: any) => file.kind === 'submissions');
    expect((await get(id, t.admin, SOURCE, `?part=${submissions.id}`)).status).toBe(200);
  });
});

describe('re-checks before the irreversible steps', () => {
  it('waits for a publication that started during the copy, at the verification and at the removal', async () => {
    await seed();
    const s = await store();
    const id = await start();
    const target = `${paths.site(SOURCE, SITE)}/publishing_targets/production`;
    await runUntil(id, transfer => transfer.execution.step === 'copy_documents');
    await s.setDoc(target, { job_id: 'job-late', lease_until: 0 });
    const { continueSiteTransfer } = await import('../../lib/site-transfer/service');
    let outcome = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor });
    for (let i = 0; i < 50 && outcome.status === 202; i++) outcome = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor });
    expect(outcome.status).toBe(409);
    expect(outcome.body.code).toBe('publication_in_progress');
    expect((outcome.body.details as { retryable?: boolean }).retryable).toBe(true);
    expect((await stored(id)).execution!.step).toBe('verify');
    await s.updateDoc(target, { job_id: null });

    await runUntil(id, transfer => transfer.execution.step === 'remove_source');
    const before = await tree(SOURCE);
    await s.setDoc(target, { job_id: 'job-later', lease_until: 0 });
    outcome = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor });
    expect(outcome.status).toBe(409);
    expect(outcome.body.code).toBe('publication_in_progress');
    expect(await tree(SOURCE)).toEqual(before);
    await s.updateDoc(target, { job_id: null });
    expect((await finish(id)).status).toBe(200);
  });

  it('lets the operator execute only the inventory both parties approved', async () => {
    await seed();
    const t = await tokens();
    const created = await propose(t.owner);
    // The site changes after the proposal: another person gets access.
    await (await store()).setDoc(paths.siteMember(SOURCE, SITE, 'late'), {
      user_id: 'late', site_id: SITE, owner_org_id: SOURCE, email: 'late@example.test', role: 'editor', capabilities: [], added_at: '2026-02-01', added_by: 'owner',
    });
    const { createOperatorApi } = await import('../../lib/operator-api');
    const result = await createOperatorApi().executeSiteTransfer({
      operator: { id: 'ops-1', email: 'ops@typeroll.test' }, transferId: created.json.transfer.id,
      authority: { reason: 'Both signed off', evidence: { kind: 'both_parties_approval', reference: 'TICKET-7' } },
    });
    expect(result).toMatchObject({ ok: false, status: 409, code: 'site_transfer_inventory_changed' });
    expect((await stored(created.json.transfer.id)).status).toBe('pending');
    expect((await (await store()).getDoc<Site>(paths.site(SOURCE, SITE)))?.transfer ?? null).toBeNull();
  });
});

describe('the source after the move', () => {
  it('reports a document left beneath the source site instead of calling it removed', async () => {
    await seed();
    const s = await store();
    const id = await start();
    await runUntil(id, transfer => transfer.execution.done.includes('remove_source'));
    // Something wrote beneath the source site after its documents were removed.
    await s.setDoc(paths.page(SOURCE, SITE, 'ghost'), { title: 'Ghost' });
    expect((await finish(id)).status).toBe(200);
    const done = await stored(id);
    const documents = done.cleanup!.items.find(item => item.kind === 'source_documents')!;
    expect(documents.status).toBe('remaining');
    expect(documents.message).toContain('ghost');
    expect(done.cleanup!.status).toBe('remaining');
  });
});

async function publishedSource(site: Record<string, unknown> = {}) {
  await seed();
  const s = await store();
  await s.updateDoc(paths.site(SOURCE, SITE), { git_repository: 'shop-site', domain_status: 'live', ...site });
  await s.setDoc('organizations/source-org/publishing_connections/github', { status: 'connected', github: { app_id: '1', installation_id: '9', account_id: '7', owner: 'agency-gh' } });
  const { siteTransferCleanupRuntime } = await import('../../lib/site-transfer/upkeep');
  vi.spyOn(siteTransferCleanupRuntime, 'github').mockImplementation(async () => ({ owner: 'agency-gh', client: (async () => null) as never }));
  vi.spyOn(siteTransferCleanupRuntime, 'pruneBulkRedirects').mockImplementation(async () => true);
}

describe('releasing what serves the published site', () => {
  it('waits until the target serves every host the source served', async () => {
    await publishedSource({ domain_alias: 'www.shop.example.test' });
    const t = await tokens();
    const created = await propose(t.owner);
    const id = created.json.transfer.id;
    expect((await acceptAndFinish(t.towner, id)).status).toBe(200);
    const s = await store();
    expect((await stored(id)).cleanup!.plan.served_hosts).toEqual(['shop.example.test', 'www.shop.example.test']);
    const { runSiteTransferUpkeep } = await import('../../lib/site-transfer/upkeep');
    const { siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
    const now = Date.now();
    const published = new Date(now + 60_000).toISOString();
    await s.setDoc(`${paths.deploys(TARGET, SITE)}/d1`, { status: 'succeeded', environment: 'production', started_at: published, finished_at: published });
    // The target serves the main host only: the alias still reaches the source's deployment.
    await s.setDoc(siteDomainConfigPath(TARGET, SITE), { active: { website_host: 'shop.example.test', redirect_hosts: [] }, media_aliases: [] });
    let transfer = await runSiteTransferUpkeep(id, { now: now + 120_000 });
    expect(transfer.cleanup!.serving_released ?? null).toBeNull();
    expect(transfer.cleanup!.status).toBe('waiting_for_target');
    expect((await s.getDoc<any>(siteTransferPaths.hold(SOURCE, SITE)))?.serving_released_at ?? null).toBeNull();
    // Once it serves the alias too, what served the site is released.
    await s.setDoc(siteDomainConfigPath(TARGET, SITE), { active: { website_host: 'shop.example.test', redirect_hosts: ['www.shop.example.test'] }, media_aliases: [] });
    transfer = await runSiteTransferUpkeep(id, { now: now + 180_000 });
    expect(transfer.cleanup!.serving_released).toMatchObject({ reason: 'target_serves' });
    expect((await s.getDoc<any>(siteTransferPaths.hold(SOURCE, SITE)))?.serving_released_at).toBeTruthy();
  });
});

describe('the media sweep in the source', () => {
  const MEDIA_ID = 'abcde12345';

  /** A completed transfer whose plan has the site's original files in the source's bucket. */
  async function withPrivateMedia(): Promise<string> {
    await seed();
    const t = await tokens();
    const created = await propose(t.owner);
    const id = created.json.transfer.id;
    expect((await acceptAndFinish(t.towner, id)).status).toBe(200);
    const s = await store();
    const transfer = await stored(id);
    const cleanup = structuredClone(transfer.cleanup!);
    cleanup.plan.media_id = MEDIA_ID;
    cleanup.plan.private_media = { account_id: 'acct-source', bucket: 'source-private' };
    const entry = cleanup.items.find(item => item.kind === 'private_media')!;
    entry.status = 'pending';
    await s.updateDoc(siteTransferPaths.transfer(id), { cleanup });
    const { siteTransferCleanupRuntime } = await import('../../lib/site-transfer/upkeep');
    vi.spyOn(siteTransferCleanupRuntime, 'bucketClient').mockImplementation(async () => ({}) as never);
    return id;
  }
  const privateItem = async (id: string) => (await stored(id)).cleanup!.items.find(item => item.kind === 'private_media')!;
  afterEach(() => { sweepSeam.fn = null; delete process.env.TYPEROLL_SCHEDULED_WORK; });

  it('counts the files as removed only when a listing after the deletes found none', async () => {
    const id = await withPrivateMedia();
    const { runSiteTransferUpkeep } = await import('../../lib/site-transfer/upkeep');
    const calls: string[] = [];
    sweepSeam.fn = async (_client: unknown, bucket: unknown, prefix: unknown) => {
      calls.push(`${bucket}:${prefix}`);
      return { deleted: ['private/media/abcde12345/a.png'], failed: [], requests: 1, method: 'batch', listed: 1, truncated: false, empty: false };
    };
    await runSiteTransferUpkeep(id);
    expect(calls).toEqual([`source-private:private/media/${MEDIA_ID}/`]);
    expect(await privateItem(id)).toMatchObject({ status: 'pending' });
    sweepSeam.fn = async () => ({ deleted: [], failed: [], requests: 1, method: 'batch', listed: 0, truncated: false, empty: true });
    await runSiteTransferUpkeep(id);
    expect(await privateItem(id)).toMatchObject({ status: 'removed' });
  });

  it('keeps the item pending when the sweep is refused, and deletes nothing while deletions are held', async () => {
    const id = await withPrivateMedia();
    const { runSiteTransferUpkeep } = await import('../../lib/site-transfer/upkeep');
    const { SweepRefused } = await import('../../lib/net/s3-batch');
    sweepSeam.fn = async () => { throw new SweepRefused('The prefix is not one Typeroll sweeps.'); };
    await runSiteTransferUpkeep(id);
    expect(await privateItem(id)).toMatchObject({ status: 'pending', message: 'Not deleted yet: The prefix is not one Typeroll sweeps.' });

    let swept = 0;
    sweepSeam.fn = async () => { swept++; return { deleted: [], failed: [], requests: 0, method: 'none', listed: 0, truncated: false, empty: true }; };
    process.env.TYPEROLL_SCHEDULED_WORK = 'hold';
    await runSiteTransferUpkeep(id);
    expect(swept).toBe(0);
    expect(await privateItem(id)).toMatchObject({ status: 'pending', message: expect.stringContaining('Waiting') });
    expect((await stored(id)).backup!.status).not.toBe('deleted');
  });
});

describe('form posts and submissions during the move', () => {
  it('waits at the drain for a form post that opened its write fence before the freeze', async () => {
    await seed();
    const { closeFormWriteFence, openFormWriteFence } = await import('../../lib/forms/write-fence');
    const fence = await openFormWriteFence(SOURCE, SITE);
    expect(fence).toMatchObject({ open: true });
    const id = await start();
    const { continueSiteTransfer } = await import('../../lib/site-transfer/service');
    const waiting = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor });
    expect(waiting.status).toBe(409);
    expect(waiting.body).toMatchObject({ code: 'form_post_in_progress', details: { retryable: true } });
    expect((await stored(id)).execution!.step).toBe('drain');
    await closeFormWriteFence((fence as { path: string }).path);
    expect((await finish(id)).status).toBe(200);
  });

  it('adds to the export a submission written or changed after it was taken, before anything is removed', async () => {
    await seed();
    const s = await store();
    const id = await start('export_then_delete');
    await runUntil(id, transfer => transfer.execution.done.includes('export_submissions'));
    await s.setDoc(`${paths.submissions(SOURCE, SITE)}/sub-1`, { form_id: 'contact', status: 'complete', data: { name: 'Ada Lovelace' }, created_at: '2026-02-01T00:00:00Z' });
    await s.setDoc(`${paths.submissions(SOURCE, SITE)}/sub-2`, { form_id: 'contact', status: 'complete', data: { name: 'Grace' }, created_at: '2026-12-11T10:00:00Z' });
    expect((await finish(id)).status).toBe(200);
    const parts = await s.listDocs<{ late?: boolean; submissions: Array<{ id: string; data: { name: string } }> }>(siteTransferPaths.exportParts(SOURCE, id));
    const late = parts.filter(part => part.late).flatMap(part => part.submissions);
    expect(late.map(item => [item.id, item.data.name]).sort()).toEqual([['sub-1', 'Ada Lovelace'], ['sub-2', 'Grace']]);
    expect(await s.getDoc(siteTransferPaths.exportDoc(SOURCE, id))).toMatchObject({ complete: true, submissions: 2 });
    expect(await events(id)).toContain('reconciled');
    expect(await s.listDocs(paths.submissions(SOURCE, SITE))).toEqual([]);
  });

  it('does not wait for a submission that is gone from the source after the export', async () => {
    await seed();
    const s = await store();
    const id = await start('export_then_delete');
    await runUntil(id, transfer => transfer.execution.done.includes('export_submissions'));
    await s.deleteDoc(`${paths.submissions(SOURCE, SITE)}/sub-1`);
    expect((await finish(id)).status).toBe(200);
    expect(await s.getDoc(siteTransferPaths.exportDoc(SOURCE, id))).toMatchObject({ complete: true, submissions: 1 });
  });

  it('purges no expired submission while the site is frozen', async () => {
    await seed();
    const s = await store();
    await s.setDoc(`${paths.submissions(SOURCE, SITE)}/old-partial`, { form_id: 'contact', status: 'partial', data: { name: 'Bo' }, created_at: '2026-01-01T00:00:00Z', expires_at: '2026-01-08T00:00:00Z' });
    await start('export_then_delete');
    const { listFormSubmissions } = await import('../../lib/form-submissions');
    await listFormSubmissions(SOURCE, SITE, 'contact', { isAdmin: true });
    expect(await s.getDoc(`${paths.submissions(SOURCE, SITE)}/old-partial`)).not.toBeNull();
  });

  it('schedules the webhook retries and abandoned-partial checks of moved submissions at the target', async () => {
    await seed();
    const s = await store();
    const now = Date.now();
    await s.updateDoc(`${paths.forms(SOURCE, SITE)}/contact`, { actions: [{ id: 'nudge', type: 'email', trigger: 'partial_abandoned', after_hours: 2, config: { to: 'owner@example.test', subject: 'Unfinished', body: '<p>x</p>' } }] });
    await s.setDoc(`${paths.submissions(SOURCE, SITE)}/sub-p`, { form_id: 'contact', status: 'partial', data: { name: 'Bo' }, created_at: new Date(now).toISOString(), updated_at: new Date(now).toISOString(), expires_at: new Date(now + 7 * DAY).toISOString() });
    const retryAt = now + 3_600_000;
    await s.setDoc(`${paths.formWebhookDeliveries(SOURCE, SITE)}/d1`, { status: 'pending', payload: '{"name":"Ada"}', next_attempt_at: new Date(retryAt).toISOString(), submission_id: 'sub-1', form_id: 'contact', attempts: 1 });
    const id = await start('follow');
    const { workPath } = await import('../../lib/scheduling');
    const retry = workPath(`${paths.formWebhookDeliveries(TARGET, SITE)}/d1`, 'form_webhook_retry');
    const abandoned = workPath(`${paths.submissions(TARGET, SITE)}/sub-p`, 'form_partial_abandoned');
    await runUntil(id, transfer => transfer.execution.done.includes('copy_documents'));
    expect(await s.getDoc(retry)).toMatchObject({ kind: 'form_webhook_retry', due_at: retryAt });
    expect(await s.getDoc(abandoned)).toMatchObject({ kind: 'form_partial_abandoned' });
    // While the target is not yet written, the retry waits instead of sending.
    const sent = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', sent);
    const { executeScheduledWork } = await import('../../lib/scheduling/worker');
    await executeScheduledWork(retry.split('/').pop()!, undefined, new Date(retryAt + 1));
    vi.unstubAllGlobals();
    expect(sent).not.toHaveBeenCalled();
    expect((await s.getDoc<{ due_at: number }>(retry))!.due_at).toBeGreaterThan(retryAt + 1);
    expect((await finish(id)).status).toBe(200);
  });
});

describe('a site whose publication waits for a domain change approval', () => {
  async function pendingCutover() {
    const s = await store();
    const { siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
    await s.setDoc(siteDomainConfigPath(SOURCE, SITE), { state: 'ready_to_switch', candidate: { id: 'pub-1', job_id: 'job-c' }, active: null, media_aliases: [] });
    await s.setDoc(paths.deploy(SOURCE, SITE, 'job-c'), { status: 'running', environment: 'production', started_at: new Date().toISOString() });
    return async () => {
      await s.deleteDoc(siteDomainConfigPath(SOURCE, SITE));
      await s.updateDoc(paths.deploy(SOURCE, SITE, 'job-c'), { status: 'succeeded', finished_at: new Date().toISOString() });
    };
  }

  it('cannot be proposed for a transfer', async () => {
    await seed();
    await pendingCutover();
    const t = await tokens();
    const inventory = await siteRoute('GET', t.owner, { query: { target_organization_id: TARGET, submissions: 'follow' } });
    expect(inventory.json.blockers).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'domain_cutover_pending' })]));
  });

  it('is unfrozen again at the drain, and not frozen again until the approval is settled', async () => {
    await seed();
    const s = await store();
    const id = await start();
    expect((await s.getDoc<Site>(paths.site(SOURCE, SITE)))!.transfer).toMatchObject({ id });
    // Two visitors post while the site is frozen; another replay holds the second post's claim.
    expect((await postForm('Ada')).status).toBe(200);
    expect((await postForm('Grace')).status).toBe(200);
    const grace = (await s.listDocs<{ id: string; data: { name: string } }>(siteTransferPaths.heldPosts(id))).find(item => item.data.name === 'Grace')!;
    await s.updateDoc(`${siteTransferPaths.heldPosts(id)}/${grace.id}`, { claimed_at: new Date().toISOString() });
    const names = async () => (await s.listDocs<{ data: { name: string } }>(paths.submissions(SOURCE, SITE))).map(item => item.data.name);
    const settle = await pendingCutover();
    const { continueSiteTransfer } = await import('../../lib/site-transfer/service');
    const stepped = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor });
    expect(stepped.body.code).toBe('domain_cutover_pending');
    expect((await s.getDoc<Site>(paths.site(SOURCE, SITE)))!.transfer ?? null).toBeNull();
    expect((await stored(id)).execution).toMatchObject({ step: 'freeze' });
    // The posts held meanwhile reach the unfrozen site at once.
    expect(await names()).toContain('Ada');
    expect(await names()).not.toContain('Grace');
    // The freeze waits while the approval is pending, and delivers what is still held.
    const refused = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor, run: { budget: 1, now: () => Date.now() + 6 * 60_000 } });
    expect(refused.body).toMatchObject({ code: 'domain_cutover_pending', details: { retryable: true } });
    expect((await s.getDoc<Site>(paths.site(SOURCE, SITE)))!.transfer ?? null).toBeNull();
    expect(await names()).toContain('Grace');
    expect(await s.listDocs(siteTransferPaths.heldPosts(id))).toEqual([]);
    await settle();
    expect((await finish(id)).status).toBe(200);
  });
});

describe('a site that is moving to another hosting account', () => {
  const migrating = { id: 'hm-1', state: 'armed', updated_at: '2026-12-12T00:00:00.000Z' };

  it('cannot be proposed or accepted for a transfer', async () => {
    await seed();
    const s = await store();
    const t = await tokens();
    const created = await propose(t.owner);
    await s.updateDoc(paths.site(SOURCE, SITE), { hosting_migration: migrating });
    const inventory = await siteRoute('GET', t.owner, { query: { target_organization_id: TARGET, submissions: 'follow' } });
    expect(inventory.json.blockers).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'hosting_migration_in_progress', details: expect.objectContaining({ migration_id: 'hm-1' }) })]));
    const accepted = await action('accept', t.towner, created.json.transfer.id, { confirm_digest: created.json.transfer.digest });
    expect(accepted.status).toBe(409);
    expect(JSON.stringify(accepted.json)).toContain('hosting_migration_in_progress');
    expect((await s.getDoc<Site>(paths.site(SOURCE, SITE)))!.transfer ?? null).toBeNull();
    // A migration that ended no longer stops the transfer.
    await s.updateDoc(paths.site(SOURCE, SITE), { hosting_migration: { ...migrating, state: 'completed' } });
    expect((await acceptAndFinish(t.towner, created.json.transfer.id)).status).toBe(200);
  });

  it('is not frozen while a migration that started after the acceptance is open', async () => {
    await seed();
    const s = await store();
    const id = await start();
    // Step back to the freeze through a pending domain approval, then let a migration start in the gap.
    const { siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
    await s.setDoc(siteDomainConfigPath(SOURCE, SITE), { state: 'ready_to_switch', candidate: { id: 'pub-1', job_id: 'job-c' }, active: null, media_aliases: [] });
    await s.setDoc(paths.deploy(SOURCE, SITE, 'job-c'), { status: 'running', environment: 'production', started_at: new Date().toISOString() });
    const { continueSiteTransfer } = await import('../../lib/site-transfer/service');
    expect((await continueSiteTransfer({ transferId: id, orgId: TARGET, actor })).body.code).toBe('domain_cutover_pending');
    await s.deleteDoc(siteDomainConfigPath(SOURCE, SITE));
    await s.updateDoc(paths.deploy(SOURCE, SITE, 'job-c'), { status: 'succeeded', finished_at: new Date().toISOString() });
    await s.updateDoc(paths.site(SOURCE, SITE), { hosting_migration: migrating });
    const refused = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor, run: { budget: 1, now: () => Date.now() + 6 * 60_000 } });
    expect(refused.body).toMatchObject({ code: 'hosting_migration_in_progress', details: { retryable: true, migration_id: 'hm-1' } });
    expect((await s.getDoc<Site>(paths.site(SOURCE, SITE)))!.transfer ?? null).toBeNull();
    expect((await stored(id)).execution).toMatchObject({ step: 'freeze' });
    await s.updateDoc(paths.site(SOURCE, SITE), { hosting_migration: { ...migrating, state: 'cancelled' } });
    expect((await finish(id)).status).toBe(200);
  });

  it('does not freeze a site whose migration started after the freeze read it', async () => {
    await seed();
    const s = await store();
    const id = await start();
    const { siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
    await s.setDoc(siteDomainConfigPath(SOURCE, SITE), { state: 'ready_to_switch', candidate: { id: 'pub-1', job_id: 'job-c' }, active: null, media_aliases: [] });
    await s.setDoc(paths.deploy(SOURCE, SITE, 'job-c'), { status: 'running', environment: 'production', started_at: new Date().toISOString() });
    const { continueSiteTransfer } = await import('../../lib/site-transfer/service');
    expect((await continueSiteTransfer({ transferId: id, orgId: TARGET, actor })).body.code).toBe('domain_cutover_pending');
    await s.deleteDoc(siteDomainConfigPath(SOURCE, SITE));
    await s.updateDoc(paths.deploy(SOURCE, SITE, 'job-c'), { status: 'succeeded', finished_at: new Date().toISOString() });
    await s.updateDoc(paths.site(SOURCE, SITE), { hosting_migration: migrating });
    // Every plain read still sees the site without the migration, as if it started right after the read; only the compare-and-set sees it.
    const read = s.getDoc.bind(s);
    const cas = s.compareAndUpdateDoc.bind(s);
    let inCas = false;
    vi.spyOn(s, 'getDoc').mockImplementation((async (path: string) => {
      const doc = await read(path);
      return !inCas && path === paths.site(SOURCE, SITE) && doc ? { ...doc, hosting_migration: null } : doc;
    }) as typeof s.getDoc);
    vi.spyOn(s, 'compareAndUpdateDoc').mockImplementation((async (...args: Parameters<typeof cas>) => {
      inCas = true;
      try { return await cas(...args); } finally { inCas = false; }
    }) as typeof s.compareAndUpdateDoc);
    const refused = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor, run: { budget: 1, now: () => Date.now() + 6 * 60_000 } });
    expect(refused.body).toMatchObject({ code: 'site_changed' });
    vi.restoreAllMocks();
    expect((await s.getDoc<Site>(paths.site(SOURCE, SITE)))!.transfer ?? null).toBeNull();
  });
});

describe('form posts left held after a rollback', () => {
  it('are delivered by the upkeep even without a backup', async () => {
    await seed();
    const t = await tokens();
    const s = await store();
    const id = await start();
    expect((await stored(id)).backup ?? null).toBeNull();
    expect((await postForm('Grace')).status).toBe(200);
    // Another replay holds the post's claim while the rollback runs.
    const [held] = await s.listDocs<{ id: string }>(siteTransferPaths.heldPosts(id));
    await s.updateDoc(`${siteTransferPaths.heldPosts(id)}/${held!.id}`, { claimed_at: new Date().toISOString() });
    await action('cancel', t.towner, id, { reason: 'Wrong site' });
    const { runSiteTransfer } = await import('../../lib/site-transfer/execute');
    for (let i = 0; i < 20 && (await stored(id)).status === 'executing'; i++) await runSiteTransfer(id);
    expect((await stored(id)).status).toBe('cancelled');
    expect(await s.listDocs(siteTransferPaths.heldPosts(id))).toHaveLength(1);
    const before = Date.now();
    const upkeep = await scheduled(siteTransferPaths.upkeep(SOURCE, id), 'site_transfer_upkeep');
    expect(upkeep!.due_at).toBeLessThanOrEqual(before + 5 * 60_000);
    // Still claimed when the upkeep runs: it comes back soon instead of stopping.
    await s.updateDoc(`${siteTransferPaths.heldPosts(id)}/${held!.id}`, { claimed_at: new Date(before + 5 * 60_000).toISOString() });
    await runScheduled(siteTransferPaths.upkeep(SOURCE, id), 'site_transfer_upkeep', before + 6 * 60_000);
    const again = await scheduled(siteTransferPaths.upkeep(SOURCE, id), 'site_transfer_upkeep');
    expect(again!.due_at).toBeLessThanOrEqual(before + 12 * 60_000);
    await runScheduled(siteTransferPaths.upkeep(SOURCE, id), 'site_transfer_upkeep', before + 11 * 60_000);
    expect((await s.listDocs<{ data: { name: string } }>(paths.submissions(SOURCE, SITE))).map(item => item.data.name)).toContain('Grace');
    expect(await s.listDocs(siteTransferPaths.heldPosts(id))).toEqual([]);
    expect((await stored(id)).held_posts).toMatchObject({ delivered: 1 });
  });
});

describe('a confirmation that the domain moved, during an upkeep run', () => {
  it('is kept when the upkeep writes its cleanup, and acted on soon', async () => {
    await publishedSource();
    const t = await tokens();
    const created = await propose(t.owner);
    const id = created.json.transfer.id;
    expect((await acceptAndFinish(t.towner, id)).status).toBe(200);
    const { confirmDomainMoved, runSiteTransferUpkeep, siteTransferCleanupRuntime } = await import('../../lib/site-transfer/upkeep');
    vi.spyOn(siteTransferCleanupRuntime, 'domainMoved').mockResolvedValue({ allowed: true, nothing_held: false } as never);
    const s = await store();
    const original = s.compareAndUpdateDoc.bind(s);
    let confirmed = false;
    vi.spyOn(s, 'compareAndUpdateDoc').mockImplementation((async (path: string, ...rest: unknown[]) => {
      // The upkeep's final write: the owner confirmed just before it.
      if (!confirmed && path === siteTransferPaths.transfer(id) && (rest[1] as Record<string, unknown>)?.upkeep_lease === null) {
        confirmed = true;
        await confirmDomainMoved(await stored(id), { kind: 'org_member', id: 'owner', role: 'owner', via: 'api' } as never, 'Moved', Date.now());
      }
      return (original as (...args: unknown[]) => Promise<boolean>)(path, ...rest);
    }) as never);
    const now = Date.now();
    const transfer = await runSiteTransferUpkeep(id, { now });
    expect(confirmed).toBe(true);
    expect(transfer.cleanup!.domain_moved_confirmed).toMatchObject({ detail: 'Moved' });
    expect(Date.parse(transfer.cleanup!.next_run_at!)).toBeLessThanOrEqual(now + 60_000);
  });
});

describe('a committed transfer that keeps failing', () => {
  it('needs an operator after five failed runs in a row, and progress clears it', async () => {
    await seed();
    const s = await store();
    const id = await start();
    const target = `${paths.site(SOURCE, SITE)}/publishing_targets/production`;
    const { runSiteTransfer } = await import('../../lib/site-transfer/execute');
    // Before the point of no return, failing runs are counted but need no operator.
    await runUntil(id, transfer => transfer.execution.step === 'drain');
    await s.setDoc(target, { job_id: 'job-1', lease_until: 0 });
    for (let i = 0; i < 5; i++) expect((await runSiteTransfer(id)).body.code).toBe('publication_in_progress');
    expect((await stored(id)).attention).toMatchObject({ code: 'publication_in_progress', attempts: 5, needs_operator: false });
    await s.updateDoc(target, { job_id: null });
    await runUntil(id, transfer => transfer.execution.step === 'remove_source');
    expect((await stored(id)).attention ?? null).toBeNull();
    // After it, the fifth failure in a row needs an operator.
    await s.setDoc(target, { job_id: 'job-2', lease_until: 0 });
    for (let i = 0; i < 4; i++) await runSiteTransfer(id);
    expect((await stored(id)).attention).toMatchObject({ attempts: 4, needs_operator: false });
    await runSiteTransfer(id);
    expect((await stored(id)).attention).toMatchObject({ code: 'publication_in_progress', attempts: 5, needs_operator: true });
    await runSiteTransfer(id);
    expect((await events(id)).filter(event => event === 'needs_operator')).toHaveLength(1);
    const { createOperatorApi } = await import('../../lib/operator-api');
    const operator = { id: 'ops-1', email: 'ops@typeroll.test' };
    const listed = await createOperatorApi().listSiteTransfers({ operator, needsOperator: true });
    expect(listed).toMatchObject({ ok: true, value: { transfers: [expect.objectContaining({ id, attention: expect.objectContaining({ needs_operator: true }) })] } });
    await s.updateDoc(target, { job_id: null });
    expect((await finish(id)).status).toBe(200);
    expect((await stored(id)).attention ?? null).toBeNull();
    expect(await createOperatorApi().listSiteTransfers({ operator, needsOperator: true })).toMatchObject({ ok: true, value: { transfers: [] } });
  });
});

describe('a site that is no longer frozen by its transfer', () => {
  it('is not backed up, copied or committed', async () => {
    await seed();
    const s = await store();
    const id = await start();
    await runUntil(id, transfer => transfer.execution.step === 'copy_documents');
    await s.updateDoc(paths.site(SOURCE, SITE), { transfer: null });
    const { continueSiteTransfer } = await import('../../lib/site-transfer/service');
    const refused = await continueSiteTransfer({ transferId: id, orgId: TARGET, actor });
    expect(refused.body).toMatchObject({ code: 'site_transfer_not_frozen', details: { retryable: false } });
    expect((await stored(id)).execution).toMatchObject({ step: 'copy_documents' });
    expect((await stored(id)).execution!.committed_at ?? null).toBeNull();
    expect(await s.getDoc(paths.page(TARGET, SITE, 'page-0'))).toBeNull();
  });

  it('is frozen again when a step back from the drain stopped right after the unfreeze', async () => {
    await seed();
    const s = await store();
    const id = await start();
    const { siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
    await s.setDoc(siteDomainConfigPath(SOURCE, SITE), { state: 'ready_to_switch', candidate: { id: 'pub-1', job_id: 'job-c' }, active: null, media_aliases: [] });
    await s.setDoc(paths.deploy(SOURCE, SITE, 'job-c'), { status: 'running', environment: 'production', started_at: new Date().toISOString() });
    // The run stops (the process ends) right after it unfroze the site: nothing it would write afterwards is written.
    const original = s.compareAndUpdateDoc.bind(s);
    let crashed = false;
    vi.spyOn(s, 'compareAndUpdateDoc').mockImplementation((async (path: string, ...rest: unknown[]) => {
      if (crashed && path === siteTransferPaths.transfer(id)) throw new Error('process ended');
      const won = await (original as (...args: unknown[]) => Promise<boolean>)(path, ...rest);
      if (!crashed && path === paths.site(SOURCE, SITE)) { crashed = true; throw new Error('process ended'); }
      return won;
    }) as never);
    const { runSiteTransfer } = await import('../../lib/site-transfer/execute');
    await expect(runSiteTransfer(id)).rejects.toThrow('process ended');
    vi.restoreAllMocks();
    expect((await s.getDoc<Site>(paths.site(SOURCE, SITE)))!.transfer ?? null).toBeNull();
    expect((await stored(id)).execution!.step).toBe('freeze');
    // The approval is settled before the next run: the site is frozen again before anything is copied.
    await s.deleteDoc(siteDomainConfigPath(SOURCE, SITE));
    await s.updateDoc(paths.deploy(SOURCE, SITE, 'job-c'), { status: 'succeeded' });
    // The ended run's lease runs out.
    const leased = await stored(id);
    await s.updateDoc(siteTransferPaths.transfer(id), { execution: { ...leased.execution!, lease_id: null, lease_until: 0 } });
    const { continueSiteTransfer } = await import('../../lib/site-transfer/service');
    expect((await continueSiteTransfer({ transferId: id, orgId: TARGET, actor, run: { budget: 1 } })).status).toBe(202);
    expect((await s.getDoc<Site>(paths.site(SOURCE, SITE)))!.transfer).toMatchObject({ id });
    expect((await finish(id)).status).toBe(200);
  });
});

describe('runs that fail without an answer', () => {
  it('count unexpected errors and runs without progress toward needing an operator', async () => {
    await seed();
    const s = await store();
    const id = await start();
    await runUntil(id, transfer => transfer.execution.step === 'remove_source');
    const original = s.listDocs.bind(s);
    vi.spyOn(s, 'listDocs').mockImplementation((async (path: string, ...rest: unknown[]) => {
      if (path === `${paths.site(SOURCE, SITE)}/publishing_targets`) throw new Error('store unavailable');
      return (original as (...args: unknown[]) => Promise<unknown>)(path, ...rest);
    }) as never);
    const { recordAttention, runSiteTransfer } = await import('../../lib/site-transfer/execute');
    for (let i = 0; i < 4; i++) await expect(runSiteTransfer(id)).rejects.toThrow('store unavailable');
    expect((await stored(id)).attention).toMatchObject({ code: 'site_transfer_run_failed', attempts: 4, needs_operator: false });
    // A run that answers 202 without changing anything is a failed run too.
    await recordAttention(id, { status: 202, body: { status: 'executing' } }, Date.now(), false);
    expect((await stored(id)).attention).toMatchObject({ code: 'site_transfer_no_progress', attempts: 5, needs_operator: true });
    expect(await events(id)).toContain('needs_operator');
    vi.restoreAllMocks();
    await recordAttention(id, { status: 202, body: { status: 'executing' } }, Date.now(), true);
    expect((await stored(id)).attention ?? null).toBeNull();
    expect((await finish(id)).status).toBe(200);
  });
});

describe('forwarding whose release was not recorded', () => {
  it('goes on, records the release again and ends only after its margin', async () => {
    await publishedSource({ domain_alias: 'www.shop.example.test' });
    const t = await tokens();
    const created = await propose(t.owner);
    const id = created.json.transfer.id;
    expect((await acceptAndFinish(t.towner, id)).status).toBe(200);
    const s = await store();
    const { runSiteTransferUpkeep } = await import('../../lib/site-transfer/upkeep');
    const { siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
    const now = Date.now();
    const published = new Date(now + 60_000).toISOString();
    await s.setDoc(`${paths.deploys(TARGET, SITE)}/d1`, { status: 'succeeded', environment: 'production', started_at: published, finished_at: published });
    await s.setDoc(siteDomainConfigPath(TARGET, SITE), { active: { website_host: 'shop.example.test', redirect_hosts: ['www.shop.example.test'] }, media_aliases: [] });
    // Writing the release to the forwarding record fails throughout one run.
    const original = s.compareAndUpdateDoc.bind(s);
    let failed = 0;
    vi.spyOn(s, 'compareAndUpdateDoc').mockImplementation((async (path: string, ...rest: unknown[]) => {
      if (path === siteTransferPaths.hold(SOURCE, SITE)) { failed++; throw new Error('store unavailable'); }
      return (original as (...args: unknown[]) => Promise<boolean>)(path, ...rest);
    }) as never);
    let transfer = await runSiteTransferUpkeep(id, { now: now + 120_000 });
    vi.restoreAllMocks();
    expect(failed).toBeGreaterThanOrEqual(2);
    expect(transfer.cleanup!.serving_released).toBeTruthy();
    // Without a recorded release forwarding has no end yet: it goes on.
    let hold = await s.getDoc<any>(siteTransferPaths.hold(SOURCE, SITE));
    expect(hold.kind).toBe('forwarding');
    expect(hold.serving_released_at ?? null).toBeNull();
    // The next run writes the release to the record again.
    transfer = await runSiteTransferUpkeep(id, { now: now + 180_000 });
    hold = await s.getDoc<any>(siteTransferPaths.hold(SOURCE, SITE));
    expect(hold.kind).toBe('forwarding');
    expect(hold.serving_released_at).toBeTruthy();
    expect(transfer.cleanup!.items.find(item => item.kind === 'forwarding_alias')!.status).toBe('waiting');
    // It ends 30 days after the target published, never with an end in the past.
    transfer = await runSiteTransferUpkeep(id, { now: now + 31 * DAY });
    hold = await s.getDoc<any>(siteTransferPaths.hold(SOURCE, SITE));
    expect(hold.kind).toBe('retired');
    expect(Date.parse(hold.retire_after)).toBeGreaterThanOrEqual(Date.parse(published) + 30 * DAY);
  });
});

describe('form posts held for a site that no longer exists', () => {
  it('stop the upkeep coming back and need an operator', async () => {
    await seed();
    const t = await tokens();
    const s = await store();
    const id = await start();
    expect((await postForm('Grace')).status).toBe(200);
    const [held] = await s.listDocs<{ id: string }>(siteTransferPaths.heldPosts(id));
    await s.updateDoc(`${siteTransferPaths.heldPosts(id)}/${held!.id}`, { claimed_at: new Date().toISOString() });
    await action('cancel', t.towner, id, { reason: 'Wrong site' });
    const { runSiteTransfer } = await import('../../lib/site-transfer/execute');
    for (let i = 0; i < 20 && (await stored(id)).status === 'executing'; i++) await runSiteTransfer(id);
    expect((await stored(id)).status).toBe('cancelled');
    // The site is deleted before the post could be delivered.
    await s.deleteDoc(paths.site(SOURCE, SITE));
    const before = Date.now();
    await runScheduled(siteTransferPaths.upkeep(SOURCE, id), 'site_transfer_upkeep', before + 11 * 60_000);
    const next = await scheduled(siteTransferPaths.upkeep(SOURCE, id), 'site_transfer_upkeep');
    expect(next!.due_at).toBeGreaterThan(before + 24 * 60 * 60_000);
    expect((await stored(id)).attention).toMatchObject({ code: 'held_posts_undeliverable', needs_operator: true });
    expect(await s.listDocs(siteTransferPaths.heldPosts(id))).toHaveLength(1);
    expect((await events(id)).filter(event => event === 'needs_operator')).toHaveLength(1);
  });
});

describe('a deployment hook that fails after the move', () => {
  it('needs an operator at once when it asks for a decision, keeps the full list, and is not retried until continued', async () => {
    await seed();
    const id = await start();
    await runUntil(id, transfer => transfer.execution.step === 'hooks');
    const long = `binding of directory ${'x'.repeat(5000)} end`;
    let decided = false, calls = 0;
    const { registerSiteTransferHook } = await import('../../lib/site-transfer/hooks');
    const remove = registerSiteTransferHook('deployment', async () => {
      calls++;
      return decided ? undefined : { status: 'decision_required' as const, message: 'Bindings conflict', decisions: [
        { code: 'binding_conflict', message: long, installation_id: 'inst-1', extension_id: 'directory' },
        { code: 'binding_conflict', message: 'second', installation_id: 'inst-2', extension_id: 'booking' },
      ] };
    });
    try {
      const { runSiteTransfer } = await import('../../lib/site-transfer/execute');
      const outcome = await runSiteTransfer(id);
      expect(outcome.body).toMatchObject({ code: 'site_transfer_decision_required', details: { retryable: false } });
      const attention = (await stored(id)).attention!;
      expect(attention).toMatchObject({ code: 'site_transfer_decision_required', attempts: 1, needs_operator: true });
      // Stored in full: the message and the structured list.
      expect(attention.message).toContain(long);
      expect(attention.decisions).toEqual([
        { hook: 'deployment', code: 'binding_conflict', message: long, installation_id: 'inst-1', extension_id: 'directory', details: null },
        { hook: 'deployment', code: 'binding_conflict', message: 'second', installation_id: 'inst-2', extension_id: 'booking', details: null },
      ]);
      expect((await events(id)).filter(event => event === 'needs_operator')).toHaveLength(1);
      // No automatic retry: the pending run is parked.
      expect((await scheduled(siteTransferPaths.run(SOURCE, id), 'site_transfer_run'))!.due_at).toBe(Number.MAX_SAFE_INTEGER);
      const { createOperatorApi } = await import('../../lib/operator-api');
      const operator = { id: 'ops-1', email: 'ops@typeroll.test' };
      const listed = await createOperatorApi().listSiteTransfers({ operator, needsOperator: true });
      expect(listed).toMatchObject({ ok: true, value: { transfers: [expect.objectContaining({ id, attention: expect.objectContaining({ needs_operator: true, decisions: expect.arrayContaining([expect.objectContaining({ message: long })]) }) })] } });
      // Once decided, the operator continues the transfer and it finishes.
      decided = true;
      expect(await createOperatorApi().continueSiteTransfer({ operator, transferId: id })).toMatchObject({ ok: true });
      expect((await stored(id)).status).toBe('completed');
      expect((await stored(id)).attention ?? null).toBeNull();
      expect(calls).toBe(2);
    } finally { remove(); }
  });

  it('needs an operator after five ordinary failures in a row, and keeps retrying', async () => {
    await seed();
    const id = await start();
    await runUntil(id, transfer => transfer.execution.step === 'hooks');
    const { registerSiteTransferHook } = await import('../../lib/site-transfer/hooks');
    const reason = `app service unavailable ${'y'.repeat(3000)}`;
    const remove = registerSiteTransferHook('deployment', async () => { throw new Error(reason); });
    try {
      const { runSiteTransfer } = await import('../../lib/site-transfer/execute');
      for (let i = 0; i < 4; i++) expect((await runSiteTransfer(id)).body.code).toBe('site_transfer_hook_failed');
      expect((await stored(id)).attention).toMatchObject({ attempts: 4, needs_operator: false, decisions: null });
      await runSiteTransfer(id);
      const attention = (await stored(id)).attention!;
      expect(attention).toMatchObject({ code: 'site_transfer_hook_failed', attempts: 5, needs_operator: true });
      expect(attention.message).toContain(reason);
      expect(attention.message).toContain('after 5 failed runs in a row');
      // Still retried every few minutes.
      expect((await scheduled(siteTransferPaths.run(SOURCE, id), 'site_transfer_run'))!.due_at).toBeLessThan(Date.now() + 3 * 60_000);
    } finally { remove(); }
    expect((await finish(id)).status).toBe(200);
  });
});

describe('the hook event for an operator\'s repair run', () => {
  const operator = { id: 'ops-1', email: 'ops@typeroll.test' };
  const saved = { url: process.env.PORTAL_PUBLIC_URL, key: process.env.SITE_TRANSFER_HOOK_SIGNING_KEY };
  afterEach(() => {
    for (const [name, value] of [['PORTAL_PUBLIC_URL', saved.url], ['SITE_TRANSFER_HOOK_SIGNING_KEY', saved.key]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });

  async function keys() {
    const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as CryptoKeyPair;
    const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    return { signing: JSON.stringify({ kty: 'OKP', crv: 'Ed25519', d: jwk.d, x: jwk.x, kid: 'k1' }), verifying: { kty: 'OKP', crv: 'Ed25519', x: jwk.x, kid: 'k1' } };
  }

  it('is Core\'s record of a completed transfer with the target\'s installations, signed for the repair', async () => {
    process.env.PORTAL_PUBLIC_URL = 'https://portal.test';
    const { signing, verifying } = await keys();
    process.env.SITE_TRANSFER_HOOK_SIGNING_KEY = signing;
    await seed();
    const id = await start();
    const { createOperatorApi } = await import('../../lib/operator-api');
    const api = createOperatorApi();
    // Not before the site is in the target.
    expect(await api.getSiteTransferHookEvent({ operator, transferId: id })).toMatchObject({ ok: false, status: 409, code: 'site_transfer_not_completed' });
    expect((await finish(id)).status).toBe(200);

    const result = await api.getSiteTransferHookEvent({ operator, transferId: id, decisions: { 'inst-1': 'source' } });
    expect(result.ok).toBe(true);
    const { event, signed } = (result as Extract<typeof result, { ok: true }>).value;
    const installations = [{ id: 'inst-1', extension_id: 'acme-app', developer_org_id: 'acme' }];
    expect(signed).toBe(true);
    expect(event).toMatchObject({
      transfer_id: id, issuer: 'https://portal.test', from: { org_id: SOURCE, site_id: SITE }, to: { org_id: TARGET, site_id: SITE },
      installations, decisions: { 'inst-1': 'source' }, signed_event: expect.any(String),
    });
    const { verifySiteTransferHookEvent } = await import('../../lib/site-transfer/hook-signature');
    expect(await verifySiteTransferHookEvent(event.signed_event, { keys: [verifying], issuer: 'https://portal.test' })).toMatchObject({
      transfer_id: id, step: 'repair', from: { org_id: SOURCE, site_id: SITE }, to: { org_id: TARGET, site_id: SITE }, installations, decisions: { 'inst-1': 'source' },
    });

    // A decision only for an installation of the target site, and only "source" or "target".
    await expect(api.getSiteTransferHookEvent({ operator, transferId: id, decisions: { 'inst-9': 'source' } })).rejects.toThrow('operator_api/invalid_request');
    await expect(api.getSiteTransferHookEvent({ operator, transferId: id, decisions: { 'inst-1': 'both' as never } })).rejects.toThrow('operator_api/invalid_request');
    await expect(api.getSiteTransferHookEvent({ operator: undefined as never, transferId: id })).rejects.toThrow('operator_api/invalid_request');

    // Without a key, the same event unsigned.
    delete process.env.SITE_TRANSFER_HOOK_SIGNING_KEY;
    const unsigned = await createOperatorApi().getSiteTransferHookEvent({ operator, transferId: id });
    expect(unsigned).toMatchObject({ ok: true, value: { signed: false, event: { transfer_id: id, installations } } });
    expect((unsigned as Extract<typeof unsigned, { ok: true }>).value.event).not.toHaveProperty('signed_event');
    expect((unsigned as Extract<typeof unsigned, { ok: true }>).value.event).not.toHaveProperty('decisions');
  });

  it('is reported as the feature site_transfer_hook_events', async () => {
    const { createOperatorApi } = await import('../../lib/operator-api');
    expect((await createOperatorApi().describe()).features).toContain('site_transfer_hook_events');
  });
});
