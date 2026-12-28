// The editor's copy of a built-in block type in another language: only the
// words an editor shows differ, and the definition itself never changes.
import { describe, expect, it } from 'vitest';
import {
  CORE_BLOCK_TYPES, blockLabelKeys, blockLabelTable, blockTypeLabelEntries, builtInBlockLabelEntries, isBuiltInBlockType,
  localizeBlockField, localizeBlockType, type BlockType, type FieldDefinition,
} from '../index';

const byId = (id: string) => CORE_BLOCK_TYPES.find(type => type.id === id)!;
const upper = (entries: Record<string, string>) => Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, `«${value}»`]));

/** A block type without the texts an editor shows: what must be the same in every language. */
function withoutEditorTexts(type: BlockType): unknown {
  const fields = (list: readonly FieldDefinition[] | undefined): unknown => list?.map(({ label: _l, help: _h, placeholder: _p, option_labels: _o, fields: sub, ...rest }) => ({ ...rest, fields: fields(sub) }));
  const { label: _label, description: _description, slot_labels: _slots, parts, schema, ...rest } = type;
  return { ...rest, parts: parts?.map(({ label: _partLabel, ...part }) => part), schema: fields(schema) };
}

describe('built-in block label entries', () => {
  it('name every label, help, placeholder and option label of every built-in block type', () => {
    const entries = builtInBlockLabelEntries();
    const walk = (typeId: string, fields: readonly FieldDefinition[] | undefined, parent = ''): void => {
      for (const field of fields ?? []) {
        const path = parent ? `${parent}.${field.name}` : field.name;
        if (field.label) expect(entries[blockLabelKeys.fieldLabel(typeId, path)], `${typeId} ${path}`).toBe(field.label);
        if (field.help) expect(entries[blockLabelKeys.fieldHelp(typeId, path)], `${typeId} ${path}`).toBe(field.help);
        if (field.placeholder) expect(entries[blockLabelKeys.fieldPlaceholder(typeId, path)], `${typeId} ${path}`).toBe(field.placeholder);
        field.option_labels?.forEach((label, index) => expect(entries[blockLabelKeys.option(typeId, path, field.options![index]!)], `${typeId} ${path}`).toBe(label));
        walk(typeId, field.fields, path);
      }
    };
    for (const type of CORE_BLOCK_TYPES) {
      expect(isBuiltInBlockType(type), type.id).toBe(true);
      expect(entries[blockLabelKeys.label(type.id)], type.id).toBe(type.label);
      if (type.description) expect(entries[blockLabelKeys.description(type.id)], type.id).toBe(type.description);
      type.slot_labels?.forEach((label, index) => expect(entries[blockLabelKeys.slot(type.id, index)]).toBe(label));
      for (const part of type.parts ?? []) expect(entries[blockLabelKeys.part(type.id, part.name)]).toBe(part.label);
      walk(type.id, type.schema);
    }
    expect(entries['blocks.core/hero.label']).toBe('Hero');
  });

  it('never end in a plural suffix, which the catalog check would read as a plural form', () => {
    expect(Object.keys(builtInBlockLabelEntries()).filter(key => /\.(zero|one|two|few|many|other)$/.test(key))).toEqual([]);
  });
});

describe('a built-in block type in another language', () => {
  const english = builtInBlockLabelEntries();
  const table = blockLabelTable(english, upper(english));

  it('changes the editor texts and nothing else, on a copy', () => {
    const before = JSON.stringify(CORE_BLOCK_TYPES);
    for (const type of CORE_BLOCK_TYPES) {
      const copy = localizeBlockType(type, table);
      expect(copy, type.id).not.toBe(type);
      expect(copy.label, type.id).toBe(`«${type.label}»`);
      expect(withoutEditorTexts(copy), type.id).toEqual(withoutEditorTexts(type));
      expect(blockTypeLabelEntries(copy), type.id).toEqual(upper(blockTypeLabelEntries(type)));
      // What a page is rendered from is the very same.
      expect(copy.template).toBe(type.template);
      expect(copy.styles).toBe(type.styles);
      expect(copy.schema.map(field => field.default)).toEqual(type.schema.map(field => field.default));
    }
    expect(JSON.stringify(CORE_BLOCK_TYPES)).toBe(before);
  });

  it('keeps the definition\'s wording for a text the table lacks', () => {
    const hero = byId('core/hero');
    const copy = localizeBlockType(hero, { texts: { [hero.label]: 'Hjälte' } });
    expect(copy.label).toBe('Hjälte');
    expect(copy.schema.map(field => field.label)).toEqual(hero.schema.map(field => field.label));
    expect(copy.schema.every((field, index) => field === hero.schema[index])).toBe(true);
  });

  it('lets one key differ from the usual translation of its text', () => {
    const slider = byId('form/slider');
    const steps = byId('core/scroll_steps');
    const translated = { ...upper(english), [blockLabelKeys.fieldLabel('form/slider', 'step')]: 'Pas' };
    const own = blockLabelTable(english, translated);
    expect(own.keys).toEqual({ [blockLabelKeys.fieldLabel('form/slider', 'step')]: 'Pas' });
    expect(localizeBlockType(slider, own).schema.find(field => field.name === 'step')!.label).toBe('Pas');
    expect(localizeBlockType(steps, own).parts!.find(part => part.name === 'step')!.label).toBe('«Step»');
  });

  it('leaves a Site\'s own block type alone, also one that reuses a built-in id', () => {
    const custom = { ...byId('core/hero'), id: 'site/hero', origin: 'user' } as BlockType;
    const overriding = { ...byId('core/hero'), origin: 'user' } as BlockType;
    expect(localizeBlockType(custom, table)).toBe(custom);
    expect(localizeBlockType(overriding, table)).toBe(overriding);
    expect(localizeBlockField(custom, custom.schema[0]!, table)).toBe(custom.schema[0]);
    expect(localizeBlockType(byId('core/hero'), null)).toBe(byId('core/hero'));
  });

  it('translates one field by its place in the schema', () => {
    const hero = byId('core/hero');
    const field = hero.schema.find(candidate => candidate.option_labels?.length)!;
    const copy = localizeBlockField(hero, field, table);
    expect(copy.label).toBe(`«${field.label}»`);
    expect(copy.option_labels).toEqual(field.option_labels!.map(label => `«${label}»`));
    expect(copy.options).toBe(field.options);
  });
});
