import type { CSSProperties } from 'react';
import type { ImageGuide } from '@typeroll/shared';

const text: CSSProperties = { margin: 0, fontSize: '.8rem', lineHeight: 1.45, color: '#d4d4d8' };

/** The distinct crops of a guide, each with the point it keeps. */
export function guideCrops(guide: ImageGuide): Array<{ ratio: string; position: string }> {
  const crops = new Map<string, { ratio: string; position: string }>();
  for (const use of guide.uses) for (const size of use.sizes) {
    if (size.shown !== 'cropped' || !size.ratio) continue;
    const position = `${use.focal?.x ?? 50}% ${use.focal?.y ?? 50}%`;
    crops.set(`${size.ratio} ${position}`, { ratio: size.ratio, position });
  }
  return [...crops.values()];
}

/**
 * Under an image field: which picture works best, where the site shows it and
 * how it is cropped there. With a picture chosen, each crop is shown on it.
 */
export default function ImageGuideNote({ guide, value }: { guide: ImageGuide; value?: string }) {
  const best = guide.recommended ? guide.summary.find(line => line.startsWith('Best: ')) : undefined;
  const rest = guide.summary.filter(line => line !== best);
  const crops = value ? guideCrops(guide).slice(0, 3) : [];
  return (
    <div data-testid="image-guide" style={{ display: 'grid', gap: 6, marginTop: 6 }}>
      {best && <p style={text}>{best}</p>}
      {rest.length > 0 && <details style={text}>
        <summary style={{ cursor: 'pointer' }}>Where it is shown</summary>
        <ul style={{ margin: '.35rem 0 0', paddingInlineStart: '1.1rem' }}>{rest.map(line => <li key={line}>{line}</li>)}</ul>
      </details>}
      {crops.length > 0 && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {crops.map(crop => <figure key={`${crop.ratio} ${crop.position}`} style={{ margin: 0 }}>
          <img src={value} alt="" loading="lazy" style={{ display: 'block', height: 72, aspectRatio: crop.ratio.replace(':', ' / '), objectFit: 'cover', objectPosition: crop.position, borderRadius: 4, border: '1px solid #52525b' }} />
          <figcaption style={{ ...text, fontSize: '.75rem' }}>Cropped to {crop.ratio}</figcaption>
        </figure>)}
      </div>}
    </div>
  );
}
