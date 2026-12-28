// The AI usage ledger (lib/ai/usage-ledger.ts): what the Organization's own
// keys were used for, by day (UTC) and Site, and the report read from it.
// Prices come from the model catalog; nothing reaches a provider.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const create = vi.hoisted(() => vi.fn());
vi.mock('@anthropic-ai/sdk', () => ({ default: class { messages = { create }; } }));

const ORG = 'org-a';
const FAKE_KEY = 'sk-ant-api03-FAKE-ledger-test-key-0000WXYZ';
const OTHER_KEY = 'sk-proj-FAKE-ledger-test-key-00000000ABCD';
const accepted = (async () => new Response('{}', { status: 200 })) as never;

async function store() { return (await import('../../lib/datastore')).getStore(); }
async function ledger() { return import('../../lib/ai/usage-ledger'); }
async function models() { return import('../../lib/ai/models'); }
const at = (iso: string) => new Date(iso);

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
  vi.stubEnv('ANTHROPIC_BASE_URL', '');
  vi.stubEnv('OPENAI_BASE_URL', '');
  const s = await store();
  for (const [id, name] of [['alpha', 'Alpha'], ['beta', 'Beta']]) await s.setDoc(paths.site(ORG, id), { name, created_at: '2026-01-01' });
  const { setAiKey, setAiSiteAccess } = await import('../../lib/ai/organization-ai');
  await setAiKey(ORG, { userId: 'owner' }, FAKE_KEY, accepted);
  await setAiSiteAccess(ORG, { userId: 'owner' }, { mode: 'all' });
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe('recording usage', () => {
  it('adds uses of one day, Site, key, model and purpose into one row priced from the catalog', async () => {
    const { recordAiUsage, aiUsageDayPath } = await ledger();
    const { ASSISTANT_MODEL, modelPrice, tokenCost } = await models();
    const use = { orgId: ORG, siteId: 'alpha', provider: 'anthropic', model: ASSISTANT_MODEL, purpose: 'assistant' as const, at: at('2026-03-10T12:00:00Z') };
    await recordAiUsage({ ...use, input_tokens: 1000, output_tokens: 200, cache_read_tokens: 5000, cache_write_tokens: 300 });
    await recordAiUsage({ ...use, input_tokens: 500, output_tokens: 100, requests: 2 });
    await recordAiUsage({ ...use, purpose: 'check', input_tokens: 10, output_tokens: 5 });

    const day = await (await store()).getDoc<any>(aiUsageDayPath(ORG, '2026-03-10', 'alpha'));
    expect(day).toMatchObject({ day: '2026-03-10', site_id: 'alpha', site_name: 'Alpha' });
    const rows = Object.values(day.rows) as any[];
    expect(rows).toHaveLength(2);
    const assistant = rows.find(row => row.purpose === 'assistant');
    const price = modelPrice(ASSISTANT_MODEL)!;
    expect(assistant).toMatchObject({
      provider: 'anthropic', key_last4: 'WXYZ', model: ASSISTANT_MODEL,
      requests: 3, input_tokens: 1500, output_tokens: 300, cache_read_tokens: 5000, cache_write_tokens: 300, unpriced_requests: 0,
    });
    expect(assistant.cost_usd).toBeCloseTo(tokenCost(price, { input: 1500, output: 300, cacheRead: 5000, cacheWrite: 300 }), 9);
    expect(assistant.cost_usd).toBeGreaterThan(0);
    // Never the key, in any form but its last four characters.
    expect(JSON.stringify(day)).not.toContain(FAKE_KEY);
  });

  it('keeps a given cost, and counts a model without a list price as unpriced', async () => {
    const { recordAiUsage, aiUsageDayPath } = await ledger();
    const { ASSISTANT_MODEL } = await models();
    await recordAiUsage({ orgId: ORG, siteId: 'alpha', provider: 'anthropic', model: ASSISTANT_MODEL, purpose: 'assistant', input_tokens: 1, output_tokens: 1, cost_usd: 0.125, at: at('2026-03-10T00:00:00Z') });
    await recordAiUsage({ orgId: ORG, siteId: 'alpha', provider: 'openai', model: 'synthetic-picture-model', purpose: 'images', input_tokens: 40, output_tokens: 900, at: at('2026-03-10T00:00:00Z') });
    const rows = Object.values((await (await store()).getDoc<any>(aiUsageDayPath(ORG, '2026-03-10', 'alpha'))).rows) as any[];
    expect(rows.find(row => row.purpose === 'assistant')).toMatchObject({ cost_usd: 0.125, unpriced_requests: 0 });
    // No OpenAI key is stored, so there is no key to name.
    expect(rows.find(row => row.purpose === 'images')).toMatchObject({ provider: 'openai', key_last4: null, requests: 1, cost_usd: 0, unpriced_requests: 1, output_tokens: 900 });
  });

  it('loses nothing when many uses are recorded at once', async () => {
    const { recordAiUsage, aiUsageDayPath } = await ledger();
    const { ASSISTANT_MODEL } = await models();
    await Promise.all(Array.from({ length: 40 }, (_, index) => recordAiUsage({
      orgId: ORG, siteId: index % 2 ? 'alpha' : 'beta', provider: 'anthropic', model: ASSISTANT_MODEL, purpose: 'assistant',
      input_tokens: 10, output_tokens: 1, at: at('2026-03-10T08:00:00Z'),
    })));
    for (const site of ['alpha', 'beta']) {
      const rows = Object.values((await (await store()).getDoc<any>(aiUsageDayPath(ORG, '2026-03-10', site))).rows) as any[];
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ requests: 20, input_tokens: 200, output_tokens: 20 });
    }
  });

  it('reads again and adds when another process wrote the day first', async () => {
    const { recordAiUsage, aiUsageDayPath } = await ledger();
    const { ASSISTANT_MODEL } = await models();
    const use = { orgId: ORG, siteId: 'alpha', provider: 'anthropic', model: ASSISTANT_MODEL, purpose: 'assistant' as const, input_tokens: 7, output_tokens: 3, at: at('2026-03-10T08:00:00Z') };
    await recordAiUsage(use);
    const s = await store();
    const path = aiUsageDayPath(ORG, '2026-03-10', 'alpha');
    const real = s.compareAndReplaceDoc.bind(s);
    let raced = 0;
    vi.spyOn(s, 'compareAndReplaceDoc').mockImplementation(async (target, expected, data, effects) => {
      if (target === path && raced < 3) {
        raced += 1;
        // The other writer's use lands between this writer's read and its write.
        const current = await s.getDoc<any>(path);
        const { id: _id, ...held } = current;
        const key = Object.keys(held.rows)[0]!;
        await real(path, current, { ...held, rows: { [key]: { ...held.rows[key], requests: held.rows[key].requests + 1, input_tokens: held.rows[key].input_tokens + 7 } } });
      }
      return real(target, expected, data, effects);
    });
    await recordAiUsage(use);
    const rows = Object.values((await s.getDoc<any>(path)).rows) as any[];
    expect(raced).toBe(3);
    expect(rows[0]).toMatchObject({ requests: 5, input_tokens: 35 });
  });

  it('never fails the work it counts', async () => {
    const { recordAiUsage, writeAiUsage } = await ledger();
    const { ASSISTANT_MODEL } = await models();
    const use = { orgId: ORG, siteId: 'alpha', provider: 'anthropic', model: ASSISTANT_MODEL, purpose: 'assistant' as const, input_tokens: 1, output_tokens: 1 };
    const s = await store();
    vi.spyOn(s, 'compareAndReplaceDoc').mockRejectedValue(new Error('store unavailable'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(writeAiUsage(use)).rejects.toThrow('store unavailable');
    await expect(recordAiUsage(use)).resolves.toBeUndefined();
  });

  it('records what an AI workflow request used, for its Site and purpose', async () => {
    const { generateText } = await import('../../lib/ai/claude');
    const { ASSISTANT_MODEL } = await models();
    const answer = { id: 'msg_test', type: 'message', role: 'assistant', model: 'synthetic', content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn' };
    create.mockResolvedValueOnce({ ...answer, usage: { input_tokens: 120, output_tokens: 30, cache_read_input_tokens: 400, cache_creation_input_tokens: 50 } });
    create.mockResolvedValueOnce({ ...answer, usage: { input_tokens: 10, output_tokens: 2 } });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('2026-03-10T10:00:00Z'));
    await generateText({ orgId: ORG, siteId: 'beta' }, 'system', 'user');
    await generateText({ orgId: ORG, siteId: 'beta' }, 'system', 'user', { purpose: 'site_planning' });
    const { aiUsageReport } = await ledger();
    const report = await aiUsageReport(ORG, '2026-03');
    expect(report.sites).toHaveLength(1);
    expect(report.sites[0]).toMatchObject({ site_id: 'beta', site_name: 'Beta', requests: 2 });
    expect(report.purposes.map(item => [item.purpose, item.requests, item.input_tokens, item.cache_read_tokens, item.cache_write_tokens])).toEqual(
      expect.arrayContaining([['workflow', 1, 120, 400, 50], ['site_planning', 1, 10, 0, 0]]));
    expect(report.models).toEqual([expect.objectContaining({ provider: 'anthropic', model: ASSISTANT_MODEL, requests: 2 })]);
  });
});

describe('the assistant\'s own requests', () => {
  const total = (requests: number, input: number, cost: number) => ({ provider: 'anthropic', model: 'synthetic-model', requests, input_tokens: input, output_tokens: requests, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: cost });

  it('records only what a conversation has used since the ledger last saw it', async () => {
    const { recordUsageGrowth } = await ledger();
    const record = vi.fn(async () => {});
    // A conversation older than the ledger: what it used before is not dated, so it is not recorded.
    const first = await recordUsageGrowth(undefined, [total(4, 400, 0.4)], record);
    expect(record).not.toHaveBeenCalled();
    const second = await recordUsageGrowth(first, [total(6, 650, 0.65)], record);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenLastCalledWith(expect.objectContaining({ requests: 2, input_tokens: 250, output_tokens: 2, cost_usd: 0.25 }));
    // Nothing new: nothing recorded.
    await recordUsageGrowth(second, [total(6, 650, 0.65)], record);
    expect(record).toHaveBeenCalledTimes(1);
    // A new conversation starts from nothing, so its first answers are recorded in full.
    await recordUsageGrowth({}, [total(1, 90, 0.09)], record);
    expect(record).toHaveBeenLastCalledWith(expect.objectContaining({ requests: 1, input_tokens: 90, cost_usd: 0.09 }));
  });

  it('records a failed write the next time, and starts over from a shorter transcript', async () => {
    const { recordUsageGrowth } = await ledger();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const held = await recordUsageGrowth({}, [total(2, 200, 0.2)], async () => {});
    const failed = await recordUsageGrowth(held, [total(3, 300, 0.3)], async () => { throw new Error('store unavailable'); });
    expect(failed).toEqual(held);
    const record = vi.fn(async () => {});
    const caught = await recordUsageGrowth(failed, [total(5, 500, 0.5)], record);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ requests: 3, input_tokens: 300, cost_usd: 0.3 }));
    const shorter = await recordUsageGrowth(caught, [total(1, 100, 0.1)], record);
    expect(record).toHaveBeenCalledTimes(1);
    expect(Object.values(shorter)[0]).toMatchObject({ requests: 1 });
  });
});

describe('periods', () => {
  it('counts the last 30 days as today and the 29 days before it, in UTC', async () => {
    const { aiUsagePeriod } = await ledger();
    expect(aiUsagePeriod(undefined, at('2026-03-15T23:59:59Z'))).toEqual({ id: '30d', kind: 'last_30_days', label: 'Last 30 days', from: '2026-02-14', to: '2026-03-15' });
    expect(aiUsagePeriod('30d', at('2026-03-16T00:00:00Z'))).toMatchObject({ from: '2026-02-15', to: '2026-03-16' });
    expect(aiUsagePeriod('', at('2026-01-05T12:00:00Z'))).toMatchObject({ from: '2025-12-07', to: '2026-01-05' });
  });

  it('gives a calendar month its first and last day, and refuses anything else', async () => {
    const { aiUsagePeriod } = await ledger();
    expect(aiUsagePeriod('2026-02')).toEqual({ id: '2026-02', kind: 'month', label: 'February 2026', from: '2026-02-01', to: '2026-02-28' });
    expect(aiUsagePeriod('2028-02')).toMatchObject({ to: '2028-02-29' });
    expect(aiUsagePeriod('2026-12')).toMatchObject({ label: 'December 2026', to: '2026-12-31' });
    for (const bad of ['2026-13', '2026-00', '2026-1', '7d', 'march', '2026-03-01', 5]) {
      expect(() => aiUsagePeriod(bad), String(bad)).toThrowError(expect.objectContaining({ status: 400, code: 'invalid_period' }));
    }
  });

  it('includes exactly the days of the period, to the edges of a UTC day', async () => {
    const { recordAiUsage, aiUsageReport } = await ledger();
    const { ASSISTANT_MODEL } = await models();
    const use = (iso: string, input: number) => recordAiUsage({ orgId: ORG, siteId: 'alpha', provider: 'anthropic', model: ASSISTANT_MODEL, purpose: 'assistant', input_tokens: input, output_tokens: 0, at: at(iso) });
    await use('2026-01-31T23:59:59.999Z', 1);
    await use('2026-02-01T00:00:00.000Z', 10);
    await use('2026-02-13T23:59:59.999Z', 100);
    await use('2026-02-14T00:00:00.000Z', 1000);
    await use('2026-02-28T23:59:59.999Z', 10000);
    await use('2026-03-01T00:00:00.000Z', 100000);
    await use('2026-03-15T23:59:59.999Z', 1000000);
    await use('2026-03-16T00:00:00.000Z', 10000000);

    expect((await aiUsageReport(ORG, '2026-02')).total).toMatchObject({ requests: 4, input_tokens: 11110 });
    expect((await aiUsageReport(ORG, '2026-01')).total).toMatchObject({ requests: 1, input_tokens: 1 });
    const now = at('2026-03-15T09:00:00Z');
    const last = await aiUsageReport(ORG, '30d', now);
    expect(last.period).toMatchObject({ from: '2026-02-14', to: '2026-03-15' });
    expect(last.total).toMatchObject({ requests: 4, input_tokens: 1111000 });
    expect((await aiUsageReport(ORG, undefined, now)).total).toEqual(last.total);
    // A month without usage is an empty report, not an error.
    expect(await aiUsageReport(ORG, '2025-06')).toMatchObject({ total: { requests: 0, cost_usd: 0 }, sites: [], keys: [], purposes: [], models: [] });
  });
});

describe('report', () => {
  it('lists the periods with usage, newest first, and since when there are figures', async () => {
    const { recordAiUsage, aiUsageReport } = await ledger();
    const { ASSISTANT_MODEL } = await models();
    expect(await aiUsageReport(ORG)).toMatchObject({ periods: [{ id: '30d', kind: 'last_30_days', label: 'Last 30 days' }], recorded_since: null, currency: 'USD', estimate: true });
    for (const iso of ['2026-02-20T10:00:00Z', '2025-12-31T10:00:00Z', '2026-01-02T10:00:00Z', '2026-02-03T10:00:00Z']) {
      await recordAiUsage({ orgId: ORG, siteId: 'alpha', provider: 'anthropic', model: ASSISTANT_MODEL, purpose: 'assistant', input_tokens: 1, output_tokens: 1, at: at(iso) });
    }
    const report = await aiUsageReport(ORG, '2026-01');
    expect(report.periods.map(period => period.id)).toEqual(['30d', '2026-02', '2026-01', '2025-12']);
    expect(report.periods[1]).toEqual({ id: '2026-02', kind: 'month', label: 'February 2026' });
    expect(report.recorded_since).toBe('2025-12-31');
  });

  it('gives the cost by Site, key, purpose and model, with Sites deleted since and use without a Site', async () => {
    const { recordAiUsage, aiUsageReport } = await ledger();
    const { ASSISTANT_MODEL, REVIEW_MODEL, modelPrice, tokenCost } = await models();
    const { setProviderKey, setAiKey } = await import('../../lib/ai/organization-ai');
    await setProviderKey(ORG, 'openai', { userId: 'owner' }, OTHER_KEY, accepted);
    const s = await store();
    await s.setDoc(paths.site(ORG, 'gone'), { name: 'Gone Site', created_at: '2026-01-01' });
    const day = at('2026-03-10T10:00:00Z');
    await recordAiUsage({ orgId: ORG, siteId: 'alpha', provider: 'anthropic', model: ASSISTANT_MODEL, purpose: 'assistant', input_tokens: 100000, output_tokens: 20000, at: day });
    await recordAiUsage({ orgId: ORG, siteId: 'alpha', provider: 'anthropic', model: REVIEW_MODEL, purpose: 'check', input_tokens: 3000, output_tokens: 100, at: day });
    await recordAiUsage({ orgId: ORG, siteId: 'alpha', provider: 'openai', model: 'synthetic-picture-model', purpose: 'images', input_tokens: 50, output_tokens: 4000, at: day });
    await recordAiUsage({ orgId: ORG, siteId: 'gone', provider: 'anthropic', model: ASSISTANT_MODEL, purpose: 'workflow', input_tokens: 400000, output_tokens: 90000, at: day });
    await recordAiUsage({ orgId: ORG, siteId: null, provider: 'anthropic', model: ASSISTANT_MODEL, purpose: 'workflow', input_tokens: 10, output_tokens: 10, at: day });
    // The Site is deleted, renamed Sites follow their current name, and the key is replaced.
    await s.deleteDoc(paths.site(ORG, 'gone'));
    await s.updateDoc(paths.site(ORG, 'alpha'), { name: 'Alpha Renamed' });
    await setAiKey(ORG, { userId: 'owner' }, 'sk-ant-api03-FAKE-ledger-test-key-0000NEW2', accepted);
    await recordAiUsage({ orgId: ORG, siteId: 'beta', provider: 'anthropic', model: ASSISTANT_MODEL, purpose: 'assistant', input_tokens: 1000, output_tokens: 1000, at: at('2026-03-11T10:00:00Z') });

    const report = await aiUsageReport(ORG, '2026-03');
    const assistantPrice = modelPrice(ASSISTANT_MODEL)!, reviewPrice = modelPrice(REVIEW_MODEL)!;
    const cost = {
      alpha: tokenCost(assistantPrice, { input: 100000, output: 20000 }) + tokenCost(reviewPrice, { input: 3000, output: 100 }),
      gone: tokenCost(assistantPrice, { input: 400000, output: 90000 }),
      org: tokenCost(assistantPrice, { input: 10, output: 10 }),
      beta: tokenCost(assistantPrice, { input: 1000, output: 1000 }),
    };
    // Sites by cost, then the Organization's own row.
    expect(report.sites.map(site => [site.site_id, site.site_name, site.deleted])).toEqual([
      ['gone', 'Gone Site', true], ['alpha', 'Alpha Renamed', false], ['beta', 'Beta', false], [null, 'Organization', false],
    ]);
    const site = (id: string | null) => report.sites.find(item => item.site_id === id)!;
    expect(site('alpha').cost_usd).toBeCloseTo(cost.alpha, 6);
    expect(site('alpha')).toMatchObject({ requests: 3, unpriced_requests: 1 });
    expect(site('gone').cost_usd).toBeCloseTo(cost.gone, 6);
    expect(site(null).cost_usd).toBeCloseTo(cost.org, 6);
    expect(report.total.cost_usd).toBeCloseTo(cost.alpha + cost.gone + cost.org + cost.beta, 6);
    expect(report.total).toMatchObject({ requests: 6, unpriced_requests: 1, input_tokens: 504060, output_tokens: 115110 });

    expect(report.keys.map(key => [key.provider, key.provider_label, key.last4, key.current])).toEqual([
      ['anthropic', 'Anthropic', 'NEW2', true], ['anthropic', 'Anthropic', 'WXYZ', false], ['openai', 'OpenAI', 'ABCD', true],
    ]);
    expect(report.keys[1]!.cost_usd).toBeCloseTo(cost.alpha + cost.gone + cost.org, 6);
    expect(site('alpha').keys.map(key => [key.provider, key.last4])).toEqual([['anthropic', 'WXYZ'], ['openai', 'ABCD']]);
    expect(site('alpha').keys[1]).toMatchObject({ cost_usd: 0, unpriced_requests: 1, output_tokens: 4000 });

    expect(report.purposes.map(item => item.purpose).sort()).toEqual(['assistant', 'check', 'images', 'workflow']);
    expect(report.purposes[0]!.purpose).toBe('workflow');
    expect(report.models.map(item => item.model).sort()).toEqual([ASSISTANT_MODEL, REVIEW_MODEL, 'synthetic-picture-model'].sort());
    for (const text of [FAKE_KEY, OTHER_KEY, 'encrypted_api_key']) expect(JSON.stringify(report)).not.toContain(text);
  });

  it('reads a period of many Sites and days a page at a time', async () => {
    const { writeAiUsage, aiUsageReport } = await ledger();
    const { ASSISTANT_MODEL } = await models();
    const s = await store();
    const sites = Array.from({ length: 8 }, (_, index) => `site-${index}`);
    for (const id of sites) await s.setDoc(paths.site(ORG, id), { name: id, created_at: '2026-01-01' });
    for (let day = 1; day <= 31; day++) {
      await Promise.all(sites.map(siteId => writeAiUsage({
        orgId: ORG, siteId, provider: 'anthropic', model: ASSISTANT_MODEL, purpose: 'assistant', input_tokens: day, output_tokens: 1,
        at: at(`2026-05-${String(day).padStart(2, '0')}T12:00:00Z`),
      })));
    }
    const list = vi.spyOn(s, 'listDocs');
    const report = await aiUsageReport(ORG, '2026-05');
    // 248 day documents: more than one page of the ledger.
    expect(list.mock.calls.filter(([path]) => path === paths.aiUsage(ORG))).toHaveLength(2);
    expect(report.sites).toHaveLength(8);
    expect(report.total).toMatchObject({ requests: 248, input_tokens: 8 * (31 * 32) / 2, output_tokens: 248 });
    for (const site of report.sites) expect(site).toMatchObject({ requests: 31, input_tokens: 496 });
  });

  it('keeps one Organization\'s usage out of another\'s report', async () => {
    const { recordAiUsage, aiUsageReport } = await ledger();
    const { ASSISTANT_MODEL } = await models();
    await recordAiUsage({ orgId: 'org-b', siteId: 'alpha', provider: 'anthropic', model: ASSISTANT_MODEL, purpose: 'assistant', input_tokens: 9, output_tokens: 9, at: at('2026-03-10T10:00:00Z') });
    expect(await aiUsageReport(ORG, '2026-03')).toMatchObject({ total: { requests: 0 }, sites: [], recorded_since: null });
    expect((await aiUsageReport('org-b', '2026-03')).total.requests).toBe(1);
  });
});
