import { describe, expect, it } from 'vitest';
import { applyMediaFocalPoints, buildCoreBlockRegistry, buildMediaLookup, focalPointError, focalPointOf, OWN_FOCAL_MARKER, renderBlocks, transformBodyForSeo } from '../index.js';
import type { Block, Media } from '../index.js';

const registry = buildCoreBlockRegistry();
const photo = 'https://media.example/team.jpg', phone = 'https://media.example/team-phone.jpg';
const media = (over: Partial<Media> = {}, url = photo): Media => ({ id: url, filename: 'team.jpg', cdn_url: url, width: 1600, height: 1200, mime_type: 'image/jpeg', created_at: '2026-01-01T00:00:00Z', ...over });
const point = { x: 20, y: 80 };
const lookup = buildMediaLookup([media({ focal_point: point }), media({}, phone)]);
const render = (blocks: Block[], options = {}) => renderBlocks(blocks, { registry, renderVersion: 39, ...options } as never);
const out = (blocks: Block[], options = {}) => transformBodyForSeo(render(blocks, options), lookup, { renderVersion: 39 });
const image = (data: Record<string, unknown>): Block => ({ id: 'shot', type: 'core/image', data: { src: photo, aspect_ratio: '16:9', fit: 'cover', ...data } });
const styleOf = (html: string) => /<img\b[^>]*\sstyle="([^"]*)"/.exec(html)?.[1];

describe('a picture’s focal point', () => {
  it('is a pair of percentages, and nothing else', () => {
    expect(focalPointOf({ x: 33.333, y: 0 })).toEqual({ x: 33.3, y: 0 });
    for (const bad of [{ x: 101, y: 2 }, { x: -1, y: 2 }, { x: '5', y: 2 }, { x: 5 }, [1, 2], 'top', undefined]) expect(focalPointOf(bad)).toBeNull();
    expect(focalPointError(null)).toBeNull();
    expect(focalPointError({ x: 5 })).toContain('focal_point');
  });

  it('positions the crop of a block that has no point of its own', () => {
    expect(styleOf(out([image({})]))).toBe('--focal_x:20;--focal_y:80;object-position:20% 80%');
    // The middle is the fields' default, which the editor stores with a new block.
    expect(styleOf(out([image({ focal_x: 50, focal_y: 50 })]))).toContain('object-position:20% 80%');
  });

  it('gives way to a point chosen on the block, on any screen size', () => {
    for (const focal_x of [70, { mobile: 50, laptop: 70 }]) {
      const html = out([image({ focal_x })]);
      expect(styleOf(html)).toBeUndefined();
      expect(html).not.toContain(OWN_FOCAL_MARKER);
    }
  });

  it('wins over the shared point of a list and of a template', () => {
    const list: Block = { id: 'list', type: 'core/repeater', data: { source_type: 'pages', content_type: 'news', item_block: 'core/post_card', item_overrides: { image_aspect: 'landscape', image_fit: 'cover', focal_y: 30 } } };
    const page = { id: 'a', title: 'A', slug: 'a', status: 'published', content_type: 'news', image: photo, fields: { image: photo } };
    const listed = out([list], { pageSource: () => [page] });
    expect(listed).toContain(photo);
    expect(styleOf(listed)).toContain('object-position:20% 80%');
    const card: Block = { id: 'card', type: 'core/repeater', data: { source_type: 'static', items: [{ title: 'A', image: photo }], item_block: 'core/post_card', item_overrides: { focal_y: 30 } } };
    expect(styleOf(out([card]))).toContain('object-position:20% 80%');
    const own: Block = { ...card, data: { ...card.data, items: [{ title: 'A', image: photo, focal_x: 10 }], item_overrides: {} } };
    expect(styleOf(out([own]))).toBeUndefined();
    const featured: Block = { id: 'f', type: 'template/page_featured_image', data: { field: 'image', focal_y: 30 } };
    const html = out([featured], { context: { page: { id: 'a', image: photo, fields: { image: photo } } } });
    expect(html).toContain(photo);
    expect(styleOf(html)).toContain('object-position:20% 80%');
  });

  it('positions backgrounds', () => {
    const hero = out([{ id: 'h', type: 'core/hero', data: { heading: 'Hi', layout: 'full-image', image: photo } }]);
    expect(/<section\b[^>]*style="([^"]*)"/.exec(hero)?.[1]).toMatch(/--focal_x:20;--focal_y:80/);
    const own = out([{ id: 'h', type: 'core/hero', data: { heading: 'Hi', layout: 'full-image', image: photo, focal_y: 10 } }]);
    expect(/<section\b[^>]*style="([^"]*)"/.exec(own)?.[1]).toMatch(/--focal_x:50;--focal_y:10/);
    const section = out([{ id: 's', type: 'core/section', data: { background_image: photo }, children: [] }]);
    expect(styleOf(section)).toContain('object-position:20% 80%');
    const cta = out([{ id: 'c', type: 'core/cta', data: { heading: 'Hi', background_image: photo, image_position: 'background' } }]);
    expect(cta).toContain('--background_focal_x:20;--background_focal_y:80');
  });

  it('does not move another picture shown on phones', () => {
    const html = out([image({ mobile_src: phone })]);
    expect(html).toMatch(/<style>@media [^{]+\{\[data-tr-focal="([0-9a-f]{8})"\]\{[^}]*object-position:50% 50% !important\}\}<\/style>/);
    expect(html).toContain('data-tr-focal=');
  });

  it('changes nothing for a picture without one, and nothing the second time', () => {
    const none = buildMediaLookup([media()]);
    const html = render([image({}), image({ focal_x: 70 })]);
    expect(applyMediaFocalPoints(html, none)).toBe(html.replace(` ${OWN_FOCAL_MARKER}`, ''));
    expect(Object.keys(none.byUrl.get(photo)!)).not.toContain('focal');
    const once = applyMediaFocalPoints(render([image({ mobile_src: phone })]), lookup);
    expect(applyMediaFocalPoints(once, lookup)).toBe(once);
    const authored = `<img src="${photo}" style="object-position: top" /><script>"<img src='${photo}'>"</script>`;
    expect(applyMediaFocalPoints(authored, lookup)).toBe(authored);
  });

  it('is not written into a saved fragment, whose picture can change later', () => {
    expect(transformBodyForSeo(`<p><img src="${photo}"></p>`, lookup, { deferImageLoading: true })).not.toContain('object-position');
  });
});
