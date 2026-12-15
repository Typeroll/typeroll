import { describe, it, expect } from 'vitest';
import { rewritePreviewMediaUrls, rewritePreviewFileLinks } from '../../lib/preview-media';
import type { Media } from '@typeroll/shared';

it('opens imported PDF links through private preview media without confusing foreign files or site navigation', () => {
  const media = [{ id: 'pdf', mime_type: 'application/pdf', cdn_url: 'https://portal.test/api/sites/mysite/media/pdf/content', public_path: '/media/template.pdf', source_aliases: ['https://live.test/media/template.pdf'] }] as Media[];
  const source = '<a href="/preview/mysite/media/template.pdf?t=review#page=2">Template</a><a href="https://foreign.test/media/template.pdf">Foreign</a>';
  const html = rewritePreviewFileLinks(source, media, '/preview/mysite');
  expect(html).toContain('href="https://portal.test/api/sites/mysite/media/pdf/content#page=2"');
  expect(html).toContain('data-preview-file-link="1" target="_blank" rel="noopener noreferrer"');
  expect(html).toContain('href="https://foreign.test/media/template.pdf"');
  expect(html).toContain('>Foreign</a>');
  expect(rewritePreviewMediaUrls(html, 'mysite', TOKEN)).toContain('/preview/mysite/media/pdf?token=');
});

const TOKEN = 'tok.en/+=';
const signed = (id: string) => `/preview/mysite/media/${id}?token=${encodeURIComponent(TOKEN)}`;

it('matches published whole-body priority after a template hero without promoting header or distant prose images', async () => {
  const { buildMediaLookup, transformBodyForSeo, pageImagePriority } = await import('@typeroll/shared');
  const { withPreviewResponsiveImages } = await import('../../lib/preview-media');
  const lookup = buildMediaLookup([]);
  const savedBody = transformBodyForSeo('<img id="article" src="https://media.example/article.jpg">', lookup, { deferImageLoading: true });
  const body = '<section data-block="hero"><img id="hero" src="https://media.example/hero.jpg" loading="lazy"></section>'
    + '<p>' + 'Long content. '.repeat(1000) + '</p><div data-block="prose">' + savedBody + '</div>'
    + '<img id="author" src="https://author.example/later.jpg" loading="eager" fetchpriority="high">';
  const published = transformBodyForSeo(body, lookup);
  const html = '<!doctype html><html><head><script>const text="<main>not the body</main>";</script></head><body>'
    + '<header><img id="header" src="https://header.example/logo.jpg"></header><main>' + body
    + '</main><footer><img id="footer" src="https://footer.example/banner.jpg" loading="eager"></footer></body></html>';
  const preview = await withPreviewResponsiveImages(html, 'org', 'mysite', TOKEN);
  const tag = (value: string, id: string) => value.match(new RegExp(`<img\\b[^>]*\\bid="${id}"[^>]*>`))![0];
  for (const id of ['hero', 'article', 'author']) expect(tag(preview, id)).toBe(tag(published, id));
  expect(tag(preview, 'hero')).toContain('fetchpriority="high"');
  expect(tag(preview, 'article')).toContain('loading="lazy"');
  expect(tag(preview, 'article')).not.toContain('fetchpriority');
  expect(tag(preview, 'header')).not.toMatch(/loading=|fetchpriority=/);
  expect(tag(preview, 'footer')).toContain('loading="eager"');
  expect(preview).toContain('<link rel="preconnect" href="https://media.example" data-tr-image-preconnect>');
  expect(pageImagePriority(published, 'https://site.example/').preconnectOrigin).toBe('https://media.example');
});

it('does not assign automatic priority or a hint when the full preview has no explicit safe main boundary', async () => {
  const { withPreviewResponsiveImages } = await import('../../lib/preview-media');
  const html = '<html><head></head><body><main><img src="https://media.example/hero.jpg" loading="lazy"></body></html>';
  const preview = await withPreviewResponsiveImages(html, 'org', 'mysite', TOKEN);
  expect(preview).toContain('loading="lazy"');
  expect(preview).not.toMatch(/fetchpriority="high"|data-tr-image-preconnect/);
});

it('opens absolute private PDF links with a fragment through the signed preview route', () => {
  const url = 'https://portal.test/api/sites/mysite/media/pdf/content';
  const media = [{ id: 'pdf', mime_type: 'application/pdf', cdn_url: url }] as Media[];
  const html = rewritePreviewFileLinks(`<a href="${url}#page=2">Template</a>`, media);
  expect(html).toContain('data-preview-file-link="1" target="_blank" rel="noopener noreferrer"');
  expect(rewritePreviewMediaUrls(html, 'mysite', TOKEN)).toContain(`href="${signed('pdf')}#page=2"`);
});

it('matches the complete absolute PDF alias before its fragment without reusing foreign paths', () => {
  const media = [{ id: 'pdf', mime_type: 'application/pdf', cdn_url: 'https://portal.test/api/sites/mysite/media/pdf/content',
    source_aliases: ['https://live.test/media/template.pdf?edition=2', 'https://live.test/media/legacy.pdf#chapter'] }] as Media[];
  const html = rewritePreviewFileLinks('<a href="https://live.test/media/template.pdf?edition=2#page=3">Template</a><a href="https://foreign.test/media/template.pdf?edition=2#page=3">Foreign</a><a href="https://live.test/media/legacy.pdf#chapter">Legacy</a>', media);
  expect(html).toContain('href="https://portal.test/api/sites/mysite/media/pdf/content#page=3"');
  expect(html).toContain('href="https://portal.test/api/sites/mysite/media/pdf/content#chapter"');
  expect(html).toContain('href="https://foreign.test/media/template.pdf?edition=2#page=3"');
});

describe('rewritePreviewMediaUrls', () => {
  it('rewrites UUID media ids', () => {
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const html = `<img src="https://app.typeroll.com/api/sites/mysite/media/${id}/content">`;
    expect(rewritePreviewMediaUrls(html, 'mysite', TOKEN)).toBe(`<img src="${signed(id)}">`);
  });

  it('rewrites legacy and imported media ids that are not UUIDs', () => {
    const html = '<img src="https://app.typeroll.com/api/sites/mysite/media/PE5N4fGk0h3DcmBjJ8vq/content" alt="x">';
    expect(rewritePreviewMediaUrls(html, 'mysite', TOKEN)).toBe(`<img src="${signed('PE5N4fGk0h3DcmBjJ8vq')}" alt="x">`);
  });

  it('matches any origin and origin-relative references', () => {
    const html = [
      '<img src="http://localhost:4321/api/sites/mysite/media/abc123/content">',
      '<img srcset="/api/sites/mysite/media/abc123/content 1x, https://cms.example/api/sites/mysite/media/def_456/content 2x">',
      '<div style="background:url(/api/sites/mysite/media/abc123/content)"></div>',
    ].join('');
    const out = rewritePreviewMediaUrls(html, 'mysite', TOKEN);
    expect(out).not.toContain('/api/sites/');
    expect(out).toContain(`srcset="${signed('abc123')} 1x, ${signed('def_456')} 2x"`);
    expect(out).toContain(`url(${signed('abc123')})`);
  });

  it('leaves other sites and non-media API paths untouched', () => {
    const html = [
      '<img src="https://app.typeroll.com/api/sites/othersite/media/abc123/content">',
      '<a href="/api/sites/mysite/media/abc123">meta</a>',
      '<img src="/api/sites/mysite/media/abc123/contentx">',
    ].join('');
    expect(rewritePreviewMediaUrls(html, 'mysite', TOKEN)).toBe(html);
  });
});

it('explains unavailable PDF paths and links to the published file only when its hostname is known', () => {
  const html = '<a href="/preview/mysite/media/missing.pdf?t=review">Template</a>';
  const pending = rewritePreviewFileLinks(html, [], '/preview/mysite');
  expect(pending).toContain('aria-disabled="true"');
  expect(pending).toContain('only available on the published website');
  const live = rewritePreviewFileLinks(html, [], '/preview/mysite', 'https://live.test');
  expect(live).toContain('href="https://live.test/media/missing.pdf"');
  expect(live).not.toContain('?t=review');
});

it('overlaps media reads with bounded fan-out and preserves site scope and responsive output', async () => {
  const { vi } = await import('vitest');
  const { makeTmpFixtures, resetDatastore } = await import('../helpers/tmp-fixtures');
  const { getStore } = await import('../../lib/datastore');
  const { withPreviewResponsiveImages } = await import('../../lib/preview-media');
  makeTmpFixtures(); await resetDatastore();
  const store = getStore();
  let active = 0, peak = 0, reads = 0;
  let release!: () => void, ready!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { ready = resolve; });
  const spy = vi.spyOn(store, 'getDoc').mockImplementation(async path => {
    expect(path).toMatch(/^organizations\/org\/sites\/mysite\/media\/image\d+$/);
    reads++; active++; peak = Math.max(peak, active);
    if (active === 8) ready();
    await barrier;
    active--;
    return { id: path.split('/').at(-1)!, mime_type: 'image/png', width: 1600, height: 900, sha256: 'a'.repeat(64),
      storage: { provider: 'organization_r2', state: 'ready' },
      preparation: { state: 'ready', recipe: 'v2', source_sha256: 'a'.repeat(64) } };
  });
  try {
    const images = Array.from({ length: 59 }, (_, i) => `<img src="${signed(`image${i}`)}" alt="Image ${i}">`).join('');
    const pending = withPreviewResponsiveImages(images + `<img src="${signed('image0')}"><img src="${signed('..%2F..%2Fprivate')}"><img src="/preview/other/media/image0?token=x">`, 'org', 'mysite', TOKEN);
    await started;
    expect(reads).toBe(8);
    release();
    const result = await pending;
    expect(reads).toBe(59);
    expect(peak).toBe(8);
    expect(result).toContain('variant=w1024.avif 1024w');
    expect(result).toContain('/preview/other/media/image0?token=x');
  } finally { release(); spy.mockRestore(); }
});

it('gives an unprepared image the published markup and default sizes, and leaves drawings and moving images alone', async () => {
  const { makeTmpFixtures, resetDatastore } = await import('../helpers/tmp-fixtures');
  const { getStore } = await import('../../lib/datastore');
  const { buildMediaLookup, transformBodyForSeo, takeBackgroundVariantStyle } = await import('@typeroll/shared');
  const { withPreviewResponsiveImages } = await import('../../lib/preview-media');
  makeTmpFixtures(); await resetDatastore();
  for (const [id, mime_type] of [['photo', 'image/jpeg'], ['drawing', 'image/svg+xml'], ['moving', 'image/gif']]) {
    await getStore().setDoc(`organizations/org/sites/mysite/media/${id}`, { mime_type, width: 700, height: 300 });
  }
  const body = `<figure data-no-upscale="true"><img src="${signed('photo')}" loading="lazy"></figure><img src="${signed('drawing')}"><img src="${signed('moving')}"><p>${'Text. '.repeat(1000)}</p><img src="${signed('photo')}">`;
  const page = (inner: string) => `<!doctype html><html><head></head><body><header></header><main>${inner}</main></body></html>`;
  const preview = await withPreviewResponsiveImages(page(body), 'org', 'mysite', TOKEN, '(max-width: 640px) 90vw, 560px');
  const variants = (['avif', 'webp'] as const).flatMap(format => [320, 640, 700].map(width => ({ width, format, cdn_url: signed('photo'), size_bytes: 0 })));
  const media = [{ id: 'photo', cdn_url: signed('photo'), width: 700, height: 300, variants },
    { id: 'drawing', cdn_url: signed('drawing'), width: 700, height: 300 }, { id: 'moving', cdn_url: signed('moving'), width: 700, height: 300 }] as never;
  const published = transformBodyForSeo(body, buildMediaLookup(media), { defaultSizes: '(max-width: 640px) 90vw, 560px' });
  expect(published).toContain('560px');
  expect(preview).toContain(`<main>${published}</main>`);
});

it('gives background images their variants as published from render version 25 only', async () => {
  const { makeTmpFixtures, resetDatastore } = await import('../helpers/tmp-fixtures');
  const { getStore } = await import('../../lib/datastore');
  const { buildMediaLookup, transformBodyForSeo, takeBackgroundVariantStyle } = await import('@typeroll/shared');
  const { withPreviewResponsiveImages } = await import('../../lib/preview-media');
  makeTmpFixtures(); await resetDatastore();
  await getStore().setDoc('organizations/org/sites/mysite/media/photo', { mime_type: 'image/jpeg', width: 700, height: 300 });
  const body = `<a data-block="container" style="--bg-image:url(${signed('photo')})"><span>Tile</span></a>`;
  const page = `<!doctype html><html><head></head><body><header></header><main>${body}</main></body></html>`;
  const variants = (['avif', 'webp'] as const).flatMap(format => [320, 640, 700].map(width => ({ width, format, cdn_url: signed('photo'), size_bytes: 0 })));
  const lookup = buildMediaLookup([{ id: 'photo', cdn_url: signed('photo'), width: 700, height: 300, variants }] as never);
  const published = transformBodyForSeo(body, lookup, { renderVersion: 25 });
  expect(published).toContain('<style data-tr-bg-variants>');
  const { html: publishedBody, style } = takeBackgroundVariantStyle(published);
  const preview = await withPreviewResponsiveImages(page, 'org', 'mysite', TOKEN, undefined, 25);
  expect(preview).toContain(`<head>${style}</head>`);
  expect(preview).toContain(`<main>${publishedBody}</main>`);
  expect(await withPreviewResponsiveImages(page, 'org', 'mysite', TOKEN, undefined, 24)).toContain(`<main>${body}</main>`);
});

it('reads a large preview image set in bounded owner RPC batches and sees metadata edits on the next request', async () => {
  const { SqlDocumentEngine } = await import('../../lib/store/sql-engine');
  const { nodeSqliteDriver } = await import('../../lib/store/node-sqlite');
  const { SqlStore, localTransport } = await import('../../lib/store/sql-store');
  const { setRuntimeStore } = await import('../../lib/datastore');
  const { withPreviewResponsiveImages } = await import('../../lib/preview-media');
  const engine = new SqlDocumentEngine(nodeSqliteDriver());
  const transport = localTransport(engine);
  const batches: number[] = [];
  const store = new SqlStore({ ...transport, get: async () => { throw Error('Unexpected single image read'); },
    getMany: async paths => { batches.push(paths.length); return transport.getMany(paths); } }, () => 'id');
  for (let i = 0; i < 130; i++) engine.commit([], [{ op: 'set', path: `organizations/org/sites/mysite/media/image${i}`, data: {
    mime_type: 'image/png', width: 1600, height: 900, sha256: 'a'.repeat(64),
    storage: { provider: 'organization_r2', state: 'ready' },
    preparation: { state: 'ready', recipe: 'v2', source_sha256: 'a'.repeat(64) },
  } }]);
  setRuntimeStore(() => store);
  try {
    const html = Array.from({ length: 130 }, (_, i) => `<img src="${signed(`image${i}`)}">`).join('');
    const result = await withPreviewResponsiveImages(html, 'org', 'mysite', TOKEN);
    expect(batches).toEqual([64, 64, 2]);
    expect(result).toContain('variant=w1024.avif 1024w');
    engine.commit([], [{ op: 'set', path: 'organizations/org/sites/mysite/media/image0', data: { mime_type: 'image/png', width: 400, height: 300 } }]);
    const updated = await withPreviewResponsiveImages(`<img src="${signed('image0')}">`, 'org', 'mysite', TOKEN);
    expect(updated).toContain('width="400"');
    expect(updated).not.toContain('variant=');
    // Not prepared yet: the markup publishing gives it, with the original file.
    expect(updated).toContain(`<source type="image/avif" srcset="${signed('image0')} 320w, ${signed('image0')} 400w"`);
  } finally { setRuntimeStore(null); }
});

describe('rewritePreviewFileLinks attribute safety', () => {
  const anchors = async (html: string) => {
    const { parseFragment } = await import('parse5');
    const found: Array<Record<string, string>> = [];
    const walk = (node: { nodeName: string; attrs?: Array<{ name: string; value: string }>; childNodes?: unknown[] }) => {
      if (node.nodeName === 'a') found.push(Object.fromEntries(node.attrs!.map(attr => [attr.name, attr.value])));
      for (const child of node.childNodes ?? []) walk(child as never);
    };
    walk(parseFragment(html) as never);
    return found;
  };

  it('never turns an href inside another attribute value into live attributes', async () => {
    const title = "x href='/doc.pdf' onmouseover=alert(1) y";
    const media = [{ id: 'doc', mime_type: 'application/pdf', cdn_url: 'https://portal.test/api/sites/mysite/media/doc/content', public_path: '/doc.pdf' }] as Media[];
    const source = `<a title="${title}" href="/about">About</a>`;
    // The real href is not a PDF: the anchor stays exactly as authored.
    const kept = rewritePreviewFileLinks(source, media, '', 'https://live.test');
    expect(kept).toBe(source);
    const [about] = await anchors(kept);
    expect(about).toEqual({ title, href: '/about' });

    // The real href is a PDF: only that href is rewritten and the title stays a value.
    const pdf = rewritePreviewFileLinks(`<a title="${title}" href="/doc.pdf" data-note="a&quot;b">Doc</a>`, media);
    const [link] = await anchors(pdf);
    expect(Object.keys(link!).filter(name => name.startsWith('on'))).toEqual([]);
    expect(link!.title).toBe(title);
    expect(link!.href).toBe('https://portal.test/api/sites/mysite/media/doc/content');
    expect(link!['data-note']).toBe('a"b');
    expect(link!['data-preview-file-link']).toBe('1');
    expect(link!.target).toBe('_blank');
  });

  it('ignores anchor markup inside script text and escapes rewritten values', async () => {
    const script = `<script>var s = "<a href='/doc.pdf'>";</script>`;
    const html = `${script}<a href="https://files.test/a.pdf?x=1&amp;y=&quot;2#p">File</a>`;
    const out = rewritePreviewFileLinks(html, []);
    expect(out.startsWith(script)).toBe(true);
    const [link] = await anchors(out);
    expect(link!.href).toBe('https://files.test/a.pdf?x=1&y="2#p');
    expect(Object.keys(link!).sort()).toEqual(['data-preview-file-link', 'href', 'rel', 'target']);
  });
});

it('opens imported Word document links through private preview media, like PDFs', () => {
  const media = [{ id: 'plan', mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', cdn_url: 'https://portal.test/api/sites/mysite/media/plan/content',
    public_path: '/media/plan.docx', source_aliases: ['https://live.test/wp-content/uploads/plan.docx'] }] as Media[];
  const html = rewritePreviewFileLinks('<a href="https://live.test/wp-content/uploads/plan.docx">Plan</a><a href="/preview/mysite/media/plan.docx">Plan</a>', media, '/preview/mysite');
  expect(html.match(/href="https:\/\/portal\.test\/api\/sites\/mysite\/media\/plan\/content"/g)).toHaveLength(2);
  const missing = rewritePreviewFileLinks('<a href="/preview/mysite/forms/missing.xlsx">Form</a>', [], '/preview/mysite');
  expect(missing).toContain('This file could not be resolved in the preview library.');
});
