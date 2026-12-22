/**
 * Block parts: named sub-elements of a block type that site styles can style.
 *
 * A block's CSS carries fixed opinions (a link underline, an eyebrow's
 * letter spacing, a button's radius). Before parts, the only way to change
 * one that no field reached was site CSS against platform markup. A part
 * names such an element once, on the block type:
 *
 *   parts: [{ name: 'link', label: 'Links', selector: 'a', target: 'link' }]
 *
 * and the style library reaches it two ways:
 *
 * - site-wide: a style lists the part in `parts` (`core/rich_heading.link`)
 *   and applies to that part of every instance;
 * - per instance: the block's `part_styles` data (`{ link: 'quiet-link' }`),
 *   a field every type with parts gets automatically (`withPartStylesField`).
 *
 * Precedence, lowest first: the block's own CSS (fields included), the
 * default role style (`tr-role-*`), the part style (the instance's choice
 * replaces the site-wide one), and a style class on the element itself
 * (`s-<id>`, e.g. a heading's `eyebrow_style_id` or a class from the rich
 * text editor). Part rules are wrapped as
 *
 *   :where(<scope> <selector>):not([class^="s-"],[class*=" s-"]):not(#\#):not(#\#)
 *
 * so the specificity is always (2,1,0): above every block rule and the
 * `.s-<id>:not(#\#)` class styles, without !important, while an element
 * carrying a chosen style class is left to that class. The site-wide scope is
 * `[data-block="<name>"]:not([data-part-<part>])`; an instance with its own
 * choice renders `data-part-<part>="<style id>"` on its root and is scoped by
 * that attribute instead, so exactly one part style applies.
 *
 * Nothing here changes output for a block or site that sets no part style:
 * the attribute and the CSS are absent.
 *
 * From render version 33 a part can name a class role (`default_role`): the
 * site's first style with that role then styles the part wherever no part
 * style and no style class applies, so a block's buttons look like the
 * site's button style without choosing it on every block. Its rule is
 *
 *   :where(<scope> <selector>):not([class^="s-"],[class*=" s-"]):not(#\#)
 *
 * with specificity (1,1,0): above the block's own CSS, below a part style.
 */

import type { BreakpointWidths } from './breakpoints.js';
import { parseColor, type TextUse } from './contrast.js';
import { closestFieldNames } from './closest-names.js';
import { BUTTON_ROLE_DEFAULT_RENDER_VERSION, BUTTON_SURFACE_COLORS_RENDER_VERSION, LATEST_RENDER_VERSION, OWN_PALETTE_RENDER_VERSION, PART_SCOPE_ROOTS_RENDER_VERSION, resolveRenderVersion } from './render-version.js';
import {
  COLOR_TOKENS,
  STYLE_ELEMENT_ROLES,
  STYLE_ID_PATTERN,
  STYLE_TARGETS,
  resolveStyleColor,
  styleContrastReport,
  styleRules,
  surfaceToneOfBlock,
  validateSiteStyle,
  type SiteColors,
  type SiteStyle,
  type StyleContrastSurface,
  type StyleTarget,
} from './site-styles.js';
import type { Block, BlockType, FieldDefinition } from './types.js';

export interface BlockPart {
  /** Stable name, unique within the block type: a-z, 0-9 and _ (max 32), starting with a letter. */
  name: string;
  /** Shown in the editor, e.g. "Primary button". */
  label: string;
  /**
   * CSS selector of the part's element(s), relative to the block root, e.g.
   * `.block-hero-heading` or `a`. Simple selectors only: tags, classes,
   * attributes, structural pseudo-classes and combinators (see
   * `blockPartSelectorError`). A leading `>` starts at the block root's
   * children (`> .block-columns-col`): in a container block, anchor it that
   * way so it never reaches a nested block's elements.
   */
  selector: string;
  /** The kind of style that fits the part; pickers and checks list only styles with this target. */
  target: StyleTarget;
  /**
   * The block's own `style` field that already chooses this part's style per
   * instance (e.g. core/heading `eyebrow_style_id`). `part_styles` does not
   * take such a part; a site-wide part style still applies when the field is
   * empty.
   */
  style_field?: string;
  /** Text colour the block's CSS gives the part (a colour token), for contrast checks. Default: `text`. */
  color?: string;
  /** Background the block's CSS puts behind the part (a colour token), for contrast checks. Default: the site background. */
  background?: string;
  /** Block field holding the instance's background colour behind the part (e.g. core/hero `background`). */
  background_field?: string;
  /** The part holds no text of its own (an overlay, a layout wrapper): its style is not checked for text contrast. */
  decorative?: boolean;
  /** The part exists from this render version (older output has no such element). */
  min_render_version?: number;
  /** The part exists up to this render version (newer output has no such element). */
  max_render_version?: number;
  /**
   * Render version 33: the class role whose first style in the site's
   * library styles the part when no part style or style class applies.
   * A list chooses the role by attributes of the block root, e.g. a
   * button's variant.
   */
  default_role?: PartDefaultRole | BlockPartDefaultRole[];
}

/** Class roles a part can take by default (render version 33). */
export const PART_DEFAULT_ROLES = ['button', 'button_secondary'] as const;
export type PartDefaultRole = typeof PART_DEFAULT_ROLES[number];

export interface BlockPartDefaultRole {
  role: PartDefaultRole;
  /** Attributes of the block root this role needs, e.g. `[data-variant="primary"]`. */
  when?: string;
  /** Background behind the part in this case (a colour token), for contrast checks. Default: the part's own. */
  background?: string;
}

const DEFAULT_ROLE_WHEN = /^(?:\[data-[a-z][a-z0-9-]{0,31}="[a-z0-9_-]{0,32}"\]){1,4}$/;

/** A part's default roles as a list (empty without `default_role`). */
export function partDefaultRoles(part: Pick<BlockPart, 'default_role'>): BlockPartDefaultRole[] {
  if (typeof part.default_role === 'string') return [{ role: part.default_role }];
  return Array.isArray(part.default_role) ? part.default_role : [];
}

export const BLOCK_PART_NAME_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;
export const MAX_BLOCK_PARTS = 16;
export const PART_STYLES_FIELD = 'part_styles';

/** The field every block type with instance-stylable parts gets. */
export const PART_STYLES_FIELD_DEFINITION: FieldDefinition = {
  name: PART_STYLES_FIELD,
  type: 'part_styles',
  label: 'Part styles',
  help: 'A named style for parts of this block. Empty uses the site-wide style for the part, if any, else the block\'s own look.',
  editor_group: 'appearance',
};

const ATTRIBUTE = String.raw`\[[a-z][a-z0-9_-]*(?:[~|^$*]?="[\w./:#-]*")?\]`;
const PSEUDO = String.raw`:(?:first-child|last-child|first-of-type|last-of-type|only-child|only-of-type|(?:nth-child|nth-of-type|nth-last-child)\((?:odd|even|-?\d*n(?:[+-]\d+)?|\d+)\))`;
const COMPOUND = new RegExp(String.raw`^(?:[a-z][a-z0-9-]*)?(?:\.[a-zA-Z_][\w-]*|${ATTRIBUTE}|${PSEUDO})*$`);
const MAX_SELECTOR_LENGTH = 200;

/**
 * Why a part selector is unsafe or unsupported, or null. Generated CSS
 * embeds it inside `:where(…)`, so it must be plain selector text: no
 * braces, at-rules, comments, escapes, pseudo-elements or state
 * pseudo-classes (hover and focus come from the style), at most four
 * comma-separated selectors of at most six compounds. A selector may start
 * with `>`: a child of the block root.
 */
export function blockPartSelectorError(selector: unknown): string | null {
  if (typeof selector !== 'string' || !selector.trim()) return 'selector is required';
  if (selector.length > MAX_SELECTOR_LENGTH) return `selector is limited to ${MAX_SELECTOR_LENGTH} characters`;
  if (/[{};@\\<'`]|\/\*|::/.test(selector)) return 'selector may not contain braces, ";", "@", "\\", comments, markup or pseudo-elements';
  const items = selector.split(',');
  if (items.length > 4) return 'selector lists at most four selectors';
  for (const item of items) {
    const tokens = selectorTokens(item);
    if (!tokens.length) return 'selector has an empty item';
    let compounds = 0;
    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index]!;
      if (['>', '+', '~'].includes(token)) {
        // A leading `>` anchors at the block root (a child of it); nothing else may start or end the selector.
        const anchor = index === 0 && token === '>' && tokens.length > 1;
        if ((index === 0 && !anchor) || index === tokens.length - 1 || (index > 0 && ['>', '+', '~'].includes(tokens[index - 1]!))) return `selector "${item.trim()}" has a combinator without an element on both sides`;
        continue;
      }
      if (!token || !COMPOUND.test(token)) return `selector "${item.trim()}" uses "${token}": write tags, .classes, [attributes] and structural pseudo-classes such as :first-child`;
      compounds += 1;
    }
    if (compounds > 6) return `selector "${item.trim()}" nests more than six levels`;
  }
  return null;
}

/** Compounds and combinators of one selector, splitting only outside () and []. */
function selectorTokens(selector: string): string[] {
  const tokens: string[] = [];
  let current = '', depth = 0;
  const flush = () => { if (current) tokens.push(current); current = ''; };
  for (const char of selector.trim()) {
    if (char === '(' || char === '[') depth++;
    if (char === ')' || char === ']') depth--;
    if (depth === 0 && /\s/.test(char)) { flush(); continue; }
    if (depth === 0 && (char === '>' || char === '+' || char === '~')) { flush(); tokens.push(char); continue; }
    current += char;
  }
  flush();
  return tokens;
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * Problems in a block type's `parts`, each as `[path, message]` with a
 * JSON-pointer path. `schema` is the type's fields, for `style_field` and
 * `background_field`.
 */
export function blockPartsProblems(parts: unknown, schema: readonly FieldDefinition[]): Array<[string, string]> {
  if (parts === undefined) return [];
  if (!Array.isArray(parts)) return [['/parts', 'parts must be a list of { name, label, selector, target }.']];
  const problems: Array<[string, string]> = [];
  if (parts.length > MAX_BLOCK_PARTS) problems.push(['/parts', `A block type declares at most ${MAX_BLOCK_PARTS} parts.`]);
  const names = new Set<string>();
  const known = new Set(['name', 'label', 'selector', 'target', 'style_field', 'color', 'background', 'background_field', 'decorative', 'min_render_version', 'max_render_version', 'default_role']);
  parts.forEach((part, index) => {
    const at = `/parts/${index}`;
    if (!isRecord(part)) { problems.push([at, 'Each part must be an object with name, label, selector and target.']); return; }
    for (const key of Object.keys(part)) if (!known.has(key)) problems.push([`${at}/${key}`, `Unknown part property "${key}".`]);
    if (typeof part.name !== 'string' || !BLOCK_PART_NAME_PATTERN.test(part.name)) problems.push([`${at}/name`, 'Part names are lowercase letters, digits and "_" (max 32), starting with a letter.']);
    else if (names.has(part.name)) problems.push([`${at}/name`, `Part "${part.name}" appears twice.`]);
    else names.add(part.name);
    if (typeof part.label !== 'string' || !part.label.trim() || part.label.length > 60) problems.push([`${at}/label`, 'label must be text up to 60 characters.']);
    const selectorError = blockPartSelectorError(part.selector);
    if (selectorError) problems.push([`${at}/selector`, `${selectorError}.`]);
    if (!(STYLE_TARGETS as readonly unknown[]).includes(part.target)) problems.push([`${at}/target`, `target must be one of ${STYLE_TARGETS.join(', ')}.`]);
    if (part.style_field !== undefined && !schema.some(field => field.name === part.style_field && field.type === 'style')) problems.push([`${at}/style_field`, 'style_field must name a style field of this block type.']);
    if (part.background_field !== undefined && !schema.some(field => field.name === part.background_field && field.type === 'color')) problems.push([`${at}/background_field`, 'background_field must name a colour field of this block type.']);
    for (const key of ['color', 'background'] as const) {
      if (part[key] !== undefined && !(COLOR_TOKENS as readonly unknown[]).includes(part[key])) problems.push([`${at}/${key}`, `${key} must be a colour token (${COLOR_TOKENS.join(', ')}).`]);
    }
    if (part.decorative !== undefined && typeof part.decorative !== 'boolean') problems.push([`${at}/decorative`, 'decorative must be true or false.']);
    if (part.min_render_version !== undefined && (!Number.isInteger(part.min_render_version) || (part.min_render_version as number) < 1)) problems.push([`${at}/min_render_version`, 'min_render_version must be a whole number from 1.']);
    if (part.max_render_version !== undefined && (!Number.isInteger(part.max_render_version) || (part.max_render_version as number) < 1)) problems.push([`${at}/max_render_version`, 'max_render_version must be a whole number from 1.']);
    else if (part.max_render_version !== undefined && part.min_render_version !== undefined && (part.max_render_version as number) < (part.min_render_version as number)) problems.push([`${at}/max_render_version`, 'max_render_version must not be below min_render_version.']);
    if (part.default_role !== undefined) {
      const roles = `${PART_DEFAULT_ROLES.join(' or ')}`;
      const entries = typeof part.default_role === 'string' ? [{ role: part.default_role }] : part.default_role;
      if (!Array.isArray(entries) || !entries.length || entries.length > 4) problems.push([`${at}/default_role`, `default_role must be ${roles}, or a list of up to 4 { role, when, background }.`]);
      else entries.forEach((entry, i) => {
        const path = typeof part.default_role === 'string' ? `${at}/default_role` : `${at}/default_role/${i}`;
        if (!isRecord(entry)) { problems.push([path, 'Each default role must be an object with role.']); return; }
        for (const key of Object.keys(entry)) if (!['role', 'when', 'background'].includes(key)) problems.push([`${path}/${key}`, `Unknown default role property "${key}".`]);
        if (!(PART_DEFAULT_ROLES as readonly unknown[]).includes(entry.role)) problems.push([typeof part.default_role === 'string' ? path : `${path}/role`, `role must be ${roles}.`]);
        if (entry.when !== undefined && (typeof entry.when !== 'string' || !DEFAULT_ROLE_WHEN.test(entry.when))) problems.push([`${path}/when`, 'when must be up to 4 root attributes such as [data-variant="primary"].']);
        if (entry.background !== undefined && !(COLOR_TOKENS as readonly unknown[]).includes(entry.background)) problems.push([`${path}/background`, `background must be a colour token (${COLOR_TOKENS.join(', ')}).`]);
      });
    }
  });
  return problems;
}

/**
 * A part selector relative to an element, for `element.querySelectorAll`:
 * each item scoped with `:scope`, so a leading `>` means a child of that
 * element, as in the generated CSS.
 */
export function blockPartQuery(selector: string): string {
  return selector.split(',').map(item => `:scope ${item.trim()}`).join(', ');
}

/** Parts of a type that exist at a render version. */
export function blockPartsAt(type: Pick<BlockType, 'parts'>, renderVersion?: number): BlockPart[] {
  const version = resolveRenderVersion(renderVersion);
  return (type.parts ?? []).filter(part => (!part.min_render_version || part.min_render_version <= version) && (!part.max_render_version || version <= part.max_render_version));
}

/** Parts an instance chooses through `part_styles`: those without a style field of their own. */
export function instanceStyleParts(type: Pick<BlockType, 'parts'>, renderVersion?: number): BlockPart[] {
  return blockPartsAt(type, renderVersion).filter(part => !part.style_field);
}

/** The type's schema with the `part_styles` field when it has parts an instance can style. */
export function withPartStylesField<T extends Pick<BlockType, 'parts' | 'schema'>>(type: T): T {
  const needs = (type.parts ?? []).some(part => !part.style_field);
  const has = type.schema.some(field => field.name === PART_STYLES_FIELD);
  if (needs === has) return type;
  return { ...type, schema: needs ? [...type.schema, PART_STYLES_FIELD_DEFINITION] : type.schema.filter(field => field.name !== PART_STYLES_FIELD) };
}

/** `core/rich_heading.link`. */
export function blockPartRef(typeId: string, part: string): string {
  return `${typeId}.${part}`;
}

/** `{ type, part }` for a `<block type>.<part>` reference, or null. */
export function parseBlockPartRef(ref: string): { type: string; part: string } | null {
  const dot = ref.lastIndexOf('.');
  if (dot <= 0) return null;
  return { type: ref.slice(0, dot), part: ref.slice(dot + 1) };
}

type Registry = ReadonlyMap<string, BlockType> | Record<string, BlockType>;
const lookup = (registry: Registry, id: string): BlockType | undefined => registry instanceof Map ? registry.get(id) : (registry as Record<string, BlockType>)[id];
const registryTypes = (registry: Registry): BlockType[] => registry instanceof Map ? [...registry.values()] : Object.values(registry as Record<string, BlockType>);

/**
 * The type whose parts a block of `type` renders: the type itself, or for an
 * alias (`expand_to`, e.g. core/gallery) the type it expands to.
 */
export function partsTypeOf(type: BlockType | undefined, registry: Registry): BlockType | undefined {
  let current = type;
  for (let depth = 0; current?.expand_to && !current.parts?.length && depth < 5; depth++) current = lookup(registry, current.expand_to.target);
  return current;
}

/** Every declared part in a registry, keyed by reference. */
export function blockPartIndex(registry: Registry): Map<string, { type: BlockType; part: BlockPart }> {
  const index = new Map<string, { type: BlockType; part: BlockPart }>();
  for (const type of registryTypes(registry)) for (const part of type.parts ?? []) index.set(blockPartRef(type.id, part.name), { type, part });
  return index;
}

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const NOT_STYLED = ':not([class^="s-"],[class*=" s-"])';
const BOOST = ':not(#\\#):not(#\\#)';

/**
 * The selector a part style uses: site-wide (`instanceStyle` omitted), or
 * for instances that chose `instanceStyle` for the part. Null when the type
 * or part cannot be addressed safely.
 */
/**
 * Roots of template types whose markup does not carry data-block="<name>":
 * the selector their part styles are scoped by from render version 37.
 * Earlier render versions keep `[data-block="<name>"]`, which matches nothing
 * for these types, so their published output is unchanged.
 */
const PART_SCOPE_ROOTS: Readonly<Record<string, string>> = {
  'template/page_author': '[data-block="page-author"]',
  'template/page_breadcrumbs': '[data-block="breadcrumbs"]',
  'template/site_logo': '[data-block="site-logo"]',
  // Its root is data-block="image", as an Image block's; data-template-block (render version 16) tells them apart.
  'template/page_featured_image': '[data-template-block="page_featured_image"]',
};

/**
 * Whether part styles of `typeId` match nothing at `renderVersion`: a type
 * in PART_SCOPE_ROOTS below PART_SCOPE_ROOTS_RENDER_VERSION. Its output is
 * kept as it is (byte-stable); writes report it as the warning
 * `part_style_needs_render_version` instead.
 */
export function partStylesNeedRenderVersion(typeId: string, renderVersion: number | undefined): boolean {
  return Object.hasOwn(PART_SCOPE_ROOTS, typeId) && resolveRenderVersion(renderVersion) < PART_SCOPE_ROOTS_RENDER_VERSION;
}

/** How to get there: preview the upgrade, then apply it. */
const PART_SCOPE_UPGRADE = `Preview the upgrade first (get_preview_link render_version: ${PART_SCOPE_ROOTS_RENDER_VERSION}), then set render version ${PART_SCOPE_ROOTS_RENDER_VERSION} under Site settings › Advanced or with update_site_settings render_version: ${PART_SCOPE_ROOTS_RENDER_VERSION}.`;

/**
 * The `part_style_needs_render_version` notes for a style whose `parts` list
 * a part of such a type: one per part, naming the style and the part.
 */
export function stylePartRenderVersionWarnings(style: Pick<SiteStyle, 'name' | 'parts'>, renderVersion: number | undefined, registry?: Registry): string[] {
  const version = resolveRenderVersion(renderVersion);
  return (style.parts ?? []).flatMap(ref => {
    const parsed = parseBlockPartRef(ref);
    if (!parsed || !partStylesNeedRenderVersion(parsed.type, version)) return [];
    const type = registry ? lookup(registry, parsed.type) : undefined;
    const block = type?.label ? `${type.label} (${parsed.type})` : parsed.type;
    return [`part_style_needs_render_version: ${style.name}: parts: ${ref} matches nothing on this site. The ${parsed.part} part of ${block} blocks takes part styles from render version ${PART_SCOPE_ROOTS_RENDER_VERSION}; the site renders at render version ${version}, so its pages look as if the style were not chosen. ${PART_SCOPE_UPGRADE}`];
  });
}

/** The selector of a type's root element that part styles are scoped by. */
export function blockPartScope(type: Pick<BlockType, 'name'> & Partial<Pick<BlockType, 'id'>>, renderVersion?: number): string {
  // A form's markup has no data-block; its parts exist from render version 41 only.
  if (type.id === 'core/form') return '[data-tr-form]';
  const root = type.id !== undefined && resolveRenderVersion(renderVersion) >= PART_SCOPE_ROOTS_RENDER_VERSION ? PART_SCOPE_ROOTS[type.id] : undefined;
  return root ?? `[data-block="${type.name}"]`;
}

export function blockPartSelector(type: Pick<BlockType, 'name'> & Partial<Pick<BlockType, 'id'>>, part: BlockPart, instanceStyle?: string, renderVersion?: number): string | null {
  if (!NAME.test(type.name) || !BLOCK_PART_NAME_PATTERN.test(part.name) || blockPartSelectorError(part.selector)) return null;
  if (instanceStyle !== undefined && !STYLE_ID_PATTERN.test(instanceStyle)) return null;
  const scope = `${blockPartScope(type, renderVersion)}${instanceStyle === undefined ? `:not([data-part-${part.name}])` : `[data-part-${part.name}="${instanceStyle}"]`}`;
  const list = part.selector.split(',').map(item => `${scope} ${item.trim().replace(/\s+/g, ' ')}`).join(',');
  return `:where(${list})${NOT_STYLED}${BOOST}`;
}

/** The valid `part_styles` of an instance: part name → style id, for parts the instance may style. */
export function instancePartStyles(type: Pick<BlockType, 'parts'>, data: unknown, renderVersion?: number): Array<[BlockPart, string]> {
  const parts = instanceStyleParts(type, renderVersion);
  // A type without instance parts has no part_styles field; never read the key.
  if (!parts.length) return [];
  const value = isRecord(data) ? data[PART_STYLES_FIELD] : undefined;
  if (!isRecord(value)) return [];
  return parts.flatMap(part => {
    const id = value[part.name];
    return typeof id === 'string' && STYLE_ID_PATTERN.test(id) ? [[part, id] as [BlockPart, string]] : [];
  });
}

/** Root attributes that mark an instance's own part styles (`data-part-<part>="<style id>"`). Empty without choices. */
export function partStyleAttributes(type: Pick<BlockType, 'parts'>, data: unknown, renderVersion?: number): Record<string, string> {
  return Object.fromEntries(instancePartStyles(type, data, renderVersion).map(([part, id]) => [`data-part-${part.name}`, id]));
}

const isClassStyle = (style: SiteStyle) => !(STYLE_ELEMENT_ROLES as readonly string[]).includes(style.role ?? '');
/** Whether a style may be chosen for a part. */
export function styleFitsPart(style: Pick<SiteStyle, 'role' | 'targets'>, part: Pick<BlockPart, 'target'>): boolean {
  return isClassStyle(style as SiteStyle) && style.targets.includes(part.target);
}

export interface BlockPartStylesCssOptions {
  /** The site style library (re-validated: stored data is rendered into a <style> element). */
  styles: readonly unknown[] | undefined;
  breakpoints: BreakpointWidths;
  renderVersion?: number;
  /**
   * The site palette. From render version 37, with it, button part styles
   * also get their dark-surface colours on a page that has a dark section
   * or container (`hasDarkSurface`).
   */
  colors?: SiteColors;
}

/** Block types that can be a surface for the buttons in them (render version 37, `surface_tone`). */
export const SURFACE_BLOCK_TYPES: readonly string[] = ['core/section', 'core/container', 'core/hero', 'core/cta'];

/**
 * Whether a block tree has a section, container, hero or call to action that
 * is a dark surface for buttons (surfaceToneOfBlock): only then does a page
 * need the button part styles' dark-surface rules.
 */
export function hasDarkSurface(blocks: readonly Block[], colors: SiteColors, renderVersion: number, depth = 0): boolean {
  if (depth > 50) return false;
  return blocks.some(block => !!block && typeof block === 'object' && (
    (SURFACE_BLOCK_TYPES.includes(block.type) && surfaceToneOfBlock(block.type, block.data ?? {}, colors, renderVersion) === 'dark')
    || (Array.isArray(block.children) && hasDarkSurface(block.children, colors, renderVersion, depth + 1))
    || (Array.isArray(block.slots) && block.slots.some(slot => Array.isArray(slot) && hasDarkSurface(slot, colors, renderVersion, depth + 1)))));
}

/** Instance part choices in a tree: blocks, their children and slots, and repeater item data. */
function collectInstanceChoices(blocks: readonly Block[], registry: Registry, renderVersion: number | undefined, out: Map<string, { type: BlockType; part: BlockPart; style: string }>, depth = 0): void {
  if (depth > 50) return;
  const add = (type: BlockType | undefined, data: unknown) => {
    if (!type?.parts?.length) return;
    for (const [part, style] of instancePartStyles(type, data, renderVersion)) out.set(`${type.id}|${part.name}|${style}`, { type, part, style });
  };
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue;
    const type = lookup(registry, block.type);
    add(partsTypeOf(type, registry), block.data);
    // Repeater items render as their item block with item_overrides merged in.
    const itemId = block.data?.item_block ?? type?.expand_to?.defaults?.item_block;
    const itemType = typeof itemId === 'string' ? lookup(registry, itemId) : undefined;
    if (itemType?.parts?.length) {
      add(itemType, block.data?.item_overrides);
      if (Array.isArray(block.data?.items)) for (const row of block.data.items as unknown[]) add(itemType, row);
    }
    if (Array.isArray(block.children)) collectInstanceChoices(block.children, registry, renderVersion, out, depth + 1);
    if (Array.isArray(block.slots)) for (const slot of block.slots) if (Array.isArray(slot)) collectInstanceChoices(slot, registry, renderVersion, out, depth + 1);
  }
}

/**
 * CSS for block part styles on one page: the site-wide part styles of the
 * block types in `typeIds`, and the part styles the blocks in `blocks`
 * chose. Empty when the site sets none, so existing output is unchanged.
 * Emitted with the block CSS (`collectBlockAssets`), on published pages
 * and in previews alike.
 */
export function blockPartStylesCss(blocks: readonly Block[], registry: Registry, typeIds: Iterable<string>, opts: BlockPartStylesCssOptions): string {
  const styles = (Array.isArray(opts.styles) ? opts.styles : []).flatMap(value => validateSiteStyle(value, { colorNames: (opts.renderVersion ?? 1) >= OWN_PALETTE_RENDER_VERSION ? 'any' : undefined }).style ?? []).filter(isClassStyle);
  if (!styles.length) return '';
  const byId = new Map(styles.map(style => [style.id, style]));
  const present = new Set(typeIds);
  // Render version 37: dark-surface rules only on a page that has a dark surface.
  const surfaceColors = opts.colors && resolveRenderVersion(opts.renderVersion) >= BUTTON_SURFACE_COLORS_RENDER_VERSION && hasDarkSurface(blocks, opts.colors, resolveRenderVersion(opts.renderVersion)) ? opts.colors : undefined;
  const defaults = defaultRolePartRules(styles, registry, present, opts, surfaceColors);
  // Where two parts of a type overlap (a menu's links and its current link),
  // the part declared later wins: rules are ordered by part, not by style.
  const entries: Array<{ type: string; index: number; scope: number; key: string; rules: string[] }> = [];
  const indexOf = (type: BlockType, part: BlockPart) => (type.parts ?? []).indexOf(part);
  for (const style of styles) {
    for (const ref of style.parts ?? []) {
      const parsed = parseBlockPartRef(ref);
      if (!parsed || !present.has(parsed.type)) continue;
      const type = lookup(registry, parsed.type);
      const part = type && blockPartsAt(type, opts.renderVersion).find(candidate => candidate.name === parsed.part);
      if (!type || !part || !styleFitsPart(style, part)) continue;
      const selector = blockPartSelector(type, part, undefined, opts.renderVersion);
      if (selector) entries.push({ type: type.id, index: indexOf(type, part), scope: 0, key: '', rules: styleRules(style, [selector], opts.breakpoints, opts.renderVersion, surfaceColors) });
    }
  }
  const choices = new Map<string, { type: BlockType; part: BlockPart; style: string }>();
  collectInstanceChoices(blocks, registry, opts.renderVersion, choices);
  for (const { type, part, style: id } of choices.values()) {
    const style = byId.get(id);
    if (!style || !styleFitsPart(style, part)) continue;
    const selector = blockPartSelector(type, part, id, opts.renderVersion);
    if (selector) entries.push({ type: type.id, index: indexOf(type, part), scope: 1, key: id, rules: styleRules(style, [selector], opts.breakpoints, opts.renderVersion, surfaceColors) });
  }
  // Stable: site-wide entries keep the library order among themselves.
  entries.sort((a, b) => a.type.localeCompare(b.type) || a.index - b.index || a.scope - b.scope || a.key.localeCompare(b.key));
  const rules = entries.flatMap(entry => entry.rules);
  return [...defaults, ...rules].join('\n');
}

/**
 * Render version 33: rules that give parts with a `default_role` the site's
 * first style with that role, for the types in `present`. A part a site-wide
 * part style reaches is skipped (the part style replaces the role entirely),
 * an instance's own choice (`data-part-<part>`) and a style class on the
 * element are excluded by the selector. Where the style draws a border and
 * no shadow, the block's own inset outline is removed so it is not doubled.
 */
function defaultRolePartRules(styles: readonly SiteStyle[], registry: Registry, present: ReadonlySet<string>, opts: BlockPartStylesCssOptions, surfaceColors?: SiteColors): string[] {
  if (resolveRenderVersion(opts.renderVersion) < BUTTON_ROLE_DEFAULT_RENDER_VERSION) return [];
  const byRole = new Map<string, SiteStyle>();
  for (const style of styles) if (style.role && (PART_DEFAULT_ROLES as readonly string[]).includes(style.role) && !byRole.has(style.role)) byRole.set(style.role, style);
  if (!byRole.size) return [];
  const partStyled = new Set(styles.flatMap(style => style.parts ?? []));
  const rules: string[] = [];
  for (const id of [...present].sort()) {
    const type = lookup(registry, id);
    if (!type || !NAME.test(type.name)) continue;
    for (const part of blockPartsAt(type, opts.renderVersion)) {
      if (partStyled.has(blockPartRef(type.id, part.name)) || blockPartSelectorError(part.selector)) continue;
      for (const entry of partDefaultRoles(part)) {
        const style = byRole.get(entry.role);
        if (!style || !BLOCK_PART_NAME_PATTERN.test(part.name) || (entry.when !== undefined && !DEFAULT_ROLE_WHEN.test(entry.when))) continue;
        const scope = `${blockPartScope(type, opts.renderVersion)}${entry.when ?? ''}:not([data-part-${part.name}])`;
        const selector = `:where(${part.selector.split(',').map(item => `${scope} ${item.trim().replace(/\s+/g, ' ')}`).join(',')})${NOT_STYLED}:not(#\\#)`;
        if (style.base.border && !style.base.shadow) rules.push(`${selector}{box-shadow:none}`);
        rules.push(...styleRules(style, [selector], opts.breakpoints, opts.renderVersion, surfaceColors));
      }
    }
  }
  return rules;
}

// ── Checks ──────────────────────────────────────────────────────────────

/** How a part's text is read, for the contrast it needs; null for parts without text. */
export function partTextUse(part: Pick<BlockPart, 'target' | 'decorative'>): TextUse | null {
  if (part.target === 'image' || part.decorative) return null;
  return part.target === 'heading' || part.target === 'button' ? 'content' : 'body';
}

/**
 * The background an instance sets behind a part (its `background_field`), as
 * the contrast check reads it: a colour or palette name as written, and
 * `var(--color-primary)` as `primary`. Theme colour names and the site's own
 * colour names resolve against the site palette when measured
 * (`resolveStyleColor`), so `primary` is checked like its hex value. Undefined
 * when the field is empty or transparent: the part's own background applies.
 */
export function partInstanceBackground(part: Pick<BlockPart, 'background_field'>, data?: Record<string, unknown>): string | undefined {
  const value = part.background_field ? data?.[part.background_field] : undefined;
  if (typeof value !== 'string' || !value.trim() || value.trim() === 'transparent') return undefined;
  const variable = value.trim().match(/^var\(--color-([a-z][a-z0-9-]*)\s*(?:,[^)]*)?\)$/i);
  return variable ? variable[1].toLowerCase().replaceAll('-', '_') : value.trim();
}

/**
 * Where a part's text sits, for `styleContrastReport({ surfaces })`: the
 * part's own colours, or the instance's background field when it is set.
 * Null for parts without text.
 */
export function partContrastSurface(type: Pick<BlockType, 'id'>, part: BlockPart, data?: Record<string, unknown>): StyleContrastSurface | null {
  const use = partTextUse(part);
  if (!use) return null;
  const background = partInstanceBackground(part, data) ?? part.background;
  return { label: blockPartRef(type.id, part.name), use, ...(part.color ? { color: part.color } : {}), ...(background ? { background } : {}) };
}

/** Contrast surfaces of the parts a site-wide style applies to. */
export function stylePartSurfaces(style: Pick<SiteStyle, 'parts'>, registry: Registry): StyleContrastSurface[] {
  const index = blockPartIndex(registry);
  return (style.parts ?? []).flatMap(ref => {
    const found = index.get(ref);
    const surface = found && partContrastSurface(found.type, found.part);
    return surface ? [surface] : [];
  });
}

/**
 * Render version 33: contrast surfaces of the parts a style reaches as the
 * site's first style with a part default role (`default_role`). Empty for
 * other styles and older versions.
 */
export function styleDefaultRoleSurfaces(style: Pick<SiteStyle, 'id' | 'role'>, library: readonly Pick<SiteStyle, 'id' | 'role' | 'parts'>[], registry: Registry, renderVersion?: number): StyleContrastSurface[] {
  if (resolveRenderVersion(renderVersion) < BUTTON_ROLE_DEFAULT_RENDER_VERSION || !style.role || !(PART_DEFAULT_ROLES as readonly string[]).includes(style.role)) return [];
  if (library.find(candidate => candidate.role === style.role)?.id !== style.id) return [];
  const partStyled = new Set(library.flatMap(candidate => candidate.parts ?? []));
  return registryTypes(registry).flatMap(type => blockPartsAt(type, renderVersion).flatMap(part => {
    if (partStyled.has(blockPartRef(type.id, part.name))) return [];
    return partDefaultRoles(part).filter(entry => entry.role === style.role).flatMap(entry => {
      const surface = partContrastSurface(type, part);
      if (!surface) return [];
      return [{ ...surface, label: `${surface.label}${entry.when ?? ''}`, ...(entry.background ? { background: entry.background } : {}) }];
    });
  }));
}

/**
 * Why a style's `parts` cannot be saved on this site: a reference no block
 * type declares (with the closest ones), or a part whose kind the style does
 * not target.
 */
export function stylePartErrors(style: Pick<SiteStyle, 'name' | 'targets' | 'parts' | 'role'>, registry: Registry): string[] {
  if (!style.parts?.length) return [];
  const index = blockPartIndex(registry);
  const errors: string[] = [];
  for (const ref of style.parts) {
    const found = index.get(ref);
    if (!found) {
      const parsed = parseBlockPartRef(ref);
      const type = parsed && lookup(registry, parsed.type);
      const suggestions = type?.parts?.length ? closestFieldNames(parsed!.part, type.parts.map(part => part.name)).map(name => blockPartRef(type.id, name)) : closestFieldNames(ref, index.keys());
      const own = type?.parts?.length ? ` ${type.id} has the parts ${type.parts.map(part => part.name).join(', ')}.` : type ? ` ${type.id} declares no parts.` : '';
      errors.push(`parts: ${ref} is not a block part.${own}${suggestions.length ? ` Did you mean ${suggestions.join(', ')}?` : ' read_block_type lists a block\'s parts.'}`);
      continue;
    }
    if (!style.targets.includes(found.part.target)) errors.push(`parts: ${ref} is a ${found.part.target} part, and ${style.name} does not target ${found.part.target}. Add "${found.part.target}" to its targets.`);
  }
  return errors;
}

export interface PartStyleIssue {
  code: 'unknown_style' | 'style_target_mismatch' | 'part_style_contrast' | 'part_style_needs_render_version';
  block_id?: string;
  block_type: string;
  /** e.g. `data.part_styles.link` */
  path: string;
  part: string;
  style_id: string;
  /** Styles that fit the part, closest first. */
  suggestions?: string[];
  message: string;
}

export interface PartStyleCheckOptions {
  /** Path prefix of the block data, e.g. `data` or `blocks[2].data`. */
  path?: string;
  background?: string;
  /** Include global bindings when a full tree supplies surface context. */
  includeGlobal?: boolean;
  /** Contrast: the site palette and render version. Without it, contrast is not checked. */
  contrast?: { colors: SiteColors; renderVersion?: number };
  /**
   * The site's render version. With it, a block's own part style choice on a
   * type whose part styles match nothing at that version is a
   * `part_style_needs_render_version` warning (partStylesNeedRenderVersion).
   * Site-wide bindings are reported when the style is saved instead.
   */
  renderVersion?: number;
}

/**
 * What is wrong with an instance's `part_styles` against the site's styles:
 * a style id the library does not have or one of another kind (errors, with
 * the styles that fit), and, with `contrast`, text that is unreadable on the
 * part's background. Unknown part names are `unknown_field`
 * (block-unknown-fields.ts) and malformed values `field_type_mismatch`
 * (block-field-types.ts). Contrast results below APCA that meet WCAG 2 AA are
 * warnings; failing both is an error, as for saving a style.
 */
export function partStyleIssues(
  block: { id?: unknown; type: string; data?: unknown },
  type: BlockType,
  styles: readonly SiteStyle[],
  options: PartStyleCheckOptions = {},
): { errors: PartStyleIssue[]; warnings: PartStyleIssue[] } {
  const errors: PartStyleIssue[] = [];
  const warnings: PartStyleIssue[] = [];
  const data = isRecord(block.data) ? block.data : {};
  const blockId = typeof block.id === 'string' && block.id ? block.id : undefined;
  const base = options.path ?? 'data';
  const byId = new Map(styles.map(style => [style.id, style]));
  // Every part a choice can name, including parts newer render versions add.
  const choices = new Map<string, [BlockPart,string]>();
  for (const style of options.includeGlobal ? styles : []) for (const part of type.parts ?? []) {
    if (style.parts?.includes(blockPartRef(type.id, part.name)) && styleFitsPart(style, part)) choices.set(part.name, [part,style.id]);
  }
  const own = instancePartStyles(type, data, LATEST_RENDER_VERSION);
  for (const choice of own) choices.set(choice[0].name, choice);
  const unscoped = options.renderVersion !== undefined && partStylesNeedRenderVersion(type.id, options.renderVersion);
  for (const [part, id] of choices.values()) {
    const path = `${base}.${PART_STYLES_FIELD}.${part.name}`;
    const issue = { ...(blockId ? { block_id: blockId } : {}), block_type: type.id, path, part: part.name, style_id: id };
    if (unscoped && own.some(([ownPart]) => ownPart === part)) {
      const version = resolveRenderVersion(options.renderVersion);
      const block = `${type.label ? `${type.label} block` : 'Block'}${blockId ? ` "${blockId}"` : ''} (${type.id})`;
      warnings.push({ ...issue, code: 'part_style_needs_render_version', message: `${path}: ${block} chooses style "${id}" for its ${part.name} part, but that matches nothing on this site: part styles of ${type.id} need render version ${PART_SCOPE_ROOTS_RENDER_VERSION}, and the site renders at render version ${version}, so the page looks as if no style were chosen. ${PART_SCOPE_UPGRADE}` });
    }
    const fitting = styles.filter(style => styleFitsPart(style, part)).map(style => style.id);
    const style = byId.get(id);
    if (!style) {
      const suggestions = closestFieldNames(id, fitting);
      errors.push({ ...issue, code: 'unknown_style', suggestions: suggestions.length ? suggestions : fitting.slice(0, 3), message: `${path}: the site has no style "${id}".${fitting.length ? ` ${part.target} styles: ${(suggestions.length ? suggestions : fitting.slice(0, 5)).join(', ')}.` : ` Create a style that targets ${part.target} first (create_style).`}` });
      continue;
    }
    if (!styleFitsPart(style, part)) {
      errors.push({ ...issue, code: 'style_target_mismatch', suggestions: fitting.slice(0, 3), message: `${path}: "${id}" is not a ${part.target} style (it targets ${style.targets.join(', ') || 'nothing'}).${fitting.length ? ` ${part.target} styles: ${fitting.slice(0, 5).join(', ')}.` : ` Add "${part.target}" to its targets.`}` });
      continue;
    }
    const surface = options.contrast && partContrastSurface(type, part, data);
    if (surface && options.contrast) {
      if (!surface.background && options.background) surface.background = options.background;
      // A background the check cannot measure (a colour-mix, a colour the site lacks, a translucent one) is reported, not taken for the page.
      const own = partInstanceBackground(part, data);
      const measurable = own && parseColor(resolveStyleColor(own, options.contrast.colors, options.contrast.renderVersion));
      if (own && !style.base.background && (!measurable || measurable[3] < 1)) {
        warnings.push({ ...issue, code: 'part_style_contrast', message: `${path}: contrast not checked: the block's background "${own}" is not an opaque colour whose contrast can be measured. Use a hex colour or a colour of the site palette (such as primary) to have it checked.` });
        continue;
      }
      const report = styleContrastReport(style, options.contrast.colors, { renderVersion: options.contrast.renderVersion, surfaces: [surface], surfacesOnly: true });
      for (const message of report.errors) errors.push({ ...issue, code: 'part_style_contrast', message: `${path}: ${message}` });
      for (const message of report.warnings) warnings.push({ ...issue, code: 'part_style_contrast', message: `${path}: ${message}` });
    }
  }
  return { errors, warnings };
}

/** Part style issues anywhere in a block tree (warnings for tree writes). */
export function treePartStyleIssues(value: unknown, registry: Registry, styles: readonly SiteStyle[], options: Omit<PartStyleCheckOptions, 'path'> = {}, root = 'blocks'): PartStyleIssue[] {
  const out: PartStyleIssue[] = [];
  const visit = (node: unknown, path: string, depth: number, inherited?: string) => {
    if (!Array.isArray(node) || depth > 50) return;
    node.forEach((block, index) => {
      if (!isRecord(block) || typeof block.type !== 'string') return;
      const at = `${path}[${index}]`;
      const data = isRecord(block.data) ? block.data : {};
      const named = styles.find(style => style.id === data.style_id)?.base.background;
      const raw = named ?? data.background ?? inherited;
      const background = typeof raw === 'string' ? raw.replace(/^var\(--color-([a-z-]+)\)$/, (_, token: string) => token.replaceAll('-', '_')) : inherited;
      const type = partsTypeOf(lookup(registry, block.type), registry);
      if (type?.parts?.length) {
        const issues = partStyleIssues(block as { type: string }, type, styles, { ...options, includeGlobal: true, background, path: `${at}.data` });
        out.push(...issues.errors, ...issues.warnings);
      }
      visit(block.children, `${at}.children`, depth + 1, background);
      if (Array.isArray(block.slots)) block.slots.forEach((slot, s) => visit(slot, `${at}.slots[${s}]`, depth + 1, background));
    });
  };
  visit(value, root, 0);
  return out;
}
