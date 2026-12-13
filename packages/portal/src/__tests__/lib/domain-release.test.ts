// Releasing a custom domain a customer-publishing site no longer serves. The
// decision is a pure function of fresh evidence and must fail closed; the
// release itself only clears this site's records and never writes to
// Cloudflare.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { paths, type Site } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { domainHostClaimPath, siteDomainConfigPath, siteDomainHosts, type DomainConfiguration, type DomainHostClaim } from '../../lib/publishing/domain-config';
import type { ServingObservation } from '../../lib/publishing/serving-host';
import type { HostDnsProof } from '../../lib/publishing/host-dns-proof';

// Public responses come from a fake network; Cloudflare from a fake provider that records every call.
const network = vi.hoisted(() => ({ respond: (() => { throw new Error('no network in tests'); }) as (url: URL, init?: RequestInit) => Response }));
vi.mock('../../lib/net/safe-fetch', async load => ({
  ...await load<object>(),
  createSafeFetch: () => (async (input: string | URL, init?: RequestInit) => network.respond(new URL(String(input)), init)) as typeof fetch,
}));
const cloudflare = vi.hoisted(() => ({ provider: vi.fn() }));
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({ cloudflareClient: async () => cloudflare.provider }));

import { checkDomainReleaseSnapshot, decideDomainRelease, releaseSiteDomain, snapshotDomainRelease, type DomainReleaseEvidence } from '../../lib/publishing/domain-release';
import { servedCustomDomain } from '../../lib/site-lifecycle';
import { ProviderError } from '../../lib/publishing/providers.mjs';

const own = 'a'.repeat(64), foreign = 'b'.repeat(64);
const marker = '/.well-known/typeroll/publication.json';

const observation = (over: Partial<ServingObservation> = {}): ServingObservation =>
  ({ host: 'typeroll.com', role: 'website', status: 'other_publication', http_status: 200, publication: foreign, provider_hint: null, ...over });
const evidence = (over: Partial<DomainReleaseEvidence> = {}): DomainReleaseEvidence => ({
  publishing_mode: 'customer_git', website_hosts: ['typeroll.com'], held_hosts: ['media.typeroll.com', 'old.example', 'typeroll.com', 'www.typeroll.com'],
  custom_hosts: ['media.typeroll.com', 'old.example', 'typeroll.com', 'www.typeroll.com'],
  traffic_switch_in_progress: false, publications_in_progress: [], observations: [observation()], own_publications: [own], history_complete: true,
  pages: [{ account_id: 'acc', project: 'tr-org-site', status: 'project_missing', attached: [] }], ...over,
});
const refusal = (input: DomainReleaseEvidence) => {
  const decision = decideDomainRelease(input);
  return decision.allowed ? null : decision.code;
};
const readProject = (attached: Array<{ host: string; status: string | null }> = []) => ({ account_id: 'acc', project: 'tr-org-site', status: 'read' as const, attached });

describe('decideDomainRelease', () => {
  it('allows a release when another publication answers and the Pages project is gone', () => {
    expect(decideDomainRelease(evidence())).toEqual({ allowed: true, nothing_held: false });
  });

  it('allows a release when another host answers and no held host is a Pages custom domain', () => {
    expect(decideDomainRelease(evidence({ observations: [observation({ status: 'other_host', publication: null, http_status: 200 })],
      pages: [readProject([{ host: 'unrelated.example', status: 'active' }])] }))).toMatchObject({ allowed: true });
  });

  it('refuses an inconclusive check of the website host, or no check at all', () => {
    expect(refusal(evidence({ observations: [observation({ status: 'inconclusive', publication: null, error: 'fetch failed' })] }))).toBe('domain_release_inconclusive');
    expect(refusal(evidence({ observations: [] }))).toBe('domain_release_inconclusive');
  });

  it('treats a host without any HTTP answer as unserved only when DNS conclusively resolves it to nothing', () => {
    const unanswered = observation({ status: 'inconclusive', http_status: null, publication: null, error: 'Destination host could not be resolved' });
    const proof = (status: HostDnsProof['status']): HostDnsProof => ({ host: 'typeroll.com', status, sources: [{ source: 'Cloudflare DNS', kind: 'resolver', result: status === 'unresolved' ? 'none' : 'error', detail: 'A NXDOMAIN' }] });
    expect(decideDomainRelease(evidence({ observations: [unanswered], dns: [proof('unresolved')] }))).toEqual({ allowed: true, nothing_held: false });
    for (const status of ['unknown', 'resolves'] as const) {
      const decision = decideDomainRelease(evidence({ observations: [unanswered], dns: [proof(status)] }));
      expect(decision).toMatchObject({ allowed: false, code: 'domain_release_inconclusive', message: expect.stringContaining('Cloudflare DNS: A NXDOMAIN') });
    }
    expect(refusal(evidence({ observations: [unanswered] }))).toBe('domain_release_inconclusive');
    // An answer of any kind means the host resolves: the proof is not consulted.
    expect(refusal(evidence({ observations: [observation({ status: 'inconclusive', http_status: 502, publication: null })], dns: [proof('unresolved')] }))).toBe('domain_release_inconclusive');
    // The same for a custom previous address.
    expect(decideDomainRelease(evidence({ observations: [observation(), { ...unanswered, host: 'old.example', role: 'redirect' }], dns: [{ ...proof('unresolved'), host: 'old.example' }] }))).toMatchObject({ allowed: true });
  });

  it('treats an access refusal or rate limit without a known provider as inconclusive, not as another host', () => {
    for (const http_status of [401, 403, 429]) {
      expect(refusal(evidence({ observations: [observation({ status: 'other_host', publication: null, http_status })] }))).toBe('domain_release_inconclusive');
    }
    const kinsta = { provider: 'kinsta', name: 'Kinsta', evidence: 'x-kinsta-cache: HIT', cloudflare_for_saas: true };
    expect(refusal(evidence({ observations: [observation({ status: 'other_host', publication: null, http_status: 403, provider_hint: kinsta })] }))).toBeNull();
  });

  it('refuses while the host still serves this site', () => {
    expect(refusal(evidence({ observations: [observation({ status: 'serving', publication: own })] }))).toBe('domain_still_serving_site');
    // An older publication of this site is still this site.
    expect(refusal(evidence({ observations: [observation({ publication: own })] }))).toBe('domain_still_serving_site');
    // So is a redirect or previous host that answers with one of its publications.
    expect(refusal(evidence({ observations: [observation(), observation({ host: 'old.example', role: 'redirect', publication: own })] }))).toBe('domain_still_serving_site');
  });

  it('refuses when a custom redirect or previous host cannot be checked, but not the generated address', () => {
    expect(refusal(evidence({ observations: [observation(), observation({ host: 'old.example', role: 'redirect', status: 'inconclusive', publication: null })] }))).toBe('domain_release_inconclusive');
    expect(refusal(evidence({ held_hosts: ['site-x.sites.example', 'typeroll.com'], custom_hosts: ['typeroll.com'],
      observations: [observation(), observation({ host: 'site-x.sites.example', role: 'redirect', status: 'inconclusive', publication: null })] }))).toBeNull();
  });

  it('refuses another publication it cannot prove foreign', () => {
    expect(refusal(evidence({ history_complete: false }))).toBe('domain_release_unproven');
    expect(refusal(evidence({ observations: [observation({ publication: null })] }))).toBe('domain_release_unproven');
  });

  it('refuses while any held custom host is a custom domain of a Pages project of the site', () => {
    expect(refusal(evidence({ pages: [readProject([{ host: 'typeroll.com', status: 'deactivated' }])] }))).toBe('pages_domain_attached');
    // A previous address still attached can serve the site: it is not released either.
    expect(refusal(evidence({ pages: [readProject([{ host: 'old.example', status: 'active' }])] }))).toBe('pages_domain_attached');
  });

  it('refuses when any Pages project of the site cannot be read, or none is known', () => {
    expect(refusal(evidence({ pages: [{ account_id: 'acc', project: 'p', status: 'unknown', attached: [], error: 'Cloudflare returned HTTP 403' }] }))).toBe('pages_domain_unreadable');
    expect(refusal(evidence({ pages: [evidence().pages[0], { account_id: 'old', project: 'p-old', status: 'unknown', attached: [] }] }))).toBe('pages_domain_unreadable');
    expect(refusal(evidence({ pages: [] }))).toBe('pages_domain_unreadable');
  });

  it('refuses hosted sites with a pointer to remove_domain', () => {
    const decision = decideDomainRelease(evidence({ publishing_mode: 'hosted' }));
    expect(decision).toMatchObject({ allowed: false, code: 'domain_release_hosted_site', message: expect.stringContaining('remove_domain') });
  });

  it('refuses during a publication or a traffic switch', () => {
    expect(refusal(evidence({ publications_in_progress: ['job2'] }))).toBe('publication_in_progress');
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
    if (options?.missing && /^\/accounts\/acc\/pages\/projects\/[^/]+$/.test(route)) return null;
    throw new Error(`unexpected Cloudflare read ${route}`);
  };
  const foreignPublication = (url: URL) => url.pathname === marker
    ? Response.json({ id: foreign }, { headers: { 'x-typeroll-publication': foreign } })
    : ['www.typeroll.com', 'site-old.sites.example'].includes(url.hostname) ? new Response(null, { status: 301, headers: { location: `https://typeroll.com${url.pathname}${url.search}` } })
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
    const record = await store().getDoc<any>(paths.domainRelease(ORG, (result as { release_id: string }).release_id));
    expect(record).toMatchObject({ status: 'completed', steps: { configuration: true, site: true, claims: true, origins: true }, site_id: SITE, actor: 'user-1', reason: 'Moved to the typeroll org',
      previous: { site: { domain: 'typeroll.com', domain_status: 'live' }, host_claims: ['media.typeroll.com', 'typeroll.com', 'www.typeroll.com'],
        publishing_origins: ['https://site-old.sites.example', 'https://typeroll.com'], domain_configuration: { revision: 'r1', published: { publication_id: own } } },
      evidence: { history_complete: true, pages: [{ project: 'tr-org-site', status: 'project_missing' }] } });
    // The publication target is free again, and the released settings name the release.
    expect(await store().getDoc(`${paths.site(ORG, SITE)}/publishing_targets/main`)).toMatchObject({ job_id: null, lease_id: null, lease_until: 0 });
    expect(config).toMatchObject({ released_by: (result as { release_id: string }).release_id });
  });

  it('reports what a dry run would release without changing anything', async () => {
    const before = await store().getDoc(configPath);
    const result = await releaseSiteDomain(ORG, SITE, { dry_run: true }, 'user-1');
    expect(result).toMatchObject({ released: false, dry_run: true, would_release: ['media.typeroll.com', 'site-old.sites.example', 'typeroll.com', 'www.typeroll.com'],
      evidence: { website_hosts: ['typeroll.com'], observations: [{ host: 'typeroll.com', status: 'other_publication', own_publication: false },
        { host: 'www.typeroll.com', role: 'redirect', own_publication: false }, { host: 'site-old.sites.example', role: 'redirect', own_publication: false }] } });
    expect(await store().getDoc(configPath)).toEqual(before);
    expect(await store().listDocs(paths.domainReleases(ORG))).toEqual([]);
  });

  /** The website host's DNS records are gone: nothing answers, and DNS-over-HTTPS says so per resolver. */
  const noDns = (resolvers: Record<string, () => Response>) => (url: URL) => {
    const resolver = resolvers[url.hostname];
    if (resolver) return resolver();
    if (url.hostname === 'typeroll.com') throw new Error('Destination host could not be resolved');
    return foreignPublication(url);
  };
  const nxdomain = () => Response.json({ Status: 3 });

  it('releases a domain whose host conclusively resolves to nothing', async () => {
    network.respond = noDns({ 'cloudflare-dns.com': nxdomain, 'dns.google': () => Response.json({ Status: 0, Answer: [] }) });
    const dry = await releaseSiteDomain(ORG, SITE, { dry_run: true }, 'user-1');
    expect(dry).toMatchObject({ dry_run: true, would_release: expect.arrayContaining(['typeroll.com']),
      evidence: { observations: expect.arrayContaining([expect.objectContaining({ host: 'typeroll.com', status: 'inconclusive', release_status: 'unserved' })]),
        dns: [{ host: 'typeroll.com', status: 'unresolved', sources: [expect.objectContaining({ source: 'Cloudflare DNS', result: 'none' }), expect.objectContaining({ source: 'Google Public DNS', result: 'none' })] }] } });
    const result = await releaseSiteDomain(ORG, SITE, { confirm_website_host: 'typeroll.com' }, 'user-1');
    expect(result).toMatchObject({ released: true, released_hosts: expect.arrayContaining(['typeroll.com']) });
    for (const [, options] of cloudflare.provider.mock.calls) expect(options?.method ?? 'GET').toBe('GET');
  });

  it('stays inconclusive and changes nothing when a resolver fails instead of answering', async () => {
    const before = await store().getDoc(configPath);
    for (const failing of [() => { throw new TypeError('fetch failed'); }, () => new Response('busy', { status: 503 }), () => Response.json({ Status: 2 })]) {
      network.respond = noDns({ 'cloudflare-dns.com': nxdomain, 'dns.google': failing });
      await expect(releaseSiteDomain(ORG, SITE, { confirm_website_host: 'typeroll.com' }, 'user-1')).rejects.toMatchObject({ status: 409, code: 'domain_release_inconclusive',
        details: { evidence: { dns: [{ host: 'typeroll.com', status: 'unknown' }] } } });
    }
    expect(await store().getDoc(configPath)).toEqual(before);
    expect(await store().getDoc(paths.site(ORG, SITE))).toMatchObject({ domain: 'typeroll.com' });
  });

  it('does not list or keep a previous address a hosting migration retired', async () => {
    const retired = 'site-x.hosting-a.example';
    await store().updateDoc(configPath, { media_aliases: [{ website_host: retired, media_host: null, media_path_prefix: '' }, hosts],
      retired_previous_hosts: [{ host: retired, retired_at: '2026-12-13T19:00:00.000Z', migration_id: 'm1', project: 'old-project' }] });
    await store().setDoc(domainHostClaimPath(ORG, retired), { host: retired, holders: [{ site_id: SITE, claim_id: 'c-retired', exclusive: true, media_path_prefix: null, claimed_at: 1, confirmed: true }] } satisfies DomainHostClaim);
    const dry = await releaseSiteDomain(ORG, SITE, { dry_run: true }, 'user-1') as { would_release: string[]; evidence: { held_hosts: string[] } };
    expect(dry.evidence.held_hosts).not.toContain(retired);
    expect(dry.would_release).not.toContain(retired);
    await releaseSiteDomain(ORG, SITE, { confirm_website_host: 'typeroll.com' }, 'user-1');
    // Its claim does not outlive the release.
    expect(await store().getDoc<DomainHostClaim>(domainHostClaimPath(ORG, retired))).toMatchObject({ holders: [] });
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
      if (route === '/accounts/acc/pages/projects/tr-org-site/domains') return [{ name: 'tr-org-site.pages.dev', status: 'active' }, { name: 'typeroll.com', status: 'deactivated' }];
      throw new Error(`unexpected Cloudflare read ${route}`);
    });
    await expect(releaseSiteDomain(ORG, SITE, { confirm_website_host: 'typeroll.com' }, 'user-1'))
      .rejects.toMatchObject({ status: 409, code: 'pages_domain_attached', details: { evidence: { pages: [{ status: 'read', attached: [{ host: 'typeroll.com', status: 'deactivated' }] }] } } });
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

  const target = `${paths.site(ORG, SITE)}/publishing_targets/main`;
  const confirm = () => releaseSiteDomain(ORG, SITE, { confirm_website_host: 'typeroll.com' }, 'user-1');
  const unchanged = async () => {
    expect(await store().getDoc(paths.site(ORG, SITE))).toMatchObject({ domain: 'typeroll.com', domain_status: 'live' });
    expect(await store().getDoc(configPath)).toMatchObject({ revision: 'r1', state: 'live' });
  };

  it('refuses while a publication waits for its build: it owns the target even without a running lease', async () => {
    await store().setDoc(paths.deploy(ORG, SITE, 'job2'), { status: 'running', version_id: 'main', phase: 'waiting for build' });
    await store().updateDoc(target, { job_id: 'job2', lease_id: null, lease_until: 0 });
    await expect(confirm()).rejects.toMatchObject({ status: 409, code: 'publication_in_progress', details: { evidence: { publications_in_progress: ['job2'] } } });
    await unchanged();
    // A queued publication that has not taken the target yet is refused too.
    await store().updateDoc(target, { job_id: null });
    await store().updateDoc(paths.deploy(ORG, SITE, 'job2'), { status: 'queued' });
    await expect(confirm()).rejects.toMatchObject({ code: 'publication_in_progress' });
    await unchanged();
  });

  it('clears a target pointer left by a finished publication, as the next publication would', async () => {
    await store().setDoc(paths.deploy(ORG, SITE, 'job2'), { status: 'failed', version_id: 'main' });
    await store().updateDoc(target, { job_id: 'job2', lease_until: 0 });
    expect(await confirm()).toMatchObject({ released: true });
    expect(await store().getDoc(target)).toMatchObject({ job_id: null, lease_id: null });
  });

  it('refuses and writes nothing when a publication takes the target between the checks and the release', async () => {
    network.respond = url => {
      // The publication starts while the host is being checked.
      void store().setDoc(paths.deploy(ORG, SITE, 'job3'), { status: 'running', version_id: 'main' });
      void store().updateDoc(target, { job_id: 'job3', lease_id: 'runner', lease_until: Date.now() + 300_000 });
      return foreignPublication(url);
    };
    await expect(confirm()).rejects.toMatchObject({ code: 'publication_in_progress' });
    await unchanged();
    expect(await store().listDocs(paths.domainReleases(ORG))).toEqual([]);
    expect(await store().getDoc(target)).toMatchObject({ job_id: 'job3', lease_id: 'runner' });
  });

  it('keeps a publication from starting while the release writes', async () => {
    const { compareAndUpdateDoc } = store();
    let acquired: boolean | null = null;
    const spy = vi.spyOn(store(), 'compareAndUpdateDoc').mockImplementation(async function (this: unknown, path: string, ...rest: unknown[]) {
      // When the release writes the settings, a publication tries to take the target the way the runner does.
      if (path === configPath && acquired === null) {
        acquired = Boolean(await (compareAndUpdateDoc as any).call(store(), target, (t: any) => (!t.job_id || t.job_id === 'job4') && t.lease_until < Date.now(), { job_id: 'job4', lease_id: 'runner', lease_until: Date.now() + 300_000 }));
      }
      return (compareAndUpdateDoc as any).call(store(), path, ...rest);
    });
    try { expect(await confirm()).toMatchObject({ released: true }); } finally { spy.mockRestore(); }
    expect(acquired).toBe(false);
  });

  it('refuses while a previous address is still a custom domain of the Pages project, or serves the site', async () => {
    await store().updateDoc(configPath, { previous_hosts: [{ host: 'old.example', target_host: 'typeroll.com', mode: 'noindex', status: 'warning', message: 'noindex' }] });
    cloudflare.provider.mockImplementation(async (route: string) => {
      if (route === '/accounts/acc/pages/projects') return [{ name: 'tr-org-site' }];
      if (route === '/accounts/acc/pages/projects/tr-org-site') return { name: 'tr-org-site' };
      if (route === '/accounts/acc/pages/projects/tr-org-site/domains') return [{ name: 'old.example', status: 'active' }];
      throw new Error(`unexpected Cloudflare read ${route}`);
    });
    network.respond = url => url.hostname === 'old.example' ? new Response(null, { status: 404 }) : foreignPublication(url);
    await expect(confirm()).rejects.toMatchObject({ code: 'pages_domain_attached', message: expect.stringContaining('old.example') });
    // Serving one of this site's publications is refused even when the project is gone.
    cloudflare.provider.mockImplementation(projectGone);
    network.respond = url => url.hostname === 'old.example' ? Response.json({ id: own }, { headers: { 'x-typeroll-publication': own } }) : foreignPublication(url);
    await expect(confirm()).rejects.toMatchObject({ code: 'domain_still_serving_site' });
    // And an unanswered previous address is not proof of anything.
    network.respond = url => { if (url.hostname === 'old.example') throw new TypeError('fetch failed'); return foreignPublication(url); };
    await expect(confirm()).rejects.toMatchObject({ code: 'domain_release_inconclusive' });
    await unchanged();
  });

  it('checks every Pages project the site published to', async () => {
    await store().setDoc(paths.deploy(ORG, SITE, 'job0'), { status: 'succeeded', version_id: 'main', git_publication: { publication_id: 'c'.repeat(64), account_id: 'old-acc', project: 'tr-old', hosting_group_id: 'legacy' } });
    await expect(confirm()).rejects.toMatchObject({ code: 'pages_domain_unreadable', details: { evidence: { pages: [{ project: 'tr-org-site', status: 'project_missing' }, { project: 'tr-old', status: 'unknown' }] } } });
    expect(cloudflare.provider.mock.calls.map(([route]) => route)).toContain('/accounts/old-acc/pages/projects');
    await unchanged();
  });

  it('finishes a release that stopped part-way, and never leaves the released origin trusted', async () => {
    const real = store().deleteDoc.bind(store());
    const spy = vi.spyOn(store(), 'deleteDoc').mockImplementation(async path => {
      if (path.includes('/publishing_origins/')) throw new Error('datastore unavailable');
      return real(path);
    });
    await expect(confirm()).rejects.toMatchObject({ status: 503, code: 'domain_release_incomplete', details: { failed_step: 'origins' } });
    spy.mockRestore();
    const [record] = await store().listDocs<any>(paths.domainReleases(ORG));
    expect(record).toMatchObject({ status: 'failed', failed_step: 'origins', steps: { configuration: true, site: true, claims: true, origins: false } });
    expect((await store().listDocs<{ origin: string }>(`${paths.site(ORG, SITE)}/publishing_origins`)).map(item => item.origin)).toContain('https://typeroll.com');

    // A dry run says so; the next call finishes it, without checking again.
    expect(await releaseSiteDomain(ORG, SITE, { dry_run: true }, 'user-1')).toMatchObject({ dry_run: true, resume_release_id: record.id, evidence: { website_hosts: ['typeroll.com'] } });
    network.respond = () => { throw new Error('a resumed release reads nothing'); };
    expect(await confirm()).toMatchObject({ released: true, resumed: true, release_id: record.id });
    expect(await store().getDoc(paths.domainRelease(ORG, record.id))).toMatchObject({ status: 'completed', failed_step: null });
    expect((await store().listDocs<{ origin: string }>(`${paths.site(ORG, SITE)}/publishing_origins`)).map(item => item.origin)).toEqual([]);
  });

  it('removes origins of released hosts when nothing is held any more', async () => {
    await confirm();
    // An origin of the released host came back (for example written by an older release that lost track of it).
    await store().setDoc(`${paths.site(ORG, SITE)}/publishing_origins/o3`, { origin: 'https://typeroll.com', expires_at: null });
    await store().setDoc(`${paths.site(ORG, SITE)}/publishing_origins/o4`, { origin: 'https://preview.other.example', expires_at: null });
    expect(await confirm()).toMatchObject({ released: false, removed_origins: ['https://typeroll.com'] });
    expect((await store().listDocs<{ origin: string }>(`${paths.site(ORG, SITE)}/publishing_origins`)).map(item => item.origin)).toEqual(['https://preview.other.example']);
  });
  it('checks a snapshot taken while the site existed, with fresh observations, after the site is gone', async () => {
    const site = (await store().getDoc<Site>(paths.site(ORG, SITE)))!;
    const snapshot = await snapshotDomainRelease(ORG, SITE, site, (await store().getDoc<DomainConfiguration>(configPath))!);
    expect(snapshot).toMatchObject({ website_hosts: ['typeroll.com'], held_hosts: ['media.typeroll.com', 'site-old.sites.example', 'typeroll.com', 'www.typeroll.com'],
      redirect_hosts: [{ host: 'www.typeroll.com', target: 'typeroll.com' }, { host: 'site-old.sites.example', target: 'typeroll.com' }],
      expected_publication: own, own_publications: [own], history_complete: true, pages_projects: [{ account_id: 'acc', project: 'tr-org-site', hosting_group_id: 'default' }] });
    // It is stored as JSON and read back.
    const stored = JSON.parse(JSON.stringify(snapshot));
    expect(stored).toEqual(snapshot);
    // The transfer deletes the site with its settings, publishing target and deploy history.
    await store().deleteTree(paths.site(ORG, SITE));

    // A host that still serves one of the site's publications is refused.
    network.respond = url => url.pathname === marker ? Response.json({ id: own }) : new Response(null, { headers: { 'x-typeroll-publication': own } });
    expect(await checkDomainReleaseSnapshot(ORG, stored)).toMatchObject({ allowed: false, code: 'domain_still_serving_site', host: 'typeroll.com' });
    // So is a redirect host that still answers with one.
    network.respond = url => url.hostname === 'www.typeroll.com' ? Response.json({ id: own }, { headers: { 'x-typeroll-publication': own } }) : foreignPublication(url);
    expect(await checkDomainReleaseSnapshot(ORG, stored)).toMatchObject({ allowed: false, code: 'domain_still_serving_site', host: 'www.typeroll.com' });

    // Served elsewhere, but still attached to the source's Pages project: refused.
    network.respond = foreignPublication;
    const project = (domains: Array<{ name: string; status: string }>) => async (route: string, options?: { method?: string }) => {
      if (options?.method && options.method !== 'GET') throw new Error(`unexpected Cloudflare write ${options.method} ${route}`);
      if (route === '/accounts/acc/pages/projects') return [{ name: 'tr-org-site' }];
      if (route === '/accounts/acc/pages/projects/tr-org-site') return { name: 'tr-org-site' };
      if (route === '/accounts/acc/pages/projects/tr-org-site/domains') return domains;
      throw new Error(`unexpected Cloudflare read ${route}`);
    };
    cloudflare.provider.mockImplementation(project([{ name: 'tr-org-site.pages.dev', status: 'active' }, { name: 'typeroll.com', status: 'active' }]));
    expect(await checkDomainReleaseSnapshot(ORG, stored)).toMatchObject({ allowed: false, code: 'pages_domain_attached', host: 'typeroll.com' });
    // Served elsewhere and no longer attached: allowed.
    cloudflare.provider.mockImplementation(project([{ name: 'tr-org-site.pages.dev', status: 'active' }]));
    expect(await checkDomainReleaseSnapshot(ORG, stored)).toEqual({ allowed: true, nothing_held: false });
    cloudflare.provider.mockImplementation(projectGone);
    expect(await checkDomainReleaseSnapshot(ORG, stored)).toEqual({ allowed: true, nothing_held: false });
    // A host that does not answer proves nothing; a snapshot without Pages projects proves nothing either.
    network.respond = () => { throw new TypeError('fetch failed'); };
    expect(await checkDomainReleaseSnapshot(ORG, stored)).toMatchObject({ allowed: false, code: 'domain_release_inconclusive' });
    network.respond = foreignPublication;
    expect(await checkDomainReleaseSnapshot(ORG, { ...stored, pages_projects: [] })).toMatchObject({ allowed: false, code: 'pages_domain_unreadable' });
    expect(await checkDomainReleaseSnapshot(ORG, { ...stored, history_complete: false })).toMatchObject({ allowed: false, code: 'domain_release_unproven' });
    // Only reads reached Cloudflare.
    for (const [, options] of cloudflare.provider.mock.calls) expect(options?.method ?? 'GET').toBe('GET');
  });
});
