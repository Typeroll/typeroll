import { describe, expect, it } from 'vitest';
import type { Media } from '@typeroll/shared';
import { preparedImageSource } from '../../lib/media/prepared-image-source';

const source = 'a'.repeat(64);
function item(): Media {
  return {
    id: 'photo', filename: 'photo.jpg', created_at: '', mime_type: 'image/jpeg', sha256: source,
    cdn_url: '/api/sites/example/media/photo/content?view=editor',
    storage: { provider: 'organization_r2', state: 'ready' } as Media['storage'],
    preparation: { state: 'ready', recipe: 'v3', source_sha256: source },
    prepared_image: { format: 1, recipe: 'v3', source_sha256: source, recipe_sha256: 'b'.repeat(64),
      mime_type: 'image/jpeg', source_format: 'jpeg', source_width: 770, source_height: 835,
      width: 770, height: 835, pages: 1, animated: false,
      variants: [320, 640, 770].flatMap((width, index) => (['webp', 'avif'] as const).map(format => ({
        width, slot: width === 770 ? 'original' : `w${width}`, format,
        sha256: 'c'.repeat(64), size_bytes: [25723, 62335, 39586][index],
      }))),
    },
  };
}

describe('verified private editor images', () => {
  it('uses a fitting small private WebP and the same byte frontier as publication', () => {
    expect(preparedImageSource(item(), 120)).toBe('/api/sites/example/media/photo/content?view=editor&variant=w320.webp');
    // The wider original costs less than the 640px variant, without relabeling it.
    expect(preparedImageSource(item(), 400)).toContain('variant=original.webp');
    expect(preparedImageSource(item(), 1000)).toContain('variant=original.webp');
    const absolute = item(); absolute.cdn_url = 'https://portal.example/api/sites/example/media/photo/content';
    expect(preparedImageSource(absolute, 120)).toBe('https://portal.example/api/sites/example/media/photo/content?variant=w320.webp');
  });

  it('keeps animated originals and never fabricates a still variant', () => {
    const value = item(); value.mime_type = 'image/gif';
    Object.assign(value.prepared_image!, { mime_type: 'image/gif', source_format: 'gif', animated: true, pages: 2, variants: [] });
    expect(preparedImageSource(value, 120)).toBe(value.cdn_url);
  });

  it('falls back to the original for pending, legacy, stale or incomplete metadata', () => {
    for (const change of [
      (v: Media) => { delete v.prepared_image; },
      (v: Media) => { v.storage!.state = 'uploading'; },
      (v: Media) => { v.preparation!.recipe = 'v2'; },
      (v: Media) => { v.preparation!.source_sha256 = 'd'.repeat(64); },
      (v: Media) => { v.prepared_image!.source_sha256 = 'd'.repeat(64); },
      (v: Media) => { v.prepared_image!.variants[0].sha256 = 'unknown'; },
      (v: Media) => { v.prepared_image!.variants[0].slot = 'other-file'; },
      (v: Media) => { v.prepared_image!.variants.pop(); },
    ]) { const value = item(); change(value); expect(preparedImageSource(value, 120)).toBeNull(); }
  });

  it('does not append private variant requests to unrelated, unsafe or wrong-identity addresses', () => {
    for (const url of ['https://external.example/photo.jpg', '/api/sites/example/media/another/content',
      'https://user:password@portal.example/api/sites/example/media/photo/content', 'javascript:alert(1)']) {
      const value = item(); value.cdn_url = url; expect(preparedImageSource(value, 120)).toBeNull();
    }
    for (const width of [0, -1, NaN, Infinity]) expect(preparedImageSource(item(), width)).toBeNull();
  });
});
