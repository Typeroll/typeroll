// Editorial check: blocks whose required field is empty, such as an Image or
// Audio block without a file, a Button without a link or a Form block without
// a form. The renderer leaves such a block out or renders an empty frame, so
// a publication would go out green while content is missing. Reported as a
// site readiness item and as a publication warning; it never blocks a
// publication (product decision: warn).
//
// The check reads each block type's field definitions (`required`, `default`,
// `min_render_version`), core and site block types alike. Browser-safe: no
// Node imports.

import { BREAKPOINT_ORDER, CORE_BLOCK_TYPES, DEFAULT_CONTENT_TYPE, contentPagePath, resolveRenderVersion, type Block, type BlockType, type ContentType, type FieldDefinition, type Page } from '@typeroll/shared';
import { pageEditorHref } from './customer-messages';

export interface EmptyRequiredField {
  /** Where the block is: a live page, a published global block (header and footer included) or a published page template. */
  kind: 'page' | 'global_block' | 'page_template';
  id: string;
  /** The page title, global block or template name. */
  label: string;
  /** The page's address, when it has one. */
  path?: string;
  block_id: string;
  block_type: string;
  /** The block type's label, with the block's own text when it has some (for example: Button "Book now"). */
  block_label: string;
  /** The empty field's name, e.g. `href`; for an item of a list field, `links[1].href`. */
  field: string;
  /** The field's label in the editor, e.g. "Link to". */
  field_label: string;
}

type Doc = { id: string; [key: string]: any };

export interface EmptyRequiredFieldContent {
  settings?: { render_version?: unknown } | null;
  pages?: readonly Doc[];
  partials?: readonly Doc[];
  pageTemplates?: readonly Doc[];
  /** The site's own block types; core types are added. */
  blockTypes?: readonly Doc[];
  /** The site's content types, so a record is named at its real address (/news/my-post). */
  contentTypes?: readonly Doc[];
}

/** A page's address as visitors reach it; undefined for a record without a page of its own. */
function pageAddressIn(page: Doc, contentTypes: readonly Doc[] | undefined): string | undefined {
  const typeId = typeof page.content_type === 'string' && page.content_type ? page.content_type : DEFAULT_CONTENT_TYPE.id;
  const type = (contentTypes?.find(item => item.id === typeId) as ContentType | undefined)
    ?? (typeId === DEFAULT_CONTENT_TYPE.id ? DEFAULT_CONTENT_TYPE : undefined);
  if (type) {
    try { return contentPagePath(page as unknown as Page, type) ?? undefined; } catch { /* fall back below */ }
  }
  return typeof page.path === 'string' && page.path ? page.path : typeof page.slug === 'string' ? `/${page.slug}` : undefined;
}

const LIVE = new Set(['published', 'unlisted']);

// Other publication checks already report these, with their own wording:
// Site field and Live snippet blocks (publicationSiteFieldWarnings,
// publicationSnippetWarnings) and block/content type references, which stop
// the publication (assertContentExportable).
const COVERED_TYPES = new Set(['core/site_field', 'core/snippet']);
const COVERED_FIELDS = new Set(['block_type_ref', 'content_type_ref']);

/**
 * Fields that count as filled when another field holds the value instead. A
 * Video plays its file from `video_url` or from `sources` (several widths and
 * formats), so neither field is required on its own; one of them is.
 */
const ONE_OF: Record<string, { fields: string[]; label: string }> = {
  'core/video': { fields: ['video_url', 'sources'], label: 'Video URL' },
};

function isEmpty(value: unknown, field: Pick<FieldDefinition, 'type' | 'fields'>): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) {
    if (!value.length) return true;
    // A list of files (Video sources) is empty when no item names a file.
    const file = field.fields?.find(sub => sub.name === 'src');
    return file ? value.every(item => !item || typeof item !== 'object' || isEmpty((item as Record<string, unknown>).src, file)) : false;
  }
  if (typeof value === 'object') {
    if (field.type === 'link') {
      const link = value as { page_id?: unknown; url?: unknown };
      return isEmpty(link.page_id, { type: 'text' }) && isEmpty(link.url, { type: 'url' });
    }
    return Object.keys(value).length === 0;
  }
  return false;
}

const hasDefault = (field: FieldDefinition) => field.default !== undefined || field.versioned_default !== undefined;

/** Short text that tells two blocks of the same type apart, when the block has some. */
function blockText(block: Block, data: Record<string, unknown>): string {
  const own = typeof block.name === 'string' ? block.name : '';
  const text = own || [data.label, data.text, data.title, data.heading, data.alt].find(value => typeof value === 'string' && value.trim()) as string | undefined || '';
  const plain = text.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  return plain.length > 40 ? `${plain.slice(0, 39)}…` : plain;
}

/** Blocks with a required field left empty in live pages, published global blocks and published page templates. */
export function emptyRequiredFieldFindings(content: EmptyRequiredFieldContent): EmptyRequiredField[] {
  const registry = new Map<string, BlockType>();
  for (const type of CORE_BLOCK_TYPES) registry.set(type.id, type);
  for (const type of content.blockTypes ?? []) if (type && typeof type.id === 'string' && Array.isArray(type.schema)) registry.set(type.id, type as unknown as BlockType);
  const renderVersion = resolveRenderVersion(content.settings?.render_version);
  const applies = (field: FieldDefinition) => !field.min_render_version || field.min_render_version <= renderVersion;
  const found: EmptyRequiredField[] = [];

  const visit = (blocks: unknown, where: Pick<EmptyRequiredField, 'kind' | 'id' | 'label' | 'path'>) => {
    if (!Array.isArray(blocks)) return;
    for (const block of blocks as Block[]) {
      if (!block || typeof block !== 'object') continue;
      let definition = registry.get(block.type);
      let data: Record<string, unknown> = block.data && typeof block.data === 'object' ? block.data : {};
      // A block alias (expand_to) renders its target with the alias's defaults under its own data.
      const seen = new Set<string>();
      while (definition?.expand_to && !seen.has(definition.id) && seen.size < 5) {
        seen.add(definition.id);
        data = { ...definition.expand_to.defaults, ...data };
        definition = registry.get(definition.expand_to.target);
      }
      const hiddenEverywhere = Array.isArray(block.hidden_on) && BREAKPOINT_ORDER.every(bp => block.hidden_on!.includes(bp));
      if (definition && !COVERED_TYPES.has(definition.id) && !hiddenEverywhere) {
        const typeLabel = definition.label || definition.name || definition.id;
        const text = blockText(block, data);
        const report = (field: string, fieldLabel: string) => found.push({
          ...where, block_id: String(block.id ?? ''), block_type: block.type,
          block_label: text ? `${typeLabel} "${text}"` : typeLabel, field, field_label: fieldLabel,
        });
        const oneOf = ONE_OF[definition.id];
        const schema = (definition.schema ?? []).filter(applies);
        if (oneOf) {
          const fields = schema.filter(field => oneOf.fields.includes(field.name));
          if (fields.length && fields.every(field => isEmpty(data[field.name] ?? field.default, field))) report(fields[0]!.name, oneOf.label);
        }
        for (const field of schema) {
          if (COVERED_FIELDS.has(field.type) || oneOf?.fields.includes(field.name)) continue;
          const value = data[field.name];
          if (field.required && !(value === undefined && hasDefault(field)) && isEmpty(value ?? field.default, field)) {
            report(field.name, field.label || field.name);
            continue;
          }
          // Required fields of each item in a list (for example a link's address).
          if (field.type === 'array' && Array.isArray(value) && field.fields?.some(sub => sub.required)) {
            for (const [index, entry] of value.entries()) {
              if (!entry || typeof entry !== 'object') continue;
              for (const sub of field.fields.filter(item => item.required && applies(item) && !COVERED_FIELDS.has(item.type))) {
                const subValue = (entry as Record<string, unknown>)[sub.name];
                if (!(subValue === undefined && hasDefault(sub)) && isEmpty(subValue ?? sub.default, sub))
                  report(`${field.name}[${index}].${sub.name}`, `${sub.label || sub.name} (${field.label || field.name}, item ${index + 1})`);
              }
            }
          }
        }
      }
      visit(block.children, where);
      for (const slot of block.slots ?? []) visit(slot, where);
    }
  };

  for (const page of content.pages ?? []) {
    if (!LIVE.has(String(page.status)) || page.content_mode === 'html') continue;
    const path = pageAddressIn(page, content.contentTypes);
    visit(page.blocks, { kind: 'page', id: page.id, label: String(page.title || page.id), ...(path ? { path } : {}) });
  }
  for (const partial of content.partials ?? []) {
    if (partial.status !== 'published' || partial.content_mode === 'html') continue;
    visit(partial.blocks, { kind: 'global_block', id: partial.id, label: String(partial.name || partial.id) });
  }
  for (const template of content.pageTemplates ?? []) {
    if (template.status !== 'published') continue;
    visit(template.blocks, { kind: 'page_template', id: template.id, label: String(template.label || template.name || template.id) });
  }
  return found;
}

/** Where a finding is edited in the portal; the editor opens with the block selected. */
export function emptyRequiredFieldHref(siteId: string, finding: Pick<EmptyRequiredField, 'kind' | 'id' | 'block_id'>): string {
  if (finding.kind === 'page') return pageEditorHref(siteId, finding.id, finding.block_id || undefined);
  const section = finding.kind === 'global_block' ? 'partials' : 'templates';
  return `/app/sites/${encodeURIComponent(siteId)}/${section}/${encodeURIComponent(finding.id)}${finding.block_id ? `?block=${encodeURIComponent(finding.block_id)}` : ''}`;
}

/** Where the block is, in plain language: "About (/about/)", "Global block Footer", "Page template Blog post". */
export function emptyRequiredFieldPlace(finding: Pick<EmptyRequiredField, 'kind' | 'label' | 'path'>): string {
  if (finding.kind === 'page') return `${finding.label}${finding.path ? ` (${finding.path})` : ''}`;
  return `${finding.kind === 'global_block' ? 'Global block' : 'Page template'} ${finding.label}`;
}

/** One finding in plain language: `About (/about/): the Button block "Book now" has no "Link to"`. */
export function emptyRequiredFieldLine(finding: EmptyRequiredField): string {
  // block_label is `Type` or `Type "text"`; "Global block" already says block.
  const label = finding.block_label.replace(/^([^"]*?)( "|$)/, (_match, type: string, rest: string) => `${type}${/\bblock$/i.test(type) ? '' : ' block'}${rest}`);
  return `${emptyRequiredFieldPlace(finding)}: the ${label} has no "${finding.field_label}"`;
}

/** A job's findings as lines with a link that opens each block in the editor (Publish menu, Recent deploys). */
export function emptyRequiredFieldLinks(siteId: string, findings: readonly EmptyRequiredField[] | null | undefined, limit = 5): { items: Array<{ text: string; href: string }>; more: number } {
  const list = findings ?? [];
  return { items: list.slice(0, limit).map(finding => ({ text: emptyRequiredFieldLine(finding), href: emptyRequiredFieldHref(siteId, finding) })), more: Math.max(0, list.length - limit) };
}

/** At most this many findings are stored on a publication job. */
export const MAX_EMPTY_REQUIRED_FIELDS = 100;

/**
 * What a publication job records: the plain warning in `warnings` (with the
 * other non-blocking findings) and each block in `empty_required_fields`
 * (at most MAX_EMPTY_REQUIRED_FIELDS), so the portal, the API and MCP can
 * name and link every block.
 */
export function publicationEmptyFields(publication: EmptyRequiredFieldContent): { warnings: string[]; job: { empty_required_fields?: EmptyRequiredField[] } } {
  const found = emptyRequiredFieldFindings(publication);
  return found.length ? { warnings: emptyFieldWarnings(found), job: { empty_required_fields: found.slice(0, MAX_EMPTY_REQUIRED_FIELDS) } } : { warnings: [], job: {} };
}

/** Non-blocking publication finding for blocks the frozen content publishes with a required field empty. */
export function publicationEmptyFieldWarnings(publication: EmptyRequiredFieldContent): string[] {
  return emptyFieldWarnings(emptyRequiredFieldFindings(publication));
}

function emptyFieldWarnings(found: EmptyRequiredField[]): string[] {
  if (!found.length) return [];
  const shown = found.slice(0, 5).map(emptyRequiredFieldLine).join('; ');
  return [`${found.length} block${found.length === 1 ? ' has' : 's have'} a required field left empty and ${found.length === 1 ? 'is' : 'are'} published without it (${shown}${found.length > 5 ? '; …' : ''}). Fill in the field or remove the block.`];
}
