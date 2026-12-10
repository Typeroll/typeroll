// Record input validation and the pure protection rules of site DNS.

import { describe, expect, it } from 'vitest';
import { derivedSiteDnsQuota, siteDnsQuotaLevel } from '@typeroll/shared';
import { SiteDnsError } from '../../lib/publishing/site-dns/errors';
import { mapCloudflareDnsError } from '../../lib/publishing/site-dns/errors';
import { ProviderError } from '../../lib/publishing/providers.mjs';
import { nameInScope, parseProtectionRules, recordProtection, recordVersion, type ZoneRules } from '../../lib/publishing/site-dns/rules';
import { recordFqdn, validateRecordInput } from '../../lib/publishing/site-dns/validation';

const ZONE = 'customer.test';
const code = (work: () => unknown) => {
  try { work(); } catch (error) { if (error instanceof SiteDnsError) return { code: error.code, field: error.details?.field }; throw error; }
  return null;
};
const rules = (extra: Partial<ZoneRules> = {}): ZoneRules => ({
  zone: ZONE, scope: 'zone', scopeHost: null, foreignHosts: [], trafficNames: new Set(['www.customer.test', 'customer.test']),
  mediaNames: new Set(['media.customer.test']), validationNames: new Set(), rules: [], level: 'edit', ...extra,
});

describe('record names', () => {
  it('resolves relative, apex and full names inside the zone', () => {
    expect(recordFqdn('@', ZONE)).toBe(ZONE);
    expect(recordFqdn('', ZONE)).toBe(ZONE);
    expect(recordFqdn('Mail', ZONE)).toBe('mail.customer.test');
    expect(recordFqdn('mail.customer.test.', ZONE)).toBe('mail.customer.test');
    expect(recordFqdn('*.dev', ZONE)).toBe('*.dev.customer.test');
    expect(recordFqdn('_sip._tcp', ZONE)).toBe('_sip._tcp.customer.test');
    expect(recordFqdn('bücher', ZONE)).toBe('xn--bcher-kva.customer.test');
  });

  it('refuses invalid labels and misplaced wildcards', () => {
    expect(code(() => recordFqdn('a b', ZONE))).toMatchObject({ code: 'dns_record_invalid', field: 'name' });
    expect(code(() => recordFqdn('a.*', ZONE))).toMatchObject({ code: 'dns_record_invalid' });
    expect(code(() => recordFqdn(42, ZONE))).toMatchObject({ code: 'dns_record_invalid' });
  });
});

describe('record input', () => {
  it('accepts each supported type', () => {
    expect(validateRecordInput({ type: 'A', name: 'shop', content: '203.0.113.10', proxied: true }, ZONE)).toEqual({ type: 'A', name: 'shop.customer.test', ttl: 1, proxied: true, content: '203.0.113.10' });
    expect(validateRecordInput({ type: 'AAAA', name: 'shop', content: '2001:DB8::10', ttl: 300 }, ZONE)).toMatchObject({ content: '2001:db8::10', ttl: 300, proxied: false });
    expect(validateRecordInput({ type: 'CNAME', name: 'shop', content: 'Shops.Example.' }, ZONE)).toMatchObject({ content: 'shops.example' });
    expect(validateRecordInput({ type: 'MX', name: '@', content: 'mx1.mail.example', priority: 10 }, ZONE)).toMatchObject({ priority: 10 });
    expect(validateRecordInput({ type: 'TXT', name: '_dmarc', content: 'v=DMARC1; p=none', comment: 'DMARC' }, ZONE)).toMatchObject({ comment: 'DMARC' });
    expect(validateRecordInput({ type: 'SRV', name: '_sip._tcp', data: { priority: 10, weight: 5, port: 5060, target: 'sip.example' } }, ZONE))
      .toMatchObject({ name: '_sip._tcp.customer.test', data: { priority: 10, weight: 5, port: 5060, target: 'sip.example' } });
    expect(validateRecordInput({ type: 'CAA', name: '@', data: { tag: 'iodef', value: 'mailto:security@customer.test' } }, ZONE)).toMatchObject({ data: { flags: 0, tag: 'iodef' } });
  });

  it('refuses unknown fields, so a request never picks a zone or account', () => {
    for (const field of ['zone_id', 'account_id', 'id', 'zone_name']) {
      expect(code(() => validateRecordInput({ type: 'TXT', name: 'x', content: 'y', [field]: 'z' }, ZONE))).toMatchObject({ code: 'dns_record_invalid', field });
    }
    expect(code(() => validateRecordInput({ type: 'TXT', name: 'x', content: 'y', record_version: 'v' }, ZONE))).toBeNull();
  });

  it('refuses Typeroll’s placeholder addresses, private proxied addresses and bad values', () => {
    expect(code(() => validateRecordInput({ type: 'A', name: 'x', content: '192.0.2.1' }, ZONE))).toMatchObject({ field: 'content' });
    expect(code(() => validateRecordInput({ type: 'AAAA', name: 'x', content: '100::' }, ZONE))).toMatchObject({ field: 'content' });
    expect(code(() => validateRecordInput({ type: 'A', name: 'x', content: '10.0.0.1', proxied: true }, ZONE))).toMatchObject({ field: 'proxied' });
    expect(code(() => validateRecordInput({ type: 'A', name: 'x', content: '999.1.1.1' }, ZONE))).toMatchObject({ field: 'content' });
    expect(code(() => validateRecordInput({ type: 'TXT', name: 'x', content: 'y', proxied: true }, ZONE))).toMatchObject({ field: 'proxied' });
    expect(code(() => validateRecordInput({ type: 'CNAME', name: 'x', content: 'https://x.example/path' }, ZONE))).toMatchObject({ field: 'content' });
    expect(code(() => validateRecordInput({ type: 'CNAME', name: 'x', content: 'x.customer.test' }, ZONE))).toMatchObject({ field: 'content' });
    expect(code(() => validateRecordInput({ type: 'MX', name: '@', content: 'mx.example' }, ZONE))).toMatchObject({ field: 'priority' });
    expect(code(() => validateRecordInput({ type: 'TXT', name: 'x', content: 'a'.repeat(2049) }, ZONE))).toMatchObject({ field: 'content' });
    expect(code(() => validateRecordInput({ type: 'TXT', name: 'x', content: 'a\nb' }, ZONE))).toMatchObject({ field: 'content' });
    expect(code(() => validateRecordInput({ type: 'SRV', name: 'sip', data: { priority: 1, weight: 1, port: 1, target: 'a.example' } }, ZONE))).toMatchObject({ field: 'name' });
    expect(code(() => validateRecordInput({ type: 'CAA', name: '@', data: { tag: 'iodef', value: 'not a url' } }, ZONE))).toMatchObject({ field: 'data.value' });
    expect(code(() => validateRecordInput({ type: 'TXT', name: 'x', content: 'y', ttl: 30 }, ZONE))).toMatchObject({ field: 'ttl' });
    expect(code(() => validateRecordInput({ type: 'TXT', name: 'x', content: 'y', comment: 'Typeroll static publication' }, ZONE))).toMatchObject({ field: 'comment' });
    expect(code(() => validateRecordInput({ type: 'NS', name: 'x', content: 'ns.example' }, ZONE))).toMatchObject({ field: 'type' });
  });

  it('proxied records always have automatic TTL, and a change keeps the type', () => {
    expect(validateRecordInput({ type: 'A', name: 'x', content: '203.0.113.1', proxied: true, ttl: 600 }, ZONE).ttl).toBe(1);
    expect(code(() => validateRecordInput({ type: 'A', name: 'x', content: '203.0.113.1' }, ZONE, { type: 'TXT' }))).toMatchObject({ field: 'type' });
  });
});

describe('protection and scope', () => {
  it('marks Typeroll’s own records and certificate validation names', () => {
    const typeroll = (record: Record<string, unknown>) => recordProtection({ id: 'a', comment: null, ...record } as never, rules())?.kind;
    expect(typeroll({ type: 'CNAME', name: 'www.customer.test', content: 'site.pages.dev' })).toBe('typeroll');
    expect(typeroll({ type: 'A', name: 'old.customer.test', content: '192.0.2.1' })).toBe('typeroll');
    expect(typeroll({ type: 'AAAA', name: 'old.customer.test', content: '0100:0000::' })).toBe('typeroll');
    expect(typeroll({ type: 'TXT', name: 'media.customer.test', content: 'x' })).toBe('typeroll');
    expect(typeroll({ type: 'TXT', name: '_acme-challenge.customer.test', content: 'x' })).toBe('typeroll');
    expect(typeroll({ type: 'CNAME', name: '_0123456789abcdef0123.customer.test', content: 'x.example' })).toBe('typeroll');
    expect(typeroll({ type: 'TXT', name: 'x.customer.test', content: 'y', comment: 'Typeroll website redirect' })).toBe('typeroll');
    expect(typeroll({ type: 'TXT', name: 'www.customer.test', content: 'verification' })).toBeUndefined();
    expect(typeroll({ type: 'NS', name: 'sub.customer.test', content: 'ns.example' })).toBe('unsupported');
    expect(typeroll({ type: 'CAA', name: 'customer.test', content: '0 issue "x"' })).toBe('admin_only');
  });

  it('matches organization rules by name, wildcard, type, prefix and pinned id', () => {
    const now = '2026-12-10T00:00:00Z';
    let next = 0;
    const parsed = parseProtectionRules([
      { name: '*._domainkey', types: ['TXT', 'CNAME'], reason: 'DKIM' },
      { name: '@', types: ['TXT'], content_prefix: 'v=spf1', reason: 'SPF' },
      { name: 'x', record_id: 'a'.repeat(32), reason: 'Pinned' },
    ], [], 'admin', now, () => `rule-${++next}`);
    const zone = rules({ rules: parsed.map(rule => ({ ...rule, source: 'organization' as const })) });
    const kind = (record: Record<string, unknown>) => recordProtection({ id: 'b'.repeat(32), comment: null, ...record } as never, zone)?.reason;
    expect(kind({ type: 'TXT', name: 's1._domainkey.customer.test', content: 'v=DKIM1' })).toBe('DKIM');
    expect(kind({ type: 'TXT', name: 'customer.test', content: '"V=SPF1 -all"' })).toBe('SPF');
    expect(kind({ type: 'TXT', name: 'customer.test', content: 'google-site-verification=x' })).toBeUndefined();
    expect(kind({ type: 'TXT', name: 'mail.customer.test', content: 'y', id: 'a'.repeat(32) })).toBe('Pinned');
    expect(parsed.map(rule => rule.id)).toEqual(['rule-1', 'rule-2', 'rule-3']);
  });

  it('subtree scope reaches the site’s own names only, never another site’s', () => {
    const scope = { zone: ZONE, scope: 'subtree' as const, scopeHost: 'blog.customer.test', foreignHosts: ['shop.customer.test'] };
    expect(nameInScope('blog.customer.test', scope)).toBe(true);
    expect(nameInScope('_dmarc.blog.customer.test', scope)).toBe(true);
    expect(nameInScope('customer.test', scope)).toBe(false);
    expect(nameInScope('x.shop.customer.test', { ...scope, scopeHost: 'customer.test' })).toBe(false);
    expect(nameInScope('other.test', { ...scope, scope: 'zone' })).toBe(false);
  });

  it('the record version changes with every visible field', () => {
    const base = { id: 'a'.repeat(32), type: 'TXT', name: 'x.customer.test', content: 'y', ttl: 1, modified_on: '2026-01-01' };
    expect(recordVersion(base)).toBe(recordVersion({ ...base }));
    expect(recordVersion(base)).not.toBe(recordVersion({ ...base, content: 'z' }));
    expect(recordVersion(base)).not.toBe(recordVersion({ ...base, modified_on: '2026-01-02' }));
  });
});

describe('quota and Cloudflare errors', () => {
  it('derives Cloudflare’s published quotas', () => {
    expect(derivedSiteDnsQuota('free', '2024-09-01T00:00:00Z')).toBe(200);
    expect(derivedSiteDnsQuota('free', '2024-08-31T23:59:59Z')).toBe(1000);
    expect(derivedSiteDnsQuota('pro', null)).toBe(3500);
    expect(derivedSiteDnsQuota('business', null)).toBe(3500);
    expect(derivedSiteDnsQuota('enterprise', null)).toBeNull();
    expect([siteDnsQuotaLevel(159, 200), siteDnsQuotaLevel(160, 200), siteDnsQuotaLevel(190, 200), siteDnsQuotaLevel(200, 200)]).toEqual(['ok', 'warning', 'critical', 'full']);
  });

  it('maps Cloudflare codes to stable refusals without its message', () => {
    const mapped = (status: number, codes: number[]) => code(() => mapCloudflareDnsError(new ProviderError('Cloudflare', status, codes)))?.code;
    expect(mapped(429, [971])).toBe('dns_provider_rate_limited');
    expect(mapped(403, [10000])).toBe('dns_access_not_granted');
    expect(mapped(400, [81053])).toBe('dns_record_conflict');
    expect(mapped(400, [81058])).toBe('dns_record_duplicate');
    expect(mapped(400, [81045])).toBe('dns_quota_exceeded');
    expect(mapped(404, [81044])).toBe('dns_record_not_found');
    expect(mapped(400, [9005])).toBe('dns_record_invalid');
  });
});
