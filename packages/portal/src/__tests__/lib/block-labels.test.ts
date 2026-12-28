// The editor's words for the built-in block types: the English catalog is the
// definitions' own text, every language has all of it, and the same text reads
// the same in every block.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CORE_BLOCK_TYPES, INTERFACE_LANGUAGES, INTERFACE_TERMS, builtInBlockLabelEntries, catalogIssues, type BlockType } from '@typeroll/shared';
import english from '../../i18n/catalogs/en/blocks.json' with { type: 'json' };
import { PORTAL_CATALOGS } from '../../i18n';
import { blockLabels } from '../../i18n/block-labels';
import { blockLabelTableFor } from '../../i18n/block-label-table';

const REGENERATE = 'Add the new texts to every packages/portal/scripts/block-label-translations/<language>.json and run `node packages/portal/scripts/block-label-catalog.mjs`';
const blocksOf = (catalog: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(catalog).filter(([key]) => key.startsWith('blocks.')));
const byId = (id: string) => CORE_BLOCK_TYPES.find(type => type.id === id)!;
const translated = INTERFACE_LANGUAGES.filter(language => language !== 'en');

describe('the blocks catalogs', () => {
  it('hold the English text of every built-in block label, as the definitions have it', () => {
    const fromDefinitions = builtInBlockLabelEntries();
    const missing = Object.keys(fromDefinitions).filter(key => !(key in english));
    const stale = Object.keys(english).filter(key => !(key in fromDefinitions));
    expect({ missing, stale }, REGENERATE).toEqual({ missing: [], stale: [] });
    expect(english, REGENERATE).toEqual(fromDefinitions);
    // The portal reads the blocks catalog as one of its areas, and no other area uses the prefix.
    expect(blocksOf(PORTAL_CATALOGS.en)).toEqual(fromDefinitions);
  });

  it('are complete in every language, with the same placeholders and the shared terms', () => {
    for (const language of translated) {
      expect(catalogIssues(language, blocksOf(PORTAL_CATALOGS[language]), english).slice(0, 20), `${language}: ${REGENERATE}`).toEqual([]);
      expect(Object.values(blocksOf(PORTAL_CATALOGS[language])).filter(value => !value.trim()), language).toEqual([]);
    }
  });

  it('are what the script generates from the tables beside it', () => {
    const table = (file: string) => JSON.parse(fs.readFileSync(fileURLToPath(new URL(`../../../scripts/block-label-translations/${file}`, import.meta.url)), 'utf8')) as Record<string, string>;
    for (const language of translated) {
      const texts = table(`${language}.json`), exceptions = table(`${language}.keys.json`);
      const generated = Object.fromEntries(Object.entries(english).map(([key, text]) => [key, exceptions[key] ?? texts[text]]));
      expect(blocksOf(PORTAL_CATALOGS[language]), `${language}: ${REGENERATE}`).toEqual(generated);
    }
  });

  it('give the same English text the same translation in every block, but for a word that means two things', () => {
    for (const language of translated) {
      const table = blockLabelTableFor(language)!;
      expect(Object.keys(table.keys ?? {}), language).toEqual(['blocks.form/slider.field.step.label']);
      expect(Object.keys(table.texts).length, language).toBe(new Set(Object.values(english)).size);
    }
  });

  it('keep code, addresses and placeholders as they are', () => {
    const untouched = Object.entries(english).filter(([, text]) => /^[<\/{]|^\d[\d:.]*$/.test(text) && !/^<\s|^\/\s/.test(text));
    expect(untouched.length).toBeGreaterThan(3);
    for (const language of translated) {
      for (const [key, text] of untouched) if (/\{\{|\{n+\}|^</.test(text)) expect(PORTAL_CATALOGS[language][key], `${language} ${key}`).toBe(text);
    }
  });
});

describe('blockLabels', () => {
  it('shows a built-in block in Swedish', () => {
    const sv = blockLabels(blockLabelTableFor('sv'));
    const section = sv.type(byId('core/section'));
    expect(section.label).toBe('Sektion');
    const hero = sv.type(byId('core/hero'));
    expect(hero.schema.find(field => field.name === 'heading')!.label).toBe('Rubrik');
    expect(sv.type(byId('core/image')).label).toBe('Bild');
    expect(sv.type(byId('core/button')).label).toBe('Knapp');
    // A help text names the Site as the term list does.
    const help = sv.types(CORE_BLOCK_TYPES).flatMap(type => type.schema.map(field => field.help ?? '')).filter(text => /sajt/i.test(text));
    expect(help.length).toBeGreaterThan(5);
    expect(INTERFACE_TERMS.sv['term.site']).toBe('sajt');
  });

  it('translates nearly every label, and every block name, in every language', () => {
    for (const language of translated) {
      const labels = blockLabels(blockLabelTableFor(language));
      const copies = labels.types(CORE_BLOCK_TYPES);
      const fieldLabels = (types: readonly BlockType[]) => types.flatMap(type => type.schema.map(field => field.label));
      const own = fieldLabels(CORE_BLOCK_TYPES), shown = fieldLabels(copies);
      // Names such as "Instagram", "MP4" or "Hero" are the same in every language; most labels are not.
      expect(shown.filter((label, index) => label !== own[index]).length / own.length, language).toBeGreaterThan(0.85);
    }
  });

  it('gives the definitions themselves without a table, and never changes them', () => {
    const before = JSON.stringify(CORE_BLOCK_TYPES);
    expect(blockLabelTableFor('en')).toBeNull();
    const en = blockLabels(blockLabelTableFor('en'));
    expect(en.type(byId('core/hero'))).toBe(byId('core/hero'));
    expect(en.types(CORE_BLOCK_TYPES).every((type, index) => type === CORE_BLOCK_TYPES[index])).toBe(true);
    expect(blockLabels().field(byId('core/hero'), byId('core/hero').schema[0]!)).toBe(byId('core/hero').schema[0]);
    for (const language of translated) blockLabels(blockLabelTableFor(language)).types(CORE_BLOCK_TYPES);
    expect(JSON.stringify(CORE_BLOCK_TYPES)).toBe(before);
  });

  it('keeps one copy per block type, so an editor registry is stable between renders', () => {
    const table = blockLabelTableFor('de');
    expect(blockLabels(table)).toBe(blockLabels(table));
    expect(blockLabels(table).type(byId('core/hero'))).toBe(blockLabels(table).type(byId('core/hero')));
    expect(blockLabels(table).type(null)).toBeNull();
  });

  it('never translates a block type the Site defined', () => {
    const own = { ...byId('core/hero'), id: 'promo', name: 'promo', origin: 'user' } as BlockType;
    for (const language of translated) expect(blockLabels(blockLabelTableFor(language)).type(own)).toBe(own);
  });

  it('changes nothing a page is rendered from', () => {
    const fr = blockLabels(blockLabelTableFor('fr'));
    for (const type of CORE_BLOCK_TYPES) {
      const copy = fr.type(type);
      expect(copy.template, type.id).toBe(type.template);
      expect(copy.styles, type.id).toBe(type.styles);
      expect(copy.render_versions, type.id).toBe(type.render_versions);
      expect(copy.schema.map(field => [field.name, field.type, field.default, field.options]), type.id).toEqual(type.schema.map(field => [field.name, field.type, field.default, field.options]));
    }
  });
});
