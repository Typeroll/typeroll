import { expect, it } from 'vitest';
import { buildMediaLookup, transformBodyForSeo } from '../seo-transform';
import type { Media } from '../types';

const sha = 'a'.repeat(64), base = 'https://media.test/photo.jpg';
const variantUrl = (width: number, version = 'v3', original = 770, format = 'avif') => `${base}.${version}.${width === original ? 'original' : `w${width}`}.${sha.slice(0, 16)}.${format}`;
function fixture(oldWidth = 770) {
  const widths = [...[320, 640, 1024, 1920].filter(width => width < oldWidth), oldWidth];
  const proof = { source_sha256: sha, recipe: 'v2', width: oldWidth, format: 'avif', variants: widths.map(width => ({ width, slot: width === oldWidth ? 'original' : `w${width}`, url: variantUrl(width, 'v2', oldWidth) })) };
  const media = { id: 'm', cdn_url: base, sha256: sha, width: 770, height: 1000, filename: 'photo.jpg', created_at: '', generated_variant_sources: [proof],
    variants: [320, 640, 770].map(width => ({ width, format: 'avif', sha256: 'b'.repeat(64), size_bytes: width === 640 ? 62335 : width === 770 ? 39586 : 1000, cdn_url: variantUrl(width) })) };
  const srcset = proof.variants.map(variant => `${variant.url} ${variant.width}w`).join(', ');
  return { proof, media, srcset };
}
const source = (srcset: string, attrs = '') => `<source ${attrs} type="image/avif" srcset="${srcset}" sizes="(max-width: 800px) 90vw, 600px">`;
const transform = (media: unknown, html: string) => transformBodyForSeo(html, buildMediaLookup([media as Media]));

it('replans only the complete frozen same-source generated matrix using actual current widths and bytes', () => {
  const { media, srcset } = fixture(2000), original = source(srcset, 'media="(width > 10px)" data-authored="kept"');
  const output = transform(media, `<picture>${original}<img src="${base}"></picture>`);
  expect(output).toContain(source(`${variantUrl(320)} 320w, ${variantUrl(770)} 770w`, 'media="(width > 10px)" data-authored="kept"'));
  expect(output).not.toContain('1024w'); expect(output).not.toContain('1920w'); expect(output).not.toContain('2000w');
  expect(output.match(/<picture/g)).toHaveLength(1);
});

it('preserves custom subsets, mixed sources, descriptor errors, duplicate aliases and MIME constraints', () => {
  const { media, srcset, proof } = fixture();
  for (const list of [proof.variants.slice(1).map(v => `${v.url} ${v.width}w`).join(', '), srcset.replace('320w', '321w'),
    srcset.replace(proof.variants[1].url, 'https://custom.test/crop.avif'), `${proof.variants[0].url} 320w, ${proof.variants[0].url}  320w, ${proof.variants[2].url} 770w`]) {
    expect(transform(media, `<picture>${source(list)}<img src="${base}"></picture>`)).toContain(source(list));
  }
  const wrongMime = source(srcset).replace('image/avif', 'image/webp');
  expect(transform(media, `<picture>${wrongMime}<img src="${base}"></picture>`)).toContain(wrongMime);
  for (const patch of [{ source_sha256: 'c'.repeat(64) }, { width: 800 }, { variants: proof.variants.slice(1) }]) {
    expect(transform({ ...media, generated_variant_sources: [{ ...proof, ...patch }] }, `<picture>${source(srcset)}<img src="${base}"></picture>`)).toContain(source(srcset));
  }
});

it('does not replan collapsed repeated-original lists or unproven URLs and never changes inert examples', () => {
  const { media, srcset } = fixture(), html = `<picture>${source(srcset)}<img src="${base}"></picture>`;
  const collapsed = source(`${base} 320w, ${base} 640w, ${base} 770w`);
  expect(transform(media, `<picture>${collapsed}<img src="${base}"></picture>`)).toContain(collapsed);
  expect(transform({ ...media, generated_variant_sources: [] }, html)).toContain(source(srcset));
  expect(transform(media, `<script>const text='${html}'</script><template>${html}</template><!-- ${html} -->`)).toBe(`<script>const text='${html}'</script><template>${html}</template><!-- ${html} -->`);
});

it('removes proven generated static alternatives for animated originals including one-slot tiny images', () => {
  for (const width of [10, 770]) {
    const { media, srcset } = fixture(width);
    const output = transform({ ...media, animated: true, variants: [] }, `<picture>${source(srcset)}<img src="${base}"></picture>`);
    expect(output).not.toContain('<source'); expect(output).toContain(`<img src="${base}"`);
    const custom = '<source type="image/avif" media="(max-width: 400px)" srcset="https://custom.test/crop.avif 400w">';
    expect(transform({ ...media, animated: true, variants: [] }, `<picture>${custom}<img src="${base}"></picture>`)).toContain(custom);
    expect(transform({ ...media, animated: true, variants: [] }, `<picture>${source(srcset)}<img src="https://other.test/fallback.jpg"></picture>`)).toContain(source(srcset));
  }
});

it('corrects only the exact verified raw EXIF dimension pair while retaining authored display or crop dimensions', () => {
  const { media } = fixture();
  const oriented = { ...media, width: 20, height: 40, source_width: 40, source_height: 20 };
  expect(transform(oriented, `<img src="${base}" width="40" height="20">`)).toContain('width="20" height="40"');
  expect(transform(oriented, `<img src="${base}" width="400" height="200">`)).toContain('width="400" height="200"');
  expect(transform(oriented, `<img src="${base}" width="40" height="40">`)).toContain('width="40" height="40"');
});
