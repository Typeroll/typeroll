// Lists that update without a publication: which records they show, in which
// design, what a save writes, and which images they may name. Storage is
// faked; nothing reaches the network.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CORE_BLOCK_TYPES, buildCoreBlockRegistry, createPageSource, MAIN_VERSION_ID, paths, renderBlocks, type LiveListFile, type Page, type Site } from '@typeroll/shared';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '../../lib/net/s3';
import { projectStaticPublication } from '../../../../../scripts/lib/static-publication.mjs';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const ORG = 'ownerorg', SITE = 'mysite', ACCOUNT = 'a'.repeat(32), SHA = 'c'.repeat(64);
const base = 'https://media.example.com/live';
let objects: Map<string, string>;
let deleted: string[];
let puts: string[];
let reads: string[];

const eventType = { id: 'event', name: 'event', label_singular: 'Event', label_plural: 'Events', route_template: '/event/{slug}', created_at: '2026-01-01T00:00:00Z',
  fields: [{ name: 'starts', type: 'datetime', label: 'Starts' }, { name: 'city', type: 'text', label: 'City' }, { name: 'image', type: 'image', label: 'Image' }, { name: 'internal', type: 'text', label: 'Internal', rendered: false }] };
const card = [{ id: 'h', type: 'core/heading', data: { text: '{{item.title}}', level: 'h3' } }, { id: 'i', type: 'core/image', data: { src: '{{item.image}}', alt: '' } }];
const listBlock = { id: 'list', type: 'core/repeater', data: { source_type: 'pages', content_type: 'event', live_updates: true, date_condition: 'upcoming', date_start_field: 'starts', visitor_filters: [{ field: 'city', label: 'Ort' }], empty_state: '<p>Inga event</p>' }, children: card };
const start = { id: 'start', title: 'Start', slug: '', status: 'published', content_type: 'page', content_mode: 'blocks', blocks: [listBlock] };
const event = (id: string, title: string, fields: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  ({ id, title, slug: id, status: 'published', content_type: 'event', content_mode: 'blocks', blocks: [], fields: { starts: '2099-05-01T18:00', city: 'Lund', ...fields }, ...extra });

async function store() { return (await import('../../lib/datastore')).getStore(); }
const key = (name: string) => `media/abc123defg/live/${name}`;
const files = () => [...objects.entries()].filter(([name]) => /_list-/.test(name)).map(([, body]) => JSON.parse(body) as LiveListFile);
const titles = (file: LiveListFile) => file.items.map(item => /<h3[^>]*>(?:<[^>]+>)*([^<]+)/.exec(item)?.[1]);
const state = async () => (await store()).getDoc<any>(`${paths.site(ORG, SITE)}/live_files/lists`);

async function setup(options: { mediaHost?: boolean; pages?: unknown[] } = {}) {
  makeTmpFixtures();
  await resetDatastore();
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
  const s = await store();
  await s.setDoc(paths.site(ORG, SITE), { name: 'My Site', created_at: new Date().toISOString(), media_id: 'abc123defg', domain: 'www.example.com' } satisfies Partial<Site>);
  await s.setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: new Date().toISOString() });
  await s.setDoc(paths.settings(ORG, SITE), { site_name: 'My Site', language: 'sv', render_version: 22 });
  const { id: _type, ...type } = eventType;
  await s.setDoc(`${paths.contentTypes(ORG, SITE)}/event`, type);
  for (const { id, ...page } of (options.pages ?? [start, event('a', 'Alfa'), event('b', 'Beta', { starts: '2099-06-01' })]) as Page[]) await s.setDoc(paths.page(ORG, SITE, id), page);
  const { connectionPath, sealCredentials, getConnection } = await import('../../lib/publishing/connections');
  await getConnection(ORG, 'cloudflare');
  await s.updateDoc(connectionPath(ORG, 'cloudflare'), { status: 'connected', media_ready: true, auth_method: 'api_token',
    cloudflare: { account_id: ACCOUNT, account_name: 'Agency', bucket: 'agency-originals', public_bucket: 'agency-public', endpoint: 'https://example.test' },
    encrypted_credentials: sealCredentials(ORG, 'cloudflare', { api_token: 'synthetic-cf', access_key_id: 'synthetic-key', secret_access_key: 'synthetic-secret' }) });
  const { getSiteDomains, siteDomainConfigPath, getOrganizationDomains } = await import('../../lib/publishing/domain-config');
  await getSiteDomains(ORG, SITE); await getOrganizationDomains(ORG);
  if (options.mediaHost !== false) await s.updateDoc(siteDomainConfigPath(ORG, SITE), { active: { website_host: 'www.example.com', media_host: 'media.example.com', media_path_prefix: '' } });
}

/** Freezes what is saved now as the last verified publication, as the runner does. */
async function publish(extra: Record<string, unknown> = {}, designed: Record<string, unknown> = {}) {
  const s = await store();
  const { saveSnapshot } = await import('../../lib/publishing/publication-snapshot');
  const pages = await s.listDocs<any>(paths.pages(ORG, SITE));
  const frozen = { ...projectStaticPublication({ site: { id: SITE, name: 'My Site', domain: 'www.example.com' }, settings: await s.getDoc<any>(paths.settings(ORG, SITE)), pages, partials: [], menus: [], media: [], blockTypes: [], pageTemplates: [], redirects: [],
    contentTypes: [eventType], forms: [], extensions: [], liveBaseUrl: base, ...designed } as never, { siteUrl: 'https://www.example.com', coreCommit: 'f'.repeat(40), publishedAt: '2026-12-03T10:00:00Z', noindex: false, coreBlockTypes: CORE_BLOCK_TYPES } as never), ...extra };
  const reference = await saveSnapshot({ orgId: ORG, siteId: SITE, jobId: 'job1' }, frozen);
  await s.setDoc(`${paths.site(ORG, SITE)}/publishing_targets/main`, { last_publication: { ...reference, snapshot_job_id: 'job1', publication_id: String(extra.publication_id ?? 'pub1') } });
  const { refreshLiveListsAfterPublication } = await import('../../lib/live-lists');
  await refreshLiveListsAfterPublication(ORG, SITE, MAIN_VERSION_ID);
  return frozen as any;
}
async function save(id: string, update: Partial<Page>) {
  const { vstore } = await import('../../lib/version-store');
  await vstore.writePage(ORG, SITE, MAIN_VERSION_ID, id, update, { actor: 'portal', actorId: 'u1' });
}

beforeEach(() => {
  objects = new Map([[`private/media/abc123defg/prepared/v3/${SHA}/w640.webp`, 'WEBP-BYTES']]); deleted = []; puts = []; reads = [];
  vi.spyOn(S3Client.prototype, 'send').mockImplementation((async (command: unknown) => {
    if (command instanceof PutObjectCommand) { puts.push(command.input.Key!); objects.set(command.input.Key!, typeof command.input.Body === 'string' ? command.input.Body : Buffer.from(command.input.Body as Uint8Array).toString()); return {}; }
    if (command instanceof DeleteObjectCommand) { deleted.push(command.input.Key!); objects.delete(command.input.Key!); return {}; }
    if (command instanceof GetObjectCommand) {
      reads.push(`${command.input.Bucket}/${command.input.Key}`);
      const body = objects.get(command.input.Key!);
      if (body === undefined) throw new Error('NoSuchKey');
      return { ContentLength: body.length, Body: { transformToByteArray: async () => Buffer.from(body) } };
    }
    throw new Error('unexpected storage call');
  }) as never);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, result: { rules: [] } }), { status: 200 })));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('live lists', () => {
  it('hold what the published page shows, so that page leaves its own list alone', async () => {
    await setup();
    const frozen = await publish();
    const [file] = files();
    expect(files()).toHaveLength(1);
    expect(titles(file!)).toEqual(['Alfa', 'Beta']);
    expect(file!.published_at).toBe('2026-12-03T10:00:00Z');
    const html = renderBlocks(frozen.pages.find((page: Page) => page.id === 'start').blocks, { registry: buildCoreBlockRegistry(), renderVersion: 22, pageSource: createPageSource(frozen.contentTypes, frozen.pages, 'always'),
      context: { page: { id: 'start', title: 'Start' }, site: { ...frozen.settings, live_base_url: base, live_lists: true } } } as never);
    expect(html).toContain(`data-tr-live="${base}/_list-${file!.key}.json"`);
    expect(html).toContain(`data-tr-live-hash="${file!.hash}"`);
    expect((await state()).types).toEqual(['event']);
  });

  it('show a record without its own page as soon as it is published, and drop it when it is not', async () => {
    await setup();
    await publish();
    const { createPage } = await import('../../lib/page-create');
    const { page } = await createPage({ orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID }, { title: 'Gamma', content_type: 'event', status: 'published', own_page: false, fields: { starts: '2099-05-15', city: 'Ystad', internal: 'SECRET' } } as Partial<Page>, 'portal', 'u1');
    expect(titles(files()[0]!)).toEqual(['Alfa', 'Gamma', 'Beta']);
    expect(files()[0]!.choices).toEqual([[['Lund', 'Lund'], ['Ystad', 'Ystad']]]);
    expect(JSON.stringify(files())).not.toContain('SECRET');
    await save(page.id, { title: 'Gamma 2' });
    expect(titles(files()[0]!)).toEqual(['Alfa', 'Gamma 2', 'Beta']);
    await save(page.id, { status: 'draft' });
    expect(titles(files()[0]!)).toEqual(['Alfa', 'Beta']);
  });

  it('wait for the publication before they show a record with its own page', async () => {
    await setup();
    await publish();
    const s = await store();
    const { id, ...created } = event('c', 'Gamma', { starts: '2099-05-15' }) as any;
    await s.setDoc(paths.page(ORG, SITE, id), created);
    await save('a', { title: 'Alfa ny' });
    expect(titles(files()[0]!)).toEqual(['Alfa', 'Beta']);
    await publish({ publication_id: 'pub2' });
    expect(titles(files()[0]!)).toEqual(['Alfa ny', 'Gamma', 'Beta']);
    await save('b', { status: 'draft' });
    expect(titles(files()[0]!)).toEqual(['Alfa ny', 'Gamma']);
    const { vstore } = await import('../../lib/version-store');
    await vstore.deletePage(ORG, SITE, MAIN_VERSION_ID, 'c');
    expect(titles(files()[0]!)).toEqual(['Alfa ny']);
  });

  it('follow a record whose own page is turned off or on', async () => {
    const cards = { ...listBlock, children: undefined, type: 'core/page_list', data: { ...listBlock.data, source_type: undefined } };
    await setup({ pages: [{ ...start, blocks: [cards] }, event('a', 'Alfa'), event('b', 'Beta', { starts: '2099-06-01' }, { own_page: false })] });
    await publish();
    const links = () => [...files()[0]!.items.join('').matchAll(/href="([^"]*)"/g)].map(match => match[1]);
    expect(new Set(links())).toEqual(new Set(['/event/a/']));
    await save('a', { own_page: false });
    expect(links()).toEqual([]);
    expect(files()[0]!.items).toHaveLength(2);
    // On again: its page is in the last publication, so it links; the other's is not.
    await save('a', { own_page: true });
    await save('b', { own_page: true });
    expect(new Set(links())).toEqual(new Set(['/event/a/']));
  });

  it('keep the published design until the next publication', async () => {
    await setup();
    await publish();
    await save('start', { blocks: [{ ...listBlock, children: [{ id: 'p', type: 'core/prose', data: { html: '<p>NY DESIGN</p>' } }] }] as never });
    await save('a', { own_page: false, title: 'Alfa ny' });
    expect(files()).toHaveLength(1);
    expect(titles(files()[0]!)).toEqual(['Alfa ny', 'Beta']);
    expect(JSON.stringify(files())).not.toContain('NY DESIGN');
    const before = [...objects.keys()].find(name => name.includes('_list-'))!;
    await publish({ publication_id: 'pub2' });
    expect(JSON.stringify(files())).toContain('NY DESIGN');
    expect(deleted).toContain(before);
  });

  it('write nothing for other types, other versions and unchanged content', async () => {
    await setup();
    await publish();
    const written = puts.length;
    await save('start', { title: 'Start 2' });
    await save('a', { seo_title: 'Only metadata' });
    const { vstore } = await import('../../lib/version-store');
    await (await store()).setDoc(paths.version(ORG, SITE, 'branch'), { name: 'Branch', kind: 'branch', base_version_id: 'main', created_at: new Date().toISOString() });
    await vstore.writePage(ORG, SITE, 'branch', 'a', { own_page: false, title: 'In a branch' }, { actor: 'portal', actorId: 'u1' });
    expect(puts.length).toBe(written);
  });

  it('do nothing on a site without a media host, and never fail a save', async () => {
    await setup({ mediaHost: false });
    await publish();
    await save('a', { own_page: false, title: 'Alfa ny' });
    expect(puts).toEqual([]);
    await setup();
    await publish();
    vi.mocked(S3Client.prototype.send).mockRejectedValue(new Error('storage down'));
    await save('a', { own_page: false, title: 'Alfa ny' });
    expect((await (await store()).getDoc<Page>(paths.page(ORG, SITE, 'a')))!.title).toBe('Alfa ny');
  });

  it('run once more when a save arrives while they are written', async () => {
    await setup();
    await publish();
    const real = vi.mocked(S3Client.prototype.send).getMockImplementation()!;
    let nested: Promise<void> | undefined;
    vi.mocked(S3Client.prototype.send).mockImplementation((async (command: unknown, options: unknown) => {
      if (command instanceof PutObjectCommand && !nested) { nested = save('b', { own_page: false, title: 'Beta sist' }); await nested; }
      return (real as any).call(undefined, command, options);
    }) as never);
    await save('a', { own_page: false, title: 'Alfa ny' });
    expect(titles(files()[0]!)).toEqual(['Alfa ny', 'Beta sist']);
    expect((await state()).lease_until).toBe(0);
  });
});

// Render version 38: "More news" below every article follows each publication by itself.
describe('lists in a shared template', () => {
  const more = { id: 'more', type: 'core/repeater', data: { source_type: 'pages', content_type: 'event', sort_by: 'starts', sort_order: 'asc', limit: 2, exclude_current: true }, children: card };
  const template = (list: unknown = more) => ({ pageTemplates: [{ id: 'article', name: 'Article', status: 'published', blocks: [{ id: 'body', type: 'template_content_slot', data: {} }, list] }] });
  const article = (id: string, title: string, starts: string) => event(id, title, { starts }, { template: 'article' });
  async function prepare(renderVersion = 38) {
    await setup({ pages: [article('a', 'Alfa', '2099-01-01'), article('b', 'Beta', '2099-02-01'), article('c', 'Gamma', '2099-03-01'), article('d', 'Delta', '2099-04-01')] });
    await (await store()).updateDoc(paths.settings(ORG, SITE), { render_version: renderVersion });
  }

  it('are written by each publication, with one more item than they show for the page that leaves itself out', async () => {
    await prepare();
    await publish({}, template());
    expect(files()).toHaveLength(1);
    expect(titles(files()[0]!)).toEqual(['Alfa', 'Beta', 'Gamma']);
    const { id, ...created } = article('e', 'Nyast', '2098-01-01') as any;
    await (await store()).setDoc(paths.page(ORG, SITE, id), created);
    await publish({ publication_id: 'pub2' }, template());
    expect(files()).toHaveLength(1);
    expect(titles(files()[0]!)).toEqual(['Nyast', 'Alfa', 'Beta']);
  });

  it('never show a saved change before it is published', async () => {
    await prepare();
    await publish({}, template());
    const written = puts.length;
    await save('a', { title: 'Alfa ny' });
    await save('b', { status: 'draft' });
    expect(puts.length).toBe(written);
    expect((await state()).types).toEqual([]);
    const { refreshLiveLists } = await import('../../lib/live-lists');
    await refreshLiveLists(ORG, SITE);
    expect(titles(files()[0]!)).toEqual(['Alfa', 'Beta', 'Gamma']);
  });

  it('are written also when the page that is rendered first hides them', async () => {
    await prepare();
    await publish({}, template({ id: 'wrap', type: 'core/show_if', data: { condition: 'page.id !== "a"' }, children: [more] }));
    expect(titles(files()[0]!)).toEqual(['Alfa', 'Beta', 'Gamma']);
  });

  it('are tried again when storage fails for a moment', async () => {
    await prepare();
    const real = vi.mocked(S3Client.prototype.send).getMockImplementation()!;
    let failed = 0;
    vi.mocked(S3Client.prototype.send).mockImplementation((async (command: unknown, options: unknown) => {
      if (command instanceof PutObjectCommand && failed++ < 1) throw new Error('storage down');
      return (real as any).call(undefined, command, options);
    }) as never);
    await publish({}, template());
    expect(titles(files()[0]!)).toEqual(['Alfa', 'Beta', 'Gamma']);
  });

  it('stay as they were on a site with an older render version', async () => {
    await prepare(37);
    await publish({}, template());
    expect(puts).toEqual([]);
  });
});

describe('publication warnings', () => {
  it('say when a list cannot update without a publication', async () => {
    const { publicationLiveListWarnings } = await import('../../lib/publishing/content-preflight');
    const page = (data: Record<string, unknown>, type = 'core/repeater') => ({ id: 'start', blocks: [{ id: 's', type: 'core/section', data: {}, children: [{ id: 'l', type, data: { live_updates: true, content_type: 'event', ...data } }] }] });
    const site = { live_base_url: base };
    expect(publicationLiveListWarnings({ site, pages: [page({ source_type: 'pages' }), page({}, 'core/page_list')] as never })).toEqual([]);
    expect(publicationLiveListWarnings({ site, pages: [page({ paginate: 5 }, 'core/page_list')] as never })).toEqual([expect.stringContaining('page start')]);
    expect(publicationLiveListWarnings({ site: {}, pages: [page({}, 'core/page_list')] as never })).toEqual([expect.stringContaining('no media host')]);
    expect(publicationLiveListWarnings({ site: {}, pages: [page({ live_updates: false }, 'core/page_list')] as never })).toEqual([]);
  });
});

describe('images in live lists', () => {
  const address = `/api/sites/${SITE}/media/m1/content`;
  const record = (extra: Record<string, unknown> = {}) => ({ filename: 'photo.jpg', cdn_url: address, mime_type: 'image/jpeg', sha256: SHA, created_at: '2026-12-01T00:00:00Z', alt_text: '',
    storage: { provider: 'organization_r2', state: 'ready', account_id: ACCOUNT, bucket: 'agency-originals', key: 'private/original.jpg', generation: 'g', grant_expires_at: '2026-12-01T00:00:00Z' }, ...extra });
  function prepared() {
    const variants = ['w320', 'original'].flatMap(slot => ['webp', 'avif'].map(format => ({ slot, width: slot === 'w320' ? 320 : 640, format, sha256: 'd'.repeat(64), size_bytes: 1000 })));
    return { preparation: { state: 'ready', recipe: 'v3', source_sha256: SHA }, prepared_image: { format: 1, recipe: 'v3', source_sha256: SHA, recipe_sha256: 'e'.repeat(64), mime_type: 'image/jpeg', width: 640, height: 480, source_width: 640, source_height: 480, pages: 1, animated: false, source_format: 'jpeg', variants } };
  }

  it('leave an image out until it is prepared, then show a prepared copy, never the original', async () => {
    await setup();
    const s = await store();
    await s.setDoc(`${paths.media(ORG, SITE)}/m1`, record());
    await publish();
    await save('a', { own_page: false, fields: { starts: '2099-05-01T18:00', city: 'Lund', image: address } });
    expect(titles(files()[0]!)).toEqual(['Alfa', 'Beta']);
    expect(JSON.stringify(files())).not.toContain('/api/sites/');
    expect((await state()).waiting_media).toEqual(['m1']);
    const ready = prepared();
    const { preparedImageMetadata } = await import('../../lib/publishing/media-storage');
    const item = { ...record(), ...ready } as never;
    expect(preparedImageMetadata(item)).not.toBeNull();
    for (const slot of ['w320', 'original']) objects.set(`private/media/abc123defg/prepared/v3/${SHA}/${slot}.webp`, `WEBP ${slot}`);
    await s.updateDoc(`${paths.media(ORG, SITE)}/m1`, ready);
    await (await import('../../lib/live-lists')).liveListMediaReady(ORG, SITE, ['m1']);
    const item0 = files()[0]!.items[0]!;
    expect(item0).toContain(`${base}/images/${SHA.slice(0, 16)}.original.webp`);
    expect(item0).toContain(`${base}/images/${SHA.slice(0, 16)}.w320.webp 320w`);
    expect(item0).toContain('width="640"');
    expect(objects.get(key(`images/${SHA.slice(0, 16)}.w320.webp`))).toBe('WEBP w320');
    expect(reads.every(read => /\/prepared\/v3\//.test(read))).toBe(true);
    // Gone from the list, gone from the bucket; and copied only once while it is there.
    const copies = reads.length;
    await save('a', { title: 'Alfa ny' });
    expect(reads.length).toBe(copies);
    await save('a', { status: 'draft' });
    expect(objects.has(key(`images/${SHA.slice(0, 16)}.w320.webp`))).toBe(false);
  });

  it('use the address the last publication serves', async () => {
    await setup();
    await (await store()).setDoc(`${paths.media(ORG, SITE)}/m1`, record());
    await publish({ media_manifest: { entries: [{ id: 'm1', cdn_url: 'https://media.example.com/photo.jpg', sha256: SHA, media_recipe: 'v3' }] } });
    await save('a', { own_page: false, fields: { starts: '2099-05-01T18:00', city: 'Lund', image: address } });
    expect(files()[0]!.items[0]).toContain('https://media.example.com/photo.jpg');
    expect(reads).toEqual([]);
    expect((await state()).waiting_media).toEqual([]);
  });

  it('never name a file of another site or a deleted one', async () => {
    await setup();
    await publish();
    await (await store()).updateDoc(paths.page(ORG, SITE, 'a'), { own_page: false, fields: { starts: '2099-05-01T18:00', city: 'Lund', image: 'https://portal.example.test/api/sites/other/media/x/content?token=abc' } });
    await save('b', { own_page: false, title: 'Beta ny' });
    expect(titles(files()[0]!)).toEqual(['Alfa', 'Beta ny']);
    expect(JSON.stringify(files())).not.toMatch(/api\/sites|token=abc/);
  });
});
