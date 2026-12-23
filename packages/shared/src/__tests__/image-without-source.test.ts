/**
 * A block whose image is not set must not publish an <img> without an address.
 *
 * Every core block is rendered at the latest render version with only its text
 * filled in: no image, in the block or in the items of its lists. An <img>
 * without an address is invalid HTML and is reported by validators and
 * accessibility checks, so the element and a wrapper that exists only for it
 * are left out (render version 44).
 */
import { describe, it, expect } from 'vitest';
import { buildCoreBlockRegistry, collectBlockAssets, renderBlocks, LATEST_RENDER_VERSION, IMAGELESS_MARKUP_RENDER_VERSION } from '../index.js';
import type { Block, BlockType, FieldDefinition } from '../types.js';

const registry = buildCoreBlockRegistry();
const coreTypes = [...registry.values()].sort((a, b) => a.id.localeCompare(b.id));

/** Whether a field holds a picture: an image field, or an address the media library fills with one. */
const holdsPicture = (field: FieldDefinition) => field.type === 'image' || field.media === 'image' || field.media === 'any';

function textValue(field: FieldDefinition): unknown {
  if (holdsPicture(field)) return undefined;
  if (field.default !== undefined) return field.default;
  switch (field.type) {
    case 'text': case 'textarea': return `Sample ${field.name}`;
    case 'richtext': return '<p>Sample text</p>';
    default: return undefined;
  }
}

/** The block as an author leaves it after writing its texts and adding one item to each list. */
function blockWithoutPictures(type: BlockType): Block {
  const data: Record<string, unknown> = {};
  for (const field of type.schema ?? []) {
    if (field.type === 'array' && field.fields?.length) {
      const item: Record<string, unknown> = {};
      for (const inner of field.fields) { const value = textValue(inner); if (value !== undefined) item[inner.name] = value; }
      data[field.name] = [item];
      continue;
    }
    const value = textValue(field);
    if (value !== undefined) data[field.name] = value;
  }
  const block: Block = { id: 'sample', type: type.id, data };
  if (type.container === true) block.children = [{ id: 'sample-child', type: 'core/prose', data: { html: '<p>Child</p>' } }];
  return block;
}

/** Every <img> in the markup that has no address. */
function imagesWithoutSource(html: string): string[] {
  return [...html.matchAll(/<img\b[^>]*>/g)].map(match => match[0]).filter(tag => !/\ssrc="[^"]+"/.test(tag));
}

const render = (block: Block, renderVersion = LATEST_RENDER_VERSION) => renderBlocks([block], { registry, renderVersion });

describe('blocks without their image', () => {
  it.each(coreTypes.map(type => [type.id, type] as const))('%s publishes no <img> without an address', (_id, type) => {
    expect(imagesWithoutSource(render(blockWithoutPictures(type)))).toEqual([]);
  });

  it('leaves out the wrapper that exists only for the image', () => {
    const wrappers: Array<[string, Record<string, unknown>, string]> = [
      ['core/hero', { heading: 'Sample' }, 'block-hero-media'],
      ['core/media_card', { heading: 'Sample' }, 'block-mediacard-media'],
      ['core/feature_row', { heading: 'Sample' }, 'block-frow-media'],
      ['core/logo_item', { alt: 'Sample' }, 'block-logo-link'],
    ];
    for (const [type, data, wrapper] of wrappers) expect(render({ id: 'sample', type, data }), type).not.toContain(wrapper);
  });

  it('keeps a testimonial and a team member without their pictures', () => {
    const testimonial = render({ id: 'sample', type: 'core/testimonial', data: { quote: '<p>Good</p>', name: 'Ada', company: 'Example' } });
    expect(testimonial).toContain('block-testimonial-name');
    expect(testimonial).not.toMatch(/block-testimonial-(avatar|logo)/);
    const member = render({ id: 'sample', type: 'core/team_member', data: { name: 'Ada', role: 'Engineer' } });
    expect(member).toContain('block-team-name');
    expect(member).not.toContain('block-team-photo');
  });

  it('renders the image, in its wrapper, when it is set', () => {
    expect(render({ id: 'sample', type: 'core/hero', data: { heading: 'Sample', image: '/media/a.jpg' } })).toMatch(/<div class="block-hero-media">\s*<img src="\/media\/a\.jpg"/);
    expect(render({ id: 'sample', type: 'core/media_card', data: { heading: 'Sample', image: '/media/a.jpg' } })).toContain('<div class="block-mediacard-media"><img src="/media/a.jpg"');
    expect(render({ id: 'sample', type: 'core/feature_row', data: { heading: 'Sample', image: '/media/a.jpg' } })).toContain('<div class="block-frow-media"><img src="/media/a.jpg"');
    expect(render({ id: 'sample', type: 'core/logo_item', data: { src: '/media/a.svg', alt: 'Sample' } })).toContain('<span class="block-logo-link"><img src="/media/a.svg"');
    const testimonial = render({ id: 'sample', type: 'core/testimonial', data: { quote: '<p>Good</p>', name: 'Ada', avatar: '/media/a.jpg', logo: '/media/l.svg' } });
    expect(testimonial).toContain('src="/media/a.jpg"');
    expect(testimonial).toContain('src="/media/l.svg"');
    expect(render({ id: 'sample', type: 'core/team_member', data: { name: 'Ada', photo: '/media/a.jpg' } })).toContain('<img class="block-team-photo" src="/media/a.jpg"');
  });

  it('names an author without an avatar, and shows the avatar when there is one', () => {
    const author = (data: Record<string, unknown>) => renderBlocks([{ id: 'sample', type: 'template/page_author', data: {} }],
      { registry, renderVersion: LATEST_RENDER_VERSION, context: { page: { author: data } } });
    expect(author({ name: 'Ada' })).toContain('<span class="block-author-name">Ada</span>');
    expect(imagesWithoutSource(author({ name: 'Ada' }))).toEqual([]);
    expect(author({ name: 'Ada' })).not.toContain('<img');
    expect(author({ name: 'Ada', avatar: '/media/ada.jpg' })).toContain('<img src="/media/ada.jpg" alt="" class="block-author-avatar" />');
  });

  it('gives a feature row without a picture the whole row for its text', () => {
    const block: Block = { id: 'sample', type: 'core/feature_row', data: { heading: 'Sample' } };
    expect(collectBlockAssets([block], registry, { renderVersion: LATEST_RENDER_VERSION }).css)
      .toContain('[data-block="feature_row"]:not(:has(.block-frow-media)) .block-frow-inner { grid-template-columns: 1fr; }');
  });

  it('shows the logos that have a picture in a logo cloud', () => {
    const cloud = render({ id: 'sample', type: 'core/repeater', data: { item_block: 'core/logo_item', items: [{ src: '/media/a.svg', alt: 'A' }, { alt: 'B' }] } });
    expect(cloud).toContain('src="/media/a.svg"');
    expect(imagesWithoutSource(cloud)).toEqual([]);
  });

  it('leaves sites on an earlier render version as they were', () => {
    const before = IMAGELESS_MARKUP_RENDER_VERSION - 1;
    expect(render({ id: 'sample', type: 'core/hero', data: { heading: 'Sample' } }, before)).toContain('block-hero-media');
    expect(render({ id: 'sample', type: 'core/team_member', data: { name: 'Ada' } }, before)).toContain('block-team-photo');
  });

  it('keeps the empty frame in the editor, where the picture is chosen', () => {
    const editable = renderBlocks([{ id: 'sample', type: 'core/logo_item', data: { alt: 'Sample' } }], { registry, renderVersion: LATEST_RENDER_VERSION, editable: true });
    expect(editable).toContain('data-block="logo_item"');
  });
});
