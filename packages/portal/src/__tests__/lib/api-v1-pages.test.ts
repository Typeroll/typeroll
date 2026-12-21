// End-to-end-ish tests for the /v1/sites + /v1/sites/{siteId}/pages route
// handlers. We call the route exports directly with hand-built Request
// objects (no HTTP server), so what we exercise is the full middleware +
// handler stack minus Astro's URL → handler dispatch.

import { describe, it, expect, beforeEach } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import type { APIRoute } from 'astro';
import type { Site, SiteVersion } from '@typeroll/shared';
import { withApiRequestTiming } from '../../lib/runtime/request-timing';

const ORG = 'orgone';
const SITE = 'mysite';

interface Setup {
  token: string;
}

async function setup(): Promise<Setup> {
  makeTmpFixtures();
  await resetDatastore();
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(paths.site(ORG, SITE), {
    name: 'My Site', created_at: new Date().toISOString(),
  } satisfies Partial<Site>);
  await getStore().setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), {
    name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false,
  } satisfies Partial<SiteVersion>);
  const { createApiKey } = await import('../../lib/api-keys');
  const { token } = await createApiKey({
    orgId: ORG, siteId: SITE, name: 'test', createdBy: 'admin@example.com',
  });
  return { token };
}

async function seedPage(id: string, doc: Record<string, unknown>): Promise<void> {
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(`${paths.pages(ORG, SITE, MAIN_VERSION_ID)}/${id}`, {
    title: id, slug: id, content_mode: 'html', status: 'published', html_content: '<p>seed</p>',
    ...doc,
  });
}

interface CallInit {
  timing?: boolean;
  headers?: HeadersInit;
  /** Either an already-stringified body or any JSON-serializable value. */
  body?: unknown;
}

async function callRoute(
  routeImport: Promise<Partial<Record<'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', APIRoute>>>,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  params: Record<string, string>,
  init?: CallInit,
): Promise<Response> {
  const mod = await routeImport;
  const handler = mod[method];
  if (!handler) throw new Error(`No ${method} handler`);
  const body = init?.body != null && typeof init.body !== 'string'
    ? JSON.stringify(init.body)
    : (init?.body as string | undefined);
  const req = new Request(url, {
    method,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
    body,
  });
  const run = async () => handler({ request: req, params, cookies: { get: () => undefined } as any, locals: {} as any } as any);
  return init?.timing ? withApiRequestTiming(req, run) : run();
}

it('returns phase timings for an authenticated saved field patch and a batch read', async () => {
  const { token } = await setup();
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(paths.contentType(ORG, SITE, 'article', MAIN_VERSION_ID), {
    name: 'Article', slug: 'article', route_template: '/articles/{slug}/', fields: [{ name: 'featured_image_alt', type: 'text' }],
  });
  await seedPage('example', { content_type: 'article', fields: { featured_image_alt: 'Before' } });
  const saved = await callRoute(import('../../pages/api/v1/sites/[siteId]/pages/[pageId]'), 'PATCH',
    `https://portal.test/api/v1/sites/${SITE}/pages/example`, { siteId: SITE, pageId: 'example' },
    { timing: true, headers: bearer(token), body: { fields: { featured_image_alt: 'After' }, save: true } });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject({ saved: true, page: { fields: { featured_image_alt: 'After' } } });
  for (const phase of ['authentication', 'read_page', 'content_validation', 'draft_write', 'page_write', 'readback', 'response']) {
    expect(saved.headers.get('server-timing')).toContain(`${phase};dur=`);
  }
  // Revision and Page are one atomic operation now, not separate RPC phases.
  expect(saved.headers.get('server-timing')).not.toContain('revision;dur=');
  const read = await callRoute(import('../../pages/api/v1/sites/[siteId]/pages/batch-read'), 'POST',
    `https://portal.test/api/v1/sites/${SITE}/pages/batch-read`, { siteId: SITE },
    { timing: true, headers: bearer(token), body: { page_ids: ['example'] } });
  expect(read.status).toBe(200);
  expect(read.headers.get('server-timing')).toContain('authentication;dur=');
  expect(read.headers.get('server-timing')).toContain('read_page;dur=');
  expect(read.headers.get('server-timing')).not.toContain('page_write;dur=');
});

function bearer(token: string): HeadersInit {
  return { authorization: `Bearer ${token}` };
}

describe('GET /api/v1/sites', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('returns the one site the key can access', async () => {
    const { token } = await setup();
    const res = await callRoute(
      import('../../pages/api/v1/sites/index'),
      'GET',
      'http://localhost/api/v1/sites',
      {},
      { headers: bearer(token) },
    );
    expect(res.status).toBe(200);
    const body = await res.json() as { sites: Array<{ id: string }> };
    expect(body.sites.map((s) => s.id)).toEqual([SITE]);
  });

  it('401 without a token', async () => {
    await setup();
    const res = await callRoute(
      import('../../pages/api/v1/sites/index'),
      'GET',
      'http://localhost/api/v1/sites', {},
    );
    expect(res.status).toBe(401);
  });
});

describe('GET /api/v1/sites/{siteId}', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('returns site metadata', async () => {
    const { token } = await setup();
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/index'),
      'GET',
      `http://localhost/api/v1/sites/${SITE}`,
      { siteId: SITE },
      { headers: bearer(token) },
    );
    expect(res.status).toBe(200);
    const body = await res.json() as { id: string; name: string };
    expect(body.id).toBe(SITE);
    expect(body.name).toBe('My Site');
  });
});

describe('GET /api/v1/sites/{siteId}/pages', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('lists pages, filters by status, paginates with a cursor', async () => {
    const { token } = await setup();
    await seedPage('a', { title: 'A', status: 'published' });
    await seedPage('b', { title: 'B', status: 'draft' });
    await seedPage('c', { title: 'C', status: 'published' });

    // List with no filter — all three.
    const allRes = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/index'),
      'GET',
      `http://localhost/api/v1/sites/${SITE}/pages`,
      { siteId: SITE },
      { headers: bearer(token) },
    );
    const all = await allRes.json() as { pages: Array<{ id: string }> };
    expect(all.pages.map((p) => p.id).sort()).toEqual(['a', 'b', 'c']);

    // Filter to drafts.
    const draftRes = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/index'),
      'GET',
      `http://localhost/api/v1/sites/${SITE}/pages?status=draft`,
      { siteId: SITE },
      { headers: bearer(token) },
    );
    const drafts = await draftRes.json() as { pages: Array<{ id: string }> };
    expect(drafts.pages.map((p) => p.id)).toEqual(['b']);

    // Paginate with limit=1, follow the cursor.
    const p1Res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/index'),
      'GET',
      `http://localhost/api/v1/sites/${SITE}/pages?limit=1`,
      { siteId: SITE },
      { headers: bearer(token) },
    );
    const p1 = await p1Res.json() as { pages: Array<{ id: string }>; next_cursor: string | null };
    expect(p1.pages.length).toBe(1);
    expect(p1.next_cursor).toBeTruthy();
    const p2Res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/index'),
      'GET',
      `http://localhost/api/v1/sites/${SITE}/pages?limit=1&cursor=${encodeURIComponent(p1.next_cursor!)}`,
      { siteId: SITE },
      { headers: bearer(token) },
    );
    const p2 = await p2Res.json() as { pages: Array<{ id: string }> };
    expect(p2.pages.length).toBe(1);
    expect(p2.pages[0].id).not.toBe(p1.pages[0].id);
  });
});

describe('POST /api/v1/sites/{siteId}/pages', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('creates a page with a unique slug + status defaulting to draft', async () => {
    const { token } = await setup();
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/index'),
      'POST',
      `http://localhost/api/v1/sites/${SITE}/pages`,
      { siteId: SITE },
      { headers: bearer(token), body: { title: 'New About', body_html: '<p>hi</p>' } },
    );
    expect(res.status).toBe(201);
    const body = await res.json() as { page: { id: string; slug: string; status: string } };
    expect(body.page.slug).toBe('new-about');
    expect(body.page.status).toBe('draft');

    const { vstore } = await import('../../lib/version-store');
    const fresh = await vstore.page(ORG, SITE, MAIN_VERSION_ID, body.page.id);
    expect(fresh?.title).toBe('New About');
  });

  it('lists what the publication content check will refuse on a written page, without refusing the write', async () => {
    const { token } = await setup();
    const create = (body: Record<string, unknown>) => callRoute(import('../../pages/api/v1/sites/[siteId]/pages/index'), 'POST',
      `http://localhost/api/v1/sites/${SITE}/pages`, { siteId: SITE }, { headers: bearer(token), body });
    const blocks = [
      { id: 'logo', type: 'core/image', data: { src: '/logo.png', link: '/partner', alt: '' } },
      { id: 'copy', type: 'core/prose', data: { html: '<p><a href="/offer"><img src="/offer.png" alt=""></a> <a href="/named"><img src="/n.png" alt="Named"></a></p>' } },
    ];
    const imported = await create({ title: 'Imported', slug: 'imported', write_mode: 'import', blocks });
    expect(imported.status).toBe(201);
    const body = await imported.json();
    expect(body.page.id).toBe('imported');
    expect(body).not.toHaveProperty('validation_issues_total');
    expect(body.validation_issues).toEqual([
      { code: 'image_link_unnamed', severity: 'error', message: 'Image link has no accessible name: /partner', href: '/partner', page_id: 'imported', page_title: 'Imported', path: null, block_id: 'logo', block_type: 'core/image', field: 'alt' },
      { code: 'image_link_unnamed', severity: 'error', message: 'Image link has no accessible name: /offer', href: '/offer', page_id: 'imported', page_title: 'Imported', path: null, block_id: 'copy', block_type: 'core/prose', field: 'html' },
    ]);
    // An editor write lists the same findings, and clean content lists nothing.
    const editor = await (await create({ title: 'Editor', slug: 'editor', blocks })).json();
    expect(editor.validation_issues.map((issue: { href: string }) => issue.href)).toEqual(['/partner', '/offer']);
    const clean = await (await create({ title: 'Clean', slug: 'clean', write_mode: 'import', blocks: [{ type: 'core/image', data: { src: '/a.png', link: '/a', alt: 'Partner' } }] })).json();
    expect(clean).not.toHaveProperty('validation_issues');
  });

  it('rejects a slug containing an internal slash and points at the path field (regression — docs/page-slug-audit.md, docs/page-path-plan.md)', async () => {
    const { token } = await setup();
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/index'),
      'POST',
      `http://localhost/api/v1/sites/${SITE}/pages`,
      { siteId: SITE },
      { headers: bearer(token), body: { title: 'Sub Path', slug: 'blog/foo', body_html: '<p>hi</p>' } },
    );
    expect(res.status).toBe(400);
    const body = await res.json() as { error: string };
    // Must explicitly mention slashes AND point at the `path` field —
    // agents that hit this need to know where to go next. (Pre-C6 the
    // message pointed at collections; now `path` is the right answer
    // for nested URLs.)
    expect(body.error.toLowerCase()).toContain('slash');
    expect(body.error.toLowerCase()).toMatch(/`path`|path field/);

    // No doc must have been created — the validator runs before any
    // write, but we double-check from the store.
    const { vstore } = await import('../../lib/version-store');
    const pages = await vstore.pages(ORG, SITE, MAIN_VERSION_ID);
    expect(pages.length).toBe(0);
  });

  it('strips leading and trailing slashes before validating (regression — docs/page-slug-audit.md)', async () => {
    const { token } = await setup();
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/index'),
      'POST',
      `http://localhost/api/v1/sites/${SITE}/pages`,
      { siteId: SITE },
      { headers: bearer(token), body: { title: 'About', slug: '/about/', body_html: '<p>hi</p>' } },
    );
    expect(res.status).toBe(201);
    const body = await res.json() as { page: { slug: string } };
    expect(body.page.slug).toBe('about');
  });

  // C6 — nested URL paths via the `path` field. See docs/page-path-plan.md.
  describe('nested URLs via the `path` field', () => {
    it('creates a page with an explicit nested path, deriving a safe doc id', async () => {
      const { token } = await setup();
      const res = await callRoute(
        import('../../pages/api/v1/sites/[siteId]/pages/index'),
        'POST',
        `http://localhost/api/v1/sites/${SITE}/pages`,
        { siteId: SITE },
        { headers: bearer(token), body: {
          title: 'Summer offer',
          slug: 'sommar',
          path: '/erbjudanden/sommar',
          body_html: '<p>Sun!</p>',
        } },
      );
      expect(res.status).toBe(201);
      const body = await res.json() as { page: { id: string; slug: string; path: string; url: string } };
      expect(body.page.slug).toBe('sommar');
      expect(body.page.path).toBe('/erbjudanden/sommar');
      expect(body.page.url).toBe('/erbjudanden/sommar');
      // Doc id translates slashes to underscores so Firestore doesn't read
      // the id as a nested collection.
      expect(body.page.id).toBe('erbjudanden_sommar');
    });

    it('lets two pages share a slug under different paths', async () => {
      const { token } = await setup();
      await callRoute(
        import('../../pages/api/v1/sites/[siteId]/pages/index'),
        'POST',
        `http://localhost/api/v1/sites/${SITE}/pages`,
        { siteId: SITE },
        { headers: bearer(token), body: { title: 'Summer offer', slug: 'sommar', path: '/erbjudanden/sommar' } },
      );
      const res = await callRoute(
        import('../../pages/api/v1/sites/[siteId]/pages/index'),
        'POST',
        `http://localhost/api/v1/sites/${SITE}/pages`,
        { siteId: SITE },
        { headers: bearer(token), body: { title: 'Summer event', slug: 'sommar', path: '/event/sommar' } },
      );
      expect(res.status).toBe(201);
      const body = await res.json() as { page: { id: string; slug: string; path: string } };
      // Both pages have slug "sommar"; the second one keeps it because
      // its URL differs.
      expect(body.page.slug).toBe('sommar');
      expect(body.page.path).toBe('/event/sommar');
      expect(body.page.id).toBe('event_sommar');
    });

    it('rejects a duplicate explicit URL rather than changing the requested address', async () => {
      const { token } = await setup();
      await callRoute(
        import('../../pages/api/v1/sites/[siteId]/pages/index'),
        'POST',
        `http://localhost/api/v1/sites/${SITE}/pages`,
        { siteId: SITE },
        { headers: bearer(token), body: { title: 'First', slug: 'sommar', path: '/erbjudanden/sommar' } },
      );
      const res = await callRoute(
        import('../../pages/api/v1/sites/[siteId]/pages/index'),
        'POST',
        `http://localhost/api/v1/sites/${SITE}/pages`,
        { siteId: SITE },
        { headers: bearer(token), body: { title: 'Second', slug: 'sommar', path: '/erbjudanden/sommar' } },
      );
      expect(res.status).toBe(409);
      expect((await res.json()).error).toContain('/erbjudanden/sommar');
    });

    it('rejects malformed paths up-front', async () => {
      const { token } = await setup();
      const bad = ['no-leading-slash', '/Has-Uppercase', '/double//slash', '/has space', '/foo/bar/', '/..', '/../escape'];
      for (const p of bad) {
        const res = await callRoute(
          import('../../pages/api/v1/sites/[siteId]/pages/index'),
          'POST',
          `http://localhost/api/v1/sites/${SITE}/pages`,
          { siteId: SITE },
          { headers: bearer(token), body: { title: 'x', slug: 'x', path: p } },
        );
        expect(res.status, `path="${p}" should have been rejected`).toBe(400);
        const body = await res.json() as { error: string };
        expect(body.error.toLowerCase()).toContain('path');
      }
    });

    it('returns the resolved url in the response so callers know the live URL', async () => {
      const { token } = await setup();
      const res = await callRoute(
        import('../../pages/api/v1/sites/[siteId]/pages/index'),
        'POST',
        `http://localhost/api/v1/sites/${SITE}/pages`,
        { siteId: SITE },
        { headers: bearer(token), body: { title: 'Plain page', slug: 'about' } },
      );
      expect(res.status).toBe(201);
      const body = await res.json() as { page: { slug: string; path?: string; url: string } };
      expect(body.page.slug).toBe('about');
      // No explicit path → url falls back to "/" + slug, and path stays unset
      // so existing pages stay clean.
      expect(body.page.path).toBeUndefined();
      expect(body.page.url).toBe('/about');
    });
  });

  it('defaults to blocks-mode and seeds with a heading + prose block', async () => {
    const { token } = await setup();
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/index'),
      'POST',
      `http://localhost/api/v1/sites/${SITE}/pages`,
      { siteId: SITE },
      { headers: bearer(token), body: { title: 'Blocks default' } },
    );
    expect(res.status).toBe(201);
    const body = await res.json() as { page: { id: string; content_mode: string; blocks?: Array<{ type: string }> } };
    expect(body.page.content_mode).toBe('blocks');
    expect(body.page.blocks?.length).toBe(2);
    expect(body.page.blocks?.[0]?.type).toBe('core/heading');
    expect(body.page.blocks?.[1]?.type).toBe('core/prose');
  });

  it('refuses html_content on create with html_mode_removed and writes nothing', async () => {
    const { token } = await setup();
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/index'),
      'POST',
      `http://localhost/api/v1/sites/${SITE}/pages`,
      { siteId: SITE },
      { headers: bearer(token), body: { title: 'HTML via body', html_content: '<p>hi</p>' } },
    );
    expect(res.status).toBe(400);
    const body = await res.json() as { code?: string; error: string };
    expect(body.code).toBe('html_mode_removed');
    expect(body.error).toContain('body_html');
    const { vstore } = await import('../../lib/version-store');
    expect(await vstore.pages(ORG, SITE, MAIN_VERSION_ID)).toHaveLength(0);
  });

  it('refuses content_mode="html" on create with html_mode_removed', async () => {
    const { token } = await setup();
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/index'),
      'POST',
      `http://localhost/api/v1/sites/${SITE}/pages`,
      { siteId: SITE },
      { headers: bearer(token), body: { title: 'HTML explicit', content_mode: 'html' } },
    );
    expect(res.status).toBe(400);
    expect((await res.json() as { code?: string }).code).toBe('html_mode_removed');
  });

  it('turns body_html into one Text block inside the template content area', async () => {
    const { token } = await setup();
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/index'),
      'POST',
      `http://localhost/api/v1/sites/${SITE}/pages`,
      { siteId: SITE },
      { headers: bearer(token), body: { title: 'Body HTML', body_html: '<h2>Intro</h2><p>hi</p>' } },
    );
    expect(res.status).toBe(201);
    const body = await res.json() as { page: { content_mode: string; html_content?: string; blocks: Array<{ type: string; data: Record<string, unknown> }> } };
    expect(body.page.content_mode).toBe('blocks');
    expect(body.page.html_content ?? '').toBe('');
    expect(body.page.blocks.map((b) => b.type)).toEqual(['core/heading', 'core/prose']);
    expect(body.page.blocks[1].data.html).toBe('<h2>Intro</h2><p>hi</p>');
  });

  it('uses blocks-mode when content_mode="blocks" is explicitly passed', async () => {
    const { token } = await setup();
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/index'),
      'POST',
      `http://localhost/api/v1/sites/${SITE}/pages`,
      { siteId: SITE },
      { headers: bearer(token), body: { title: 'Blocks explicit', content_mode: 'blocks' } },
    );
    expect(res.status).toBe(201);
    const body = await res.json() as { page: { id: string; content_mode: string; blocks?: unknown[] } };
    expect(body.page.content_mode).toBe('blocks');
    expect(body.page.blocks?.length).toBe(2);
  });

  it('reports malformed links of an imported page as validation_issues and stores them as written', async () => {
    const { token } = await setup();
    const html = '<p><a href="http:// www.example.com">Partner</a><a href="http://Http://shop.example">Shop</a><a href="/ok/">Ok</a></p>';
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/index'),
      'POST',
      `http://localhost/api/v1/sites/${SITE}/pages`,
      { siteId: SITE },
      { headers: bearer(token), body: { title: 'Old news', body_html: html, write_mode: 'import' } },
    );
    expect(res.status).toBe(201);
    const body = await res.json() as { page: { id: string; blocks: Array<{ id: string; data: { html?: string } }> }; validation_issues: Array<Record<string, unknown>> };
    expect(body.page.blocks.find((b) => b.id === 'body')?.data.html).toBe(html);
    expect(body.validation_issues).toEqual([
      expect.objectContaining({ code: 'link_invalid', severity: 'error', href: 'http:// www.example.com', page_id: body.page.id, page_title: 'Old news', block_id: 'body', field: 'html' }),
      expect.objectContaining({ code: 'link_scheme_doubled', severity: 'warning', href: 'http://Http://shop.example', block_id: 'body', field: 'html' }),
    ]);
  });

  it('accepts an explicit blocks tree at create time', async () => {
    const { token } = await setup();
    const blocks = [
      { id: 'b1', type: 'core/heading', data: { text: 'Custom', level: 'h1' } },
    ];
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/index'),
      'POST',
      `http://localhost/api/v1/sites/${SITE}/pages`,
      { siteId: SITE },
      { headers: bearer(token), body: { title: 'Custom blocks', blocks } },
    );
    expect(res.status).toBe(201);
    const body = await res.json() as { page: { blocks: Array<{ id: string }> } };
    expect(body.page.blocks).toHaveLength(1);
    expect(body.page.blocks[0].id).toBe('b1');
  });

  it('400 when title is missing', async () => {
    const { token } = await setup();
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/index'),
      'POST',
      `http://localhost/api/v1/sites/${SITE}/pages`,
      { siteId: SITE },
      { headers: bearer(token), body: { html_content: '<p>x</p>' } },
    );
    expect(res.status).toBe(400);
  });
});

describe('GET/PATCH/PUT/DELETE /api/v1/sites/{siteId}/pages/{pageId}', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('round-trips a page through GET → PATCH → GET', async () => {
    const { token } = await setup();
    await seedPage('home', { title: 'Home', html_content: '<h1>old</h1>' });

    const getRes = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/[pageId]'),
      'GET',
      `http://localhost/api/v1/sites/${SITE}/pages/home`,
      { siteId: SITE, pageId: 'home' },
      { headers: bearer(token) },
    );
    const got = await getRes.json() as { page: { title: string; html_content: string } };
    expect(got.page.title).toBe('Home');

    const patchRes = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/[pageId]'),
      'PATCH',
      `http://localhost/api/v1/sites/${SITE}/pages/home`,
      { siteId: SITE, pageId: 'home' },
      { headers: bearer(token), body: { html_content: '<h1>new</h1>' } },
    );
    expect(patchRes.status).toBe(200);
    const patched = await patchRes.json() as { page: { html_content: string; title: string } };
    expect(patched.page.html_content).toBe('<h1>new</h1>');
    expect(patched.page.title).toBe('Home'); // untouched
  });

  it('refuses new html_content on a blocks-mode page and leaves the page as it was', async () => {
    const { token } = await setup();
    await seedPage('home', { title: 'Home', content_mode: 'blocks', blocks: [], html_content: '' });
    const res = await callRoute(import('../../pages/api/v1/sites/[siteId]/pages/[pageId]'), 'PATCH', `http://localhost/api/v1/sites/${SITE}/pages/home`, { siteId: SITE, pageId: 'home' }, { headers: bearer(token), body: { html_content: '<p>x</p>' } });
    expect(res.status).toBe(400);
    expect((await res.json() as { code?: string }).code).toBe('html_mode_removed');
    const { vstore } = await import('../../lib/version-store');
    const page = await vstore.page(ORG, SITE, MAIN_VERSION_ID, 'home');
    expect(page?.html_content ?? '').toBe('');
  });

  it('turns body_html into a Text block on an existing blocks page', async () => {
    const { token } = await setup();
    await seedPage('home', { title: 'Home', content_mode: 'blocks', blocks: [] });
    const res = await callRoute(import('../../pages/api/v1/sites/[siteId]/pages/[pageId]'), 'PATCH', `http://localhost/api/v1/sites/${SITE}/pages/home`, { siteId: SITE, pageId: 'home' }, { headers: bearer(token), body: { body_html: '<p>x</p>' } });
    expect(res.status).toBe(200);
    const body = await res.json() as { page: { content_mode: string; blocks: Array<{ type: string; data: { html?: string } }> } };
    expect(body.page.content_mode).toBe('blocks');
    expect(body.page.blocks.find((b) => b.type === 'core/prose')?.data.html).toBe('<p>x</p>');
  });

  it('refuses body_html on an existing HTML page (switch it to blocks first)', async () => {
    const { token } = await setup();
    await seedPage('home', { title: 'Home', html_content: '<p>old</p>' });
    const res = await callRoute(import('../../pages/api/v1/sites/[siteId]/pages/[pageId]'), 'PATCH', `http://localhost/api/v1/sites/${SITE}/pages/home`, { siteId: SITE, pageId: 'home' }, { headers: bearer(token), body: { body_html: '<p>x</p>' } });
    expect(res.status).toBe(409);
    expect((await res.json() as { code?: string }).code).toBe('page_in_html_mode');
  });

  it('writes and returns sort_order through PATCH alone', async () => {
    const { token } = await setup();
    await seedPage('home', { title: 'Home', sort_order: 1 });
    const route = () => import('../../pages/api/v1/sites/[siteId]/pages/[pageId]');
    const patch = (body: unknown) => callRoute(route(), 'PATCH', `http://localhost/api/v1/sites/${SITE}/pages/home`, { siteId: SITE, pageId: 'home' }, { headers: bearer(token), body });
    const res = await patch({ sort_order: 3 });
    expect(res.status).toBe(200);
    expect((await res.json() as { page: { sort_order: number } }).page.sort_order).toBe(3);
    expect((await patch({ sort_order: 'first' })).status).toBe(400);
    const got = await callRoute(route(), 'GET', `http://localhost/api/v1/sites/${SITE}/pages/home`, { siteId: SITE, pageId: 'home' }, { headers: bearer(token) });
    expect((await got.json() as { page: Record<string, unknown> }).page).toHaveProperty('sort_order');
  });

  it('rejects content_mode in PATCH and points callers to the safe mode endpoint', async () => {
    const { token } = await setup();
    await seedPage('home', { title: 'Home', content_mode: 'html' });

    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/[pageId]'),
      'PATCH',
      `http://localhost/api/v1/sites/${SITE}/pages/home`,
      { siteId: SITE, pageId: 'home' },
      { headers: bearer(token), body: { content_mode: 'blocks' } },
    );

    expect(res.status).toBe(400);
    const body = await res.json() as { error: string };
    expect(body.error).toContain('/mode');

    const { vstore } = await import('../../lib/version-store');
    const page = await vstore.page(ORG, SITE, MAIN_VERSION_ID, 'home');
    expect(page?.content_mode).toBe('html');
  });

  it('rejects inert top-level responsive data in whole-tree PATCH writes', async () => {
    const { token } = await setup();
    await seedPage('home', { title: 'Home', content_mode: 'blocks', blocks: [] });

    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/[pageId]'),
      'PATCH',
      `http://localhost/api/v1/sites/${SITE}/pages/home`,
      { siteId: SITE, pageId: 'home' },
      {
        headers: bearer(token),
        body: {
          blocks: [{
            id: 'grid', type: 'core/grid', data: { cols: 3 },
            responsive: { mobile: { data_overrides: { cols: 1 } } },
          }],
          save: true,
        },
      },
    );

    expect(res.status).toBe(400);
    const body = await res.json() as { error: string };
    expect(body.error).toContain('blocks[0].responsive');
    expect(body.error).toContain('data.cols');
  });

  it('saves sharing overrides through the API without changing search metadata', async () => {
    const { token } = await setup();
    await seedPage('home', { title: 'Home', seo_title: 'Search title', seo_description: 'Search description' });
    for (const overrides of [{ og_title: 'Sharing title', og_description: 'Sharing description' }, { og_title: '', og_description: '' }]) {
      const res = await callRoute(import('../../pages/api/v1/sites/[siteId]/pages/[pageId]'), 'PATCH',
        `http://localhost/api/v1/sites/${SITE}/pages/home`, { siteId: SITE, pageId: 'home' },
        { headers: bearer(token), body: { ...overrides, save: true } });
      expect(res.status).toBe(200);
      expect((await res.json()).page).toMatchObject({ ...overrides, seo_title: 'Search title', seo_description: 'Search description' });
      const listed = await callRoute(import('../../pages/api/v1/sites/[siteId]/pages/index'), 'GET',
        `http://localhost/api/v1/sites/${SITE}/pages`, { siteId: SITE }, { headers: bearer(token) });
      expect((await listed.json()).pages.find((page: { id: string }) => page.id === 'home')).toMatchObject(overrides);
    }
  });

  it('PUT preserves system fields but replaces writable ones', async () => {
    const { token } = await setup();
    await seedPage('home', {
      title: 'Home', html_content: '<h1>old</h1>', seo_title: 'old SEO', kind: 'page',
    });
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/[pageId]'),
      'PUT',
      `http://localhost/api/v1/sites/${SITE}/pages/home`,
      { siteId: SITE, pageId: 'home' },
      { headers: bearer(token), body: { title: 'Home', html_content: '<h1>new</h1>', save: true } },
    );
    expect(res.status).toBe(200);
    const body = await res.json() as { page: { html_content: string; seo_title?: string | null } };
    expect(body.page.html_content).toBe('<h1>new</h1>');
    // PUT replaced — seo_title is cleared (null after the replace commit).
    expect(body.page.seo_title ?? null).toBeNull();
  });

  it('DELETE removes the page', async () => {
    const { token } = await setup();
    await seedPage('home', {});
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/[pageId]'),
      'DELETE',
      `http://localhost/api/v1/sites/${SITE}/pages/home`,
      { siteId: SITE, pageId: 'home' },
      { headers: bearer(token) },
    );
    expect(res.status).toBe(200);
    const { vstore } = await import('../../lib/version-store');
    expect(await vstore.page(ORG, SITE, MAIN_VERSION_ID, 'home')).toBeNull();
  });

  it('404 for an unknown page', async () => {
    const { token } = await setup();
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/[pageId]'),
      'GET',
      `http://localhost/api/v1/sites/${SITE}/pages/nope`,
      { siteId: SITE, pageId: 'nope' },
      { headers: bearer(token) },
    );
    expect(res.status).toBe(404);
  });
});

describe('POST /api/v1/sites/{siteId}/pages/batch-read', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('returns docs for ids that exist, flags the rest', async () => {
    const { token } = await setup();
    await seedPage('home', { title: 'Home' });
    await seedPage('about', { title: 'About' });
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/batch-read'),
      'POST',
      `http://localhost/api/v1/sites/${SITE}/pages/batch-read`,
      { siteId: SITE },
      { headers: bearer(token), body: { page_ids: ['home', 'about', 'nope'] } },
    );
    const body = await res.json() as { pages: Array<{ page_id: string; found: boolean }> };
    expect(body.pages.find((p) => p.page_id === 'home')?.found).toBe(true);
    expect(body.pages.find((p) => p.page_id === 'nope')?.found).toBe(false);
  });

  it('rejects more than 200 ids', async () => {
    const { token } = await setup();
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/batch-read'),
      'POST',
      `http://localhost/api/v1/sites/${SITE}/pages/batch-read`,
      { siteId: SITE },
      { headers: bearer(token), body: { page_ids: Array.from({ length: 201 }, (_, i) => `p${i}`) } },
    );
    expect(res.status).toBe(400);
  });
});

describe('POST /api/v1/sites/{siteId}/pages/batch-write', () => {
  it('rejects duplicate page IDs before making any writes', async () => {
    const { token } = await setup();
    await seedPage('home', { title: 'Original' });
    const response = await callRoute(import('../../pages/api/v1/sites/[siteId]/pages/batch-write'), 'POST', `http://localhost/api/v1/sites/${SITE}/pages/batch-write`, { siteId: SITE }, {
      headers: bearer(token), body: [{ page_id: 'home', patch: { title: 'First' }, save: true }, { page_id: 'home', patch: { title: 'Second' }, save: true }],
    });
    expect(response.status).toBe(400);
    const { getStore } = await import('../../lib/datastore');
    expect(await getStore().getDoc(paths.page(ORG, SITE, 'home', MAIN_VERSION_ID))).toMatchObject({ title: 'Original' });
  });

  beforeEach(async () => { await resetDatastore(); });

  it('reports status-only patches as saved without committing existing content drafts', async () => {
    const { token } = await setup();
    await seedPage('home', {title:'Saved',status:'draft'});
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(paths.workingCopy(ORG,SITE,'page:home',MAIN_VERSION_ID), {kind:'page',target_id:'home',fields:{title:'Unsaved'}});
    const response = await callRoute(import('../../pages/api/v1/sites/[siteId]/pages/batch-write'),'POST',`http://localhost/api/v1/sites/${SITE}/pages/batch-write`,{siteId:SITE},{headers:bearer(token),body:[{page_id:'home',patch:{status:'published'}}]});
    expect(response.status).toBe(200);
    expect((await response.json()).results[0]).toMatchObject({saved:true,staged:[],applied_immediately:['status','date_published']});
    // The first publication of an undated page dates it.
    expect(await getStore().getDoc<{ date_published?: string }>(paths.page(ORG,SITE,'home',MAIN_VERSION_ID))).toMatchObject({status:'published',date_published:expect.any(String)});
    expect(await getStore().getDoc(paths.workingCopy(ORG,SITE,'page:home',MAIN_VERSION_ID))).toMatchObject({fields:{title:'Unsaved'}});
  });

  it('applies patches per-row, reports per-row outcomes', async () => {
    const { token } = await setup();
    await seedPage('home', { title: 'Home', html_content: '<p>a</p>' });
    await seedPage('about', { title: 'About', html_content: '<p>b</p>' });
    await seedPage('empty', { title: 'Empty' });

    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/batch-write'),
      'POST',
      `http://localhost/api/v1/sites/${SITE}/pages/batch-write`,
      { siteId: SITE },
      {
        headers: bearer(token),
        body: [
          { page_id: 'home', patch: { html_content: '<p>new home</p>' }, save: true },
          { page_id: 'about', patch: { html_content: '<p>new <a href="news/post">about</a></p>' }, save: true },
          { page_id: 'nope', patch: { html_content: '<p>x</p>' } },
          { page_id: 'empty', patch: {} },          // no writable fields
        ],
      },
    );
    expect(res.status).toBe(200);
    const body = await res.json() as { results: Array<{ page_id: string; ok: boolean; error?: string }> };
    expect(body.results.find((r) => r.page_id === 'home' && r.ok)?.ok).toBe(true);
    expect(body.results.find((r) => r.page_id === 'about' && r.ok)?.ok).toBe(true);
    // Each row carries its own malformed links, with page and field; the content is stored as written.
    expect((body.results.find((r) => r.page_id === 'about') as { validation_issues?: unknown[] }).validation_issues).toEqual([
      expect.objectContaining({ code: 'link_relative', severity: 'warning', href: 'news/post', page_id: 'about', page_title: 'About', field: 'html_content' }),
    ]);
    expect((body.results.find((r) => r.page_id === 'home') as { validation_issues?: unknown[] }).validation_issues).toBeUndefined();
    expect(body.results.find((r) => r.page_id === 'nope')?.error).toContain('not found');
    expect(body.results.find((r) => r.page_id === 'empty' && !r.ok)?.error).toContain('no writable fields');

    const { vstore } = await import('../../lib/version-store');
    const home = await vstore.page(ORG, SITE, MAIN_VERSION_ID, 'home');
    expect(home?.html_content).toBe('<p>new home</p>');
  });

  it('assigns stable unique IDs to nested batch-written blocks before saving', async () => {
    const { token } = await setup();
    await seedPage('home', { content_mode: 'blocks', blocks: [] });
    const blocks = [{ id: 'keep', type: 'core/section', data: {}, children: [
      { type: 'core/heading', data: { text: 'Heading', level: 'h2' } },
    ], slots: [[{ id: 'keep', type: 'core/prose', data: { html: '<p>Content</p>' } }]] }];
    const write = async (tree: unknown) => callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/batch-write'), 'POST',
      `http://localhost/api/v1/sites/${SITE}/pages/batch-write`, { siteId: SITE },
      { headers: bearer(token), body: [{ page_id: 'home', patch: { blocks: tree }, save: true }] },
    );
    expect((await (await write(blocks)).json()).results[0]).toMatchObject({ ok: true, saved: true });
    const { vstore } = await import('../../lib/version-store');
    const page = await vstore.page(ORG, SITE, MAIN_VERSION_ID, 'home');
    const section = page!.blocks![0]!;
    const ids = [section.id, section.children![0]!.id, section.slots![0]![0]!.id];
    expect(ids.every(id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id))).toBe(true);
    expect(new Set(ids).size).toBe(3);
    expect(section.id).toBe('keep');
    expect(section.children![0]!.data).toEqual(blocks[0]!.children[0]!.data);
    await write(page!.blocks);
    expect((await vstore.page(ORG, SITE, MAIN_VERSION_ID, 'home'))!.blocks).toEqual(page!.blocks);
  });

  it('lists what the publication content check will refuse on each written page, per row', async () => {
    const { token } = await setup();
    await seedPage('home', { title: 'Home', content_mode: 'blocks', blocks: [] });
    await seedPage('about', { title: 'About', html_content: '<p>b</p>' });
    await seedPage('contact', { title: 'Contact', html_content: '<p>c</p>' });
    const res = await callRoute(import('../../pages/api/v1/sites/[siteId]/pages/batch-write'), 'POST',
      `http://localhost/api/v1/sites/${SITE}/pages/batch-write`, { siteId: SITE }, { headers: bearer(token), body: [
        { page_id: 'home', patch: { blocks: [{ id: 'logo', type: 'core/image', data: { src: '/l.png', link: 'https://partner.example' } }] } },
        { page_id: 'about', patch: { html_content: '<a href="/x"><img src="/x.png" alt=""></a>' }, save: true },
        { page_id: 'contact', patch: { title: 'Contact us' } },
      ] });
    const { results } = await res.json() as { results: Array<Record<string, any>> };
    expect(results[0]).toMatchObject({ ok: true, saved: false,
      validation_issues: [{ code: 'image_link_unnamed', severity: 'error', message: 'Image link has no accessible name: https://partner.example', page_id: 'home', block_id: 'logo', block_type: 'core/image', field: 'alt' }] });
    expect(results[1]).toMatchObject({ ok: true, saved: true,
      validation_issues: [{ page_id: 'about', path: null, block_id: null, block_type: null, field: 'html_content' }] });
    expect(results[2]).toMatchObject({ ok: true });
    expect(results[2]).not.toHaveProperty('validation_issues');
    expect(results[0]).not.toHaveProperty('validation_issues_total');
  });

  it('reports content_mode as a per-row error instead of silently ignoring it', async () => {
    const { token } = await setup();
    await seedPage('home', { title: 'Home', content_mode: 'html' });

    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/batch-write'),
      'POST',
      `http://localhost/api/v1/sites/${SITE}/pages/batch-write`,
      { siteId: SITE },
      {
        headers: bearer(token),
        body: [{ page_id: 'home', patch: { content_mode: 'blocks' } }],
      },
    );

    expect(res.status).toBe(200);
    const body = await res.json() as { results: Array<{ ok: boolean; error?: string }> };
    expect(body.results[0]).toMatchObject({ ok: false });
    expect(body.results[0].error).toContain('/mode');
  });
});

describe('rate limiting', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('responds 429 with Retry-After when the write bucket is exhausted', async () => {
    const { token } = await setup();
    await seedPage('home', { title: 'Home' });
    // The write bucket is 60/min. Fire 61 PATCHes back to back; the 61st
    // should bounce.
    let last: Response | null = null;
    for (let i = 0; i < 61; i++) {
      last = await callRoute(
        import('../../pages/api/v1/sites/[siteId]/pages/[pageId]'),
        'PATCH',
        `http://localhost/api/v1/sites/${SITE}/pages/home`,
        { siteId: SITE, pageId: 'home' },
        { headers: bearer(token), body: { html_content: `<p>${i}</p>` } },
      );
    }
    expect(last?.status).toBe(429);
    expect(last?.headers.get('Retry-After')).toBeTruthy();
  });
});

describe('audit log', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('writes an audit entry per state-changing call, not for GETs', async () => {
    const { token } = await setup();
    await seedPage('home', { title: 'Home' });

    // GET — should NOT be audited.
    await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/[pageId]'),
      'GET',
      `http://localhost/api/v1/sites/${SITE}/pages/home`,
      { siteId: SITE, pageId: 'home' },
      { headers: bearer(token) },
    );
    // PATCH — should be audited.
    await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/[pageId]'),
      'PATCH',
      `http://localhost/api/v1/sites/${SITE}/pages/home`,
      { siteId: SITE, pageId: 'home' },
      { headers: bearer(token), body: { html_content: '<p>via-api</p>' } },
    );

    // Audit writes are fire-and-forget; give them a tick.
    await new Promise((r) => setTimeout(r, 20));
    const { getStore } = await import('../../lib/datastore');
    const audit = await getStore().listDocs(paths.apiAudit(ORG, SITE));
    expect(audit.length).toBe(1);
    const entry = audit[0] as unknown as { method: string; path: string };
    expect(entry.method).toBe('PATCH');
    expect(entry.path).toContain('/pages/home');
  });
});

describe('native presentation metadata', () => {
  it('round-trips breadcrumb labels through creation, batch writes and reads without changing routes', async () => {
    const { token } = await setup();
    const base = `http://localhost/api/v1/sites/${SITE}/pages`;
    const created = await callRoute(import('../../pages/api/v1/sites/[siteId]/pages/index'), 'POST', base, { siteId: SITE }, { headers: bearer(token), body: { title: 'A deliberately long page title', breadcrumb_label: 'Short', slug: 'guide', content_mode: 'blocks', blocks: [] } });
    expect(created.status).toBe(201);
    const { page } = await created.json();
    const read = () => callRoute(import('../../pages/api/v1/sites/[siteId]/pages/[pageId]'), 'GET', `${base}/${page.id}`, { siteId: SITE, pageId: page.id }, { headers: bearer(token) });
    expect((await (await read()).json()).page.breadcrumb_label).toBe('Short');
    const result = await callRoute(import('../../pages/api/v1/sites/[siteId]/pages/batch-write'), 'POST', `${base}/batch-write`, { siteId: SITE }, { headers: bearer(token), body: [{ page_id: page.id, patch: { breadcrumb_label: 'Updated' }, save: true }] });
    expect(result.status).toBe(200);
    const saved = (await (await read()).json()).page;
    expect(saved.breadcrumb_label).toBe('Updated');
    expect(saved.title).toBe('A deliberately long page title');
    expect(saved.slug).toBe('guide');
    const invalid = await callRoute(import('../../pages/api/v1/sites/[siteId]/pages/[pageId]'), 'PATCH', `${base}/${page.id}`, { siteId: SITE, pageId: page.id }, { headers: bearer(token), body: { breadcrumb_label: { invalid: true } } });
    expect(invalid.status).toBe(400);
  });
  it('validates and resets site responsive widths through the real settings API', async () => {
    const { token } = await setup();
    const endpoint = `http://localhost/api/v1/sites/${SITE}/settings`;
    const route = import('../../pages/api/v1/sites/[siteId]/settings');
    const write = (value: unknown) => callRoute(route, 'PATCH', endpoint, { siteId: SITE }, { headers: bearer(token), body: { responsive_breakpoints: value } });
    const widths = { tablet: 576, laptop: 769, desktop: 1024, wide: 1280 };
    expect((await write(widths)).status).toBe(200);
    expect((await write({ ...widths, laptop: 500 })).status).toBe(400);
    const read = await callRoute(route, 'GET', endpoint, { siteId: SITE }, { headers: bearer(token) });
    expect((await read.json()).settings.responsive_breakpoints).toEqual(widths);
    expect((await write(null)).status).toBe(200);
  });
  it('stores exact external route ownership and rejects invalid settings without replacing the saved declaration', async () => {
    const { token } = await setup();
    const endpoint = `http://localhost/api/v1/sites/${SITE}/settings`;
    const route = import('../../pages/api/v1/sites/[siteId]/settings');
    const write = (external_routes: unknown) => callRoute(route, 'PATCH', endpoint, { siteId: SITE }, { headers: bearer(token), body: { external_routes } });
    const declared = [{ path: '/docs/', owner: 'Documentation deployment' }];
    expect((await write(declared)).status).toBe(200);
    expect((await write([{ path: '/docs/*', owner: 'Docs' }])).status).toBe(400);
    const read = await callRoute(route, 'GET', endpoint, { siteId: SITE }, { headers: bearer(token) });
    expect((await read.json()).settings.external_routes).toEqual(declared);
    expect((await write([])).status).toBe(200);
  });

});


it('read_page exposes the saved parent and presentation needed by cloning', async () => {
  const { token } = await setup();
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(paths.page(ORG, SITE, 'source'), { title: 'Source', slug: 'source', path: '/offers/source', parent: 'offers', custom_css: '.offer{color:red}', status: 'draft', content_mode: 'html', html_content: '<p>Source</p>' });
  const response = await callRoute(import('../../pages/api/v1/sites/[siteId]/pages/[pageId]'), 'GET', `http://localhost/api/v1/sites/${SITE}/pages/source`, { siteId: SITE, pageId: 'source' }, { headers: bearer(token) });
  expect(response.status).toBe(200);
  expect((await response.json()).page).toMatchObject({ parent: 'offers', path: '/offers/source', custom_css: '.offer{color:red}' });
});


describe('page SEO suffix persistence', () => {
  beforeEach(async () => { await resetDatastore(); });
  it('stages, saves and reads false, then true and an explicit clear', async () => {
    const { token } = await setup();
    await seedPage('home', { slug: '', append_seo_suffix: true });
    const route = () => import('../../pages/api/v1/sites/[siteId]/pages/[pageId]');
    const params = { siteId: SITE, pageId: 'home' };
    const url = `http://localhost/api/v1/sites/${SITE}/pages/home`;
    const { vstore } = await import('../../lib/version-store');
    for (const value of [false, true, null]) {
      const draft = await callRoute(route(), 'PATCH', url, params, {
        headers: bearer(token), body: { append_seo_suffix: value },
      });
      expect(draft.status).toBe(200);
      const draftBody = await draft.json();
      expect(draftBody.staged_fields).toContain('append_seo_suffix');
      expect(draftBody.page.has_unsaved_changes).toBe(true);
      const saved = await callRoute(route(), 'PATCH', url, params, {
        headers: bearer(token), body: { append_seo_suffix: value, save: true },
      });
      expect(saved.status).toBe(200);
      expect((await saved.json()).saved).toBe(true);
      const page = await vstore.page(ORG, SITE, MAIN_VERSION_ID, 'home');
      expect(page?.append_seo_suffix).toBe(value);
      const read = await callRoute(route(), 'GET', url, params, { headers: bearer(token) });
      expect((await read.json()).page.append_seo_suffix).toBe(value);
    }
  });
});
