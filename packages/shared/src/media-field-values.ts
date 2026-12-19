// Image and file fields hold the address of a file. A caller that has just
// uploaded one also knows its media id, and an id stored in place of the
// address renders as a broken relative link (`<img src="e571a3ed-…">`).
//
// These walkers visit every image and file value of a content type's fields
// or of a block tree, so the portal can replace a media id with the file's
// address where content is written (portal lib/media/media-field-writes.ts).

import { blockDataSchema } from './block-field-types.js';
import { BREAKPOINT_ORDER, isResponsiveValue } from './breakpoints.js';
import { routeOverrideEntries } from './route-overrides.js';
import type { Block, BlockType, FieldDefinition } from './types.js';

export interface MediaFieldValue {
  /** Path to the value, e.g. `image` or `blocks[0].data.items[1].src`. */
  path: string;
  type: 'image' | 'file';
  value: string;
}

/** Returns the value to keep; the same string leaves it unchanged. */
export type MediaFieldVisitor = (entry: MediaFieldValue) => string;

const MAX_DEPTH = 8;
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * Whether a string can be the address of a file: absolute, protocol-relative,
 * rooted or relative with a folder, a data URL, or a template expression. A
 * single word, a media id and a bare file name are not.
 */
export function isMediaAddress(value: string): boolean {
  const text = value.trim();
  return !text || /^[a-z][a-z0-9+.-]*:\S/i.test(text) || text.includes('/') || text.includes('{');
}

/** Visits the image and file values of `data`. The input is returned itself when nothing changed. */
export function mapMediaFields(fields: readonly FieldDefinition[], data: Record<string, unknown>, visit: MediaFieldVisitor, path = '', depth = 0): Record<string, unknown> {
  if (depth > MAX_DEPTH) return data;
  let out = data;
  const set = (name: string, value: unknown) => { if (value !== data[name]) { if (out === data) out = { ...data }; out[name] = value; } };
  for (const field of fields) {
    if (!Object.hasOwn(data, field.name)) continue;
    const value = data[field.name];
    const at = path ? `${path}.${field.name}` : field.name;
    if (field.type === 'image' || field.type === 'file') {
      const type = field.type;
      if (typeof value === 'string') set(field.name, visit({ path: at, type, value }));
      else if (field.responsive && isResponsiveValue(value)) {
        let next = value as Record<string, unknown>;
        for (const point of BREAKPOINT_ORDER) {
          const entry = (value as Record<string, unknown>)[point];
          if (typeof entry !== 'string') continue;
          const kept = visit({ path: `${at}.${point}`, type, value: entry });
          if (kept !== entry) next = { ...next, [point]: kept };
        }
        set(field.name, next);
      }
    } else if (field.fields?.length && isRecord(value)) {
      set(field.name, mapMediaFields(field.fields, value, visit, at, depth + 1));
    } else if (field.fields?.length && Array.isArray(value)) {
      const rows = value.map((row, index) => isRecord(row) ? mapMediaFields(field.fields!, row, visit, `${at}[${index}]`, depth + 1) : row);
      if (rows.some((row, index) => row !== value[index])) set(field.name, rows);
    }
  }
  return out;
}

/** Visits the image and file values of every block in a tree, its route overrides included. Unknown block types are skipped. */
export function mapBlockMediaFields(blocks: readonly Block[], registry: ReadonlyMap<string, BlockType>, visit: MediaFieldVisitor, root = 'blocks'): Block[] {
  const one = (block: Block, at: string): Block => {
    if (!isRecord(block)) return block;
    let next = block;
    const type = registry.get(block.type);
    const base = isRecord(block.data) ? block.data : {};
    if (type?.schema) {
      const data = mapMediaFields(blockDataSchema(type, base, registry), base, visit, `${at}.data`);
      if (data !== base) next = { ...next, data };
      for (const [route, overrides] of routeOverrideEntries(block)) {
        const mapped = mapMediaFields(blockDataSchema(type, { ...base, ...overrides }, registry), overrides, visit, `${at}.route_overrides.${route}.data_overrides`);
        if (mapped === overrides) continue;
        const routes = next.route_overrides as Record<string, Record<string, unknown>>;
        next = { ...next, route_overrides: { ...routes, [route]: { ...routes[route], data_overrides: mapped } } as Block['route_overrides'] };
      }
    }
    if (Array.isArray(block.children)) {
      const children = list(block.children, `${at}.children`);
      if (children !== block.children) next = { ...next, children };
    }
    if (Array.isArray(block.slots)) {
      const slots = block.slots.map((slot, index) => Array.isArray(slot) ? list(slot, `${at}.slots[${index}]`) : slot);
      if (slots.some((slot, index) => slot !== block.slots![index])) next = { ...next, slots };
    }
    return next;
  };
  const list = (tree: Block[], at: string): Block[] => {
    const next = tree.map((block, index) => one(block, `${at}[${index}]`));
    return next.some((block, index) => block !== tree[index]) ? next : tree;
  };
  return list(blocks as Block[], root);
}
