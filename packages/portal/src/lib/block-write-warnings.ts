// Write-time checks for single-block writes (add_block / update_block).
//
// Tree writes report through `blockTreeWarnings`; a one-block PATCH never
// sends a tree, so its warnings are assembled here: unknown style override
// keys and field values whose type the block's schema will not render.
//
// Unknown data keys are different: a single-block write names one block and
// its type, so a key no field of that type declares is rejected with where it
// probably belongs (`unknownFieldsBody`). Tree writes only warn about them
// (`unknown_field`), so a bulk write that is mostly right still lands.
import { logSkipped } from './runtime/error-log';
import {
  PART_STYLES_FIELD,
  blockDataTypeWarnings,
  blockBehaviorWarnings,
  blockTreeWarnings,
  buildCoreBlockRegistry,
  consentEmbedBlockWarnings,
  consentEmbedTreeWarnings,
  defaultSiteSettings,
  embedIframeBlockWarnings,
  embedIframeTreeWarnings,
  ownColorNames,
  partStyleIssues,
  partsTypeOf,
  resolveRenderVersion,
  routeOverrideTypeWarnings,
  routeOverridesError,
  siteLogoBlockWarnings,
  siteLogoTreeWarnings,
  treePartStyleIssues,
  validateSiteStyle,
  styleOverrideWarnings,
  unknownBlockDataFields,
  unknownBlockFields,
  unknownIconWarnings,
  unknownItemFields,
  unknownRouteOverrideFields,
  invalidSelectValues,
  navigationHeadingFontWarnings,
  smallNavigationHeadingFont,
  smallNavigationHeadingFonts,
  isConsentGatedEmbed,
  type Block,
  type BlockTreeWarning,
  type BlockType,
  type InvalidFieldValue,
  type PartStyleIssue,
  type SiteColors,
  type SiteStyle,
  type SmallNavigationHeadingFont,
  type UnknownFieldIssue,
} from '@typeroll/shared';
import { findBlock } from './block-mutations';
import { blockCustomStylingWarnings, treeCustomStylingWarnings } from './custom-styling-warnings';
import { logoAnimationValueProblem } from './media/logo-animation';
import { listSiteFonts } from './fonts/font-library';
import { vstore } from './version-store';

type Ctx = { orgId: string; siteId: string; versionId: string };
type Registry = ReadonlyMap<string, BlockType>;

/** Core block types plus the site's own, which override core on a shared id. */
export async function siteBlockRegistry(ctx: Ctx): Promise<Map<string, BlockType>> {
  const registry = buildCoreBlockRegistry();
  try {
    for (const type of await vstore.blockTypes(ctx.orgId, ctx.siteId, ctx.versionId)) if (type?.id) registry.set(type.id, type);
  } catch (error) {
    logSkipped('block-write-warnings/siteBlockRegistry/blockTypes', error);
    // Core types are still checked when the site library cannot be read.
  }
  return registry;
}

/** The written data without the keys a `null` removes. */
function setValues(data: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  return data && Object.fromEntries(Object.entries(data).filter(([, value]) => value !== null));
}

/**
 * Warnings for a write that set `data` and/or `style_overrides` on one block.
 * Only the written data keys are checked, so an older value elsewhere in the
 * block does not repeat on every unrelated write.
 */
export async function singleBlockWriteWarnings(
  ctx: Ctx,
  blocks: Block[],
  blockId: string,
  write: { data?: Record<string, unknown>; style_overrides?: unknown; route_overrides?: unknown },
  registry?: Registry,
): Promise<BlockTreeWarning[]> {
  const warnings: BlockTreeWarning[] = styleOverrideWarnings(write.style_overrides, blockId);
  const data = setValues(write.data);
  const routes = write.route_overrides && typeof write.route_overrides === 'object';
  const found = (data && Object.keys(data).length) || routes ? findBlock(blocks, blockId) : null;
  const colorNames = found ? await siteColorNames(ctx) : undefined;
  if (data && Object.keys(data).length && found) {
    const types = registry ?? await siteBlockRegistry(ctx);
    warnings.push(...blockDataTypeWarnings({ id: blockId, type: found.block.type, data }, types, blockId, colorNames));
    warnings.push(...unknownItemFields({ id: blockId, type: found.block.type, data }, types));
    // An icon name the set does not have, in a field or a list item this write sent.
    warnings.push(...unknownIconWarnings({ id: blockId, type: found.block.type, data }, types, blockId));
    // Styling of its own in a text this write sent; older text in the block is not read.
    warnings.push(...blockCustomStylingWarnings({ id: blockId, type: found.block.type, data }, blockId));
  }
  if (routes && found) {
    // The block after the write holds the route overrides as written.
    warnings.push(...routeOverrideTypeWarnings({ id: blockId, type: found.block.type, data: found.block.data, route_overrides: found.block.route_overrides }, registry ?? await siteBlockRegistry(ctx), blockId, colorNames));
  }
  if (found) {
    const after = { ...found.block, data: { ...found.block.data, ...write.data } };
    warnings.push(...blockBehaviorWarnings(after, blockId));
    // Only when this write turned the gate on, so unrelated edits do not repeat it.
    if (data && Object.hasOwn(data, 'consent') && isConsentGatedEmbed(after.type, after.data)) {
      warnings.push(...consentEmbedBlockWarnings(after, await cookieBannerEnabled(ctx), blockId));
    }
    // An embed's iframe on a host the published page does not allow loads nothing.
    if (data && Object.hasOwn(data, 'html') && after.type === 'core/embed') {
      const hosts = await iframeAllowedHosts(ctx);
      if (hosts !== null) warnings.push(...embedIframeBlockWarnings(after, hosts, blockId));
    }
    // A Site logo's image and text mode needs render version 37; only when this write chose it.
    if (data && Object.hasOwn(data, 'mode') && after.type === 'template/site_logo') {
      const version = await siteRenderVersion(ctx);
      if (version !== null) warnings.push(...siteLogoBlockWarnings(after, version, blockId));
    }
    // A hover animation that will not play; only when this write chose the file.
    if (data && Object.hasOwn(data, 'hover_animation') && after.type === 'template/site_logo') {
      warnings.push(...await logoAnimationWarnings(ctx, [{ id: blockId, path: `${blockId}.data.hover_animation`, value: data.hover_animation }]));
    }
    // Menu links in a narrow or heavy heading font at a small size; only when this write chose the font or size.
    if (data && (Object.hasOwn(data, 'font') || Object.hasOwn(data, 'font_size_px'))) {
      const small = smallNavigationHeadingFont(after, blockId);
      if (small) warnings.push(...await headingFontWarnings(ctx, [small]));
    }
  }
  return warnings;
}

interface NamedAnimation { id?: string; path: string; value: unknown }

/** The hover animations of the Site logos in a block tree. */
function treeLogoAnimations(value: unknown, path = 'blocks'): NamedAnimation[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((block, index) => {
    if (!block || typeof block !== 'object') return [];
    const at = `${path}[${index}]`, { id, type, data, children, slots } = block as Block;
    return [...(type === 'template/site_logo' && data?.hover_animation ? [{ ...(id ? { id } : {}), path: `${at}.data.hover_animation`, value: data.hover_animation }] : []),
      ...treeLogoAnimations(children, `${at}.children`), ...(Array.isArray(slots) ? slots.flatMap((slot, number) => treeLogoAnimations(slot, `${at}.slots[${number}]`)) : [])];
  });
}

/** `site_logo_animation_unusable` for each Site logo whose animation file will not play. The write is saved; the page shows the ordinary logo. */
async function logoAnimationWarnings(ctx: Ctx, found: NamedAnimation[]): Promise<BlockTreeWarning[]> {
  const warnings = await Promise.all(found.slice(0, 10).map(async ({ id, path, value }): Promise<BlockTreeWarning | null> => {
    try {
      const reason = await logoAnimationValueProblem(ctx.orgId, ctx.siteId, value);
      return reason ? { code: 'site_logo_animation_unusable', ...(id ? { block_id: id } : {}), block_type: 'template/site_logo', path, field: 'hover_animation',
        message: `The logo's hover animation will not play, so the ordinary logo is shown. ${reason}` } : null;
    } catch (error) {
      logSkipped('block-write-warnings/logoAnimationWarnings', error);
      return null;
    }
  }));
  return warnings.filter(warning => warning !== null);
}

/** navigation_heading_font_small for the menu links found. The fonts are read only when there are any. */
async function headingFontWarnings(ctx: Ctx, found: SmallNavigationHeadingFont[]): Promise<BlockTreeWarning[]> {
  if (!found.length) return [];
  try {
    const [settings, library] = await Promise.all([vstore.settings(ctx.orgId, ctx.siteId, ctx.versionId), listSiteFonts(ctx.orgId, ctx.siteId)]);
    return navigationHeadingFontWarnings(found, settings?.fonts?.heading ?? defaultSiteSettings.fonts.heading, library);
  } catch (error) {
    logSkipped('block-write-warnings/headingFontWarnings', error);
    // Unknown fonts: no warning rather than a false one.
    return [];
  }
}

/** The site's render version, or null when the settings cannot be read. */
async function siteRenderVersion(ctx: Ctx): Promise<number | null> {
  try {
    return resolveRenderVersion((await vstore.settings(ctx.orgId, ctx.siteId, ctx.versionId))?.render_version);
  } catch (error) {
    logSkipped('block-write-warnings/siteRenderVersion/resolveRenderVersion', error);
    // Unknown settings: no warning rather than a false one.
    return null;
  }
}

/** The site's own colours its colour fields may name (from render version 23), or none when the settings cannot be read. */
async function siteColorNames(ctx: Ctx): Promise<Set<string>> {
  try {
    const settings = await vstore.settings(ctx.orgId, ctx.siteId, ctx.versionId);
    return ownColorNames(settings?.colors as Record<string, unknown> | undefined, resolveRenderVersion(settings?.render_version));
  } catch (error) {
    logSkipped('block-write-warnings/siteColorNames/settings', error);
    return new Set();
  }
}

/** The site's own iframe hosts (iframe_allowed_hosts), added to the default ones. */
async function iframeAllowedHosts(ctx: Ctx): Promise<unknown> {
  try {
    return (await vstore.settings(ctx.orgId, ctx.siteId, ctx.versionId))?.iframe_allowed_hosts ?? [];
  } catch (error) {
    logSkipped('block-write-warnings/iframeAllowedHosts/settings', error);
    // Unknown settings: no warning rather than a false one.
    return null;
  }
}

/** Whether the site's cookie banner is on; consent-gated embeds need it. */
async function cookieBannerEnabled(ctx: Ctx): Promise<boolean> {
  try {
    const settings = await vstore.settings(ctx.orgId, ctx.siteId, ctx.versionId);
    return settings?.cookie_consent?.enabled === true;
  } catch (error) {
    logSkipped('block-write-warnings/cookieBannerEnabled/settings', error);
    // Unknown settings: no warning rather than a false one.
    return true;
  }
}

/**
 * Why a single-block write's `route_overrides` cannot be stored, or null.
 * `null` is allowed where it clears them (update_block).
 */
export function routeOverridesWriteError(value: unknown, path: string, allowNull = false): string | null {
  if (value === undefined || (allowNull && value === null)) return null;
  return routeOverridesError(value, path);
}

/**
 * Unknown keys in the route overrides an update_block write sets, checked
 * against the block's type with the data each route renders after the write.
 */
export function updateRouteOverrideUnknownFields(
  blocks: Block[],
  blockId: string,
  data: Record<string, unknown> | undefined,
  routeOverrides: Block['route_overrides'] | null | undefined,
  registry: Registry,
): UnknownFieldIssue[] {
  if (!routeOverrides) return [];
  const found = findBlock(blocks, blockId);
  if (!found) return [];
  return unknownRouteOverrideFields(
    { id: blockId, type: found.block.type, data: { ...found.block.data, ...setValues(data) }, route_overrides: routeOverrides },
    registry,
  );
}

// ─── Select values outside their options ─────────────────────────────────
//
// Refused where the write sets or changes them (invalid_field_value); a value
// the block already held is left alone and stays a field_type_mismatch warning.

/** Select values outside their options in a block add_block inserts, its children and slots included. */
export function addBlockInvalidFields(block: unknown, registry: Registry): InvalidFieldValue[] {
  return invalidSelectValues(block, registry, { root: 'block' });
}

/**
 * Select values outside their options that an update_block (or responsive)
 * write set on `blockId`: the block after the write, compared with the same
 * block before it. Its children are not part of the write.
 */
export function updatedBlockInvalidFields(before: Block[], after: Block[], blockId: string, registry: Registry): InvalidFieldValue[] {
  const next = findBlock(after, blockId);
  if (!next) return [];
  return invalidSelectValues(next.block, registry, { root: 'block', stored: findBlock(before, blockId)?.block, descendants: false });
}

/** Unknown data keys in a block add_block inserts, its children and slots included. */
export function addBlockUnknownFields(block: unknown, registry: Registry): UnknownFieldIssue[] {
  return unknownBlockFields(block, registry, 'block');
}

/**
 * Unknown keys an update_block write sets. A `null` removes its key, so it
 * is never unknown: that is how a key stored by mistake is cleaned up. The
 * block's stored data resolves the type's context, e.g. a repeater's
 * `item_block` for the item_overrides suggestion.
 */
export function updateBlockUnknownFields(
  blocks: Block[],
  blockId: string,
  data: Record<string, unknown> | undefined,
  registry: Registry,
): UnknownFieldIssue[] {
  const written = setValues(data);
  if (!written || !Object.keys(written).length) return [];
  const found = findBlock(blocks, blockId);
  if (!found) return [];
  return unknownBlockDataFields(
    { id: blockId, type: found.block.type, data: { ...found.block.data, ...written } },
    registry,
    { path: 'data', keys: Object.keys(written) },
  );
}

/** The 400 body for a single-block write that set unknown keys. */
export function unknownFieldsBody(issues: UnknownFieldIssue[]): { error: string; code: 'unknown_field'; unknown_fields: UnknownFieldIssue[] } {
  const first = issues[0]!;
  const more = issues.length > 1 ? ` (and ${issues.length - 1} more unknown key${issues.length > 2 ? 's' : ''}, listed in unknown_fields)` : '';
  return {
    error: `${first.message}${more} Nothing was written.`,
    code: 'unknown_field',
    unknown_fields: issues,
  };
}

/**
 * Warnings for a write that replaced a block tree (page, partial, batch,
 * working copy). The site's block types are read only when the write
 * carried a tree; its styles only when a block in it sets part_styles.
 */
export async function treeWriteWarnings(
  ctx: Ctx,
  blocks: unknown,
  registry?: Registry,
): Promise<BlockTreeWarning[]> {
  if (blocks === undefined) return [];
  const types = registry ?? await siteBlockRegistry(ctx);
  const site = await partStyleSite(ctx);
  // From render version 23 a colour field may name a colour of the site's own palette.
  const warnings = blockTreeWarnings(blocks, 'blocks', types, ownColorNames(site.colors, site.renderVersion));
  // Global part styles also need the actual containing surface checked.
  warnings.push(...treePartStyleIssues(blocks, types, site.styles, { contrast: site, renderVersion: site.renderVersion }).map(partStyleWarning));
  warnings.push(...consentEmbedTreeWarnings(blocks, site.cookieBanner));
  if (site.iframeHosts !== null) warnings.push(...embedIframeTreeWarnings(blocks, site.iframeHosts));
  // A Site logo's image and text mode renders as the Image mode below render version 37.
  warnings.push(...siteLogoTreeWarnings(blocks, site.renderVersion));
  warnings.push(...await logoAnimationWarnings(ctx, treeLogoAnimations(blocks)));
  warnings.push(...await headingFontWarnings(ctx, smallNavigationHeadingFonts(blocks)));
  warnings.push(...treeCustomStylingWarnings(blocks));
  return warnings;
}

// ─── Block part styles ───────────────────────────────────────────────────

/** The site's styles, palette and render version, for part style checks, and whether its cookie banner is on. */
async function partStyleSite(ctx: Ctx): Promise<{ styles: SiteStyle[]; colors: SiteColors; renderVersion: number; cookieBanner: boolean; iframeHosts: unknown }> {
  const settings = (await vstore.settings(ctx.orgId, ctx.siteId, ctx.versionId)) ?? defaultSiteSettings;
  const styles = (Array.isArray(settings.styles) ? settings.styles : []).flatMap(value => validateSiteStyle(value, { colorNames: 'any' }).style ?? []);
  const colors = { ...defaultSiteSettings.colors, ...((settings.colors && typeof settings.colors === 'object') ? settings.colors : {}) } as SiteColors;
  return { styles, colors, renderVersion: resolveRenderVersion(settings.render_version), cookieBanner: settings.cookie_consent?.enabled === true, iframeHosts: settings.iframe_allowed_hosts ?? [] };
}

function partStyleWarning(issue: PartStyleIssue): BlockTreeWarning {
  return {
    code: issue.code,
    ...(issue.block_id ? { block_id: issue.block_id } : {}),
    path: issue.path,
    key: `${PART_STYLES_FIELD}.${issue.part}`,
    block_type: issue.block_type,
    ...(issue.suggestions?.length ? { suggestions: issue.suggestions } : {}),
    message: issue.message,
  };
}

/**
 * Part style checks for a single-block write (add_block, update_block) that
 * set `part_styles` or the background field of a part: `errors` refuse the
 * write (a style the site lacks, one of another kind, text unreadable on the
 * part's background by both APCA and WCAG 2 AA), `warnings` travel with it
 * (among them a part style that matches nothing at the site's render
 * version, `part_style_needs_render_version`).
 * `data` is the block's data after the write.
 */
export async function singleBlockPartStyleCheck(
  ctx: Ctx,
  block: { id?: unknown; type: string; data?: unknown },
  written: Record<string, unknown> | undefined,
  registry: Registry,
  path = 'data',
): Promise<{ errors: PartStyleIssue[]; warnings: BlockTreeWarning[] }> {
  // An alias (core/gallery) is checked against the parts of the block it renders as.
  const type = partsTypeOf(registry.get(block.type), registry);
  if (!type?.parts?.length || !written) return { errors: [], warnings: [] };
  const touched = Object.hasOwn(written, PART_STYLES_FIELD) || type.parts.some(part => part.background_field && Object.hasOwn(written, part.background_field));
  if (!touched) return { errors: [], warnings: [] };
  const site = await partStyleSite(ctx);
  const issues = partStyleIssues(block, type, site.styles, { path, contrast: site, renderVersion: site.renderVersion });
  return { errors: issues.errors, warnings: issues.warnings.map(partStyleWarning) };
}

/** singleBlockPartStyleCheck for the block `blockId` in a tree after the write. */
export async function updatedBlockPartStyleCheck(
  ctx: Ctx,
  blocks: Block[],
  blockId: string,
  written: Record<string, unknown> | undefined,
  registry: Registry,
): Promise<{ errors: PartStyleIssue[]; warnings: BlockTreeWarning[] }> {
  const found = written ? findBlock(blocks, blockId) : null;
  if (!found) return { errors: [], warnings: [] };
  return singleBlockPartStyleCheck(ctx, found.block, written, registry);
}

/** The 400 body for a single-block write whose part styles cannot render as asked. */
export function partStyleErrorsBody(issues: PartStyleIssue[]): { error: string; code: PartStyleIssue['code']; part_style_issues: PartStyleIssue[] } {
  const first = issues[0]!;
  const more = issues.length > 1 ? ` (and ${issues.length - 1} more, listed in part_style_issues)` : '';
  return { error: `${first.message}${more} Nothing was written.`, code: first.code, part_style_issues: issues };
}
