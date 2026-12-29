import { beforeEach, describe, expect, it } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import type { DeployJob, Page, Site, SiteVersion } from '@typeroll/shared';
import { buildMigrationLaunchReport } from '../../lib/migration-launch-report';

const ORG = 'orgone';
const SITE = 'mysite';
const TARGET = 'https://mysite.sites.example.test';

async function seedReadyEvidence(): Promise<Site & { id: string }> {
  const { getStore } = await import('../../lib/datastore');
  const store = getStore();
  const site = {
    id: SITE,
    name: 'Migration target',
    hosting_adapter: 'cloudflare',
    domain: 'mysite.sites.example.test', domain_status: 'live',
    created_at: '2026-09-06T08:00:00.000Z',
  } satisfies Site;
  await store.setDoc(paths.site(ORG, SITE), site);
  await store.setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), {
    name: 'Main', kind: 'main', created_at: site.created_at, robots_blocked: false,
  } satisfies Partial<SiteVersion>);
  await store.setDoc(paths.settings(ORG, SITE), { site_name: 'Migration target', trailing_slash: 'always' });
  await store.setDoc(paths.page(ORG, SITE, 'home'), {
    id: 'home', title: 'Home', slug: '', status: 'published', content_mode: 'html', html_content: '<p>Ready</p>',
  } satisfies Page);
  await store.setDoc(paths.migrationUrl(ORG, SITE, 'root'), {
    path: '/', full_url: 'https://old.example.test/', observed_paths: ['/'],
    sources: ['sitemap'], found_at: '2026-09-06T08:00:00.000Z',
  });
  await store.setDoc(paths.deploy(ORG, SITE, 'deploy-one'), {
    version_id: MAIN_VERSION_ID, environment: 'staging', status: 'succeeded',
    started_at: '2026-09-06T09:55:00.000Z', finished_at: '2026-09-06T10:00:00.000Z',
    deploy_url: TARGET,
  } satisfies Omit<DeployJob, 'id'>);
  await store.setDoc(paths.migrationVerification(ORG, SITE), {
    version_id: MAIN_VERSION_ID,
    checked_at: '2026-09-06T10:30:00.000Z',
    deployment_job_id: 'deploy-one',
    deployment_finished_at: '2026-09-06T10:00:00.000Z',
    complete: true,
    target_origin: TARGET,
    checked: 1,
    expected_checks: 1,
    inventory_total: 1,
    truncated: false,
    summary: { checked: 1, ok: 1, ok_redirect: 0, missing: 0, broken_redirect: 0, error: 0, excluded: 0 },
    results: [],
    redirects_verified: 0,
  });
  await store.setDoc(paths.migrationSeoAcceptance(ORG, SITE), {
    status: 'accepted',
    checked_at: '2026-09-06T10:45:00.000Z',
    recorded_at: '2026-09-06T10:46:00.000Z',
    dataset: 'Sitemap and source crawl',
    source_origin: 'https://old.example.test',
    target_origin: TARGET,
    checked_pages: 1,
    differences: { total: 2, intentional: 2, unresolved: 0 },
    fidelity: { desktop: true, mobile: true, shared_data: true, integrations: true, evidence: 'Reviewed source and target at 390px and 1440px, shared categories and all active forms.' },
    deployment_job_id: 'deploy-one',
    deployment_finished_at: '2026-09-06T10:00:00.000Z',
  });
  return site;
}

describe('migration launch report', () => {
  beforeEach(async () => {
    makeTmpFixtures();
    await resetDatastore();
  });

  it('reports hardcoded design values without blocking a ready migration', async () => {
    const site = await seedReadyEvidence();
    const { getStore } = await import('../../lib/datastore');
    const store = getStore();
    await store.updateDoc(paths.settings(ORG, SITE), { custom_css: '.example{color:#123456;padding:20px}' });
    const report = await buildMigrationLaunchReport({ store, orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID, site,
      now: () => new Date('2026-09-06T11:00:00.000Z') });
    expect(report.launch_ready).toBe(true);
    expect(report.design_tokens).toMatchObject({ blocking: false, counts: {hardcoded_color:1,hardcoded_size:1} });
  });

  it('is ready only when every independent section is complete and current', async () => {
    const site = await seedReadyEvidence();
    const { getStore } = await import('../../lib/datastore');
    const report = await buildMigrationLaunchReport({
      store: getStore(), orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID, site,
      now: () => new Date('2026-09-06T11:00:00.000Z'),
    });

    expect(report.launch_ready).toBe(true);
    expect(report.issues).toEqual([]);
    expect(report.inventory.summary).toMatchObject({ total: 1, migrated: 1, unhandled: 0 });
    expect(report.internal_links.broken_links).toBe(0);
    expect(report.deployed_url_parity.status).toBe('current');
    expect(report.deployed_url_parity.untested_variants).toBe(0);
    expect(report.seo_parity.status).toBe('current');
  });

  it('warns about missing #fragments without blocking launch, and still blocks on missing pages', async () => {
    const site = await seedReadyEvidence();
    const { getStore } = await import('../../lib/datastore');
    const store = getStore();
    await store.setDoc(paths.page(ORG, SITE, 'home'), {
      id: 'home', title: 'Home', slug: '', status: 'published', content_mode: 'html',
      html_content: '<a href="#gone-1">a</a><a href="#gone-2">b</a><h2 id="here">Here</h2><a href="#here">c</a>',
    } satisfies Page);
    const report = await buildMigrationLaunchReport({ store, orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID, site });
    expect(report.launch_ready).toBe(true);
    expect(report.issues).toEqual([]);
    expect(report.warnings).toEqual([expect.objectContaining({ id: 'broken_fragment_links', detail: expect.stringMatching(/^2 link/) })]);
    expect(report.internal_links.broken.map(entry => entry.reason)).toEqual(['missing_fragment', 'missing_fragment']);

    await store.updateDoc(paths.page(ORG, SITE, 'home'), { html_content: '<a href="#gone-1">a</a><a href="/missing">b</a>' });
    const blocked = await buildMigrationLaunchReport({ store, orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID, site });
    expect(blocked.launch_ready).toBe(false);
    expect(blocked.issues).toEqual([{ id: 'broken_internal_links', detail: '1 internal link(s) are broken.' }]);
    expect(blocked.warnings.map(warning => warning.id)).toEqual(['broken_fragment_links']);
  });

  it('warns about a content type whose pages repeat one layout without a template, without blocking launch', async () => {
    const site = await seedReadyEvidence();
    const { getStore } = await import('../../lib/datastore');
    const store = getStore();
    const block = (type: string) => ({ id: type.replace('/', '-'), type, data: {} });
    await store.setDoc(paths.contentType(ORG, SITE, 'person'), { name: 'person', label_singular: 'Person', label_plural: 'People', fields: [], route_template: '', created_at: '2026-09-06T08:00:00.000Z' });
    const save = (id: string, extra: Partial<Page> = {}) => store.setDoc(paths.page(ORG, SITE, id), {
      id, title: id, slug: id, path: `/people/${id}`, status: 'published', content_mode: 'blocks', content_type: 'person',
      // A longer text has the same layout.
      blocks: [block('core/heading'), ...Array(1 + id.length % 2).fill(block('core/prose')), block('core/button')], ...extra,
    } as Page);
    for (const id of ['a', 'bb', 'c', 'dd']) await save(id);
    const report = () => buildMigrationLaunchReport({ store, orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID, site, now: () => new Date('2026-09-06T11:00:00.000Z') });
    expect((await report()).missing_templates).toEqual([]);
    await save('e');
    await save('draft', { status: 'draft' });
    const found = await report();
    expect(found.launch_ready).toBe(true);
    expect(found.missing_templates).toMatchObject([{ content_type: 'person', pages: 5, same_shape: 5, shape: ['core/heading', 'core/prose', 'core/button'] }]);
    expect(found.warnings).toContainEqual({ id: 'content_type_without_template', detail: expect.stringContaining('5 of 5 People pages') });
    for (const id of ['a', 'bb', 'c']) await save(id, { template: 'person' });
    expect((await report()).missing_templates).toEqual([]);
  });

  it('blocks launch on copied source-platform scripts and tracking without consent', async () => {
    const site = await seedReadyEvidence();
    const { getStore } = await import('../../lib/datastore');
    const store = getStore();
    await store.setDoc(paths.settings(ORG, SITE), {
      site_name: 'Migration target', trailing_slash: 'always',
      scripts_head: '<script src="https://old.example.test/wp-content/plugins/cookie-law-info/js/cookie-law-info-public.js"></script>',
    });
    await store.setDoc(paths.apps(ORG, SITE), { apps: { integrations: { enabled: true, config: { meta_pixel__pixel_id: '123456789012345' } } } });
    const report = await buildMigrationLaunchReport({ store, orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID, site });
    expect(report.launch_ready).toBe(false);
    expect(report.issues.map(issue => issue.id)).toEqual(['source_runtime_script', 'tracking_without_consent_banner']);
    expect(report.scripts).toMatchObject({ status: 'issues', findings: [
      { id: 'source_runtime_script', location: 'settings.scripts_head' },
      { id: 'tracking_without_consent_banner', location: 'apps.integrations', match: 'Meta Pixel (Facebook)' },
    ] });

    await store.setDoc(paths.settings(ORG, SITE), { site_name: 'Migration target', trailing_slash: 'always', cookie_consent: { enabled: true } });
    const fixed = await buildMigrationLaunchReport({ store, orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID, site });
    expect(fixed.launch_ready).toBe(true);
    expect(fixed.scripts).toEqual({ status: 'clean', findings: [] });
  });

  it('does not treat successful HTTP and SEO checks as visual fidelity evidence', async () => {
    const site = await seedReadyEvidence();
    const { getStore } = await import('../../lib/datastore');
    const store = getStore();
    const saved = await store.getDoc<Record<string, unknown>>(paths.migrationSeoAcceptance(ORG, SITE));
    const { fidelity, ...withoutFidelity } = saved!;
    await store.setDoc(paths.migrationSeoAcceptance(ORG, SITE), withoutFidelity);
    const report = await buildMigrationLaunchReport({ store, orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID, site });
    expect(report.launch_ready).toBe(false);
    expect(report.issues.map(issue => issue.id)).toContain('fidelity_review_missing');
  });

  it('fails closed when a newer deploy makes HTTP and SEO evidence stale', async () => {
    const site = await seedReadyEvidence();
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(paths.deploy(ORG, SITE, 'deploy-two'), {
      version_id: MAIN_VERSION_ID, environment: 'staging', status: 'succeeded',
      started_at: '2026-09-06T11:55:00.000Z', finished_at: '2026-09-06T12:00:00.000Z',
      deploy_url: TARGET,
    } satisfies Omit<DeployJob, 'id'>);

    const report = await buildMigrationLaunchReport({
      store: getStore(), orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID, site,
    });
    expect(report.launch_ready).toBe(false);
    expect(report.deployed_url_parity.status).toBe('stale');
    expect(report.seo_parity.status).toBe('stale');
    expect(report.issues.map((issue) => issue.id)).toEqual(
      expect.arrayContaining(['url_parity_stale', 'seo_parity_stale']),
    );
  });

  it('keeps intentional exclusions visible and requires a reason', async () => {
    const site = await seedReadyEvidence();
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(paths.migrationUrl(ORG, SITE, 'legacy'), {
      path: '/legacy', full_url: 'https://old.example.test/legacy', observed_paths: ['/legacy'],
      sources: ['crawl'], excluded: true, found_at: '2026-09-06T08:00:00.000Z',
    });
    const report = await buildMigrationLaunchReport({
      store: getStore(), orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID, site,
    });
    expect(report.inventory.summary.excluded).toBe(1);
    expect(report.inventory.exclusions_without_reason).toBe(1);
    expect(report.issues.map((issue) => issue.id)).toContain('exclusions_without_reason');
  });
  describe('hosts of the domain', () => {
    const hosts = { website_host: 'example.com', media_host: null, media_path_prefix: '' };
    const plan = (change: object = {}) => ({ checked_at: '2026-09-06T10:50:00.000Z', zone: 'example.com', switch_ahead: true, hosts: [], undecided: [], ...change });
    async function report(config: object, hostPlan: object | null) {
      const site = await seedReadyEvidence();
      const { getStore } = await import('../../lib/datastore');
      const { siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
      await getStore().setDoc(siteDomainConfigPath(ORG, SITE), { revision: 'r1', desired: hosts, active: null, media_aliases: [], dns_mode: 'automatic', state: 'draft', ...config });
      return buildMigrationLaunchReport({ store: getStore(), orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID, site, hostPlan: hostPlan as never, now: () => new Date('2026-09-06T11:00:00.000Z') });
    }

    it('is not ready while a host that answers has no decision', async () => {
      const result = await report({}, plan({ undecided: ['www.example.com'] }));
      expect(result.hosts).toEqual({ status: 'undecided', undecided: ['www.example.com'], unverified: [] });
      expect(result.launch_ready).toBe(false);
      expect(result.issues).toEqual([expect.objectContaining({ id: 'host_decision_required', detail: expect.stringContaining('www.example.com') })]);
    });

    it('is ready before the switch once every host is decided, and verified once the site is live', async () => {
      expect(await report({}, plan())).toMatchObject({ launch_ready: true, hosts: { status: 'decided' } });
      expect(await report({ active: hosts, state: 'live' }, plan({ switch_ahead: false }))).toMatchObject({ launch_ready: true, hosts: { status: 'verified' } });
    });

    it('is not ready while a live host is served from elsewhere or its www redirect is incomplete', async () => {
      const alarm = await report({ active: hosts, state: 'live', serving_check: { status: 'other_host', issue: { code: 'domain_served_by_other_host', host: 'example.com', message: 'example.com is served by another host.' } } }, plan({ switch_ahead: false }));
      expect(alarm.hosts).toMatchObject({ status: 'unverified', unverified: [{ host: 'example.com' }] });
      expect(alarm).toMatchObject({ launch_ready: false, issues: [{ id: 'host_not_verified', detail: 'example.com is served by another host.' }] });
      const partial = await report({ active: hosts, state: 'live', implicit_redirects: [{ host: 'www.example.com', target_host: 'example.com', status: 'warning', issue: { message: 'www.example.com answers some addresses itself.', remedy: 'Remove its record.' } }] }, plan({ switch_ahead: false }));
      expect(partial).toMatchObject({ launch_ready: false, hosts: { status: 'unverified' }, issues: [{ id: 'host_not_verified', detail: 'www.example.com answers some addresses itself. Remove its record.' }] });
    });

    it('has nothing to decide without a custom website host', async () => {
      const result = await report({ desired: { website_host: null, media_host: null, media_path_prefix: '' } }, null);
      expect(result).toMatchObject({ launch_ready: true, hosts: { status: 'not_configured' } });
    });
  });
});
