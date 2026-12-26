import { SLOT_BLOCK_TYPES } from './block-ids.js';
// Write-time warnings: things a caller got wrong that the platform would
// otherwise store, return and build without comment.
//
// `style_overrides: { class: 'x' }` answers 200 with saved: true, stores the
// key, survives the build, survives the deploy, and never reaches the markup —
// because the renderer reads `custom_class`. The only way to find out is to
// measure a rendered pixel. That is a correct-looking success hiding a wrong
// underlying state, and it is the one variety of that the platform can remove
// by itself rather than waiting for someone to notice.
//
// WARNINGS, NOT ERRORS. A write that is mostly right should still land: the
// caller has already lost the round trip, and rejecting the whole tree over one
// misspelled key would cost more than it saves. But the report has to travel in
// the response body, because a caller driving the API cannot read our logs, and
// a warning nobody receives is the same as no warning.

import { STYLE_OVERRIDE_KEYS, type BlockType } from './types.js';
import { blockFieldTypeWarnings } from './block-field-types.js';
import { unknownItemFields, unknownTreeFields } from './block-unknown-fields.js';
import { closestFieldNames } from './closest-names.js';
import { buildCoreBlockRegistry } from './core-blocks.js';
import { tabChoiceLimits, TABS_MAX_CHOICES, TABS_PANEL_COUNT } from './tabs.js';
import { TABS_LINK_CHOICES_RENDER_VERSION } from './render-version.js';
import { CORE_ICON_NAMES, isUnknownIconName } from './icons.js';
import { cssOutsideRules } from './custom-css.js';
import { buttonRuns } from './button-runs.js';

let coreRegistry: Map<string, BlockType> | undefined;

export interface BlockTreeWarning {
  /**
   * `unknown_style`, `style_target_mismatch` and `part_style_contrast` concern a
   * block's `part_styles` and need the site's styles (block-parts.ts
   * `partStyleIssues`); the portal adds them to tree writes.
   * `part_style_needs_render_version` is a block's `part_styles` on a type
   * whose part styles match nothing below render version 37 (Breadcrumbs,
   * Page author, Site logo, Page featured image); it needs the site's render
   * version, and the portal adds it to tree and single-block writes.
   * `consent_embed_without_banner` and `embed_iframe_host_blocked` need the
   * site's settings (consent-embed.ts); the portal adds them to tree and
   * single-block writes. `site_logo_mode_unavailable` needs the site's render
   * version (site-logo.ts); the portal adds it the same way.
   * `navigation_heading_font_small` needs the site's heading family and
   * uploaded fonts (navigation-font.ts); the portal adds it the same way.
   * `site_logo_animation_unusable` needs the animation's file
   * (logo-animation.ts); the portal adds it the same way.
   * `custom_styling_in_text` is styling of its own (`style` attributes, a
   * `<style>` element) in a text a write sent; the portal adds it to tree and
   * single-block writes (custom-styling-warnings.ts). The write is stored.
   */
  code: 'buttons_without_row' | 'ineffective_whole_card_link' | 'site_logo_animation_unusable' | 'unknown_icon' | 'flow_container_background' | 'children_in_slot_block' | 'unknown_style_override' | 'heading_part_as_text' | 'field_type_mismatch' | 'unknown_field' | 'unknown_style' | 'style_target_mismatch' | 'part_style_contrast' | 'part_style_needs_render_version' | 'consent_embed_without_banner' | 'embed_iframe_host_blocked' | 'custom_css_outside_rule' | 'tabs_choices_not_shown' | 'site_logo_mode_unavailable' | 'navigation_heading_font_small' | 'custom_styling_in_text';
  /** The block's id where it has one; a tree may be written before ids exist. */
  block_id?: string;
  /** Path to the offending key, e.g. `blocks[0].style_overrides.class`. */
  path: string;
  /** The key that will be stored and never read (unknown_style_override, unknown_field). */
  key?: string;
  /** The block's type (unknown_field). */
  block_type?: string;
  /** Where the key probably belongs (unknown_field), e.g. `item_overrides.placeholder_background`; styles that fit a part (unknown_style, style_target_mismatch). */
  suggestions?: string[];
  /** The schema field and the type it needs (field_type_mismatch). */
  field?: string;
  expected?: string;
  message: string;
}

/**
 * Unknown `style_overrides` keys anywhere in a block tree.
 *
 * The renderer enumerates the override keys in one place, so an unknown key
 * there is certainly inert. A block's `data` key that no field of its type
 * (or the type it expands to) declares and the renderer does not read is
 * reported as `unknown_field`, with where it probably belongs
 * (block-unknown-fields.ts); a known field whose value has the wrong type is
 * `field_type_mismatch`. Core block types are always known; pass `registry`
 * to include site block types. Blocks of a type the registry does not know
 * are not checked.
 */
export function blockTreeWarnings(value: unknown, root = 'blocks', registry?: ReadonlyMap<string, BlockType>, colorNames?: ReadonlySet<string>): BlockTreeWarning[] {
  const known = new Set<string>(STYLE_OVERRIDE_KEYS);
  const warnings: BlockTreeWarning[] = [];
  const seen = new Set<object>();
  const typed: [{ type: string }, string][] = [];

  const visit = (node: unknown, path: string) => {
    if (!Array.isArray(node)) return;
    node.forEach((block, index) => {
      if (!block || typeof block !== 'object' || Array.isArray(block)) return;
      if (seen.has(block)) return;
      seen.add(block);
      const at = `${path}[${index}]`;
      const overrides = (block as { style_overrides?: unknown }).style_overrides;
      if (overrides && typeof overrides === 'object' && !Array.isArray(overrides)) {
        for (const key of Object.keys(overrides)) {
          if (known.has(key)) continue;
          const id = (block as { id?: unknown }).id;
          warnings.push({
            code: 'unknown_style_override',
            ...(typeof id === 'string' && id ? { block_id: id } : {}),
            path: `${at}.style_overrides.${key}`,
            key,
            message: `style_overrides.${key} is not a style override and will never be applied. Supported keys: ${STYLE_OVERRIDE_KEYS.join(', ')}.`,
          });
        }
        const id = (block as { id?: unknown }).id;
        warnings.push(...blockCustomCssWarnings(overrides, `${at}.style_overrides.custom_css`, typeof id === 'string' && id ? id : undefined));
      }
      const next = node[index + 1] as { type?: unknown } | undefined;
      const label = headingLabelHtml(block as { type?: unknown; data?: { html?: unknown } });
      if (label && next && typeof next === 'object' && (next.type === 'core/heading' || next.type === 'core/rich_heading')) {
        const id = (block as { id?: unknown }).id;
        warnings.push({
          code: 'heading_part_as_text',
          ...(typeof id === 'string' && id ? { block_id: id } : {}),
          path: at,
          message: `This text block only holds the label "${label}" above a heading. Put it in the heading block's eyebrow field and give it a named style instead of classed HTML.`,
        });
      }
      warnings.push(...blockBehaviorWarnings(block as { id?: string; type?: string; data?: Record<string, unknown> }, at));
      if (typeof (block as { type?: unknown }).type === 'string') typed.push([block as { type: string }, at]);
      const children = (block as { children?: unknown }).children;
      if (Array.isArray(children) && children.length && SLOT_BLOCK_TYPES.has(String((block as { type?: unknown }).type))) {
        const id = (block as { id?: unknown }).id;
        warnings.push({
          code: 'children_in_slot_block',
          ...(typeof id === 'string' && id ? { block_id: id } : {}),
          path: `${at}.children`,
          message: `${String((block as { type?: unknown }).type)} shows only its slots. These ${children.length} blocks are saved at the end of slots[0]; put each in the slot (column or panel) where it belongs.`,
        });
      }
      if (children !== undefined) visit(children, `${at}.children`);
      const slots = (block as { slots?: unknown }).slots;
      if (Array.isArray(slots)) slots.forEach((slot, s) => visit(slot, `${at}.slots[${s}]`));
    });
  };

  visit(value, root);
  for (const run of buttonRuns(value, root)) {
    warnings.push({ code: 'buttons_without_row', ...(run.ids[0] ? { block_id: run.ids[0] } : {}), block_type: 'core/button', path: run.path,
      message: `${run.ids.length} buttons follow each other, so they stand under each other. For buttons side by side, put them in a core/container with direction "row", wrap "wrap" and gap "md".${run.in_flow_container ? ' In this container with layout "flow" they also touch each other below render version 43, and its gap does nothing.' : ''}` });
  }
  const types = registry ?? (coreRegistry ??= buildCoreBlockRegistry());
  warnings.push(...unknownTreeFields(value, types, root));
  for (const [block, at] of typed) warnings.push(...unknownItemFields(block, types, { path: `${at}.data` }));
  for (const [block, at] of typed) warnings.push(...unknownIconWarnings(block, types, at));
  warnings.push(...blockFieldTypeWarnings(value, types, root, colorNames));
  return warnings;
}

/** Icon names the core set does not have, on the block and in the items of its lists: the place stays empty. */
export function unknownIconWarnings(block: { id?: unknown; type: string; data?: unknown }, types: ReadonlyMap<string, BlockType>, at: string): BlockTreeWarning[] {
  const data = block.data && typeof block.data === 'object' ? block.data as Record<string, unknown> : {};
  const warning = (value: string, path: string, field: string): BlockTreeWarning => {
    const suggestions = closestFieldNames(value, CORE_ICON_NAMES);
    return {
      code: 'unknown_icon' as const, ...(typeof block.id === 'string' && block.id ? { block_id: block.id } : {}), block_type: block.type,
      path, field, ...(suggestions.length ? { suggestions } : {}),
      message: `There is no icon named "${value}", so nothing is shown.${suggestions.length ? ` Did you mean ${suggestions.join(', ')}?` : ''} Use a name from the icon set (core_icon_names in get_site_capabilities), or an emoji.`,
    };
  };
  return (types.get(block.type)?.schema ?? []).flatMap(field => {
    const value = data[field.name];
    if (field.type === 'icon') return isUnknownIconName(value) ? [warning(value, `${at}.data.${field.name}`, field.name)] : [];
    if (field.type !== 'array' || !Array.isArray(value)) return [];
    const icons = (field.fields ?? []).filter(item => item.type === 'icon').map(item => item.name);
    return value.flatMap((item, index) => !item || typeof item !== 'object' ? [] : icons.flatMap(name => {
      const icon = (item as Record<string, unknown>)[name];
      return isUnknownIconName(icon) ? [warning(icon, `${at}.data.${field.name}[${index}].${name}`, name)] : [];
    }));
  });
}

/** The text of a prose block that is just one short, classed label element. */
function headingLabelHtml(block: { type?: unknown; data?: { html?: unknown } }): string | null {
  if (block.type !== 'core/prose' || typeof block.data?.html !== 'string') return null;
  const match = block.data.html.trim().match(/^<(p|span|div|small|strong)\b[^>]*\bclass="[^"]+"[^>]*>([^<]{1,80})<\/\1>$/i);
  return match ? match[2].trim() || null : null;
}

/**
 * The same check for a single-block write.
 *
 * The tree walker covers page and partial writes, which is where it was first
 * wired in. But the discovery path for this defect was a one-block PATCH —
 * `style_overrides: { class: "moveria-home" }` on a block id — and those routes
 * take the overrides directly, never as a tree, so the warning never reached
 * the route where the mistake is easiest to make.
 *
 * The path names the block rather than an index, because there is no tree for
 * an index to mean anything in.
 */
export function styleOverrideWarnings(
  styleOverrides: unknown,
  blockId?: string,
): BlockTreeWarning[] {
  if (!styleOverrides || typeof styleOverrides !== 'object' || Array.isArray(styleOverrides)) return [];
  const known = new Set<string>(STYLE_OVERRIDE_KEYS);
  return [...Object.keys(styleOverrides)
    .filter((key) => !known.has(key))
    .map((key) => ({
      code: 'unknown_style_override' as const,
      ...(blockId ? { block_id: blockId } : {}),
      path: `${blockId ?? 'block'}.style_overrides.${key}`,
      key,
      message: `style_overrides.${key} is not a style override and will never be applied. Supported keys: ${STYLE_OVERRIDE_KEYS.join(', ')}.`,
    })), ...blockCustomCssWarnings(styleOverrides, `${blockId ?? 'block'}.style_overrides.custom_css`, blockId)];
}

/**
 * A block's `style_overrides.custom_css` with text outside any rule, such as
 * bare declarations (`color: red; padding: 4px`). The page gets a block's CSS
 * as written, not scoped to the block, so browsers drop them. They are not
 * scoped to the block automatically: that would change pages already
 * published. The message shows the rule to write, on the block's class or
 * anchor id where it has one.
 */
export function blockCustomCssWarnings(styleOverrides: unknown, path: string, blockId?: string): BlockTreeWarning[] {
  if (!styleOverrides || typeof styleOverrides !== 'object' || Array.isArray(styleOverrides)) return [];
  const { custom_css: css, custom_class: cls, html_id: anchor } = styleOverrides as Record<string, unknown>;
  if (typeof css !== 'string' || !css.trim()) return [];
  const outside = cssOutsideRules(css);
  if (!outside.length) return [];
  const text = outside.join('; ');
  const sample = text.length > 80 ? `${text.slice(0, 79)}…` : text;
  const className = typeof cls === 'string' ? cls.trim().split(/\s+/)[0] ?? '' : '';
  const id = typeof anchor === 'string' ? anchor.trim().replace(/^#/, '') : '';
  const selector = className ? `.${className}` : id ? `#${id}` : '';
  const fix = selector
    ? `Wrap it in a selector, e.g. ${selector} { ${sample}; }`
    : `Give the block a class (style_overrides.custom_class, e.g. "my-block") and wrap it in that selector: .my-block { ${sample}; }`;
  return [{
    code: 'custom_css_outside_rule',
    ...(blockId ? { block_id: blockId } : {}),
    path,
    key: 'custom_css',
    message: `style_overrides.custom_css has "${sample}" outside any rule, so it never applies: a block's CSS is added to the page as written, not scoped to the block. ${fix}.`,
  }];
}


/** Conflicting presentation choices are reported without discarding content. */
export function blockBehaviorWarnings(block: { id?: string; type?: string; data?: Record<string, unknown> }, path = 'block'): BlockTreeWarning[] {
  const data = block.data ?? {};
  const check = (value: Record<string, unknown>, at: string): BlockTreeWarning[] =>
    value.whole_card_link === true && (String(value.action_label ?? '').trim() || String(value.download_url_field ?? '').trim() || value.title_link === false)
      ? [{ code: 'ineffective_whole_card_link', block_id: block.id, block_type: block.type, path: `${at}.whole_card_link`,
        message: 'The whole-card link needs a linked title and no download link. Up to render version 21 an action_label also turns it off; from render version 22 the action label links to the same page and the whole card stays linked. Remove download_url_field and enable title_link, upgrade the render version, or disable whole_card_link and keep separate links.' }] : [];
  if (block.type === 'core/container' && data.layout === 'flow' && typeof data.background === 'string' && data.background.trim()) {
    return [{ code: 'flow_container_background', block_id: block.id, block_type: block.type, path: `${path}.data.background`, field: 'background',
      message: 'A container with layout "flow" does not show its background colour. Use layout "flex", a container style (style_id), or leave the background out.' }];
  }
  if (block.type === 'core/tabs' && Array.isArray(data.labels) && data.labels.length > TABS_PANEL_COUNT) {
    // Written without a render version: name what each side of TABS_LINK_CHOICES_RENDER_VERSION leaves out.
    const omitted = tabChoiceLimits(data.labels, TABS_LINK_CHOICES_RENDER_VERSION).omitted;
    const names = (indexes: number[]) => indexes.map(index => {
      const label = (data.labels as Array<{ label?: unknown }>)[index]?.label;
      return typeof label === 'string' && label.trim() ? `"${label.trim()}"` : `choice ${index + 1}`;
    }).join(', ');
    const later = data.labels.slice(TABS_PANEL_COUNT).map((_, index) => index + TABS_PANEL_COUNT);
    return [{ code: 'tabs_choices_not_shown', block_id: block.id, block_type: block.type, path: `${path}.data.labels`, field: 'labels',
      message: `This block has ${data.labels.length} choices. On render version ${TABS_LINK_CHOICES_RENDER_VERSION - 1} or earlier only the first ${TABS_PANEL_COUNT} are shown, so ${names(later)} ${later.length === 1 ? 'is' : 'are'} left out. `
        + `From render version ${TABS_LINK_CHOICES_RENDER_VERSION} link choices (href) after the ${TABS_PANEL_COUNT}th are shown too, up to ${TABS_MAX_CHOICES} in all; `
        + (omitted.length ? `${names(omitted)} ${omitted.length === 1 ? 'is' : 'are'} still left out: a choice after the ${TABS_PANEL_COUNT}th needs a direct link (href), since a tab with a panel uses one of the ${TABS_PANEL_COUNT} panels.` : 'all of them are shown there.') }];
  }
  if (block.type === 'core/post_card') return check(data, `${path}.data`);
  if ((block.type === 'core/page_list' || block.type === 'core/repeater') && (!data.item_block || data.item_block === 'core/post_card')) {
    return check((data.item_overrides ?? {}) as Record<string, unknown>, `${path}.data.item_overrides`);
  }
  return [];
}
