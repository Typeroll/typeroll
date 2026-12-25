// Typeroll's Configuration Rule for compressed HTML. Cloudflare is a synthetic,
// stateful double of the zone's http_config_settings entrypoint.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { connectionPath, sealCredentials } from '../../lib/publishing/connections';
import { ProviderError } from '../../lib/publishing/providers.mjs';
import {
  TRANSPORT_RULE_DESCRIPTION, ensureTransportCompressionRule, journaledTransportProvider, legacyTransportRuleRef, pagesDevCompression, prepareTransportCompression, compressionPermissionWarning, transferredBytes, observeTransportCompression, withCompressionObservation, recheckTransportCompression, compressionTargets, observePublicationCompression,
  transportCompressionHosts, transportRuleExpression, transportRuleRef,
} from '../../lib/publishing/transport-compression';
import { ConnectionError } from '../../lib/publishing/connections';
import { createHash } from 'node:crypto';
import { CLOUDFLARE_ONBOARDING_OPTIONAL_SCOPES, CLOUDFLARE_TRANSPORT_SCOPES, enabledCloudflareOptionalScopes } from '../../lib/publishing/cloudflare-config';
import { cloudflarePermissionReport } from '../../lib/publishing/cloudflare-capabilities';

const dns = vi.hoisted(() => ({ provider: vi.fn(), groupId: 'default' }));
vi.mock('../../lib/publishing/hosting-dns', () => ({ hostingDns: async () => ({ provider: dns.provider, accountId: 'a'.repeat(32), groupId: dns.groupId }) }));

const ZONE = 'zone1';
const ENTRYPOINT = `/zones/${ZONE}/rulesets/phases/http_config_settings/entrypoint`;
const REF = transportRuleRef('org', 'site');
const OWN = { ref: REF, description: TRANSPORT_RULE_DESCRIPTION, expression: '(http.host in {"www.example.com"})', action: 'set_config', action_parameters: { response_body_buffering: 'none' }, enabled: true };
const FOREIGN = [
  { id: 'f1', ref: 'customer_rocket', expression: 'true', action: 'set_config', action_parameters: { rocket_loader: true }, enabled: true },
  { id: 'f2', ref: 'customer_ssl', expression: '(http.host eq "shop.example.com")', action: 'set_config', action_parameters: { ssl: 'strict' }, enabled: true },
];

/** A zone whose entrypoint holds `rules` (or none). `readBack` may alter what a read after a write returns. */
function zone(rules: any[] | null, options: { deny?: boolean; failWrites?: number; readBack?: (rules: any[]) => any[] } = {}) {
  let ruleset = rules ? { id: 'rs1', phase: 'http_config_settings', rules: structuredClone(rules) } : null;
  let written = false, next = 1;
  const writes: Array<{ method: string; route: string; body: any }> = [];
  const client = vi.fn(async (route: string, request: { method?: string; body?: any; missing?: boolean; rule?: any } = {}) => {
    if (options.deny) throw new ProviderError('Cloudflare', 403, [10000]);
    if (!request.method) {
      if (route !== ENTRYPOINT) throw new Error(`unexpected ${route}`);
      if (!ruleset) { if (request.missing) return null; throw new ProviderError('Cloudflare', 404, [10003]); }
      const copy = structuredClone(ruleset);
      return written && options.readBack ? { ...copy, rules: options.readBack(copy.rules) } : copy;
    }
    if (options.failWrites) throw new ProviderError('Cloudflare', options.failWrites, []);
    writes.push({ method: request.method, route, body: structuredClone(request.body) }); written = true;
    if (request.method === 'POST' && route === `/zones/${ZONE}/rulesets`) {
      ruleset = { id: 'rs-new', phase: request.body.phase, rules: request.body.rules.map((rule: any) => ({ ...rule, id: `r${next++}` })) };
    } else if (request.method === 'POST' && route === `/zones/${ZONE}/rulesets/rs1/rules`) {
      ruleset!.rules.push({ ...request.body, id: `r${next++}` });
    } else if (request.method === 'PATCH') {
      const id = route.split('/').pop();
      // Cloudflare refuses a PATCH that changes the rule's ref.
      if (ruleset!.rules.some(rule => rule.id === id && rule.ref && rule.ref !== request.body?.ref)) throw new ProviderError('Cloudflare', 400, [20021], { operation: 'PATCH /zones/:id/rulesets/:id/rules/:id' });
      ruleset!.rules = ruleset!.rules.map(rule => rule.id === id ? { ...request.body, id } : rule);
    } else if (request.method === 'DELETE') {
      if (request.body !== undefined) throw new Error('a DELETE sends no body');
      const id = route.split('/').pop();
      ruleset!.rules = ruleset!.rules.filter(rule => rule.id !== id);
    } else throw new Error(`unexpected write ${route}`);
    return ruleset;
  });
  return { client, writes, current: () => ruleset };
}
const input = { zoneId: ZONE, orgId: 'org', siteId: 'site', hosts: ['www.example.com'] };

describe('ensureTransportCompressionRule', () => {
  it('creates the phase entrypoint with only Typeroll’s rule and returns the read-back proof', async () => {
    const cf = zone(null);
    const result = await ensureTransportCompressionRule(cf.client, input);
    expect(cf.writes).toEqual([{ method: 'POST', route: `/zones/${ZONE}/rulesets`, body: { name: 'Typeroll configuration', kind: 'zone', phase: 'http_config_settings', rules: [OWN] } }]);
    expect(result).toEqual({ reason: null, proof: { zone_id: ZONE, ruleset_id: 'rs-new', rule_id: 'r1', ref: REF, expression: OWN.expression, hosts: ['www.example.com'], verified_at: expect.any(String) } });
    expect(REF).toMatch(/^typeroll_compression_[a-f0-9]{16}$/);
  });

  it('appends to an existing entrypoint and leaves foreign rules exactly as they were', async () => {
    const cf = zone(FOREIGN);
    const result = await ensureTransportCompressionRule(cf.client, input);
    expect(cf.writes).toEqual([{ method: 'POST', route: `/zones/${ZONE}/rulesets/rs1/rules`, body: OWN }]);
    expect(cf.current()!.rules.slice(0, 2)).toEqual(FOREIGN);
    expect(result.proof).toMatchObject({ ruleset_id: 'rs1', rule_id: 'r1' });
  });

  it('updates only its own rule when its hosts or settings differ, and writes nothing when it matches', async () => {
    const cf = zone([FOREIGN[0], { ...OWN, id: 'own', expression: '(http.host in {"old.example.com"})', action_parameters: { response_body_buffering: 'standard' } }, FOREIGN[1]]);
    const result = await ensureTransportCompressionRule(cf.client, { ...input, hosts: ['www.example.com', 'b.example.com', 'www.example.com'] });
    expect(cf.writes).toEqual([{ method: 'PATCH', route: `/zones/${ZONE}/rulesets/rs1/rules/own`,
      body: { ...OWN, expression: '(http.host in {"b.example.com" "www.example.com"})' } }]);
    expect(cf.current()!.rules.map(rule => rule.id)).toEqual(['f1', 'own', 'f2']);
    expect(result.proof).toMatchObject({ rule_id: 'own', hosts: ['b.example.com', 'www.example.com'] });
    const same = zone([...FOREIGN, { ...OWN, id: 'own' }]);
    expect((await ensureTransportCompressionRule(same.client, input)).proof).toMatchObject({ rule_id: 'own' });
    expect(same.writes).toEqual([]);
  });

  it('refuses two rules with its ref, without writing', async () => {
    const cf = zone([{ ...OWN, id: 'a' }, { ...OWN, id: 'b' }]);
    expect(await ensureTransportCompressionRule(cf.client, input)).toEqual({ proof: null, reason: 'duplicate_rule' });
    expect(cf.writes).toEqual([]);
  });

  it('refuses when another enabled rule sets response body buffering, without writing', async () => {
    const cf = zone([{ id: 'c', ref: 'customer', expression: 'true', action: 'set_config', action_parameters: { response_body_buffering: 'standard' }, enabled: true }]);
    expect(await ensureTransportCompressionRule(cf.client, input)).toEqual({ proof: null, reason: 'conflicting_rule' });
    expect(cf.writes).toEqual([]);
    // A disabled one does not apply.
    const disabled = zone([{ id: 'c', ref: 'customer', expression: 'true', action: 'set_config', action_parameters: { response_body_buffering: 'standard' }, enabled: false }]);
    expect((await ensureTransportCompressionRule(disabled.client, input)).proof).not.toBeNull();
  });

  it('reports permission_required on 401/403 and unavailable on other provider errors', async () => {
    expect(await ensureTransportCompressionRule(zone(null, { deny: true }).client, input)).toEqual({ proof: null, reason: 'permission_required' });
    expect(await ensureTransportCompressionRule(zone(null, { failWrites: 403 }).client, input)).toEqual({ proof: null, reason: 'permission_required' });
    expect(await ensureTransportCompressionRule(zone(null, { failWrites: 500 }).client, input)).toEqual({ proof: null, reason: 'provider_error', provider: { status: 500, codes: [], operation: null } });
    expect(await ensureTransportCompressionRule(async () => { throw new Error('offline'); }, input)).toEqual({ proof: null, reason: 'provider_error' });
  });

  it('refuses a read-back that does not match exactly', async () => {
    for (const change of [
      (rules: any[]) => rules.map(rule => rule.ref === REF ? { ...rule, action_parameters: { response_body_buffering: 'none', rocket_loader: false } } : rule),
      (rules: any[]) => rules.map(rule => rule.ref === REF ? { ...rule, expression: '(http.host in {"other.example.com"})' } : rule),
      (rules: any[]) => rules.map(rule => rule.ref === REF ? { ...rule, enabled: false } : rule),
      (rules: any[]) => rules.filter(rule => rule.ref !== REF),
    ]) {
      expect(await ensureTransportCompressionRule(zone(FOREIGN, { readBack: change }).client, input)).toEqual({ proof: null, reason: 'read_back_mismatch' });
    }
    const doubled = zone(FOREIGN, { readBack: rules => [...rules, { ...rules.at(-1), id: 'copy' }] });
    expect(await ensureTransportCompressionRule(doubled.client, input)).toEqual({ proof: null, reason: 'duplicate_rule' });
  });

  it('accepts only plain lowercase hostnames and never pages.dev', async () => {
    expect(transportCompressionHosts(['b.example.com', 'a.example.com', 'b.example.com'])).toEqual(['a.example.com', 'b.example.com']);
    for (const host of ['WWW.example.com', 'https://a.example.com', 'a.example.com/x', '*.example.com', 'site.pages.dev', 'localhost', 'a.example.com:443', '']) {
      expect(transportCompressionHosts([host])).toBeNull();
    }
    expect(transportCompressionHosts([])).toBeNull();
    expect(transportRuleExpression(['a.example.com', 'b.example.com'])).toBe('(http.host in {"a.example.com" "b.example.com"})');
    const cf = zone(null);
    expect(await ensureTransportCompressionRule(cf.client, { ...input, hosts: ['x.pages.dev'] })).toEqual({ proof: null, reason: 'invalid_hosts' });
    expect(cf.client).not.toHaveBeenCalled();
  });
});

describe('rule ownership across Organizations', () => {
  beforeEach(async () => { makeTmpFixtures(); await resetDatastore(); });
  const LEGACY = legacyTransportRuleRef('site');
  const JOB = 'organizations/org/sites/site/deploys/job';
  const journaled = (client: any, beforeWrite?: () => Promise<void>, siteId = 'site', previousHosts?: string[]) =>
    journaledTransportProvider(client, { jobPath: JOB, zoneId: ZONE, orgId: 'org', siteId, publicationHost: 'www.example.com', previousHosts, beforeWrite });

  it('derives the ref from the Organization and the Site', () => {
    expect(REF).toBe(`typeroll_compression_${createHash('sha256').update('org\0site').digest('hex').slice(0, 16)}`);
    expect(transportRuleRef('other-org', 'site')).not.toBe(REF);
    expect(transportRuleRef('other-org', 'site')).toMatch(/^typeroll_compression_[a-f0-9]{16}$/);
    expect(LEGACY).toBe(`typeroll_compression_${createHash('sha256').update('site').digest('hex').slice(0, 16)}`);
    expect(LEGACY).not.toBe(REF);
  });

  it('replaces its own Site-only ref rule: writes the current rule, then deletes the old one, both journaled', async () => {
    const legacy = { ...OWN, id: 'legacy', ref: LEGACY };
    const cf = zone([FOREIGN[0], legacy, FOREIGN[1]]);
    const result = await ensureTransportCompressionRule(journaled(cf.client), input);
    expect(cf.writes).toEqual([{ method: 'POST', route: `/zones/${ZONE}/rulesets/rs1/rules`, body: OWN }, { method: 'DELETE', route: `/zones/${ZONE}/rulesets/rs1/rules/legacy`, body: undefined }]);
    expect(cf.current()!.rules.map(rule => [rule.id, rule.ref])).toEqual([['f1', 'customer_rocket'], ['f2', 'customer_ssl'], ['r1', REF]]);
    expect(result.proof).toMatchObject({ rule_id: 'r1', ref: REF });
    const journal = await getStore().listDocs<any>(`${JOB}/transport_compression_writes`);
    expect(journal).toHaveLength(2);
    expect(journal).toEqual(expect.arrayContaining([expect.objectContaining({ state: 'submitted', method: 'POST', rule: OWN }),
      expect.objectContaining({ state: 'submitted', method: 'DELETE', route: `/zones/${ZONE}/rulesets/rs1/rules/legacy`, rule: legacy })]));
  });

  it('never PATCHes a Site-only ref rule to the current ref, which Cloudflare refuses', async () => {
    const cf = zone([{ ...OWN, id: 'legacy', ref: LEGACY }]);
    await expect(cf.client(`/zones/${ZONE}/rulesets/rs1/rules/legacy`, { method: 'PATCH', body: OWN })).rejects.toMatchObject({ status: 400, codes: [20021] });
    cf.writes.length = 0;
    const result = await ensureTransportCompressionRule(cf.client, input);
    expect(cf.writes.map(write => write.method)).toEqual(['POST', 'DELETE']);
    expect(result.proof).toMatchObject({ ref: REF });
  });

  it('replaces a Site-only ref rule that still names the previously frozen hosts', async () => {
    const cf = zone([{ ...OWN, id: 'legacy', ref: LEGACY, expression: '(http.host in {"old.example.com"})' }]);
    const result = await ensureTransportCompressionRule(journaled(cf.client, undefined, 'site', ['old.example.com']), { ...input, previousHosts: ['old.example.com'] });
    expect(cf.writes).toEqual([{ method: 'POST', route: `/zones/${ZONE}/rulesets/rs1/rules`, body: OWN }, { method: 'DELETE', route: `/zones/${ZONE}/rulesets/rs1/rules/legacy`, body: undefined }]);
    expect(result.proof).toMatchObject({ rule_id: 'r1', ref: REF, hosts: ['www.example.com'] });
    expect(cf.current()!.rules.map(rule => rule.id)).toEqual(['r1']);
  });

  it('deletes an old rule left behind by an earlier move that did not finish', async () => {
    const cf = zone([{ ...OWN, id: 'legacy', ref: LEGACY }, { ...OWN, id: 'own' }]);
    const result = await ensureTransportCompressionRule(journaled(cf.client), input);
    expect(cf.writes).toEqual([{ method: 'DELETE', route: `/zones/${ZONE}/rulesets/rs1/rules/legacy`, body: undefined }]);
    expect(result.proof).toMatchObject({ rule_id: 'own' });
  });

  it('still verifies the current rule when deleting the old one fails, and reports what Cloudflare answered', async () => {
    const cf = zone([{ ...OWN, id: 'legacy', ref: LEGACY }]);
    const client = vi.fn(async (route: string, request: any = {}) => {
      if (request.method === 'DELETE') throw new ProviderError('Cloudflare', 400, [20022], { operation: 'DELETE /zones/:id/rulesets/:id/rules/:id' });
      return cf.client(route, request);
    });
    expect(await ensureTransportCompressionRule(client, input)).toEqual({ proof: null, reason: 'provider_error',
      provider: { status: 400, codes: [20022], operation: 'DELETE /zones/:id/rulesets/:id/rules/:id' } });
    // The current rule was written; the next publication deletes the old one and verifies.
    expect((await ensureTransportCompressionRule(cf.client, input)).proof).toMatchObject({ ref: REF });
    expect(cf.current()!.rules.map(rule => rule.ref)).toEqual([REF]);
  });

  it('never modifies a Site-only ref rule for other hosts: another Organization’s Site may have the same id', async () => {
    const theirs = { ...OWN, id: 'theirs', ref: LEGACY, expression: '(http.host in {"shop.other-org.com"})' };
    const cf = zone([theirs]);
    const result = await ensureTransportCompressionRule(journaled(cf.client), { ...input, previousHosts: ['old.example.com'] });
    expect(cf.writes).toEqual([{ method: 'POST', route: `/zones/${ZONE}/rulesets/rs1/rules`, body: OWN }]);
    expect(cf.current()!.rules[0]).toEqual(theirs);
    expect(result.proof).toMatchObject({ rule_id: 'r1', ref: REF });
    // Another Organization's own rule (its current ref) for the same Site id is just as foreign.
    const other = { ...OWN, id: 'other', ref: transportRuleRef('other-org', 'site'), expression: '(http.host in {"shop.other-org.com"})' };
    const shared = zone([other]);
    expect((await ensureTransportCompressionRule(shared.client, input)).proof).toMatchObject({ rule_id: 'r1' });
    expect(shared.current()!.rules[0]).toEqual(other);
  });

  it('accepts another enabled rule that also sets response body buffering to none', async () => {
    const agreeing = { id: 'c', ref: 'customer', expression: 'true', action: 'set_config', action_parameters: { response_body_buffering: 'none' }, enabled: true };
    const cf = zone([agreeing]);
    const result = await ensureTransportCompressionRule(cf.client, input);
    expect(result.proof).toMatchObject({ rule_id: 'r1' });
    expect(cf.writes).toEqual([{ method: 'POST', route: `/zones/${ZONE}/rulesets/rs1/rules`, body: OWN }]);
    expect(cf.current()!.rules[0]).toEqual(agreeing);
  });
});

describe('lease and write-scope errors', () => {
  beforeEach(async () => { makeTmpFixtures(); await resetDatastore(); });
  const JOB = 'organizations/org/sites/site/deploys/job';

  it('rethrows a lost lease instead of reporting it, and writes nothing', async () => {
    for (const lost of [new ConnectionError('Publication ownership changed.', 409, 'publication_lease_lost'), new Error('lease check failed')]) {
      const cf = zone(FOREIGN);
      const writer = journaledTransportProvider(cf.client, { jobPath: JOB, zoneId: ZONE, orgId: 'org', siteId: 'site', publicationHost: 'www.example.com', beforeWrite: async () => { throw lost; } });
      await expect(ensureTransportCompressionRule(writer, input)).rejects.toBe(lost);
      expect(cf.writes).toEqual([]);
    }
    expect(await getStore().listDocs(`${JOB}/transport_compression_writes`)).toEqual([]);
  });

  it('rethrows a write outside the Site’s own rule', async () => {
    const cf = zone(FOREIGN);
    const writer = journaledTransportProvider(cf.client, { jobPath: JOB, zoneId: ZONE, orgId: 'org', siteId: 'another-site', publicationHost: 'www.example.com' });
    await expect(ensureTransportCompressionRule(writer, input)).rejects.toMatchObject({ code: 'transport_rule_write_mismatch' });
    expect(cf.writes).toEqual([]);
  });
});

describe('journaledTransportProvider', () => {
  beforeEach(async () => { makeTmpFixtures(); await resetDatastore(); });

  it('journals its own rule writes after the lease check and refuses any other write', async () => {
    const cf = zone(FOREIGN);
    const lease = vi.fn(async () => {});
    const writer = journaledTransportProvider(cf.client, { jobPath: 'organizations/org/sites/site/deploys/job', zoneId: ZONE, orgId: 'org', siteId: 'site', publicationHost: 'www.example.com', beforeWrite: lease });
    await ensureTransportCompressionRule(writer, input);
    expect(lease).toHaveBeenCalledTimes(1);
    const journal = await getStore().listDocs<any>('organizations/org/sites/site/deploys/job/transport_compression_writes');
    expect(journal).toEqual([expect.objectContaining({ state: 'submitted', method: 'POST', zone_id: ZONE, hostname: 'www.example.com', rule: OWN })]);
    await expect(writer(`/zones/${ZONE}/rulesets/rs1/rules/f1`, { method: 'PATCH', body: FOREIGN[0] })).rejects.toMatchObject({ code: 'transport_rule_write_mismatch' });
    await expect(writer(`/zones/${ZONE}/rulesets/rs1/rules/f1`, { method: 'DELETE' })).rejects.toMatchObject({ code: 'transport_rule_write_mismatch' });
    // A delete passes only for the Site's Core 0.3.79 rule for its own hosts, named by its id.
    const legacy = { ...OWN, id: 'old', ref: legacyTransportRuleRef('site') };
    await expect(writer(`/zones/${ZONE}/rulesets/rs1/rules/f1`, { method: 'DELETE', rule: legacy })).rejects.toMatchObject({ code: 'transport_rule_write_mismatch' });
    await expect(writer(`/zones/${ZONE}/rulesets/rs1/rules/old`, { method: 'DELETE', rule: { ...legacy, expression: '(http.host in {"shop.other-org.com"})' } })).rejects.toMatchObject({ code: 'transport_rule_write_mismatch' });
    await expect(writer(`/zones/${ZONE}/rulesets/rs1/rules/old`, { method: 'DELETE', rule: { ...legacy, ref: transportRuleRef('other-org', 'site') } })).rejects.toMatchObject({ code: 'transport_rule_write_mismatch' });
    await expect(writer(`/zones/${ZONE}/rulesets/rs1/rules/old`, { method: 'DELETE', rule: { ...OWN, id: 'old' } })).rejects.toMatchObject({ code: 'transport_rule_write_mismatch' });
    await expect(writer(`/zones/${ZONE}/rulesets/rs1/rules/old`, { method: 'DELETE', body: legacy })).rejects.toMatchObject({ code: 'transport_rule_write_mismatch' });
    await expect(writer(`/zones/other/rulesets`, { method: 'POST', body: { rules: [OWN] } })).rejects.toMatchObject({ code: 'transport_rule_write_mismatch' });
  });
});

describe('prepareTransportCompression', () => {
  const ORG = 'org';
  const BASE = 'account-settings.read page.read page.write workers-r2.read workers-r2.write offline_access zone.read dns.read dns.write';
  const ctx = { orgId: ORG, siteId: 'site', groupId: 'default', versionId: 'main', host: 'www.example.com', fallbackHost: 'site.sites.example.net',
    activeHost: 'www.example.com', preparingDomain: false, dnsMode: 'automatic' as const, dryRun: false, jobPath: 'organizations/org/sites/site/deploys/job' };
  beforeEach(async () => {
    makeTmpFixtures(); await resetDatastore(); dns.provider.mockReset(); dns.groupId = 'default';
    vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
    vi.stubEnv('PORTAL_PUBLIC_URL', 'http://localhost');
  });
  afterEach(() => { vi.unstubAllEnvs(); });
  async function connect(scope: string) {
    await getStore().setDoc(connectionPath(ORG, 'cloudflare'), {
      status: 'connected', revision: 'rev', auth_method: 'oauth', cloudflare: { account_id: 'a'.repeat(32), account_name: 'Synthetic', bucket: '', endpoint: '' },
      encrypted_credentials: sealCredentials(ORG, 'cloudflare', { oauth: { access_token: 'synthetic', refresh_token: 'synthetic', expires_at: Date.now() + 3_600_000, scope } }),
    });
  }
  /** `records`: the zone's DNS answer for any name; by default the queried host has Typeroll's proxied CNAME to Pages. */
  function zoneProvider(rules: any[] | null, records?: any[] | Error) {
    const cf = zone(rules);
    const proxied = (route: string) => [{ id: 'own', type: 'CNAME', name: new URL(`https://api.invalid${route}`).searchParams.get('name'), content: 'project.pages.dev', proxied: true }];
    dns.provider.mockImplementation(async (route: string, options?: any) => {
      if (route.startsWith('/zones?')) return [{ id: ZONE, name: 'example.com', status: 'active', account: { id: 'a'.repeat(32) } }].filter(() => route.includes('name=example.com&'));
      if (route.startsWith(`/zones/${ZONE}/dns_records?`) && !options?.method) { if (records instanceof Error) throw records; return structuredClone(records ?? proxied(route)); }
      return cf.client(route, options);
    });
    return cf;
  }

  it('ensures the rule and freezes the hosts when the connection grants Config Settings', async () => {
    await connect(`${BASE} config-settings.read config-settings.write`);
    const cf = zoneProvider(null);
    const result = await prepareTransportCompression(ctx);
    expect(result.frozen).toEqual({ hosts: ['www.example.com'], zone_id: ZONE, rule_ref: REF });
    expect(result.frozen).not.toHaveProperty('verified_at');
    expect(result.report).toMatchObject({ state: 'enabled', code: 'rule_verified', hosts: ['www.example.com'], zone_id: ZONE, rule_ref: REF });
    expect(cf.writes).toHaveLength(1);
  });

  // The rule acts on proxied traffic only. The website host may be an apex, a www name or any other subdomain,
  // also one several levels below the zone; nothing here assumes a www name or an apex and www pair.
  const HOSTS = ['example.com', 'www.example.com', 'blog.example.com', 'docs.eu.example.com'];
  const liveOn = (host: string) => ({ ...ctx, host, activeHost: host });
  const pagesRecord = (host: string, proxied: boolean) => [{ id: 'own', type: 'CNAME', name: host, content: 'project.pages.dev', proxied }];

  it.each(HOSTS)('reports rule_verified for %s only after reading its record as proxied', async host => {
    await connect(`${BASE} config-settings.read config-settings.write`);
    zoneProvider(null, pagesRecord(host, true));
    const result = await prepareTransportCompression(liveOn(host));
    expect(result.frozen).toEqual({ hosts: [host], zone_id: ZONE, rule_ref: REF });
    expect(result.report).toMatchObject({ state: 'enabled', code: 'rule_verified', proxied: true, hosts: [host] });
    expect(result.report.next_step).toBeUndefined();
    expect(dns.provider.mock.calls.filter(([route]) => route.startsWith(`/zones/${ZONE}/dns_records?name=${host}&`))).toHaveLength(1);
  });

  it.each(HOSTS)('says the rule does not act on %s while its record is DNS only, and still publishes it compressed', async host => {
    await connect(`${BASE} config-settings.read config-settings.write`);
    const cf = zoneProvider(null, pagesRecord(host, false));
    const result = await prepareTransportCompression(liveOn(host));
    // What is published does not change: the rule is in place and no zone feature acts on a DNS-only host.
    expect(result.frozen).toEqual({ hosts: [host], zone_id: ZONE, rule_ref: REF });
    expect(result.report).toMatchObject({ state: 'enabled', code: 'host_not_proxied', proxied: false, hosts: [host], zone_id: ZONE, rule_ref: REF,
      records: [{ type: 'CNAME', content: 'project.pages.dev', proxied: false }] });
    expect(result.report.code).not.toBe('rule_verified');
    expect(result.report.message).toContain(`does not act on ${host} now`);
    expect(result.report.message).toContain('DNS only');
    expect(result.report.next_step).toContain(host);
    // Only the DNS records were read; the record itself is never changed.
    expect(cf.writes.every(write => write.route.includes('/rulesets'))).toBe(true);
    expect(dns.provider.mock.calls.some(([route, options]) => options?.method && route.includes('/dns_records'))).toBe(false);
    // A DNS-only record is a working choice: the report says what it means, and no warning line is made of it.
    expect(compressionPermissionWarning(result.report)).toBeNull();
    expect(result.report.next_step).toMatch(/^No action is required\./);
    expect(result.report.next_step).toContain('is optional');
    // No www name is brought up for a host that has none.
    if (!host.startsWith('www.')) expect(`${result.report.message} ${result.report.next_step}`).not.toContain('www.');
  });

  it('gives a host at any depth the same step, without a claim about certificates', async () => {
    await connect(`${BASE} config-settings.read config-settings.write`);
    zoneProvider(null, pagesRecord('blog.example.com', false));
    const first = (await prepareTransportCompression(liveOn('blog.example.com'))).report.next_step!;
    zoneProvider(null, pagesRecord('docs.eu.example.com', false));
    const deep = (await prepareTransportCompression(liveOn('docs.eu.example.com'))).report.next_step!;
    expect(deep).toBe(first.replaceAll('blog.example.com', 'docs.eu.example.com'));
    expect(`${first} ${deep}`).not.toMatch(/certificate|Universal SSL|Total TLS/i);
  });

  it('claims neither proxied nor DNS only when the record cannot be read, and changes nothing about the publication', async () => {
    await connect(`${BASE} config-settings.read config-settings.write`);
    // Unreadable, no record at all, and a name with a record of its own that is no address: a wildcard does not answer that name.
    for (const records of [new ProviderError('Cloudflare', 500, []), [], [{ id: 't', type: 'TXT', name: 'blog.example.com', content: 'v=spf1 -all' }, { id: 'w', type: 'CNAME', name: '*.example.com', content: 'project.pages.dev', proxied: false }]]) {
      zoneProvider(null, records);
      const result = await prepareTransportCompression(liveOn('blog.example.com'));
      expect(result.frozen).toEqual({ hosts: ['blog.example.com'], zone_id: ZONE, rule_ref: REF });
      expect(result.report).toMatchObject({ state: 'enabled', code: 'proxy_unverified', proxied: null });
      expect(result.report.message).toContain('could not confirm');
    }
  });

  it.each([
    ['blog.example.com', '*.example.com', true, 'rule_verified'],
    ['blog.example.com', '*.example.com', false, 'host_not_proxied'],
    // The closest wildcard answers a deeper host, and one further up answers it when there is no closer one.
    ['docs.eu.example.com', '*.eu.example.com', true, 'rule_verified'],
    ['docs.eu.example.com', '*.example.com', false, 'host_not_proxied'],
  ])('reads the wildcard record that answers %s (%s, proxied %s)', async (host, name, proxied, code) => {
    await connect(`${BASE} config-settings.read config-settings.write`);
    zoneProvider(null, [{ id: 'w', type: 'CNAME', name, content: 'project.pages.dev', proxied }]);
    const result = await prepareTransportCompression(liveOn(host));
    expect(result.report).toMatchObject({ state: 'enabled', code, proxied });
    if (!proxied) expect(result.report.message).toContain('DNS only');
    expect(dns.provider.mock.calls.some(([route, options]) => options?.method && route.includes('/dns_records'))).toBe(false);
  });

  it('counts a host as DNS only when any of its address records is', async () => {
    await connect(`${BASE} config-settings.read config-settings.write`);
    zoneProvider(null, [{ id: 'a', type: 'A', name: 'blog.example.com', content: '192.0.2.1', proxied: true }, { id: 'b', type: 'AAAA', name: 'blog.example.com', content: '2001:db8::1', proxied: false },
      { id: 't', type: 'TXT', name: 'blog.example.com', content: 'v=spf1 -all' }]);
    expect((await prepareTransportCompression(liveOn('blog.example.com'))).report).toMatchObject({ code: 'host_not_proxied', proxied: false,
      records: [{ type: 'A', proxied: true }, { type: 'AAAA', proxied: false }] });
  });

  it.each(HOSTS)('says nothing about the proxy for %s with DNS managed outside Typeroll, and reads no record', async host => {
    await connect(`${BASE} config-settings.read config-settings.write`);
    zoneProvider(null, pagesRecord(host, false));
    const result = await prepareTransportCompression({ ...liveOn(host), dnsMode: 'external' });
    expect(result).toMatchObject({ frozen: null, report: { state: 'not_applicable', code: 'external_dns' } });
    expect(result.report).not.toHaveProperty('proxied');
    expect(result.report.next_step).toBeUndefined();
    // Neutral: it says the zone's features cannot be seen there, not that the record should be proxied.
    expect(result.report.message).not.toMatch(/orange cloud|Turn on|DNS only|expects/);
    if (!host.startsWith('www.')) expect(result.report.message).not.toContain('www.');
    expect(dns.provider).not.toHaveBeenCalled();
  });

  it('asks for the permission without calling Cloudflare when no connection grants it', async () => {
    vi.stubEnv('TYPEROLL_PUBLISH_CLOUDFLARE_OPTIONAL_SCOPES', 'config-settings.read config-settings.write');
    await connect(BASE);
    const result = await prepareTransportCompression(ctx);
    expect(result.frozen).toBeNull();
    expect(result.report).toMatchObject({ state: 'permission_required', code: 'permission_required' });
    expect(result.report.next_step).toContain('Approve update');
    expect(result.report.action).toBe('approve_update');
    vi.stubEnv('TYPEROLL_PUBLISH_CLOUDFLARE_OPTIONAL_SCOPES', '');
    expect((await prepareTransportCompression(ctx)).report).toMatchObject({ state: 'permission_required', action: null });
    expect(dns.provider).not.toHaveBeenCalled();
  });

  it('keeps no-transform for an API token that Cloudflare refuses', async () => {
    await getStore().setDoc(connectionPath(ORG, 'cloudflare'), { status: 'connected', revision: 'r', auth_method: 'api_token',
      cloudflare: { account_id: 'a'.repeat(32), account_name: 'Synthetic', bucket: '', endpoint: '' }, encrypted_credentials: sealCredentials(ORG, 'cloudflare', { api_token: 't' }) });
    const cf = zone(null, { deny: true });
    dns.provider.mockImplementation(async (route: string, options?: any) => route.startsWith('/zones?')
      ? [{ id: ZONE, name: 'example.com', status: 'active', account: { id: 'a'.repeat(32) } }].filter(() => route.includes('name=example.com&')) : cf.client(route, options));
    const result = await prepareTransportCompression(ctx);
    expect(result).toMatchObject({ frozen: null, report: { state: 'permission_required', zone_id: ZONE } });
  });

  it('rethrows a lost lease from the rule write instead of recording a report', async () => {
    await connect(`${BASE} config-settings.read config-settings.write`);
    const cf = zoneProvider(null);
    const lost = new ConnectionError('Publication ownership changed.', 409, 'publication_lease_lost');
    await expect(prepareTransportCompression({ ...ctx, beforeWrite: async () => { throw lost; } })).rejects.toBe(lost);
    expect(cf.writes).toEqual([]);
  });

  it('compresses the temporary address while the Site has no website host of its own', async () => {
    await connect(`${BASE} config-settings.read config-settings.write`);
    zoneProvider(null);
    const result = await prepareTransportCompression({ ...ctx, host: 'site.example.com', fallbackHost: 'site.example.com', activeHost: null });
    expect(result.frozen).toEqual({ hosts: ['site.example.com'], zone_id: ZONE, rule_ref: REF });
    expect(result.report).toMatchObject({ state: 'enabled', code: 'rule_verified', hosts: ['site.example.com'] });
    // A temporary address that is being replaced by a website host keeps no-transform until that host is live.
    expect(await prepareTransportCompression({ ...ctx, host: 'site.example.com', fallbackHost: 'site.example.com', activeHost: null, preparingDomain: true }))
      .toMatchObject({ frozen: null, report: { code: 'domain_not_active' } });
  });

  describe('ahead of a domain switch with automatic DNS', () => {
    const preparing = { ...ctx, activeHost: 'site.sites.example.net', preparingDomain: true };

    it('verifies the rule for the future host while its record is DNS only, so the switched publication drops no-transform', async () => {
      await connect(`${BASE} config-settings.read config-settings.write`);
      const cf = zoneProvider(FOREIGN, [{ id: 'a', type: 'A', name: 'www.example.com', content: '192.0.2.10', proxied: false }]);
      const result = await prepareTransportCompression(preparing);
      expect(result.frozen).toEqual({ hosts: ['www.example.com'], zone_id: ZONE, rule_ref: REF });
      expect(result.report).toMatchObject({ state: 'enabled', code: 'rule_verified', hosts: ['www.example.com'] });
      // The host is not live yet: its record is not judged, so the report says nothing about the proxy.
      expect(result.report).not.toHaveProperty('proxied');
      // The switch makes the record proxied; before it, the report makes no statement about the proxy.
      expect(result.report).not.toHaveProperty('proxied');
      // The rule names only the future host; foreign rules stay exactly as they were.
      expect(cf.writes).toEqual([{ method: 'POST', route: `/zones/${ZONE}/rulesets/rs1/rules`, body: OWN }]);
      expect(cf.current()!.rules.slice(0, 2)).toEqual(FOREIGN);
      // A host with no record yet, or already the proxied CNAME to Pages, is the same.
      zoneProvider(null, [{ id: 'c', type: 'CNAME', name: 'www.example.com', content: 'project.pages.dev', proxied: true }]);
      expect((await prepareTransportCompression(preparing)).report).toMatchObject({ state: 'enabled' });
      zoneProvider(null, []);
      expect((await prepareTransportCompression(preparing)).report).toMatchObject({ state: 'enabled' });
    });

    it('waits for the switch while Cloudflare proxies the host to another origin', async () => {
      await connect(`${BASE} config-settings.read config-settings.write`);
      for (const record of [{ type: 'A', content: '192.0.2.10' }, { type: 'CNAME', content: 'old-host.example.net' }]) {
        const cf = zoneProvider(null, [{ id: 'r', name: 'www.example.com', proxied: true, ...record }]);
        const result = await prepareTransportCompression(preparing);
        expect(result).toMatchObject({ frozen: null, report: { state: 'not_applicable', code: 'domain_not_active', message: expect.stringContaining('proxies it to another origin') } });
        expect(cf.writes).toEqual([]);
      }
    });

    it('never moves a rule that still serves the live host', async () => {
      await connect(`${BASE} config-settings.read config-settings.write`);
      const live = { ...OWN, id: 'own', expression: '(http.host in {"old.example.com"})' };
      const cf = zoneProvider([live]);
      const result = await prepareTransportCompression({ ...preparing, activeHost: 'old.example.com', previousHosts: ['old.example.com'] });
      expect(result).toMatchObject({ frozen: null, report: { state: 'not_applicable', code: 'domain_not_active', rule_ref: REF, message: expect.stringContaining('still serves the live host') } });
      expect(cf.writes).toEqual([]);
      expect(cf.current()!.rules).toEqual([live]);
    });

    it('keeps the temporary address and external DNS waiting without calling Cloudflare', async () => {
      await connect(`${BASE} config-settings.read config-settings.write`);
      for (const change of [{ host: 'site.sites.example.net' }, { dnsMode: 'external' as const }]) {
        expect(await prepareTransportCompression({ ...preparing, ...change })).toMatchObject({ frozen: null, report: { code: 'domain_not_active' } });
      }
      expect(dns.provider).not.toHaveBeenCalled();
    });

    it('reports a missing permission as a normal publication does', async () => {
      vi.stubEnv('TYPEROLL_PUBLISH_CLOUDFLARE_OPTIONAL_SCOPES', 'config-settings.read config-settings.write');
      await connect(BASE);
      expect((await prepareTransportCompression(preparing)).report).toMatchObject({ state: 'permission_required', code: 'permission_required', action: 'approve_update' });
    });
  });

  it('reports a refused rule as unavailable and never throws', async () => {
    await connect(`${BASE} config-settings.read config-settings.write`);
    zoneProvider([{ id: 'c', ref: 'customer', expression: 'true', action: 'set_config', action_parameters: { response_body_buffering: 'standard' }, enabled: true }]);
    expect(await prepareTransportCompression(ctx)).toMatchObject({ frozen: null, report: { state: 'unavailable', code: 'conflicting_rule' } });
    dns.provider.mockRejectedValue(new Error('network down'));
    expect(await prepareTransportCompression(ctx)).toMatchObject({ frozen: null, report: { state: 'unavailable', code: 'provider_error' } });
  });

  it.each([
    [{ versionId: 'draft' }, 'version_address'],
    [{ host: 'site.sites.example.net' }, 'domain_not_active'],
    [{ preparingDomain: true, dnsMode: 'external' as const }, 'domain_not_active'],
    [{ activeHost: 'old.example.com' }, 'domain_not_active'],
    [{ dnsMode: 'external' as const }, 'external_dns'],
    [{ dryRun: true }, 'dry_run'],
    [{ host: 'site.pages.dev', activeHost: 'site.pages.dev', dryRun: true }, 'dry_run'],
  ])('does not apply to %j', async (change, code) => {
    await connect(`${BASE} config-settings.read config-settings.write`);
    const result = await prepareTransportCompression({ ...ctx, ...change });
    expect(result).toMatchObject({ frozen: null, report: { state: 'not_applicable', code } });
    expect(dns.provider).not.toHaveBeenCalled();
  });
});

describe('pages.dev addresses', () => {
  const ctx = { orgId: 'org', siteId: 'site', groupId: 'default', versionId: 'main', host: 'site.pages.dev', fallbackHost: 'site.pages.dev', activeHost: null,
    preparingDomain: false, dnsMode: 'automatic' as const, dryRun: false, jobPath: 'job' };

  it('are compressed without a rule or permission, on the main website and on a Version', async () => {
    dns.provider.mockReset();
    for (const change of [{}, { versionId: 'spring', host: 'version-spring.site.pages.dev' }]) {
      expect(await prepareTransportCompression({ ...ctx, ...change, pagesDev: 'compressed' })).toMatchObject({ frozen: null, report: { state: 'enabled', code: 'pages_dev', hosts: [change.host ?? ctx.host] } });
    }
    expect(dns.provider).not.toHaveBeenCalled();
  });

  it('keep no-transform, and say why, when the project adds a script or cannot be read', async () => {
    expect((await prepareTransportCompression({ ...ctx, pagesDev: 'web_analytics' })).report).toMatchObject({ state: 'unavailable', code: 'pages_web_analytics', next_step: expect.stringContaining('Turn off Web Analytics') });
    expect((await prepareTransportCompression({ ...ctx, pagesDev: 'project_unreadable' })).report).toMatchObject({ state: 'unavailable', code: 'pages_project_unreadable' });
    expect((await prepareTransportCompression(ctx)).report.state).toBe('unavailable');
  });

  it('are decided from the project once, and never throw', async () => {
    const read = (answer: () => unknown) => pagesDevCompression(async () => async () => answer(), 'account', 'site');
    expect(await read(() => null)).toBe('compressed');
    expect(await read(() => ({ build_config: { web_analytics_tag: '' } }))).toBe('compressed');
    expect(await read(() => ({ build_config: { web_analytics_tag: 'tag' } }))).toBe('web_analytics');
    expect(await read(() => { throw new Error('down'); })).toBe('project_unreadable');
    expect(await pagesDevCompression(async () => { throw new Error('no connection'); }, 'account', 'site')).toBe('project_unreadable');
  });
});

describe('transport compression scopes and capability', () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  it('is an optional onboarding scope pair that a deployment can request', () => {
    expect(CLOUDFLARE_TRANSPORT_SCOPES).toEqual(['config-settings.read', 'config-settings.write']);
    expect(CLOUDFLARE_ONBOARDING_OPTIONAL_SCOPES).toEqual(expect.arrayContaining(CLOUDFLARE_TRANSPORT_SCOPES));
    expect(enabledCloudflareOptionalScopes()).not.toContain('config-settings.write');
    vi.stubEnv('TYPEROLL_PUBLISH_CLOUDFLARE_OPTIONAL_SCOPES', 'config-settings.read,config-settings.write');
    expect(enabledCloudflareOptionalScopes()).toEqual(CLOUDFLARE_TRANSPORT_SCOPES);
  });

  it('is reported as approval_required, then available, in the permission report', async () => {
    makeTmpFixtures(); await resetDatastore();
    vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
    vi.stubEnv('PORTAL_PUBLIC_URL', 'http://localhost');
    vi.stubEnv('TYPEROLL_PUBLISH_CLOUDFLARE_OPTIONAL_SCOPES', 'config-settings.read config-settings.write');
    const seal = (scope: string) => getStore().setDoc(connectionPath('org', 'cloudflare'), {
      status: 'connected', revision: 'rev', auth_method: 'oauth', cloudflare: { account_id: 'a'.repeat(32), account_name: 'Synthetic', bucket: '', endpoint: '' },
      encrypted_credentials: sealCredentials('org', 'cloudflare', { oauth: { access_token: 'synthetic', refresh_token: 'synthetic', expires_at: Date.now() + 3_600_000, scope } }),
    });
    await seal('account-settings.read page.read page.write offline_access');
    let report = await cloudflarePermissionReport('org', 'default');
    expect(report.capabilities.find(item => item.capability === 'transport_compression')).toMatchObject({ status: 'approval_required', missing_scopes: CLOUDFLARE_TRANSPORT_SCOPES });
    expect(report.permission_update).toMatchObject({ required: true, missing_scopes: CLOUDFLARE_TRANSPORT_SCOPES });
    expect(report.permission_update.next_step).toContain('Config Settings (read and edit)');
    await seal('account-settings.read page.read page.write offline_access config-settings.read config-settings.write');
    report = await cloudflarePermissionReport('org', 'default');
    expect(report.capabilities.find(item => item.capability === 'transport_compression')).toMatchObject({ status: 'available', missing_scopes: [] });
    expect(report.permission_update.required).toBe(false);
  });
});

describe('recheckTransportCompression', () => {
  const report = { state: 'enabled' as const, code: 'rule_verified' as const, message: 'verified', hosts: ['www.example.com'], zone_id: ZONE, rule_ref: REF, checked_at: '2026-12-01T00:00:00.000Z' };
  const recheck = (...value: any[]) => recheckTransportCompression({ orgId: 'org', groupId: 'default', report: value.length ? value[0] : report });
  beforeEach(() => { dns.provider.mockReset(); });

  it('reads the rule once and records nothing while it still matches', async () => {
    const cf = zone([...FOREIGN, { ...OWN, id: 'own' }, { id: 'n', ref: 'customer', expression: 'true', action: 'set_config', action_parameters: { response_body_buffering: 'none' }, enabled: true }]);
    dns.provider.mockImplementation(cf.client);
    expect(await recheck()).toBeNull();
    expect(dns.provider).toHaveBeenCalledTimes(1);
    expect(dns.provider).toHaveBeenCalledWith(ENTRYPOINT, { missing: true });
  });

  it('does not carry what an earlier report said about the host\'s record into a rule_changed report', async () => {
    dns.provider.mockImplementation(zone([...FOREIGN]).client);
    const changed = await recheck({ ...report, code: 'host_not_proxied', proxied: false, records: [{ type: 'CNAME', content: 'project.pages.dev', proxied: false }], next_step: 'No action is required.' });
    expect(changed).toMatchObject({ state: 'degraded', code: 'rule_changed', hosts: ['www.example.com'], zone_id: ZONE, rule_ref: REF });
    for (const field of ['proxied', 'records', 'next_step']) expect(changed).not.toHaveProperty(field);
  });

  it.each([
    ['removed', [...FOREIGN]],
    ['disabled', [{ ...OWN, id: 'own', enabled: false }]],
    ['other hosts', [{ ...OWN, id: 'own', expression: '(http.host in {"other.example.com"})' }]],
    ['other settings', [{ ...OWN, id: 'own', action_parameters: { response_body_buffering: 'none', rocket_loader: true } }]],
    ['duplicated', [{ ...OWN, id: 'a' }, { ...OWN, id: 'b' }]],
    ['overridden', [{ ...OWN, id: 'own' }, { id: 'c', ref: 'customer', expression: 'true', action: 'set_config', action_parameters: { response_body_buffering: 'standard' }, enabled: true }]],
    ['entrypoint deleted', null],
  ])('returns a degraded report when the rule was %s', async (_case, rules) => {
    dns.provider.mockImplementation(zone(rules as any).client);
    const degraded = await recheck();
    expect(degraded).toMatchObject({ state: 'degraded', code: 'rule_changed', hosts: ['www.example.com'], zone_id: ZONE, rule_ref: REF, checked_at: expect.any(String) });
    expect(degraded!.message).toContain(REF);
    expect(degraded!.checked_at).not.toBe(report.checked_at);
  });

  it('changes nothing when Cloudflare cannot answer or the publication froze no rule', async () => {
    dns.provider.mockRejectedValue(new ProviderError('Cloudflare', 500, []));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await recheck()).toBeNull();
    dns.provider.mockReset();
    for (const value of [null, undefined, { ...report, state: 'permission_required' }, { ...report, state: 'degraded', code: 'rule_changed' }, { ...report, zone_id: undefined }]) {
      expect(await recheck(value)).toBeNull();
    }
    expect(dns.provider).not.toHaveBeenCalled();
  });
});

describe('observeTransportCompression', () => {
  const report = { state: 'enabled' as const, code: 'rule_verified' as const, message: 'Rule verified.', hosts: ['www.example.com'], checked_at: '2026-12-15T00:00:00.000Z' };
  const respond = (headers: Record<string, string>, status = 200) => vi.fn(async () => new Response('<html></html>', { status, headers }));
  const validate = async () => undefined;

  it('records the Content-Encoding the live home page was sent with', async () => {
    const fetchImpl = respond({ 'content-encoding': 'br', 'content-type': 'text/html' });
    const observed = await observeTransportCompression('www.example.com', { fetchImpl: fetchImpl as unknown as typeof fetch, validate });
    expect(observed).toMatchObject({ url: 'https://www.example.com/', content_encoding: 'br', answered: true });
    const [, init] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit];
    expect(new Headers(init.headers).get('accept-encoding')).toBe('br, gzip');
    expect(withCompressionObservation(report, observed)).toEqual({ ...report, observed });
  });

  it('says when a verified rule still sent the home page with no-transform, and never throws', async () => {
    const plain = await observeTransportCompression('www.example.com', { fetchImpl: respond({ 'content-type': 'text/html', 'cache-control': 'public, max-age=0, no-transform' }) as unknown as typeof fetch, validate });
    expect(plain).toMatchObject({ content_encoding: null, no_transform: true, answered: true });
    expect(withCompressionObservation(report, plain).message).toMatch(/still came with no-transform/);
    // A report that already expected no compression only records the observation.
    const expected = { ...report, state: 'not_applicable' as const, code: 'external_dns' as const };
    expect(withCompressionObservation(expected, plain)).toEqual({ ...expected, observed: plain });
    const failed = await observeTransportCompression('www.example.com', { fetchImpl: vi.fn(async () => { throw new Error('offline'); }) as unknown as typeof fetch, validate });
    expect(failed).toMatchObject({ content_encoding: null, answered: false });
    expect(withCompressionObservation(report, failed).message).toBe(report.message);
  });

  it('does not report an answer without Content-Encoding as uncompressed: Cloudflare answers a Worker uncompressed', async () => {
    // What a Worker sees from a host whose visitors get br: no Content-Encoding, and no no-transform.
    const fromWorker = await observeTransportCompression('www.example.com', { fetchImpl: respond({ 'content-type': 'text/html', 'cache-control': 'public, no-cache, max-age=0, must-revalidate' }) as unknown as typeof fetch, validate });
    expect(fromWorker).toMatchObject({ content_encoding: null, no_transform: false, answered: true });
    expect(withCompressionObservation(report, fromWorker)).toEqual({ ...report, observed: fromWorker });
    // Observations recorded before no_transform existed prove nothing either.
    const recorded = { checked_at: report.checked_at, url: 'https://www.example.com/', content_encoding: null, answered: true };
    expect(withCompressionObservation(report, recorded).message).toBe(report.message);
  });

  it('measures what a visitor downloads: all of it with no-transform, else its gzip size', async () => {
    const body = `<html>${'<p>repeated text</p>'.repeat(5000)}</html>`;
    const read = (headers: Record<string, string>, status = 200) => observeTransportCompression('www.example.com', { fetchImpl: vi.fn(async () => new Response(body, { status, headers })) as unknown as typeof fetch, validate });
    const plain = await read({ 'cache-control': 'max-age=0, no-transform' }), compressed = await read({ 'cache-control': 'max-age=0' });
    expect(plain.body_bytes).toBe(body.length);
    expect(plain.gzip_bytes).toBeLessThan(body.length / 20);
    expect(transferredBytes(plain)).toBe(body.length);
    expect(transferredBytes(compressed)).toBe(compressed.gzip_bytes);
    // An error page, an address that did not answer and an older observation measure nothing.
    expect(transferredBytes(await read({}, 503))).toBeNull();
    expect(transferredBytes({ answered: true, no_transform: false })).toBeNull();
    expect(transferredBytes(undefined)).toBeNull();
  });

  it('keeps what the headers said when the body breaks off', async () => {
    const broken = new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(10)); controller.error(new Error('cut off')); } });
    const observed = await observeTransportCompression('www.example.com', { fetchImpl: vi.fn(async () => new Response(broken, { headers: { 'cache-control': 'no-transform' } })) as unknown as typeof fetch, validate });
    expect(observed).toMatchObject({ answered: true, no_transform: true });
    expect(observed).not.toHaveProperty('body_bytes');
  });

  it('picks the heaviest other page and one own stylesheet, else script, from the build output', () => {
    const files = [
      { route: '/', status: 200, size: 90_000 }, { route: '/about/', status: 200, size: 20_000 }, { route: '/guide/', status: 200, size: 60_000 },
      { route: '/old/', status: 404 }, { route: '/moved/', status: 200, size: 99_000, redirect_target: '/guide/' }, { route: '/.well-known/typeroll/publication.json', status: 200, size: 500 },
      { route: '/_astro/typeroll-a1b2.css', status: 200, size: 9_000 }, { route: '/_astro/page.css', status: 200, size: 4_000 },
      { route: '/pagefind/pagefind-ui.js', status: 200, size: 80_000 }, { route: '/media/photo.jpg', status: 200, size: 900_000 }, { route: '/robots.txt', status: 200, size: 100 },
    ];
    expect(compressionTargets(files)).toEqual({ page: { path: '/guide/', size: 60_000 }, asset: { path: '/_astro/typeroll-a1b2.css', size: 9_000 } });
    // Without a stylesheet a script is read; without sizes the first address is, so the same build gives the same choice.
    expect(compressionTargets([{ route: '/b/', status: 200 }, { route: '/a', status: 200 }, { route: '/pagefind/pagefind-ui.js', status: 200 }]))
      .toEqual({ page: { path: '/a' }, asset: { path: '/pagefind/pagefind-ui.js' } });
    expect(compressionTargets([{ route: '/', status: 200 }, { route: '/logo.svg', status: 200 }])).toEqual({ page: null, asset: null });
  });

  it('reads the home page, the other page and the asset once each, and flags whichever came uncompressed', async () => {
    const fetchImpl = vi.fn(async (url: URL) => new Response('x', { status: 200, headers: url.pathname.endsWith('.css') ? { 'content-type': 'text/css', 'cache-control': 'no-transform' } : { 'content-encoding': 'gzip', 'content-type': 'text/html' } }));
    const observation = await observePublicationCompression('www.example.com', { page: { path: '/guide/', size: 60_000 }, asset: { path: '/_astro/site.css', size: 9_000 } },
      { fetchImpl: fetchImpl as unknown as typeof fetch, validate });
    expect(fetchImpl.mock.calls.map(([url]) => String(url)).sort()).toEqual(['https://www.example.com/', 'https://www.example.com/_astro/site.css', 'https://www.example.com/guide/']);
    expect(observation).toMatchObject({ observed: { url: 'https://www.example.com/', content_encoding: 'gzip', answered: true },
      observed_pages: [{ url: 'https://www.example.com/guide/', content_encoding: 'gzip', answered: true, size: 60_000 }],
      observed_assets: [{ url: 'https://www.example.com/_astro/site.css', content_encoding: null, no_transform: true, answered: true, size: 9_000 }] });
    const recorded = withCompressionObservation(report, observation);
    expect(recorded).toMatchObject({ observed: observation.observed, observed_pages: observation.observed_pages, observed_assets: observation.observed_assets });
    expect(recorded.message).toBe('Rule verified. The stylesheet /_astro/site.css still came with no-transform when it was read after publishing, so Cloudflare does not compress it. ' +
      'Check Cloudflare → Speed → Optimization → Content Optimization (compression) and any Compression Rule for this host.');
    // A build output without other pages or assets reads the home page alone, as before.
    const home = await observePublicationCompression('www.example.com', null, { fetchImpl: respond({ 'cache-control': 'no-transform' }) as unknown as typeof fetch, validate });
    expect(Object.keys(home)).toEqual(['observed']);
    expect(withCompressionObservation(report, home).message).toMatch(/^Rule verified\. The home page still came with no-transform when it was read/);
  });
});

describe('after a domain switch made its host live', () => {
  it('names the next publication for a verified rule the switched publication could not use, and keeps every other result', async () => {
    const { switchedHostCompression } = await import('../../lib/publishing/transport-compression');
    const enabled = { state: 'enabled' as const, code: 'rule_verified' as const, message: 'sent compressed', hosts: ['example.com'], zone_id: 'zone', rule_ref: 'typeroll_compression_x', checked_at: 'now' };
    expect(switchedHostCompression(enabled, undefined, 'example.com')).toMatchObject({ state: 'not_applicable', code: 'next_publication', rule_ref: 'typeroll_compression_x',
      message: expect.stringContaining('until the site is published again') });
    expect(switchedHostCompression(enabled, ['example.com'], 'example.com')).toBe(enabled);
    const permission = { state: 'permission_required' as const, code: 'permission_required' as const, message: 'lacks Config Settings', action: 'approve_update' as const, checked_at: 'now' };
    expect(switchedHostCompression(permission, undefined, 'example.com')).toBe(permission);
  });
});
