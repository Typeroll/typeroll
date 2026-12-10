// An in-memory Cloudflare zones and DNS records API for tests: several
// accounts and zones, Cloudflare's CNAME exclusivity and duplicate rules
// with its numeric error codes, the record usage endpoint, and per-account
// refusals. It answers exactly the provider routes the site DNS service uses
// and throws on anything else, so an unexpected call fails the test.

import { createHash } from 'node:crypto';
import { ProviderError, type ProviderClient } from '../../lib/publishing/providers.mjs';

export interface FakeZone {
  id: string;
  name: string;
  account: string;
  status?: string;
  type?: 'full' | 'partial';
  plan?: 'free' | 'pro' | 'business' | 'enterprise';
  created_on?: string;
  quota?: number | null;
  name_servers?: string[];
}

export interface FakeRecord {
  id: string; zone_id: string; type: string; name: string; content: string; ttl: number; proxied: boolean; proxiable: boolean;
  priority?: number; data?: Record<string, unknown>; comment?: string | null; modified_on: string; meta?: Record<string, unknown>;
}

let counter = 0;
const recordId = () => createHash('md5').update(`record-${++counter}`).digest('hex');

export class FakeCloudflareDns {
  zones: FakeZone[] = [];
  records: FakeRecord[] = [];
  /** Accounts whose token has no DNS access (403, code 10000). */
  denied = new Set<string>();
  /** When false, the usage endpoint answers 404 and quotas are derived from the plan. */
  usageEndpoint = true;
  calls: Array<{ account: string; method: string; route: string; body?: unknown }> = [];
  private clock = Date.parse('2026-06-01T12:00:00.000Z');

  addZone(zone: FakeZone): FakeZone {
    const full = { status: 'active', type: 'full' as const, plan: 'free' as const, created_on: '2025-01-01T00:00:00Z', quota: 200, name_servers: ['ada.ns.cloudflare.com', 'bob.ns.cloudflare.com'], ...zone };
    this.zones.push(full);
    return full;
  }

  addRecord(zoneId: string, record: Partial<FakeRecord> & { type: string; name: string; content?: string }): FakeRecord {
    const saved: FakeRecord = {
      id: record.id ?? recordId(), zone_id: zoneId, ttl: 1, proxied: false, proxiable: ['A', 'AAAA', 'CNAME'].includes(record.type),
      content: '', comment: null, modified_on: new Date(this.clock += 1000).toISOString(), ...record,
    };
    this.records.push(saved);
    return saved;
  }

  recordsOf(zoneId: string): FakeRecord[] {
    return this.records.filter(record => record.zone_id === zoneId);
  }

  /** The provider client of one account. */
  client(account: string): ProviderClient {
    return async (route, options = {}) => {
      const method = options.method ?? 'GET';
      this.calls.push({ account, method, route, ...(options.body !== undefined ? { body: options.body } : {}) });
      if (this.denied.has(account)) throw new ProviderError('Cloudflare', 403, [10000]);
      const url = new URL(`https://api.cloudflare.com/client/v4${route}`);
      const parts = url.pathname.replace('/client/v4', '').split('/').filter(Boolean);
      const zoneOf = (id: string) => this.zones.find(zone => zone.id === id && zone.account === account) ?? null;
      const view = (zone: FakeZone) => ({ id: zone.id, name: zone.name, status: zone.status, type: zone.type, created_on: zone.created_on,
        name_servers: zone.name_servers, plan: { legacy_id: zone.plan }, account: { id: zone.account } });
      if (parts.length === 1 && parts[0] === 'zones' && method === 'GET') {
        return this.zones.filter(zone => zone.account === url.searchParams.get('account.id') && zone.name === url.searchParams.get('name')).map(view);
      }
      if (parts[0] !== 'zones' || !parts[1]) throw new Error(`Unexpected Cloudflare route ${method} ${route}`);
      const zone = zoneOf(parts[1]);
      if (parts.length === 2 && method === 'GET') {
        if (!zone) { if (options.missing) return null; throw new ProviderError('Cloudflare', 404, [1001]); }
        return view(zone);
      }
      if (!zone) throw new ProviderError('Cloudflare', 404, [7003]);
      if (parts[2] !== 'dns_records') throw new Error(`Unexpected Cloudflare route ${method} ${route}`);
      if (parts[3] === 'usage') {
        if (!this.usageEndpoint) { if (options.missing) return null; throw new ProviderError('Cloudflare', 404, [7003]); }
        return { record_usage: this.recordsOf(zone.id).length, record_quota: zone.quota };
      }
      if (parts.length === 3 && method === 'GET') {
        const all = this.recordsOf(zone.id);
        const perPage = Number(url.searchParams.get('per_page') ?? 100);
        const page = Number(url.searchParams.get('page') ?? 1);
        const result = all.slice((page - 1) * perPage, page * perPage).map(record => structuredClone(record));
        const info = { page, per_page: perPage, count: result.length, total_count: all.length, total_pages: Math.max(1, Math.ceil(all.length / perPage)) };
        return options.envelope ? { result, result_info: info } : result;
      }
      if (parts.length === 3 && method === 'POST') {
        const body = options.body as Partial<FakeRecord> & { type: string; name: string };
        this.assertAllowed(zone, body);
        return structuredClone(this.addRecord(zone.id, { ...body, content: body.content ?? this.contentOf(body) }));
      }
      const record = this.records.find(item => item.id === parts[3] && item.zone_id === zone.id);
      if (parts.length === 4 && method === 'GET') {
        if (!record) { if (options.missing) return null; throw new ProviderError('Cloudflare', 404, [81044]); }
        return structuredClone(record);
      }
      if (!record) throw new ProviderError('Cloudflare', 404, [81044]);
      if (method === 'PATCH') {
        const body = options.body as Partial<FakeRecord>;
        this.assertAllowed(zone, { ...record, ...body }, record.id);
        Object.assign(record, body, { content: body.content ?? this.contentOf({ ...record, ...body }), modified_on: new Date(this.clock += 1000).toISOString() });
        return structuredClone(record);
      }
      if (method === 'DELETE') {
        this.records = this.records.filter(item => item !== record);
        return { id: record.id };
      }
      throw new Error(`Unexpected Cloudflare route ${method} ${route}`);
    };
  }

  private contentOf(body: Partial<FakeRecord>): string {
    const data = body.data as Record<string, unknown> | undefined;
    if (body.type === 'SRV' && data) return `${data.weight} ${data.port} ${data.target}`;
    if (body.type === 'CAA' && data) return `${data.flags} ${data.tag} "${data.value}"`;
    return body.content ?? '';
  }

  /** Cloudflare's own refusals: CNAME exclusivity, identical records, quota. */
  private assertAllowed(zone: FakeZone, body: Partial<FakeRecord>, selfId?: string): void {
    const same = this.recordsOf(zone.id).filter(record => record.name === body.name && record.id !== selfId);
    if (body.type === 'CNAME' ? same.length > 0 : same.some(record => record.type === 'CNAME')) throw new ProviderError('Cloudflare', 400, [81053]);
    if (same.some(record => record.type === body.type && record.content === this.contentOf(body) && (record.priority ?? null) === (body.priority ?? null))) {
      throw new ProviderError('Cloudflare', 400, [81058]);
    }
    if (!selfId && zone.quota && this.recordsOf(zone.id).length >= zone.quota) throw new ProviderError('Cloudflare', 400, [81045]);
  }
}
