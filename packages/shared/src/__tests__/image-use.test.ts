import { describe, expect, it } from 'vitest';
import { blockImageGuide, buildCoreBlockRegistry, contentTypeImageGuides, imageLayoutFields, type Block, type BlockType, type ImageUseInput } from '../index.js';

const block = (type: string, data: Record<string, unknown> = {}, children?: Block[]): Block => ({ id: `b${Math.random()}`, type, data, ...(children ? { children } : {}) });
const news = { id: 'news', fields: [{ name: 'image', label: 'Image', type: 'image' as const }, { name: 'image_alt', label: 'Alt', type: 'text' as const }] };
const card = { image_aspect: 'landscape', image_fit: 'cover', focal_y: 30 };
const list = (data: Record<string, unknown> = {}) => block('core/repeater', { source_type: 'pages', content_type: 'news', layout: 'grid', cols: 3, mobile_cols: 1, item_block: 'core/post_card', item_overrides: card, ...data });
const article = [block('core/section', { width: 'narrow', max_width_px: 800 }, [block('template/page_featured_image', { field: 'image', width: 'full', fit: 'contain', aspect_ratio: 'auto', focal_y: 30, max_height_px: 720 })])];
const page = (id: string, blocks: Block[], published = true) => ({ kind: 'page' as const, id, name: id, blocks, published });
const guides = (input: Partial<ImageUseInput> & { types?: BlockType[] }) => {
  const registry = buildCoreBlockRegistry();
  for (const type of input.types ?? []) registry.set(type.id, type);
  return contentTypeImageGuides({ contentType: news, registry, documents: [], renderVersion: 39, ...input });
};

describe('where a content type image is shown', () => {
  it('describes the whole picture on the page and the crop in lists', () => {
    const nyhetsflode = { id: 'nyhetsflode', name: 'nyhetsflode', label: 'Nyhetslista', schema: [], expand_to: { target: 'core/repeater', defaults: list().data } } as unknown as BlockType;
    const { image } = guides({ template: article, types: [nyhetsflode], documents: [page('Startsida', [block('core/section', { width: 'wide' }, [list()])]), page('Nyheter', [block('nyhetsflode')])] });
    expect(image!.uses).toEqual([
      { kind: 'page', places: [], sizes: [{ from_px: 0, shown: 'whole', max_height_px: 720 }] },
      { kind: 'list', places: [{ kind: 'page', id: 'Startsida', name: 'Startsida' }, { kind: 'page', id: 'Nyheter', name: 'Nyheter' }], focal: { x: 50, y: 30 }, missing: 'omit',
        sizes: [{ from_px: 0, shown: 'cropped', ratio: '16:9', per_row: 1 }, { from_px: 768, shown: 'cropped', ratio: '16:9', per_row: 3 }] },
    ]);
    expect(image!.recommended).toEqual({ ratio: '16:9', min_width_px: 1600 });
    expect(image!.summary).toEqual([
      'On its own page: the whole image, at most 720 px high.',
      'In lists (Startsida and Nyheter): cropped to 16:9, around the picture’s focal point (the upper part when it has none), 3 side by side on a large screen and 1 on a phone.',
      'Best: a landscape picture (16:9), at least 1600 px wide. Other pictures work too.',
      'Without an image, the lists show the text only.',
    ]);
  });

  it('names the screen width where the crop changes', () => {
    const { image } = guides({ documents: [page('Home', [list({ item_overrides: { ...card, image_aspect: { mobile: 'square', laptop: 'landscape' } } })])] });
    expect(image!.uses[0]!.sizes.map(size => [size.from_px, size.ratio])).toEqual([[0, '1:1'], [768, '1:1'], [1024, '16:9']]);
    expect(image!.summary[0]).toContain('cropped to 1:1 below 1024 px, cropped to 16:9 from 1024 px');
    expect(image!.summary[1]).toContain('with the subject in the middle');
  });

  it('follows the card defaults of the render version and a list shape', () => {
    const plain = [page('Home', [list({ item_overrides: {} })])];
    expect(guides({ documents: plain, renderVersion: 32 }).image!.uses[0]!.sizes[0]!.shown).toBe('whole');
    expect(guides({ documents: plain }).image!.uses[0]!.sizes[0]).toMatchObject({ shown: 'cropped', ratio: '16:9' });
    expect(guides({ documents: [page('Home', [list({ image_shape: 'square' })])] }).image!.uses[0]!.sizes[0]).toMatchObject({ shown: 'cropped', ratio: '1:1' });
  });

  it('follows a picture through composed block types and item templates', () => {
    const composed = { id: 'news_card', name: 'news_card', label: 'Card', schema: [{ name: 'image', label: 'Image', type: 'image' }], composition: [block('core/image', { src: '{{props.image}}', aspect_ratio: '4:3', fit: 'cover' })] } as unknown as BlockType;
    const own = { id: 'raw_card', name: 'raw_card', label: 'Raw', schema: [{ name: 'image', label: 'Image', type: 'image' }], template: '<img src="{{image}}">' } as unknown as BlockType;
    const shown = (blocks: Block[]) => guides({ types: [composed, own], documents: [page('Home', blocks)] }).image?.uses[0]?.sizes[0];
    expect(shown([list({ item_block: 'news_card', item_overrides: {} })])).toMatchObject({ shown: 'cropped', ratio: '4:3' });
    expect(shown([list({ item_block: 'raw_card', item_overrides: {} })])).toMatchObject({ shown: 'custom' });
    const { item_block: _item, ...without } = list().data!;
    expect(shown([block('core/repeater', without, [block('core/image', { src: '{{item.image}}', aspect_ratio: '1:1', fit: 'cover' })])])).toMatchObject({ shown: 'cropped', ratio: '1:1' });
  });

  it('reads the crop from the CSS of a site’s own block types', () => {
    const image = { name: 'photo', label: 'Photo', type: 'image' };
    // As made for a player card: an Image block cropped by the type's own CSS, beside blocks that only ask whether there is a picture.
    const player = { id: 'player', name: 'player', label: 'Player', schema: [image], composition: [
      block('core/image', { src: '{{props.photo}}', fit: 'cover', width: 'full' }), block('silhouette', { photo: '{{props.photo}}' }),
    ], styles: '[data-block="image"] img, .outline { width: 100%; height: auto; aspect-ratio: 4 / 5; object-fit: cover; object-position: 50% 0; }\n[data-block="image"]:has(img:not([src])) { display: none; }' } as unknown as BlockType;
    const silhouette = { id: 'silhouette', name: 'silhouette', label: 'Silhouette', schema: [{ name: 'photo', label: 'Photo', type: 'text' }], template: '{{^photo}}<svg class="outline"></svg>{{/photo}}' } as unknown as BlockType;
    const { image: guide } = guides({ types: [player, silhouette], documents: [page('Squad', [list({ item_block: 'player', item_overrides: { photo: '{{item.image}}' } })])] });
    expect(guide!.uses).toHaveLength(1);
    expect(guide!.summary[0]).toBe('In lists (Squad): cropped to 4:5, around the picture’s focal point (the upper part when it has none), 3 side by side on a large screen and 1 on a phone.');
    expect(guide!.recommended?.ratio).toBe('4:5');

    const own = (template: string, styles: string) => guides({ types: [{ id: 'own', name: 'own', label: 'Own', schema: [image], template, styles } as unknown as BlockType], documents: [page('Home', [list({ item_block: 'own', item_overrides: { photo: '{{item.image}}' } })])] }).image!.uses[0]!.sizes[0];
    const boxed = '<div class="box"><img class="pic" src="{{photo}}" alt=""></div>';
    expect(own(boxed, '.box { aspect-ratio: 3/2 } .box img { width: 100%; height: 100%; object-fit: cover }')).toMatchObject({ shown: 'cropped', ratio: '3:2' });
    expect(own(boxed, '.pic { aspect-ratio: 1; object-fit: cover }')).toMatchObject({ shown: 'cropped', ratio: '1:1' });
    // Another shape on some screens, or a crop without a readable shape, names no ratio.
    expect(own(boxed, '.pic { aspect-ratio: 1; object-fit: cover } @media (min-width: 800px) { .pic { aspect-ratio: 2 } }')).toEqual({ from_px: 0, shown: 'cropped', per_row: 1 });
    expect(own(boxed, '.pic { height: 240px; object-fit: cover }')).toEqual({ from_px: 0, shown: 'cropped', per_row: 1 });
    expect(own(boxed, '.other { aspect-ratio: 1; object-fit: cover }')).toMatchObject({ shown: 'custom' });
  });

  it('counts only what visitors see', () => {
    const draft = page('Draft', [list({ item_overrides: { ...card, image_aspect: 'square' } })], false);
    expect(guides({ documents: [draft] }).image!.uses).toHaveLength(1);
    expect(guides({ documents: [draft, page('Home', [list()])] }).image!.uses.map(use => use.places[0]!.name)).toEqual(['Home']);
    // Another type's list, a hidden picture and a list that reads another field show nothing.
    expect(guides({ documents: [page('Home', [list({ content_type: 'player' }), list({ item_overrides: { show_image: false } }), list({ item_overrides: { image_field: 'photo' } })])] })).toEqual({});
  });
});

describe('a block’s own picture', () => {
  const registry = buildCoreBlockRegistry();
  it('says whether it is cropped', () => {
    expect(blockImageGuide(block('core/post_card', { image_aspect: 'portrait' }), 'image', registry, { renderVersion: 39 })!.summary[0]).toBe('Cropped to 3:4, around the picture’s focal point (the middle when it has none).');
    expect(blockImageGuide(block('core/image'), 'src', registry, { renderVersion: 39 })!.summary[0]).toBe('The whole image.');
    expect(blockImageGuide(block('core/hero', { layout: 'full-image' }), 'image', registry, { renderVersion: 39 })!.summary[0]).toContain('changes with the screen');
  });
  it('is silent about a block that decides it in its own markup', () => {
    expect(blockImageGuide(block('core/audio'), 'cover', registry, { renderVersion: 39 })).toBeNull();
  });
  it('describes a picture in a site’s own block, and offers its focal point even when the CSS does not say how it is cropped', () => {
    const photo = { name: 'photo', label: 'Photo', type: 'image' };
    const types = new Map(registry);
    types.set('staff', { id: 'staff', name: 'staff', label: 'Staff', schema: [photo], composition: [block('core/image', { src: '{{props.photo}}', aspect_ratio: '1:1', fit: 'cover', focal_y: 20 })] } as unknown as BlockType);
    types.set('plain', { id: 'plain', name: 'plain', label: 'Plain', schema: [photo], template: '<img src="{{photo}}" alt="">' } as unknown as BlockType);
    expect(blockImageGuide(block('staff', { photo: '/a.jpg' }), 'photo', types, { renderVersion: 39 })!.summary[0]).toBe('Cropped to 1:1, around the picture’s focal point (the upper part when it has none).');
    expect(blockImageGuide(block('plain', { photo: '/a.jpg' }), 'photo', types, { renderVersion: 39 })!.summary).toEqual(['Shaped by the site’s own block.']);
  });
});

describe('the settings beside a picture', () => {
  const registry = buildCoreBlockRegistry();
  it('names settings the block type has, for its own picture only', () => {
    expect(imageLayoutFields(registry.get('core/image')!, 'src')).toEqual({ shape: 'aspect_ratio', fit: 'fit', focal: ['focal_x', 'focal_y'], background: false });
    expect(imageLayoutFields(registry.get('core/image')!, 'mobile_src')).toBeNull();
    for (const id of ['core/hero', 'core/post_card', 'core/feature_row', 'core/team_member', 'core/media_card', 'core/container', 'core/section', 'core/cta']) {
      const type = registry.get(id)!, field = type.schema.find(item => item.type === 'image' && ['image', 'photo', 'background_image'].includes(item.name));
      if (!field) continue;
      expect(imageLayoutFields(type, field.name), id).not.toBeNull();
    }
  });
  it('says when a block has a point of its own', () => {
    const image = block('core/image', { aspect_ratio: '1:1', fit: 'cover', focal_y: 20 });
    expect(blockImageGuide(image, 'src', registry, { renderVersion: 39 })!.summary[0]).toBe('Cropped to 1:1, keeping the upper part.');
  });
});
