// Releasing a custom domain a customer-publishing site no longer serves. The
// decision is a pure function of fresh evidence and must fail closed; the
// release itself only clears this site's records and never writes to
// Cloudflare.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { domainHostClaimPath, siteDomainConfigPath, siteDomainHosts, type DomainConfiguration, type DomainHostClaim } from '../../lib/publishing/domain-config';
import type { ServingObservation } from '../../lib/publishing/serving-host';

// Public responses come from a fake network; Cloudflare from a fake provider that records every call.
const network = vi.hoisted(() => ({ respond: (() => { throw new Error('no network in tests'); }) as (url: URL, init?: RequestInit) => Response }));
vi.mock('../../lib/net/safe-fetch', async load => ({
  ...await load<object>(),
  createSafeFetch: () => (async (input: string | URL, init?: RequestInit) => network.respond(new URL(String(input)), init)) as typeof fetch,
}));
const cloudflare = vi.hoisted(() => ({ provider: vi.fn() }));
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({ cloudflareClient: async () => cloudflare.provider }));

import { decideDomainRelease, releaseSiteDomain, type DomainReleaseEvidence } from '../../lib/publishing/domain-release';
import { servedCustomDomain } from '../../lib/site-lifecycle';
import { ProviderError } from '../../lib/publishing/providers.mjs';

const own = 'a'.repeat(64), foreign = 'b'.repeat(64);
const marker = '/.well-known/typeroll/publication.json';

const observation = (over: Partial<ServingObservation> = {}): ServingObservation =>
  ({ host: 'typeroll.com', role: 'website', status: 'other_publication', http_status: 200, publication: foreign, provider_hint: null, ...over });
const evidence = (over: Partial<DomainReleaseEvidence> = {}): DomainReleaseEvidence => ({
  publishing_mode: 'customer_git', website_hosts: ['typeroll.com'], held_hosts: ['media.typeroll.com', 'typeroll.com', 'www.typeroll.com'],
  traffic_switch_in_progress: false, publication_in_progress: false, observations: [observation()], own_publications: [own], history_complete: true,
  pages: [{ host: 'typeroll.com', account_id: 'acc', project: 'tr-org-site', status: 'project_missing' }], ...over,
});
const refusal = (input: DomainReleaseEvidence) => {
  const decision = decideDomainRelease(input);
  return decision.allowed ? null : decision.code;
};

describe('decideDomainRelease', () => {
  it('allows a release when another publication answers and the Pages project is gone', () => {
    expect(decideDomainRelease(evidence())).toEqual({ allowed: true, nothing_held: false });
  });

  it('allows a release when another host answers and the Pages custom domain is missing', () => {
    expect(decideDomainRelease(evidence({ observations: [observation({ status: 'other_host', publication: null })],
      pages: [{ host: 'typeroll.com', account_id: 'acc', project: 'tr-org-site', status: 'missing' }] }))).toMatchObject({ allowed: true });
  });

  it('refuses an inconclusive check of the website host, or no check at all', () => {
    expect(refusal(evidence({ observations: [observation({ status: 'inconclusive', publication: null, error: 'fetch failed' })] }))).toBe('domain_release_inconclusive');
    expect(refusal(evidence({ observations: [] }))).toBe('domain_release_inconclusive');
  });

  it('refuses while the host still serves this site', () => {
    expect(refusal(evidence({ observations: [observation({ status: 'serving', publication: own })] }))).toBe('domain_still_serving_site');
    // An older publication of this site is still this site.
    expect(refusal(evidence({ observations: [observation({ publication: own })] }))).toBe('domain_still_serving_site');
    // So is a redirect host that answers with one of its publications.
    expect(refusal(evidence({ observations: [observation(), observation({ host: 'www.typeroll.com', role: 'redirect', publication: own })] }))).toBe('domain_still_serving_site');
  });

  it('refuses another publication it cannot prove foreign', () => {
    expect(refusal(evidence({ history_complete: false }))).toBe('domain_release_unproven');
    expect(refusal(evidence({ observations: [observation({ publication: null })] }))).toBe('domain_release_unproven');
  });

  it('refuses while the Pages project still has the custom domain, or cannot be read', () => {
    expect(refusal(evidence({ pages: [{ host: 'typeroll.com', account_id: 'acc', project: 'p', status: 'attached', domain_status: 'deactivated' }] }))).toBe('pages_domain_attached');
    expect(refusal(evidence({ pages: [{ host: 'typeroll.com', account_id: 'acc', project: 'p', status: 'unknown', error: 'Cloudflare returned HTTP 403' }] }))).toBe('pages_domain_unreadable');
    expect(refusal(evidence({ pages: [] }))).toBe('pages_domain_unreadable');
  });

  it('refuses hosted sites with a pointer to remove_domain', () => {
    const decision = decideDomainRelease(evidence({ publishing_mode: 'hosted' }));
    expect(decision).toMatchObject({ allowed: false, code: 'domain_release_hosted_site', message: expect.stringContaining('remove_domain') });
  });

  it('refuses during a publication or a traffic switch', () => {
    expect(refusal(evidence({ publication_in_progress: true }))).toBe('publication_in_progress');
    expect(refusal(evidence({ traffic_switch_in_progress: true }))).toBe('domain_cutover_in_progress');
  });

  it('checks every website host, and has nothing to do when nothing is held', () => {
    expect(refusal(evidence({ website_hosts: ['typeroll.com', 'old.example'] }))).toBe('domain_release_inconclusive');
    expect(decideDomainRelease(evidence({ website_hosts: [], held_hosts: [] }))).toEqual({ allowed: true, nothing_held: true });
    expect(refusal(evidence({ website_hosts: [], held_hosts: ['media.example.com'] }))).toBe('domain_release_no_custom_domain');
  });
});

describe('releaseSiteDomain', () => {
  const ORG = 'org', SITE = 'site', OTHER = 'other';
  const hosts = { website_host: 'typeroll.com', media_host: 'media.typeroll.com', media_path_prefix: '', redirect_hosts: ['www.typeroll.com'] };
  const configPath = siteDomainConfigPath(ORG, SITE);
  const store = () => getStore();

  /** The Cloudflare reads of a project that no longer exists; any write fails the test. */
  const projectGone = async (route: string, options?: { method?: string; missing?: boolean }) => {
    if (options?.method && options.method !== 'GET') throw new Error(`unexpected Cloudflare write ${options.method} ${route}`);
    if (route === '/accounts/acc/pages/projects') return [{ name: 'tr-org-unrelated' }];
    if (options?.missing) return null;
    throw new Error(`unexpected Cloudflare read ${route}`);
  };
  const foreignPublication = (url: URL) => url.pathname === marker
    ? Response.json({ id: foreign }, { headers: { 'x-typeroll-publication': foreign } })
    : url.hostname === 'www.typeroll.com' ? new Response(null, { status: 301, headers: { location: `https://typeroll.com${url.pathname}${url.search}` } })
      : new Response(null, { headers: { 'x-typeroll-publication': foreign } });

  beforeEach(async () => {
    makeTmpFixtures(); await resetDatastore(); vi.clearAllMocks();
    network.respond = foreignPublication;
    cloudflare.provider.mockImplementation(projectGone);
    const s = store();
    await s.setDoc(paths.site(ORG, SITE), { name: 'CMS', publishing_mode: 'customer_git', domain: 'typeroll.com', domain_status: 'live', domain_verified_at: '2026-11-01T00:00:00.000Z' });
    await s.setDoc(configPath, { revision: 'r1', desired: hosts, active: hosts, media_aliases: [], dns_mode: 'automatic', state: 'live', www_redirect: true,
      published: { hosts, dns_mode: 'automatic', publication_id: own, job_id: 'job1' },
      previous_hosts: [{ host: 'site-old.sites.example', target_host: 'typeroll.com', mode: 'redirect', status: 'verified', message: 'ok' }],
      serving_check: { status: 'other_publication', publication_id: own, website_host: 'typeroll.com', job_id: 'job1', live_at: '2026-11-01T00:00:00.000Z', checked_at: null, next_check_at: null, hosts: [] } } satisfies DomainConfiguration);
    await s.setDoc(paths.deploy(ORG, SITE, 'job1'), { status: 'succeeded', git_publication: { publication_id: own } });
    await s.setDoc(`${paths.site(ORG, SITE)}/publishing_targets/main`, { job_id: null, lease_id: null, lease_until: 0,
      last_publication: { publication_id: own, account_id: 'acc', project: 'tr-org-site', hosting_group_id: 'default', website_host: 'typeroll.com' } });
    await s.setDoc(`${paths.site(ORG, SITE)}/publishing_origins/o1`, { origin: 'https://typeroll.com', expires_at: null });
    await s.setDoc(`${paths.site(ORG, SITE)}/publishing_origins/o2`, { origin: 'https://site-old.sites.example', expires_at: null });
    // Another site of the same organization shares the media host under another prefix.
    await s.setDoc(paths.site(ORG, OTHER), { name: 'Other', publishing_mode: 'customer_git', domain: 'other.example', domain_status: 'live' });
    const otherHosts = { website_host: 'other.example', media_host: 'media.typeroll.com', media_path_prefix: '/other' };
    await s.setDoc(siteDomainConfigPath(ORG, OTHER), { revision: 'o1', desired: otherHosts, active: otherHosts, media_aliases: [], dns_mode: 'automatic', state: 'live' } satisfies DomainConfiguration);
    for (const host of ['typeroll.com', 'www.typeroll.com']) {
      await s.setDoc(domainHostClaimPath(ORG, host), { host, holders: [{ site_id: SITE, claim_id: `c-${host}`, exclusive: true, media_path_prefix: null, claimed_at: 1, confirmed: true }] } satisfies DomainHostClaim);
    }
    await s.setDoc(domainHostClaimPath(ORG, 'media.typeroll.com'), { host: 'media.typeroll.com', holders: [
      { site_id: SITE, claim_id: 'c-media', exclusive: false, media_path_prefix: '', claimed_at: 1, confirmed: true },
      { site_id: OTHER, claim_id: 'c-other', exclusive: false, media_path_prefix: '/other', claimed_at: 1, confirmed: true },
    ] } satisfies DomainHostClaim);
  });

  it('releases a domain that moved to another site, clearing only this site and never writing to Cloudflare', async () => {
    const otherBefore = { site: await store().getDoc(paths.site(ORG, OTHER)), config: await store().getDoc(siteDomainConfigPath(ORG, OTHER)) };
    const result = await releaseSiteDomain(ORG, SITE, { confirm_website_host: 'typeroll.com', reason: 'Moved to the typeroll org' }, 'user-1');
    expect(result).toMatchObject({ released: true, released_hosts: ['media.typeroll.com', 'site-old.sites.example', 'typeroll.com', 'www.typeroll.com'],
      previous: { domain: 'typeroll.com', domain_status: 'live', domain_verified_at: '2026-11-01T00:00:00.000Z' } });

    const site = await store().getDoc<any>(paths.site(ORG, SITE));
    expect(site).toMatchObject({ domain: null, domain_status: null, domain_verified_at: null, name: 'CMS' });
    expect(servedCustomDomain(ORG, { id: SITE, ...site })).toBeNull();

    const config = (await store().getDoc<DomainConfiguration>(configPath))!;
    expect(config).toMatchObject({ state: 'unconfigured', desired: { website_host: null, media_host: null, media_path_prefix: '' }, active: null, published: null,
      media_aliases: [], previous_hosts: [], serving_check: null, candidate: null, dns_mode: 'automatic', www_redirect: true });
    expect(config.revision).not.toBe('r1');
    const held = siteDomainHosts(config);
    expect([...held.exclusive, ...held.media]).toEqual([]);

    // This site's claims are gone; the other site keeps its own entry in the shared media claim.
    expect(await store().getDoc<DomainHostClaim>(domainHostClaimPath(ORG, 'typeroll.com'))).toMatchObject({ holders: [] });
    expect((await store().getDoc<DomainHostClaim>(domainHostClaimPath(ORG, 'media.typeroll.com')))!.holders.map(holder => holder.site_id)).toEqual([OTHER]);
    // Runtime origins of released hosts are removed.
    expect((await store().listDocs<{ origin: string }>(`${paths.site(ORG, SITE)}/publishing_origins`)).map(item => item.origin)).toEqual([]);

    // The other site is untouched.
    expect(await store().getDoc(paths.site(ORG, OTHER))).toEqual(otherBefore.site);
    expect(await store().getDoc(siteDomainConfigPath(ORG, OTHER))).toEqual(otherBefore.config);

    // Only reads reached Cloudflare.
    for (const [, options] of cloudflare.provider.mock.calls) expect(options?.method ?? 'GET').toBe('GET');

    // The release record keeps what was cleared and why.
    const record = await store().getDoc<any>(paths.domainRelease(ORG, result.release_id!));
    expect(record).toMatchObject({ status: 'completed', site_id: SITE, actor: 'user-1', reason: 'Moved to the typeroll org',
      previous: { site: { domain: 'typeroll.com', domain_status: 'live' }, host_claims: ['media.typeroll.com', 'typeroll.com', 'www.typeroll.com'],
        publishing_origins: ['https://site-old.sites.example', 'https://typeroll.com'], domain_configuration: { revision: 'r1', published: { publication_id: own } } },
      evidence: { history_complete: true, pages: [{ status: 'project_missing' }] } });
  });

  it('reports what a dry run would release without changing anything', async () => {
    const before = await store().getDoc(configPath);
    const result = await releaseSiteDomain(ORG, SITE, { dry_run: true }, 'user-1');
    expect(result).toMatchObject({ released: false, dry_run: true, would_release: ['media.typeroll.com', 'site-old.sites.example', 'typeroll.com', 'www.typeroll.com'],
      evidence: { website_hosts: ['typeroll.com'], observations: [{ host: 'typeroll.com', status: 'other_publication', own_publication: false }, { host: 'www.typeroll.com', role: 'redirect' }] } });
    expect(await store().getDoc(configPath)).toEqual(before);
    expect(await store().listDocs(paths.domainReleases(ORG))).toEqual([]);
  });

  it('requires the website host as confirmation', async () => {
    await expect(releaseSiteDomain(ORG, SITE, {}, 'user-1')).rejects.toMatchObject({ status: 400, code: 'confirm_website_host_mismatch' });
    await expect(releaseSiteDomain(ORG, SITE, { confirm_website_host: 'other.example' }, 'user-1')).rejects.toMatchObject({ code: 'confirm_website_host_mismatch' });
    expect(await store().getDoc(paths.site(ORG, SITE))).toMatchObject({ domain: 'typeroll.com' });
  });

  it('refuses and changes nothing while the Pages project still has the domain', async () => {
    cloudflare.provider.mockImplementation(async (route: string) => {
      if (route === '/accounts/acc/pages/projects') return [{ name: 'tr-org-site' }];
      if (route === '/accounts/acc/pages/projects/tr-org-site') return { name: 'tr-org-site' };
      return { name: 'typeroll.com', status: 'deactivated' };
    });
    await expect(releaseSiteDomain(ORG, SITE, { confirm_website_host: 'typeroll.com' }, 'user-1'))
      .rejects.toMatchObject({ status: 409, code: 'pages_domain_attached', details: { evidence: { pages: [{ status: 'attached', domain_status: 'deactivated' }] } } });
    expect(await store().getDoc(paths.site(ORG, SITE))).toMatchObject({ domain: 'typeroll.com', domain_status: 'live' });
    expect(await store().getDoc(configPath)).toMatchObject({ revision: 'r1', state: 'live' });
  });

  it('refuses when Cloudflare cannot be read or the host cannot be checked', async () => {
    cloudflare.provider.mockImplementation(async () => { throw new ProviderError('Cloudflare', 403); });
    await expect(releaseSiteDomain(ORG, SITE, { confirm_website_host: 'typeroll.com' }, 'user-1')).rejects.toMatchObject({ code: 'pages_domain_unreadable' });
    cloudflare.provider.mockImplementation(projectGone);
    network.respond = () => { throw new TypeError('fetch failed'); };
    await expect(releaseSiteDomain(ORG, SITE, { confirm_website_host: 'typeroll.com' }, 'user-1')).rejects.toMatchObject({ code: 'domain_release_inconclusive' });
    expect(await store().getDoc(paths.site(ORG, SITE))).toMatchObject({ domain: 'typeroll.com' });
  });

  it('refuses while the host still serves one of this site\'s publications', async () => {
    network.respond = url => url.pathname === marker ? Response.json({ id: own }) : new Response(null, { headers: { 'x-typeroll-publication': own } });
    await expect(releaseSiteDomain(ORG, SITE, { confirm_website_host: 'typeroll.com' }, 'user-1')).rejects.toMatchObject({ code: 'domain_still_serving_site' });
  });

  it('refuses a foreign-looking publication when the history does not cover the published one', async () => {
    await store().deleteDoc(paths.deploy(ORG, SITE, 'job1'));
    await expect(releaseSiteDomain(ORG, SITE, { confirm_website_host: 'typeroll.com' }, 'user-1')).rejects.toMatchObject({ code: 'domain_release_unproven' });
  });

  it('refuses hosted sites and points at remove_domain', async () => {
    await store().updateDoc(paths.site(ORG, SITE), { publishing_mode: 'hosted' });
    await expect(releaseSiteDomain(ORG, SITE, { confirm_website_host: 'typeroll.com' }, 'user-1'))
      .rejects.toMatchObject({ status: 409, code: 'domain_release_hosted_site', message: expect.stringContaining('remove_domain') });
  });

  it('is a no-op once nothing is held', async () => {
    await releaseSiteDomain(ORG, SITE, { confirm_website_host: 'typeroll.com' }, 'user-1');
    expect(await releaseSiteDomain(ORG, SITE, { confirm_website_host: 'typeroll.com' }, 'user-1')).toMatchObject({ released: false, released_hosts: [] });
  });
});
