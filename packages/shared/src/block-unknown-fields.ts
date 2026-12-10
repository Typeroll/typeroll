// Block data keys that no field of the block type declares.
//
// `update_block data: { placeholder_background: "#eee" }` on a core/repeater
// answered 200, stored the key at the repeater's top level and changed
// nothing: the colour is a field of the item block (core/post_card) and
// belongs in `item_overrides`. A caller cannot tell an inert key from a
// working one by reading the response.
//
// The known keys of a block type are what the renderer can read from its
// data:
//
// - the type's schema fields, plus those of every type it expands to
//   (`expand_to`), with the alias defaults;
// - keys the renderer reads from every block whether or not a schema declares
//   them (`UNDECLARED_BLOCK_DATA_KEYS`);
// - for a site block type, the names its templates and composition read
//   (`{{name}}`, `{{#each name}}`, `{{props.name}}`): a template may use a
//   value its schema leaves undeclared, and the renderer passes it through;
// - for a conditional container, the block-data names its condition reads.
//
// Extension block types are not checked: the renderer hands their whole data
// to the extension's component, which may read any key.
//
// Single-block writes (add_block, update_block) reject unknown keys; tree
// writes report them as `unknown_field` warnings so bulk writes keep landing
// (block-tree-warnings.ts).

import { STYLE_OVERRIDE_KEYS, type Block, type BlockType } from './types.js';
import { closestFieldNames } from './closest-names.js';
import { PART_STYLES_FIELD } from './block-parts.js';
import { routeOverrideEntries } from './route-overrides.js';

export { closestFieldNames };

/** Keys agents write for a block's anchor; the renderer reads `style_overrides.html_id`. */
const ANCHOR_KEYS = new Set(['anchor_id', 'anchor', 'id', 'html_id', 'htmlid', 'anchorid']);

/**
 * Keys the renderer reads from the data of any block, declared or not.
 * Core types declare `responsive_breakpoints` in their schema; a site block
 * type does not have to, and the renderer still uses it for that block's
 * visibility rules and responsive CSS (render-blocks.ts).
 */
export const UNDECLARED_BLOCK_DATA_KEYS: Readonly<Record<string, string>> = {
  responsive_breakpoints: 'Per-block viewport widths: read on every block for hidden_on rules and responsive CSS, declared or not.',
};

/** Token roots that name render context, never block data. */
const CONTEXT_ROOTS = new Set(['page', 'site', 'item', 'props', 'content_type', 'collection', 'children']);
/** `{{name}}`, `{{{name}}}`, `{{=name}}`, `{{#name}}`, `{{^name}}`, `{{#each name}}`, `{{#link name …}}`. */
const TEMPLATE_TOKEN = /\{\{\{?\s*(?:[#^=]\s*)?(?:(?:each|link)\s+)?([A-Za-z_][\w.-]*)/g;
const PROPS_REFERENCE = /\bprops\.([A-Za-z_]\w*)/g;
const CONDITION_NAME = /(?:^|[^\w.@'"-])([A-Za-z_][\w-]*)(?:\.[\w.-]+)?/g;

export interface UnknownFieldIssue {
  code: 'unknown_field';
  block_id?: string;
  block_type: string;
  /** Path to the key, e.g. `data.placeholder_background` or `blocks[0].data.foo`. */
  path: string;
  key: string;
  /** Where the value probably belongs, e.g. `item_overrides.placeholder_background`. */
  suggestions: string[];
  message: string;
}

type Registry = ReadonlyMap<string, BlockType>;

/** The type a block renders as after following `expand_to`, with the alias chain's defaults. */
function resolveAlias(type: BlockType, registry: Registry): { types: BlockType[]; defaults: Record<string, unknown> } {
  const types = [type];
  let defaults: Record<string, unknown> = {};
  let current: BlockType | undefined = type;
  for (let depth = 0; current?.expand_to && depth < 5; depth++) {
    defaults = { ...current.expand_to.defaults, ...defaults };
    current = registry.get(current.expand_to.target);
    if (current) types.push(current);
  }
  return { types, defaults };
}

function templateNames(type: BlockType, out: Set<string>): void {
  const sources = [type.template ?? '', ...(type.render_versions ?? []).map(version => version.template ?? '')];
  for (const source of sources) {
    for (const match of source.matchAll(TEMPLATE_TOKEN)) {
      const root = match[1]!.split('.')[0]!;
      if (!CONTEXT_ROOTS.has(root)) out.add(root);
    }
  }
  if (type.composition?.length) {
    for (const match of JSON.stringify(type.composition).matchAll(PROPS_REFERENCE)) out.add(match[1]!);
  }
}

function conditionNames(condition: unknown, out: Set<string>): void {
  if (typeof condition !== 'string') return;
  // Quoted literals are values, not names.
  const names = condition.replace(/"[^"]*"|'[^']*'/g, ' ');
  for (const match of names.matchAll(CONDITION_NAME)) {
    const root = match[1]!;
    if (!CONTEXT_ROOTS.has(root)) out.add(root);
  }
}

/**
 * Every data key the renderer can read for a block of `type`, or null when
 * the type is not checked (an extension block). `data` is the block's data,
 * used for names a conditional container's condition reads.
 */
export function knownBlockDataKeys(type: BlockType, registry: Registry, data?: Record<string, unknown>): Set<string> | null {
  const { types, defaults } = resolveAlias(type, registry);
  if (types.some(candidate => candidate.extension)) return null;
  const known = new Set<string>(Object.keys(UNDECLARED_BLOCK_DATA_KEYS));
  for (const key of Object.keys(defaults)) known.add(key);
  for (const candidate of types) {
    for (const field of candidate.schema ?? []) known.add(field.name);
    if (candidate.origin !== 'core') templateNames(candidate, known);
    if (candidate.container === 'conditional') conditionNames(data?.condition, known);
  }
  return known;
}

/** The item block a repeater (or an alias of one) renders each item with. */
function repeaterItemType(type: BlockType, registry: Registry, data: Record<string, unknown>): BlockType | undefined {
  const { types, defaults } = resolveAlias(type, registry);
  if (types[types.length - 1]?.container !== 'repeater') return undefined;
  const itemId = data.item_block ?? defaults.item_block;
  return typeof itemId === 'string' && itemId ? registry.get(itemId) : undefined;
}

/**
 * Unknown keys in one block's own data. `keys` limits the check to the keys
 * a write set (update_block); by default every key is checked. `data` is the
 * block's data after the write, so a repeater's item block resolves from the
 * stored `item_block` as well as from the write.
 */
export function unknownBlockDataFields(
  block: { id?: unknown; type: string; data?: unknown },
  registry: Registry,
  options: { path?: string; keys?: Iterable<string> } = {},
): UnknownFieldIssue[] {
  const type = registry.get(block.type);
  const data = block.data && typeof block.data === 'object' && !Array.isArray(block.data) ? block.data as Record<string, unknown> : {};
  if (!type) return [];
  const known = knownBlockDataKeys(type, registry, data);
  if (!known) return [];
  const path = options.path ?? 'data';
  const blockId = typeof block.id === 'string' && block.id ? block.id : undefined;
  const issues: UnknownFieldIssue[] = [];
  let itemType: BlockType | undefined | null = null;
  for (const key of options.keys ?? Object.keys(data)) {
    if (key === PART_STYLES_FIELD && known.has(key)) {
      issues.push(...unknownPartStyleKeys(resolveAlias(type, registry).types, data[key], `${path}.${key}`, blockId));
      continue;
    }
    if (known.has(key)) continue;
    itemType = itemType === null ? repeaterItemType(type, registry, data) : itemType;
    const itemKnown = itemType ? knownBlockDataKeys(itemType, registry) : null;
    let suggestions: string[];
    let message: string;
    if (itemType && itemKnown?.has(key) && !Object.hasOwn(UNDECLARED_BLOCK_DATA_KEYS, key)) {
      suggestions = [`item_overrides.${key}`];
      message = `${path}.${key} is not a field of ${type.id}; it is a field of the item block ${itemType.id}. Did you mean item_overrides.${key}?`;
    } else if (ANCHOR_KEYS.has(key.toLowerCase())) {
      // A block's anchor (the id a #link jumps to) is style_overrides.html_id on every block.
      suggestions = ['style_overrides.html_id'];
      message = `${path}.${key} is not a field of ${type.id}. A block's anchor is style_overrides.html_id (letters, digits, "-" and "_"), e.g. { "style_overrides": { "html_id": "kontakt" } }; link to it with #kontakt.`;
    } else if ((STYLE_OVERRIDE_KEYS as readonly string[]).includes(key)) {
      suggestions = [`style_overrides.${key}`];
      message = `${path}.${key} is not a field of ${type.id}. Did you mean style_overrides.${key}?`;
    } else if (key === PART_STYLES_FIELD && type.parts?.some(part => part.style_field)) {
      // Every part of this type is chosen through a style field of its own.
      suggestions = [...new Set(type.parts.flatMap(part => part.style_field ? [part.style_field] : []))];
      message = `${path}.${key} is not a field of ${type.id}: its parts are styled per block with ${type.parts.map(part => `${part.style_field} (${part.name})`).join(', ')}.`;
    } else {
      suggestions = closestFieldNames(key, [...known].filter(name => !Object.hasOwn(UNDECLARED_BLOCK_DATA_KEYS, name)));
      message = `${path}.${key} is not a field of ${type.id}${suggestions.length ? `. Did you mean ${suggestions.join(', ')}?` : '. read_block_type lists its fields.'}`;
    }
    issues.push({
      code: 'unknown_field',
      ...(blockId ? { block_id: blockId } : {}),
      block_type: type.id,
      path: `${path}.${key}`,
      key,
      suggestions,
      message: `${message} The key would be stored and never rendered.`,
    });
  }
  return issues;
}

/**
 * Part names in `part_styles` that the block type does not let an instance
 * style: not a part at all (with the closest part names), or a part chosen
 * through its own style field (e.g. core/heading's eyebrow, `eyebrow_style_id`).
 */
function unknownPartStyleKeys(types: readonly BlockType[], value: unknown, path: string, blockId: string | undefined): UnknownFieldIssue[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  const type = [...types].reverse().find(candidate => candidate.parts?.length) ?? types[types.length - 1]!;
  const parts = type.parts ?? [];
  const open = parts.filter(part => !part.style_field).map(part => part.name);
  const issues: UnknownFieldIssue[] = [];
  for (const key of Object.keys(value)) {
    if (open.includes(key)) continue;
    const own = parts.find(part => part.name === key && part.style_field);
    const suggestions = own ? [own.style_field!] : closestFieldNames(key, open);
    const reason = own
      ? `the ${key} part of ${type.id} is styled per block with ${own.style_field}`
      : `${key} is not a part of ${type.id} that a block can style${open.length ? ` (parts: ${open.join(', ')})` : ''}`;
    issues.push({
      code: 'unknown_field',
      ...(blockId ? { block_id: blockId } : {}),
      block_type: type.id,
      path: `${path}.${key}`,
      key: `${PART_STYLES_FIELD}.${key}`,
      suggestions,
      message: `${path}.${key}: ${reason}.${suggestions.length ? ` Did you mean ${suggestions.join(', ')}?` : ''} The key would be stored and never rendered.`,
    });
  }
  return issues;
}

/**
 * Unknown keys in a block's `route_overrides` data. Each route's keys are
 * checked against the block's type with the data that route renders, so a
 * repeater override resolves its item block like the block's own data does.
 */
export function unknownRouteOverrideFields(
  block: { id?: unknown; type: string; data?: unknown; route_overrides?: Block['route_overrides'] },
  registry: Registry,
  path = 'route_overrides',
): UnknownFieldIssue[] {
  const base = block.data && typeof block.data === 'object' && !Array.isArray(block.data) ? block.data as Record<string, unknown> : {};
  return routeOverrideEntries(block).flatMap(([route, data]) => unknownBlockDataFields(
    { id: block.id, type: block.type, data: { ...base, ...data } },
    registry,
    { path: `${path}.${route}.data_overrides`, keys: Object.keys(data) },
  ));
}

/** Unknown data keys in a block and everything inside it (children and slots). */
export function unknownBlockFields(block: unknown, registry: Registry, path = 'block'): UnknownFieldIssue[] {
  const out: UnknownFieldIssue[] = [];
  const seen = new Set<object>();
  const visit = (node: unknown, at: string) => {
    if (!node || typeof node !== 'object' || Array.isArray(node) || seen.has(node)) return;
    seen.add(node);
    const typed = node as Block;
    if (typeof typed.type === 'string') {
      out.push(...unknownBlockDataFields(typed, registry, { path: `${at}.data` }));
      out.push(...unknownRouteOverrideFields(typed, registry, `${at}.route_overrides`));
    }
    if (Array.isArray(typed.children)) typed.children.forEach((child, index) => visit(child, `${at}.children[${index}]`));
    if (Array.isArray(typed.slots)) typed.slots.forEach((slot, s) => Array.isArray(slot) && slot.forEach((child, index) => visit(child, `${at}.slots[${s}][${index}]`)));
  };
  visit(block, path);
  return out;
}

/** Unknown data keys anywhere in a block tree. Unknown block types are skipped. */
export function unknownTreeFields(value: unknown, registry: Registry, root = 'blocks'): UnknownFieldIssue[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((block, index) => unknownBlockFields(block, registry, `${root}[${index}]`));
}

/**
 * Keys inside the items of a core block's list fields (`type: 'array'` with
 * declared item `fields`) that no item field declares, e.g. `labels[0].link_rel`
 * on a core/tabs before that field existed: the key was stored and never
 * rendered. Reported as warnings, never rejected, because older content may
 * carry item keys a renderer still reads. `keys` limits the check to the
 * fields a write set. Site and extension block types are not checked: their
 * templates may read any item key.
 */
export function unknownItemFields(
  block: { id?: unknown; type: string; data?: unknown },
  registry: Registry,
  options: { path?: string; keys?: Iterable<string> } = {},
): UnknownFieldIssue[] {
  const type = registry.get(block.type);
  if (!type || type.origin !== 'core') return [];
  const data = block.data && typeof block.data === 'object' && !Array.isArray(block.data) ? block.data as Record<string, unknown> : {};
  const path = options.path ?? 'data';
  const blockId = typeof block.id === 'string' && block.id ? block.id : undefined;
  const keys = new Set(options.keys ?? Object.keys(data));
  const issues: UnknownFieldIssue[] = [];
  for (const field of type.schema ?? []) {
    if (field.type !== 'array' || !field.fields?.length || !keys.has(field.name) || !Array.isArray(data[field.name])) continue;
    const names = field.fields.map(item => item.name);
    (data[field.name] as unknown[]).forEach((item, index) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return;
      for (const key of Object.keys(item)) {
        if (names.includes(key) || key.startsWith('_')) continue;
        const suggestions = closestFieldNames(key, names);
        const at = `${path}.${field.name}[${index}].${key}`;
        issues.push({
          code: 'unknown_field',
          ...(blockId ? { block_id: blockId } : {}),
          block_type: type.id,
          path: at,
          key,
          suggestions,
          message: `${at} is not an item field of ${type.id} ${field.name} (fields: ${names.join(', ')})${suggestions.length ? `. Did you mean ${suggestions.join(', ')}?` : '.'} The key would be stored and never rendered.`,
        });
      }
    });
  }
  return issues;
}
