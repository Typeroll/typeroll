import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { imageGuide } from '@typeroll/shared';
import ImageGuideNote, { guideCrops } from '../../components/ImageGuideNote';
import FieldInput from '../../components/FieldInput';

const guide = imageGuide([
  { kind: 'page', places: [], sizes: [{ from_px: 0, shown: 'whole' }] },
  { kind: 'list', places: [{ kind: 'page', id: 'home', name: 'Start' }], sizes: [{ from_px: 0, shown: 'cropped', ratio: '16:9' }], focal: { x: 50, y: 30 }, missing: 'omit' },
], 800);

describe('the guide under an image field', () => {
  it('says what works best and where the picture is shown', () => {
    const html = renderToStaticMarkup(createElement(ImageGuideNote, { guide }));
    expect(html).toContain('Best: a landscape picture (16:9), at least 1600 px wide.');
    expect(html).toContain('In lists (Start): cropped to 16:9, around the picture’s focal point (the upper part when it has none).');
    expect(html).not.toContain('<img');
  });
  it('shows the crop on the chosen picture', () => {
    expect(guideCrops(guide)).toEqual([{ ratio: '16:9', position: '50% 30%' }]);
    expect(guideCrops(guide, { x: 10, y: 80 })).toEqual([{ ratio: '16:9', position: '10% 80%' }]);
    const block = (focal: { x: number; y: number }) => imageGuide([{ kind: 'block', places: [], sizes: [{ from_px: 0, shown: 'cropped', ratio: '1:1' }], focal }], 800);
    expect(guideCrops(block({ x: 50, y: 50 }), { x: 10, y: 80 })[0]!.position).toBe('10% 80%');
    expect(guideCrops(block({ x: 50, y: 20 }), { x: 10, y: 80 })[0]!.position).toBe('50% 20%');
    const html = renderToStaticMarkup(createElement(ImageGuideNote, { guide, value: 'https://media.example/a.jpg' }));
    expect(html).toMatch(/src="https:\/\/media\.example\/a\.jpg"[^>]*object-position:50% 30%/);
  });
  it('belongs to image fields', () => {
    const field = (type: 'image' | 'file') => renderToStaticMarkup(createElement(FieldInput, { siteId: 's', field: { name: 'image', label: 'Image', type }, value: '', onChange: () => {}, imageGuide: guide }));
    expect(field('image')).toContain('data-testid="image-guide"');
    expect(field('file')).not.toContain('data-testid="image-guide"');
  });
});
