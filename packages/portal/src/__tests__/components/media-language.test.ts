// @vitest-environment happy-dom
// The media library, its dialogs, the fonts and the styles in the person's
// interface language (catalogs/<language>/media.json). English is what every
// component shows without labels, word for word as before.
import { afterAll, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { INTERFACE_LANGUAGES, INTERFACE_TERMS, catalogIssues, defaultBreakpointWidths, type Media, type SiteStyle } from '@typeroll/shared';
import MediaLibrary from '../../components/MediaLibrary';
import MediaPicker from '../../components/MediaPicker';
import FontLibrary from '../../components/FontLibrary';
import FontPicker from '../../components/FontPicker';
import StyleLibrary, { draftPartErrors } from '../../components/StyleLibrary';
import SiteCssEditor from '../../components/SiteCssEditor';
import { withNodes } from '../../components/use-media-words';
import { describeWeights, roleOptionLabel } from '../../components/font-picker-model';
import { describeInspected, fontApiError, formatFontWeight, uploadProblems } from '../../components/font-library-model';
import { labelsFor, PORTAL_CATALOGS } from '../../i18n';
import { mediaCountLabel, preparationSummary } from '../../lib/media/library-status';
import { englishMediaWords, inSentence, knownText, loadMediaWords, mediaLocale, mediaT, mediaWordsFor } from '../../lib/media/media-words';
import { HEIC_CONVERTED_NOTE } from '../../lib/media/heic-conversion';
import { HEIC_WARNING } from '../../lib/media/image-content';
import { UNREADABLE_PICTURE } from '../../lib/media/readiness';

const read = (path: string) => fs.readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const subset = (language: keyof typeof PORTAL_CATALOGS) => Object.fromEntries(Object.entries(PORTAL_CATALOGS[language]).filter(([key]) => key.startsWith('media.')));
const english = subset('en');
const sv = mediaWordsFor(labelsFor('sv', 'media.'));
const svLabels = labelsFor('sv', 'media.');

/**
 * English texts a Swedish reader must not meet: every one Swedish words differently, without placeholders.
 * The names of colours and CSS keywords are left out: they are single lower-case words ("text", "accent",
 * "block") that Swedish sentences use too. Their own test is below.
 */
const VALUE_NAMES = /^media\.styles\.(?:color|option)\./;
const ENGLISH = Object.entries(english).filter(([key, text]) => !VALUE_NAMES.test(key) && !text.includes('{') && text.length > 3 && PORTAL_CATALOGS.sv[key] !== text).map(([key, text]) => ({ key, text }));
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function englishIn(html: string): string[] {
  const text = html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/(?:href|src|class|srcDoc|srcdoc|style|value|name|id|for)="[^"]*"/g, '');
  return ENGLISH.filter(entry => new RegExp(`(?<![\\p{L}\\p{N}])${escaped(entry.text)}(?![\\p{L}\\p{N}])`, 'u').test(text)).map(entry => `${entry.key}: ${entry.text}`);
}

const file = (id: string, more: Partial<Media> = {}): Media => ({ id, filename: `${id}.jpg`, cdn_url: `https://media.example/${id}.jpg`, content_type: 'image/jpeg', created_at: '2026-11-01T10:00:00.000Z', ...more } as Media);
const styles: SiteStyle[] = [
  { id: 'cta', name: 'CTA', targets: ['button'], base: { background: 'primary', color: 'on_primary' }, on_dark: { color: 'primary' } },
  { id: 'lead', name: 'Lead', targets: ['text'], base: {} },
];
const colors = { primary: '#2563eb', secondary: '#1e293b', background: '#ffffff', text: '#0f172a' };

describe('the media catalog', () => {
  it('has every text in every interface language, with the same placeholders and the shared terms', () => {
    expect(Object.keys(english).length).toBeGreaterThan(600);
    for (const key of Object.keys(english)) expect(key, key).toMatch(/^media\.[a-z0-9_.]+$/);
    for (const language of INTERFACE_LANGUAGES) {
      if (language === 'en') continue;
      expect(catalogIssues(language, subset(language), english), language).toEqual([]);
      expect(Object.keys(subset(language)).sort(), language).toEqual(Object.keys(english).sort());
    }
  });

  it('names things as the term list does', () => {
    for (const language of INTERFACE_LANGUAGES) {
      const terms = INTERFACE_TERMS[language], say = mediaWordsFor(labelsFor(language, 'media.'));
      expect(say('media.delete').toLowerCase(), language).toBe(terms['term.delete'].toLowerCase());
      expect(say('media.cancel').toLowerCase(), language).toBe(terms['term.cancel'].toLowerCase());
      expect(say('media.save').toLowerCase(), language).toBe(terms['term.save'].toLowerCase());
      expect(say('media.delete.step_publish').toLowerCase(), language).toContain(terms['term.site'].toLowerCase());
      expect(say('media.place.settings').toLowerCase(), language).toContain(terms['term.settings'].toLowerCase());
    }
    expect(sv('media.library.heading')).toBe('Mediebibliotek');
  });

  it('keeps the texts of shared code word for word, so they are found and translated', () => {
    expect(english['media.known.heic_warning']).toBe(HEIC_WARNING);
    expect(english['media.known.heic_converted']).toBe(HEIC_CONVERTED_NOTE);
    expect(english['media.known.unreadable_picture']).toBe(UNREADABLE_PICTURE);
    const shared = ['client-upload', 'readiness', 'image-content', 'presentation', 'heic-conversion'].map(name => read(`../../lib/media/${name}.ts`)).join('\n');
    for (const [key, text] of Object.entries(english)) if (key.startsWith('media.known.')) expect(shared, key).toContain(text);
    expect(knownText(HEIC_CONVERTED_NOTE, sv)).toBe('Konverterad från HEIC till JPEG.');
    expect(knownText(HEIC_WARNING, sv)).not.toBe(HEIC_WARNING);
    expect(knownText('Something a server said.', sv)).toBe('Something a server said.');
    expect(knownText(null, sv)).toBeNull();
  });

  it('leaves no English catalog sentence written out in the area’s own source', () => {
    const sources = ['components/MediaLibrary.tsx', 'components/MediaPicker.tsx', 'components/MediaThumb.tsx', 'components/FontLibrary.tsx', 'components/FontPicker.tsx',
      'components/StyleLibrary.tsx', 'components/SiteCssEditor.tsx', 'components/font-library-model.ts', 'lib/media/media-picker-dialog.ts', 'lib/media/media-detail-dialog.ts',
      'lib/media/media-actions.ts', 'lib/media/deleted-files-dialog.ts', 'lib/media/crop-editor.ts', 'lib/media/focal-picker.ts', 'lib/media/library-status.ts',
      'lib/media/library-film-upload.ts', 'lib/media/library-upload.ts'];
    const sentences = Object.entries(english).filter(([key, text]) => !key.startsWith('media.known.') && !text.includes('{') && text.length >= 14 && text.includes(' '));
    for (const path of sources) {
      const source = read(`../../${path}`).replace(/\\'/g, '\'');
      expect(sentences.filter(([, text]) => source.includes(`'${text}'`) || source.includes(`>${text}<`) || source.includes(`"${text}"`)).map(([key]) => key), path).toEqual([]);
    }
  });
});

describe('the media library in Swedish', () => {
  const library = (labels?: typeof svLabels) => renderToStaticMarkup(createElement(MediaLibrary, {
    siteId: 'site-1', initialItems: [file('hero', { demo: true } as Partial<Media>), file('logo')], labels,
  }));

  it('shows its own words in Swedish', () => {
    const html = library(svLabels);
    expect(html).toContain('1 fil följde med');
    expect(html).toContain(sv('media.library.search_placeholder'));
    expect(html).toContain(sv('media.library.deleted_files'));
    expect(englishIn(html)).toEqual([]);
  });

  it('is English without labels, as before', () => {
    const html = library();
    expect(html).toContain('1 file came with a package as demo content. Replace it with your own before the site is published.');
    expect(html).toContain('placeholder="Search by name or description"');
    expect(html).toContain('aria-label="Search the media library"');
  });

  it('counts files and describes the preparation', () => {
    expect(mediaCountLabel(1)).toBe('1 item');
    expect(mediaCountLabel(3)).toBe('3 items');
    expect(mediaCountLabel(3, sv)).toBe('3 objekt');
    const complete = { state: 'complete', total: 2, completed: 2, unreadable_media: ['m1'] } as unknown as Parameters<typeof preparationSummary>[0];
    const said = preparationSummary(complete, sv);
    expect(preparationSummary(complete)?.title).toBe('Images prepared');
    expect(said?.title).toBe(sv('media.preparation.complete.title'));
    expect(said?.title).not.toBe('Images prepared');
    expect(said?.detail).toContain('1 bild');
  });

  it('hands the picker field its words', () => {
    const html = renderToStaticMarkup(createElement(MediaPicker, { value: '', onChange: () => {}, siteId: 'site-1', labels: svLabels }));
    expect(html).toContain(sv('media.picker.choose.image'));
    expect(englishIn(html)).toEqual([]);
    expect(renderToStaticMarkup(createElement(MediaPicker, { value: '', onChange: () => {}, siteId: 'site-1' }))).toContain('Choose image');
  });
});

describe('fonts in Swedish', () => {
  const library = { fonts: [{ id: 'f1', family: 'Brand Sans', weight: 400, style: 'italic', category: 'sans', file: { key: 'k', bytes: 20000, format: 'woff2' }, licence: { confirmed: true } }], roles: { 'Brand Sans': ['heading'] } };
  const fonts = (labels?: typeof svLabels) => renderToStaticMarkup(createElement(FontLibrary, { siteId: 'site-1', canEdit: true, language: 'sv', initial: library as never, labels }));

  it('shows the library in Swedish', () => {
    const html = fonts(svLabels);
    expect(html).toContain('<h1>Typsnitt</h1>');
    expect(html).toContain('Ladda upp ett typsnitt');
    expect(html).toContain('Inställningar → Design → Typografi');
    expect(englishIn(html)).toEqual([]);
  });

  it('is English without labels, as before', () => {
    const html = fonts();
    expect(html).toContain('<h1>Fonts</h1>');
    expect(html).toContain('Upload the site’s own font files here: a licensed brand font, or a family that is not in the catalog. Uploaded fonts are always served from the website itself. Catalog fonts need no upload: choose them in <a href="/app/sites/site-1/settings?section=design">Settings → Design → Typography</a>, where uploaded families also appear.');
    expect(html).toContain('WOFF2, WOFF, TTF or OTF, at most ');
  });

  it('words weights, problems and failures', () => {
    expect(formatFontWeight({ weight: 700, style: 'italic' })).toBe('700 Bold italic');
    expect(formatFontWeight({ weight: 700, style: 'italic' }, sv)).toBe('700 Fet kursiv');
    expect(formatFontWeight({ weight: [100, 900], style: 'normal' })).toBe('100–900 variable');
    expect(formatFontWeight({ weight: [100, 900], style: 'normal' }, sv)).toBe('100–900 variabel');
    expect(uploadProblems({ file: null, family: '', weight: '400', style: 'normal', category: '', licence_confirmed: false, licence_note: '' } as never, sv))
      .toEqual({ file: 'Välj en typsnittsfil.', licence: sv('media.fonts.problem.licence') });
    expect(fontApiError(null, 500, 'Uploading')).toBe('Uploading failed (500).');
    expect(fontApiError(null, 500, 'uploading', englishMediaWords)).toBe('Uploading failed (500).');
    expect(fontApiError(null, 500, 'reading', englishMediaWords)).toBe('Reading the font failed (500).');
    expect(fontApiError(null, 500, 'uploading', sv)).toBe('Uppladdningen misslyckades (500).');
    expect(describeInspected({ family: 'X', weight: 400, italic: true, format: 'ttf' } as never)).toBe('X · weight 400 italic · TTF, converted to WOFF2 when saved');
    expect(describeWeights({ family: 'System', source: 'system', weights: [], italic: false }, sv)).toBe(sv('media.fonts.meta.system'));
    expect(roleOptionLabel('accent', { heading: 'Inter', body: 'Lora' }, 15)).toBe('Accent — same as body');
    expect(roleOptionLabel('accent', { heading: 'Inter', body: 'Lora' }, 15, sv)).toBe('Accent — samma som brödtext');
  });

  it('shows the font picker in Swedish', () => {
    const picker = (labels?: typeof svLabels) => renderToStaticMarkup(createElement(FontPicker, {
      siteId: 'site-1', role: 'heading', label: 'Rubriktypsnitt', name: 'fonts.heading', value: '', onChange: () => {}, fonts: { body: 'Lora' }, labels,
    }));
    expect(picker(svLabels)).toContain('Byt rubriktypsnitt');
    expect(picker(svLabels)).toContain('Standard');
    expect(englishIn(picker(svLabels))).toEqual([]);
    expect(picker()).toContain('Change rubriktypsnitt');
  });
});

describe('styles in Swedish', () => {
  const library = (labels?: typeof svLabels) => renderToStaticMarkup(createElement(StyleLibrary, {
    siteId: 'site-1', initialStyles: styles, colors, breakpoints: defaultBreakpointWidths, renderVersion: 37, baseCss: '', canEdit: true, labels,
  }));

  it('shows the style editor in Swedish', () => {
    const html = library(svLabels);
    expect(html).toContain('På mörka ytor</legend>');
    expect(html).toContain('aria-label="Textfärg på mörkt"');
    expect(html).toContain('Ny stil');
    expect(html).toContain('Knapp på en mörk yta');
    expect(englishIn(html)).toEqual([]);
  });

  it('is English without labels, as before', () => {
    const html = library();
    expect(html).toContain('On dark surfaces</legend>');
    expect(html).toContain('Site-wide: body text, headings and links');
    expect(html).toContain('Values for phones and everything above, unless a larger screen overrides them.');
    expect(html).toContain('Button on a dark surface');
  });

  it('words a part that takes another kind of style', () => {
    const choice = { ref: 'site/teaser.link', blockId: 'site/teaser', blockLabel: 'Teaser', partLabel: 'Links', target: 'link' as const };
    const draft: SiteStyle = { id: 'lead', name: 'Lead', targets: ['text'], base: {}, parts: ['site/teaser.link', 'site/gone.x'] };
    expect(draftPartErrors(draft, styles, [choice] as never, false)).toEqual([
      'Block parts: Teaser · Links takes links styles. Tick Links under “Can be chosen for”, or uncheck the part.',
      'Block parts: site/gone.x is not a block part on this site. Uncheck it.',
    ]);
    expect(draftPartErrors(draft, styles, [choice] as never, false, sv)[0]).toBe('Blockdelar: Teaser · Links tar stilar för länkar. Markera Länkar under ”Kan väljas för”, eller avmarkera delen.');
  });

  it('shows the site CSS editor in Swedish', () => {
    const editor = (labels?: typeof svLabels) => renderToStaticMarkup(createElement(SiteCssEditor, { siteId: 'site-1', initialCss: '', styles, canEdit: false, labels }));
    expect(editor(svLabels)).toContain('Bara administratörer för sajten kan ändra CSS för hela sajten.');
    expect(editor()).toContain('Only site admins can change site-wide CSS.');
  });

  it('has a translator in the three pages and hands the components their labels', () => {
    for (const [page, island] of [['media.astro', 'MediaLibrary'], ['styles.astro', 'StyleLibrary'], ['styles.astro', 'SiteCssEditor'], ['fonts/index.astro', 'FontLibrary']] as const) {
      const source = read(`../../pages/app/sites/[siteId]/${page}`);
      expect(source, page).toMatch(/labelsFor\((?:language|interfaceLanguage), 'media\.'[,)]/);
      expect(source, page).toMatch(new RegExp(`<${island} [^>]*labels=`));
    }
  });
});

describe('the dialogs’ words', () => {
  afterAll(() => { document.documentElement.lang = ''; });

  it('puts elements into a sentence and lowers a label inside one, except in German', () => {
    expect(withNodes('Use {selector} here.', { selector: 'X' })).toEqual(['Use ', 'X', ' here.']);
    expect(inSentence('Rubriker', sv)).toBe('rubriker');
    expect(inSentence('Überschriften', mediaWordsFor(labelsFor('de', 'media.')))).toBe('Überschriften');
  });

  it('are English until the page’s language is known, then that language', async () => {
    expect(mediaT('media.close')).toBe('Close');
    expect(mediaLocale()).toBeUndefined();
    expect(await loadMediaWords()).toBeNull();
    document.documentElement.lang = 'sv';
    const loaded = await loadMediaWords();
    expect(loaded?.language).toBe('sv');
    expect(mediaT('media.close')).toBe('Stäng');
    expect(mediaT('media.deleted.still_used', { count: 2 })).toBe('används fortfarande på 2 ställen');
    expect(mediaT('media.delete.title', { name: 'hero.jpg' })).toBe('Radera hero.jpg');
    expect(mediaLocale()).toBe('sv');
  });
});
