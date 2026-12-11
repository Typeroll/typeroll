// Deleting a media file and pointing it elsewhere (lib/media/forwarding.ts):
// one delete removes the bytes and every published copy as before, and may
// keep the file's usages showing another file or address (preview and
// publication) and forward its old public addresses (301) from the next
// publication. A file deleted plainly can be pointed elsewhere afterwards.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { paths, type Media } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const ORG = 'org';
const SITE = 'site';
const PREFIX = 'media/abcdefghij';
const ORG_HOST = 'media.example.net';
const WEBSITE = 'www.example.test';
const ACCOUNT = 'a'.repeat(32);
const sha = (c: string) => c.repeat(64);
const privateUrl = (id: string) => `https://cms.example.com/api/sites/${SITE}/media/${id}/content`;
const OLD_BASE = `${PREFIX}/${sha('a').slice(0, 16)}-old.jpg`;
const OLD_URL = `https://${ORG_HOST}/${OLD_BASE}`;

let permission: 'read' | 'write' | 'admin' = 'admin';
let fake: { public: Set<string>; purged: string[] };

function record(id: string, c: string, filename: string, over: Partial<Media> = {}): Media {
  return { id, filename, mime_type: 'image/jpeg', sha256: sha(c), size_bytes: 3, created_at: '2026-01-01T00:00:00.000Z', cdn_url: privateUrl(id),
    storage: { provider: 'organization_r2', account_id: ACCOUNT, bucket: 'private-bucket', key: `private/${PREFIX}/originals/${sha(c)}/${filename}`, generation: '1', state: 'ready', grant_expires_at: '' },
    ...over } as Media;
}

async function store() { return (await import('../../lib/datastore')).getStore(); }

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  vi.resetModules();
  permission = 'admin';
  vi.stubEnv('PORTAL_PUBLIC_URL', 'https://cms.example.com');
  vi.doMock('../../lib/access', async () => {
    const actual = await vi.importActual<typeof import('../../lib/access')>('../../lib/access');
    return { ...actual, requireSiteAccess: vi.fn(async (_cookies: unknown, siteId: string | undefined) => siteId === SITE
      ? { ok: true as const, value: { session: { orgId: ORG, userId: 'u1' }, site: { id: SITE }, owner_org_id: ORG, permission } }
      : { ok: false as const, response: actual.json({ error: 'Not found' }, 404) }) };
  });
  vi.doMock('../../lib/api-auth', async () => {
    const actual = await vi.importActual<typeof import('../../lib/api-auth')>('../../lib/api-auth');
    return { ...actual, requireApiKey: async (request: Request) => ({ ok: true, value: { request, keyPrefix: 'synthetic', path: '/x', orgId: ORG, siteId: SITE, versionId: 'main', permission } }) };
  });
  vi.doMock('../../lib/publishing/media-storage', () => ({ storageClient: async () => ({ send: async () => ({ Errors: [] }) }) }));
  const s = await store();
  await s.setDoc(paths.site(ORG, SITE), { name: 'Synthetic', media_id: 'abcdefghij', created_at: '2026-01-01T00:00:00.000Z' });
  const { organizationDomainConfigPath, siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
  await s.setDoc(organizationDomainConfigPath(ORG), { revision: 'r', default_domain: null, sites_domain: 'sites.example.net', media_host: ORG_HOST, dns_mode: 'automatic', verified_at: null });
  await s.setDoc(siteDomainConfigPath(ORG, SITE), { revision: 'r', dns_mode: 'automatic', state: 'live', media_aliases: [],
    desired: { website_host: WEBSITE, media_host: null, media_path_prefix: '' }, active: { website_host: WEBSITE, media_host: null, media_path_prefix: '' } });
  const { connectionPath } = await import('../../lib/publishing/connections');
  await s.setDoc(connectionPath(ORG, 'cloudflare'), { revision: 'r', status: 'connected', media_ready: true, cloudflare: { account_id: ACCOUNT, bucket: 'private-bucket', public_bucket: 'public-bucket' } });
  const media = (item: Media) => s.setDoc(`${paths.media(ORG, SITE)}/${item.id}`, item);
  await media(record('oldphoto01', 'a', 'old.jpg', { published_url: OLD_URL, public_path: '/old.jpg', source_aliases: [OLD_URL, `https://${ORG_HOST}/${PREFIX}/old.jpg`] }));
  await media(record('newphoto02', 'b', 'new.jpg'));
  await media(record('thirdpic03', 'c', 'third.jpg'));
  await media(record('pending004', 'd', 'pending.jpg', { storage: { ...record('x', 'd', 'p').storage!, state: 'uploading' } }));
  await media(record('unused0005', 'e', 'unused.jpg'));
  await s.setDoc(paths.page(ORG, SITE, 'home', 'main'), { title: 'Home', slug: 'home', status: 'published', content_mode: 'html',
    html_content: `<img src="${privateUrl('oldphoto01')}" alt="The old hall">` });
  fake = { public: new Set([OLD_BASE, `${OLD_BASE}.v2.w320.${sha('a').slice(0, 16)}.webp`, `${PREFIX}/old.jpg`, `${PREFIX}/${sha('b').slice(0, 16)}-new.jpg`]), purged: [] };
  const { publicCopyRuntime } = await import('../../lib/media/public-copies');
  publicCopyRuntime.storage = async () => ({ public_bucket: 'public-bucket', original_bucket: 'private-bucket',
    list: async (bucket, prefix) => bucket === 'public-bucket' ? [...fake.public].filter(key => key.startsWith(prefix)) : [],
    removeMany: async (_bucket, keys) => { for (const key of keys) fake.public.delete(key); return { deleted: keys, failed: [] }; } });
  publicCopyRuntime.purger = async () => ({ purge: async urls => { fake.purged.push(...urls); } });
});

async function route(file: string, method: string, mediaId: string | null, body?: unknown, raw?: string, v1 = false) {
  const modules: Record<string, () => Promise<Record<string, unknown>>> = {
    delete: () => v1 ? import('../../pages/api/v1/sites/[siteId]/media/[mediaId]/delete') : import('../../pages/api/sites/[siteId]/media/[mediaId]/delete'),
    forward: () => v1 ? import('../../pages/api/v1/sites/[siteId]/media/[mediaId]/forward') : import('../../pages/api/sites/[siteId]/media/[mediaId]/forward'),
    deleted: () => v1 ? import('../../pages/api/v1/sites/[siteId]/media/deleted') : import('../../pages/api/sites/[siteId]/media/deleted'),
    references: () => import('../../pages/api/sites/[siteId]/media/[mediaId]/references'),
    search: () => import('../../pages/api/sites/[siteId]/media/search'),
    item: () => v1 ? import('../../pages/api/v1/sites/[siteId]/media/[mediaId]') : import('../../pages/api/sites/[siteId]/media/[mediaId]'),
  };
  const handler = (await modules[file]!())[method] as APIRoute;
  const init: RequestInit = { method, ...(raw !== undefined ? { body: raw } : body !== undefined ? { body: JSON.stringify(body) } : {}) };
  const response = await handler({ request: new Request(`https://cms.example.com/api/sites/${SITE}/media/${mediaId ?? ''}${file === 'deleted' || file === 'search' ? `?${raw ?? ''}` : ''}`, file === 'deleted' || file === 'search' ? { method } : init),
    params: { siteId: SITE, ...(mediaId ? { mediaId } : {}) }, cookies: { get: () => undefined }, locals: {} } as never) as Response;
  return { status: response.status, body: await response.json() as Record<string, any> };
}
const exists = async (id: string) => Boolean(await (await store()).getDoc(`${paths.media(ORG, SITE)}/${id}`));
const tombstone = async (id: string) => (await store()).getDoc<any>(`${paths.site(ORG, SITE)}/media_removals/${id}`);
const homePage = async () => (await store()).getDoc<any>(paths.page(ORG, SITE, 'home', 'main'));

describe('POST …/media/{id}/delete', () => {
  it('needs a site administrator to point the file elsewhere, and write access for a plain delete', async () => {
    permission = 'write';
    const refused = await route('delete', 'POST', 'oldphoto01', { forward: { media_id: 'newphoto02' } });
    expect(refused).toMatchObject({ status: 403, body: { code: 'admin_required' } });
    expect(await exists('oldphoto01')).toBe(true);
    permission = 'read';
    expect((await route('delete', 'POST', 'unused0005', {})).status).toBe(403);
    permission = 'write';
    expect(await route('delete', 'POST', 'unused0005', {})).toMatchObject({ status: 200, body: { deleted: true } });
  });

  it('validates its input with 400 codes before anything changes', async () => {
    const cases: Array<[unknown, string, string?]> = [
      [{ typo: true }, 'invalid_delete_options'],
      [[], 'invalid_delete_options'],
      [{ forward: { media_id: 'newphoto02', url: '/x' } }, 'invalid_media_pointer'],
      [{ forward: 'newphoto02' }, 'invalid_media_pointer'],
      [{ usages: { media_id: '../other' } }, 'invalid_media_id'],
      [{ usages: { url: 'javascript:alert(1)' } }, 'invalid_url'],
      [{ usages: { url: 'https://user:secret@example.test/a.jpg' } }, 'invalid_url'],
      [{ forward: { url: '//evil.example/a.jpg' } }, 'invalid_url'],
      [{ forward: { url: 'relative/path.jpg' } }, 'invalid_url'],
      [{ forward: { url: `https://example.test/${'a'.repeat(2050)}` } }, 'invalid_url'],
      [{ usages: { url: privateUrl('newphoto02') } }, 'invalid_url'],
    ];
    for (const [body, code] of cases) expect(await route('delete', 'POST', 'oldphoto01', body)).toMatchObject({ status: 400, body: { code } });
    expect(await route('delete', 'POST', 'oldphoto01', undefined, '{not json')).toMatchObject({ status: 400, body: { code: 'invalid_json' } });
    expect(await exists('oldphoto01')).toBe(true);
  });

  it('answers 404 for a missing file or target and 409 for an unfinished target, the file itself and a cycle', async () => {
    expect(await route('delete', 'POST', 'missing001', { forward: { media_id: 'newphoto02' } })).toMatchObject({ status: 404, body: { code: 'media_not_found' } });
    expect(await route('delete', 'POST', 'oldphoto01', { usages: { media_id: 'missing001' } })).toMatchObject({ status: 404, body: { code: 'media_not_found' } });
    expect(await route('delete', 'POST', 'oldphoto01', { forward: { media_id: 'pending004' } })).toMatchObject({ status: 409, body: { code: 'media_replacement_not_ready' } });
    expect(await route('delete', 'POST', 'oldphoto01', { usages: { media_id: 'oldphoto01' } })).toMatchObject({ status: 409, body: { code: 'media_replacement_cycle' } });
    await (await store()).updateDoc(`${paths.media(ORG, SITE)}/thirdpic03`, { replacement_media_id: 'unused0005' });
    await (await store()).updateDoc(`${paths.media(ORG, SITE)}/unused0005`, { replacement_media_id: 'oldphoto01' });
    expect(await route('delete', 'POST', 'oldphoto01', { forward: { media_id: 'thirdpic03' } })).toMatchObject({ status: 409, body: { code: 'media_replacement_in_use' } });
    await (await store()).updateDoc(`${paths.media(ORG, SITE)}/unused0005`, { replacement_media_id: 'newphoto02' });
    await (await store()).updateDoc(`${paths.media(ORG, SITE)}/newphoto02`, { replacement_media_id: 'oldphoto01' });
    expect(await route('delete', 'POST', 'oldphoto01', { forward: { media_id: 'thirdpic03' } })).toMatchObject({ status: 409, body: { code: 'media_replacement_in_use' } });
    expect(await exists('oldphoto01')).toBe(true);
  });

  it('deletes the bytes and published copies, keeps a hidden tombstone, and records usages and forwarding before answering', async () => {
    const done = await route('delete', 'POST', 'oldphoto01', { forward: { media_id: 'newphoto02' }, usages: { media_id: 'newphoto02' } });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ deleted: true, complete: true, media_id: 'oldphoto01',
      usages: { media_id: 'newphoto02', content_total: 1, preserves_alt_text: true },
      forward: { media_id: 'newphoto02', applies_from: 'next_publication', status_code: 301 } });
    expect(done.body.forward.addresses.media_hosts).toEqual(expect.arrayContaining([OLD_URL, `https://${ORG_HOST}/${PREFIX}/old.jpg`]));
    // Usages are handled: nobody is asked to remove references.
    expect(done.body.warnings.join(' ')).not.toContain('Remove the references');
    expect(await exists('oldphoto01')).toBe(false);
    expect([...fake.public]).toEqual([`${PREFIX}/${sha('b').slice(0, 16)}-new.jpg`]);
    expect(fake.purged).toEqual(expect.arrayContaining([OLD_URL]));
    expect(await tombstone('oldphoto01')).toMatchObject({ state: 'complete', replacement_media_id: 'newphoto02', replacement_url: null,
      forward_to: { media_id: 'newphoto02' }, points_to: 'usages_forward', deleted_at: expect.any(String), identity: { filename: 'old.jpg', published_url: OLD_URL } });
    // Saved content is untouched.
    expect((await homePage()).html_content).toContain(privateUrl('oldphoto01'));
    // Never offered again: not in the library search, not selectable.
    const search = await route('search', 'GET', null);
    expect(search.body.media.map((item: Media) => item.id)).not.toContain('oldphoto01');
    expect((await route('item', 'GET', 'oldphoto01')).status).toBe(404);
  });

  it('leaves a plain DELETE as it was, apart from the tombstone it always kept', async () => {
    const plain = await route('item', 'DELETE', 'oldphoto01');
    expect(plain.status).toBe(200);
    expect(plain.body).not.toHaveProperty('deleted');
    expect(plain.body).not.toHaveProperty('forward');
    expect(plain.body).not.toHaveProperty('usages');
    expect(plain.body).toMatchObject({ ok: true, media_id: 'oldphoto01', complete: true });
    expect(plain.body.warnings.join(' ')).toContain('Remove the references, then publish');
    const saved = await tombstone('oldphoto01');
    expect(saved).toMatchObject({ deleted_at: expect.any(String) });
    expect(saved.points_to).toBeUndefined();
  });

  it('works through the API with the same permissions and codes', async () => {
    permission = 'write';
    expect(await route('delete', 'POST', 'oldphoto01', { usages: { url: '/kontakt' } }, undefined, true)).toMatchObject({ status: 403, body: { code: 'admin_required' } });
    expect(await route('delete', 'POST', 'oldphoto01', { usages: { url: 'ftp://x' } }, undefined, true)).toMatchObject({ status: 400, body: { code: 'invalid_url' } });
    permission = 'admin';
    expect(await route('delete', 'POST', 'missing001', { usages: { url: '/kontakt' } }, undefined, true)).toMatchObject({ status: 404, body: { code: 'media_not_found' } });
    const done = await route('delete', 'POST', 'oldphoto01', { usages: { url: '/kontakt' } }, undefined, true);
    expect(done).toMatchObject({ status: 200, body: { deleted: true, usages: { url: '/kontakt' } } });
    expect(await tombstone('oldphoto01')).toMatchObject({ replacement_url: '/kontakt', forward_to: null, points_to: 'usages' });
  });

  it('reports 207 like DELETE when a published copy could not be removed', async () => {
    const { publicCopyRuntime } = await import('../../lib/media/public-copies');
    const storage = await publicCopyRuntime.storage(ORG);
    publicCopyRuntime.storage = async () => ({ ...storage, removeMany: async () => { throw new Error('R2 unavailable'); } });
    const partial = await route('delete', 'POST', 'oldphoto01', { forward: { media_id: 'newphoto02' } });
    expect(partial.status).toBe(207);
    expect(partial.body).toMatchObject({ deleted: true, complete: false, forward: { media_id: 'newphoto02' } });
    expect(await tombstone('oldphoto01')).toMatchObject({ state: 'pending', forward_to: { media_id: 'newphoto02' } });
  });
});

describe('usages at preview and publication', () => {
  const content = async () => ({ pages: [await homePage()], settings: {} });

  it('shows the target library file (its address) at preview, alt text kept', async () => {
    await route('delete', 'POST', 'oldphoto01', { usages: { media_id: 'newphoto02' } });
    const { applySiteMediaReplacements } = await import('../../lib/media/replacement');
    const page = await applySiteMediaReplacements(await homePage(), ORG, SITE);
    expect(page.html_content).toBe(`<img src="${privateUrl('newphoto02')}" alt="The old hall">`);
  });

  it('shows a given address at preview and in the publication', async () => {
    await route('delete', 'POST', 'oldphoto01', { usages: { url: 'https://images.example.org/hall.jpg' } });
    const { applySiteMediaReplacements } = await import('../../lib/media/replacement');
    expect((await applySiteMediaReplacements(await homePage(), ORG, SITE)).html_content).toBe('<img src="https://images.example.org/hall.jpg" alt="The old hall">');
    const { publicationMediaManifest } = await import('../../lib/publishing/media-manifest');
    const mapped = await publicationMediaManifest(ORG, SITE, await content(), WEBSITE);
    expect(JSON.stringify(mapped.content)).toContain('<img src=\\"https://images.example.org/hall.jpg\\" alt=\\"The old hall\\">');
    expect(mapped.manifest).toBeNull();
  });

  it('publishes the target file at its public address in place of the deleted one', async () => {
    await route('delete', 'POST', 'oldphoto01', { usages: { media_id: 'newphoto02' } });
    const { publicationMediaManifest } = await import('../../lib/publishing/media-manifest');
    const mapped = await publicationMediaManifest(ORG, SITE, await content(), WEBSITE);
    const entry = mapped.manifest!.entries.find((item: any) => item.id === 'newphoto02')!;
    expect(entry.cdn_url).toBe(`https://${ORG_HOST}/${PREFIX}/new.jpg`);
    expect((mapped.content as any).pages[0].html_content).toBe(`<img src="${entry.cdn_url}" alt="The old hall">`);
    expect(mapped.manifest!.entries.map((item: any) => item.id)).toEqual(['newphoto02']);
  });

  it('follows a chain when the target is deleted later with its own usages, and refuses to strand it otherwise', async () => {
    await route('delete', 'POST', 'oldphoto01', { usages: { media_id: 'newphoto02' }, forward: { media_id: 'newphoto02' } });
    expect(await route('item', 'DELETE', 'newphoto02')).toMatchObject({ status: 409, body: { code: 'media_replacement_in_use' } });
    expect(await route('delete', 'POST', 'newphoto02', { usages: { media_id: 'thirdpic03' } })).toMatchObject({ status: 409, body: { code: 'media_replacement_in_use', details: { pointing_media: ['oldphoto01'] } } });
    expect((await route('delete', 'POST', 'newphoto02', { usages: { media_id: 'thirdpic03' }, forward: { url: '/archive' } })).status).toBe(200);
    const { applySiteMediaReplacements } = await import('../../lib/media/replacement');
    expect((await applySiteMediaReplacements(await homePage(), ORG, SITE)).html_content).toContain(privateUrl('thirdpic03'));
  });

  it('keeps the old public address for forwarded files whose usages were left alone, and publishes the forward target', async () => {
    await route('delete', 'POST', 'oldphoto01', { forward: { media_id: 'newphoto02' } });
    const { publicationMediaManifest } = await import('../../lib/publishing/media-manifest');
    const mapped = await publicationMediaManifest(ORG, SITE, await content(), WEBSITE);
    expect((mapped.content as any).pages[0].html_content).toBe(`<img src="${OLD_URL}" alt="The old hall">`);
    // No page uses the target, but the redirect needs it published.
    expect(mapped.manifest!.entries.map((item: any) => item.id)).toEqual(['newphoto02']);
    expect(mapped.warnings.join(' ')).toContain('keeps the file\'s old address');
    expect(mapped.forwardedMediaIds).toEqual(['oldphoto01']);
  });
});

describe('forwarding at publication, per hosting setup', () => {
  const identity = { id: 'oldphoto01', filename: 'old.jpg', sha256: sha('a'), public_path: '/old.jpg', public_path_history: [{ path: '/older.jpg', sha256: sha('a') }],
    cdn_url: privateUrl('oldphoto01'), published_url: OLD_URL, source_aliases: [OLD_URL, `https://${WEBSITE}/media/old.jpg`, 'https://wordpress.example.org/wp-content/uploads/old.jpg'] };
  const removal = (forward: any) => ({ media_id: 'oldphoto01', state: 'complete', identity, created_at: '', updated_at: '', attempts: 1, unpurged_urls: [], forward_to: forward, points_to: 'forward' }) as any;
  const target = record('newphoto02', 'b', 'new.jpg');
  async function plan(hosts: { media_host: string | null }, manifest: any, mediaHosts: any, forward: any = { media_id: 'newphoto02' }, authored: any[] = []) {
    const { planMediaForwards } = await import('../../lib/media/forwarding');
    const { scopeFromDomains } = await import('../../lib/media/public-copies');
    const site = { desired: { website_host: WEBSITE, media_host: hosts.media_host, media_path_prefix: '' }, active: null, media_aliases: [] } as any;
    return planMediaForwards({ removals: [removal(forward)], library: [target], manifest, websiteHost: WEBSITE, scope: scopeFromDomains(PREFIX, { media_host: ORG_HOST }, site), mediaHosts, authored });
  }

  it('organization media host: exact Bulk Redirect items on that host to the target\'s public address', async () => {
    const manifest = { delivery: 'r2', media_host: ORG_HOST, website_host: WEBSITE, media_path_prefix: `/${PREFIX}`, entries: [{ id: 'newphoto02', cdn_url: `https://${ORG_HOST}/${PREFIX}/new.jpg`, aliases: [] }] };
    const result = await plan({ media_host: null }, manifest, 'redirect');
    expect(result.hosts.map(rule => `https://${rule.host}${rule.from_path}`).sort()).toEqual([OLD_URL, `https://${ORG_HOST}/${PREFIX}/old.jpg`, `https://${ORG_HOST}/${PREFIX}/older.jpg`].sort());
    expect(result.hosts.every(rule => rule.to_path === `https://${ORG_HOST}/${PREFIX}/new.jpg` && rule.status_code === 301)).toBe(true);
    // The older address on the website itself becomes a site redirect; other sites' addresses are not ours.
    expect(result.website).toEqual([expect.objectContaining({ from_path: '/media/old.jpg', to_path: `https://${ORG_HOST}/${PREFIX}/new.jpg`, status_code: 301, id: expect.stringMatching(/^media-forward-/) })]);
    expect(JSON.stringify(result)).not.toContain('wordpress.example.org');
    expect(result.warnings).toEqual([]);
  });

  it('site media host: items on the site host at its own paths', async () => {
    const manifest = { delivery: 'r2', media_host: 'media.example.test', website_host: WEBSITE, media_path_prefix: '', entries: [{ id: 'newphoto02', cdn_url: 'https://media.example.test/new.jpg', aliases: [] }] };
    const result = await plan({ media_host: 'media.example.test' }, manifest, 'redirect');
    expect(result.hosts.filter(rule => rule.host === 'media.example.test').map(rule => rule.from_path).sort()).toEqual([`/${sha('a').slice(0, 16)}-old.jpg`, '/old.jpg', '/older.jpg']);
    expect(result.hosts.every(rule => rule.to_path === 'https://media.example.test/new.jpg')).toBe(true);
  });

  it('media served with the website: site redirects on every old website path, never over a live file or an authored rule', async () => {
    const manifest = { delivery: 'static', media_host: WEBSITE, website_host: WEBSITE, media_path_prefix: '/media', entries: [
      { id: 'newphoto02', cdn_url: `https://${WEBSITE}/media/new.jpg`, aliases: [] }, { id: 'other', cdn_url: `https://${WEBSITE}/media/older.jpg`, aliases: [] }] };
    const result = await plan({ media_host: null }, manifest, 'skip', { url: '/kontakt' }, [{ from_path: '/media/old.jpg' }]);
    const from = result.website.map(rule => rule.from_path).sort();
    expect(from).toContain(`/media/${sha('a').slice(0, 16)}-old.jpg`);
    expect(from).not.toContain('/media/old.jpg'); // authored rule wins
    expect(from).not.toContain('/media/older.jpg'); // a live file is never redirected
    expect(result.website.every(rule => rule.to_path === '/kontakt')).toBe(true);
    // A version preview leaves media host addresses to the main publication, silently.
    expect(result.hosts).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it('hosted sites cannot redirect media host addresses: a warning names the host and addresses', async () => {
    const manifest = { delivery: 'static', media_host: WEBSITE, website_host: WEBSITE, media_path_prefix: '/media', entries: [{ id: 'newphoto02', cdn_url: `https://${WEBSITE}/media/new.jpg`, aliases: [] }] };
    const result = await plan({ media_host: null }, manifest, { unsupported: 'hosted sites publish media with the website.' }, { url: 'https://example.org/new' });
    expect(result.hosts).toEqual([]);
    expect(result.website.length).toBeGreaterThan(0);
    expect(result.website[0]!.to_path).toBe('https://example.org/new');
    expect(result.warnings).toEqual([expect.stringContaining(`media host ${ORG_HOST} are not forwarded and answer 404`)]);
    expect(result.warnings[0]).toContain(OLD_URL);
  });

  it('warns instead of failing when the target is not in the publication or was deleted without forwarding', async () => {
    const result = await plan({ media_host: null }, { delivery: 'r2', entries: [] }, 'redirect');
    expect(result.hosts).toEqual([]);
    expect(result.warnings).toEqual([expect.stringContaining('is not part of this publication')]);
  });

  it('keeps only media hosts the hosting account can redirect, and says why for the others', async () => {
    const { supportedForwardHosts, mediaForwardRuntime, mediaForwardBulkRules } = await import('../../lib/media/forwarding');
    const rules = [{ media_id: 'm', host: ORG_HOST, from_path: '/a.jpg', to_path: 'https://x.test/b', status_code: 301 as const },
      { media_id: 'm', host: 'media.other.test', from_path: '/a.jpg', to_path: 'https://x.test/b', status_code: 301 as const }];
    mediaForwardRuntime.access = async () => 'granted';
    mediaForwardRuntime.zone = async (_org, _group, _account, host) => { if (host !== ORG_HOST) throw new Error('not in account'); return { id: 'z' }; };
    const some = await supportedForwardHosts(ORG, 'default', ACCOUNT, rules);
    expect(some.rules.map(rule => rule.host)).toEqual([ORG_HOST]);
    expect(some.warnings).toEqual([expect.stringContaining('media.other.test are not forwarded')]);
    expect(some.warnings[0]).toContain('external DNS');
    mediaForwardRuntime.access = async () => 'missing';
    const none = await supportedForwardHosts(ORG, 'default', ACCOUNT, rules);
    expect(none.rules).toEqual([]);
    expect(none.warnings.join(' ')).toContain('Approve Bulk Redirect access');
    mediaForwardRuntime.access = async () => 'unknown';
    mediaForwardRuntime.lists = async () => { throw new Error('403'); };
    expect((await supportedForwardHosts(ORG, 'default', ACCOUNT, rules)).rules).toEqual([]);
    // The frozen rules reach the Bulk Redirect plan with their own host; anything else is ignored.
    expect(mediaForwardBulkRules({ media_forward_host_redirects: [...rules, { host: 'Bad Host', from_path: '/x', to_path: 'https://x.test', status_code: 301 }, { host: 'ok.test', from_path: 'x', to_path: 'https://x.test', status_code: 301 }] }))
      .toEqual(rules.map(({ host, from_path, to_path, status_code }) => ({ from_path, to_path, status_code, host })));
  });

  it('plans from the stored tombstone after a delete', async () => {
    await route('delete', 'POST', 'oldphoto01', { forward: { url: 'https://example.org/moved' } });
    const { mediaForwardRedirects } = await import('../../lib/media/forwarding');
    const { getSiteDomains } = await import('../../lib/publishing/domain-config');
    const result = await mediaForwardRedirects(ORG, SITE, { manifest: null, websiteHost: WEBSITE, domains: await getSiteDomains(ORG, SITE), mediaHosts: 'redirect' });
    expect(result.hosts.map(rule => `https://${rule.host}${rule.from_path}`)).toEqual(expect.arrayContaining([OLD_URL]));
    expect(result.hosts.every(rule => rule.to_path === 'https://example.org/moved')).toBe(true);
  });
});

describe('deleted files after the fact', () => {
  it('lists them newest first with what they point to, how often they are still used and whether they were public', async () => {
    await route('item', 'DELETE', 'unused0005');
    await new Promise(resolve => setTimeout(resolve, 5));
    await route('item', 'DELETE', 'oldphoto01');
    const listed = await route('deleted', 'GET', null);
    expect(listed.status).toBe(200);
    expect(listed.body.media.map((item: any) => item.id)).toEqual(['oldphoto01', 'unused0005']);
    expect(listed.body.media[0]).toMatchObject({ filename: 'old.jpg', mime_type: 'image/jpeg', kind: 'image', forward: null, usages: null, references_total: 1, had_public_address: true, deleted_at: expect.any(String) });
    expect(listed.body.media[1]).toMatchObject({ references_total: 0, had_public_address: false });
    expect((await route('deleted', 'GET', null, undefined, 'type=pdf')).body.media).toEqual([]);
    const { listDeletedMedia } = await import('../../lib/media/deleted-media');
    const first = await listDeletedMedia(ORG, SITE, { words: [], kinds: null }, null, 1);
    expect(first.media.map(item => item.id)).toEqual(['oldphoto01']);
    expect((await listDeletedMedia(ORG, SITE, { words: [], kinds: null }, first.next_cursor, 1)).media.map(item => item.id)).toEqual(['unused0005']);
    expect((await route('deleted', 'GET', null, undefined, '', true)).body.media).toHaveLength(2);
    permission = 'read';
    expect((await route('deleted', 'GET', null)).status).toBe(403);
  });

  it('points a plainly deleted file elsewhere, applies it at once and clears it again', async () => {
    await route('item', 'DELETE', 'oldphoto01');
    permission = 'write';
    expect(await route('forward', 'POST', 'oldphoto01', { usages: { media_id: 'newphoto02' } })).toMatchObject({ status: 403, body: { code: 'admin_required' } });
    permission = 'admin';
    expect(await route('forward', 'POST', 'newphoto02', { usages: { media_id: 'thirdpic03' } })).toMatchObject({ status: 404, body: { code: 'media_not_found' } });
    expect(await route('forward', 'POST', 'missing001', { usages: { media_id: 'thirdpic03' } })).toMatchObject({ status: 404, body: { code: 'media_not_found' } });
    expect(await route('forward', 'POST', 'oldphoto01', { usages: { media_id: 'pending004' } })).toMatchObject({ status: 409, body: { code: 'media_replacement_not_ready' } });
    expect(await route('forward', 'POST', 'oldphoto01', { usages: { url: 'nope' } })).toMatchObject({ status: 400, body: { code: 'invalid_url' } });
    expect(await route('forward', 'POST', 'oldphoto01', undefined, 'x')).toMatchObject({ status: 400, body: { code: 'invalid_json' } });
    const set = await route('forward', 'POST', 'oldphoto01', { usages: { media_id: 'newphoto02' }, forward: { media_id: 'newphoto02' } });
    expect(set).toMatchObject({ status: 200, body: { ok: true, media_id: 'oldphoto01', usages: { media_id: 'newphoto02', content_total: 1 }, forward: { media_id: 'newphoto02', applies_from: 'next_publication' } } });
    const { applySiteMediaReplacements } = await import('../../lib/media/replacement');
    expect((await applySiteMediaReplacements(await homePage(), ORG, SITE)).html_content).toContain(privateUrl('newphoto02'));
    expect((await route('deleted', 'GET', null)).body.media[0]).toMatchObject({ usages: { media_id: 'newphoto02' }, forward: { media_id: 'newphoto02' } });
    const cleared = await route('forward', 'POST', 'oldphoto01', { forward: null, usages: null });
    expect(cleared.status).toBe(200);
    expect(await tombstone('oldphoto01')).toMatchObject({ forward_to: null, replacement_media_id: null, points_to: null, state: 'complete' });
    expect((await applySiteMediaReplacements(await homePage(), ORG, SITE)).html_content).toContain(privateUrl('oldphoto01'));
    // The API twin.
    expect(await route('forward', 'POST', 'oldphoto01', { usages: { url: '/kontakt' } }, undefined, true)).toMatchObject({ status: 200, body: { usages: { url: '/kontakt' } } });
  });

  it('a cleanup retry never undoes forwarding set meanwhile', async () => {
    const { publicCopyRuntime } = await import('../../lib/media/public-copies');
    const storage = await publicCopyRuntime.storage(ORG);
    publicCopyRuntime.storage = async () => ({ ...storage, removeMany: async () => { throw new Error('R2 unavailable'); } });
    await route('item', 'DELETE', 'oldphoto01');
    await route('forward', 'POST', 'oldphoto01', { forward: { url: 'https://example.org/moved' } });
    publicCopyRuntime.storage = async () => storage;
    const { removePublishedMediaCopies } = await import('../../lib/media-deletion');
    await removePublishedMediaCopies(ORG, SITE, { media_ids: ['oldphoto01'], scan_publications: false });
    expect(await tombstone('oldphoto01')).toMatchObject({ state: 'complete', forward_to: { url: 'https://example.org/moved' }, points_to: 'forward' });
  });

  it('answers where a deleted file is still used, and which deleted files point at a library file', async () => {
    await route('delete', 'POST', 'oldphoto01', { forward: { media_id: 'newphoto02' } });
    const deleted = await route('references', 'GET', 'oldphoto01');
    expect(deleted).toMatchObject({ status: 200, body: { deleted: true, content_total: 1, filename: 'old.jpg', had_public_address: true, forward: { media_id: 'newphoto02' }, usages: null } });
    expect(deleted.body.content).toEqual([{ kind: 'page', id: 'home', title: 'Home' }]);
    const target = await route('references', 'GET', 'newphoto02');
    expect(target.body.pointing_media).toEqual([{ id: 'oldphoto01', filename: 'old.jpg', usages: false, forward: true }]);
    expect((await route('references', 'GET', 'missing001')).status).toBe(404);
  });
});
