// An image field's guide (shared image-use.ts: where the picture is shown and
// how it is cropped there) in the person's interface language.
//
// The guide's own `summary` is English, and is what the API and MCP return.
// For another language the same lines are said again from the guide's `uses`
// and its recommended picture, with the words of `content.fields.image_guide.*`.
// A test keeps what is said here in English equal to the guide's own summary,
// so a new kind of line cannot be added there without being added here.
import { blockPointWins, type ImageFrame, type ImageGuide, type ImagePlace, type ImageUse, type InterfaceLanguage } from '@typeroll/shared';
import { englishContent, type ContentT } from './content-i18n';

/** The lines shared code adds when a list shows something in place of a missing image. */
const MISSING_PLACEHOLDER = 'Without an image, some lists show a placeholder.';
const MISSING_TEXT_ONLY = 'Without an image, the lists show the text only.';
/** A phone's width in px: below it a size is "on a phone" (as in image-use.ts). */
const PHONE = 640;

function frameText(size: ImageFrame, t: ContentT): string {
  if (size.shown === 'custom') return t('content.fields.image_guide.frame.custom');
  if (size.shown === 'cropped') {
    if (size.ratio) return t('content.fields.image_guide.frame.cropped_ratio', { ratio: size.ratio });
    return size.max_height_px ? t('content.fields.image_guide.frame.cropped_taller', { height: size.max_height_px }) : t('content.fields.image_guide.frame.cropped_fill');
  }
  return size.max_height_px ? t('content.fields.image_guide.frame.whole_max', { height: size.max_height_px }) : t('content.fields.image_guide.frame.whole');
}

/** The part of the picture a crop keeps, as a phrase that stands in a sentence ("the upper part and the left side"). */
function partText(focal: { x: number; y: number }, t: ContentT): string {
  const vertical = focal.y < 45 ? 'upper' : focal.y > 55 ? 'lower' : '';
  const horizontal = focal.x < 45 ? 'left' : focal.x > 55 ? 'right' : '';
  switch (`${vertical} ${horizontal}`) {
    case 'upper ': return t('content.fields.image_guide.part.upper');
    case 'lower ': return t('content.fields.image_guide.part.lower');
    case ' left': return t('content.fields.image_guide.part.left');
    case ' right': return t('content.fields.image_guide.part.right');
    case 'upper left': return t('content.fields.image_guide.part.upper_left');
    case 'upper right': return t('content.fields.image_guide.part.upper_right');
    case 'lower left': return t('content.fields.image_guide.part.lower_left');
    case 'lower right': return t('content.fields.image_guide.part.lower_right');
    default: return t('content.fields.image_guide.part.middle');
  }
}

function sizesText(use: ImageUse, t: ContentT): string {
  const frames = use.sizes.filter((size, index) => index === 0 || frameText(size, t) !== frameText(use.sizes[index - 1]!, t));
  const text = frames.length <= 1 ? (frames[0] ? frameText(frames[0], t) : '')
    : frames.map((size, index) => {
      const frame = frameText(size, t);
      if (index > 0) return t('content.fields.image_guide.at.from', { frame, px: size.from_px });
      return frames[1]!.from_px <= PHONE ? t('content.fields.image_guide.at.phone', { frame }) : t('content.fields.image_guide.at.below', { frame, px: frames[1]!.from_px });
    }).join(', ');
  if (!use.focal) return text;
  const part = partText(use.focal, t);
  return use.kind === 'block' && blockPointWins(use) ? t('content.fields.image_guide.kept.block', { text, part }) : t('content.fields.image_guide.kept.focal', { text, part });
}

function placesText(places: readonly ImagePlace[], t: ContentT, language: InterfaceLanguage): string {
  const names = [...new Set(places.map(place => place.kind === 'template' ? t('content.fields.image_guide.place.template', { name: place.name }) : place.name))];
  if (names.length > 3) return t('content.fields.image_guide.place.more', { names: names.slice(0, 2).join(', '), more: names.length - 2 });
  // British English joins as the guide does: "a, b and c".
  return new Intl.ListFormat(language === 'en' ? 'en-GB' : language, { style: 'long', type: 'conjunction' }).format(names);
}

function useLine(use: ImageUse, t: ContentT, language: InterfaceLanguage): string {
  const text = sizesText(use, t);
  if (use.kind === 'page') return t('content.fields.image_guide.line.page', { text });
  if (use.kind === 'list') {
    const places = placesText(use.places, t, language);
    const phone = use.sizes[0]?.per_row, wide = use.sizes[use.sizes.length - 1]?.per_row;
    if (!phone || !wide || (phone === 1 && wide === 1)) return t('content.fields.image_guide.line.list', { places, text });
    return phone === wide ? t('content.fields.image_guide.line.list_columns', { places, text, columns: wide })
      : t('content.fields.image_guide.line.list_columns_two', { places, text, wide, phone });
  }
  const line = t('content.fields.image_guide.line.block', { text });
  return `${line.charAt(0).toLocaleUpperCase(language)}${line.slice(1)}`;
}

function bestLine(guide: ImageGuide, t: ContentT): string | undefined {
  if (!guide.recommended) return undefined;
  const { ratio, min_width_px: width } = guide.recommended;
  if (!ratio) return t('content.fields.image_guide.best.any', { width });
  const ratios = new Set(guide.uses.flatMap(use => use.sizes.flatMap(size => size.shown === 'cropped' && size.ratio ? [size.ratio] : [])));
  const [across, down] = ratio.split(':').map(Number);
  const shape = across! > down! ? 'landscape' : across === down ? 'square' : 'portrait';
  return t(`content.fields.image_guide.best.${shape}${ratios.size > 1 ? '_middle' : ''}`, { ratio, width });
}

export interface ImageGuideWords {
  /** "Best: a landscape picture (16:9), at least 1600 px wide. Other pictures work too." */
  best?: string;
  /** Where it is shown and how, one line per use, then what a missing image leaves. */
  rest: string[];
}

/** The guide's lines in the language of `t`. English is the guide's own summary, word for word. */
export function imageGuideWords(guide: ImageGuide, t: ContentT = englishContent, language: InterfaceLanguage = 'en'): ImageGuideWords {
  if (language === 'en') {
    const best = guide.recommended ? guide.summary.find(line => line.startsWith('Best: ')) : undefined;
    return { ...(best ? { best } : {}), rest: guide.summary.filter(line => line !== best) };
  }
  const best = bestLine(guide, t);
  const rest = guide.uses.map(use => useLine(use, t, language));
  if (guide.summary.includes(MISSING_PLACEHOLDER)) rest.push(t('content.fields.image_guide.missing.placeholder'));
  else if (guide.summary.includes(MISSING_TEXT_ONLY)) rest.push(t('content.fields.image_guide.missing.text_only'));
  return { ...(best ? { best } : {}), rest };
}

/** Every line as shared code orders them (uses, the best picture, a missing image), said from the words of `t`: what the test compares with `summary`. */
export function imageGuideLines(guide: ImageGuide, t: ContentT = englishContent, language: InterfaceLanguage = 'en'): string[] {
  const best = bestLine(guide, t);
  const lines = guide.uses.map(use => useLine(use, t, language));
  if (best) lines.push(best);
  if (guide.summary.includes(MISSING_PLACEHOLDER)) lines.push(t('content.fields.image_guide.missing.placeholder'));
  else if (guide.summary.includes(MISSING_TEXT_ONLY)) lines.push(t('content.fields.image_guide.missing.text_only'));
  return lines;
}
