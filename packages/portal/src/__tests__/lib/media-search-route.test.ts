// The session media search the media picker reads: /api/sites/{siteId}/media/search.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import type { Media } from '@typeroll/shared';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const ORG = 'orgone';
const SITE = 'mysite';

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  vi.resetModules();
  vi.doMock('../../lib/access', async () => {
    const actual = await vi.importActual<typeof import('../../lib/access')>('../../lib/access');
    return {
      ...actual,
      requireSiteAccess: vi.fn(async (_cookies: unknown, siteId: string | undefined) => siteId === SITE
        ? { ok: true as const, value: { session: { orgId: ORG, userId: 'u1' }, site: { id: SITE }, owner_org_id: ORG, permission: 'read' } }
        : { ok: false as const, response: actual.json({ error: 'Not found' }, 404) }),
    };
  });
});

async function search(query: string, site = SITE) {
  const route = (await import('../../pages/api/sites/[siteId]/media/search')).GET as APIRoute;
  const response = await route({ request: new Request(`http://localhost/api/sites/${site}/media/search${query}`), params: { siteId: site }, cookies: {}, locals: {} } as never);
  return { status: response.status, body: await response.json() as { media: Array<Media & { readiness: { selectable: boolean } }>; next_cursor: string | null } };
}

describe('media search for the picker', () => {
  it('finds files by every word and by kinds, newest first, a page at a time', async () => {
    const { getStore } = await import('../../lib/datastore');
    const add = (doc: Partial<Media>, day: number) => getStore().addDoc(paths.media(ORG, SITE), { cdn_url: '/x', created_at: new Date(2026, 0, day).toISOString(), ...doc });
    await add({ filename: 'hall.jpg', mime_type: 'image/jpeg', title: 'The great hall' }, 1);
    await add({ filename: 'tour.mp4', mime_type: 'video/mp4', caption: 'A tour of the hall' }, 2);
    await add({ filename: 'menu.pdf', mime_type: 'application/pdf', alt_text: 'Hall menu' }, 3);
    for (let day = 4; day < 70; day++) await add({ filename: `photo-${day}.jpg`, mime_type: 'image/jpeg' }, day);

    const names = (body: { media: Media[] }) => body.media.map(item => item.filename);
    expect(names((await search('?q=HALL')).body)).toEqual(['menu.pdf', 'tour.mp4', 'hall.jpg']);
    expect(names((await search('?q=hall&type=image,video')).body)).toEqual(['tour.mp4', 'hall.jpg']);
    expect(names((await search('?q=great%20hall')).body)).toEqual(['hall.jpg']);
    expect((await search('?q=hall')).body.media[0]!.readiness.selectable).toBe(true);

    const first = await search('?type=image');
    expect(first.body.media).toHaveLength(60);
    expect(first.body.media[0]!.filename).toBe('photo-69.jpg');
    const rest = await search(`?type=image&cursor=${first.body.next_cursor}`);
    expect(names(rest.body)).toEqual(['photo-9.jpg', 'photo-8.jpg', 'photo-7.jpg', 'photo-6.jpg', 'photo-5.jpg', 'photo-4.jpg', 'hall.jpg']);
    expect(rest.body.next_cursor).toBeNull();
  });

  it('searches without reading every file\'s details, and gives whole records of the page it returns', async () => {
    const { getStore } = await import('../../lib/datastore');
    const store = getStore();
    const prepared_image = { variants: [{ slot: 'w320', width: 320, format: 'webp' }] }, source_aliases = ['https://old.example/hall.jpg'];
    await store.setDoc(`${paths.media(ORG, SITE)}/hall`, { filename: 'hall.jpg', cdn_url: '/x', created_at: '2026-01-01T00:00:00Z', storage: { state: 'ready' }, prepared_image, source_aliases });
    await store.setDoc(`${paths.media(ORG, SITE)}/waiting`, { filename: 'waiting.jpg', cdn_url: '/y', created_at: '2026-01-02T00:00:00Z', storage: { state: 'uploading' } });
    const lists = vi.spyOn(store, 'listDocs');
    expect((await search('')).body.media).toEqual([expect.objectContaining({ id: 'hall', prepared_image, source_aliases })]);
    const listed = await Promise.all(lists.mock.results.map(result => result.value));
    expect(listed.flat().map(item => item.id).sort()).toEqual(['hall', 'waiting']);
    expect(JSON.stringify(listed)).not.toMatch(/prepared_image|source_aliases/);

    const { mediaLibraryStart } = await import('../../lib/media/media-list');
    expect(await mediaLibraryStart(ORG, SITE)).toEqual({ items: [expect.objectContaining({ id: 'hall', prepared_image })], cursor: null, counts: { total: 1, demo: 0, kinds: { image: 1 } } });
  });

  it('refuses an unknown kind, an overlong search and another site', async () => {
    expect((await search('?type=images')).status).toBe(400);
    expect((await search(`?q=${'a'.repeat(201)}`)).status).toBe(400);
    expect((await search('', 'other')).status).toBe(404);
  });
});
