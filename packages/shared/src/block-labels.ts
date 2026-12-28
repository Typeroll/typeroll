/**
 * The editor's words for the built-in block types, in the person's interface
 * language: the block's name and description, each field's label, help,
 * placeholder and option labels, and the names of its slots and parts.
 *
 * The definitions keep their English text. The API, MCP and the renderer read
 * them as they are; an editor asks for a copy in the person's language
 * (`localizeBlockType`, with the language's `blockLabelTable`). Only that editor chrome is in the copy: defaults,
 * templates and everything else a page is rendered from are the same objects.
 *
 * A block type a Site defined is never translated: its text is the Site's own.
 *
 * The English catalog is generated from the definitions
 * (`packages/portal/scripts/block-label-catalog.mjs`), so a label is keyed by
 * where it is, not by its wording:
 *
 *   blocks.<type id>.label                               core/hero → "Hero"
 *   blocks.<type id>.description
 *   blocks.<type id>.slot.<index>.label
 *   blocks.<type id>.part.<part name>.label
 *   blocks.<type id>.field.<field path>.label            sub-fields joined by "."
 *   blocks.<type id>.field.<field path>.help
 *   blocks.<type id>.field.<field path>.placeholder
 *   blocks.<type id>.field.<field path>.option.<stored value>.label
 */
import { CORE_BLOCK_TYPES } from './core-blocks.js';
import type { BlockType, FieldDefinition } from './types.js';

export const BLOCK_LABEL_PREFIX = 'blocks.';

/**
 * A language's block labels as an editor needs them: each distinct English
 * text with its translation, plus the few keys whose translation differs from
 * the usual one of their text (a word that means two things). It is derived
 * from the catalogs (`blockLabelTable`) and much smaller than them.
 */
export interface BlockLabelTable {
  texts: Readonly<Record<string, string>>;
  keys?: Readonly<Record<string, string>>;
}

const text = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const typeKey = (typeId: string) => `${BLOCK_LABEL_PREFIX}${typeId}`;
const fieldKey = (typeId: string, path: string) => `${typeKey(typeId)}.field.${path}`;

/** Catalog keys of a block type's own texts. */
export const blockLabelKeys = {
  label: (typeId: string) => `${typeKey(typeId)}.label`,
  description: (typeId: string) => `${typeKey(typeId)}.description`,
  slot: (typeId: string, index: number) => `${typeKey(typeId)}.slot.${index}.label`,
  part: (typeId: string, partName: string) => `${typeKey(typeId)}.part.${partName}.label`,
  fieldLabel: (typeId: string, path: string) => `${fieldKey(typeId, path)}.label`,
  fieldHelp: (typeId: string, path: string) => `${fieldKey(typeId, path)}.help`,
  fieldPlaceholder: (typeId: string, path: string) => `${fieldKey(typeId, path)}.placeholder`,
  option: (typeId: string, path: string, value: string) => `${fieldKey(typeId, path)}.option.${value}.label`,
} as const;

function fieldEntries(typeId: string, fields: readonly FieldDefinition[] | undefined, parent: string, into: Array<[string, string]>): void {
  for (const field of fields ?? []) {
    const path = parent ? `${parent}.${field.name}` : field.name;
    if (text(field.label)) into.push([blockLabelKeys.fieldLabel(typeId, path), field.label]);
    if (text(field.help)) into.push([blockLabelKeys.fieldHelp(typeId, path), field.help]);
    if (text(field.placeholder)) into.push([blockLabelKeys.fieldPlaceholder(typeId, path), field.placeholder]);
    (field.option_labels ?? []).forEach((label, index) => {
      const value = field.options?.[index];
      if (typeof value === 'string' && text(label)) into.push([blockLabelKeys.option(typeId, path, value), label]);
    });
    fieldEntries(typeId, field.fields, path, into);
  }
}

/** Every editor text of one block type, by catalog key, in the definition's own (English) wording. */
export function blockTypeLabelEntries(type: BlockType): Record<string, string> {
  const entries: Array<[string, string]> = [];
  if (text(type.label)) entries.push([blockLabelKeys.label(type.id), type.label]);
  if (text(type.description)) entries.push([blockLabelKeys.description(type.id), type.description]);
  (type.slot_labels ?? []).forEach((label, index) => { if (text(label)) entries.push([blockLabelKeys.slot(type.id, index), label]); });
  for (const part of type.parts ?? []) if (text(part.label)) entries.push([blockLabelKeys.part(type.id, part.name), part.label]);
  fieldEntries(type.id, type.schema, '', entries);
  const result: Record<string, string> = {};
  for (const [key, value] of entries) {
    if (key in result && result[key] !== value) throw new Error(`Block label key "${key}" names two different texts`);
    result[key] = value;
  }
  return result;
}

/** The English catalog of the built-in block types: what `catalogs/en/blocks.json` must hold. */
export function builtInBlockLabelEntries(types: readonly BlockType[] = CORE_BLOCK_TYPES): Record<string, string> {
  const result: Record<string, string> = {};
  for (const type of types) {
    for (const [key, value] of Object.entries(blockTypeLabelEntries(type))) {
      if (key in result && result[key] !== value) throw new Error(`Block label key "${key}" names two different texts`);
      result[key] = value;
    }
  }
  return result;
}

const BUILT_IN_IDS: ReadonlySet<string> = new Set(CORE_BLOCK_TYPES.map(type => type.id));

/** Whether a block type is one of the built-in ones, as shipped. A Site's own type, also one that reuses a built-in id, is not. */
export function isBuiltInBlockType(type: Pick<BlockType, 'id' | 'origin'> | null | undefined): boolean {
  return !!type && type.origin === 'core' && BUILT_IN_IDS.has(type.id);
}

/** The table of a language from its `blocks.` catalog and the English one. */
export function blockLabelTable(english: Readonly<Record<string, string>>, translated: Readonly<Record<string, string>>): BlockLabelTable {
  const counts = new Map<string, Map<string, number>>();
  const pairs: Array<[key: string, source: string, translation: string]> = [];
  for (const [key, source] of Object.entries(english)) {
    const translation = translated[key];
    if (!key.startsWith(BLOCK_LABEL_PREFIX) || typeof translation !== 'string') continue;
    pairs.push([key, source, translation]);
    const seen = counts.get(source) ?? new Map<string, number>();
    seen.set(translation, (seen.get(translation) ?? 0) + 1);
    counts.set(source, seen);
  }
  const texts: Record<string, string> = {};
  for (const [source, seen] of counts) texts[source] = [...seen].sort((a, b) => b[1] - a[1])[0][0];
  const keys: Record<string, string> = {};
  for (const [key, source, translation] of pairs) if (texts[source] !== translation) keys[key] = translation;
  return Object.keys(keys).length ? { texts, keys } : { texts };
}

const lookup = (table: BlockLabelTable, key: string, own: string | undefined): string | undefined =>
  own === undefined ? undefined : table.keys?.[key] ?? (Object.hasOwn(table.texts, own) ? table.texts[own] : undefined);

function localizeFields(typeId: string, fields: readonly FieldDefinition[], parent: string, table: BlockLabelTable): FieldDefinition[] {
  return fields.map(field => localizeFieldAt(typeId, field, parent ? `${parent}.${field.name}` : field.name, table));
}

function localizeFieldAt(typeId: string, field: FieldDefinition, path: string, table: BlockLabelTable): FieldDefinition {
  const label = lookup(table, blockLabelKeys.fieldLabel(typeId, path), field.label);
  const help = lookup(table, blockLabelKeys.fieldHelp(typeId, path), field.help);
  const placeholder = lookup(table, blockLabelKeys.fieldPlaceholder(typeId, path), field.placeholder);
  const optionLabels = field.option_labels?.map((own, index) => {
    const value = field.options?.[index];
    return (typeof value === 'string' ? lookup(table, blockLabelKeys.option(typeId, path, value), own) : undefined) ?? own;
  });
  const fields = field.fields ? localizeFields(typeId, field.fields, path, table) : undefined;
  const changed = (label !== undefined && label !== field.label) || (help !== undefined && help !== field.help)
    || (placeholder !== undefined && placeholder !== field.placeholder)
    || (optionLabels && optionLabels.some((value, index) => value !== field.option_labels![index]))
    || (fields && fields.some((value, index) => value !== field.fields![index]));
  if (!changed) return field;
  return {
    ...field,
    ...(label !== undefined ? { label } : {}),
    ...(help !== undefined ? { help } : {}),
    ...(placeholder !== undefined ? { placeholder } : {}),
    ...(optionLabels ? { option_labels: optionLabels } : {}),
    ...(fields ? { fields } : {}),
  };
}

/**
 * One field of a built-in block type with its label, help, placeholder and
 * option labels in the table's language. `path` is the field's place in the
 * schema (sub-fields joined by "."), which defaults to its own name.
 */
export function localizeBlockField(type: Pick<BlockType, 'id' | 'origin'> | null | undefined, field: FieldDefinition, table: BlockLabelTable | null | undefined, path: string = field.name): FieldDefinition {
  if (!table || !type || !isBuiltInBlockType(type)) return field;
  return localizeFieldAt(type.id, field, path, table);
}

/**
 * A built-in block type as the editor shows it in the table's language. A
 * text the table lacks keeps the definition's wording, and a type that is not
 * built in comes back untouched. The definition itself is never changed, and
 * the copy differs from it only in `label`, `description`, `slot_labels`,
 * `parts[].label` and each field's `label`, `help`, `placeholder` and
 * `option_labels`.
 */
export function localizeBlockType<T extends BlockType>(type: T, table: BlockLabelTable | null | undefined): T {
  if (!table || !isBuiltInBlockType(type)) return type;
  const label = lookup(table, blockLabelKeys.label(type.id), type.label);
  const description = lookup(table, blockLabelKeys.description(type.id), type.description);
  return {
    ...type,
    ...(label !== undefined ? { label } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(type.slot_labels ? { slot_labels: type.slot_labels.map((own, index) => lookup(table, blockLabelKeys.slot(type.id, index), own) ?? own) } : {}),
    ...(type.parts ? { parts: type.parts.map(part => { const own = lookup(table, blockLabelKeys.part(type.id, part.name), part.label); return own === undefined || own === part.label ? part : { ...part, label: own }; }) } : {}),
    schema: localizeFields(type.id, type.schema, '', table),
  };
}
