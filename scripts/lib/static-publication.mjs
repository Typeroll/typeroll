import { footerSpacingError } from '../../packages/shared/src/footer-spacing-validation.mjs';
import { createHash } from 'node:crypto';
import { COLOR_TOKENS, ownColorKeyError, validColor } from '../../packages/shared/src/color-validation.mjs';
import { designScalesError, typographyError } from '../../packages/shared/src/design-scale-validation.mjs';
import { publicationContentFiles } from '../fixtures/static-publication/content.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { digest } from './customer-publishing.mjs';
import { projectPublicationBlocks, projectPublicationBlockTypes, projectPublicationData, projectPublicationSchema, projectPublicationTaxonomies } from './publication-blocks.mjs';

import { externalRoutesError } from '../../packages/shared/src/external-routes.mjs';

// Resolved on use: the portal Worker imports this module for its projections,
// and a bundled Worker has no file URL to resolve the repository from.
const repositoryRoot = () => fileURLToPath(new URL('../../', import.meta.url));
const safeId = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const safeFieldName = /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/;
const stringFields = {
  site: ['name', 'domain', 'domain_alias'],
  settings: ['site_name', 'tagline', 'logo', 'favicon', 'apple_touch_icon', 'icon_192', 'scripts_head', 'scripts_body_end', 'custom_css', 'language', 'twitter_handle', 'default_seo_suffix', 'default_meta_description', 'image_sizes_default', 'default_og_image', 'robots_txt', 'ai_crawler_policy', 'header_behavior', 'date_format', 'time_zone', 'motion', 'trailing_slash'],
  page: ['footer_spacing', 'id', 'content_type', 'template', 'title', 'breadcrumb_label', 'excerpt', 'slug', 'path', 'parent', 'language', 'content_mode', 'html_content', 'custom_css', 'seo_title', 'seo_description', 'og_title', 'og_description', 'og_image', 'seo_image_alt', 'canonical_url', 'lastmod_override', 'json_ld', 'kind', 'schema_type', 'author', 'image_sizes_default', 'status', 'date_updated', 'date_published'],
  partial: ['id', 'name', 'kind', 'content_mode', 'html_content', 'status', 'date_updated'],
  media: ['id', 'filename', 'cdn_url', 'alt_text', 'title', 'caption', 'mime_type'],
};

// Mirrors SiteStyle (packages/shared/src/site-styles.ts): only known keys and
// primitive values travel; the renderer validates every value again.
const STYLE_PROP_KEYS = ['font', 'size', 'weight', 'line_height', 'letter_spacing', 'transform', 'italic', 'color', 'background', 'align', 'decoration', 'space_before', 'space_after', 'padding', 'max_width', 'radius', 'opacity', 'shadow', 'gap'];
function projectStyleProps(value) {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid public style properties');
  const output = {};
  for (const key of STYLE_PROP_KEYS) {
    if (value[key] === undefined) continue;
    if (!['string', 'number', 'boolean'].includes(typeof value[key])) throw new Error(`Invalid public style property: ${key}`);
    output[key] = value[key];
  }
  if (value.border !== undefined) output.border = projectStrings(value.border, ['width', 'style', 'color', 'sides']);
  return output;
}
// Button colours on dark surfaces render from render version 37 (BUTTON_SURFACE_COLORS_RENDER_VERSION).
const BUTTON_SURFACE_COLORS_RENDER_VERSION = 37;
/**
 * `renderVersion`: the site's. A button style's on_dark colours travel only
 * from render version 37, where they render, so a build engine older than
 * them never meets the field on a site that does not use it.
 */
export function projectStyle(style, renderVersion) {
  if (!style || typeof style !== 'object' || Array.isArray(style)) throw new Error('Invalid public style');
  const output = projectStrings(style, ['id', 'name', 'role', 'description', 'css']);
  output.targets = projectStringArray(style.targets ?? [], 'style.targets');
  // Block parts the style applies to site-wide (block-parts.ts).
  if (style.parts !== undefined) output.parts = projectStringArray(style.parts, 'style.parts');
  output.base = projectStyleProps(style.base ?? {});
  if (style.at !== undefined) output.at = Object.fromEntries(['tablet', 'laptop', 'desktop', 'wide'].filter(bp => style.at?.[bp] !== undefined).map(bp => [bp, projectStyleProps(style.at[bp])]));
  if (style.hover !== undefined) output.hover = projectStyleProps(style.hover);
  // Link role only; without it the published CSS has no :visited rule (SE-04).
  if (style.visited !== undefined) output.visited = projectStyleProps(style.visited);
  if (style.on_dark !== undefined && Number(renderVersion) >= BUTTON_SURFACE_COLORS_RENDER_VERSION) output.on_dark = projectStrings(style.on_dark, ['background', 'color', 'hover_background', 'hover_color']);
  return output;
}

function projectStrings(value, fields) {
  const output = {};
  for (const field of fields) {
    if (value?.[field] === undefined || value[field] === null) continue;
    if (typeof value[field] !== 'string') throw new Error(`Invalid public field type: ${field}`);
    output[field] = value[field];
  }
  return output;
}

function projectNumbers(value, fields) {
  const output = {};
  for (const field of fields) {
    // A cleared number is stored as null, like a cleared text or flag.
    if (value?.[field] === undefined || value[field] === null) continue;
    if (typeof value[field] !== 'number' || !Number.isFinite(value[field])) throw new Error(`Invalid public number: ${field}`);
    output[field] = value[field];
  }
  return output;
}

function projectBooleans(value, fields) {
  const output = {};
  for (const field of fields) {
    // API replacement clears optional fields to null; omission uses the default.
    if (value?.[field] === undefined || value[field] === null) continue;
    if (typeof value[field] !== 'boolean') throw new Error(`Invalid public flag: ${field}`);
    output[field] = value[field];
  }
  return output;
}

// Mirrors siteFontsErrors (packages/shared/src/font-plan.ts): the publication
// carries only the font keys and values the renderer understands.
const FONT_ROLES = ['heading', 'body', 'mono', 'display', 'accent'];
const FONT_FAMILY = /^[\p{L}\p{N}][\p{L}\p{N} _.&+-]{0,79}$/u;
const isFontWeight = value => Number.isInteger(value) && value >= 100 && value <= 900 && value % 100 === 0;
function projectFontLoad(value) {
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid public settings: fonts.load');
  const output = {};
  for (const [role, spec] of Object.entries(value)) {
    if (!FONT_ROLES.includes(role) || !spec || typeof spec !== 'object' || Array.isArray(spec)) throw new Error('Invalid public settings: fonts.load');
    output[role] = {};
    for (const [key, list] of Object.entries(spec)) {
      if (!['weights', 'italic'].includes(key) || !Array.isArray(list) || list.length > 9 || !list.every(isFontWeight)) throw new Error('Invalid public settings: fonts.load');
      output[role][key] = [...list];
    }
  }
  return output;
}
function projectFontServices(value) {
  if (!Array.isArray(value) || value.length > 4) throw new Error('Invalid public settings: fonts.services');
  return value.map(service => {
    const families = service?.families;
    if (!Array.isArray(families) || families.length > 40 || !families.every(name => typeof name === 'string' && FONT_FAMILY.test(name))) throw new Error('Invalid public settings: fonts.services');
    if (service.provider === 'adobe') {
      if (typeof service.kit !== 'string' || !/^[a-z0-9]{5,12}$/.test(service.kit)) throw new Error('Invalid public settings: fonts.services');
      return { provider: 'adobe', kit: service.kit, families: [...families] };
    }
    const hosts = { bunny: ['fonts.bunny.net', /^\/css2?$/], fontshare: ['api.fontshare.com', /^\/v2\/css$/] };
    let url = null;
    try { url = hosts[service?.provider] && new URL(service.url); } catch { url = null; }
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.hostname !== hosts[service.provider][0] || !hosts[service.provider][1].test(url.pathname)) throw new Error('Invalid public settings: fonts.services');
    return { provider: service.provider, url: service.url, families: [...families] };
  });
}

function projectStringArray(value, label) {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) throw new Error(`Invalid public string array: ${label}`);
  return [...value];
}

function assertIdentity(doc) {
  if (!safeId.test(doc.id ?? '')) throw new Error('Invalid public document ID');
  return doc;
}

// Mirrors validateMenu (packages/shared/src/menus.ts): menus travel with the
// publication as structured values, and only known fields reach a build.
const MENU_ITEM_TYPES = ['page', 'url', 'children', 'heading', 'terms'];
const menuId = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** A site menu as the renderer reads it (render version 15); timestamps are not render input. */
export function projectMenu(menu) {
  if (!menu || typeof menu !== 'object' || Array.isArray(menu) || !menuId.test(menu.id ?? '')) throw new Error('Invalid publication menu');
  const output = projectStrings(menu, ['id', 'name']);
  if (menu.locations !== undefined) {
    output.locations = projectStringArray(menu.locations, 'menu.locations');
    if (output.locations.some(location => !/^[a-z][a-z0-9_-]{0,39}$/.test(location))) throw new Error('Invalid publication menu location');
  }
  if (menu.auto_add_pages === true) output.auto_add_pages = true;
  let count = 0;
  const item = (value, depth) => {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !menuId.test(value.id ?? '') || !MENU_ITEM_TYPES.includes(value.type) || ++count > 200 || depth > 3) throw new Error('Invalid publication menu item');
    const projected = projectStrings(value, ['id', 'type', 'page_id', 'href', 'label', 'description', 'icon', 'link_rel', ...(value.type === 'terms' ? ['taxonomy'] : [])]);
    if (projected.href !== undefined && /^\s*(javascript|data|vbscript):/i.test(projected.href)) throw new Error('Invalid publication menu address');
    if (value.children !== undefined) {
      if (!Array.isArray(value.children)) throw new Error('Invalid publication menu item');
      if (value.children.length) projected.children = value.children.map(child => item(child, depth + 1));
    }
    return projected;
  };
  if (!Array.isArray(menu.items)) throw new Error('Invalid publication menu');
  output.items = menu.items.map(entry => item(entry, 1));
  return output;
}

// Mirrors validateSiteFieldGroups (packages/shared/src/site-fields.ts). The
// definitions travel because they pick a site field block's format (rich
// text, dates, option labels, opening hours); labels and private fields
// (rendered: false) stay behind, and only values of the fields left travel.
const SITE_FIELD_TYPES = ['text', 'textarea', 'richtext', 'boolean', 'number', 'select', 'multiselect', 'date', 'datetime', 'image', 'url', 'email', 'page_ref', 'array', 'object'];
function projectSiteFieldDefinition(field, depth) {
  if (!field || typeof field !== 'object' || Array.isArray(field) || !/^[a-z][a-z0-9_]{0,63}$/.test(field.name ?? '') || !SITE_FIELD_TYPES.includes(field.type) || depth > 3) throw new Error('Invalid publication site field');
  const output = { name: field.name, type: field.type };
  if (field.presentation === 'opening_hours') output.presentation = 'opening_hours';
  // A live top-level field also names its live file on the page (core/site_field).
  if (field.live === true && depth === 1) output.live = true;
  for (const name of ['options', 'option_labels']) if (field[name] !== undefined) output[name] = projectStringArray(field[name], `site field ${name}`);
  if (field.fields !== undefined) {
    if (!Array.isArray(field.fields)) throw new Error('Invalid publication site field');
    output.fields = field.fields.filter(child => child?.rendered !== false).map(child => projectSiteFieldDefinition(child, depth + 1));
  }
  return output;
}
/** The site's fields as the renderer reads them: `site.fields` values and the definitions of their formats. */
export function projectSiteFields(input) {
  if (input === undefined || input === null) return undefined;
  if (typeof input !== 'object' || Array.isArray(input) || (input.groups !== undefined && !Array.isArray(input.groups))) throw new Error('Invalid publication site fields');
  const groups = (input.groups ?? []).map(group => {
    if (!group || typeof group !== 'object' || !/^[a-z][a-z0-9_-]{0,63}$/.test(group.id ?? '') || !Array.isArray(group.fields)) throw new Error('Invalid publication site field group');
    return { id: group.id, fields: group.fields.filter(field => field?.rendered !== false).map(field => projectSiteFieldDefinition(field, 1)) };
  });
  const values = input.values ?? {};
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('Invalid publication site field values');
  return { groups, values: projectPublicationData(values, groups.flatMap(group => group.fields)) };
}

// Mirrors validateSnippet/snippetFile (packages/shared/src/snippets.ts): the
// public file of each snippet as of this publication. Who wrote it and its
// name stay behind; HTML was sanitized on save and is sanitized again with the page.
const SNIPPET_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SNIPPET_WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
function projectSnippet(snippet) {
  if (!snippet || typeof snippet !== 'object' || Array.isArray(snippet) || !SNIPPET_ID.test(snippet.id ?? '') || !['html', 'text', 'dated'].includes(snippet.kind)) throw new Error('Invalid publication snippet');
  const text = (value, name) => { if (typeof value !== 'string') throw new Error(`Invalid publication snippet ${name}`); return value; };
  const output = { id: snippet.id, kind: snippet.kind, format: snippet.kind === 'text' || snippet.format === 'text' ? 'text' : 'html' };
  if (snippet.content !== undefined && snippet.content !== null) output.content = text(snippet.content, 'content');
  if (snippet.kind === 'dated') {
    if (!Array.isArray(snippet.entries ?? [])) throw new Error('Invalid publication snippet entries');
    output.entries = (snippet.entries ?? []).map(entry => {
      if (!entry || typeof entry !== 'object') throw new Error('Invalid publication snippet entry');
      const projected = {};
      if (entry.date !== undefined) { if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.date)) throw new Error('Invalid publication snippet date'); projected.date = entry.date; }
      else if (entry.weekday !== undefined) { if (!SNIPPET_WEEKDAYS.includes(entry.weekday)) throw new Error('Invalid publication snippet weekday'); projected.weekday = entry.weekday; }
      projected.content = text(entry.content ?? '', 'content');
      return projected;
    });
    if (snippet.fallback !== undefined && snippet.fallback !== null) output.fallback = text(snippet.fallback, 'fallback');
  }
  if (snippet.updated_at !== undefined) output.updated_at = text(snippet.updated_at, 'updated_at');
  return output;
}
/** The site's live snippets as of this publication; the browser fetches newer ones. */
export function projectSnippets(input) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new Error('Invalid publication snippets');
  return input.map(projectSnippet).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
/** Where the site's live files are: a permanent HTTPS address without a trailing slash, or undefined. */
export function projectLiveBaseUrl(value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw new Error('Invalid publication live base URL');
  assertPublicUrl(value);
  return value.replace(/\/+$/, '');
}

function assertPublicUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('Public asset URLs must be permanent HTTPS URLs without credentials or query parameters');
  return value;
}

/**
 * The publication's site record with the kind of `site` as it is now: `kind:
 * "demo"` for a demo site, no kind for an ordinary one. Every publication
 * projects it fresh, and a republication of a frozen snapshot (a domain
 * change) applies it again, so a promoted demo is checked like any site.
 */
export function withSiteKind(publicationSite, site) {
  const { kind: _previous, ...rest } = publicationSite ?? {};
  return site?.kind === 'demo' ? { ...rest, kind: 'demo' } : rest;
}

/** Explicit public projection; unsupported runtime modules fail before a Git write. */
/** @param {any} input @param {{siteUrl: string, coreCommit: string, publishedAt: string, noindex?: boolean, coreBlockTypes?: readonly any[], versionId?: string, sharedPreview?: boolean}} options */
export function projectStaticPublication(input, { siteUrl, coreCommit, publishedAt, noindex = true, coreBlockTypes = [], versionId = input.versionId ?? 'main', sharedPreview = false }) {
  assertPublicUrl(siteUrl);
  if (!/^[a-z0-9][a-z0-9-]{0,127}$/.test(versionId)) throw new Error('Invalid publication version ID');
  if (input.versionId !== undefined && input.versionId !== versionId) throw new Error('Publication version mismatch');
  const gitBranch = sharedPreview && versionId !== 'main' ? SITE_PREVIEW_BRANCH : versionGitBranch(versionId);
  if (!/^[a-f0-9]{40}$/.test(coreCommit) || !Number.isFinite(Date.parse(publishedAt))) throw new Error('Publication identity is required');
  for (const field of ['forms', 'extensions', 'contentTypes']) {
    if (!Array.isArray(input[field])) throw new Error(`Invalid publication ${field}`);
    if (field !== 'contentTypes' && input[field].length && !input.publicRuntime) throw new Error(`Publication requires a public runtime projection for ${field}`);
  }
  if (input.apps && Object.values(input.apps.apps ?? {}).some((app) => app.enabled) && !input.publicRuntime) throw new Error('Publication requires a public runtime projection for active Core modules');
  const blockTypes = projectPublicationBlockTypes(input.blockTypes, coreBlockTypes);
  // Keep private declarations available while projecting values. The exported
  // definitions omit them, but a mapping must not re-introduce their data.
  const definitions = [...coreBlockTypes, ...input.blockTypes];
  const sourceTypes = input.contentTypes.some(type => type.id === 'page') ? input.contentTypes : [
    { id: 'page', name: 'page', label_singular: 'Page', label_plural: 'Pages', fields: [], route_template: '/{slug}' }, ...input.contentTypes,
  ];
  const contentTypes = sourceTypes.map(definition => {
    if (!definition || typeof definition !== 'object') throw new Error('Invalid publication content type');
    const projected = assertIdentity(projectStrings(definition, ['id', 'name', 'label_singular', 'label_plural', 'icon', 'sort_field', 'sort_dir', 'route_template', 'schema_type', 'schema_field_mode', 'template']));
    if (!safeId.test(projected.name ?? '') || typeof projected.route_template !== 'string') throw new Error('Invalid publication content type');
    projected.fields = projectPublicationSchema(definition.fields, definitions);
    if (definition.schema_field_map) projected.schema_field_map = projectStrings(definition.schema_field_map, [...projected.fields.map(field => field.name), 'title', 'body', 'author', 'date_published', 'date_updated', 'og_image', 'seo_description']);
    if (definition.facets) projected.facets = definition.facets.map(facet => ({ ...projectStrings(facet, ['field', 'base_path', 'label_singular', 'template']), ...projectNumbers(facet, ['min_items']) }));
    if (definition.facet_combinations) {
      if (!Array.isArray(definition.facet_combinations) || definition.facet_combinations.some(pair => !Array.isArray(pair) || pair.length !== 2 || pair.some(field => typeof field !== 'string'))) throw new Error('Invalid publication facet combinations');
      projected.facet_combinations = definition.facet_combinations.map(pair => [...pair]);
    }
    return projected;
  }).sort((a, b) => a.id.localeCompare(b.id));
  const typeIndex = new Map(sourceTypes.map(type => [type.id, type]));
  const forms = (input.publicRuntime?.forms ?? []).map(form => {
    const projected = assertIdentity(projectStrings(form, ['id', 'name', 'kind', 'submit_text', 'success_message', 'success_redirect_url', 'styles', 'submit_url', 'submit_token', 'session_param', 'hydrate_url', 'turnstile_site_key', 'report_url']));
    Object.assign(projected, projectNumbers(form, ['pow_bits']), projectBooleans(form, ['allow_back', 'required_marker']));
    if (form.show_progress !== undefined && form.show_progress !== null) {
      if (![true, false, 'text', 'bar'].includes(form.show_progress)) throw new Error('Invalid public field type: show_progress');
      projected.show_progress = form.show_progress;
    }
    projected.steps = (form.steps ?? []).map(step => ({ ...projectStrings(step, ['id', 'title', 'render', 'next', 'submit_label']), blocks: projectPublicationBlocks(step.blocks ?? [], definitions) }));
    // Fields that load live choices: the renderer marks the form, and the browser
    // asks the forms service, which reads the stored sources. Names only.
    if (form.option_sources !== undefined) {
      if (!Array.isArray(form.option_sources) || form.option_sources.length > 20 || form.option_sources.some(source => !safeFieldName.test(source?.field ?? '')))
        throw new Error('Invalid public field type: option_sources');
      if (form.option_sources.length) projected.option_sources = form.option_sources.map(source => ({ field: source.field }));
    }
    return projected;
  });
  const settings = projectStrings(input.settings, stringFields.settings);
  const routesError = externalRoutesError(input.settings?.external_routes);
  if (routesError) throw new Error(routesError);
  if (input.settings?.external_routes !== undefined) settings.external_routes = input.settings.external_routes.map(route => projectStrings(route, ['path', 'owner']));
  if (input.settings?.contact) {
    settings.contact = projectStrings(input.settings.contact, ['email', 'phone']);
    const address = input.settings.contact.address;
    if (address !== undefined) settings.contact.address = typeof address === 'string' ? address :
      projectStrings(address, ['street_address', 'postal_code', 'address_locality', 'address_region', 'address_country']);
  }
  if (input.settings?.social) settings.social = projectStrings(input.settings.social, ['facebook', 'instagram', 'linkedin', 'x', 'youtube']);
  if (input.settings?.cookie_consent) settings.cookie_consent = {
    ...projectStrings(input.settings.cookie_consent, ['text', 'privacy_policy_url', 'scripts_necessary', 'scripts_optional']),
    ...projectBooleans(input.settings.cookie_consent, ['enabled', 'reload_after_consent']),
  };
  const manageButton = input.settings?.cookie_consent?.manage_button;
  if (manageButton !== undefined && manageButton !== null) {
    if (!['footer', 'floating', 'none'].includes(manageButton)) throw new Error('Invalid public settings: cookie_consent.manage_button');
    settings.cookie_consent.manage_button = manageButton;
  }
  // Saved banner wording; without it every non-Swedish, non-German page falls back to English.
  if (input.settings?.cookie_consent?.labels) settings.cookie_consent.labels = projectStrings(input.settings.cookie_consent.labels, ['title', 'reject', 'necessary', 'accept_all', 'privacy_link', 'manage', 'manage_button', 'footer_link']);
  if (input.settings?.organization) {
    settings.organization = projectStrings(input.settings.organization, ['name', 'logo']);
    if (input.settings.organization.same_as !== undefined) settings.organization.same_as = projectStringArray(input.settings.organization.same_as, 'organization.same_as');
  }
  // Language sections: per-language home path, 404, tagline, description and banner wording.
  if (input.settings?.language_sections !== undefined && input.settings.language_sections !== null) {
    if (!Array.isArray(input.settings.language_sections)) throw new Error('Invalid public settings: language_sections');
    settings.language_sections = input.settings.language_sections.map(section => {
      const projected = projectStrings(section, ['language', 'home_path', 'tagline', 'default_meta_description']);
      if (!projected.language || !/^\/(?:[a-z0-9][a-z0-9._~-]*\/)+$/i.test(projected.home_path ?? '')) throw new Error('Invalid public settings: language_sections');
      if (section.cookie_consent) {
        projected.cookie_consent = projectStrings(section.cookie_consent, ['text', 'privacy_policy_url']);
        if (section.cookie_consent.labels) projected.cookie_consent.labels = projectStrings(section.cookie_consent.labels, ['title', 'reject', 'necessary', 'accept_all', 'privacy_link', 'manage', 'manage_button', 'footer_link']);
      }
      return projected;
    });
  }
  if (input.settings?.iframe_allowed_hosts !== undefined) settings.iframe_allowed_hosts = projectStringArray(input.settings.iframe_allowed_hosts, 'iframe_allowed_hosts');
  // Render version 37: the site's taxonomies, with their terms' public texts and own blocks.
  if (Array.isArray(input.settings?.taxonomies) && input.settings.taxonomies.length) settings.taxonomies = projectPublicationTaxonomies(input.settings.taxonomies, definitions);
  if (input.settings?.seo_review) settings.seo_review = {
    forbidden_markers: projectStringArray(input.settings.seo_review.forbidden_markers ?? [], 'seo_review.forbidden_markers'),
    notes: projectStringArray(input.settings.seo_review.notes ?? [], 'seo_review.notes'),
    claims: (input.settings.seo_review.claims ?? []).map(rule => projectStrings(rule, ['phrase', 'guidance'])),
  };
  settings.colors = projectStrings(input.settings?.colors, ['primary', 'secondary', 'accent', 'background', 'surface', 'surface_hover', 'text', 'text_light']);
  // Explicit text colours on theme colours: opaque hex only, as the renderer accepts (isOnColorValue).
  for (const token of ['on_primary', 'on_secondary', 'on_accent']) {
    const value = input.settings?.colors?.[token];
    if (typeof value === 'string' && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value.trim())) settings.colors[token] = value.trim();
  }
  // The site's own palette (colors.blush), under the rules it is stored by (ownColorError); the renderer writes it from render version 23.
  for (const [key, value] of Object.entries(input.settings?.colors ?? {})) {
    if (!ownColorKeyError(key) && validColor(value) && !COLOR_TOKENS.includes(value)) settings.colors[key] = value;
  }
  settings.fonts = { ...projectStrings(input.settings?.fonts, ['heading', 'body', 'mono', 'display', 'accent']), ...projectNumbers(input.settings?.fonts, ['size_base']) };
  // A rendered setting left out of this projection is stored, previewed and never published.
  if (['auto', 'antialiased'].includes(input.settings?.fonts?.smoothing)) settings.fonts.smoothing = input.settings.fonts.smoothing;
  // Only the value the build acts on; "files" is the default and travels as an absent value.
  if (input.settings?.stylesheet_delivery === 'inline') settings.stylesheet_delivery = 'inline';
  if (input.settings?.fonts?.delivery === 'google') settings.fonts.delivery = 'google';
  if (['balance', 'wrap'].includes(input.settings?.fonts?.heading_wrap)) settings.fonts.heading_wrap = input.settings.fonts.heading_wrap;
  if (input.settings?.fonts?.load != null) settings.fonts.load = projectFontLoad(input.settings.fonts.load);
  if (input.settings?.fonts?.services != null) settings.fonts.services = projectFontServices(input.settings.fonts.services);
  // Site-specific responsive widths drive block responsive fields and styles.
  if (input.settings?.responsive_breakpoints) settings.responsive_breakpoints = projectNumbers(input.settings.responsive_breakpoints, ['tablet', 'laptop', 'desktop', 'wide']);
  if (input.settings?.content_widths) settings.content_widths = projectNumbers(input.settings.content_widths, ['narrow', 'normal', 'wide']);
  for (const [key, validate] of [['footer_spacing', footerSpacingError], ['footer_min_spacing', footerSpacingError], ['design_scales', designScalesError], ['typography', typographyError]]) {
    if (input.settings?.[key] === undefined) continue;
    const error = validate(input.settings[key]);
    if (error) throw new Error(`Invalid public ${key}: ${error}`);
    settings[key] = structuredClone(input.settings[key]);
  }
  // The site's style library: structured values, re-validated at render.
  if (input.settings?.styles !== undefined) {
    if (!Array.isArray(input.settings.styles)) throw new Error('Invalid public settings: styles');
    settings.styles = input.settings.styles.map(style => projectStyle(style, input.settings.render_version));
  }
  // The render version selects platform output; without it a build would render version 1.
  Object.assign(settings, projectNumbers(input.settings, ['render_version']));
  settings.sitewide_nofollow = input.settings?.sitewide_nofollow === true;
  settings.sitewide_noindex = versionId !== 'main' || noindex || input.settings?.sitewide_noindex === true;
  const pages = input.pages.filter((page) => ['published', 'unlisted'].includes(page.status)).map((page) => {
    if (!['html', 'blocks'].includes(page.content_mode)) throw new Error('Unsupported publication page configuration');
    const projected = assertIdentity({ ...projectStrings(page, stringFields.page), ...projectBooleans(page, ['append_seo_suffix', 'noindex', 'nofollow', 'own_page']), ...projectNumbers(page, ['sort_order']) });
    if (page.footer_spacing != null && !['auto', 'none'].includes(page.footer_spacing)) throw new Error('Invalid public page.footer_spacing');
    const definition = typeIndex.get(page.content_type ?? 'page');
    if (!definition) throw new Error('Page refers to an unknown content type');
    projected.content_type = definition.id;
    projected.fields = projectPublicationData(page.fields ?? {}, definition.fields);
    if (!projected.template && definition.template) projected.template = definition.template;
    if (page.alternates !== undefined && page.alternates !== null) {
      if (!Array.isArray(page.alternates)) throw new Error('Invalid publication language alternatives');
      projected.alternates = page.alternates.map(alternate => projectStrings(alternate, ['hreflang', 'href']));
    }
    if (page.service) projected.service = { ...projectStrings(page.service, ['price_currency', 'duration', 'description', 'url']),
      ...(typeof page.service.price === 'number' ? projectNumbers(page.service, ['price']) : projectStrings(page.service, ['price'])) };
    if (page.content_mode === 'blocks') {
      delete projected.html_content;
      projected.blocks = projectPublicationBlocks(page.blocks, definitions);
    }
    return projected;
  });
  const partials = input.partials.filter((partial) => partial.status === 'published').map((partial) => {
    if (!['html', 'blocks'].includes(partial.content_mode)) throw new Error('Unsupported publication partial configuration');
    const projected = assertIdentity(projectStrings(partial, stringFields.partial));
    if (partial.content_mode === 'blocks') {
      delete projected.html_content;
      projected.blocks = projectPublicationBlocks(partial.blocks, definitions);
    }
    return projected;
  });
  if (input.menus !== undefined && !Array.isArray(input.menus)) throw new Error('Invalid publication menus');
  const menus = (input.menus ?? []).map(projectMenu);
  const siteFields = projectSiteFields(input.siteFields);
  const snippets = projectSnippets(input.snippets);
  const liveBaseUrl = projectLiveBaseUrl(input.liveBaseUrl);
  if (!Array.isArray(input.pageTemplates)) throw new Error('Invalid publication page templates');
  const referencedTemplates = new Set([...pages.map(page => page.template), ...contentTypes.flatMap(type => (type.facets ?? []).map(facet => facet.template))].filter(Boolean));
  const pageTemplates = input.pageTemplates.filter(template => referencedTemplates.has(template.id)).map(template => {
    if (template.status !== 'published') throw new Error('Referenced publication page template is not published');
    return assertIdentity({ ...projectStrings(template, ['id', 'name', 'label', 'status']),
      blocks: projectPublicationBlocks(template.blocks, [...definitions, { id: 'template_content_slot', schema: [] }]),
    });
  });
  if (pageTemplates.length !== referencedTemplates.size) throw new Error('Publication page template is missing');
  if (!Array.isArray(input.redirects)) throw new Error('Invalid publication redirects');
  const redirects = input.redirects.map(redirect => {
    const result = projectStrings(redirect, ['id', 'from_path', 'to_path']);
    // Redirect write paths preserve filename dots and generate leading underscores
    // for wildcard routes. Keep those identities without permitting path traversal.
    if (!/^[a-zA-Z0-9._-]{1,128}$/.test(result.id ?? '') || ['.', '..'].includes(result.id)) {
      throw new Error('Invalid publication redirect ID');
    }
    if (!result.from_path?.startsWith('/') || result.from_path.startsWith('//') || !result.to_path ||
      /[\s\x00-\x1f]/.test(result.from_path + result.to_path) || ![301, 302].includes(redirect.status_code)) throw new Error('Invalid publication redirect');
    return { ...result, status_code: redirect.status_code };
  });
  const renderedContent = JSON.stringify({ settings, pages, partials, blockTypes, pageTemplates, contentTypes, forms, ...(siteFields ? { siteFields } : {}), ...(snippets.length ? { snippets } : {}) });
  const referencedMedia = input.media.filter((item) => [item.cdn_url, ...(item.variants ?? []).map((variant) => variant.cdn_url)]
    .some((url) => typeof url === 'string' && url.length > 0 && renderedContent.includes(url)));
  const media = referencedMedia.map((item) => {
    const projected = assertIdentity({ ...projectStrings(item, stringFields.media), ...projectNumbers(item, ['width', 'height', 'size_bytes']) });
    assertPublicUrl(projected.cdn_url);
    projected.variants = (item.variants ?? []).map((variant) => {
      if (!['jpeg', 'webp', 'avif'].includes(variant.format)) throw new Error('Invalid media variant format');
      return { ...projectStrings(variant, ['format', 'cdn_url']), ...projectNumbers(variant, ['width', 'size_bytes']), cdn_url: assertPublicUrl(variant.cdn_url) };
    });
    return projected;
  });
  for (const list of [pages, partials, menus, media, blockTypes, pageTemplates, redirects, contentTypes, snippets]) {
    list.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    if (new Set(list.map((item) => item.id)).size !== list.length) throw new Error('Duplicate public document ID');
  }
  const publication = {
    format: 'typeroll-static-publication', format_version: 2,
    publication_id: digest(JSON.stringify({ siteUrl, coreCommit, publishedAt, versionId })),
    version_id: versionId, git_branch: gitBranch, robots_blocked: versionId !== 'main' || noindex,
    core_commit: coreCommit, published_at: publishedAt, site_url: siteUrl,
    // The live base URL travels with the site: a render global, read as site.live_base_url.
    // A demo site's links to pages it does not have yet publish as planned links (Site.kind "demo").
    // Ordinary sites carry no kind, so their publication stays byte-identical; promotion drops it.
    site: withSiteKind({ ...projectStrings(input.site, stringFields.site), ...(liveBaseUrl ? { live_base_url: liveBaseUrl } : {}) }, input.site), settings, pages, partials, menus, media, blockTypes, pageTemplates, redirects,
    contentTypes, forms,
    // Site fields (values for {{site.fields.*}} and core/site_field); left out when the site has none.
    ...(siteFields && (siteFields.groups.length || Object.keys(siteFields.values).length) ? { siteFields } : {}),
    // Live snippets as of this publication (core/snippet); left out when the site has none.
    ...(snippets.length ? { snippets } : {}),
    apps: input.publicRuntime?.apps ?? { apps: {} },
    extensions: input.publicRuntime?.extensions ?? { installations: [] },
    runtime_dependencies: input.publicRuntime?.dependencies ?? [],
  };
  // Runtime configuration is projected from explicitly public schema fields.
  // Google browser keys can be public there; private keys and GitHub tokens never are.
  //
  // Two places carry declared-public configuration and both are exempt from the
  // browser-key pattern. Extension `public_config` holds fields a manifest
  // marked public. `apps` is the output of publicAppsSnapshot, which copies
  // ONLY each app's declared `public_keys` — so a value reaching it has already
  // been declared safe to ship to every visitor, which is the same statement
  // this check exists to enforce.
  //
  // The apps exemption was missing until a site configured a Google Places
  // browser key through the integrations catalog. Publication then failed at
  // freeze with a generic internal error, on a value the schema had just
  // accepted, for a key whose entire purpose is to reach the browser.
  const outsidePublicConfig = {
    ...publication,
    apps: { apps: {} },
    extensions: { ...publication.extensions, installations: (publication.extensions.installations ?? []).map(({ public_config, ...installation }) => installation) },
  };
  if (/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{30,}/.test(JSON.stringify(publication)) ||
      /AIza[A-Za-z0-9_-]{30,}/.test(JSON.stringify(outsidePublicConfig))) {
    throw new Error('Credential-like value found in public content; review before publication');
  }
  return publication;
}

async function copySources(source, destination) {
  await fs.mkdir(destination, { recursive: true });
  for (const entry of await fs.readdir(source, { withFileTypes: true })) {
    if (entry.name === '__tests__' || /\.(test|spec)\./.test(entry.name)) continue;
    const from = path.join(source, entry.name);
    const to = path.join(destination, entry.name);
    if (entry.isDirectory()) await copySources(from, to);
    else if (entry.isFile()) await fs.copyFile(from, to);
    else throw new Error('Renderer source must not contain symlinks');
  }
}

/**
 * Write the source tree of a frozen publication. `splitMedia` writes media in pages
 * outside publication.json, as a parts build source does (content.mjs); the frozen
 * renderer reads both forms to the same publication.
 */
export async function createStaticPublicationProject(publication, destination, { splitMedia = false } = {}) {
  const root = repositoryRoot();
  if (publication.format !== 'typeroll-static-publication' || publication.format_version !== 2) throw new Error('Unsupported publication format');
  await fs.mkdir(destination, { recursive: false });
  const json = async (file, data) => {
    await fs.mkdir(path.dirname(path.join(destination, file)), { recursive: true });
    await fs.writeFile(path.join(destination, file), `${JSON.stringify(data, null, 2)}\n`);
  };
  const lock = JSON.parse(await fs.readFile(path.join(root, 'package-lock.json'), 'utf8'));
  const version = (name) => lock.packages[`node_modules/${name}`].version;
  await json('package.json', {
    name: 'typeroll-published-site', version: '1.0.0', private: true, type: 'module',
    engines: { node: '>=22.12.0' }, workspaces: ['packages/shared', 'packages/site-template'],
    scripts: { build: 'node scripts/build.mjs' }, dependencies: { esbuild: version('esbuild'), pagefind: version('pagefind'), sharp: version('sharp'), htmlparser2: version('htmlparser2'), '@aws-sdk/client-s3': version('@aws-sdk/client-s3') },
  });
  await json('packages/site-template/package.json', {
    name: '@typeroll/site-template', version: '0.1.0', private: true, type: 'module',
    scripts: { build: 'astro build' },
    dependencies: { '@typeroll/shared': '*', astro: version('astro'), 'sanitize-html': version('sanitize-html') },
  });
  const sharedPackage = JSON.parse(await fs.readFile(path.join(root, 'packages/shared/package.json'), 'utf8'));
  await json('packages/shared/package.json', {
    name: sharedPackage.name, version: sharedPackage.version, private: true, type: 'module',
    main: sharedPackage.main, types: sharedPackage.types, exports: sharedPackage.exports,
  });
  await copySources(path.join(root, 'packages/site-template/src'), path.join(destination, 'packages/site-template/src'));
  await copySources(path.join(root, 'packages/shared/src'), path.join(destination, 'packages/shared/src'));
  await fs.copyFile(path.join(root, 'packages/site-template/astro.config.mjs'), path.join(destination, 'packages/site-template/astro.config.mjs'));
  await fs.copyFile(path.join(root, 'LICENSE'), path.join(destination, 'LICENSE.typeroll'));
  await copySources(path.join(root, 'scripts/fixtures/static-publication'), path.join(destination, 'scripts'));
  await fs.copyFile(path.join(destination, 'scripts/datastore.ts'), path.join(destination, 'packages/site-template/src/lib/datastore.ts'));
  await fs.rm(path.join(destination, 'scripts/datastore.ts'));
  await fs.mkdir(path.join(destination, 'scripts/source'), { recursive: true });
  for (const module of ['bundle-blocks', 'search-index', 'pages-headers']) {
    await fs.copyFile(path.join(root, `packages/portal/src/lib/deploy/${module}.ts`), path.join(destination, `scripts/source/${module}.ts`));
  }
  await fs.mkdir(path.join(destination, 'scripts/source/extensions'), { recursive: true });
  for (const module of ['assets', 'public-http', 'theme-fonts']) await fs.copyFile(path.join(root, `packages/portal/src/lib/extensions/${module}.ts`), path.join(destination, `scripts/source/extensions/${module}.ts`));
  for (const [name, content] of Object.entries(publicationContentFiles(publication, { splitMedia }))) {
    await fs.mkdir(path.dirname(path.join(destination, name)), { recursive: true });
    await fs.writeFile(path.join(destination, name), content);
  }
  await fs.writeFile(path.join(destination, '.gitignore'), 'node_modules/\ndist/\n.astro/\n.publication-work/\n.publication-media/\n.publication-cache.json*\n.env*\n');
  await fs.writeFile(path.join(destination, 'README.md'), '# Generated Typeroll publication\n\nEdit in Typeroll. Publishing replaces this entire generated tree; manual repository changes are unsupported.\n\nRun `npm ci` and `npm run build` using Node 22.23.5. The static output is `dist/`. Builds automatically reuse unchanged HTML from `.publication-cache.json` when available. Query membership, visited records, references and navigation determine which addresses enter the render queue. Added and removed Pages invalidate affected consumers, including previously empty queries. Preserve that optional file between runs, outside Git and public hosting. Use `TYPEROLL_FULL_BUILD=1 npm run build` for a clean full render. `.publication-work/render-report.json` records rendered/reused route counts. Every build validates the complete static artifact, including reused HTML, before activation. `.publication-work/seo-report.json` contains technical errors and editorial warnings bound to the publication, source, settings and output hashes. Technical failures stop the build; warnings require review and never rewrite copy. See https://typeroll.com/docs/guides/publication-validation/. The gzip cache is limited to 32 MiB stored and 128 MiB decoded; oversized caches keep a bounded subset of routes. Existing JSON is readable. Missing or corrupt cache falls back to full rendering. The render report includes cache read/save diagnostics and retained/omitted routes. A Core provenance change alone does not invalidate identical rendering source. Shared inputs, toolchain changes and unknown dependencies conservatively invalidate reuse. Route discovery, sitemap, search, controls and media remain complete. All renderer source and public content are included. Builds never contact Typeroll Cloud. Images stay in customer-owned R2 storage and are never committed to this repository. Builds read and verify the originals with temporary, object-specific R2 access from `TYPEROLL_BUILD_MEDIA_ACCESS`, generate responsive variants, and publish the assets. Independent builds can supply R2 credentials with account_id, original_bucket, public_bucket, original and public fields in the same environment variable; preserve the original storage and frozen media manifest.\n\nThe frozen publication includes public HTML, blocks, templates, content types and runtime configuration. Forms, Apps and Extensions can depend on the endpoints listed in `runtime_dependencies` in `publication.json`. Building the static pages does not replace those services. Content lives in sorted, indented per-record JSON files under content/ so changes remain readable. This repository is not a full CMS backup.\n\nThe vendored Typeroll renderer and shared code use LICENSE.typeroll. Site content retains its existing terms.\n');
  return { pages: publication.pages.length, partials: publication.partials.length, media: publication.media.length };
}

export async function sealPublicationProject(destination) {
  const files = {};
  async function walk(directory, prefix = '') {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      if (['node_modules', 'dist', '.astro', '.git', '.publication-work', '.publication-media', '.publication-fonts', '.publication-cache.json', '.publication-cache.json.tmp', 'publication-manifest.json'].includes(entry.name)) continue;
      const relative = prefix + entry.name;
      if (entry.isDirectory()) await walk(path.join(directory, entry.name), `${relative}/`);
      else if (entry.isFile()) files[relative] = digest(await fs.readFile(path.join(directory, entry.name)));
      else throw new Error('Publication contains a symlink');
    }
  }
  await walk(destination);
  if (!files['package-lock.json']) throw new Error('Generate the dependency lock before sealing the publication');
  const manifest = { format_version: 1, files: Object.fromEntries(Object.entries(files).sort(([a], [b]) => a < b ? -1 : 1)) };
  await fs.writeFile(path.join(destination, 'publication-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return { files: Object.keys(files).length, digest: digest(JSON.stringify(manifest)) };
}

/**
 * The Git branch a version publishes from. Cloudflare Pages serves a branch on
 * an alias shortened to 28 characters, so a long version name keeps its first
 * characters and ends in a short hash of the full name, within that limit:
 * two versions can never share one test address, and short names are unchanged.
 */
export const PAGES_BRANCH_LABEL_LIMIT = 28;
export const SITE_PREVIEW_BRANCH = 'version-typeroll--preview';
export function versionGitBranch(versionId) {
  if (versionId === 'main') return 'main';
  const branch = `version-${versionId}`;
  if (branch.length <= PAGES_BRANCH_LABEL_LIMIT) return branch;
  const hash = createHash('sha256').update(versionId).digest('hex').slice(0, 6);
  const head = versionId.slice(0, PAGES_BRANCH_LABEL_LIMIT - 'version-'.length - hash.length - 1).replace(/-+$/, '');
  return `version-${head}-${hash}`;
}

