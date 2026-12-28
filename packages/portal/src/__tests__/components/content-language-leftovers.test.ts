// What a browser walk through the portal still found in English: texts that
// code composes (a refused upload, an image field's guide, a validator's
// warning) and names that come from built-in definitions (the Page type,
// Typeroll's own collection entries, colours, breakpoints, a block's parts).
// Each is said from the catalog in the person's language, and English reads
// word for word as before.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  CORE_BLOCK_TYPES, INTERFACE_LANGUAGES, builtinCollectionEntries, imageGuide, unsupportedUploadReason,
  type BlockType, type InterfaceLanguage,
} from '@typeroll/shared';
import { contentTranslator, englishContent } from '../../components/content-i18n';
import { imageGuideLines, imageGuideWords } from '../../components/image-guide-words';
import { shownEntry, type CollectionEntryView } from '../../components/collection-model';
import { breakpointName, colorTokenName, humanizeOptionValue } from '../../components/FieldInput';
import { blockPartChoices, colorName, colorValue, optionName } from '../../components/StyleLibrary';
import { contentTypeLabel } from '../../lib/content-type-words';
import { blockLabelTableFor } from '../../i18n/block-label-table';
import { blockLabels } from '../../i18n/block-labels';
import { damagedMessage, imageContentProblem } from '../../lib/media/image-content';
import { englishMediaWords, knownText, mediaWordsFor } from '../../lib/media/media-words';
import { knownMessages } from '../../i18n/message-patterns';
import { PORTAL_CATALOGS, labelsFor } from '../../i18n';

const read = (path: string) => fs.readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const others = INTERFACE_LANGUAGES.filter(language => language !== 'en');
const content = (language: InterfaceLanguage) => contentTranslator(labelsFor(language, 'content.'));
const media = (language: InterfaceLanguage) => mediaWordsFor(labelsFor(language, 'media.'));
const sv = content('sv');
const svMedia = media('sv');

describe('a refused upload', () => {
  const notAPicture = imageContentProblem('image/jpeg', 'broken.jpg', new Uint8Array(64))!.message;
  const refusals = [
    notAPicture,
    imageContentProblem('image/jpeg', '', new Uint8Array(64))!.message,
    damagedMessage('team.png', 'cut_off'),
    damagedMessage('', 'checksum'),
    unsupportedUploadReason('application/x-msdownload', 'setup.exe')!,
    unsupportedUploadReason('video/quicktime', 'clip.mov')!,
    unsupportedUploadReason('video/x-msvideo', 'clip.avi')!,
    unsupportedUploadReason('audio/x-wav', 'sound.wav')!,
    unsupportedUploadReason('application/vnd.ms-word.document.macroEnabled.12', 'letter.docm')!,
    'Finalizing the upload failed (HTTP 502). The file was not added to the Media library. Resolve this problem, then upload it again.',
    `${notAPicture} The file was not added.`,
  ];

  it('is said in every language, with the file name kept', () => {
    for (const language of others) {
      const t = media(language);
      for (const refusal of refusals) expect(knownText(refusal, t), `${language}: ${refusal}`).not.toBe(refusal);
      expect(knownText(notAPicture, t)).toContain('broken.jpg');
      expect(knownText(notAPicture, t)).toContain('image/jpeg');
    }
    const said = knownText(notAPicture, svMedia)!;
    expect(said).not.toMatch(/is not a picture|Browsers would|Open the original/);
    expect(knownText(refusals[9]!, svMedia)).toContain('502');
    expect(knownText(refusals[9]!, svMedia)).not.toMatch(/Finalizing|Resolve this problem/);
    // A reason inside a sentence is said too, not carried over in English.
    expect(knownText(refusals[2]!, svMedia)).not.toMatch(/the file ends before/);
    expect(knownText(refusals[10]!, svMedia)).not.toMatch(/is not a picture|was not added/);
  });

  it('reads in English as it was written', () => {
    for (const refusal of refusals) {
      expect(knownText(refusal, englishMediaWords)).toBe(refusal);
      expect(knownText(refusal)).toBe(refusal);
    }
    expect(knownText('Something nobody has words for.', svMedia)).toBe('Something nobody has words for.');
  });

  it('is what the picker dialog shows', () => {
    expect(read('../../lib/media/media-picker-dialog.ts')).toContain('problemBox.textContent = knownText(problem)');
  });
});

describe('the guide under an image field', () => {
  const sizes = {
    whole: [{ from_px: 0, shown: 'whole' as const }],
    capped: [{ from_px: 0, shown: 'whole' as const, max_height_px: 420 }],
    wide: [{ from_px: 0, shown: 'cropped' as const, ratio: '16:9' }],
    steps: [{ from_px: 0, shown: 'cropped' as const, ratio: '1:1', per_row: 1 }, { from_px: 640, shown: 'cropped' as const, ratio: '4:3', per_row: 2 }, { from_px: 1024, shown: 'cropped' as const, ratio: '16:9', per_row: 3 }],
    late: [{ from_px: 0, shown: 'whole' as const, per_row: 2 }, { from_px: 900, shown: 'cropped' as const, max_height_px: 300, per_row: 2 }],
    fill: [{ from_px: 0, shown: 'cropped' as const }],
    custom: [{ from_px: 0, shown: 'custom' as const }],
    tall: [{ from_px: 0, shown: 'cropped' as const, ratio: '3:4' }],
    square: [{ from_px: 0, shown: 'cropped' as const, ratio: '1:1' }],
  };
  const page = (name: string) => ({ kind: 'page' as const, id: name.toLowerCase(), name });
  const guides = [
    imageGuide([{ kind: 'page', places: [], sizes: sizes.whole }], 800),
    imageGuide([{ kind: 'page', places: [], sizes: sizes.capped }], 800),
    imageGuide([{ kind: 'page', places: [], sizes: sizes.whole }, { kind: 'list', places: [page('Start')], sizes: sizes.wide, focal: { x: 50, y: 30 }, missing: 'omit' }], 800),
    imageGuide([{ kind: 'list', places: [page('Start'), page('News'), { kind: 'template', id: 'article', name: 'Article' }], sizes: sizes.steps, focal: { x: 20, y: 80 }, missing: 'placeholder' }], 600),
    imageGuide([{ kind: 'list', places: [page('A'), page('B'), page('C'), page('D'), page('E')], sizes: sizes.late, missing: 'omit' }], 600),
    imageGuide([{ kind: 'block', places: [], sizes: sizes.square, focal: { x: 50, y: 20 } }], 800),
    imageGuide([{ kind: 'block', places: [], sizes: sizes.tall, focal: { x: 50, y: 50 } }], 400),
    imageGuide([{ kind: 'block', places: [], sizes: sizes.fill, focal: { x: 80, y: 50 } }], 1200),
    imageGuide([{ kind: 'block', places: [], sizes: sizes.custom }], 800),
    imageGuide([{ kind: 'page', places: [], sizes: sizes.wide }, { kind: 'list', places: [page('Start')], sizes: sizes.tall, focal: { x: 10, y: 10 }, missing: 'omit' }], 800),
  ] satisfies ReturnType<typeof imageGuide>[];

  it('says in English what the shared guide says, line for line', () => {
    // The other languages are said from the same lines: a kind of line shared code adds must be added to the catalog too.
    for (const guide of guides) expect(imageGuideLines(guide)).toEqual(guide.summary);
  });

  it('keeps the guide\'s own English for an English reader', () => {
    for (const guide of guides) {
      const words = imageGuideWords(guide);
      expect([...(words.best ? [words.best] : []), ...words.rest].sort()).toEqual([...guide.summary].sort());
    }
  });

  it('is said in every other language', () => {
    for (const language of others) {
      for (const guide of guides) {
        const words = imageGuideWords(guide, content(language), language);
        const lines = [...(words.best ? [words.best] : []), ...words.rest];
        expect(lines).toHaveLength(guide.summary.length);
        for (const line of lines) {
          expect(guide.summary, `${language}: ${line}`).not.toContain(line);
          expect(line, language).not.toMatch(/[{}]/);
        }
      }
    }
    const swedish = imageGuideWords(guides[2]!, sv, 'sv');
    expect(swedish.best).not.toMatch(/Best|picture|at least/);
    expect(swedish.best).toContain('16:9');
    expect(swedish.best).toContain('1600');
    expect(swedish.rest.join(' ')).toContain('Start');
    expect(swedish.rest.join(' ')).not.toMatch(/The whole image|In lists|cropped|focal point/);
  });
});

describe('names that come from built-in definitions', () => {
  it('names the built-in Page type in the person\'s language and leaves a site\'s own names alone', () => {
    expect(contentTypeLabel('page', 'Page', 'singular', sv)).toBe('Sida');
    expect(contentTypeLabel('page', 'Pages', 'plural', sv)).toBe('Sidor');
    expect(contentTypeLabel(null, 'Pages', 'plural', sv)).toBe('Sidor');
    expect(contentTypeLabel('page', 'Landing pages', 'plural', sv)).toBe('Landing pages');
    expect(contentTypeLabel('product', 'Page', 'singular', sv)).toBe('Page');
    expect(contentTypeLabel('page', 'Page', 'singular', englishContent)).toBe('Page');
    expect(contentTypeLabel('page', 'Pages', 'plural', englishContent)).toBe('Pages');
    // French writes it as English does.
    for (const language of others) expect(contentTypeLabel('page', 'Pages', 'plural', content(language)) === 'Pages', language).toBe(language === 'fr');
  });

  it('shows Typeroll\'s own collection entries in the person\'s language', () => {
    const builtin = builtinCollectionEntries() as unknown as CollectionEntryView[];
    expect(builtin.length).toBeGreaterThan(10);
    for (const entry of builtin) {
      expect(shownEntry(entry), entry.id).toEqual(entry);
      expect(shownEntry(entry, englishContent), entry.id).toEqual(entry);
      for (const language of others) {
        const shown = shownEntry(entry, content(language));
        // Every built-in entry has words: a new one without them fails here.
        expect(shown.name === entry.name && PORTAL_CATALOGS[language]['content.collection.builtin.category.block_types'] !== undefined && shown.description === entry.description, `${language}: ${entry.id}`).toBe(false);
        if (entry.category) expect(typeof shown.category, `${language}: ${entry.id}`).toBe('string');
        expect(shown.id).toBe(entry.id);
        expect(shown.source).toBe(entry.source);
      }
    }
    for (const entry of builtin) {
      const shown = shownEntry(entry, sv);
      expect(shown.name, entry.id).not.toBe(entry.name);
      if (entry.description) expect(shown.description, entry.id).not.toBe(entry.description);
      if (entry.category) expect(shown.category, entry.id).not.toBe(entry.category);
    }
  });

  it('leaves an organization\'s, a package\'s and a renamed entry as they are', () => {
    const own = { id: 'typeroll-feature-page', name: 'Feature page', category: 'Page layouts', description: 'Ours', source: { type: 'site', site_id: 's' } } as unknown as CollectionEntryView;
    expect(shownEntry(own, sv)).toBe(own);
    const changed = { id: 'typeroll-feature-page', name: 'Feature page, new', description: 'New text', source: { type: 'builtin', publisher: 'Typeroll' } } as unknown as CollectionEntryView;
    expect(shownEntry(changed, sv).name).toBe('Feature page, new');
    expect(shownEntry(changed, sv).description).toBe('New text');
  });

  it('names colours, options and breakpoints', () => {
    expect(colorTokenName('on_primary', sv)).toBe('Text på primär');
    expect(colorTokenName('on_primary', englishContent)).toBe('on primary');
    expect(colorTokenName('brand_blue', sv)).toBe('brand blue');
    for (const value of ['tight', 'snug', 'loose']) {
      expect(humanizeOptionValue(value, '', sv), value).not.toBe(humanizeOptionValue(value));
      for (const language of others) expect(humanizeOptionValue(value, '', content(language)), `${language}: ${value}`).not.toBe(humanizeOptionValue(value));
    }
    expect(humanizeOptionValue('snug')).toBe('Snug');
    expect(breakpointName('laptop', englishContent, 'en')).toBe('laptop');
    expect(breakpointName('laptop', sv, 'sv')).toBe('Bärbar dator');
    expect(breakpointName('mobile', sv, 'sv')).toBe('Mobil');
    for (const language of others) expect(breakpointName('tablet', content(language), language), language).not.toMatch(/[()]/);
  });

  it('names a style\'s colours and keywords', () => {
    expect(colorName('surface_hover', englishMediaWords)).toBe('surface hover');
    expect(colorName('primary', svMedia)).toBe('Primär');
    expect(colorName('my_own', svMedia)).toBe('my own');
    // Inside "Inherits (…)" English keeps the token as written; a hex colour reads as it is.
    expect(colorValue('on_primary', englishMediaWords)).toBe('on_primary');
    expect(colorValue('on_primary', svMedia)).toBe(colorName('on_primary', svMedia));
    expect(colorValue('#2563eb', svMedia)).toBe('#2563eb');
    for (const value of ['none', 'uppercase', 'center', 'underline', 'dashed', 'all', 'block', 'inline']) {
      expect(optionName(value, englishMediaWords), value).toBe(value);
      expect(optionName(value, svMedia), value).not.toBe(value);
    }
    expect(optionName('700', svMedia)).toBe('700');
  });

  it('lists the block parts a style can be given with the blocks\' translated names', () => {
    const registry = new Map<string, BlockType>(CORE_BLOCK_TYPES.map(type => [type.id, type]));
    const english = blockPartChoices(registry);
    const words = blockLabels(blockLabelTableFor('sv'));
    const swedish = blockPartChoices(new Map([...registry].map(([id, type]) => [id, words.type(type)])), 'sv');
    expect(swedish.map(choice => choice.ref).sort()).toEqual(english.map(choice => choice.ref).sort());
    const differs = swedish.filter(choice => { const same = english.find(other => other.ref === choice.ref)!; return same.blockLabel !== choice.blockLabel || same.partLabel !== choice.partLabel; });
    expect(differs.length).toBeGreaterThan(english.length / 2);
    const source = read('../../pages/app/sites/[siteId]/styles.astro');
    expect(source).toContain('blockLabelTableFor(');
    expect(source).toMatch(/blockPartChoices\(new Map\(/);
  });

  it('says the block type validator\'s warning about an icon in a link', () => {
    const say = knownMessages({ 'content.block_types.problem.icon_in_link': englishContent('content.block_types.problem.icon_in_link') } as const);
    const english = 'This site renders with render version 1, where an icon always sits in a link of its own, so an icon inside this linked container nests links and breaks the container\'s link. Upgrade the site to render version 4 or later, or move the icon out of the linked container.';
    // The words are the shared validator's own.
    expect(read('../../../../shared/src/block-type-definition.ts')).toContain(englishContent('content.block_types.problem.icon_in_link').split('{version}')[1]!.split('. ')[0]!);
    expect(say(english, englishContent)).toBe(english);
    for (const language of others) {
      const said = say(english, content(language));
      expect(said, language).not.toBe(english);
      expect(said, language).toContain('1');
      expect(said, language).toContain('4');
    }
    expect(say('Another warning.', sv)).toBe('Another warning.');
  });
});

describe('the screens that use them', () => {
  it('hand the words to the lists and the tooltips', () => {
    const pages = read('../../pages/app/sites/[siteId]/pages/index.astro');
    expect(pages).toContain('localizedVisibility(page.visibility, i18n.language).message');
    expect(pages).toContain('contentTypeLabel(');
    expect(read('../../components/OrganizationCollection.tsx')).toContain('shownEntry(');
    expect(read('../../components/CollectionLibrarySection.tsx')).toContain('shownEntry(');
    expect(read('../../components/ImageGuideNote.tsx')).toContain('imageGuideWords(');
  });

  it('names the breakpoint a device button stands for', () => {
    expect(PORTAL_CATALOGS.en['content.editor.device.title']).toBe('{label} — {bp} starts at {width}px');
    for (const language of others) expect(PORTAL_CATALOGS[language]['content.editor.device.title'], language).toMatch(/[”„«‘]\s?\{bp\}/);
  });
});
