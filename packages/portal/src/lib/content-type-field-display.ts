// Content-type fields are stored on each Page but show on it only where its
// template has a block for them. The content type editor uses this to say
// which fields its default template leaves out and to add blocks for them.

import type { Block, FieldDefinition, PageTemplate } from '@typeroll/shared';

/** Field types a Page field list (core/field_list) can show. */
const LISTABLE_TYPES: ReadonlySet<string> = new Set([
  'text', 'textarea', 'number', 'boolean', 'url', 'email', 'date', 'datetime', 'select', 'multiselect', 'page_ref', 'page_ref_list',
]);

const PAGE_BINDING = /\{\{\{?\s*page\.(?:fields\.)?([A-Za-z_][A-Za-z0-9_]*)/g;

function collectBindings(value: unknown, names: Set<string>): void {
  if (typeof value === 'string') { for (const match of value.matchAll(PAGE_BINDING)) names.add(match[1]!); return; }
  if (Array.isArray(value)) { for (const item of value) collectBindings(item, names); return; }
  if (value && typeof value === 'object') for (const item of Object.values(value)) collectBindings(item, names);
}

/** Names of the page fields a template's blocks show: field lists, featured images, dates, the excerpt and `{{page.*}}` bindings. */
export function fieldsShownByTemplate(blocks: readonly Block[]): Set<string> {
  const names = new Set<string>();
  const walk = (list: readonly Block[]) => {
    for (const block of list) {
      const data = block.data ?? {};
      if (block.type === 'core/field_list' && Array.isArray(data.fields)) {
        for (const row of data.fields) if (row && typeof row === 'object' && typeof (row as { field?: unknown }).field === 'string') names.add(((row as { field: string }).field).trim());
      }
      if (block.type === 'template/page_featured_image') {
        names.add(typeof data.field === 'string' && data.field ? data.field : 'og_image');
        if (typeof data.mobile_field === 'string' && data.mobile_field) names.add(data.mobile_field);
      }
      if (block.type === 'template/page_date') names.add(typeof data.field === 'string' && data.field ? data.field : 'date_published');
      if (block.type === 'template/page_excerpt') names.add('excerpt');
      collectBindings(data, names);
      walk(block.children ?? []);
      for (const slot of block.slots ?? []) walk(slot);
    }
  };
  walk(blocks);
  return names;
}

/** The fields of a content type that its template does not show (all of them without a template); private fields are left out. */
export function fieldsMissingFromTemplate(fields: readonly FieldDefinition[], template: Pick<PageTemplate, 'blocks'> | undefined): FieldDefinition[] {
  const shown = template ? fieldsShownByTemplate(template.blocks ?? []) : new Set<string>();
  return fields.filter(field => field.name && field.rendered !== false && !field.name.startsWith('_') && !shown.has(field.name));
}

/** Whether a block can be added for the field: a Page field list row or, for an image, a Page featured image. */
export function canShowFieldAutomatically(field: Pick<FieldDefinition, 'type'>): boolean {
  return field.type === 'image' || LISTABLE_TYPES.has(field.type);
}

/**
 * Template blocks that show the given fields: a Page featured image per image
 * field and one Page field list for the rest. Fields no block can show
 * (rich text, files, lists, objects) are skipped.
 */
export function blocksShowingFields(fields: readonly FieldDefinition[], idPrefix = 'fields'): Block[] {
  const images = fields.filter(field => field.type === 'image');
  const listed = fields.filter(field => LISTABLE_TYPES.has(field.type));
  return [
    ...images.map((field): Block => ({ id: `${idPrefix}_${field.name}`, type: 'template/page_featured_image', data: { field: field.name, width: 'wide' } })),
    ...(listed.length ? [{ id: `${idPrefix}_list`, type: 'core/field_list', data: { fields: listed.map(field => ({ field: field.name })), layout: 'stack' } } as Block] : []),
  ];
}

/**
 * The blocks of a new template that shows the given fields: breadcrumbs and
 * the Page title, as the article starter template has (the title is the H1
 * and demotes H1s in the page's own blocks), the page's own content, then the
 * fields.
 */
export function newTemplateShowingFields(fields: readonly FieldDefinition[]): Block[] {
  return [
    { id: 'breadcrumbs', type: 'template/page_breadcrumbs', data: { home_label: 'Home', aria_label: 'Breadcrumbs' } },
    { id: 'title', type: 'template/page_title', data: { level: 'h1', size: 'auto' } },
    { id: 'body', type: 'template_content_slot', data: {} },
    ...blocksShowingFields(fields),
  ];
}

function holdsContentSlot(block: Block): boolean {
  return block.type === 'template_content_slot'
    || (block.children ?? []).some(holdsContentSlot)
    || (block.slots ?? []).some(slot => slot.some(holdsContentSlot));
}

/** The template with the blocks added just before the page's own content (its Page content block), or at the end without one. */
export function insertBeforePageContent(blocks: readonly Block[], added: readonly Block[]): Block[] {
  const at = blocks.findIndex(holdsContentSlot);
  return at < 0 ? [...blocks, ...added] : [...blocks.slice(0, at), ...added, ...blocks.slice(at)];
}

/** A block id not used in the template yet, for blocks added to it. */
export function freeIdPrefix(blocks: readonly Block[], base = 'fields'): string {
  const ids = new Set<string>();
  const walk = (list: readonly Block[]) => { for (const block of list) { ids.add(block.id); walk(block.children ?? []); for (const slot of block.slots ?? []) walk(slot); } };
  walk(blocks);
  for (let n = 1; ; n++) {
    const prefix = n === 1 ? base : `${base}${n}`;
    if (![...ids].some(id => id.startsWith(`${prefix}_`))) return prefix;
  }
}
