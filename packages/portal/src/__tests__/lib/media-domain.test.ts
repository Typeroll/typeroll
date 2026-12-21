import { createHash } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import { shareCopyTarget } from '../../../../../scripts/fixtures/static-publication/media-recipe.mjs';

// An isolated media host on a synthetic zone; no request leaves the test.
const state = vi.hoisted(() => ({ domains: new Map<string, any>(), rules: null as any[] | null, writes: [] as Array<{ path: string; body: any }>,
  organization: { media_host: null as string | null, dns_mode: 'automatic' as 'automatic' | 'external' }, responses: new Map<string, () => Response>(),
  cors: null as { rules: any[] } | null, corsPuts: [] as any[], corsFails: false }));
vi.mock('../../lib/publishing/connections', async original => ({ ...await original<object>(),
  getConnection: vi.fn(async () => ({ cloudflare: { account_id: 'acct', public_bucket: 'public' }, revision: 'r1' })) }));
vi.mock('../../lib/publishing/domain-config', () => ({ getOrganizationDomains: vi.fn(async () => state.organization) }));
vi.mock('../../lib/publishing/domain-provider', () => ({ findPublishingZone: vi.fn(async () => ({ id: 'zone', name: 'example.test' })) }));
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({ cloudflareClient: vi.fn(async () => async (path: string, options: any = {}) => {
  const domain = path.match(/\/domains\/custom\/(.+)$/)?.[1];
  if (path === '/accounts/acct/r2/buckets/public/cors') {
    if (state.corsFails) throw new Error('CORS write denied');
    if (options.method === 'PUT') { state.corsPuts.push(options.body); state.cors = options.body; return {}; }
    return state.cors ?? (options.missing ? null : Promise.reject(new Error('no CORS policy')));
  }
  if (options.method === 'POST') {
    state.writes.push({ path, body: options.body });
    if (path.endsWith('/domains/custom')) state.domains.set(options.body.domain, { domain: options.body.domain, enabled: true, zoneId: 'zone', status: { ownership: 'active', ssl: 'active' } });
    else if (path.endsWith('/rulesets')) state.rules = [...options.body.rules];
    else state.rules = [...state.rules ?? [], options.body];
    return { id: 'ruleset' };
  }
  if (domain) return state.domains.get(domain) ?? (options.missing ? null : Promise.reject(new Error('missing domain')));
  if (path.includes('/dns_records')) return [];
  if (path.endsWith('/entrypoint')) return state.rules ? { id: 'ruleset', rules: state.rules } : null;
  throw new Error(`unexpected ${path}`);
}) }));
vi.mock('../../lib/extensions/public-http', () => ({ parsePublicHttpsUrl: (url: string) => new URL(url) }));
vi.mock('../../lib/net/safe-fetch', async original => ({ ...await original<object>(), safeFetch: vi.fn(async (url: URL) => {
  const respond = state.responses.get(url.href);
  if (!respond) return new Response('missing', { status: 404 });
  return respond();
}) }));

import { checkPublicMediaDelivery, preparePublicMediaDelivery, verifyPublicMediaDelivery, mediaDeliveryScope, MEDIA_CHECK_FETCH_BUDGET, MEDIA_CHECK_PROGRESS_EVERY } from '../../lib/publishing/media-domain';
import { ConnectionError, getConnection, type Connection } from '../../lib/publishing/connections';
import { cloudflareClient } from '../../lib/publishing/cloudflare-oauth';
import { invalidateMediaDeliveryReceipts, mediaDeliveryReceiptPath, mediaFreshCheckPath, MEDIA_DELIVERY_RECEIPT_TTL_MS, type MediaDeliveryReceipt } from '../../lib/publishing/media-delivery-receipt';
import { getStore } from '../../lib/datastore';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { safeFetch } from '../../lib/net/safe-fetch';

const bytes = 'synthetic photo bytes';
const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const host = 'media.isolated-fixture.test';
const rule = (prefix: string) => ({ ref: `typeroll_media_${hash(host).slice(0, 16)}`, action: 'rewrite', enabled: true, description: 'Typeroll site media path', expression: `http.host eq "${host}"`,
  action_parameters: { uri: { path: { expression: `concat("/${prefix}", http.request.uri.path)` } } } });
function manifest(overrides: Record<string, unknown> = {}) {
  return { delivery: 'r2', account_id: 'acct', public_bucket: 'public', media_host: host, website_host: 'www.isolated-fixture.test', dns_mode: 'automatic' as const,
    site_prefix: 'media/site123', entries: [{ cdn_url: `https://${host}/photo.png`, sha256: hash(bytes), aliases: [] as Array<{ url: string; key?: string }>, public_key: 'media/site123/photo.png', mime_type: 'image/png' }], ...overrides };
}
const serve = (url: string, body: string | Uint8Array) => state.responses.set(url, () => new Response(typeof body === 'string' ? body : Buffer.from(body)));

const defaultClient = vi.mocked(cloudflareClient).getMockImplementation()!;
const connected = (revision = 'r1'): Connection => ({ status: 'connected', revision, cloudflare: { account_id: 'acct', account_name: 'Fixture account', bucket: 'originals', endpoint: 'https://acct.r2.cloudflarestorage.com', public_bucket: 'public' } });

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  vi.mocked(getConnection).mockReset().mockResolvedValue(connected());
  vi.mocked(cloudflareClient).mockReset().mockImplementation(defaultClient);
  state.domains.clear(); state.rules = null; state.writes.length = 0; state.responses.clear();
  state.cors = null; state.corsPuts.length = 0; state.corsFails = false;
  state.organization = { media_host: null, dns_mode: 'automatic' };
  vi.mocked(safeFetch).mockClear();
});

it('streams all public checks with at most six requests in flight', async () => {
  let active = 0, peak = 0;
  const entries = Array.from({ length: 13 }, (_, index) => ({ ...manifest().entries[0], cdn_url: `https://${host}/${index}.png` }));
  vi.mocked(safeFetch).mockReset();
  vi.mocked(safeFetch).mockImplementation(async () => {
    active++; peak = Math.max(peak, active);
    await Promise.resolve(); await Promise.resolve(); active--;
    const response = new Response(bytes);
    vi.spyOn(response, 'arrayBuffer').mockRejectedValue(Error('Do not buffer the whole image'));
    return response;
  });
  try {
    expect(await verifyPublicMediaDelivery(manifest({ entries }))).toMatchObject({ ready: true, checked: 13, duration_ms: expect.any(Number) });
    expect(peak).toBe(6); expect(active).toBe(0); expect(safeFetch).toHaveBeenCalledTimes(13);
  } finally { vi.mocked(safeFetch).mockImplementation(async (url: string | URL) => state.responses.get(String(url))?.() ?? new Response('missing', { status: 404 })); }
});

it('keeps share receipt reads and copy downloads within one six-request bound', async () => {
  const copy = new Uint8Array([1, 2, 3]);
  const entries = Array.from({ length: 20 }, (_, index) => ({ ...manifest().entries[0], cdn_url: `https://${host}/${index}.svg`, share_source: true, mime_type: 'image/svg+xml' }));
  const shared = manifest({ share_background: '#102030', entries });
  const targets = entries.map(entry => shareCopyTarget(shared, entry)!);
  let receipts = 0, receiptPeak = 0, copies = 0, copyPeak = 0, peak = 0;
  const tick = async () => { for (let step = 0; step < 4; step++) await Promise.resolve(); };
  vi.mocked(safeFetch).mockReset();
  vi.mocked(safeFetch).mockImplementation(async (url: string | URL) => {
    const href = String(url);
    if (href.endsWith('.receipt.json')) {
      receipts++; receiptPeak = Math.max(receiptPeak, receipts); peak = Math.max(peak, receipts + copies); await tick(); receipts--;
      return new Response(JSON.stringify({ sha256: hash(copy) }));
    }
    if (targets.some(target => target.url === href)) {
      copies++; copyPeak = Math.max(copyPeak, copies); peak = Math.max(peak, receipts + copies); await tick(); copies--;
      return new Response(Buffer.from(copy));
    }
    return new Response(bytes);
  });
  try {
    expect(await verifyPublicMediaDelivery(shared)).toMatchObject({ ready: true, checked: 40 });
    expect(receiptPeak).toBe(6); expect(copyPeak).toBeLessThanOrEqual(6); expect(peak).toBe(6); expect(receipts + copies).toBe(0);
  } finally { vi.mocked(safeFetch).mockImplementation(async (url: string | URL) => state.responses.get(String(url))?.() ?? new Response('missing', { status: 404 })); }
});

it('reports the first failing share copy in manifest order without checking later receipt groups', async () => {
  const copy = new Uint8Array([1, 2, 3]);
  const entries = Array.from({ length: 20 }, (_, index) => ({ ...manifest().entries[0], cdn_url: `https://${host}/${index}.svg`, share_source: true, mime_type: 'image/svg+xml' }));
  const shared = manifest({ share_background: '#102030', entries });
  for (const entry of entries) serve(entry.cdn_url, bytes);
  entries.forEach((entry, index) => {
    const target = shareCopyTarget(shared, entry)!;
    serve(target.receipt_url, JSON.stringify({ sha256: hash(copy) }));
    serve(target.url, index === 3 || index === 9 ? new Uint8Array([9]) : copy);
  });
  const result = await verifyPublicMediaDelivery(shared);
  expect(result).toMatchObject({ ready: false, pending: { issue: 'wrong_bytes', url: shareCopyTarget(shared, entries[3])!.url } });
  // Twenty originals, then one group of sixteen receipts and their copies; the last four receipts are never read.
  const receiptReads = vi.mocked(safeFetch).mock.calls.filter(([url]) => String(url).endsWith('.receipt.json'));
  expect(receiptReads).toHaveLength(16);
});

it('drains a failed group and reports the first mismatch without checking later groups', async () => {
  const entries = Array.from({ length: 13 }, (_, index) => ({ ...manifest().entries[0], cdn_url: `https://${host}/${index}.png` }));
  for (let index = 0; index < entries.length; index++) serve(entries[index].cdn_url, index === 2 || index === 4 ? 'wrong bytes' : bytes);
  expect(await verifyPublicMediaDelivery(manifest({ entries }))).toMatchObject({ ready: false, checked: 2, pending: { issue: 'wrong_bytes', url: entries[2].cdn_url } });
  expect(safeFetch).toHaveBeenCalledTimes(6);
});

it('refuses an interrupted public stream instead of accepting its partial digest', async () => {
  state.responses.set(`https://${host}/photo.png`, () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(bytes)); controller.error(Error('interrupted')); } })));
  expect(await verifyPublicMediaDelivery(manifest())).toMatchObject({ ready: false, checked: 0, pending: { issue: 'unreachable' } });
});

it('provisions a new site media host, its namespace rule, and proves the bytes', async () => {
  serve(`https://${host}/photo.png`, bytes);
  const result = await preparePublicMediaDelivery('org', manifest());
  expect(result).toMatchObject({ ready: true, checked: 1, scope: mediaDeliveryScope(manifest()) });
  expect(state.writes.map(write => write.path)).toEqual([
    '/accounts/acct/r2/buckets/public/domains/custom', '/zones/zone/rulesets']);
  expect(state.rules).toEqual([rule('media/site123')]);
});

it('gives the public bucket a read-only CORS rule first, keeps other rules, and writes it once', async () => {
  const live = { id: 'typeroll-live-0123456789abcdef', allowed: { origins: ['https://www.isolated-fixture.test'], methods: ['GET', 'HEAD'] }, maxAgeSeconds: 3600 };
  state.cors = { rules: [live] };
  serve(manifest().entries[0].cdn_url, bytes);
  expect(await preparePublicMediaDelivery('org', manifest())).toMatchObject({ ready: true });
  expect(state.corsPuts).toEqual([{ rules: [{ id: 'typeroll-public-media-read', allowed: { origins: ['*'], methods: ['GET', 'HEAD'], headers: ['range'] },
    exposeHeaders: ['Content-Range', 'Content-Length', 'Accept-Ranges'], maxAgeSeconds: 86400 }, live] }]);
  expect(await preparePublicMediaDelivery('org', manifest())).toMatchObject({ ready: true });
  expect(state.corsPuts).toHaveLength(1);
});

it('delivers media when the CORS rule cannot be written', async () => {
  state.corsFails = true;
  serve(manifest().entries[0].cdn_url, bytes);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    expect(await preparePublicMediaDelivery('org', manifest())).toMatchObject({ ready: true });
    expect(warn.mock.calls[0]![0]).toContain('public_media_cors_not_updated');
  } finally { warn.mockRestore(); }
});

it('finishes a partially failed provisioning without recreating what exists', async () => {
  // A first attempt created the R2 custom domain and stopped before the rule.
  state.domains.set(host, { domain: host, enabled: true, zoneId: 'zone', status: { ownership: 'active', ssl: 'active' } });
  state.rules = [{ ref: 'unrelated', expression: 'true', action_parameters: {} }];
  serve(`https://${host}/photo.png`, bytes);
  expect(await preparePublicMediaDelivery('org', manifest())).toMatchObject({ ready: true });
  expect(state.writes).toEqual([{ path: '/zones/zone/rulesets/ruleset/rules', body: rule('media/site123') }]);
  expect(state.rules?.[0].ref).toBe('unrelated');
});

it('leaves a working, manually repaired configuration untouched', async () => {
  state.domains.set(host, { domain: host, enabled: true, zoneId: 'zone', status: { ownership: 'active', ssl: 'active' } });
  state.rules = [rule('media/site123')];
  serve(`https://${host}/photo.png`, bytes);
  expect(await preparePublicMediaDelivery('org', manifest())).toMatchObject({ ready: true });
  expect(state.writes).toEqual([]);
});

it('reports missing public DNS instead of success', async () => {
  state.responses.set(`https://${host}/photo.png`, () => { throw Object.assign(new Error('Destination host could not be resolved'), { code: 'dns_failed' }); });
  const result = await preparePublicMediaDelivery('org', manifest());
  expect(result).toMatchObject({ ready: false, pending: { host, issue: 'dns_missing', url: `https://${host}/photo.png` } });
  expect(result.ready === false && result.pending.message).toContain(`${host} has no public DNS answer yet`);
});

it('waits for a pending certificate before any byte check', async () => {
  state.domains.set(host, { domain: host, enabled: true, zoneId: 'zone', status: { ownership: 'active', ssl: 'pending' } });
  state.rules = [rule('media/site123')];
  expect(await preparePublicMediaDelivery('org', manifest())).toMatchObject({ ready: false, pending: { host, issue: 'certificate_pending' } });
  expect(safeFetch).not.toHaveBeenCalled();
  // A TLS failure on the public request is reported the same way.
  state.domains.get(host).status.ssl = 'active';
  state.responses.set(`https://${host}/photo.png`, () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('certificate'), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' }) }); });
  expect(await preparePublicMediaDelivery('org', manifest())).toMatchObject({ ready: false, pending: { issue: 'certificate_pending' } });
});

it('refuses a namespace rule for another prefix and names the rule when the host serves other bytes', async () => {
  state.domains.set(host, { domain: host, enabled: true, zoneId: 'zone', status: { ownership: 'active', ssl: 'active' } });
  state.rules = [rule('media/another-site')];
  await expect(preparePublicMediaDelivery('org', manifest())).rejects.toMatchObject({ code: 'media_path_rule_conflict' });
  expect(state.writes).toEqual([]);
  // Externally managed: Typeroll cannot read the rule, the bytes show it.
  serve(`https://${host}/photo.png`, 'another site photo');
  const result = await preparePublicMediaDelivery('org', manifest({ dns_mode: 'external' }));
  expect(result).toMatchObject({ ready: false, pending: { issue: 'wrong_bytes' } });
  expect(result.ready === false && result.pending.message).toContain('must prepend /media/site123');
});

it('reports a file the failed upload did not store', async () => {
  const result = await preparePublicMediaDelivery('org', manifest());
  expect(result).toMatchObject({ ready: false, pending: { issue: 'not_served', http_status: 404 } });
});

it('keeps proving retained addresses on the shared host after a switch to an own media host', async () => {
  state.organization = { media_host: 'media.shared-fixture.test', dns_mode: 'automatic' };
  state.domains.set('media.shared-fixture.test', { domain: 'media.shared-fixture.test', enabled: true, zoneId: 'zone', status: { ownership: 'active', ssl: 'active' } });
  const switched = manifest({ entries: [{ ...manifest().entries[0], aliases: [{ url: 'https://media.shared-fixture.test/media/site123/photo.png', key: 'media/site123/photo.png' }] }] });
  serve(`https://${host}/photo.png`, bytes);
  const pending = await preparePublicMediaDelivery('org', switched);
  expect(pending).toMatchObject({ ready: false, pending: { host: 'media.shared-fixture.test', issue: 'not_served' } });
  serve('https://media.shared-fixture.test/media/site123/photo.png', bytes);
  expect(await preparePublicMediaDelivery('org', switched)).toMatchObject({ ready: true, checked: 2 });
  // The receipt of the shared-host publication does not cover the own host.
  expect(mediaDeliveryScope(switched, 'media.shared-fixture.test')).not.toBe(mediaDeliveryScope(manifest({ media_host: 'media.shared-fixture.test' }), 'media.shared-fixture.test'));
});

it('proves stored share copies through the media host before pages may reference them', async () => {
  const shared = manifest({ share_background: '#102030', entries: [{ ...manifest().entries[0], share_source: true, mime_type: 'image/svg+xml' }] });
  const target = shareCopyTarget(shared, shared.entries[0])!;
  serve(`https://${host}/photo.png`, bytes);
  // No copy stored: nothing references one.
  expect(await verifyPublicMediaDelivery(shared)).toMatchObject({ ready: true, checked: 1 });
  const copy = new Uint8Array([1, 2, 3]);
  serve(target.receipt_url, JSON.stringify({ sha256: hash(copy) }));
  expect(await verifyPublicMediaDelivery(shared)).toMatchObject({ ready: false, pending: { url: target.url, issue: 'not_served' } });
  serve(target.url, new Uint8Array([9]));
  expect(await verifyPublicMediaDelivery(shared)).toMatchObject({ ready: false, pending: { url: target.url, issue: 'wrong_bytes' } });
  serve(target.url, copy);
  expect(await verifyPublicMediaDelivery(shared)).toMatchObject({ ready: true, checked: 2 });
  expect(target.url).toBe(`https://${host}/photo.png.share-s1.card.${hash(bytes).slice(0, 16)}.102030.png`);
});

it('keeps the connection guard', async () => {
  await expect(preparePublicMediaDelivery('org', manifest({ public_bucket: 'other' }))).rejects.toBeInstanceOf(ConnectionError);
});

it('reuses unchanged media proofs, checks changed bytes and keeps original expiry timestamps', async () => {
  const entries = Array.from({ length: 10 }, (_, index) => ({ ...manifest().entries[0], cdn_url: `https://${host}/${index}.png` }));
  for (const entry of entries) serve(entry.cdn_url, bytes);
  const context = 'storage-and-routing-revision', now = Date.now();
  const first = await verifyPublicMediaDelivery(manifest({ entries }), null, { context, now });
  expect(first).toMatchObject({ ready: true, checked: 10, reused: 0 }); if (!first.ready) return;
  vi.mocked(safeFetch).mockClear();
  const second = await verifyPublicMediaDelivery(manifest({ entries }), null, { context, now: now + 1000, previous: first.receipt });
  expect(second).toMatchObject({ ready: true, checked: 1, reused: 9 }); expect(safeFetch).toHaveBeenCalledTimes(1); if (!second.ready) return;
  expect(second.receipt?.checks.find(check => check.url === entries[1].cdn_url)?.verified_at).toBe(now);
  const changed = [...entries, { ...entries[0], cdn_url: `https://${host}/new.png` }]; serve(changed.at(-1)!.cdn_url, bytes);
  expect(await verifyPublicMediaDelivery(manifest({ entries: changed }), null, { context, now: now + 2000, previous: second.receipt })).toMatchObject({ ready: true, checked: 2, reused: 9 });
  expect(await verifyPublicMediaDelivery(manifest({ entries }), null, { context: 'new-storage-revision', now: now + 2000, previous: second.receipt })).toMatchObject({ ready: true, checked: 10, reused: 0 });
  expect(await verifyPublicMediaDelivery(manifest({ entries }), null, { context, now: now + 24 * 3600000 + 1001, previous: second.receipt })).toMatchObject({ ready: true, checked: 10, reused: 0 });
  serve(entries[0].cdn_url, 'host now serves wrong bytes');
  expect(await verifyPublicMediaDelivery(manifest({ entries }), null, { context, now: now + 2000, previous: second.receipt })).toMatchObject({ ready: false, pending: { issue: 'wrong_bytes' } });
});


function reusableFixture() {
  state.domains.set(host, { domain: host, enabled: true, zoneId: 'zone', status: { ownership: 'active', ssl: 'active' } });
  state.rules = [rule('media/site123')];
  const entries = Array.from({ length: 10 }, (_, index) => ({ ...manifest().entries[0], cdn_url: `https://${host}/${index}.png` }));
  for (const entry of entries) serve(entry.cdn_url, bytes);
  return manifest({ entries });
}

it('keeps fresh public-byte receipts through an ordinary same-account grant revision rotation', async () => {
  const current = reusableFixture();
  const first = await preparePublicMediaDelivery('org', current, { reuseVerified: true, domainRevision: 'domain-r1' });
  expect(first).toMatchObject({ ready: true, checked: 10, reused: 0 }); if (!first.ready) return;
  const retained = first.receipt!.checks.find(check => check.url === current.entries[1].cdn_url)!.verified_at;
  vi.mocked(getConnection).mockResolvedValue(connected('r2'));
  vi.mocked(safeFetch).mockClear(); vi.mocked(cloudflareClient).mockClear();
  const second = await preparePublicMediaDelivery('org', current, { reuseVerified: true, domainRevision: 'domain-r1' });
  expect(second).toMatchObject({ ready: true, checked: 1, reused: 9 }); if (!second.ready) return;
  expect(second.receipt!.context).toBe(first.receipt!.context);
  expect(second.receipt!.checks.find(check => check.url === current.entries[1].cdn_url)!.verified_at).toBe(retained);
  expect(cloudflareClient).toHaveBeenCalledWith('org', fetch, 'r2');
  expect(safeFetch).toHaveBeenCalledTimes(1); expect(state.writes).toEqual([]);
});

it('keeps the byte context stable when client creation itself renews the grant', async () => {
  const current = reusableFixture();
  expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true })).toMatchObject({ checked: 10, reused: 0 });
  vi.mocked(cloudflareClient).mockImplementationOnce(async (...args) => {
    vi.mocked(getConnection).mockResolvedValue(connected('renewed'));
    return defaultClient(...args);
  });
  expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true })).toMatchObject({ checked: 1, reused: 9 });
  // The next invocation reads the newly persisted grant, not the pre-refresh revision.
  expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true })).toMatchObject({ checked: 1, reused: 9 });
  expect(cloudflareClient).toHaveBeenLastCalledWith('org', fetch, 'renewed');
});

it('performs a current byte probe on each origin and rereads provider domains after revision rotation', async () => {
  const current = reusableFixture();
  const sharedHost = 'media.shared-fixture.test';
  state.organization = { media_host: sharedHost, dns_mode: 'automatic' };
  state.domains.set(sharedHost, { domain: sharedHost, enabled: true, zoneId: 'zone', status: { ownership: 'active', ssl: 'active' } });
  current.entries = current.entries.map(entry => ({ ...entry, aliases: [{ url: `https://${sharedHost}/media/site123/${new URL(entry.cdn_url).pathname.slice(1)}` }] }));
  for (const entry of current.entries) serve(entry.aliases[0].url, bytes);
  expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true })).toMatchObject({ checked: 20, reused: 0 });
  vi.mocked(getConnection).mockResolvedValue(connected('r2')); vi.mocked(safeFetch).mockClear();
  // A stale receipt cannot conceal current provider state, even after a harmless token renewal.
  state.domains.get(sharedHost).status.ssl = 'pending';
  expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true })).toMatchObject({ ready: false, checked: 0, pending: { issue: 'certificate_pending' } });
  expect(safeFetch).not.toHaveBeenCalled();
  state.domains.get(sharedHost).status.ssl = 'active';
  expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true })).toMatchObject({ ready: true, checked: 2, reused: 18 });
  expect(safeFetch).toHaveBeenCalledTimes(2);
});

it('rechecks all bytes after the Site removed published media, including a removal during the verification', async () => {
  const current = reusableFixture();
  expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true })).toMatchObject({ checked: 10, reused: 0 });
  expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true })).toMatchObject({ checked: 1, reused: 9 });
  // A deleted file the host no longer serves must not be vouched for by the receipt written before its removal.
  await invalidateMediaDeliveryReceipts('org', current.site_prefix);
  expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true })).toMatchObject({ checked: 10, reused: 0 });
  expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true })).toMatchObject({ checked: 1, reused: 9 });
  // A removal that finishes while a publication verifies: the receipt that publication writes does not match afterwards.
  vi.mocked(safeFetch).mockImplementationOnce(async (url: string | URL) => {
    await invalidateMediaDeliveryReceipts('org', current.site_prefix);
    return state.responses.get(String(url))?.() ?? new Response('missing', { status: 404 });
  });
  expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true })).toMatchObject({ ready: true, checked: 1, reused: 9 });
  expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true })).toMatchObject({ checked: 10, reused: 0 });
  // Another Site's removal leaves this Site's receipts alone.
  await invalidateMediaDeliveryReceipts('org', 'media/othersite');
  expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true })).toMatchObject({ checked: 1, reused: 9 });
});

it.each(['domain', 'organization'] as const)('rechecks all bytes after a real %s context change', async changed => {
  const current = reusableFixture();
  expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true, domainRevision: 'd1' })).toMatchObject({ checked: 10, reused: 0 });
  if (changed === 'organization') state.organization = { ...state.organization, dns_mode: 'external' };
  expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true, domainRevision: changed === 'domain' ? 'd2' : 'd1' })).toMatchObject({ checked: 10, reused: 0 });
});

it.each(['account', 'bucket'] as const)('refuses changed %s storage identity before provider or byte reuse', async changed => {
  const current = reusableFixture();
  expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true })).toMatchObject({ ready: true });
  const connection = connected('r2');
  if (changed === 'account') connection.cloudflare!.account_id = 'other'; else connection.cloudflare!.public_bucket = 'other';
  vi.mocked(getConnection).mockResolvedValue(connection); vi.mocked(cloudflareClient).mockClear(); vi.mocked(safeFetch).mockClear();
  await expect(preparePublicMediaDelivery('org', current, { reuseVerified: true })).rejects.toMatchObject({ status: 409 });
  expect(cloudflareClient).not.toHaveBeenCalled(); expect(safeFetch).not.toHaveBeenCalled();
});

it.each(['expired', 'future'] as const)('does not reuse %s receipt checks through a harmless revision rotation', async invalid => {
  const current = reusableFixture(), now = 1_800_000_000_000;
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  try {
    expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true })).toMatchObject({ checked: 10 });
    const path = mediaDeliveryReceiptPath('org', current.site_prefix), receipt = (await getStore().getDoc<MediaDeliveryReceipt>(path))!;
    await getStore().setDoc(path, { ...receipt, checks: receipt.checks.map(check => ({ ...check, verified_at: invalid === 'future' ? now + 60_000 : now - MEDIA_DELIVERY_RECEIPT_TTL_MS - 1 })) });
    vi.mocked(getConnection).mockResolvedValue(connected('r2'));
    expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true })).toMatchObject({ checked: 10, reused: 0 });
  } finally { clock.mockRestore(); }
});

it('reads new source bytes instead of reusing a matching URL with a different hash', async () => {
  const current = reusableFixture();
  expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true })).toMatchObject({ checked: 10 });
  const changed = current.entries.map((entry, index) => index === 1 ? { ...entry, sha256: hash('new original bytes') } : entry);
  serve(changed[1].cdn_url, 'new original bytes'); vi.mocked(getConnection).mockResolvedValue(connected('r2'));
  expect(await preparePublicMediaDelivery('org', { ...current, entries: changed }, { reuseVerified: true })).toMatchObject({ checked: 2, reused: 8 });
  serve(changed[0].cdn_url, 'wrong current origin bytes');
  expect(await preparePublicMediaDelivery('org', { ...current, entries: changed }, { reuseVerified: true })).toMatchObject({ ready: false, pending: { issue: 'wrong_bytes' } });
});


it('checks bytes once when moving from the old credential-revision context to format two', async () => {
  const current = reusableFixture(), now = Date.now();
  const oldContext = createHash('sha256').update(JSON.stringify({ format: 1, account: current.account_id, bucket: current.public_bucket,
    prefix: current.site_prefix, media_host: current.media_host, website_host: current.website_host, delivery: current.delivery,
    connection_revision: 'r1', organization: state.organization, hosts: [host] })).digest('hex');
  await getStore().setDoc(mediaDeliveryReceiptPath('org', current.site_prefix), { format: 1, context: oldContext,
    checks: current.entries.map(entry => ({ url: entry.cdn_url, sha256: entry.sha256, verified_at: now })) });
  expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true })).toMatchObject({ checked: 10, reused: 0 });
  vi.mocked(getConnection).mockResolvedValue(connected('r2'));
  expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true })).toMatchObject({ checked: 1, reused: 9 });
});

function largeFixture(count: number) {
  const current = reusableFixture();
  const entries = Array.from({ length: count }, (_, index) => ({ ...manifest().entries[0], cdn_url: `https://${host}/large-${index}.png` }));
  for (const entry of entries) serve(entry.cdn_url, bytes);
  return { ...current, entries };
}

it('reports progress while it checks and saves what it verified, so a retry after a crash resumes', async () => {
  const current = largeFixture(2000);
  const progress: Array<{ done: number; total: number }> = [];
  const path = mediaDeliveryReceiptPath('org', current.site_prefix);
  // The attempt dies after its third report, before a finished receipt exists.
  const crash = Object.assign(new Error('Worker exceeded memory limit.'), { simulated: true });
  await expect(preparePublicMediaDelivery('org', current, { reuseVerified: true, onProgress: async report => {
    progress.push(report); if (progress.length === 4) throw crash;
  } })).rejects.toBe(crash);
  // Reports follow whole groups of six requests: 252 = 42 groups.
  expect(MEDIA_CHECK_PROGRESS_EVERY).toBe(250);
  expect(progress).toEqual([0, 252, 504, 756].map(done => ({ done, total: 2000 })));
  const saved = (await getStore().getDoc<MediaDeliveryReceipt>(path))!;
  expect(saved.checks).toHaveLength(756);
  // The retry downloads only the origin probe and the files the crashed attempt did not reach,
  // at most MEDIA_CHECK_FETCH_BUDGET (in whole groups of six) per run: 1 + 167 × 6 = 1003.
  vi.mocked(safeFetch).mockClear();
  expect(MEDIA_CHECK_FETCH_BUDGET).toBe(1000);
  expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true })).toMatchObject({ ready: false, checked: 1003,
    pending: { issue: 'checking', progress: { done: 1758, total: 2000 }, message: 'Checked 1758 of 2000 media files; the check continues in a new run.' } });
  expect(safeFetch).toHaveBeenCalledTimes(1003);
  expect((await getStore().getDoc<MediaDeliveryReceipt>(path))!.checks).toHaveLength(1758);
  // The next run probes the origin once more and checks the remaining 242.
  vi.mocked(safeFetch).mockClear();
  const resumed = await preparePublicMediaDelivery('org', current, { reuseVerified: true });
  expect(resumed).toMatchObject({ ready: true, checked: 243, reused: 1757 });
  expect(safeFetch).toHaveBeenCalledTimes(243);
  if (!resumed.ready) return;
  expect(resumed.receipt!.checks.find(check => check.url === current.entries[5].cdn_url)!.verified_at).toBe(saved.checks.find(check => check.url === current.entries[5].cdn_url)!.verified_at);
  expect((await getStore().getDoc<MediaDeliveryReceipt>(path))!.checks).toHaveLength(2000);
});

it('saves the files verified before a failure, and checks the failing file again', async () => {
  const current = largeFixture(600);
  serve(current.entries[520].cdn_url, 'wrong bytes');
  expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true })).toMatchObject({ ready: false, pending: { issue: 'wrong_bytes', url: current.entries[520].cdn_url } });
  const saved = (await getStore().getDoc<MediaDeliveryReceipt>(mediaDeliveryReceiptPath('org', current.site_prefix)))!;
  expect(saved.checks.map(check => check.url)).not.toContain(current.entries[520].cdn_url);
  // Its group of six finished: 0–519 and 521.
  expect(saved.checks).toHaveLength(521);
  serve(current.entries[520].cdn_url, bytes); vi.mocked(safeFetch).mockClear();
  expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true })).toMatchObject({ ready: true, reused: 520, checked: 80 });
  expect(vi.mocked(safeFetch).mock.calls.map(([url]) => String(url))).toContain(current.entries[520].cdn_url);
});

it('keeps unreached earlier checks of published files in a partial receipt, with their own time, and drops unpublished ones', async () => {
  const current = largeFixture(300), path = mediaDeliveryReceiptPath('org', current.site_prefix), clock = vi.spyOn(Date, 'now');
  try {
    clock.mockReturnValue(1_800_000_000_000);
    expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true })).toMatchObject({ ready: true, checked: 300 });
    clock.mockReturnValue(1_800_000_060_000);
    // The next publication no longer publishes the last file.
    const next = { ...current, entries: current.entries.slice(0, 299) };
    let partial: MediaDeliveryReceipt | null = null;
    expect(await preparePublicMediaDelivery('org', next, { reuseVerified: true, onProgress: async ({ done }) => {
      if (done === 252) partial = await getStore().getDoc<MediaDeliveryReceipt>(path);
    } })).toMatchObject({ ready: true, checked: 1, reused: 298 });
    expect(partial!.checks).toHaveLength(299);
    expect(partial!.checks.every(check => check.verified_at === 1_800_000_000_000 || check.url === current.entries[0].cdn_url)).toBe(true);
    expect(partial!.checks.map(check => check.url)).not.toContain(current.entries[299].cdn_url);
  } finally { clock.mockRestore(); }
});

it('reports progress without saving receipts when reuse is off', async () => {
  const current = largeFixture(300);
  const progress: number[] = [];
  expect(await preparePublicMediaDelivery('org', current, { onProgress: async ({ done }) => { progress.push(done); } })).toMatchObject({ ready: true, checked: 300 });
  expect(progress).toEqual([0, 252]);
  expect(await getStore().getDoc(mediaDeliveryReceiptPath('org', current.site_prefix))).toBeNull();
});

it('stops a check at its per-run budget with its progress saved, and the next call with that progress finishes it', async () => {
  const entries = Array.from({ length: 20 }, (_, index) => ({ ...manifest().entries[0], cdn_url: `https://${host}/${index}.png` }));
  for (const entry of entries) serve(entry.cdn_url, bytes);
  const context = 'storage-and-routing-revision', now = Date.now();
  let saved: MediaDeliveryReceipt | null = null;
  const progress = async ({ checks }: { checks: Array<{ url: string; sha256: string; verified_at: number }> }) => { saved = { format: 1, context, checks: [...checks] }; };
  // Ten downloads end the second group of six.
  expect(await verifyPublicMediaDelivery(manifest({ entries }), null, { context, now, progress, budget: 10 })).toMatchObject({ ready: false, checked: 12,
    pending: { host, issue: 'checking', progress: { done: 12, total: 20 }, message: 'Checked 12 of 20 media files; the check continues in a new run.' } });
  expect(saved!.checks.map(check => check.url)).toEqual(entries.slice(0, 12).map(entry => entry.cdn_url));
  vi.mocked(safeFetch).mockClear();
  // One probe of the origin, then the eight files the first call did not reach.
  expect(await verifyPublicMediaDelivery(manifest({ entries }), null, { context, now, progress, budget: 10, previous: saved })).toMatchObject({ ready: true, checked: 9, reused: 11 });
  expect(safeFetch).toHaveBeenCalledTimes(9);
});

it('resolves each media host once per check, never across checks', async () => {
  const entries = Array.from({ length: 13 }, (_, index) => ({ ...manifest().entries[0], cdn_url: `https://${host}/${index}.png` }));
  for (const entry of entries) serve(entry.cdn_url, bytes);
  await verifyPublicMediaDelivery(manifest({ entries }));
  await verifyPublicMediaDelivery(manifest({ entries }));
  const caches = vi.mocked(safeFetch).mock.calls.map(([, , policy]) => policy?.addressCache);
  expect(caches).toHaveLength(26);
  expect(caches[0]).toBeDefined();
  // One cache for every request of a check (net-safe-fetch.test.ts: one lookup per host per cache), a new one for the next check.
  expect(new Set(caches.slice(0, 13)).size).toBe(1); expect(new Set(caches.slice(13)).size).toBe(1);
  expect(caches[13]).not.toBe(caches[0]);
});

it('names the thrown request error, and tells a reached request limit from a host that did not answer', async () => {
  const url = `https://${host}/photo.png`;
  state.responses.set(url, () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNRESET'), { code: 'ECONNRESET' }) }); });
  const failed = await verifyPublicMediaDelivery(manifest());
  expect(failed).toMatchObject({ ready: false, pending: { issue: 'unreachable', url, error: 'TypeError: fetch failed <- Error [ECONNRESET]: connect ECONNRESET' } });
  expect(failed.ready === false && failed.pending.message).toBe(`${host} did not answer ${url} (TypeError: fetch failed <- Error [ECONNRESET]: connect ECONNRESET).`);
  state.responses.set(url, () => { throw new Error('Too many subrequests.'); });
  const limited = await verifyPublicMediaDelivery(manifest());
  expect(limited).toMatchObject({ ready: false, pending: { issue: 'request_limit', error: 'Error: Too many subrequests.', progress: { done: 0, total: 1 } } });
  expect(limited.ready === false && limited.pending.message).toContain('the check continues in a new run');
});

it('resumes a domain preparation from its own progress only, never from the live receipt', async () => {
  const current = largeFixture(1500);
  const live = mediaDeliveryReceiptPath('org', current.site_prefix);
  // The live publication proved every file in two runs.
  expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true, domainRevision: 'd1' })).toMatchObject({ ready: false, pending: { issue: 'checking' } });
  expect(await preparePublicMediaDelivery('org', current, { reuseVerified: true, domainRevision: 'd1' })).toMatchObject({ ready: true });
  const liveReceipt = await getStore().getDoc<MediaDeliveryReceipt>(live);
  expect(liveReceipt!.checks).toHaveLength(1500);
  // The preparation downloads every file itself: 167 groups of six in its first run.
  vi.mocked(safeFetch).mockClear();
  const prepare = (preparation: string) => preparePublicMediaDelivery('org', current, { reuseVerified: false, preparation, domainRevision: 'd2' });
  expect(await prepare('publication-1')).toMatchObject({ ready: false, checked: 1002, pending: { issue: 'checking', progress: { done: 1002, total: 1500 } } });
  expect(safeFetch).toHaveBeenCalledTimes(1002);
  expect((await getStore().getDoc<MediaDeliveryReceipt>(mediaFreshCheckPath('org', current.site_prefix, 'publication-1')))!.checks).toHaveLength(1002);
  // Another preparation does not reuse it either.
  vi.mocked(safeFetch).mockClear();
  expect(await prepare('publication-2')).toMatchObject({ ready: false, checked: 1002 });
  expect(safeFetch).toHaveBeenCalledTimes(1002);
  // Its next run continues from its own progress: one probe and the 498 files it did not reach.
  vi.mocked(safeFetch).mockClear();
  expect(await prepare('publication-1')).toMatchObject({ ready: true, checked: 499, reused: 1001 });
  expect(safeFetch).toHaveBeenCalledTimes(499);
  // A finished preparation keeps no progress, and the live receipt was never touched.
  expect(await getStore().getDoc(mediaFreshCheckPath('org', current.site_prefix, 'publication-1'))).toBeNull();
  expect(await getStore().getDoc<MediaDeliveryReceipt>(live)).toEqual(liveReceipt);
  // A recovery check of the same publication also proves every file itself, without provisioning.
  state.writes.length = 0; vi.mocked(safeFetch).mockClear();
  expect(await checkPublicMediaDelivery('org', current, { preparation: 'publication-3', domainRevision: 'd2' })).toMatchObject({ ready: false, checked: 1002 });
  expect(await checkPublicMediaDelivery('org', current, { preparation: 'publication-3', domainRevision: 'd2' })).toMatchObject({ ready: true, checked: 499, reused: 1001 });
  expect(state.writes).toEqual([]); expect(safeFetch).toHaveBeenCalledTimes(1501);
});
