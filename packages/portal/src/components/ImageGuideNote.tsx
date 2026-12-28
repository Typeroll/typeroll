import type { CSSProperties } from 'react';
import { blockPointWins, type FocalPoint, type ImageGuide } from '@typeroll/shared';
import { useContentLanguage, useContentT } from './content-i18n';
import { imageGuideWords } from './image-guide-words';

const text: CSSProperties = { margin: 0, fontSize: '.8rem', lineHeight: 1.45, color: '#d4d4d8' };

/** The distinct crops of a guide, each with the point it keeps: the picture's own, unless the block has one. */
export function guideCrops(guide: ImageGuide, focal?: FocalPoint | null): Array<{ ratio: string; position: string }> {
  const crops = new Map<string, { ratio: string; position: string }>();
  for (const use of guide.uses) for (const size of use.sizes) {
    if (size.shown !== 'cropped' || !size.ratio) continue;
    const point = (blockPointWins(use) ? null : focal) ?? use.focal ?? { x: 50, y: 50 };
    const position = `${point.x}% ${point.y}%`;
    crops.set(`${size.ratio} ${position}`, { ratio: size.ratio, position });
  }
  return [...crops.values()];
}

/**
 * Under an image field: which picture works best, where the site shows it and
 * how it is cropped there. With a picture chosen, each crop is shown on it.
 */
export default function ImageGuideNote({ guide, value, focal }: { guide: ImageGuide; value?: string; focal?: FocalPoint | null }) {
  const t = useContentT();
  // The guide's own summary is English; another language says the same lines from the guide's uses.
  const { best, rest } = imageGuideWords(guide, t, useContentLanguage());
  // One block shows its picture in one way; a page field's picture can be shown in many places.
  const own = guide.uses.every(use => use.kind === 'block');
  const crops = value ? guideCrops(guide, focal).slice(0, 3) : [];
  return (
    <div data-testid="image-guide" style={{ display: 'grid', gap: 6, marginTop: 6 }}>
      {best && <p style={text}>{best}</p>}
      {own && rest.map(line => <p key={line} style={text}>{line}</p>)}
      {!own && rest.length > 0 && <details style={text}>
        <summary style={{ cursor: 'pointer' }}>{t('content.fields.image_guide.where')}</summary>
        <ul style={{ margin: '.35rem 0 0', paddingInlineStart: '1.1rem' }}>{rest.map(line => <li key={line}>{line}</li>)}</ul>
      </details>}
      {crops.length > 0 && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {crops.map(crop => <figure key={`${crop.ratio} ${crop.position}`} style={{ margin: 0 }}>
          <img src={value} alt="" loading="lazy" style={{ display: 'block', height: 72, aspectRatio: crop.ratio.replace(':', ' / '), objectFit: 'cover', objectPosition: crop.position, borderRadius: 4, border: '1px solid #52525b' }} />
          <figcaption style={{ ...text, fontSize: '.75rem' }}>{t('content.fields.image_guide.cropped', { ratio: crop.ratio })}</figcaption>
        </figure>)}
      </div>}
    </div>
  );
}
