import { beforeEach, expect, it, vi } from 'vitest';
import { previousWebsiteHosts, previousHostSummary, readPreviousHosts, preparePreviousHosts, checkPreviousHost, retirePreviousHosts } from '../../lib/publishing/previous-hosts';
import { ProviderError } from '../../lib/publishing/providers.mjs';
import { getStore } from '../../lib/datastore';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
const mocks = vi.hoisted(() => ({ provider: vi.fn(), ownership: vi.fn() }));
vi.mock('../../lib/publishing/hosting-dns', () => ({ hostingDns: async () => ({ provider: mocks.provider, accountId: 'account', groupId: 'default' }) }));
vi.mock('../../lib/publishing/cloudflare-account-claims', () => ({ assertTrafficNotOwnedByOtherOrganization: mocks.ownership }));
vi.mock('../../lib/publishing/domain-cutover-journal', () => ({ journaledDomainProvider: (provider: any) => provider, recordDomainCutover: async () => {} }));
const old = 'site-123.sites.example.com';
const target = 'www.example.com';
const config: any = { active: { website_host: old }, media_aliases: [{ website_host: old, media_host: 'media.example.com' }, { website_host: 'deployment.project.pages.dev' }], previous_hosts: [] };
beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  mocks.provider.mockReset(); mocks.ownership.mockReset();
  mocks.provider.mockImplementation(async route => {
    if (route.startsWith('/zones?')) return [{ id: 'zone', name: 'example.com', status: 'active', account: { id: 'account' } }];
    if (route.includes('/dns_records')) return [{ id: 'dns', name: old, type: 'CNAME', content: 'project.pages.dev', proxied: true }];
    if (route.includes('/rulesets')) return null;
    throw Error(`Unexpected provider call ${route}`);
  });
});

it('finishes legacy retirement during normal publication without touching DNS or existing rules', async () => {
  const [prepared] = await preparePreviousHosts('org', 'default', [old], target, vi.fn().mockResolvedValue({ status: 'active' }), 'account', 'project');
  const original = mocks.provider.getMockImplementation()!;
  const jobPath = 'organizations/org/sites/site/deploys/job';
  let ruleset: any = { id: 'ruleset', rules: [{ ref: 'customer-rule', enabled: true }] };
  mocks.provider.mockImplementation(async (route, options) => {
    if (!route.includes('/rulesets')) return original(route, options);
    if (!options?.method) return structuredClone(ruleset);
    expect(await getStore().getDoc(`${jobPath}/previous_host_writes/${prepared.redirect!.rule.ref}`)).toMatchObject({ state: 'prepared', publication_id: 'publication' });
    expect(route).toBe('/zones/zone/rulesets/ruleset/rules');
    expect(options.method).toBe('POST');
    ruleset.rules.push(options.body);
    return { id: 'created' };
  });
  const fetcher = vi.fn(async (input: any) => new Response(null, { status: 301, headers: { location: String(input).replace(old, target) } }));
  for (let i = 0; i < 2; i++) expect(await retirePreviousHosts('org', 'site', 'default', 'publication', [old], target, [prepared], true, fetcher, jobPath)).toMatchObject([{ mode: 'redirect', status: 'verified' }]);
  expect(mocks.provider.mock.calls.filter(([, options]) => options?.method)).toHaveLength(1);
  expect(ruleset.rules[0]).toEqual({ ref: 'customer-rule', enabled: true });
  expect(await getStore().getDoc(`${jobPath}/previous_host_writes/${prepared.redirect!.rule.ref}`)).toMatchObject({ state: 'submitted', target_host: target });
});
it('keeps previous website hosts distinct from media aliases, current host and Pages addresses', () => {
  expect(previousWebsiteHosts(config, target, old)).toEqual([old]);
  expect(previousWebsiteHosts(config, old)).toEqual([]);
  expect(previousHostSummary({ ...config, active: { website_host: target } })).toEqual([expect.objectContaining({ host: old, status: 'pending' })]);
});
it('prepares a deep temporary host using its active Pages certificate without a DNS or rule write', async () => {
  const pages = vi.fn().mockResolvedValue({ status: 'active' });
  const [prepared] = await preparePreviousHosts('org', 'default', [old], target, pages, 'account', 'project');
  expect(prepared.redirect).toMatchObject({ hostname: old, certificate_ready: true, requirements: [], rule: { status_code: 301, preserve_query_string: true } });
  expect(mocks.provider.mock.calls.every(([, options]) => !options?.method)).toBe(true);
});
it('uses noindex fallback when redirect rule access is denied without pretending it was verified', async () => {
  const original = mocks.provider.getMockImplementation()!;
  mocks.provider.mockImplementation(async (route, options) => { if (route.includes('/rulesets')) throw new ProviderError('cloudflare', 403, [10000]); return original(route, options); });
  const [prepared] = await preparePreviousHosts('org', 'default', [old], target, vi.fn().mockResolvedValue({ status: 'active' }), 'account', 'project');
  expect(prepared.redirect).toBeNull();
  expect(prepared.message).toContain('noindex');
});
it('recognizes a real 301 with an identical path and query string', async () => {
  const fetcher = vi.fn(async input => new Response(null, { status: 301, headers: { location: String(input).replace(old, target) } }));
  expect(await checkPreviousHost(old, target, 'publication', fetcher)).toMatchObject({ mode: 'redirect', status: 'verified' });
  expect(String(fetcher.mock.calls[0][0])).toContain('?typeroll_redirect_check=publication');
});
it('accepts noindex fallback only from the exact artifact and reports a visible warning', async () => {
  const fetcher = vi.fn(async () => new Response('page', { headers: { 'x-robots-tag': 'noindex, nofollow', 'x-typeroll-publication': 'publication' } }));
  expect(await checkPreviousHost(old, target, 'publication', fetcher)).toMatchObject({ mode: 'noindex', status: 'warning' });
  await expect(checkPreviousHost(old, target, 'different', fetcher)).rejects.toMatchObject({ code: 'previous_host_unprotected' });
});
it('rejects indexable copies, wrong redirects and redirects that lose query parameters', async () => {
  for (const fetcher of [
    vi.fn(async () => new Response('<meta name="robots" content="index,follow">')),
    vi.fn(async () => new Response(null, { status: 301, headers: { location: `https://${target}/` } })),
    vi.fn(async (input: any) => new Response(null, { status: 301, headers: { location: String(input).replace(old, target).split('?')[0] } })),
  ]) await expect(checkPreviousHost(old, target, 'publication', fetcher)).rejects.toMatchObject({ code: 'previous_host_unprotected' });
});

it('does not mutate DNS or rules on verification-only recovery', async () => {
  const [prepared] = await preparePreviousHosts('org', 'default', [old], target, vi.fn().mockResolvedValue({ status: 'active' }), 'account', 'project');
  mocks.provider.mockClear();
  const fetcher = vi.fn(async (input: any) => new Response(null, { status: 301, headers: { location: String(input).replace(old, target) } }));
  expect(await retirePreviousHosts('org', 'site', 'default', 'publication', [old], target, [prepared], false, fetcher)).toMatchObject([{ status: 'verified' }]);
  expect(mocks.provider).not.toHaveBeenCalled();
});
it('refuses to redirect an address whose DNS changed after approval', async () => {
  const [prepared] = await preparePreviousHosts('org', 'default', [old], target, vi.fn().mockResolvedValue({ status: 'active' }), 'account', 'project');
  mocks.provider.mockReset().mockResolvedValue([{ id: 'other', type: 'CNAME', name: old, content: 'different.pages.dev', proxied: true }]);
  await expect(retirePreviousHosts('org', 'site', 'default', 'publication', [old], target, [prepared], true)).rejects.toMatchObject({ code: 'dns_revision_conflict' });
  expect(mocks.provider.mock.calls.every(([, options]) => !options?.method)).toBe(true);
});
it('a provider refusal leaves a verified noindex warning instead of falsely reporting a redirect', async () => {
  const [prepared] = await preparePreviousHosts('org', 'default', [old], target, vi.fn().mockResolvedValue({ status: 'active' }), 'account', 'project');
  const original = mocks.provider.getMockImplementation()!;
  mocks.provider.mockImplementation(async (route, options) => {
    if (options?.method) throw new ProviderError('Cloudflare', 400, [10000]);
    return original(route, options);
  });
  const fetcher = vi.fn(async () => new Response('page', { headers: { 'x-robots-tag': 'noindex, nofollow', 'x-typeroll-publication': 'publication' } }));
  expect(await retirePreviousHosts('org', 'site', 'default', 'publication', [old], target, [prepared], true, fetcher)).toMatchObject([{ mode: 'noindex', status: 'warning' }]);
});


it('refreshes stale Publishing warnings after redirect propagation without provider writes', async () => {
  const input = { ...config, active: { website_host: target }, published: { publication_id: 'publication', hosts: { website_host: target } },
    previous_hosts: [{ host: old, target_host: target, mode: 'noindex', status: 'warning', message: 'Waiting for propagation' }] };
  const fetcher = vi.fn(async (url: any) => new Response(null, { status: 301, headers: { location: String(url).replace(old, target) } }));
  expect(await readPreviousHosts(input, fetcher)).toMatchObject([{ mode: 'redirect', status: 'verified' }]);
  expect(input.previous_hosts[0].status).toBe('warning');
  expect(mocks.provider).not.toHaveBeenCalled();
  expect(await readPreviousHosts(input, vi.fn().mockRejectedValue(new Error('Offline')))).toMatchObject([{ status: 'pending', message: 'Offline' }]);
});

it('reports the active address of a prepared domain change as waiting for the switch, not as needing repair', async () => {
  const input = { ...config, state: 'preparing', active: { website_host: old }, published: { publication_id: 'candidate', hosts: { website_host: target } } };
  const fetcher = vi.fn(async () => new Response('page', { headers: { 'x-robots-tag': 'noindex, nofollow', 'x-typeroll-publication': 'candidate' } }));
  expect(await readPreviousHosts(input as any, fetcher)).toMatchObject([{ host: old, mode: 'noindex', status: 'pending', next_action: null,
    message: `Serves the prepared publication with noindex until the switch. The approved switch adds its 301 to ${target}.` }]);
  expect(await readPreviousHosts({ ...input, state: 'live' } as any, fetcher)).toMatchObject([{ status: 'warning', next_action: 'repair_previous_host_redirects' }]);
});

// After a hosting migration the previous address stays on the old project, which serves the copied publication.
const retained = [{ migration_id: 'migration', hosting_group_id: 'default', account_id: 'old-account', project: 'oldproj', publication_id: 'copied' }];
const oldNoindex = () => vi.fn(async () => new Response('page', { headers: { 'x-robots-tag': 'noindex, nofollow', 'x-typeroll-publication': 'copied' } }));
it('accepts the noindex of the publication a hosting migration\'s old project still serves, and no other', async () => {
  await expect(checkPreviousHost(old, target, 'current', oldNoindex())).rejects.toMatchObject({ code: 'previous_host_unprotected' });
  expect(await checkPreviousHost(old, target, 'current', oldNoindex(), retained)).toMatchObject({ mode: 'noindex', status: 'warning',
    retained_by: { migration_id: 'migration', project: 'oldproj' }, message: expect.stringContaining('until the hosting migration\'s cleanup') });
  const indexable = vi.fn(async () => new Response('page', { headers: { 'x-typeroll-publication': 'copied' } }));
  await expect(checkPreviousHost(old, target, 'current', indexable, retained)).rejects.toMatchObject({ code: 'previous_host_unprotected', message: expect.stringContaining('old project of the hosting migration') });
  const input = { ...config, active: { website_host: target }, published: { publication_id: 'current', hosts: { website_host: target } },
    previous_hosts: [{ host: old, target_host: target, mode: 'noindex', status: 'warning', message: 'recorded', issue: { code: 'redirect_permission_missing', message: 'No Single Redirect access.', remedy: 'Grant it.' } }] };
  const [read] = await readPreviousHosts(input, oldNoindex(), retained);
  expect(read).toMatchObject({ status: 'warning', next_action: 'repair_previous_host_redirects', issue: { code: 'redirect_permission_missing' } });
  expect(read.message).toBe('No Single Redirect access. The old address stays on the old Pages project oldproj until the hosting migration\'s cleanup removes that project, and is blocked from indexing there.');
});
it('prepares the 301 of an address the old project still holds, with ownership checked against that project', async () => {
  mocks.provider.mockImplementation(async route => {
    if (route.startsWith('/zones?')) return [{ id: 'zone', name: 'example.com', status: 'active', account: { id: 'account' } }];
    if (route.includes('/dns_records')) return [{ id: 'dns', name: old, type: 'CNAME', content: 'oldproj.pages.dev', proxied: true }];
    if (route.includes('/rulesets')) return null;
    throw Error(`Unexpected provider call ${route}`);
  });
  const current = vi.fn().mockResolvedValue(null);
  const oldPages = vi.fn().mockResolvedValue({ status: 'active' });
  const [without] = await preparePreviousHosts('org', 'group-b', [old], target, current, 'new-account', 'newproj');
  expect(without.redirect).toBeNull();
  const [prepared] = await preparePreviousHosts('org', 'group-b', [old], target, current, 'new-account', 'newproj', [{ pages: oldPages, account: 'old-account', project: 'oldproj' }]);
  expect(oldPages).toHaveBeenCalledWith(`/accounts/old-account/pages/projects/oldproj/domains/${old}`, { missing: true });
  expect(prepared.redirect).toMatchObject({ hostname: old, rule: { status_code: 301 } });
  expect(mocks.ownership).toHaveBeenLastCalledWith('org', 'account', expect.any(Array), { project: 'oldproj' });
  // An old project that cannot be read holds nothing; the address keeps its noindex.
  const [unreadable] = await preparePreviousHosts('org', 'group-b', [old], target, current, 'new-account', 'newproj', [{ pages: vi.fn().mockRejectedValue(new ProviderError('Cloudflare', 403, [10000])), account: 'old-account', project: 'oldproj' }]);
  expect(unreadable.redirect).toBeNull();
});
it('records an unprotected address only when maintenance tolerates it', async () => {
  const indexable = vi.fn(async () => new Response('page'));
  await expect(retirePreviousHosts('org', 'site', 'default', 'publication', [old], target, [], false, indexable)).rejects.toMatchObject({ code: 'previous_host_unprotected' });
  expect(await retirePreviousHosts('org', 'site', 'default', 'publication', [old], target, [], false, indexable, undefined, { tolerateUnprotected: true }))
    .toMatchObject([{ host: old, status: 'pending', next_action: 'repair_previous_host_redirects', message: expect.stringContaining('neither redirected') }]);
});
it('tells a removed project\'s address apart: redirected, gone or still served', async () => {
  const { observeRemovedPreviousHost } = await import('../../lib/publishing/previous-hosts');
  expect(await observeRemovedPreviousHost(old, target, 'p', vi.fn(async (input: any) => new Response(null, { status: 301, headers: { location: String(input).replace(old, target) } })))).toBe('redirect');
  expect(await observeRemovedPreviousHost(old, target, 'p', vi.fn().mockRejectedValue(new Error('getaddrinfo ENOTFOUND')))).toBe('gone');
  expect(await observeRemovedPreviousHost(old, target, 'p', vi.fn(async () => new Response('missing', { status: 404 })))).toBe('gone');
  expect(await observeRemovedPreviousHost(old, target, 'p', vi.fn(async () => new Response('page')))).toBe('served');
});
it('no longer lists an address retired by a hosting migration\'s cleanup', () => {
  const input = { ...config, active: { website_host: target }, retired_previous_hosts: [{ host: old, retired_at: '2026-12-13T00:00:00Z', migration_id: 'm', project: 'oldproj' }] };
  expect(previousWebsiteHosts(input, target)).toEqual([]);
  expect(previousHostSummary(input)).toEqual([]);
});
