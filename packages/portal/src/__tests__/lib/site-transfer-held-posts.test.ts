// Form posts while a site transfer freezes the site (lib/site-transfer/
// held-posts.ts and the held mode of lib/forms/steps-pipeline.ts): a post is
// checked as usual and held by the transfer, nothing is written beneath the
// frozen site, and the replay delivers it through the same pipeline to where
// the site is now, once.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formMessage, paths, siteTransferPaths } from '@typeroll/shared';
import type { Form } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

// Requests carry one forwarded hop, as behind the deployment's single trusted proxy.
process.env.AUTH_TRUST_PROXY_HOPS = '1';

const SOURCE = 'source-org';
const TARGET = 'target-org';
const SITE = 'shop';
const TRANSFER = 'transfer-1';
const USER_AGENT = 'HeldPostTest/1.0';

const CONTACT: Omit<Form, 'id'> = {
  name: 'Contact', actions: [], success_message: 'Thanks, Grace!', created_at: '2026-01-01T00:00:00Z',
  steps: [{ id: 'main', blocks: [{ id: 'n', type: 'form/text', data: { name: 'name', label: 'Name', required: true } }] }],
};

const TWO_STEPS: Omit<Form, 'id'> = {
  name: 'Application', actions: [], created_at: '2026-01-01T00:00:00Z',
  steps: [
    { id: 'step1', blocks: [{ id: 'c', type: 'form/text', data: { name: 'company', label: 'Company', required: true } }] },
    { id: 'step2', blocks: [{ id: 'e', type: 'form/email', data: { name: 'email', label: 'Email', required: true } }] },
  ],
};

async function store() { return (await import('../../lib/datastore')).getStore(); }

const frozen = { id: TRANSFER, status: 'executing', started_at: '2026-12-11T10:00:00Z' };

/** The source frozen by a transfer; the target holds a copy of the site, as after the move. */
async function seed(forms: Record<string, Omit<Form, 'id'>> = { contact: CONTACT }) {
  const s = await store();
  await s.setDoc(paths.site(SOURCE, SITE), { name: 'Shop', language: 'en', created_at: '2026-01-01T00:00:00Z', transfer: frozen });
  await s.setDoc(paths.site(TARGET, SITE), { name: 'Shop', language: 'en', created_at: '2026-01-01T00:00:00Z' });
  for (const [id, form] of Object.entries(forms)) {
    await s.setDoc(`${paths.forms(SOURCE, SITE)}/${id}`, form);
    await s.setDoc(`${paths.forms(TARGET, SITE)}/${id}`, form);
  }
}

async function post(fields: Record<string, string>, ip = '10.0.0.7'): Promise<{ status: number; json: any; headers: Headers }> {
  const { POST } = await import('../../pages/api/forms/submit');
  const request = new Request('http://localhost/api/forms/submit', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', 'x-forwarded-for': ip, 'user-agent': USER_AGENT },
    body: new URLSearchParams(fields).toString(),
  });
  const response = await POST({ request } as never) as Response;
  return { status: response.status, json: await response.json().catch(() => null), headers: response.headers };
}

async function token(formId = 'contact') {
  const { signFormToken } = await import('../../lib/forms-signing');
  return signFormToken(SOURCE, SITE, formId);
}

async function ticket(formId = 'contact') {
  const { signFormTicket } = await import('../../lib/forms-signing');
  return signFormTicket({ orgId: SOURCE, siteId: SITE, formId, iat: Date.now() - 10_000, turnstile: null }).ticket;
}

async function heldPosts() {
  return (await store()).listDocs<Record<string, any>>(siteTransferPaths.heldPosts(TRANSFER));
}

async function sourceTree() {
  const s = await store();
  return s.listTree ? s.listTree(paths.site(SOURCE, SITE)) : [];
}

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  process.env.FORMS_HMAC_SECRET = 'h'.repeat(48);
});
afterEach(async () => {
  vi.restoreAllMocks();
  const { _resetActionRegistryForTests } = await import('../../lib/forms/actions');
  _resetActionRegistryForTests();
});

describe('a post to a frozen site', () => {
  it('is held by the transfer, writes nothing beneath the site and keeps no IP address or user agent', async () => {
    await seed();
    const before = await sourceTree();
    const answer = await post({ _token: await token(), _protocol: '1', _ticket: await ticket(), name: 'Grace' }, '10.0.0.42');
    expect(answer.status).toBe(200);
    expect(answer.json).toMatchObject({ v: 1, ok: true, done: true, form_id: 'contact', results: [], held: true, message: 'Thanks, Grace!' });
    expect(await sourceTree()).toEqual(before);
    const s = await store();
    expect(await s.listDocs(paths.submissions(SOURCE, SITE))).toEqual([]);
    expect(await s.listDocs(`${paths.site(SOURCE, SITE)}/form_tickets`)).toEqual([]);
    const held = await heldPosts();
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({
      form_id: 'contact', identity: { orgId: SOURCE, siteId: SITE }, status: 'held', first_step: true, next: false, step_id: 'main',
      accumulated: { data: { name: 'Grace' }, step: 'main' },
    });
    expect(held[0].id).toMatch(/^t-/);
    expect(typeof held[0].sequence).toBe('number');
    const stored = JSON.stringify(held[0]);
    expect(stored).not.toContain('10.0.0.42');
    expect(stored).not.toContain(USER_AGENT);
    expect(held[0].data._ticket).toBeUndefined();
  });

  it('still refuses invalid answers instead of holding them', async () => {
    await seed();
    const answer = await post({ _token: await token(), _protocol: '1', _ticket: await ticket(), name: '' });
    expect(answer.status).toBe(400);
    expect(answer.json.errors[0]).toMatchObject({ field: 'name', code: 'required' });
    expect(await heldPosts()).toEqual([]);
  });

  it('holds a ticket once', async () => {
    await seed();
    const once = await ticket();
    expect((await post({ _token: await token(), _protocol: '1', _ticket: once, name: 'Grace' })).status).toBe(200);
    const again = await post({ _token: await token(), _protocol: '1', _ticket: once, name: 'Grace' }, '10.0.0.8');
    expect(again.status).toBe(409);
    expect(again.json.errors[0].code).toBe('ticket_used');
    expect(await heldPosts()).toHaveLength(1);
  });

  it('answers a retry of required actions with 503 site_moving', async () => {
    await seed();
    const { signFormState } = await import('../../lib/forms-signing');
    const retry = signFormState({ orgId: SOURCE, siteId: SITE, formId: 'contact', submissionId: 'sub-1', step: '$actions' });
    const answer = await post({ _token: await token(), _protocol: '1', _retry: retry });
    expect(answer.status).toBe(503);
    expect(answer.json.errors[0]).toMatchObject({ code: 'site_transfer_in_progress', message: formMessage('site_moving', 'en') });
    expect(answer.json.retry).toBe(retry);
    expect(await heldPosts()).toEqual([]);
  });

  it('tells the visitor that required actions run after the move', async () => {
    await seed({ contact: { ...CONTACT, actions: [{ type: 'extension:inst-1:save', config: {} }] } as Omit<Form, 'id'> });
    const answer = await post({ _token: await token(), _protocol: '1', _ticket: await ticket(), name: 'Grace' });
    expect(answer.status).toBe(200);
    expect(answer.json).toMatchObject({ ok: true, done: true, held: true, message: formMessage('site_moving_held', 'en') });
    expect(answer.json.message).not.toMatch(/minute/);
  });
});

describe('replaying held posts', () => {
  it('delivers to the destination with the normal actions, once', async () => {
    const run = vi.fn(async () => {});
    const { actionRegistry, _resetActionRegistryForTests } = await import('../../lib/forms/actions');
    _resetActionRegistryForTests();
    (await actionRegistry()).set('test/record', { type: 'test/record', label: 'Record', run } as never);
    await seed({ contact: { ...CONTACT, actions: [{ type: 'test/record', config: {} }] } as Omit<Form, 'id'> });
    expect((await post({ _token: await token(), _protocol: '1', _ticket: await ticket(), name: 'Grace' })).status).toBe(200);
    expect(run).not.toHaveBeenCalled();
    const [held] = await heldPosts();

    // The move finished: the source is gone, the target serves the site.
    const s = await store();
    await s.deleteDoc(paths.site(SOURCE, SITE));
    const { countHeldFormPosts, replayHeldFormPosts } = await import('../../lib/site-transfer/held-posts');
    expect(await countHeldFormPosts(TRANSFER)).toBe(1);
    expect(await replayHeldFormPosts(TRANSFER, { orgId: TARGET, siteId: SITE })).toEqual({ done: true, delivered: 1, failed: 0 });
    const submissions = await s.listDocs<Record<string, any>>(paths.submissions(TARGET, SITE));
    expect(submissions).toHaveLength(1);
    expect(submissions[0]).toMatchObject({ id: held.submission_id, form_id: 'contact', status: 'complete', data: { name: 'Grace' } });
    expect(submissions[0].ip).toBeUndefined();
    expect(run).toHaveBeenCalledTimes(1);
    expect(await countHeldFormPosts(TRANSFER)).toBe(0);

    expect(await replayHeldFormPosts(TRANSFER, { orgId: TARGET, siteId: SITE })).toEqual({ done: true, delivered: 0, failed: 0 });
    expect(await s.listDocs(paths.submissions(TARGET, SITE))).toHaveLength(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('counts a post whose submission already reached the site as delivered', async () => {
    await seed();
    await post({ _token: await token(), _protocol: '1', _ticket: await ticket(), name: 'Grace' });
    const [held] = await heldPosts();
    const s = await store();
    await s.setDoc(`${paths.submissions(TARGET, SITE)}/${held.submission_id}`, { form_id: 'contact', status: 'complete', data: { name: 'Grace' }, held_post_id: held.id });
    const { replayHeldFormPosts } = await import('../../lib/site-transfer/held-posts');
    expect(await replayHeldFormPosts(TRANSFER, { orgId: TARGET, siteId: SITE })).toEqual({ done: true, delivered: 1, failed: 0 });
    expect(await s.listDocs(paths.submissions(TARGET, SITE))).toHaveLength(1);
  });

  it('continues a multi-step submission across held steps and delivers one complete submission', async () => {
    await seed({ application: TWO_STEPS });
    const tok = await token('application');
    const first = await post({ _token: tok, _protocol: '1', _ticket: await ticket('application'), company: 'Acme AB' });
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ ok: true, next_step: 'step2' });
    const { signFormState, verifyFormState } = await import('../../lib/forms-signing');
    const state = verifyFormState(first.json.state)!;
    const [held1] = await heldPosts();
    expect(state.submissionId).toBe(held1.submission_id);
    // A person takes a moment between steps.
    const aged = signFormState({ ...state, iat: Date.now() - 5_000 });
    const second = await post({ _token: tok, _protocol: '1', _state: aged, email: ' ada@example.test ' });
    expect(second.status).toBe(200);
    expect(second.json).toMatchObject({ ok: true, done: true, held: true });
    const held = await heldPosts();
    expect(held).toHaveLength(2);
    const last = held.find((record) => record.step_id === 'step2')!;
    expect(last).toMatchObject({ submission_id: held1.submission_id, first_step: false, next: false,
      accumulated: { data: { company: 'Acme AB', email: 'ada@example.test' } } });
    // The held submission is complete: its last step cannot be sent again.
    const again = await post({ _token: tok, _protocol: '1', _state: aged, email: 'ada@example.test' }, '10.0.0.9');
    expect(again.status).toBe(409);
    expect(await heldPosts()).toHaveLength(2);
    expect(await (await store()).listDocs(paths.submissions(SOURCE, SITE))).toEqual([]);

    const { replayHeldFormPosts } = await import('../../lib/site-transfer/held-posts');
    expect(await replayHeldFormPosts(TRANSFER, { orgId: TARGET, siteId: SITE })).toEqual({ done: true, delivered: 2, failed: 0 });
    const submissions = await (await store()).listDocs<Record<string, any>>(paths.submissions(TARGET, SITE));
    expect(submissions).toHaveLength(1);
    expect(submissions[0]).toMatchObject({ id: held1.submission_id, status: 'complete', step: 'step2', data: { company: 'Acme AB', email: 'ada@example.test' } });
  });

  it('replays to the source when the transfer is cancelled, within a budget', async () => {
    await seed();
    for (const name of ['Ada', 'Grace', 'Linus']) {
      expect((await post({ _token: await token(), _protocol: '1', _ticket: await ticket(), name }, `10.0.1.${name.length}`)).status).toBe(200);
    }
    const s = await store();
    await s.updateDoc(paths.site(SOURCE, SITE), { transfer: null });
    const { replayHeldFormPosts } = await import('../../lib/site-transfer/held-posts');
    expect(await replayHeldFormPosts(TRANSFER, { orgId: SOURCE, siteId: SITE }, { budget: 2 })).toEqual({ done: false, delivered: 2, failed: 0 });
    expect(await replayHeldFormPosts(TRANSFER, { orgId: SOURCE, siteId: SITE }, { budget: 2 })).toEqual({ done: true, delivered: 1, failed: 0 });
    const names = (await s.listDocs<Record<string, any>>(paths.submissions(SOURCE, SITE))).map((sub) => sub.data.name).sort();
    expect(names).toEqual(['Ada', 'Grace', 'Linus']);
  });

  it('delivers nothing while the destination is frozen', async () => {
    await seed();
    await post({ _token: await token(), _protocol: '1', _ticket: await ticket(), name: 'Grace' });
    const s = await store();
    await s.updateDoc(paths.site(TARGET, SITE), { transfer: frozen });
    const { replayHeldFormPosts, countHeldFormPosts } = await import('../../lib/site-transfer/held-posts');
    expect(await replayHeldFormPosts(TRANSFER, { orgId: TARGET, siteId: SITE })).toEqual({ done: false, delivered: 0, failed: 0 });
    expect(await s.listDocs(paths.submissions(TARGET, SITE))).toEqual([]);
    expect(await countHeldFormPosts(TRANSFER)).toBe(1);
  });

  it('keeps a post the destination refuses as failed and does not retry it', async () => {
    await seed();
    await post({ _token: await token(), _protocol: '1', _ticket: await ticket(), name: 'Grace' });
    const s = await store();
    await s.deleteDoc(`${paths.forms(TARGET, SITE)}/contact`);
    const { replayHeldFormPosts } = await import('../../lib/site-transfer/held-posts');
    expect(await replayHeldFormPosts(TRANSFER, { orgId: TARGET, siteId: SITE })).toEqual({ done: true, delivered: 0, failed: 1 });
    const [failed] = await heldPosts();
    expect(failed).toMatchObject({ status: 'failed', failure: { status: 404, code: 'form_not_found' }, data: { name: 'Grace' } });
    expect(await replayHeldFormPosts(TRANSFER, { orgId: TARGET, siteId: SITE })).toEqual({ done: true, delivered: 0, failed: 0 });
  });
});

describe('the write fence of a form post', () => {
  /** Freeze the site just before the first fence of the site is written, as a transfer that froze it after the post read it. */
  async function freezeBeforeTheFence(org: string) {
    const s = await store();
    const original = s.compareAndReplaceDoc.bind(s);
    let frozenOnce = false;
    vi.spyOn(s, 'compareAndReplaceDoc').mockImplementation((async (path: string, ...rest: unknown[]) => {
      if (!frozenOnce && path.startsWith(`${paths.site(org, SITE)}/form_write_fences/`)) {
        frozenOnce = true;
        await s.updateDoc(paths.site(org, SITE), { transfer: frozen });
      }
      return (original as (...args: unknown[]) => Promise<boolean>)(path, ...rest);
    }) as never);
  }

  it('is closed after a post to a site that is not frozen', async () => {
    await seed();
    const s = await store();
    await s.updateDoc(paths.site(SOURCE, SITE), { transfer: null });
    expect((await post({ _token: await token(), _protocol: '1', _ticket: await ticket(), name: 'Grace' })).status).toBe(200);
    expect(await s.listDocs(paths.submissions(SOURCE, SITE))).toHaveLength(1);
    expect(await s.listDocs(`${paths.site(SOURCE, SITE)}/form_write_fences`)).toEqual([]);
    const { formWritesInFlight } = await import('../../lib/forms/write-fence');
    expect(await formWritesInFlight(SOURCE, SITE)).toBe(false);
  });

  it('holds a post when the site froze after the post read it, and writes nothing beneath the site', async () => {
    await seed();
    const s = await store();
    await s.updateDoc(paths.site(SOURCE, SITE), { transfer: null });
    await freezeBeforeTheFence(SOURCE);
    const answer = await post({ _token: await token(), _protocol: '1', _ticket: await ticket(), name: 'Grace' });
    expect(answer.status).toBe(200);
    expect(answer.json).toMatchObject({ ok: true, done: true, held: true });
    expect(await s.listDocs(paths.submissions(SOURCE, SITE))).toEqual([]);
    expect(await s.listDocs(`${paths.site(SOURCE, SITE)}/form_write_fences`)).toEqual([]);
    expect(await heldPosts()).toHaveLength(1);
  });

  it('is seen by a transfer while it is open, and not once it expired', async () => {
    await seed();
    const s = await store();
    await s.updateDoc(paths.site(SOURCE, SITE), { transfer: null });
    const { FORM_WRITE_FENCE_TTL_MS, closeFormWriteFence, formWritesInFlight, openFormWriteFence } = await import('../../lib/forms/write-fence');
    const now = Date.now();
    const fence = await openFormWriteFence(SOURCE, SITE, now);
    expect(fence).toMatchObject({ open: true });
    expect(await formWritesInFlight(SOURCE, SITE, now + 1000)).toBe(true);
    expect(await formWritesInFlight(SOURCE, SITE, now + FORM_WRITE_FENCE_TTL_MS + 1)).toBe(false);
    await closeFormWriteFence((fence as { path: string }).path);
    expect(await formWritesInFlight(SOURCE, SITE, now + 1000)).toBe(false);
  });

  it('lets a replay that finds the destination frozen give its claim back instead of failing the post', async () => {
    await seed();
    await post({ _token: await token(), _protocol: '1', _ticket: await ticket(), name: 'Grace' });
    await freezeBeforeTheFence(TARGET);
    const { replayHeldFormPosts, countHeldFormPosts } = await import('../../lib/site-transfer/held-posts');
    expect(await replayHeldFormPosts(TRANSFER, { orgId: TARGET, siteId: SITE })).toEqual({ done: false, delivered: 0, failed: 0 });
    const [waiting] = await heldPosts();
    expect(waiting).toMatchObject({ status: 'held', claimed_at: null });
    expect(await countHeldFormPosts(TRANSFER)).toBe(1);
    // Unfrozen again, the next replay delivers it.
    vi.restoreAllMocks();
    await (await store()).updateDoc(paths.site(TARGET, SITE), { transfer: null });
    expect(await replayHeldFormPosts(TRANSFER, { orgId: TARGET, siteId: SITE })).toEqual({ done: true, delivered: 1, failed: 0 });
  });
});

describe('a write fence that cannot be opened', () => {
  it('answers 503 with Retry-After and a message to try again, and stores nothing', async () => {
    await seed();
    const s = await store();
    await s.updateDoc(paths.site(SOURCE, SITE), { transfer: null });
    const original = s.compareAndReplaceDoc.bind(s);
    vi.spyOn(s, 'compareAndReplaceDoc').mockImplementation((async (path: string, ...rest: unknown[]) =>
      path.includes('/form_write_fences/') ? false : (original as (...args: unknown[]) => Promise<boolean>)(path, ...rest)) as never);
    const answer = await post({ _token: await token(), _protocol: '1', _ticket: await ticket(), name: 'Grace' });
    expect(answer.status).toBe(503);
    expect(answer.headers.get('retry-after')).toBe('5');
    expect(answer.json).toMatchObject({ ok: false, errors: [{ field: null, code: 'form_write_busy', message: formMessage('fail', 'en') }] });
    vi.restoreAllMocks();
    expect(await s.listDocs(paths.submissions(SOURCE, SITE))).toEqual([]);
    expect(await heldPosts()).toEqual([]);
  });
});

describe('a replay whose write fence cannot be opened', () => {
  it('gives the claim back and keeps the post for the next replay', async () => {
    await seed();
    await post({ _token: await token(), _protocol: '1', _ticket: await ticket(), name: 'Grace' });
    const s = await store();
    const original = s.compareAndReplaceDoc.bind(s);
    vi.spyOn(s, 'compareAndReplaceDoc').mockImplementation((async (path: string, ...rest: unknown[]) =>
      path.includes('/form_write_fences/') ? false : (original as (...args: unknown[]) => Promise<boolean>)(path, ...rest)) as never);
    const { replayHeldFormPosts } = await import('../../lib/site-transfer/held-posts');
    expect(await replayHeldFormPosts(TRANSFER, { orgId: TARGET, siteId: SITE })).toEqual({ done: false, delivered: 0, failed: 0 });
    expect((await heldPosts())[0]).toMatchObject({ status: 'held', claimed_at: null });
  });
});

describe('the write fence on the production store (sharded, with the site document mirrored)', () => {
  async function sharded() {
    const { SqlDocumentEngine } = await import('../../lib/store/sql-engine');
    const { nodeSqliteDriver } = await import('../../lib/store/node-sqlite');
    const { localTransport } = await import('../../lib/store/sql-store');
    const { ShardedStore } = await import('../../lib/store/sharded-store');
    const { setRuntimeStore } = await import('../../lib/datastore');
    const engines = new Map<string, InstanceType<typeof SqlDocumentEngine>>();
    let n = 0;
    const store = new ShardedStore({ transport: name => {
      if (!engines.has(name)) engines.set(name, new SqlDocumentEngine(nodeSqliteDriver(':memory:')));
      return localTransport(engines.get(name)!);
    } }, () => `id${n++}`);
    setRuntimeStore(() => store);
    return store;
  }
  afterEach(async () => { (await import('../../lib/datastore')).setRuntimeStore(null); });

  it('opens beneath the site, is seen while open, and fails against a site document that changed', async () => {
    const s = await sharded();
    await s.setDoc(paths.site(SOURCE, SITE), { name: 'Shop', language: 'en', created_at: '2026-01-01T00:00:00Z' });
    const { formWritesInFlight, openFormWriteFence } = await import('../../lib/forms/write-fence');
    const fence = await openFormWriteFence(SOURCE, SITE);
    expect(fence).toMatchObject({ open: true });
    expect(await formWritesInFlight(SOURCE, SITE)).toBe(true);
    // The same guarded write as the fence, against the site document as read before a freeze.
    const read = await s.getDoc<Record<string, unknown>>(paths.site(SOURCE, SITE));
    await s.updateDoc(paths.site(SOURCE, SITE), { transfer: frozen });
    const stale = await s.compareAndReplaceDoc(`${paths.site(SOURCE, SITE)}/form_write_fences/late`, null, { expires_at: Date.now() + 60_000 },
      [{ path: paths.site(SOURCE, SITE), data: {}, expected: read, guardOnly: true }]);
    expect(stale).toBe(false);
    expect(await s.getDoc(`${paths.site(SOURCE, SITE)}/form_write_fences/late`)).toBeNull();
    expect(await openFormWriteFence(SOURCE, SITE)).toMatchObject({ open: false });
  });

  it('holds a post when the site froze after the post read it', async () => {
    const s = await sharded();
    await s.setDoc(paths.site(SOURCE, SITE), { name: 'Shop', language: 'en', created_at: '2026-01-01T00:00:00Z' });
    await s.setDoc(paths.site(TARGET, SITE), { name: 'Shop', language: 'en', created_at: '2026-01-01T00:00:00Z' });
    await s.setDoc(`${paths.forms(SOURCE, SITE)}/contact`, CONTACT);
    const original = s.compareAndReplaceDoc.bind(s);
    let frozenOnce = false;
    vi.spyOn(s, 'compareAndReplaceDoc').mockImplementation((async (path: string, ...rest: unknown[]) => {
      if (!frozenOnce && path.startsWith(`${paths.site(SOURCE, SITE)}/form_write_fences/`)) {
        frozenOnce = true;
        await s.updateDoc(paths.site(SOURCE, SITE), { transfer: frozen });
      }
      return (original as (...args: unknown[]) => Promise<boolean>)(path, ...rest);
    }) as never);
    const answer = await post({ _token: await token(), _protocol: '1', _ticket: await ticket(), name: 'Grace' });
    expect(frozenOnce).toBe(true);
    expect(answer.json).toMatchObject({ ok: true, held: true });
    expect(await s.listDocs(paths.submissions(SOURCE, SITE))).toEqual([]);
    expect(await heldPosts()).toHaveLength(1);
  });
});
