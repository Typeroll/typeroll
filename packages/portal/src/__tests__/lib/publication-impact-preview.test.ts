import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CORE_BLOCK_TYPES, paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { renderCachePath } from '../../lib/builds/state';
import { projectStaticPublication } from '../../../../../scripts/lib/static-publication.mjs';
import { capturePublicationImpact, previewPublicationImpact } from '../../lib/publishing/impact-preview';

const mocks = vi.hoisted(() => ({ markup: vi.fn(async (): Promise<any> => undefined), snapshot: vi.fn(), resolve: vi.fn(), storage: vi.fn(), domains: vi.fn(), organization: vi.fn(), group: vi.fn(), runtime: vi.fn() }));
vi.mock('../../lib/publishing/publication-snapshot', () => ({ readSnapshot: mocks.snapshot, readSnapshotFields: async () => null }));
vi.mock('../../lib/publishing/publication-version', () => ({ resolvePublicationVersion: mocks.resolve }));
vi.mock('../../lib/publishing/domain-config', async importOriginal => ({ ...await importOriginal<typeof import('../../lib/publishing/domain-config')>(), getSiteDomains: mocks.domains, getOrganizationDomains: mocks.organization }));
vi.mock('../../lib/publishing/hosting-groups', () => ({ siteHostingGroup: mocks.group }));
vi.mock('../../lib/publishing/runtime-projection', () => ({ publicationRuntime: mocks.runtime }));
vi.mock('../../lib/publishing/impact-attribution', () => ({ attributeConfigurationChanges: vi.fn(async () => {}) }));
vi.mock('../../lib/publishing/source-tree', () => ({ publicationRendererDigest: async () => 'c'.repeat(64), currentPublicationRendererDigest: async () => 'c'.repeat(64) }));
vi.mock('../../lib/extensions/contract-markup', () => ({ estimateExtensionMarkup: mocks.markup }));
vi.mock('../../lib/builds/storage', () => ({ matchesRenderCacheStorage: mocks.storage }));

beforeEach(async () => { makeTmpFixtures(); await resetDatastore(); vi.clearAllMocks(); });
afterEach(() => vi.unstubAllEnvs());

it('reads cache metadata while source inputs are pending, before projecting their bodies', async () => {
  vi.stubEnv('TYPEROLL_SOURCE_SHA', 'a'.repeat(40));
  const store = getStore(), scope = { org_id: 'org', site_id: 'site', version_id: 'main' };
  const domains = { revision: 'one', active: { website_host: 'www.example.test', media_host: null, media_path_prefix: '' }, desired: { website_host: 'www.example.test', media_host: null, media_path_prefix: '' }, media_aliases: [], dns_mode: 'external', state: 'live' };
  const organization = { revision: 'one', default_domain: null, sites_domain: 'sites.example.test', media_host: null, dns_mode: 'external', verified_at: null };
  const runtime = { forms: [], extensions: { installations: [] }, apps: { apps: {} }, dependencies: [] };
  const site = { id: 'site', name: 'Example', domain: 'www.example.test' };
  const source = { versionId: 'main', site, settings: {}, pages: [], partials: [], menus: [], blockTypes: [], contentTypes: [], pageTemplates: [], redirects: [], forms: [], extensions: [], media: [], publicRuntime: runtime };
  const frozen = projectStaticPublication(source, { siteUrl: 'https://www.example.test', coreCommit: 'a'.repeat(40), publishedAt: '2026-11-30T12:00:00Z', noindex: false, coreBlockTypes: CORE_BLOCK_TYPES });
  mocks.snapshot.mockResolvedValue({ ...frozen, source_impact_snapshot: await capturePublicationImpact(frozen, 'org', 'site', domains as any, organization as any, []) });
  mocks.domains.mockResolvedValue(domains); mocks.organization.mockResolvedValue(organization);
  mocks.group.mockResolvedValue({ sites_domain: 'sites.example.test' }); mocks.runtime.mockResolvedValue(runtime);
  mocks.storage.mockResolvedValue(true);
  await store.setDoc(paths.site('org', 'site'), site);
  await store.setDoc(`${paths.site('org', 'site')}/publishing_targets/main`, { last_publication: { publication_id: 'previous', snapshot_job_id: 'verified' } });
  await store.setDoc(paths.deploy('org', 'site', 'verified'), { status: 'succeeded', version_id: 'main' });
  await store.setDoc(renderCachePath(scope), { key: 'a'.repeat(64), lease: '11111111-1111-4111-8111-111111111111', sha256: 'b'.repeat(64), account: 'owner-account', created_at: Date.now(), diagnostics: { storage: 'uploaded', stored_bytes: 1000, retained_routes: 10, inputs: { renderer: 'c'.repeat(64) } } });
  const reads = vi.spyOn(store, 'getDoc');
  let release!: () => void, started!: () => void;
  const sourceStarted = new Promise<void>(resolve => { started = resolve; });
  mocks.resolve.mockImplementation(() => new Promise(resolve => { release = () => resolve(source); started(); }));
  const pending = previewPublicationImpact('org', 'site', 'main');
  let result;
  try {
    await sourceStarted;
    // Source resolution is still blocked. A serialized forecast has not read its pointer here.
    expect(reads).toHaveBeenCalledWith(renderCachePath(scope));
  } finally { release(); result = await pending; }
  expect(mocks.storage).toHaveBeenCalledOnce();
  expect(result).toMatchObject({ baseline_publication_id: 'previous', total: 0, build_forecast: { mode: 'automatic', cache: 'not_checked', reuse_verified: false } });
});

it('counts media an app shows in its markup as used, as the build does', async () => {
  vi.stubEnv('TYPEROLL_SOURCE_SHA', 'a'.repeat(40));
  const store = getStore();
  const domains = { revision: 'one', active: { website_host: 'www.example.test', media_host: null, media_path_prefix: '' }, desired: { website_host: 'www.example.test', media_host: null, media_path_prefix: '' }, media_aliases: [], dns_mode: 'external', state: 'live' };
  const organization = { revision: 'one', default_domain: null, sites_domain: 'sites.example.test', media_host: null, dns_mode: 'external', verified_at: null };
  const runtime = { forms: [], extensions: { installations: [] }, apps: { apps: {} }, dependencies: [] };
  const site = { id: 'site', name: 'Example', domain: 'www.example.test' };
  const source = { versionId: 'main', site, settings: {}, pages: [], partials: [], menus: [], blockTypes: [], contentTypes: [], pageTemplates: [], redirects: [], forms: [], extensions: [], media: [], publicRuntime: runtime };
  const media = { id: 'layer', cdn_url: 'https://media.example.test/layer.webp', sha256: 'd'.repeat(64), size_bytes: 10, mime_type: 'image/webp' };
  const markup = { format: 1, default_language: 'en', apps: { inst: { extension_id: 'com.example.design', markup: { 'parallax|layers|en': `<img src="${media.cdn_url}">` }, assets: [], styles: [] } } };
  const frozen = { ...projectStaticPublication(source, { siteUrl: 'https://www.example.test', coreCommit: 'a'.repeat(40), publishedAt: '2026-11-30T12:00:00Z', noindex: false, coreBlockTypes: CORE_BLOCK_TYPES }), extension_markup: markup };
  const baseline = await capturePublicationImpact(frozen, 'org', 'site', domains as any, organization as any, [media]);
  expect(baseline.entries.some(entry => entry.kind === 'media' && entry.id === 'layer')).toBe(true);
  mocks.snapshot.mockResolvedValue({ ...frozen, source_impact_snapshot: baseline });
  mocks.resolve.mockResolvedValue(source); mocks.domains.mockResolvedValue(domains); mocks.organization.mockResolvedValue(organization);
  mocks.group.mockResolvedValue({ sites_domain: 'sites.example.test' }); mocks.runtime.mockResolvedValue(runtime); mocks.storage.mockResolvedValue(true);
  await store.setDoc(paths.site('org', 'site'), site);
  await store.setDoc(`${paths.media('org', 'site')}/layer`, media);
  await store.setDoc(`${paths.site('org', 'site')}/publishing_targets/main`, { last_publication: { publication_id: 'previous', snapshot_job_id: 'verified' } });
  await store.setDoc(paths.deploy('org', 'site', 'verified'), { status: 'succeeded', version_id: 'main' });
  mocks.markup.mockResolvedValueOnce(undefined);
  expect((await previewPublicationImpact('org', 'site', 'main')).changes).toContainEqual(expect.objectContaining({ kind: 'media', id: 'layer', action: 'removed' }));
  mocks.markup.mockResolvedValueOnce(markup);
  const impact = await previewPublicationImpact('org', 'site', 'main');
  expect(mocks.markup).toHaveBeenLastCalledWith(expect.objectContaining({ orgId: 'org', siteId: 'site', snapshot: runtime.extensions }));
  expect(impact).toMatchObject({ total: 0, changes: [] });
});
