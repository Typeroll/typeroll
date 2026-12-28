// What the Organization's own AI keys were used for, by day and Site.
//
// A conversation keeps its own usage inside its conversation object, so the
// cost of a Site over a month could only be found by asking every
// conversation, and a deleted one takes its figures with it. This ledger is
// written at the moment a provider reports usage instead: one small document
// per Organization, day (UTC) and Site, holding one row per provider key,
// model and purpose with the tokens by kind and their cost in US dollars at
// the model catalog's list price at the time of use (models.ts).
//
// A write is a compare-and-replace of that one document, repeated when another
// writer was first, like the rate limiter's counters (rate-limit.ts). It never
// fails the work it counts: recordAiUsage logs and goes on.
//
// The ledger belongs to the Organization whose key was used, which is always
// the Site's owner. It keeps the Site's name, so a Site deleted since is still
// named in a report. Nothing before the first write exists here; the report
// says since which day it has figures.

import { paths, type OrganizationAiSettings, type Site } from '@typeroll/shared';
import { getStore } from '../datastore';
import { logSkipped } from '../runtime/error-log';
import { PRIMARY_PROVIDER, modelPrice, providerLabel, tokenCost } from './models';
import { AiSettingsError } from './organization-ai';

/** Portal page where an organization owner or admin reads the report. */
export const AI_USAGE_PATH = '/app/settings/ai-assistant/usage';

/** What a request to a provider was for. */
export const AI_USAGE_PURPOSES = ['assistant', 'check', 'images', 'workflow', 'site_planning'] as const;
export type AiUsagePurpose = typeof AI_USAGE_PURPOSES[number];

export interface AiUsageAmounts {
  requests: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  /** At list price, in US dollars. */
  cost_usd: number;
  /** Requests to a model the catalog has no price for: counted, with no cost. */
  unpriced_requests: number;
}

export interface AiUsageRow extends AiUsageAmounts {
  provider: string;
  /** Last four characters of the key that was used; null when it could not be read. */
  key_last4: string | null;
  model: string;
  purpose: AiUsagePurpose;
}

/** One day (UTC) of one Site, or of the Organization itself when `site_id` is null. */
export interface AiUsageDay {
  day: string;
  site_id: string | null;
  /** The Site's name when the day's first usage was recorded. */
  site_name: string | null;
  rows: Record<string, AiUsageRow>;
  updated_at: string;
}

export interface AiUsageEvent {
  /** The Organization whose key was used: the Site's owner. */
  orgId: string;
  /** Null for a use that belongs to no Site. */
  siteId: string | null;
  provider: string;
  model: string;
  purpose: AiUsagePurpose;
  requests?: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens?: number;
  cache_write_tokens?: number;
  /** The cost as already computed from the catalog; left out, it is computed here from the model's list price. */
  cost_usd?: number;
  at?: Date;
}

const ATTEMPTS = 12;
/** Cost is kept to a billionth of a dollar, so many small requests do not round away. */
const COST_UNIT = 1e9;
const round = (value: number, unit = COST_UNIT) => Math.round(value * unit) / unit;
const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0);

export const utcDay = (at: Date) => at.toISOString().slice(0, 10);

export function aiUsageDayPath(orgId: string, day: string, siteId: string | null): string {
  return `${paths.aiUsage(orgId)}/${day}_${siteId ? `site_${siteId}` : 'organization'}`;
}

function emptyAmounts(): AiUsageAmounts {
  return { requests: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: 0, unpriced_requests: 0 };
}

function add(into: AiUsageAmounts, more: AiUsageAmounts): void {
  into.requests += more.requests;
  into.input_tokens += more.input_tokens;
  into.output_tokens += more.output_tokens;
  into.cache_read_tokens += more.cache_read_tokens;
  into.cache_write_tokens += more.cache_write_tokens;
  into.cost_usd = round(into.cost_usd + more.cost_usd);
  into.unpriced_requests += more.unpriced_requests;
}

/** The amounts of one event, priced from the catalog unless its cost is given. */
function amountsOf(event: AiUsageEvent): AiUsageAmounts {
  const amounts: AiUsageAmounts = {
    ...emptyAmounts(),
    requests: Math.max(1, count(event.requests ?? 1)),
    input_tokens: count(event.input_tokens),
    output_tokens: count(event.output_tokens),
    cache_read_tokens: count(event.cache_read_tokens),
    cache_write_tokens: count(event.cache_write_tokens),
  };
  const price = modelPrice(event.model);
  if (typeof event.cost_usd === 'number' && Number.isFinite(event.cost_usd) && event.cost_usd >= 0 && (price || event.cost_usd > 0)) {
    amounts.cost_usd = round(event.cost_usd);
  } else if (price) {
    amounts.cost_usd = round(tokenCost(price, { input: amounts.input_tokens, output: amounts.output_tokens, cacheRead: amounts.cache_read_tokens, cacheWrite: amounts.cache_write_tokens }));
  } else {
    amounts.unpriced_requests = amounts.requests;
  }
  return amounts;
}

function keyLast4(settings: OrganizationAiSettings | null, provider: string): string | null {
  if (!settings?.encrypted_api_key) return null;
  return (provider === PRIMARY_PROVIDER ? settings.key_last4 : settings.provider_keys?.[provider]?.key_last4) || null;
}

// Writers of one document in this process go one after the other, so they do
// not spend their attempts on each other; compare-and-replace settles the
// rest, between processes.
const queues = new Map<string, Promise<unknown>>();
function inOrder<T>(path: string, work: () => Promise<T>): Promise<T> {
  const next = (queues.get(path) ?? Promise.resolve()).then(work, work);
  const settled = next.catch(() => undefined);
  queues.set(path, settled);
  void settled.then(() => { if (queues.get(path) === settled) queues.delete(path); });
  return next;
}

/** Add one use to the ledger. Throws when it could not be written; see recordAiUsage. */
export async function writeAiUsage(event: AiUsageEvent): Promise<void> {
  const store = getStore();
  const at = event.at ?? new Date();
  const day = utcDay(at);
  const amounts = amountsOf(event);
  const last4 = keyLast4(await store.getDoc<OrganizationAiSettings>(paths.organizationAiSettings(event.orgId)), event.provider);
  const rowKey = [event.provider, last4 ?? '', event.model, event.purpose].join('|');
  const path = aiUsageDayPath(event.orgId, day, event.siteId);

  await inOrder(path, async () => {
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const current = await store.getDoc<AiUsageDay>(path);
      let next: AiUsageDay;
      if (current) {
        const { id: _id, ...held } = current;
        void _id;
        next = { ...held, rows: { ...held.rows }, updated_at: at.toISOString() };
      } else {
        // The day's first use: its month is marked as having usage before the day is written, so no day is without its month.
        const month = day.slice(0, 7);
        await store.createDocIfMissing(`${paths.aiUsageMonths(event.orgId)}/${month}`, { month, first_day: day, created_at: at.toISOString() });
        const site = event.siteId ? await store.getDoc<Site>(paths.site(event.orgId, event.siteId)) : null;
        next = { day, site_id: event.siteId, site_name: site?.name || null, rows: {}, updated_at: at.toISOString() };
      }
      const row: AiUsageRow = { ...(next.rows[rowKey] ?? { provider: event.provider, key_last4: last4, model: event.model, purpose: event.purpose, ...emptyAmounts() }) };
      add(row, amounts);
      next.rows[rowKey] = row;
      if (await store.compareAndReplaceDoc(path, current, next as unknown as Record<string, unknown>)) return;
      // Another process wrote first: read again, a little later each time.
      await new Promise(resolve => setTimeout(resolve, Math.random() * 10 * (attempt + 1)));
    }
    throw new Error('AI usage ledger is contended');
  });
}

/** Add one use to the ledger. Never throws: a count that cannot be written is logged, and the work goes on. */
export async function recordAiUsage(event: AiUsageEvent): Promise<void> {
  try { await writeAiUsage(event); }
  catch (error) { logSkipped('ai/usage-ledger/record', error); }
}

// ─── The assistant's own requests ────────────────────────────────────────

/** What one model has answered in a conversation so far, as its transcript holds it. */
export interface ModelUsageTotal {
  provider: string;
  model: string;
  requests: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cost_usd: number;
}

export type ModelUsageTotals = Record<string, ModelUsageTotal>;

/**
 * Record what a conversation's models have used since `held`, the totals
 * that are already in the ledger, and return the totals that are in it now.
 * Without `held` nothing is recorded: the conversation is older than the
 * ledger, and what it used before cannot be dated. A model whose write fails
 * keeps its earlier total, so the next call records it.
 */
export async function recordUsageGrowth(
  held: ModelUsageTotals | undefined,
  totals: readonly ModelUsageTotal[],
  record: (growth: ModelUsageTotal) => Promise<void>,
): Promise<ModelUsageTotals> {
  const next: ModelUsageTotals = {};
  for (const total of totals) {
    const key = `${total.provider}|${total.model}`;
    const before = held?.[key];
    if (!held) { next[key] = total; continue; }
    const growth: ModelUsageTotal = {
      provider: total.provider, model: total.model,
      requests: total.requests - (before?.requests ?? 0),
      input_tokens: total.input_tokens - (before?.input_tokens ?? 0),
      output_tokens: total.output_tokens - (before?.output_tokens ?? 0),
      cache_read_tokens: total.cache_read_tokens - (before?.cache_read_tokens ?? 0),
      cache_write_tokens: total.cache_write_tokens - (before?.cache_write_tokens ?? 0),
      cost_usd: round(total.cost_usd - (before?.cost_usd ?? 0)),
    };
    // A transcript that lost messages counts from where it now stands.
    if (growth.requests <= 0 || [growth.input_tokens, growth.output_tokens, growth.cache_read_tokens, growth.cache_write_tokens, growth.cost_usd].some(value => value < 0)) {
      next[key] = total;
      continue;
    }
    try { await record(growth); next[key] = total; }
    catch (error) {
      logSkipped('ai/usage-ledger/assistant', error);
      if (before) next[key] = before;
    }
  }
  return next;
}

// ─── Report ──────────────────────────────────────────────────────────────

export const LAST_30_DAYS = '30d';
const REPORT_PAGE = 200;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export interface AiUsagePeriod {
  /** `30d`, or a calendar month as `YYYY-MM`. */
  id: string;
  kind: 'last_30_days' | 'month';
  label: string;
  /** First and last day of the period, both included, in UTC. */
  from: string;
  to: string;
}

export interface AiUsageKeyAmounts extends AiUsageAmounts {
  provider: string;
  provider_label: string;
  last4: string | null;
  /** Whether this is the key the Organization holds for the provider now. */
  current: boolean;
}

export interface AiUsageSiteAmounts extends AiUsageAmounts {
  /** Null for uses that belong to no Site. */
  site_id: string | null;
  site_name: string;
  /** The Site no longer exists in the Organization. */
  deleted: boolean;
  keys: AiUsageKeyAmounts[];
}

export interface AiUsageReport {
  period: AiUsagePeriod;
  /** Every period to choose from: the last 30 days, then the months that have usage, newest first. */
  periods: Array<{ id: string; kind: AiUsagePeriod['kind']; label: string }>;
  /** The first day (UTC) the ledger has figures for; null while nothing is recorded. */
  recorded_since: string | null;
  currency: 'USD';
  /** Costs are computed from list prices, not read from the provider's invoice. */
  estimate: true;
  total: AiUsageAmounts;
  sites: AiUsageSiteAmounts[];
  keys: AiUsageKeyAmounts[];
  purposes: Array<AiUsageAmounts & { purpose: AiUsagePurpose }>;
  models: Array<AiUsageAmounts & { provider: string; model: string }>;
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthLabel = (month: string) => `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

/** The period a request names; nothing named is the last 30 days. */
export function aiUsagePeriod(input: unknown, now: Date = new Date()): AiUsagePeriod {
  if (input === undefined || input === null || input === '' || input === LAST_30_DAYS) {
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    return { id: LAST_30_DAYS, kind: 'last_30_days', label: 'Last 30 days', from: utcDay(new Date(today - 29 * 86_400_000)), to: utcDay(new Date(today)) };
  }
  if (typeof input !== 'string' || !MONTH.test(input)) throw new AiSettingsError('period must be "30d" (the last 30 days) or a calendar month as YYYY-MM.', 400, 'invalid_period');
  const year = Number(input.slice(0, 4)), month = Number(input.slice(5, 7));
  return { id: input, kind: 'month', label: monthLabel(input), from: `${input}-01`, to: utcDay(new Date(Date.UTC(year, month, 0))) };
}

function rounded<T extends AiUsageAmounts>(amounts: T): T {
  return { ...amounts, cost_usd: round(amounts.cost_usd, 1e6) };
}

const byCost = (a: AiUsageAmounts, b: AiUsageAmounts) => b.cost_usd - a.cost_usd || b.requests - a.requests;

/**
 * The cost of the Organization's keys in a period, by Site, key, purpose and
 * model. Reads the period's ledger documents a page at a time: at most one per
 * day and Site, never a conversation.
 */
export async function aiUsageReport(orgId: string, periodInput?: unknown, now: Date = new Date()): Promise<AiUsageReport> {
  const period = aiUsagePeriod(periodInput, now);
  const store = getStore();
  const [settings, sites, months] = await Promise.all([
    store.getDoc<OrganizationAiSettings>(paths.organizationAiSettings(orgId)),
    store.listDocs<Site>(paths.sites(orgId)),
    store.listDocs<{ month: string; first_day?: string }>(paths.aiUsageMonths(orgId)),
  ]);
  const names = new Map(sites.map(site => [site.id, site.name || site.id]));

  const total = emptyAmounts();
  const bySite = new Map<string, AiUsageSiteAmounts & { byKey: Map<string, AiUsageKeyAmounts> }>();
  const byKey = new Map<string, AiUsageKeyAmounts>();
  const byPurpose = new Map<AiUsagePurpose, AiUsageAmounts & { purpose: AiUsagePurpose }>();
  const byModel = new Map<string, AiUsageAmounts & { provider: string; model: string }>();
  const keyOf = (row: AiUsageRow): AiUsageKeyAmounts => ({
    provider: row.provider, provider_label: providerLabel(row.provider), last4: row.key_last4 ?? null,
    current: row.key_last4 !== null && row.key_last4 !== undefined && keyLast4(settings, row.provider) === row.key_last4,
    ...emptyAmounts(),
  });

  // Document ids start with their day, so the period is one range of the collection.
  let after = period.from;
  for (;;) {
    const page = await store.listDocs<AiUsageDay>(paths.aiUsage(orgId), { startAfterId: after, limit: REPORT_PAGE });
    let past = false;
    for (const doc of page) {
      if (doc.day > period.to) { past = true; break; }
      if (doc.day < period.from) continue;
      const siteKey = doc.site_id ?? '';
      let site = bySite.get(siteKey);
      if (!site) {
        const exists = doc.site_id !== null && names.has(doc.site_id);
        site = {
          site_id: doc.site_id,
          site_name: doc.site_id === null ? 'Organization' : names.get(doc.site_id) ?? doc.site_name ?? doc.site_id,
          deleted: doc.site_id !== null && !exists,
          keys: [], byKey: new Map(), ...emptyAmounts(),
        };
        bySite.set(siteKey, site);
      }
      for (const row of Object.values(doc.rows ?? {})) {
        add(total, row);
        add(site, row);
        const keyId = `${row.provider}|${row.key_last4 ?? ''}`;
        if (!byKey.has(keyId)) byKey.set(keyId, keyOf(row));
        add(byKey.get(keyId)!, row);
        if (!site.byKey.has(keyId)) site.byKey.set(keyId, keyOf(row));
        add(site.byKey.get(keyId)!, row);
        if (!byPurpose.has(row.purpose)) byPurpose.set(row.purpose, { purpose: row.purpose, ...emptyAmounts() });
        add(byPurpose.get(row.purpose)!, row);
        const modelId = `${row.provider}|${row.model}`;
        if (!byModel.has(modelId)) byModel.set(modelId, { provider: row.provider, model: row.model, ...emptyAmounts() });
        add(byModel.get(modelId)!, row);
      }
    }
    if (past || page.length < REPORT_PAGE) break;
    after = page[page.length - 1]!.id;
  }

  const keyOrder = (a: AiUsageKeyAmounts, b: AiUsageKeyAmounts) => a.provider.localeCompare(b.provider) || Number(b.current) - Number(a.current) || (a.last4 ?? '').localeCompare(b.last4 ?? '');
  const monthIds = months.map(item => item.month || item.id).filter(month => MONTH.test(month)).sort().reverse();
  const firstDays = months.map(item => item.first_day).filter((day): day is string => typeof day === 'string').sort();
  return {
    period,
    periods: [
      { id: LAST_30_DAYS, kind: 'last_30_days', label: 'Last 30 days' },
      ...monthIds.map(month => ({ id: month, kind: 'month' as const, label: monthLabel(month) })),
    ],
    recorded_since: firstDays[0] ?? null,
    currency: 'USD',
    estimate: true,
    total: rounded(total),
    sites: [...bySite.values()]
      .map(({ byKey: keys, ...site }) => rounded({ ...site, keys: [...keys.values()].map(rounded).sort(keyOrder) }))
      // Sites by cost, the Organization's own row last.
      .sort((a, b) => Number(a.site_id === null) - Number(b.site_id === null) || byCost(a, b) || a.site_name.localeCompare(b.site_name)),
    keys: [...byKey.values()].map(rounded).sort(keyOrder),
    purposes: [...byPurpose.values()].map(rounded).sort(byCost),
    models: [...byModel.values()].map(rounded).sort(byCost),
  };
}
