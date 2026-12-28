// The built-in block types as an editor shows them in the person's interface
// language: block name and description, field labels, help, placeholders,
// option labels, slot and part names. Client-safe: no catalogs are imported.
//
// A page reads the person's table on the server and hands it to the editor:
//
//   blockLabels={blockLabelTableFor(Astro.locals.interfaceLanguage)}     (./block-label-table)
//
// and the editor reads every block type through it:
//
//   const labelled = blockLabels(props.blockLabels);
//   for (const type of labelled.types(CORE_BLOCK_TYPES)) registry.set(type.id, type);
//
// Without a table (English, or a caller that passes none) every type and
// field comes back as it is, the same object. A Site's own block types are
// never translated: they come back as they are in every language.
//
// The copies are for showing only. Anything that is saved, sent to the API or
// rendered must be built from the definitions themselves (CORE_BLOCK_TYPES).
import { localizeBlockField, localizeBlockType, type BlockLabelTable, type BlockType, type FieldDefinition } from '@typeroll/shared';

export type { BlockLabelTable };

export interface BlockLabels {
  /** A block type with its editor texts in the person's language. */
  type<T extends BlockType>(type: T): T;
  type<T extends BlockType>(type: T | null | undefined): T | null | undefined;
  /** The same for a list, e.g. `types(CORE_BLOCK_TYPES)`. */
  types<T extends BlockType>(types: readonly T[]): T[];
  /** One field of a block type; `path` is its place in the schema ("items.title"), by default its own name. */
  field(type: Pick<BlockType, 'id' | 'origin'> | null | undefined, field: FieldDefinition, path?: string): FieldDefinition;
  /**
   * A text of another built-in definition (a block type starter's field
   * label) as the built-in block types word it; a text they do not have comes
   * back as it is. Never for a Site's own words.
   */
  text(english: string): string;
  /** Fields of another built-in definition, their labels, help, placeholders and option labels through `text` (or the given wording). */
  fields(fields: readonly FieldDefinition[], text?: (english: string) => string): FieldDefinition[];
}

const UNCHANGED: BlockLabels = {
  type: <T extends BlockType>(type: T | null | undefined) => type as T,
  types: <T extends BlockType>(types: readonly T[]) => [...types],
  field: (_type, field) => field,
  text: english => english,
  fields: (fields, text) => (text ? definitionFields(fields, text) : [...fields]),
};
const helpers = new WeakMap<BlockLabelTable, BlockLabels>();

function definitionFields(fields: readonly FieldDefinition[], text: (english: string) => string): FieldDefinition[] {
  return fields.map(field => ({
    ...field,
    label: text(field.label),
    ...(field.help ? { help: text(field.help) } : {}),
    ...(field.placeholder ? { placeholder: text(field.placeholder) } : {}),
    ...(field.option_labels ? { option_labels: field.option_labels.map(label => text(label)) } : {}),
    ...(field.fields ? { fields: definitionFields(field.fields, text) } : {}),
  }));
}

/** The block labels of a language's table (`blockLabelTableFor(language)`); none gives the definitions' own English. */
export function blockLabels(table?: BlockLabelTable | null): BlockLabels {
  if (!table) return UNCHANGED;
  const known = helpers.get(table);
  if (known) return known;
  // One copy per definition, so a type keeps its identity between renders.
  const copies = new WeakMap<BlockType, BlockType>();
  const one = <T extends BlockType>(type: T | null | undefined): T | null | undefined => {
    if (!type) return type;
    let copy = copies.get(type);
    if (!copy) { copy = localizeBlockType(type, table); copies.set(type, copy); }
    return copy as T;
  };
  const made: BlockLabels = {
    type: one as BlockLabels['type'],
    types: types => types.map(type => one(type)!),
    field: (type, field, path) => localizeBlockField(type, field, table, path),
    text: english => (Object.hasOwn(table.texts, english) ? table.texts[english]! : english),
    fields: (fields, text) => definitionFields(fields, text ?? made.text),
  };
  helpers.set(table, made);
  return made;
}
