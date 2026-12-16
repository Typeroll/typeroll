import { beforeEach, expect, it, vi } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { bulkRedirectItems, preflightBulkRedirects, prepareBulkRedirects, rollbackBulkRedirects, publicationBulkRedirects, saveBulkPlan, readBulkPlan, verifyBulkRedirects, checkBulkRedirects, inspectBulkRedirects, bulkRedirectReceiptPath, BULK_REDIRECT_CHECKS_PER_ATTEMPT, BULK_REDIRECT_RECEIPT_TTL_MS, BULK_REDIRECT_REUSE_SAMPLE, type BulkRedirectReceipt, releaseStagedBulkRedirects, pruneBulkRedirects, pruneBulkRedirectsAfter, type BulkRedirectContext } from '../../lib/publishing/bulk-redirects';
import { pagesRedirectsFile, paths, siteTransferPaths, type PagesPathRedirect } from '@typeroll/shared';
import { siteDomainConfigPath } from '../../lib/publishing/domain-config';
import { digest, ProviderError, type ProviderClient } from '../../lib/publishing/providers.mjs';
import { generatedCloudflareNames } from '../../lib/publishing/cloudflare-account-claims';
import { getSiteDomains, saveSiteDomains } from '../../lib/publishing/domain-config';

const cloudflare = vi.hoisted(() => ({ client: null as null | ((group: string) => Promise<unknown>) }));
vi.mock('../../lib/publishing/cloudflare-oauth', async importOriginal => ({
  ...await importOriginal<typeof import('../../lib/publishing/cloudflare-oauth')>(),
  cloudflareClient: async (_org: string, _fetch: unknown, _revision: unknown, group: string) => {
    if (!cloudflare.client) throw Error('No Cloudflare client in this test');
    return cloudflare.client(group);
  },
}));

const ctx: BulkRedirectContext = { org: 'org', account: 'a'.repeat(32), site: 'one', version: 'main', host: 'www.example.test', publication: 'p1', job: 'organizations/org/sites/one/deploys/job1' };
const rules = [{ from_path: '/old/', to_path: '/new/?fixed=1#part', status_code: 302 as const }];
// Items of other owners stay only while the Organization still backs them.
async function seedSite(site: string, host: string | null, versions: string[] = []) {
  await getStore().setDoc(paths.site(ctx.org, site), { name: site });
  for (const version of versions) await getStore().setDoc(paths.version(ctx.org, site, version), { name: version, kind: 'branch' });
  if (host) await getStore().setDoc(siteDomainConfigPath(ctx.org, site), { revision: 'r', desired: { website_host: host, media_host: null, media_path_prefix: '' },
    active: { website_host: host, media_host: null, media_path_prefix: '' }, media_aliases: [], dns_mode: 'automatic', state: 'live' });
}
beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore(); cloudflare.client = null;
  await seedSite('one', 'www.example.test'); await seedSite('two', 'second.example.test'); await seedSite('other', 'other.example.test');
});

function provider() {
  const state = { lists: [] as any[], rules: [] as any[], items: {} as Record<string, any[]>, operations: {} as Record<string, any>, writes: [] as string[], next: 1, pending: false, reject: false, uncertain: false, pageSize: 500, itemReads: [] as Array<{ start: number; perPage: number }> };
  const client: ProviderClient = async (route, options = {}) => {
    const root = `/accounts/${ctx.account}`;
    if (!route.startsWith(root)) throw Error('Wrong account');
    const local = route.slice(root.length), method = options.method ?? 'GET', body = options.body as any;
    if (method !== 'GET') { state.writes.push(method + ' ' + local); if (state.reject) throw new ProviderError('Cloudflare', 400); }
    if (local === '/rules/lists') {
      if (method === 'GET') return state.lists.map(list => ({ ...list, num_items: (state.items[list.id] ?? []).length }));
      const list = { ...body, id: `l${state.next++}`, num_items: 0 }; state.lists.push(list); return list;
    }
    if (local.includes('/bulk_operations/')) return state.operations[local.split('/').pop()!];
    if (local.includes('/items')) {
      const id = local.split('/')[3];
      if (method === 'PUT') {
        const operation = (state.next++).toString(16).padStart(32, '0');
        state.items[id] = structuredClone(body);
        state.operations[operation] = { status: state.pending ? 'pending' : 'completed' };
        if (state.uncertain) { state.uncertain = false; throw Error('connection lost after successful write'); }
        return { operation_id: operation };
      }
      const query = new URL('https://api.test' + local).searchParams;
      const start = Number(query.get('cursor')) || 0, perPage = Number(query.get('per_page'));
      // The real endpoint rejects oversized pages with code 10027, even on an empty list.
      expect(perPage).toBeGreaterThanOrEqual(1);
      expect(perPage).toBeLessThanOrEqual(500);
      state.itemReads.push({ start, perPage });
      const all = state.items[id] ?? [], page = all.slice(start, start + Math.min(state.pageSize, perPage));
      const presented = page.map(item => ({ ...item, redirect: { ...item.redirect, source_url: decodeURI(item.redirect.source_url), target_url: decodeURI(item.redirect.target_url) } }));
      return { result: presented, result_info: { cursors: { after: start + page.length < all.length ? String(start + page.length) : '' } } };
    }
    if (local.endsWith('/entrypoint')) return state.rules.length ? { id: 'entry', rules: structuredClone(state.rules) } : null;
    if (local === '/rulesets' && method === 'POST') { state.rules.push(...body.rules.map((rule: any) => ({ ...rule, id: 'owned' }))); return {}; }
    if (local.includes('/rulesets/entry/rules')) {
      if (method === 'POST') state.rules.push({ ...body, id: 'owned' });
      else state.rules = state.rules.map(rule => rule.id === local.split('/').pop() ? { ...body, id: rule.id } : rule);
      return {};
    }
    throw Error('Unexpected provider call: ' + method + ' ' + local);
  };
  return { state, client };
}
async function finish(p: ReturnType<typeof provider>, context = ctx, redirects: PagesPathRedirect[] = rules, activate = true) {
  for (let i = 0; i < 6; i++) if (await prepareBulkRedirects(context, redirects, p.client, activate)) return;
  throw Error('did not finish');
}

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const configRoutes = [`/accounts/${ctx.account}/rules/lists`, `/accounts/${ctx.account}/rulesets/phases/http_request_redirect/entrypoint`];
const preflightHost = 'www.example.com';
function blockedConfigurationReads(client: ProviderClient) {
  const bothStarted = deferred<void>(), firstSettled = deferred<void>();
  const blocked = configRoutes.map(() => deferred<void>()), entered: string[] = [];
  const wrapped: ProviderClient = async (route, options = {}) => {
    const index = configRoutes.indexOf(route);
    if ((options.method ?? 'GET') === 'GET' && index !== -1 && !entered.includes(route)) {
      entered.push(route);
      if (entered.length === 2) bothStarted.resolve();
      try { await blocked[index]!.promise; return await client(route, options); }
      finally { firstSettled.resolve(); }
    }
    return client(route, options);
  };
  return { client: wrapped, blocked, entered, bothStarted: bothStarted.promise, firstSettled: firstSettled.promise };
}
async function preflightProvider(p: ReturnType<typeof provider>): Promise<ProviderClient> {
  await getStore().setDoc(`organizations/${ctx.org}/publishing_connections/cloudflare`, {
    status: 'connected', revision: 'fixture', cloudflare: { account_id: ctx.account },
  });
  return async (route, options) => {
    if (route.startsWith('/zones?')) return [{ id: 'zone', name: 'example.com', account: { id: ctx.account }, status: 'active' }];
    if (route === `/zones/zone/dns_records?name=${preflightHost}&per_page=100`) return [{ name: preflightHost, proxied: true }];
    return p.client(route, options);
  };
}

for (const stage of ['preflight', 'prepare'] as const) {
  it(`overlaps the two independent ${stage} reads and waits for both before proceeding`, async () => {
    const p = provider(), gate = blockedConfigurationReads(stage === 'preflight' ? await preflightProvider(p) : p.client);
    let settled = false;
    const operation = (stage === 'preflight' ? preflightBulkRedirects(ctx.org, 'default', ctx.account, preflightHost, gate.client)
      : prepareBulkRedirects(ctx, rules, gate.client)).then(value => ({ value }), error => ({ error })).finally(() => { settled = true; });
    await Promise.race([gate.bothStarted, operation.then(() => { throw Error('Configuration reads did not overlap'); })]);
    expect(gate.entered.sort()).toEqual([...configRoutes].sort());
    gate.blocked[1]!.resolve(); // Completion order must not swap lists and entrypoint results.
    await gate.firstSettled;
    expect(settled).toBe(false);
    expect(p.state.writes).toEqual([]);
    gate.blocked[0]!.resolve();
    expect(await operation).not.toHaveProperty('error');
    if (stage === 'preflight') expect(p.state.writes).toEqual([]);
    else expect(p.state.writes).toEqual(expect.arrayContaining([expect.stringContaining('PUT /rules/lists/')]));
  });

  for (const failedIndex of [0, 1]) it(`drains a failed ${stage} read ${failedIndex} before returning or releasing its lease`, async () => {
    const p = provider(), gate = blockedConfigurationReads(stage === 'preflight' ? await preflightProvider(p) : p.client);
    const failure = Error('Read failed'); let settled = false;
    const operation = (stage === 'preflight' ? preflightBulkRedirects(ctx.org, 'default', ctx.account, preflightHost, gate.client)
      : prepareBulkRedirects(ctx, rules, gate.client)).then(() => null, error => error).finally(() => { settled = true; });
    await gate.bothStarted;
    gate.blocked[failedIndex]!.reject(failure);
    await gate.firstSettled;
    expect(settled).toBe(false);
    expect(p.state.writes).toEqual([]);
    const stateKey = `organizations/${ctx.org}/publishing/bulk_redirects_${ctx.account}`;
    if (stage === 'prepare') expect(await getStore().getDoc(stateKey)).toMatchObject({ lease: expect.any(String), until: expect.any(Number) });
    gate.blocked[1 - failedIndex]!.resolve();
    expect(await operation).toBe(failure);
    expect(p.state.writes).toEqual([]);
    if (stage === 'prepare') expect(await getStore().getDoc(stateKey)).toMatchObject({ lease: null, until: 0 });
  });
}

it('keeps the fresh activation entrypoint read immediately before the owned pointer write', async () => {
  const p = provider(); await finish(p, ctx, rules, false);
  const original = p.client, events: string[] = [];
  p.client = async (route, options = {}) => { events.push(`${options.method ?? 'GET'} ${route}`); return original(route, options); };
  await finish(p);
  const pointer = events.findIndex(event => event === `POST /accounts/${ctx.account}/rulesets`);
  expect(pointer).toBeGreaterThan(0);
  expect(events[pointer - 1]).toBe(`GET ${configRoutes[1]}`);
  expect(events[pointer + 1]).toBe(`GET ${configRoutes[1]}`);
  expect(events.filter(event => event === `GET ${configRoutes[1]}`)).toHaveLength(3);
});

it('stages before activation and keeps exact status, target, host and query behavior', async () => {
  const p = provider();
  await finish(p, ctx, rules, false);
  expect(p.state.rules).toHaveLength(0);
  const items = Object.values(p.state.items).flat();
  expect(items[0].redirect).toEqual({ source_url: 'www.example.test/old/', target_url: 'https://www.example.test/new/?fixed=1#part', status_code: 302,
    include_subdomains: false, subpath_matching: false, preserve_path_suffix: false, preserve_query_string: false });
  await finish(p);
  expect(p.state.rules).toHaveLength(1);
  expect(p.state.rules[0].expression).toContain(' in $typeroll_redirects_');
  expect(() => bulkRedirectItems({ ...ctx, host: 'x.pages.dev' }, rules)).toThrow('proxied');
  expect(bulkRedirectItems(ctx, [{ ...rules[0]!, from_path: '/åäö/%2F/' }])[0]!.redirect.source_url).toBe('www.example.test/%C3%A5%C3%A4%C3%B6/%2F/');
  expect(() => bulkRedirectItems(ctx, [{ ...rules[0]!, from_path: '/old/%2e%2e/live' }])).toThrow('dot segment');
});
it('preserves another site and foreign account rules through a shared-list switch', async () => {
  const p = provider();
  p.state.rules.push({ id: 'foreign', ref: 'customer', action: 'redirect', expression: 'customer rule' });
  await finish(p);
  const other = { ...ctx, site: 'two', host: 'second.example.test', publication: 'p2', job: 'organizations/org/sites/two/deploys/job2' };
  p.state.pageSize = 1;
  await finish(p, other);
  expect(p.state.rules.find(r => r.id === 'foreign').expression).toBe('customer rule');
  const active = p.state.rules.find(r => r.ref !== 'customer').action_parameters.from_list.name;
  const id = p.state.lists.find(l => l.name === active).id;
  expect(p.state.items[id].map(i => i.redirect.source_url).sort()).toEqual(['second.example.test/old/', 'www.example.test/old/']);
  expect(p.state.lists).toHaveLength(2);
  const writes = p.state.writes.length;
  await finish(p, other);
  expect(p.state.writes).toHaveLength(writes);
});
it('retains exact unchanged redirect bytes across publications and moves rollback ownership', async () => {
  const p = provider(); await finish(p);
  const before = structuredClone(p.state.items), writes = p.state.writes.length;
  const next = { ...ctx, publication: 'page-only-change', job: ctx.job + '-page-only' };
  await finish(p, next, rules, false);
  await finish(p, next);
  expect(p.state.items).toEqual(before);
  expect(p.state.writes).toHaveLength(writes);
  // Its inherited comment still names the first publication. That is not
  // authority for an earlier rollback to erase the newer publication's rules.
  await expect(rollbackBulkRedirects(ctx, p.client)).rejects.toMatchObject({ code: 'bulk_redirect_rollback_conflict' });
  expect(p.state.items).toEqual(before);
  expect(p.state.writes).toHaveLength(writes);
});
it('rechecks provider mappings rather than trusting an unchanged requested plan', async () => {
  const p = provider(); await finish(p);
  const active = p.state.rules[0].action_parameters.from_list.name;
  const list = p.state.lists.find(item => item.name === active);
  p.state.items[list.id][0].redirect.target_url = 'https://www.example.test/drift/';
  const next = { ...ctx, publication: 'restore-authored-mapping', job: ctx.job + '-next' };
  await finish(p, next);
  const current = p.state.rules[0].action_parameters.from_list.name;
  expect(p.state.items[p.state.lists.find(item => item.name === current).id][0].redirect.target_url).toBe('https://www.example.test/new/?fixed=1#part');
});
it('does not reuse mappings belonging to another host or another site', async () => {
  const p = provider(); await finish(p);
  const next = { ...ctx, site: 'other', host: 'other.example.test', publication: 'other', job: ctx.job + '-other' };
  await finish(p, next);
  const active = p.state.rules[0].action_parameters.from_list.name;
  const items = p.state.items[p.state.lists.find(item => item.name === active).id];
  expect(items.map((item: any) => item.redirect.source_url).sort()).toEqual(['other.example.test/old/', 'www.example.test/old/']);
});
it('recovers a lost write response without activating partial contents', async () => {
  const p = provider(); p.state.uncertain = true;
  await expect(prepareBulkRedirects(ctx, rules, p.client)).rejects.toThrow('connection lost');
  expect(p.state.rules).toHaveLength(0);
  await finish(p);
  expect(p.state.writes.filter(w => w.startsWith('PUT'))).toHaveLength(1);
});
it('waits for asynchronous completion and serializes different publications', async () => {
  const p = provider(); p.state.pending = true;
  await getStore().setDoc(ctx.job, { status: 'running' });
  expect(await prepareBulkRedirects(ctx, rules, p.client)).toBe(false);
  expect(await prepareBulkRedirects(ctx, rules, p.client)).toBe(false);
  const other = { ...ctx, publication: 'p2', site: 'two', job: 'organizations/org/sites/two/deploys/job2' };
  expect(await prepareBulkRedirects(other, rules, p.client)).toBe(false);
  expect(p.state.rules).toHaveLength(0);
  Object.values(p.state.operations).forEach(o => { o.status = 'completed'; });
  await finish(p);
});
it('refuses a failed operation, quota errors and externally edited managed lists', async () => {
  const p = provider();
  await prepareBulkRedirects(ctx, rules, p.client);
  Object.values(p.state.operations).forEach(o => { o.status = 'failed'; });
  await expect(prepareBulkRedirects(ctx, rules, p.client)).rejects.toThrow('could not prepare');
  expect(p.state.rules).toHaveLength(0);
  const q = provider(); q.state.reject = true;
  await expect(prepareBulkRedirects({ ...ctx, org: 'another' }, rules, q.client)).rejects.toThrow('URL quota');
});
it('clears only this site from the active list when its rules fit Pages again', async () => {
  const p = provider(); await finish(p);
  await finish(p, { ...ctx, publication: 'p2' }, []);
  const active = p.state.rules[0].action_parameters.from_list.name;
  expect(p.state.items[p.state.lists.find(l => l.name === active).id] ?? []).toEqual([]);
});
it('rolls back only the affected hostname while preserving another Site', async () => {
  const p = provider(); await finish(p);
  const changed = { ...ctx, publication: 'changed', job: ctx.job + '-changed' };
  await finish(p, changed, [{ ...rules[0]!, to_path: '/changed/' }]);
  const other = { ...ctx, site: 'other', host: 'other.example.test', publication: 'other', job: ctx.job + '-other' };
  await finish(p, other);
  for (let i = 0; i < 5; i++) if (await rollbackBulkRedirects(changed, p.client)) break;
  const active = p.state.rules[0].action_parameters.from_list.name;
  const items = p.state.items[p.state.lists.find(l => l.name === active).id];
  expect(items.find((i: any) => i.redirect.source_url.startsWith(ctx.host)).redirect.target_url).toBe('https://www.example.test/new/?fixed=1#part');
  expect(items.some((i: any) => i.redirect.source_url.startsWith(other.host))).toBe(true);
});
it('does not restore an old job over a later publication that removed all its overflow', async () => {
  const p = provider(); await finish(p);
  const changed = { ...ctx, publication: 'changed', job: ctx.job + '-changed' };
  await finish(p, changed, [{ ...rules[0]!, to_path: '/changed/' }]);
  await finish(p, { ...ctx, publication: 'latest', job: ctx.job + '-latest' }, []);
  await expect(rollbackBulkRedirects(changed, p.client)).rejects.toMatchObject({ code: 'bulk_redirect_rollback_conflict' });
});
it('binds receipt plans to frozen rules and rejects changed targets', async () => {
  const redirects = Array.from({ length: 2010 }, (_, i) => ({ from_path: `/old-${i}.html`, to_path: '/new/', status_code: 301 as const }));
  const frozen = { redirects, bulk_redirects_enabled: true };
  const text = pagesRedirectsFile(redirects, {}, {}, { bulkOverflow: true });
  expect(publicationBulkRedirects(text, frozen)).toHaveLength(10);
  expect(() => publicationBulkRedirects(text.replaceAll('/new/', '/changed/'), frozen)).toThrow('frozen');
  const reference = await saveBulkPlan(ctx.job, publicationBulkRedirects(text, frozen));
  expect(await readBulkPlan(ctx.job, reference)).toHaveLength(10);
  await getStore().setDoc(ctx.job + '/bulk_redirect_plan/0', { data: '[]' });
  await expect(readBulkPlan(ctx.job, reference)).rejects.toThrow('integrity');
});
it('reads canonical empty plans from their exact digest while preserving old coordinator chunks', async () => {
  const reference = await saveBulkPlan(ctx.job, []);
  expect(reference).toMatchObject({ chunks: 1, count: 0 });
  expect(await getStore().getDoc(ctx.job + '/bulk_redirect_plan/0')).toMatchObject({ data: '[]' });
  await getStore().deleteDoc(ctx.job + '/bulk_redirect_plan/0');
  expect(await readBulkPlan(ctx.job, reference)).toEqual([]);
  await expect(readBulkPlan(ctx.job, { ...reference, digest: '0'.repeat(64) })).rejects.toThrow('Missing');
  await expect(readBulkPlan(ctx.job, { ...reference, count: 1 })).rejects.toThrow('Missing');
});
it('verifies real redirect statuses and destinations in bounded publication batches', async () => {
  const redirects = Array.from({ length: BULK_REDIRECT_CHECKS_PER_ATTEMPT + 12 }, (_, i) => ({ from_path: `/old-${i}`, to_path: '/new/#part', status_code: 301 as const }));
  const edge = async () => new Response(null, { status: 301, headers: { location: 'https://www.example.test/new/#part' } });
  expect(await verifyBulkRedirects(ctx, redirects, edge)).toBe(false);
  expect(await verifyBulkRedirects(ctx, redirects, edge)).toBe(true);
  expect(await verifyBulkRedirects({ ...ctx, job: ctx.job + 'other' }, redirects, async () => new Response(null, { status: 302, headers: { location: '/new/#part' } }))).toBe(false);
});

it('reports checked rules as progress and waits only when a batch does not answer yet', async () => {
  const redirects = Array.from({ length: 80 }, (_, i) => ({ from_path: `/old-${i}`, to_path: '/new/', status_code: 301 as const }));
  let pending = new Set(['/old-35']);
  const checked: string[] = [];
  const edge = (async (url: string) => {
    const path = new URL(url).pathname;
    checked.push(path);
    return pending.has(path) ? new Response('old page', { status: 200 }) : new Response(null, { status: 301, headers: { location: '/new/' } });
  }) as unknown as typeof fetch;
  const job = { ...ctx, job: ctx.job + '-progress' };
  // Three batches pass, the fourth holds a rule the edge does not serve yet: progress, not a wait.
  expect(await checkBulkRedirects(job, redirects, edge)).toBe('progress');
  expect(checked).toHaveLength(40);
  // The next attempt starts at that batch; with no progress at all it waits.
  checked.length = 0;
  expect(await checkBulkRedirects(job, redirects, edge)).toBe('failed');
  expect(checked[0]).toBe('/old-30');
  pending = new Set();
  checked.length = 0;
  // The remaining 50 rules fit in this attempt's share.
  expect(await checkBulkRedirects(job, redirects, edge)).toBe('verified');
  expect(checked).toHaveLength(BULK_REDIRECT_CHECKS_PER_ATTEMPT);
});

it('verifies a large overflow in a few attempts', async () => {
  // A production site with 332 rules needed 34 attempts of 10 rules, each waiting on the poll backoff.
  const redirects = Array.from({ length: 332 }, (_, i) => ({ from_path: `/old-${i}`, to_path: '/new/', status_code: 301 as const }));
  const edge = async () => new Response(null, { status: 301, headers: { location: '/new/' } });
  const outcomes: string[] = [];
  for (let attempt = 0; attempt < 20 && outcomes.at(-1) !== 'verified'; attempt++) outcomes.push(await checkBulkRedirects({ ...ctx, job: ctx.job + '-large' }, redirects, edge));
  expect(outcomes).toEqual([...Array(6).fill('progress'), 'verified']);
});

// Receipts: a verified publication vouches for its rules against the list and rule state it was verified on.
const overflow = (count: number) => Array.from({ length: count }, (_, i) => ({ from_path: `/old-${i}`, to_path: '/new/', status_code: 301 as const }));
function servingEdge(serve: (path: string) => boolean = () => true) {
  const checked: string[] = [];
  const edge = (async (url: string) => {
    const path = new URL(url).pathname;
    checked.push(path);
    return serve(path) ? new Response(null, { status: 301, headers: { location: '/new/' } }) : new Response('old page', { status: 200 });
  }) as unknown as typeof fetch;
  return { checked, edge };
}
async function verifyAll(context: BulkRedirectContext, redirects: PagesPathRedirect[], edge: typeof fetch, now = Date.now()) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const result = await inspectBulkRedirects(context, redirects, edge, now);
    if (result.status === 'verified') return result;
    if (result.status === 'failed') throw Error('verification failed');
  }
  throw Error('did not verify');
}
const publication = (n: number) => ({ ...ctx, publication: `p${n}`, job: `${ctx.job}-p${n}` });
const receipt = async (host = ctx.host) => (await getStore().getDoc<BulkRedirectReceipt>(bulkRedirectReceiptPath(ctx.org, ctx.site, host)))!;

it('reuses unchanged rules of the last verified publication and checks only a small sample again', async () => {
  const p = provider(), redirects = overflow(332), { checked, edge } = servingEdge(), verifiedAt = Date.now() - 3_600_000;
  await finish(p, publication(1), redirects);
  expect((await verifyAll(publication(1), redirects, edge, verifiedAt)).changed).toBe(332);
  expect(checked).toHaveLength(332);
  // Nothing changed: the next publication keeps the active list as it is.
  const writes = p.state.writes.length;
  await finish(p, publication(2), redirects);
  expect(p.state.writes.slice(writes).filter(write => write.includes('/items'))).toEqual([]);
  checked.length = 0;
  const result = await inspectBulkRedirects(publication(2), redirects, edge);
  expect(result).toMatchObject({ status: 'verified', total: 332, changed: 0, reused: 332 - BULK_REDIRECT_REUSE_SAMPLE, sampled: BULK_REDIRECT_REUSE_SAMPLE });
  expect(result.phase).toBe(`verifying static redirect overflow (0 of 0 new or changed, 332 reused, ${BULK_REDIRECT_REUSE_SAMPLE} of them checked again)`);
  expect(checked).toHaveLength(BULK_REDIRECT_REUSE_SAMPLE);
  // The sample is chosen per publication: the next one checks others.
  const { checked: next, edge: nextEdge } = servingEdge();
  await finish(p, publication(3), redirects);
  await inspectBulkRedirects(publication(3), redirects, nextEdge);
  expect(next).toHaveLength(BULK_REDIRECT_REUSE_SAMPLE);
  expect(next).not.toEqual(checked);
  // Reused rules keep the time they were checked; the TTL never slides on reuse.
  const times = Object.values((await receipt()).rules);
  expect(times).toHaveLength(332);
  expect(times.filter(time => time === verifiedAt).length).toBe(332 - 2 * BULK_REDIRECT_REUSE_SAMPLE + next.filter(path => checked.includes(path)).length);
});

it('checks every rule the receipt does not vouch for, first the sample, and blocks on any of them', async () => {
  const p = provider(), redirects = overflow(40), { edge } = servingEdge();
  await finish(p, publication(1), redirects);
  await verifyAll(publication(1), redirects, edge);
  // Two rules the receipt does not hold, under the same list state.
  const changed = redirects.map(rule => rule.from_path === '/old-7' ? { ...rule, to_path: '/moved/' } : rule).concat({ from_path: '/added', to_path: '/new/', status_code: 301 as const });
  const served = servingEdge(path => path !== '/old-7');
  const result = await inspectBulkRedirects(publication(2), changed, served.edge);
  expect(result).toMatchObject({ status: 'failed', changed: 2, changed_checked: 0, sampled: BULK_REDIRECT_REUSE_SAMPLE, reused: 39 - BULK_REDIRECT_REUSE_SAMPLE });
  expect(served.checked).toHaveLength(BULK_REDIRECT_REUSE_SAMPLE + 2);
  expect(served.checked.slice(-2).sort()).toEqual(['/added', '/old-7']);
  // Served as planned, it is verified and joins the receipt.
  const fixed = servingEdge(path => path !== '/old-7');
  const moved = (async (url: string) => new URL(url).pathname === '/old-7' ? new Response(null, { status: 301, headers: { location: '/moved/' } }) : fixed.edge(url)) as unknown as typeof fetch;
  expect(await inspectBulkRedirects(publication(2), changed, moved)).toMatchObject({ status: 'verified', changed_checked: 2,
    phase: `verifying static redirect overflow (2 of 2 new or changed, 39 reused, ${BULK_REDIRECT_REUSE_SAMPLE} of them checked again)` });
  expect(Object.keys((await receipt()).rules)).toHaveLength(41);
});

it('checks every rule again once the shared list is rewritten, by this Site or another', async () => {
  const p = provider(), redirects = overflow(30), { checked, edge } = servingEdge();
  await finish(p, publication(1), redirects);
  await verifyAll(publication(1), redirects, edge);
  // Another Site's publication replaces the account's list with a new one, items and all.
  await finish(p, { ...ctx, site: 'two', host: 'second.example.test', publication: 'two', job: ctx.job + '-two' }, [{ from_path: '/x', to_path: '/y', status_code: 301 }]);
  await finish(p, publication(2), redirects);
  checked.length = 0;
  expect(await verifyAll(publication(2), redirects, edge)).toMatchObject({ changed: 30, reused: 0, sampled: 0 });
  expect(checked).toHaveLength(30);
  // Verified against the new list, the next unchanged publication reuses them again.
  await finish(p, publication(3), redirects);
  checked.length = 0;
  expect(await inspectBulkRedirects(publication(3), redirects, edge)).toMatchObject({ status: 'verified', changed: 0, sampled: BULK_REDIRECT_REUSE_SAMPLE });
  // This Site's own change rewrites the list too: no rule is reused.
  const changed = redirects.map(rule => rule.from_path === '/old-0' ? { ...rule, status_code: 302 as const } : rule);
  await finish(p, publication(4), changed);
  checked.length = 0;
  const any = (async (url: string) => { checked.push(new URL(url).pathname); return new Response(null, { status: new URL(url).pathname === '/old-0' ? 302 : 301, headers: { location: '/new/' } }); }) as unknown as typeof fetch;
  expect(await verifyAll(publication(4), changed, any)).toMatchObject({ changed: 30, reused: 0 });
  expect(checked).toHaveLength(30);
  // A staged rewrite clears the state, so a publication verified meanwhile saves nothing reusable.
  await finish(p, publication(5), redirects, false);
  expect((await getStore().getDoc<any>(`organizations/${ctx.org}/publishing/bulk_redirects_${ctx.account}`))?.active_state).toBeNull();
  expect(await inspectBulkRedirects(publication(5), changed, any)).toMatchObject({ changed: 30, reused: 0 });
});

it('blocks the publication when a reused rule of the sample no longer answers as planned', async () => {
  const p = provider(), redirects = overflow(60), { edge } = servingEdge();
  await finish(p, publication(1), redirects);
  const verifiedAt = Date.now() - 60_000;
  await verifyAll(publication(1), redirects, edge, verifiedAt);
  await finish(p, publication(2), redirects);
  // The list or the edge broke: no rule answers any more.
  const broken = servingEdge(() => false);
  for (let attempt = 0; attempt < 3; attempt++) expect((await inspectBulkRedirects(publication(2), redirects, broken.edge)).status).toBe('failed');
  // Only the sample was fetched each time, and the receipt still holds the last verified state.
  expect(broken.checked).toHaveLength(3 * BULK_REDIRECT_REUSE_SAMPLE);
  expect(new Set(broken.checked).size).toBe(BULK_REDIRECT_REUSE_SAMPLE);
  expect(Object.values((await receipt()).rules).every(time => time === verifiedAt)).toBe(true);
  expect(await verifyBulkRedirects(publication(2), redirects, broken.edge)).toBe(false);
});

it('samples at least one reused rule on every host', async () => {
  const { organizationDomainConfigPath } = await import('../../lib/publishing/domain-config');
  await getStore().setDoc(organizationDomainConfigPath(ctx.org), { revision: 'r', default_domain: null, sites_domain: null, media_host: 'media.example.net', dns_mode: 'automatic', verified_at: null });
  const p = provider(), media = { from_path: '/media/abc/old.jpg', to_path: 'https://media.example.net/media/abc/new.jpg', status_code: 301 as const, host: 'media.example.net' };
  const redirects = [...overflow(50), media];
  const seen: string[] = [];
  const edge = (async (url: string) => { seen.push(url); return url.startsWith('https://media.example.net/') ? new Response(null, { status: 301, headers: { location: media.to_path } }) : new Response(null, { status: 301, headers: { location: '/new/' } }); }) as unknown as typeof fetch;
  await finish(p, publication(1), redirects);
  await verifyAll(publication(1), redirects, edge);
  expect(Object.keys((await receipt('media.example.net')).rules)).toHaveLength(1);
  await finish(p, publication(2), redirects);
  seen.length = 0;
  expect(await inspectBulkRedirects(publication(2), redirects, edge)).toMatchObject({ status: 'verified', changed: 0 });
  expect(seen).toContain('https://media.example.net/media/abc/old.jpg');
  expect(seen.length).toBeLessThanOrEqual(BULK_REDIRECT_REUSE_SAMPLE + 1);
});

it('reuses a rule for 24 hours from when it was checked, then checks it again', async () => {
  const p = provider(), redirects = overflow(20), { checked, edge } = servingEdge(), verifiedAt = Date.now() - BULK_REDIRECT_RECEIPT_TTL_MS;
  await finish(p, publication(1), redirects);
  await verifyAll(publication(1), redirects, edge, verifiedAt);
  await finish(p, publication(2), redirects);
  checked.length = 0;
  expect(await inspectBulkRedirects(publication(2), redirects, edge, verifiedAt + BULK_REDIRECT_RECEIPT_TTL_MS - 1)).toMatchObject({ changed: 0, sampled: BULK_REDIRECT_REUSE_SAMPLE });
  // Reuse kept the original time, so the receipt expires on schedule.
  expect(Object.values((await receipt()).rules).filter(time => time === verifiedAt)).toHaveLength(20 - BULK_REDIRECT_REUSE_SAMPLE);
  await finish(p, publication(3), redirects);
  checked.length = 0;
  expect(await inspectBulkRedirects(publication(3), redirects, edge, verifiedAt + BULK_REDIRECT_RECEIPT_TTL_MS)).toMatchObject({ status: 'verified', changed: 20 - BULK_REDIRECT_REUSE_SAMPLE, sampled: BULK_REDIRECT_REUSE_SAMPLE, reused: 0 });
  expect(checked).toHaveLength(20);
  // A receipt from the future (a skewed clock) grants nothing.
  await getStore().updateDoc(bulkRedirectReceiptPath(ctx.org, ctx.site, ctx.host), { rules: Object.fromEntries(Object.keys((await receipt()).rules).map(key => [key, Date.now() + 60_000])) });
  expect(await inspectBulkRedirects(publication(4), redirects, edge)).toMatchObject({ changed: 20, reused: 0 });
});

it('releases a parked candidate and rebases it on sites published during approval', async () => {
  const p = provider();
  await getStore().setDoc(ctx.job, { status: 'running' });
  await finish(p, ctx, rules, false);
  expect(await releaseStagedBulkRedirects(ctx)).toBe(true);
  const other = { ...ctx, site: 'two', host: 'second.example.test', publication: 'p2', job: 'organizations/org/sites/two/deploys/job2' };
  await finish(p, other);
  await finish(p, ctx, rules, false);
  await finish(p);
  const active = p.state.rules[0].action_parameters.from_list.name;
  const id = p.state.lists.find(l => l.name === active).id;
  expect(p.state.items[id].map(i => i.redirect.source_url).sort()).toEqual(['second.example.test/old/', 'www.example.test/old/']);
  expect(bulkRedirectItems({ ...ctx, host: 'x.pages.dev' }, [])).toEqual([]);
});

it('refuses staged contents changed after preparation instead of activating them', async () => {
  const p = provider();
  await finish(p, ctx, rules, false);
  Object.values(p.state.items)[0]![0].redirect.target_url = 'https://unexpected.example.test/';
  await expect(prepareBulkRedirects(ctx, rules, p.client, true)).rejects.toMatchObject({ code: 'bulk_redirect_conflict' });
  expect(p.state.rules).toHaveLength(0);
});

it('reads and preserves overflow lists larger than the provider page limit', async () => {
  const p = provider();
  const many = Array.from({ length: 501 }, (_, index) => ({ from_path: `/old-${index}.html`, to_path: '/new/', status_code: 301 as const }));
  await finish(p, ctx, many);
  expect(p.state.itemReads.some(page => page.start === 500)).toBe(true);
  expect(p.state.itemReads.every(page => page.perPage === 500)).toBe(true);
  const active = p.state.rules[0].action_parameters.from_list.name;
  const id = p.state.lists.find(list => list.name === active).id;
  expect(p.state.items[id]).toHaveLength(501);
});

it('accepts provider Unicode presentation without changing encoded path delimiters', async () => {
  const p = provider();
  const redirects = [{ from_path: '/åäö/', to_path: '/ny-åäö/', status_code: 301 as const },
    { from_path: '/encoded%2Fpath', to_path: '/other/', status_code: 302 as const }];
  await finish(p, ctx, redirects);
  const active = p.state.rules[0].action_parameters.from_list.name;
  const id = p.state.lists.find(list => list.name === active).id;
  expect(p.state.items[id].map(item => item.redirect.source_url)).toEqual([
    'www.example.test/%C3%A5%C3%A4%C3%B6/', 'www.example.test/encoded%2Fpath',
  ]);
});

it('normalizes unreserved source bytes while keeping spaces and reserved slashes encoded', async () => {
  const p = provider();
  const redirects = [{ from_path: '/ascii%41', to_path: '/new/', status_code: 301 as const },
    { from_path: '/space%20path', to_path: '/new/', status_code: 301 as const },
    { from_path: '/encoded%2fpath', to_path: '/new/', status_code: 301 as const }];
  await finish(p, ctx, redirects);
  const active = p.state.rules[0].action_parameters.from_list.name;
  const id = p.state.lists.find(list => list.name === active).id;
  expect(p.state.items[id].map(item => item.redirect.source_url)).toEqual([
    'www.example.test/asciiA', 'www.example.test/space%20path', 'www.example.test/encoded%2Fpath',
  ]);
});

const listName = `typeroll_redirects_${digest(ctx.org).slice(0, 16)}`;
const legacyComment = (site: string, version: string, host: string, publication: string) =>
  `typeroll:${digest(JSON.stringify([ctx.org, site, version, host])).slice(0, 32)}:${digest(publication).slice(0, 16)}`;
const managedItem = (comment: string, host: string, path = '/old/', target = `https://${host}/new/`) => ({ comment, redirect: {
  source_url: host + path, target_url: target, status_code: 301, include_subdomains: false, subpath_matching: false, preserve_path_suffix: false, preserve_query_string: false } });
/** An active list as an older coordinator left it. */
function seedActiveList(p: ReturnType<typeof provider>, items: any[]) {
  p.state.lists.push({ id: 'la', name: `${listName}_a`, description: `Typeroll static redirect overflow: ${ctx.org}`, kind: 'redirect' });
  p.state.items.la = items;
  p.state.rules.push({ id: 'owned', ref: listName, action: 'redirect', enabled: true, expression: `http.request.full_uri in $${listName}_a`,
    action_parameters: { from_list: { name: `${listName}_a`, key: 'http.request.full_uri' } } });
}
const activeSources = (p: ReturnType<typeof provider>) => {
  const active = p.state.rules.find(rule => rule.ref === listName).action_parameters.from_list.name;
  return (p.state.items[p.state.lists.find(list => list.name === active).id] ?? []).map((item: any) => item.redirect.source_url).sort();
};

it('drops a Version\'s items from a host it moved away from', async () => {
  const p = provider(); await finish(p);
  await finish(p, { ...ctx, host: 'moved.example.test', publication: 'moved', job: ctx.job + '-moved' });
  expect(activeSources(p)).toEqual(['moved.example.test/old/']);
});

it('recognizes items written under the per-host owner key and migrates them on the next change', async () => {
  const p = provider();
  seedActiveList(p, [managedItem(legacyComment('one', 'main', ctx.host, 'p0'), ctx.host, '/old/', 'https://www.example.test/new/?fixed=1#part'),
    managedItem(legacyComment('two', 'main', 'second.example.test', 'p0'), 'second.example.test')]);
  p.state.items.la[0].redirect.status_code = 302;
  // Same mappings on the same host: the old item is this owner's and is kept byte for byte.
  await finish(p);
  expect(p.state.writes).toEqual([]);
  // The Version moves: its old item goes, another Site's old item stays.
  await finish(p, { ...ctx, host: 'moved.example.test', publication: 'moved', job: ctx.job + '-moved' });
  expect(activeSources(p)).toEqual(['moved.example.test/old/', 'second.example.test/old/']);
});

it('prunes items of deleted Sites and Versions and of released hosts on the next publication', async () => {
  const p = provider(), label = generatedCloudflareNames(ctx.org, 'one').site_label;
  await seedSite('three', 'third.example.test'); await seedSite('one', 'www.example.test', ['preview']);
  const preview = { ...ctx, version: 'preview', host: `v-${digest('preview').slice(0, 8)}-${label}.sites.example.test`, publication: 'pv', job: ctx.job + '-pv' };
  const generated = { ...ctx, site: 'other', host: `${generatedCloudflareNames(ctx.org, 'other').site_label}.sites.example.test`, publication: 'gen', job: ctx.job + '-gen' };
  for (const context of [preview, generated, { ...ctx, site: 'two', host: 'second.example.test', publication: 'two', job: ctx.job + '-two' },
    { ...ctx, site: 'three', host: 'third.example.test', publication: 'three', job: ctx.job + '-three' }]) await finish(p, context);
  await finish(p);
  expect(activeSources(p)).toHaveLength(5);
  await getStore().deleteTree(paths.version(ctx.org, 'one', 'preview'));
  await getStore().deleteTree(paths.site(ctx.org, 'two'));
  await getStore().setDoc(siteDomainConfigPath(ctx.org, 'three'), { revision: 'r2', desired: { website_host: null, media_host: null, media_path_prefix: '' },
    active: null, media_aliases: [], dns_mode: 'automatic', state: 'unconfigured' });
  await finish(p, { ...ctx, publication: 'p2', job: ctx.job + '-p2' }, [{ ...rules[0]!, to_path: '/changed/' }]);
  // The generated address of an existing Site is held without domain settings.
  expect(activeSources(p)).toEqual([generated.host + '/old/', 'www.example.test/old/']);
});

it('keeps a transferred Site\'s items while its source deployment still serves, and prunes them once that is released', async () => {
  const p = provider(), label = generatedCloudflareNames(ctx.org, 'two').site_label!;
  await seedSite('two', 'second.example.test', ['draft']);
  const two = { ...ctx, site: 'two', host: 'second.example.test', publication: 'two', job: ctx.job + '-two' };
  const draft = { ...ctx, site: 'two', version: 'draft', host: `v-${digest('draft').slice(0, 8)}-${label}.sites.example.test`, publication: 'draft', job: ctx.job + '-draft' };
  await finish(p, two); await finish(p, draft); await finish(p);
  const all = [draft.host + '/old/', 'second.example.test/old/', 'www.example.test/old/'].sort();
  expect(activeSources(p)).toEqual(all);
  // The transfer snapshots what the Site serves, then deletes the Site and everything beneath it.
  const domainConfig = await getStore().getDoc<Record<string, unknown>>(siteDomainConfigPath(ctx.org, 'two'));
  await getStore().deleteTree(paths.site(ctx.org, 'two'));
  const hold = siteTransferPaths.hold(ctx.org, 'two');
  await getStore().setDoc(hold, { kind: 'forwarding', transfer_id: 't1', org_id: ctx.org, site_id: 'two', to_org_id: 'target', to_site_id: 'two',
    created_at: '2026-12-01T00:00:00.000Z', completed_at: '2026-12-01T00:00:00.000Z', retire_after: null,
    serving: { domain_config: domainConfig, version_ids: ['draft'], site_label: label }, serving_released_at: null });
  // A publication of another Site of the source Organization prunes, and keeps what the source deployment serves.
  await finish(p, { ...ctx, publication: 'p2', job: ctx.job + '-p2' }, [{ ...rules[0]!, to_path: '/changed/' }]);
  expect(activeSources(p)).toEqual(all);
  // A hold of another Organization, or one that holds no serving snapshot, backs nothing.
  await getStore().setDoc(siteTransferPaths.hold('elsewhere', 'two'), { kind: 'forwarding', transfer_id: 't0', org_id: 'elsewhere', site_id: 'two', created_at: '2026-12-01T00:00:00.000Z',
    serving: { domain_config: domainConfig, version_ids: ['draft'], site_label: label } });
  // Once the target serves the Site, the source's items go.
  await getStore().updateDoc(hold, { serving_released_at: '2026-12-02T00:00:00.000Z' });
  await finish(p, { ...ctx, publication: 'p3', job: ctx.job + '-p3' });
  expect(activeSources(p)).toEqual(['www.example.test/old/']);
});

it('keeps items of an archived Site and prunes nothing when ownership cannot be read', async () => {
  const p = provider();
  await finish(p, { ...ctx, site: 'two', host: 'second.example.test', publication: 'two', job: ctx.job + '-two' });
  await getStore().updateDoc(paths.site(ctx.org, 'two'), { lifecycle: { status: 'archived', archived_at: '2026-01-01', archived_by: 'u' } });
  await finish(p);
  expect(activeSources(p)).toEqual(['second.example.test/old/', 'www.example.test/old/']);
  await getStore().setDoc(siteDomainConfigPath(ctx.org, 'two'), { revision: 'r2', desired: { website_host: null, media_host: null, media_path_prefix: '' },
    active: null, media_aliases: [], dns_mode: 'automatic', state: 'unconfigured' });
  const store = getStore(), listDocs = store.listDocs.bind(store);
  const failing = vi.spyOn(store, 'listDocs').mockImplementation(async (path: string, options?: any) => {
    if (path === paths.sites(ctx.org)) throw Error('store unavailable');
    return listDocs(path, options);
  });
  try { await finish(p, { ...ctx, publication: 'p2', job: ctx.job + '-p2' }, [{ ...rules[0]!, to_path: '/changed/' }]); }
  finally { failing.mockRestore(); }
  expect(activeSources(p)).toEqual(['second.example.test/old/', 'www.example.test/old/']);
  // A read that does not even contain the publishing Site is not evidence that the others are gone.
  const empty = vi.spyOn(store, 'listDocs').mockImplementation(async (path: string, options?: any) => path === paths.sites(ctx.org) ? [] : listDocs(path, options));
  try { await finish(p, { ...ctx, publication: 'p3', job: ctx.job + '-p3' }); }
  finally { empty.mockRestore(); }
  expect(activeSources(p)).toEqual(['second.example.test/old/', 'www.example.test/old/']);
});

it('resumes a staged operation of an older coordinator with its per-host ownership', async () => {
  const p = provider();
  const old = managedItem(legacyComment('one', 'main', 'legacy.example.test', 'p0'), 'legacy.example.test');
  const current = managedItem(legacyComment('one', 'main', ctx.host, 'p0'), ctx.host);
  seedActiveList(p, [old, current]);
  p.state.lists.push({ id: 'lb', name: `${listName}_b`, description: `Typeroll static redirect overflow: ${ctx.org}`, kind: 'redirect' });
  // Labelled as the older coordinator labelled them, so the staged hash matches.
  const staged = [old, ...bulkRedirectItems(ctx, rules).map(item => ({ ...item, comment: legacyComment('one', 'main', ctx.host, ctx.publication) }))];
  const hash = digest(JSON.stringify([...staged].sort((a, b) => a.redirect.source_url.localeCompare(b.redirect.source_url))));
  await getStore().setDoc(`organizations/${ctx.org}/publishing/bulk_redirects_${ctx.account}`, { lease: null, until: 0,
    pending: { job: ctx.job, publication: ctx.publication, base: 'a', slot: 'b', hash } });
  await finish(p);
  expect(activeSources(p)).toEqual(['legacy.example.test/old/', 'www.example.test/old/']);
});

it('labels items so that an older coordinator still finds them after a Core rollback', async () => {
  const p = provider(); await finish(p);
  const active = p.state.rules.find(rule => rule.ref === listName).action_parameters.from_list.name;
  const items = p.state.items[p.state.lists.find(list => list.name === active).id];
  const label = legacyComment('one', 'main', ctx.host, ctx.publication);
  expect(items.map((item: any) => item.comment)).toEqual(items.map(() => label));
  const state = await getStore().getDoc<any>(`organizations/${ctx.org}/publishing/bulk_redirects_${ctx.account}`);
  expect(state.owners[label.slice(0, label.lastIndexOf(':'))]).toBe(ctx.publication);
  expect(Object.keys(state.owners)).toHaveLength(2);
});

it('rolls a moved Version back onto the host its items were journaled from', async () => {
  const p = provider(); await finish(p);
  const moved = { ...ctx, host: 'moved.example.test', publication: 'moved', job: ctx.job + '-moved' };
  await finish(p, moved);
  expect(activeSources(p)).toEqual(['moved.example.test/old/']);
  for (let i = 0; i < 5; i++) if (await rollbackBulkRedirects(moved, p.client)) break;
  expect(activeSources(p)).toEqual(['www.example.test/old/']);
});

it('prunes on demand through the connected account and keeps the conflict guard for edited lists', async () => {
  const p = provider();
  await finish(p, { ...ctx, site: 'two', host: 'second.example.test', publication: 'two', job: ctx.job + '-two' });
  await finish(p);
  await getStore().setDoc(`organizations/${ctx.org}/publishing_connections/cloudflare`, { status: 'connected', revision: 'r', cloudflare: { account_id: ctx.account } });
  await getStore().deleteTree(paths.site(ctx.org, 'two'));
  const clients: string[] = [];
  expect(await pruneBulkRedirects(ctx.org, { clientFor: async group => { clients.push(group); return p.client; }, delayMs: 0 })).toBe(true);
  expect(clients).toEqual(['default']);
  expect(activeSources(p)).toEqual(['www.example.test/old/']);
  const writes = p.state.writes.length;
  expect(await pruneBulkRedirects(ctx.org, { clientFor: async () => p.client, delayMs: 0 })).toBe(true);
  expect(p.state.writes).toHaveLength(writes);
  const active = p.state.rules[0].action_parameters.from_list.name;
  p.state.items[p.state.lists.find(list => list.name === active).id].push(managedItem('customer rule', 'customer.example.test'));
  await expect(pruneBulkRedirects(ctx.org, { clientFor: async () => p.client, delayMs: 0 })).rejects.toMatchObject({ code: 'bulk_redirect_conflict' });
  expect(p.state.writes).toHaveLength(writes);
});

it('prunes a host released from saved domain settings through the connected account', async () => {
  const p = provider();
  const four = { ...ctx, site: 'four', host: 'fourth.example.test', publication: 'four', job: ctx.job + '-four' };
  await getStore().setDoc(paths.site(ctx.org, 'four'), { name: 'four' });
  await getStore().setDoc(siteDomainConfigPath(ctx.org, 'four'), { revision: 'r', desired: { website_host: four.host, media_host: null, media_path_prefix: '' },
    active: null, media_aliases: [], dns_mode: 'automatic', state: 'declared' });
  await finish(p, four); await finish(p);
  await getStore().setDoc(`organizations/${ctx.org}/publishing_connections/cloudflare`, { status: 'connected', revision: 'r', cloudflare: { account_id: ctx.account } });
  cloudflare.client = async () => p.client;
  await saveSiteDomains(ctx.org, 'four', { revision: (await getSiteDomains(ctx.org, 'four')).revision, dns_mode: 'automatic', website_host: null });
  expect(activeSources(p)).toEqual(['www.example.test/old/']);
});

it('never fails or outlasts its bound when pruning after a user operation', async () => {
  const p = provider(); await finish(p);
  await getStore().setDoc(`organizations/${ctx.org}/publishing_connections/cloudflare`, { status: 'connected', revision: 'r', cloudflare: { account_id: ctx.account } });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    cloudflare.client = async () => { throw Error('Cloudflare unavailable'); };
    await expect(pruneBulkRedirectsAfter(ctx.org, 'site_deleted')).resolves.toBeUndefined();
    cloudflare.client = () => new Promise(() => {});
    const started = Date.now();
    await expect(pruneBulkRedirectsAfter(ctx.org, 'version_deleted', 50)).resolves.toBeUndefined();
    expect(Date.now() - started).toBeLessThan(5000);
    expect(warn.mock.calls.map(call => JSON.parse(String(call[0])).event)).toEqual(['bulk_redirect_prune_failed', 'bulk_redirect_prune_deferred']);
  } finally { warn.mockRestore(); }
});

// Deleted media that forwards (lib/media/forwarding.ts): its old addresses on a
// media host are exact items on that host, owned by the Site's Version.
it('stages forwarded media addresses on their own media host, keeps them through other Sites\' publications and verifies them there', async () => {
  const { organizationDomainConfigPath } = await import('../../lib/publishing/domain-config');
  await getStore().setDoc(organizationDomainConfigPath(ctx.org), { revision: 'r', default_domain: null, sites_domain: null, media_host: 'media.example.net', dns_mode: 'automatic', verified_at: null });
  const p = provider();
  const forwarded = [...rules, { from_path: '/media/abc/old.jpg', to_path: 'https://media.example.net/media/abc/new.jpg', status_code: 301 as const, host: 'media.example.net' }];
  await finish(p, ctx, forwarded);
  expect(activeSources(p)).toEqual(['media.example.net/media/abc/old.jpg', 'www.example.test/old/']);
  const item = Object.values(p.state.items).flat().find((entry: any) => entry.redirect.source_url.startsWith('media.example.net'));
  expect(item.redirect).toMatchObject({ target_url: 'https://media.example.net/media/abc/new.jpg', status_code: 301, subpath_matching: false });
  // The organization's media host serves every Site: another Site's publication keeps these items.
  await finish(p, { ...ctx, site: 'two', host: 'second.example.test', publication: 'two', job: ctx.job + '-two' });
  expect(activeSources(p)).toContain('media.example.net/media/abc/old.jpg');
  // The next publication of the same Version without the forward drops them.
  await finish(p, { ...ctx, publication: 'p2', job: ctx.job + '-p2' });
  expect(activeSources(p)).not.toContain('media.example.net/media/abc/old.jpg');
  const seen: string[] = [];
  const edge = (async (url: string) => {
    seen.push(url);
    return url.startsWith('https://media.example.net/') ? new Response(null, { status: 301, headers: { location: 'https://media.example.net/media/abc/new.jpg' } })
      : new Response(null, { status: 302, headers: { location: '/new/?fixed=1#part' } });
  }) as unknown as typeof fetch;
  expect(await verifyBulkRedirects({ ...ctx, job: ctx.job + '-verify' }, forwarded, edge)).toBe(true);
  expect(seen).toEqual(['https://www.example.test/old/', 'https://media.example.net/media/abc/old.jpg']);
});
