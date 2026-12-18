// Reads and writes the site style library (SiteSettings.styles) for one site
// version. Every write validates each style, the library as a whole and text
// contrast against the site's colours (APCA, with WCAG 2 AA as the floor of
// acceptance; see styleContrastReport), so the UI, the v1 API and MCP enforce
// the same rules. A style that lists block parts is checked against the
// site's block types (the part exists, the style targets its kind) and
// measured on each part's background (block-parts.ts).

import {
  buttonSurfaceWarnings,
  standardStylesFor,
  STYLE_ELEMENT_ROLES,
  defaultSiteSettings,
  ownColorNames,
  resolveRenderVersion,
  resolveStyleColor,
  siteStyleLibraryErrors,
  styleContrastReport,
  stylePartErrors,
  stylePartRenderVersionWarnings,
  styleDefaultRoleSurfaces,
  styleFontWeightWarnings,
  stylePartSurfaces,
  withAvailableWeights,
  validateSiteStyle,
  type BlockType,
  type SiteColors,
  type SiteSettings,
  type SiteStyle,
  type StyleProps,
} from '@typeroll/shared';
import { vstore } from './version-store';
import { siteBlockRegistry } from './block-write-warnings';

export interface StyleCtx { orgId: string; siteId: string; versionId: string }

export class StyleError extends Error {
  constructor(message: string, readonly status: number, readonly errors: string[] = [message]) { super(message); }
}

type Registry = ReadonlyMap<string, BlockType>;

/**
 * What the checks measure against: the palette, the render version that picks
 * automatic on_* colours, and the site's block types for styles that list
 * block parts.
 */
export interface StyleSite {
  colors: SiteColors;
  renderVersion: number;
  registry?: Registry;
  /** The site's font families, to report weights a style's font lacks. */
  fonts?: SiteSettings['fonts'];
}

export async function readStyles(ctx: StyleCtx): Promise<StyleSite & { styles: SiteStyle[]; registry: Registry }> {
  const settings = (await vstore.settings(ctx.orgId, ctx.siteId, ctx.versionId)) ?? defaultSiteSettings;
  const styles = (Array.isArray(settings.styles) ? settings.styles : []).flatMap(value => validateSiteStyle(value, { colorNames: 'any' }).style ?? []);
  const registry = await siteBlockRegistry(ctx);
  return { styles, colors: siteColors(settings.colors), renderVersion: resolveRenderVersion(settings.render_version), registry, fonts: settings.fonts };
}

/**
 * A style's contrast on the site background and, for block parts it lists,
 * on each part. From render version 33 the library's first button and
 * secondary button styles are also measured on the block buttons they style
 * by default (styleDefaultRoleSurfaces).
 */
function contrastOf(style: SiteStyle, colors: SiteColors, renderVersion: number, registry?: Registry, library: readonly SiteStyle[] = []) {
  const surfaces = registry ? [...stylePartSurfaces(style, registry), ...styleDefaultRoleSurfaces(style, library, registry, renderVersion)] : [];
  return styleContrastReport(style, colors, { renderVersion, surfaces });
}

function siteColors(colors: unknown): SiteColors {
  return { ...defaultSiteSettings.colors, ...((colors && typeof colors === 'object') ? colors as Record<string, string> : {}) };
}

/**
 * Problems a library would have on this site; empty when it can be saved.
 * With the site's block types, block parts a style lists must exist and fit
 * the style, and its text is measured on each part.
 */
export function libraryProblems(styles: SiteStyle[], colors: SiteColors, renderVersion = 1, registry?: Registry): string[] {
  return [
    ...siteStyleLibraryErrors(styles),
    ...(registry ? styles.flatMap(style => stylePartErrors(style, registry).map(error => `${style.name}: ${error}`)) : []),
    ...styles.flatMap(style => contrastOf(style, colors, renderVersion, registry, styles).errors),
  ];
}

/**
 * Notes that do not block saving: text below its APCA level that meets WCAG
 * 2 AA, with the site's fonts a weight the style's font does not have, and
 * block parts listed in `parts` that match nothing at the site's render
 * version (`part_style_needs_render_version`).
 */
export function libraryWarnings(styles: SiteStyle[], colors: SiteColors, renderVersion = 1, registry?: Registry, fonts?: SiteSettings['fonts']): string[] {
  return [
    ...styles.flatMap(style => contrastOf(style, colors, renderVersion, registry, styles).warnings),
    ...styles.flatMap(style => buttonSurfaceWarnings(style, colors, renderVersion)),
    ...(fonts ? styles.flatMap(style => styleFontWeightWarnings(style, fonts)) : []),
    // Site-wide part styles of Breadcrumbs and the like match nothing below render version 37.
    ...styles.flatMap(style => stylePartRenderVersionWarnings(style, renderVersion, registry)),
  ];
}

const warningsFor = (style: SiteStyle, site: StyleSite, library: readonly SiteStyle[] = []) => [
  ...contrastOf(style, site.colors, site.renderVersion, site.registry, library).warnings,
  // A button style's own dark-surface colours below 4.5:1; derived ones always reach it.
  ...buttonSurfaceWarnings(style, site.colors, site.renderVersion),
  ...styleFontWeightWarnings(style, site.fonts),
  ...stylePartRenderVersionWarnings(style, site.renderVersion, site.registry),
];

/**
 * Save a library. The block parts of the written style must exist; a stale
 * part reference elsewhere (a site block type deleted since) is reported by
 * libraryProblems but does not block an unrelated write.
 */
async function save(ctx: StyleCtx, styles: SiteStyle[], site: StyleSite, written?: SiteStyle): Promise<void> {
  const problems = [
    ...siteStyleLibraryErrors(styles),
    ...(written && site.registry ? stylePartErrors(written, site.registry).map(error => `${written.name}: ${error}`) : []),
    ...styles.flatMap(style => contrastOf(style, site.colors, site.renderVersion, site.registry, styles).errors),
  ];
  if (problems.length) throw new StyleError(problems[0], 400, problems);
  await vstore.writeSettings(ctx.orgId, ctx.siteId, ctx.versionId, { styles });
}

/** A written style: it may name only the site's own colours that render at its version (ownColorNames). */
function parse(input: unknown, site: StyleSite): SiteStyle {
  const { style, errors } = validateSiteStyle(input, { colorNames: ownColorNames(site.colors as unknown as Record<string, unknown>, site.renderVersion) });
  if (!style) throw new StyleError(errors[0] ?? 'Invalid style', 400, errors);
  return { ...style, updated_at: new Date().toISOString() };
}

/** Create a style. `warnings` are readability notes about it that do not block saving. */
export async function createStyle(ctx: StyleCtx, input: unknown): Promise<{ style: SiteStyle; warnings: string[] }> {
  const site = await readStyles(ctx);
  const style = parse(input, site);
  if (site.styles.some(existing => existing.id === style.id)) throw new StyleError(`A style with id "${style.id}" already exists`, 409);
  await save(ctx, [...site.styles, style], site, style);
  return { style, warnings: warningsFor(style, site, [...site.styles, style]) };
}

const mergeProps = (current: StyleProps | undefined, patch: unknown): StyleProps => {
  const next: Record<string, unknown> = { ...(current ?? {}) };
  for (const [key, value] of Object.entries((patch ?? {}) as Record<string, unknown>)) {
    if (value === null) delete next[key]; else next[key] = value;
  }
  return next as StyleProps;
};

/**
 * Update a style. `base`, `hover`, `visited`, `on_dark` and each breakpoint
 * under `at` merge property by property (null removes one); other fields
 * replace.
 */
export async function updateStyle(ctx: StyleCtx, id: string, patch: unknown): Promise<{ style: SiteStyle; warnings: string[] }> {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new StyleError('Body must be an object', 400);
  const p = patch as Record<string, unknown>;
  if (p.id !== undefined && p.id !== id) throw new StyleError('A style id cannot be changed; create a new style instead', 400);
  const site = await readStyles(ctx);
  const { styles } = site;
  const index = styles.findIndex(style => style.id === id);
  if (index < 0) throw new StyleError(`Style "${id}" not found`, 404);
  const current = styles[index];
  const at = { ...(current.at ?? {}) } as Record<string, StyleProps>;
  if (p.at !== undefined) {
    if (p.at === null) for (const key of Object.keys(at)) delete at[key];
    else for (const [bp, props] of Object.entries(p.at as Record<string, unknown>)) {
      if (props === null) delete at[bp]; else at[bp] = mergeProps(at[bp], props);
    }
  }
  const merged = {
    ...current,
    ...Object.fromEntries(Object.entries(p).filter(([key]) => !['base', 'at', 'hover', 'visited', 'on_dark', 'updated_at'].includes(key))),
    base: p.base === undefined ? current.base : mergeProps(current.base, p.base),
    ...(Object.keys(at).length ? { at } : { at: undefined }),
    ...(p.hover === undefined ? {} : { hover: p.hover === null ? undefined : mergeProps(current.hover, p.hover) }),
    ...(p.visited === undefined ? {} : { visited: p.visited === null ? undefined : mergeProps(current.visited, p.visited) }),
    ...(p.on_dark === undefined ? {} : { on_dark: p.on_dark === null ? undefined : mergeProps(current.on_dark as StyleProps | undefined, p.on_dark) }),
  };
  for (const key of ['description', 'css', 'role', 'parts', 'surface'] as const) if ((merged as Record<string, unknown>)[key] === null) delete (merged as Record<string, unknown>)[key];
  const style = parse(JSON.parse(JSON.stringify(merged)), site);
  const next = [...styles];
  next[index] = style;
  await save(ctx, next, site, style);
  return { style, warnings: warningsFor(style, site, next) };
}

export async function deleteStyle(ctx: StyleCtx, id: string): Promise<void> {
  const site = await readStyles(ctx);
  if (!site.styles.some(style => style.id === id)) throw new StyleError(`Style "${id}" not found`, 404);
  await save(ctx, site.styles.filter(style => style.id !== id), site);
}

/**
 * Add the standard styles a site is missing (matched by role). With
 * `overwrite`, standard roles are reset to the platform defaults; styles
 * without a standard role are never touched.
 *
 * `adjusted` lists added or reset styles that use the body text colour
 * because their palette colour is unreadable on this site; `warnings` says
 * for each what changed and why, with both contrast measures, and reports
 * added styles that are accepted below their APCA level.
 */
export async function applyStandardStyles(ctx: StyleCtx, opts: { overwrite?: boolean } = {}): Promise<{ added: string[]; replaced: string[]; adjusted: string[]; warnings: string[]; styles: SiteStyle[] }> {
  const site = await readStyles(ctx);
  const added: string[] = [];
  const replaced: string[] = [];
  const adjusted: string[] = [];
  const warnings: string[] = [];
  const next = [...site.styles];
  // The standard styles of the site's render version, so restoring them does
  // not change the output of a site on an older version.
  for (const original of standardStylesFor(site.renderVersion)) {
    const index = next.findIndex(style => style.role === original.role);
    if (index >= 0 && !opts.overwrite) continue;
    const readable = readableOnPalette(original, site);
    // A weight the site's font lacks is set to the one browsers would show, instead of a faked bold.
    const { style: standard, gaps } = withAvailableWeights(readable.style, site.fonts);
    const notes = [...readable.notes, ...gaps.map(gap => `${original.name} (${gap.where}): ${gap.family}, the ${gap.role} font, has no weight ${gap.weight}; added with weight ${gap.nearest}, the weight browsers show.`)];
    if (notes.length) adjusted.push(original.id);
    warnings.push(...notes, ...warningsFor(standard, site, index >= 0 ? next.map((style, i) => i === index ? standard : style) : [...next, standard]));
    if (index >= 0) {
      next[index] = { ...standard, id: next[index].id, name: next[index].name, updated_at: new Date().toISOString() };
      replaced.push(next[index].id);
      continue;
    }
    // Keep a free id when the author already used the standard one.
    let id = standard.id;
    for (let n = 2; next.some(style => style.id === id); n++) id = `${standard.id}-${n}`;
    next.push({ ...standard, id, updated_at: new Date().toISOString() });
    added.push(id);
  }
  await save(ctx, next, site);
  return { added, replaced, adjusted, warnings, styles: next };
}

/**
 * A standard style whose palette text colour is unreadable on this site
 * (fails both APCA and WCAG 2 AA) is added with the body text colour
 * instead. Added unchanged it would be refused and block the whole standard
 * set. This shapes only styles being added or reset, never an existing
 * style, and every change is reported with its measures. Links keep their
 * underline, so they stay recognisable.
 */
function readableOnPalette(style: SiteStyle, site: StyleSite): { style: SiteStyle; notes: string[] } {
  const errors = styleContrastReport(style, site.colors, { renderVersion: site.renderVersion }).errors;
  if (!errors.length) return { style, notes: [] };
  const replaced = new Set<string>();
  const swap = (props: StyleProps | undefined) => {
    if (!props?.color || ['text', 'on_primary', 'on_secondary', 'on_accent'].includes(props.color)) return props;
    replaced.add(props.color);
    return { ...props, color: 'text' };
  };
  const at = style.at ? Object.fromEntries(Object.entries(style.at).map(([bp, props]) => [bp, swap(props)])) : undefined;
  const adapted = { ...style, base: swap(style.base)!, ...(at ? { at } : {}) };
  const text = resolveStyleColor('text', site.colors, site.renderVersion);
  const notes = errors.map(error => `${error} Added with the body text colour (text, ${text}) instead of ${[...replaced].join(', ')}; choose its colour again once the palette has a readable one.`);
  return { style: adapted, notes };
}

export function isElementRole(style: SiteStyle): boolean {
  return (STYLE_ELEMENT_ROLES as readonly string[]).includes(style.role ?? '');
}
