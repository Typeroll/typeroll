import { footerSpacingAttributes } from './footer-spacing.js';
import { HEADING_SPACE_RENDER_VERSION, headingSpaceCss } from './content-well.js';
import { EMPTY_STATE_ALIGN_RENDER_VERSION } from './repeater-blocks.js';
import { IMAGE_SHAPE_CSS, imageShapeOf, usesImageShape } from './image-shape.js';
import { logoAnimationAttributes, logoAnimationCss, logoAnimationSource, withAnimatedLogoPart } from './logo-animation.js';
import { SITE_LOGO_TEXT_FIELDS, SITE_LOGO_TYPE_ID, siteLogoAttributes, siteLogoImageAndTextCss, siteLogoImageAndTextHtml, siteLogoRenderBlock, siteLogoShowsImageAndText, usesSiteLogoImageAndText } from './site-logo.js';
import type { SiteStyle } from './site-styles.js';
import { colorCss, tokenScale, scaleValue } from './design-tokens.js';
import { linkTargetAttributes } from './link-attributes.js';
export { linkTargetAttributes };
import { platformLayer, usesCascadeLayers } from './cascade-layers.js';
import { BLOCK_DEFAULTS_V14_CSS, BLOCK_DEFAULTS_V36_CSS, BLOCK_TYPE_DEFAULTS_V14, BLOCK_TYPE_DEFAULTS_V16, BLOCK_TYPE_DEFAULTS_V36, BLOCK_TYPE_DEFAULTS_V37, BLOCK_TYPE_DEFAULTS_V39, BLOCK_TYPE_DEFAULTS_V40, BLOCK_TYPE_DEFAULTS_V43 } from './block-defaults.js';
import { queryDerivedSource, type DerivedQuery } from './derived-source.js';
import { prepareTabs } from './tabs.js';
import { prepareNavigationForm } from './navigation-form.js';
import { coerceFieldValue } from './block-field-types.js';
import { hasOwnFocal, OWN_FOCAL_MARKER, ownFocalWins } from './media-focal.js';
import { carouselControlsHtml, carouselRegionLabel, heroVideoHtml, ratingHtml, videoPlayerHtml, videoSource } from './block-media.js';
import { prepareStoryBlock } from './story-blocks.js';
import { CONSENT_EMBED_CSS, consentEmbedHtml, consentEmbedScript, isConsentGatedEmbed } from './consent-embed.js';
import { EMBED_FALLBACK_RUNTIME, embedFallbackHtml, embedRootAttributes, hasEmbedFallback } from './embed-fallback.js';
import { datedItems, filterOptions, initiallyShown, listChoices, listItemAttributes, listView, LIST_VIEW_CSS, LIST_VIEW_RUNTIME, sectionOfEmptyList, usesListView, wrapListView, type ListView } from './list-view.js';
import { CATEGORY_PAGES_CSS, categoryBindingValues, categoryListSettings, categoryUrl, categoryIntroBlock, categoryValues, renderCategoryNav, usesCategoryPages, type CategoryListSettings, type CategoryScope } from './category-pages.js';
import { rendersTaxonomies, type TaxonomyIndex } from './taxonomy-terms.js';
import { listedContentTypes } from './page-source.js';
import { interactionText } from './interaction-text.js';
import { dependsOnPage, followsPublication, isLiveList, liveListAddress, liveListHash, liveListKey, LIVE_LIST_RUNTIME, MAX_LIVE_ITEMS, type RenderedLiveList } from './live-list.js';
import { shareButtonsHtml, sharedPageUrl } from './share-blocks.js';
import { backgroundMedia, backgroundVideoPauseButton, backgroundVideoSound, effectAssets, hoverZoom, insertAfterFirstTag, lightboxAttributes, motionAttributes, textOverMedia, type EffectContext } from './block-effects.js';
// Block-tree → HTML renderer.
//
// Pure function used by both the SSG renderer (packages/site-template) and
// the portal's editor preview (packages/portal). Takes a `Block[]` tree plus
// a registry of `BlockType`s and produces an HTML string. The caller is
// expected to pass the output through the customer-HTML sanitizer as a final
// defense-in-depth pass — this renderer trusts its template inputs (templates
// come from core, trusted user authoring, or signed third-party packages),
// but it never trusts block `data` fields, which are HTML-escaped on
// substitution.
//
// Substitution syntax inside `BlockType.template`:
//   {{field}}          — HTML-escaped value of `block.data.field`
//   {{{field}}}        — raw (for richtext fields that intentionally carry HTML)
//   {{=field}}         — HTML tag-name substitution. Value is validated
//                        against a small allowlist of safe semantic tags
//                        (h1..h6, p, div, span, section, article, aside,
//                        nav, header, footer, main, figure, figcaption,
//                        blockquote, cite, em, strong, small, ul, ol, li).
//                        Invalid values fall back to `div` so the renderer
//                        can never emit `<script>` even if data is malformed.
//                        Used for fields like `level` (`<{{=level}}>…</{{=level}}>`)
//                        where the tag itself varies with author input.
//   {{children}}       — recursive render of `block.children` (container blocks)
//   {{slot:NAME}}      — render the named slot from `block.slots`. NAME matches
//                        BlockType.slot_labels[i] (case-insensitive) or the
//                        positional index ("slot:0", "slot:1" …).
//
// Unknown block types fall through to a `<!-- unknown block: type -->`
// comment so debugging is obvious without breaking the render. The
// `template_content_slot` block type is special-cased by callers (page +
// template composition), not handled here.

import {
  BREAKPOINTS_ABOVE_MOBILE,
  isResponsiveValue,
  mediaQuery,
  resolveResponsive,
  type Breakpoint,
  resolveBreakpointWidths, defaultBreakpointWidths, BREAKPOINT_ORDER, type BreakpointWidths,
} from './breakpoints.js';
import { postCardImageSizing } from './presentation-fields.js';
import { surfaceColor, surfaceGradientCss } from './surface-presentation.js';
import { columnStackCss } from './column-layout.js';
import { formPresentationOptions } from './render-form.js';
import { DATA_ATTRIBUTE_RENDER_VERSION, IMAGE_INSTANCE_CSS_V16, INSTANCE_RUNTIME_CSS_V16, mapMediaBreakpoints, rewriteSettingSelectors, settingDataAttributes, takeInlineCustomProperties } from './render-v16.js';
import type { Block, BlockType, FieldDefinition } from './types.js';
import { EXTENSION_RESERVE_PROP, EXTENSION_VARIANT_PROP, extensionContractReservePx, extensionContractVariant } from './extensions.js';
import type { RouteKind } from './page-identity.js';
import { applyRouteOverrides, applyRouteOverridesToTree } from './route-overrides.js';
import { renderIconHtml } from './icons.js';
import { isMenuNavigation, renderMenuNavigation, usesMenuSubmenus, type MenuSource } from './menu-render.js';
import { menuCollapseSetting, NAVIGATION_SUBMENU_SCRIPT, resolveAutomaticMenuCollapse } from './navigation-menu.js';
import { liveBaseUrlOf, prepareSiteField, siteFieldValues, SITE_FIELD_CLOCK_SCRIPT, SITE_FIELD_LIVE_SCRIPT, usesLiveSiteField, usesSiteFieldClock, type SiteFieldClockInput } from './site-field-blocks.js';
import { prepareSnippet, SNIPPET_LIVE_SCRIPT, usesLiveSnippet, type SnippetSource } from './snippet-blocks.js';
import { siteTimeZone } from './site-display-settings.js';
import type { SiteFieldGroup, SiteFields } from './site-fields.js';
import { backlinksFor, refIds, type BacklinkIndex } from './page-refs.js';
import { applyTrailingSlash, type TrailingSlashPolicy } from './url-policy.js';
import { prepareArticleBlockData, safeLinkHref } from './article-blocks.js';
import { uiText, uiLabel, localizeDefaultLabel, formatDisplayDate } from './ui-text.js';
import { languageSectionFor, type LanguageSection } from './language-sections.js';
import { prepareHeadingOutline } from './heading-outline.js';
import { comparePageValues, pageSort } from './page-options.js';
import { countBlockH1s, demoteBodyH1s, normalizePageH1s } from './page-heading-policy.js';
import { renderFieldList } from './field-list.js';
import { STYLE_ID_PATTERN, styleClassName, surfaceToneOfBlock, type SiteColors } from './site-styles.js';
import { defaultSiteSettings } from './defaults.js';
import { clickableCardContent } from './clickable-cards.js';
import { AUTHOR_WIDTH_SIZES_RENDER_VERSION, FILE_WIDTH_MARKER, IMAGELESS_MARKUP_RENDER_VERSION, FLOW_CONTAINER_GAP_RENDER_VERSION, HERO_RESPONSIVE_ASPECT_RENDER_VERSION, BLOCK_ROOT_NAME_RENDER_VERSION, BUTTON_SURFACE_COLORS_RENDER_VERSION, CATEGORY_PAGES_RENDER_VERSION, COMPOSED_LIST_PAGES_RENDER_VERSION, CARD_TITLE_DISPLAY_RENDER_VERSION, LONG_MONTH_DATE_RENDER_VERSION, SITE_LOGO_HEIGHT_ATTRIBUTE, SITE_LOGO_SIZES_RENDER_VERSION, LOGO_VARIANTS_RENDER_VERSION, SITE_LOGO_VARIANTS_ATTRIBUTE, SPACING_DEFAULTS_RENDER_VERSION, STACKED_HERO_GAP_RENDER_VERSION, CARD_WIDTH_PADDING_RENDER_VERSION, MOBILE_DIVIDERS_RENDER_VERSION, EMBED_FALLBACK_RENDER_VERSION, CLICKABLE_CARDS_RENDER_VERSION, COMPONENT_TEXT_SPACING_RENDER_VERSION, OWN_TEXT_SIZE_RENDER_VERSION, blockOutputForVersion, FEATURED_IMAGE_ALT_RENDER_VERSION, INLINE_BINDINGS_RENDER_VERSION, LIBRARY_ALT_MARKER, LIBRARY_ALT_RENDER_VERSION, READABLE_TEXT_RENDER_VERSION, SELECT_PLACEHOLDER_RENDER_VERSION, fieldDefaultAt, VIDEO_SOURCE_FROM_ADDRESS_RENDER_VERSION, WHOLE_CARD_ACTION_RENDER_VERSION, resolveRenderVersion, GROUP_CHOICE_ORDER_RENDER_VERSION, LIST_FILTER_VALUES_RENDER_VERSION, LOGO_CLOUD_SOURCES_RENDER_VERSION, REFERENCE_LIST_FILTER_RENDER_VERSION, POST_CARD_DATE_FIELD_RENDER_VERSION, REPEATER_RESPONSIVE_ROOTS_RENDER_VERSION, RESPONSIVE_CHOICE_RENDER_VERSION, COMPOSITION_STYLES_RENDER_VERSION, COMPOSED_BLOCK_LAYOUT_RENDER_VERSION, CONDITION_BINDINGS_RENDER_VERSION, EMPTY_HEADING_HIDDEN_RENDER_VERSION, EMPTY_IMAGE_HIDDEN_RENDER_VERSION } from './render-version.js';
import { FEATURED_IMAGE_ASPECTS } from './template-blocks.js';
import { styleElementText } from './custom-css.js';
import { GLOBAL_BLOCK_MAX_DEPTH, GLOBAL_BLOCK_TYPE_ID, withGlobalBlockContent, type GlobalBlockSource } from './reusable-blocks.js';
import { parseSections, renderSections, usesExtendedSections } from './template-sections.js';
import { deriveFieldValues, pageUrlResolverFromSource } from './block-fields.js';
import { scopeBlockCss, withBlockRootName } from './block-css-scope.js';
import { SURFACE_BLOCK_TYPES, blockPartStylesCss, partStyleAttributes } from './block-parts.js';
import { COMPOSITION_MAX_DEPTH, instanceTree, isComposedBlockType, walkComposition, withFieldDefaults } from './composed-blocks.js';

/**
 * Render context — values exposed to templates via the dotted-path
 * substitution syntax (`{{page.title}}`, `{{site.logo}}`, `{{item.name}}`).
 * Block-local fields (`{{field}}`) stay namespace-less and continue to
 * resolve against `block.data`.
 *
 * `page` and `site` are typically static for one render pass; `item` /
 * `collection` change per-iteration inside a repeater loop (the renderer
 * pushes/pops these automatically).
 */
/** What a `core/form` block instance passes to `formSource` besides the form id. */
export interface FormBlockOptions {
  /** The block's own submit label; it wins over the form's `submit_text`. */
  submit_label?: string;
  /** Render version 16 placement of this form on the page (render-form.ts FormPresentationOptions). */
  max_width_px?: unknown;
  align?: unknown;
  submit_align?: unknown;
  submit_width?: unknown;
}

export interface RenderContext {
  page?: Record<string, unknown>;
  /** Build with `siteContext(settings)` — see the note there on `site.name`. */
  site?: Record<string, unknown>;
  item?: Record<string, unknown>;
  /** A composed block type's own field values, with derived values (composed-blocks). */
  props?: Record<string, unknown>;
  content_type?: Record<string, unknown>;
  /**
   * Archive pagination for a repeater with `paginate` set (collection
   * sources only). `current` is 1-based; `base_url` is the page's own URL.
   * Route generation lives in the SSG ([...slug].astro
   * emits the /page/N/ paths via countPaginatedRoutes); previews render
   * page 1.
   */
  pagination?: { current: number; base_url: string; trailing_slash?: TrailingSlashPolicy };
  /**
   * Reverse reference index, for `source_type: 'backlinks'` repeaters.
   * Computed by the caller from the item set it already loaded, never stored
   * — see item-refs.ts for why maintaining both directions rots.
   */
  backlinks?: BacklinkIndex;
  /**
   * Taxonomy scope, set on a facet page. A `core/collection_list` that
   * declares no filter of its own inherits this — so the same listing block
   * works unchanged on a normal page and on /bransch/rormokare/, instead of
   * the author having to hand-configure a filter per generated page.
   */
  facet?: { filters: Array<{ field: string; value: string; label_singular: string }> };
  /**
   * Render version 37: the list that generates category pages on this route
   * (its block id), the list page's address and, on a category page, the
   * category shown. Set by the SSG from route planning (findCategoryListing),
   * so a list elsewhere, in a partial or on another page, never links to
   * category pages that do not exist. See category-pages.ts.
   */
  category?: CategoryScope;
  /**
   * Render version 37: the taxonomies (their ids) whose term archive pages
   * this publication generates. Set by the SSG on every route
   * of a site with a taxonomy; field lists and `terms` menu items link only
   * to these. Without it (previews) every taxonomy counts as generated.
   */
  taxonomy_archives?: string[];
  /**
   * Data an installed app computed from this publication's frozen accepted
   * content — see lib/publishing/build-derivation.ts. Keyed by derived source
   * id (`directory.profiles`).
   *
   * Read-only build output, not a second place to edit facts. A repeater with
   * `source_type: 'derived'` renders from it, so a listing, its counts and its
   * filter data all come from the same accepted revision as the profile beside
   * them, rather than from mirrors something else had to refresh.
   */
  derived?: Record<string, Array<Record<string, unknown>>>;
  /** Optional dependency-recording resolver for static publication. */
  derivedSource?: (query: DerivedQuery) => Array<Record<string, unknown>>;
  /**
   * The kind of route being rendered (page-identity.ts `routeKind`, the
   * page's `<body data-route>`). A block's `route_overrides` for this kind
   * are merged over its data before it renders. Set by the static build and
   * the portal preview from the same identity they put on `<body>`; without
   * it every block renders its own data.
   */
  route?: RouteKind;
}

export interface RenderBlocksOptions {
  /**
   * Lookup of available block types. Keyed by `BlockType.id`. The renderer
   * does NOT mutate the map. Pass core + user + third-party + ai blocks
   * already merged.
   */
  registry: Map<string, BlockType> | Record<string, BlockType>;
  /**
   * Called when a block references a type that isn't in the registry. Default
   * emits an HTML comment. Override in dev to throw, or in preview to render
   * a visible placeholder.
   */
  onMissingType?: (typeId: string, block: Block) => string;
  /**
   * Dynamic render context — values exposed to templates via dotted-path
   * substitution (`{{page.title}}`, `{{site.logo}}`, …). Optional; if
   * omitted, dotted tokens resolve to empty strings.
   */
  context?: RenderContext;
  /**
   * Provider for repeater `source_type: 'collection'` items. Called when
   * a `core/repeater` block has its source set to a collection — the
   * caller supplies the items so the renderer stays free of datastore
   * code. Items should already be filtered, sorted, and limited
   * according to the repeater's config.
   *
   * Synchronous to keep `renderBlocks` synchronous; callers typically
   * resolve all collection sources up-front before invoking the
   * renderer.
   */
  pageSource?: ((config: {
    content_type?: string;
    /**
     * Return exactly these items, in this order, ignoring sort/filter. Used
     * by the `related` and `backlinks` repeater sources, where the id list IS
     * the query. Ids that no longer exist are skipped by the resolver.
     */
    ids?: string[];
    limit?: number;
    sort_by?: string;
    sort_order?: 'asc' | 'desc';
    filter_field?: string;
    filter_value?: string;
    filter_values?: string[];
    order_by_filter_values?: boolean;
    pinned_ids?: string[];
    exclude_id?: string;
    /** Render version 37: the Pages of several content types, merged (page-source.ts). */
    content_types?: string[];
  }) => Record<string, unknown>[]) & {
    /** The choices of a content type's choice field in their defined order (createPageSource). */
    choiceOrder?: (contentType: string, field: string) => string[] | undefined;
    /** The site's taxonomies and the fields that link them (createPageSource; render version 37). */
    taxonomy?: TaxonomyIndex;
    /** A content type's singular label (createPageSource), for lists over several content types. */
    contentTypeLabel?: (contentType: string) => string | undefined;
  };
  /**
   * Forms 2.0: resolver for core/form blocks. Receives the block's form_id
   * and returns the complete form markup (renderFormHtml output — the
   * caller owns token minting + pow config), or undefined when the form
   * doesn't exist. Without a formSource, core/form renders a comment.
   */
  formSource?: (formId: string, block?: FormBlockOptions) => string | undefined;
  /**
   * When true, every block's root element is tagged with `data-block-id`
   * (the authored block id) and `data-block-type` (the authored type). Lets an
   * agent map the rendered HTML back to the exact block to edit — closing the
   * gap between "understand the page" (rendered HTML) and "edit the page"
   * (block tree). Off by default so production output stays clean.
   */
  annotate?: boolean;
  /** Public source locators without changing runtime selectors or editor behavior. */
  provenance?: boolean;
  /**
   * Editor-only inline editing: wrap each plain-text field's TEXT-CONTEXT
   * substitution in `<span data-edit="{blockId}:{field}">…</span>` so the
   * editor canvas can flip it contentEditable. Only `type: 'text'` schema
   * fields, only outside tags (attribute occurrences untouched), and only
   * when the stored value has no `{{…}}` context binding (rendered text ≠
   * stored value there). Off everywhere except the editor iframe preview.
   */
  editable?: boolean;
  /**
   * Internal (render version 37): a term's intro and own blocks are already
   * placed around this list (termBlocksAround), so they are not placed again.
   */
  termBlocksPlacedFor?: string;
  /**
   * Platform render version (render-version.ts). Output changes that would
   * alter existing pages are gated on this. Defaults to the baseline.
   */
  renderVersion?: number;
  /**
   * The site's menus, for `core/navigation_links` blocks with `source: "menu"`
   * (render version 15, menu-render.ts). Without it such a block renders an
   * empty list.
   */
  menuSource?: MenuSource;
  /**
   * The site's field definitions, for `core/site_field` blocks with an
   * automatic format (rich text, dates, option labels, opening hours). The
   * values themselves are read from `context.site.fields`.
   */
  siteFieldDefinitions?: readonly Pick<SiteFieldGroup, 'fields'>[];
  /** The moment date-dependent site field formats are computed for (today's opening hours). Defaults to now. */
  now?: Date;
  /**
   * Receives each output that depends on `now` with its input, so a render
   * cache can recompute it later (siteFieldClockHtml) and tell when it is stale.
   */
  onClockOutput?: (input: SiteFieldClockInput, html: string) => void;
  /** Receives the items of every list that updates without a publication (portal lib/live-lists.ts). */
  onLiveList?: (list: RenderedLiveList) => void;
  /**
   * The site's live snippets as public files, for `core/snippet` blocks
   * (snippet-blocks.ts). Without it such a block shows only its empty text.
   * Where the live files are comes from `context.site.live_base_url`.
   */
  snippetSource?: SnippetSource;
  /** Resolves `core/global_block` references (reusable-blocks.ts). Without it they render nothing. */
  globalBlockSource?: GlobalBlockSource;
  /** Internal: global blocks being rendered, outermost first, to stop cycles. */
  globalBlockStack?: string[];
  /** Internal: composed block types being rendered, outermost first, to stop cycles. */
  compositionStack?: string[];
  /**
   * Internal: the blocks being rendered are the cells of a core/grid. A
   * container there is a card (clickable-cards.ts). Global blocks,
   * conditionals and composed blocks pass it to their own blocks.
   */
  gridCell?: boolean;
  /**
   * Internal, editor only (set by the repeater when `editable` is on): the
   * block with `itemId` is item `index` of the static repeater `repeaterId`.
   * Its plain-text fields are stamped as `{repeaterId}:items.{index}.{field}`
   * so an inline edit is stored in the authored item, never addressed to the
   * synthetic item block, which is not in the page tree. `locked` fields come
   * from the repeater's item_overrides and are not stamped.
   */
  repeaterItemEdit?: RepeaterItemEdit;
  /** Internal: id of a list item whose focal point the whole list shares, so each picture's own wins (media-focal.ts). */
  sharedFocalItem?: string;
}

export interface RepeaterItemEdit {
  itemId: string;
  repeaterId: string;
  index: number;
  locked: readonly string[];
}

/**
 * Editor only: why the text of a repeater item cannot be edited in place.
 * `panel`: a static item; texts that are not marked editable are edited in
 * the block panel. `source`: the item comes from Pages, references or an app
 * and is edited where it is stored.
 */
export type RepeaterItemEditLock = 'panel' | 'source';

/** The aspect ratio field of blocks whose auto ratio declares no aspect-ratio (data-responsive-aspect). */
const RESPONSIVE_ASPECT_FIELDS: Record<string, string> = { 'core/image': 'aspect_ratio', 'core/post_card': 'image_aspect', 'core/hero': 'aspect_ratio' };

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};


/**
 * target/rel for an authored link: rel keeps simple tokens such as nofollow
 * and sponsored; only the boolean new-tab opt-in adds target and noopener.
 */
export function escapeHtml(value: unknown): string {
  if (value == null) return '';
  return String(value).replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]!);
}

function getRegistryEntry(
  registry: RenderBlocksOptions['registry'],
  typeId: string,
): BlockType | undefined {
  if (registry instanceof Map) return registry.get(typeId);
  return registry[typeId];
}

export function expandBlockAlias(
  block: Block,
  registry: RenderBlocksOptions['registry'],
  used?: Set<string>,
): { block: Block; blockType: BlockType } | undefined {
  let blockType = getRegistryEntry(registry, block.type);
  if (!blockType) return undefined;
  used?.add(blockType.id);
  let effectiveBlock: Block = block;
  let safety = 5;
  while (blockType.expand_to && safety-- > 0) {
    const target = getRegistryEntry(registry, blockType.expand_to.target);
    if (!target) break;
    effectiveBlock = {
      ...effectiveBlock,
      type: target.id,
      data: { ...blockType.expand_to.defaults, ...effectiveBlock.data },
    };
    blockType = target;
    used?.add(target.id);
  }
  return { block: effectiveBlock, blockType };
}

/**
 * Render a single block to HTML using its BlockType template. Recurses into
 * children/slots. Does NOT sanitize — the caller is responsible.
 *
 * Pre-render passes:
 *   1. Alias expansion — if `blockType.expand_to` is set, swap the block
 *      type for the target and merge the alias's defaults under the
 *      block's data. The page tree stays readable; the renderer reuses
 *      the target's template + styles.
 *   2. Repeater — if the resolved type's `container === 'repeater'`,
 *      hand off to `renderRepeater()` which loops the source and renders
 *      each item with the configured `item_block`.
 */
/** Home page of the page's language section, or `/` on a site without one. */
function sectionHomeHref(site: Record<string, unknown> | undefined, language: unknown): string {
  const sections = Array.isArray(site?.language_sections) ? site.language_sections as LanguageSection[] : [];
  const section = languageSectionFor(sections, language);
  return section ? applyTrailingSlash(section.home_path, (site?.trailing_slash as TrailingSlashPolicy | undefined) ?? 'always') : '/';
}

export function renderBlock(block: Block, options: RenderBlocksOptions): string {
  // Render version 37: a term's own blocks around the list that makes its archive page.
  const around = termBlocksAround(block, options);
  if (around) return around.before + renderBlock(block, around.options) + around.after;
  const site = options.context?.site;
  let html = renderBlockContent(block, options);
  // Transparent global/conditional/composed blocks pass through their children's markers.
  const type = getRegistryEntry(options.registry, block.type);
  if ((site?.footer_spacing != null || site?.footer_min_spacing != null) && block.type !== GLOBAL_BLOCK_TYPE_ID && !['core/show_if', 'template/show_if'].includes(block.type) && (!type || !isComposedBlockType(type))) {
    const effective = applyRouteOverrides(block, options.context?.route);
    html = injectAttrsIntoFirstTag(html, footerSpacingAttributes(effective, (site.styles ?? []) as SiteStyle[]));
  }
  // Without a site context (a bare preview) only the year expands, as before.
  if (!site) return resolveBuildVariables(html, undefined);
  return resolveAuthoredVariables(html, { year: site.current_year, renderVersion: resolveRenderVersion(options.renderVersion), siteName: site.name, fields: site.fields as Record<string, unknown> | undefined });
}

/**
 * On a term's archive page (render version 37), the term's intro and
 * `blocks_before` render just above, and `blocks_after` just below, the list
 * that makes the archive (RenderContext.category.block_id), through the same
 * renderer as a Page's blocks: heading, intro, the term's content, the
 * category links, the list. The intro is a Text block in
 * `<div class="tr-list-category-intro">`, spaced like the blocks around it.
 * They render, and the list then renders, with a context whose term has no
 * blocks and that marks them placed, so nothing inserts them twice.
 */
function termBlocksAround(block: Block, options: RenderBlocksOptions): { before: string; after: string; options: RenderBlocksOptions } | null {
  const scope = options.context?.category;
  const term = scope?.current?.term;
  if (!term || !block.id || block.id !== scope.block_id || options.termBlocksPlacedFor === block.id || !(term.intro || term.blocks_before?.length || term.blocks_after?.length) || !rendersTaxonomies(options.renderVersion)) return null;
  const { blocks_before: before, blocks_after: after, ...rest } = term;
  const inner: RenderBlocksOptions = { ...options, termBlocksPlacedFor: block.id, context: { ...options.context, category: { ...scope, current: { ...scope.current!, term: rest } } } };
  // Not part of the Page's block tree, so the editor never offers it for editing.
  const introBlock = categoryIntroBlock(scope);
  const intro = introBlock ? `<div class="tr-list-category-intro">${renderBlock(introBlock, { ...inner, annotate: false, editable: false })}</div>` : '';
  return { before: intro + (before?.length ? renderBlocks(before, inner) : ''), after: after?.length ? renderBlocks(after, inner) : '', options: inner };
}

function renderBlockContent(block: Block, options: RenderBlocksOptions): string {
  // Per-route settings first, so the alias defaults, bindings and validation
  // below see the data this route renders (route-overrides.ts).
  block = applyRouteOverrides(block, options.context?.route);
  // A repeater item's inline-edit target applies to that item block only.
  const itemEdit = options.repeaterItemEdit?.itemId === block.id ? options.repeaterItemEdit : undefined;
  if (options.repeaterItemEdit) options = { ...options, repeaterItemEdit: undefined };
  // Asset collection uses the same alias defaults and traversal limit.
  const expanded = expandBlockAlias(block, options.registry);
  if (!expanded) {
    const fallback = options.onMissingType ?? defaultMissingType;
    return fallback(block.type, block);
  }
  const { block: effectiveBlock, blockType } = expanded;
  // Only the grid's own cells are cards; transparent blocks pass that on.
  const gridCell = options.gridCell === true;
  if (gridCell && effectiveBlock.type !== GLOBAL_BLOCK_TYPE_ID && blockType.container !== 'conditional' && !isComposedBlockType(blockType)) {
    options = { ...options, gridCell: undefined };
  }

  // (1a) A global block reference renders the referenced blocks in place.
  if (effectiveBlock.type === GLOBAL_BLOCK_TYPE_ID) return renderGlobalBlockRef(block, effectiveBlock, options);

  // (1b) Forms 2.0: core/form delegates to the caller's formSource —
  // token minting and step prerendering live outside the pure renderer.
  if (effectiveBlock.type === 'core/form' && options.formSource) {
    const formId = String(effectiveBlock.data?.form_id ?? '');
    const label = String(effectiveBlock.data?.submit_label ?? '').trim();
    // Render version 16: the block's own width and button placement travel with it.
    const presentation = resolveRenderVersion(options.renderVersion) >= DATA_ATTRIBUTE_RENDER_VERSION ? formPresentationOptions(effectiveBlock.data) : {};
    const html = formId ? options.formSource(formId, { ...(label ? { submit_label: label } : {}), ...presentation }) : undefined;
    if (html === undefined) return `<!-- core/form: unknown form_id ${escapeHtml(formId)} -->`;
    // Render version 41: a style chosen for the submit button of this form.
    const partAttrs = partStyleAttributes(blockType, effectiveBlock.data, options.renderVersion);
    return Object.keys(partAttrs).length ? injectAttrsIntoFirstTag(html, partAttrs) : html;
  }

  // (1c) A composed block type renders its block tree with the instance's
  // props in context (composed-blocks.ts).
  if (isComposedBlockType(blockType)) return renderComposedBlock(block, effectiveBlock, blockType, options);

  // (2) Repeater container. Diverge here — the regular template path
  // doesn't know how to loop over items.
  if (blockType.container === 'repeater') {
    const compiled = compileResponsiveData(effectiveBlock, blockType, options.renderVersion);
    resolveFieldBindings(blockType, compiled.flatData, options);
    localizeDefaultLabels(blockType, compiled.flatData, options);
    const responsiveBlock: Block = { ...effectiveBlock, data: compiled.flatData };
    let html = renderRepeater(responsiveBlock, blockType, options);
    const effects = effectContext(options);
    const effectAttrs = motionAttributes(blockType, compiled.flatData, effects);
    // A gallery opens its images larger unless it says not to (render version 14).
    if (effects.renderVersion >= 14 && block.type === 'core/gallery' && compiled.flatData.lightbox !== false) Object.assign(effectAttrs, lightboxAttributes(effects.language));
    if (Object.keys(effectAttrs).length) html = injectAttrsIntoFirstTag(html, effectAttrs);
    // Render version 36: a grouped or filtered list has a root per group inside
    // a wrapper; each root takes the responsive settings, not the first element.
    const everyRoot = resolveRenderVersion(options.renderVersion) >= REPEATER_RESPONSIVE_ROOTS_RENDER_VERSION;
    const repeaterBid = sanitizeCssId(effectiveBlock.id);
    // An explicit mobile baseline opts into the authored column map. Preserve
    // the one-column mobile default for scalar counts and maps without mobile.
    if (isResponsiveValue(effectiveBlock.data.cols) && effectiveBlock.data.cols.mobile != null && effectiveBlock.data.mobile_cols == null) {
      html = everyRoot ? injectAttrsIntoRepeaterRoots(html, repeaterBid, { 'data-responsive-cols': 'true' }) : injectAttrsIntoFirstTag(html, { 'data-responsive-cols': 'true' });
    }
    // Annotate the repeater's own root so the rendered element maps back to
    // the authored (alias) block — its looped items carry synthetic ids that
    // aren't in the tree, so without this a repeater would be an un-targetable
    // hole for the editor's canvas hit-test. Uses the pre-alias id + type to
    // match get_page_blocks (same contract as the normal path below).
    if (options.provenance && block.id) html = injectAttrsIntoFirstTag(html, { 'data-source-block-id': block.id, 'data-source-block-type': block.type });
    if (options.annotate && block.id) {
      html = injectAttrsIntoFirstTag(html, { 'data-block-id': block.id, 'data-block-type': block.type });
    }
    if (compiled.hasOverrides) {
      const taken = everyRoot ? takeRepeaterRootBaselines(html, repeaterBid, compiled.cssVars) : takeResponsiveBaselines(html, compiled.cssVars, options.renderVersion);
      html = taken.html;
      html += renderResponsiveStyleBlock(
        sanitizeCssId(effectiveBlock.id),
        compiled.cssVars,
        compiled.mappedCss,
        resolveBreakpointWidths(effectiveBlock.data?.responsive_breakpoints ?? options.context?.site?.responsive_breakpoints),
        options.renderVersion,
        taken.values,
      );
    }
    html = applyVisibility(html, effectiveBlock, options);
    html = applySiteStyle(html, effectiveBlock, blockType, options.renderVersion);
    html = applyStyleOverrides(html, effectiveBlock, blockType, options.renderVersion);
    return html;
  }

  // (3) Conditional container. Render children only if the condition
  // (a tiny expression against the context) is truthy. Useful for
  // template blocks like "only show the featured image section if the
  // page has one".
  if (blockType.container === 'conditional') {
    if (!conditionShows(effectiveBlock, blockType, options)) return '';
    return effectiveBlock.children ? renderBlocks(effectiveBlock.children, options) : '';
  }

  let template = blockOutputForVersion(blockType, options.renderVersion).template;
  // Inline-edit stamping happens on the TEMPLATE (before substitution) so
  // the wrapper always encloses exactly the field's own token.
  if (itemEdit) {
    template = stampEditableTextTokens(template, blockType, effectiveBlock, (name) => itemEdit.locked.includes(name)
      ? null : `${itemEdit.repeaterId}:items.${itemEdit.index}.${name}`);
  } else if (options.editable && block.id) {
    const blockId = block.id;
    template = stampEditableTextTokens(template, blockType, effectiveBlock, (name) => `${blockId}:${name}`);
  }
  // A Site logo outside the image and text mode renders none of that mode's fields (site-logo.ts).
  const compiled = compileResponsiveData(effectiveBlock.type === SITE_LOGO_TYPE_ID ? siteLogoRenderBlock(effectiveBlock, options.renderVersion) : effectiveBlock, blockType, options.renderVersion);

  resolveFieldBindings(blockType, compiled.flatData, options);
  localizeDefaultLabels(blockType, compiled.flatData, options);

  if (effectiveBlock.type === 'template/page_featured_image') {
    const d = compiled.flatData;
    const page = options.context?.page;
    const imageField = String(d.field ?? 'og_image');
    d.selected_page_image = page?.[imageField] ?? '';
    if (!String(d.selected_page_image).trim()) return '';
    Object.assign(d, featuredImageMarkup(effectiveBlock, d, imageField, options));
  }
  if (effectiveBlock.type === 'template/page_date') {
    const fieldName = String(compiled.flatData.field ?? 'date_published');
    compiled.flatData.selected_page_date = options.context?.page?.[fieldName]
      ?? '';
    if (!String(compiled.flatData.selected_page_date).trim()) return '';
    // A format left at the block default follows the site's date format.
    const blockFormat = compiled.flatData.format;
    const dateFormat = blockFormat && blockFormat !== 'MMM D, YYYY' ? blockFormat : options.context?.site?.date_format ?? blockFormat;
    compiled.flatData.selected_page_date_text = formatDisplayDate(compiled.flatData.selected_page_date, options.context?.page?.language ?? options.context?.site?.language, dateFormat);
  }
  if (effectiveBlock.type === 'template/page_excerpt' && !String(options.context?.page?.excerpt ?? '').trim()) return '';
  if (effectiveBlock.type === 'template/page_author' && !String((options.context?.page?.author as { name?: string } | undefined)?.name ?? '').trim()) return '';
  if (effectiveBlock.type === 'template/site_logo') {
    const site = options.context?.site;
    // An animated logo without an ordinary image shows the animation's own file until it is written into the page (logo-animation.ts).
    const logo = compiled.flatData.image || site?.logo || logoAnimationSource(compiled.flatData);
    const name = compiled.flatData.text || site?.name || 'Home';
    // From render version 36 the image carries its displayed height, so the
    // SEO transform can ask for a file of the logo's own width (seo-transform.ts).
    // In the image and text mode the tallest per-breakpoint height_px counts
    // too; the Image mode keeps the height it published with.
    const breakpointHeights = siteLogoShowsImageAndText(compiled.flatData, options.renderVersion) && isResponsiveValue(effectiveBlock.data?.height_px)
      ? Object.values(effectiveBlock.data.height_px as Record<string, unknown>).map(height_px => ({ height_px })) : [];
    const logoHeight = resolveRenderVersion(options.renderVersion) >= SITE_LOGO_SIZES_RENDER_VERSION
      ? siteLogoHeight(compiled.flatData, [...Object.values(effectiveBlock.responsive ?? {}).map(override => override?.data_overrides ?? {}), ...breakpointHeights]) : 0;
    // From render version 37 it may also list its small logo variants.
    const logoVariants = logoHeight && resolveRenderVersion(options.renderVersion) >= LOGO_VARIANTS_RENDER_VERSION;
    const imageAttributes = `${logoHeight ? ` ${SITE_LOGO_HEIGHT_ATTRIBUTE}="${logoHeight}"` : ''}${logoVariants ? ` ${SITE_LOGO_VARIANTS_ATTRIBUTE}="1"` : ''}`
      + logoAnimationAttributes(compiled.flatData, site?.motion === 'reduced', value => escapeHtml(value));
    // From render version 37 the image and the text share the link; the text
    // names it, so the image's alt text is empty (site-logo.ts). Below 37 the
    // mode renders as the Image mode.
    compiled.flatData.site_logo_html = siteLogoShowsImageAndText(compiled.flatData, options.renderVersion)
      ? siteLogoImageAndTextHtml({ image: logo ? String(logo) : '', text: String(name), textStyleId: compiled.flatData.text_style_id, imageAttributes }, value => escapeHtml(value))
      : compiled.flatData.mode !== 'text' && logo
        ? `<img src="${escapeHtml(logo)}" alt="${escapeHtml(name)}"${imageAttributes} />` : escapeHtml(name);
    // The logo links to the home page of the page's language section.
    compiled.flatData.site_logo_href = sectionHomeHref(site, options.context?.page?.language);
  }
  // The site title links to the same home page when it is set to (render version 16).
  if (effectiveBlock.type === 'template/site_title') compiled.flatData.site_title_href = sectionHomeHref(options.context?.site, options.context?.page?.language);
  if (effectiveBlock.type === 'template/page_breadcrumbs') {
    // On a site with language sections the home crumb is the home page of the
    // page's language, and the untouched default label follows that language.
    const site = options.context?.site;
    const sections = Array.isArray(site?.language_sections) ? site.language_sections as LanguageSection[] : [];
    const authoredLabel = String(compiled.flatData.home_label ?? '').trim();
    const homeLabel = sections.length && (!authoredLabel || authoredLabel === 'Home')
      ? uiText(options.context?.page?.language ?? site?.language, 'home')
      : authoredLabel || 'Home';
    compiled.flatData.breadcrumbs_html = renderBreadcrumbs(
      options.context?.page?.breadcrumbs,
      homeLabel,
      sectionHomeHref(site, options.context?.page?.language),
    );
  }
  if (effectiveBlock.type === 'core/table_of_contents') {
    const prepared = prepareHeadingOutline(renderPageBody(options));
    const maxLevel = compiled.flatData.levels === 'h2' ? 2 : compiled.flatData.levels === 'h2-h4' ? 4 : 3;
    const headings = prepared.headings.filter((heading) => heading.level <= maxLevel);
    compiled.flatData.toc_items_html = headings
      .map((heading) => `<li data-level="${heading.level}"><a href="#${escapeHtml(heading.id)}">${escapeHtml(heading.text)}</a></li>`)
      .join('');
    compiled.flatData.toc_empty = headings.length === 0 ? 'true' : 'false';
  }
  if (effectiveBlock.type === 'template/page_navigation') {
    const item = options.context?.page ?? {};
    const collection = options.context?.content_type ?? {};
    const previous = navigationLinkData('previous', compiled.flatData, item, collection);
    const next = navigationLinkData('next', compiled.flatData, item, collection);
    compiled.flatData.previous_url = previous.url;
    compiled.flatData.previous_title = previous.title;
    compiled.flatData.previous_empty = previous.url ? 'false' : 'true';
    compiled.flatData.next_url = next.url;
    compiled.flatData.next_title = next.title;
    compiled.flatData.next_empty = next.url ? 'false' : 'true';
  }
  if (['core/navigation', 'core/navigation_links'].includes(effectiveBlock.type)) {
    if (!String(compiled.flatData.menu_label ?? '').trim()) compiled.flatData.menu_label = 'Menu';
    // A blank group label renders the bare list (render version 13).
    if (effectiveBlock.type === 'core/navigation_links') {
      compiled.flatData.group_label = String(compiled.flatData.group_label ?? '').trim();
      compiled.flatData.navigation_label_id = `nav-label-${effectiveBlock.id}`;
    }
    if (isMenuNavigation(effectiveBlock) && resolveRenderVersion(options.renderVersion) >= 15) {
      // A site menu instead of the block's own links (render version 15).
      const page = options.context?.page;
      const menu = renderMenuNavigation(effectiveBlock, options.menuSource, {
        currentPath: String(page?.path ?? page?.url ?? (page?.slug ? `/${String(page.slug)}` : '/')),
        language: page?.language ?? options.context?.site?.language,
        pageSource: options.pageSource as Parameters<typeof renderMenuNavigation>[2]['pageSource'],
        renderVersion: options.renderVersion,
        taxonomyArchives: options.context?.taxonomy_archives,
        trailingSlash: options.context?.pagination?.trailing_slash,
      });
      compiled.flatData.navigation_links_html = menu.html;
      if (menu.submenus) compiled.flatData.navigation_submenus = 'true';
    } else {
      compiled.flatData.navigation_links_html = renderNavigationLinks(
        effectiveBlock.data?.links,
        options.context?.page,
        effectiveBlock.type === 'core/navigation_links',
        String(options.context?.site?.url ?? ''),
      );
    }
  }
  if (effectiveBlock.type === 'core/tabs') prepareTabs(compiled.flatData, effectiveBlock.id, effectiveBlock.slots, { authored: effectiveBlock.data, language: options.context?.page?.language ?? options.context?.site?.language, renderVersion: options.renderVersion });
  // Read only by the render version 7 templates (block-media.ts).
  if (effectiveBlock.type === 'core/video') {
    const renderVersion = resolveRenderVersion(options.renderVersion);
    compiled.flatData.video_html = videoPlayerHtml(compiled.flatData, {
      language: options.context?.page?.language ?? options.context?.site?.language,
      renderVersion,
    });
    // data-source names what plays (render version 31: the address decides).
    if (renderVersion >= VIDEO_SOURCE_FROM_ADDRESS_RENDER_VERSION) compiled.flatData.source = videoSource(compiled.flatData, renderVersion);
  }
  if (effectiveBlock.type === 'core/hero') {
    // A site with reduced motion shows the hero image instead of its video (render version 14).
    const still = resolveRenderVersion(options.renderVersion) >= 14 && options.context?.site?.motion === 'reduced';
    compiled.flatData.hero_video_html = still ? '' : heroVideoHtml(compiled.flatData, options.context?.page?.language ?? options.context?.site?.language,
      backgroundVideoPauseButton(compiled.flatData, resolveRenderVersion(options.renderVersion)),
      backgroundVideoSound(compiled.flatData, resolveRenderVersion(options.renderVersion)) ? { startMuted: compiled.flatData.background_video_start_muted !== false } : undefined);
  }
  // Render version 37: an embed keeps its height while loading and can show fallback content (embed-fallback.ts).
  if (blockType.id === 'core/embed' && resolveRenderVersion(options.renderVersion) >= EMBED_FALLBACK_RENDER_VERSION) {
    compiled.flatData.embed_attrs = embedRootAttributes(compiled.flatData);
    compiled.flatData.embed_fallback_html = embedFallbackHtml(compiled.flatData.fallback);
  }
  // An embed that waits for cookie consent keeps its html inert (consent-embed.ts).
  const consentGated = blockType.id === 'core/embed' && compiled.flatData.consent === 'optional';
  if (consentGated) {
    const site = options.context?.site;
    const consent = site?.cookie_consent as { labels?: unknown } | undefined;
    compiled.flatData.html = consentEmbedHtml(String(compiled.flatData.html ?? ''), {
      placeholder: compiled.flatData.consent_placeholder,
      language: options.context?.page?.language ?? site?.language,
      consentLabels: consent?.labels,
    });
  }
  if (effectiveBlock.type === 'core/testimonial') compiled.flatData.rating_html = ratingHtml(compiled.flatData.rating, options.context?.page?.language ?? options.context?.site?.language);
  if (effectiveBlock.type === 'core/navigation_form') prepareNavigationForm(compiled.flatData, effectiveBlock.id, effectiveBlock.data, effectiveBlock.data?.responsive_breakpoints ?? options.context?.site?.responsive_breakpoints);
  if (effectiveBlock.type === 'core/navigation_menu') {
    compiled.flatData.menu_mobile_override = String(!!effectiveBlock.slots?.[1]?.length);
    // Unset: 1024 before render version 31, from it the number of links decides (after the slots render).
    compiled.flatData.collapse_below = menuCollapseSetting(compiled.flatData.collapse_below, resolveRenderVersion(options.renderVersion));
  }
  if (['core/container', 'core/section'].includes(effectiveBlock.type)) {
    compiled.flatData.surface_gradient_css = surfaceGradientCss(compiled.flatData.background_gradient);
  }
  if (effectiveBlock.type === 'core/post_card') {
    preparePostCardData(compiled.flatData, options.context?.item, resolveRenderVersion(options.renderVersion));
    // The machine-readable date is always the card's own date, never block data.
    compiled.flatData.date_iso = compiled.flatData.date ?? '';
    if (resolveRenderVersion(options.renderVersion) >= 14 && compiled.flatData.date) {
      const language = options.context?.page?.language ?? options.context?.site?.language;
      compiled.flatData.date = formatDisplayDate(compiled.flatData.date, language, postCardDateFormat(options.context?.site?.date_format, language, resolveRenderVersion(options.renderVersion)));
    }
  }
  if (effectiveBlock.type === 'core/site_field') {
    const site = options.context?.site;
    const prepared = prepareSiteField(compiled.flatData, {
      values: site?.fields, definitions: options.siteFieldDefinitions,
      language: options.context?.page?.language ?? site?.language, timeZone: siteTimeZone(site), dateFormat: site?.date_format,
      now: options.now, onClockOutput: options.onClockOutput, pageSource: options.pageSource, liveBaseUrl: site?.live_base_url,
    });
    if (!prepared.html && !prepared.attrs) return '';
    Object.assign(compiled.flatData, { site_field_html: prepared.html, site_field_format: prepared.format, site_field_empty: prepared.empty, site_field_attrs: prepared.attrs, tag: prepared.tag });
  }
  if (effectiveBlock.type === 'core/snippet') {
    const prepared = prepareSnippet(compiled.flatData, { source: options.snippetSource, liveBaseUrl: options.context?.site?.live_base_url, now: options.now });
    if (!prepared) return '';
    Object.assign(compiled.flatData, { snippet_html: prepared.html, snippet_attrs: prepared.attrs, tag: prepared.tag });
  }
  if (effectiveBlock.type === 'core/share_buttons') {
    const page = options.context?.page as Record<string, unknown> | undefined;
    const share = shareButtonsHtml(compiled.flatData, {
      url: sharedPageUrl(options.context as never), title: typeof page?.title === 'string' ? page.title : '',
      language: page?.language ?? options.context?.site?.language,
    });
    if (!share.html) return '';
    Object.assign(compiled.flatData, { share_html: share.html, share_attrs: share.attrs });
  }
  let fieldListHtml: string | undefined;
  if (effectiveBlock.type === 'core/field_list') {
    const content = renderFieldList(compiled.flatData, options, escapeHtml);
    if (!content) return '';
    fieldListHtml = content;
    compiled.flatData.field_list_html = '<!--typeroll-field-list-->';
    compiled.flatData.layout = compiled.flatData.layout === 'two-column' ? 'two-column' : 'stack';
  }

  // Derived fields — the template engine doesn't loop or branch, so
  // structured values become prebuilt HTML the template includes raw.
  //
  // 'icon': `{name}_svg` — inline SVG for known CORE_ICONS names, the
  // HTML-escaped raw value otherwise (emoji/text stand-ins keep working).
  //
  // 'choices' (form/* blocks): `{name}_options_html` — <option> rows or
  // radio/checkbox <label> rows per FieldDefinition.choices_markup. Input
  // name comes from the block's own `name` field; everything is escaped
  // here, so the raw {{{…}}} token is injection-safe.
  for (const field of blockType.schema ?? []) {
    if (field.type === 'icon') {
      compiled.flatData[`${field.name}_svg`] = renderIconHtml(
        String(compiled.flatData[field.name] ?? ''),
      );
    }
    if (field.type === 'choices') {
      // Render version 30: a select's first, unselectable answer shows its placeholder.
      const placeholder = field.choices_markup === 'select' && resolveRenderVersion(options.renderVersion) >= SELECT_PLACEHOLDER_RENDER_VERSION
        ? String(effectiveBlock.data?.placeholder ?? '').trim() : '';
      compiled.flatData[`${field.name}_options_html`] = renderChoicesHtml(
        effectiveBlock.data?.[field.name],
        field.choices_markup ?? 'select',
        String(effectiveBlock.data?.name ?? ''),
        effectiveBlock.data?.required === true,
        placeholder,
      );
    }
  }
  // A required text field, text area or select says so in its markup
  // (aria-required), as the server reads `required` (form-fields.ts). The
  // runtime sets the native property; the attribute is additive and changes
  // nothing visible, so it applies on every render version.
  if (ARIA_REQUIRED_FIELD_TYPES.has(effectiveBlock.type)) compiled.flatData.aria_required = effectiveBlock.data?.required === true;

  // Style fields for a block part (`<part>_style_id`) derive `<part>_class`:
  // the chosen style, else the site's style with the field's standard role
  // (see siteStylesCss).
  for (const field of blockType.schema ?? []) {
    if (field.type !== 'style' || !field.style_default_role || !field.name.endsWith('_style_id')) continue;
    const value = compiled.flatData[field.name];
    compiled.flatData[field.name.replace(/_style_id$/, '_class')] = typeof value === 'string' && STYLE_ID_PATTERN.test(value) ? styleClassName(value) : `tr-role-${field.style_default_role}`;
  }
  if (effectiveBlock.type === 'core/heading') {
    const d = compiled.flatData;
    // Render version 36: no empty heading element (a field it is bound to is
    // unset). The editor keeps it, so it can still be selected and filled in.
    if (!options.editable && !String(d.text ?? '').trim() && resolveRenderVersion(options.renderVersion) >= EMPTY_HEADING_HIDDEN_RENDER_VERSION) return '';
    // Whitespace-only parts render nothing, like empty ones.
    for (const part of ['eyebrow', 'subtitle']) if (typeof d[part] === 'string' && !(d[part] as string).trim()) d[part] = '';
    d.heading_group = Boolean(d.eyebrow || d.subtitle);
  }
  if (['core/heading', 'core/rich_heading'].includes(effectiveBlock.type)) compiled.flatData.heading_anchor_attr = compiled.flatData.anchor_id ? ` id="${escapeHtml(compiled.flatData.anchor_id)}"` : '';
  if (effectiveBlock.type === 'core/image') {
    const d = compiled.flatData;
    // Render version 36: no picture, no image (an unset field it is bound to). The editor keeps the empty frame.
    if (!options.editable && !String(d.src ?? '').trim() && resolveRenderVersion(options.renderVersion) >= EMPTY_IMAGE_HIDDEN_RENDER_VERSION) return '';
    const positive = (v: unknown) => Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : 0;
    const w = positive(d.original_width), h = positive(d.original_height);
    const maximum = positive(d.max_width) || (d.width === 'original' ? w : 0);
    // Render version 16 writes the maximum as a custom property, applied from the instance layer.
    const v16Image = resolveRenderVersion(options.renderVersion) >= DATA_ATTRIBUTE_RENDER_VERSION;
    d.image_size_style = maximum ? (v16Image ? `--image-max:min(100%,${maximum}px)` : `max-width:min(100%,${maximum}px)`) : '';
    if (maximum && v16Image) d.image_spacing_attrs_v16 = ' data-max-width';
    // A capped image never renders wider than its maximum.
    const sizes = maximum ? ` sizes="(max-width: ${maximum}px) 100vw, ${maximum}px"` : '';
    // From render version 31 an image without alt text of its own is marked, and the SEO transform gives it the media library's (LIBRARY_ALT_MARKER).
    const libraryAlt = d.src && !d.alt && resolveRenderVersion(options.renderVersion) >= LIBRARY_ALT_RENDER_VERSION ? ` ${LIBRARY_ALT_MARKER}` : '';
    // This width is the file's own, not one the author chose for the page (render version 42, seo-transform.ts).
    const fileWidth = w && !sizes && resolveRenderVersion(options.renderVersion) >= AUTHOR_WIDTH_SIZES_RENDER_VERSION ? ` ${FILE_WIDTH_MARKER}` : '';
    const img = `<img src="${escapeHtml(d.src ?? '')}" alt="${escapeHtml(d.alt ?? '')}"${libraryAlt}${w ? ` width="${w}"` : ''}${h ? ` height="${h}"` : ''}${sizes}${fileWidth} loading="lazy" decoding="async" />`;
    // The marker lets the SEO transform add AVIF/WebP sources for both images.
    const picture = d.mobile_src ? `<picture data-tr-art-direction><source media="${mobileImageMedia(effectiveBlock.data, options)}" srcset="${escapeHtml(d.mobile_src)}" />${img}</picture>` : img;
    const frame = `<span class="block-image-frame">${picture}</span>`;
    d.image_markup = d.link ? `<a href="${escapeHtml(d.link)}" class="block-image-link"${linkTargetAttributes(d.link_rel, d.new_tab)}>${frame}</a>` : frame;
    d.image_caption_html = d.caption_html || escapeHtml(d.caption ?? '');
    // Mark authored spacing so an unset field never overrides the surrounding flow.
    const authored = (name: string) => { const value = effectiveBlock.data?.[name]; return value !== undefined && value !== null && value !== ''; };
    d.image_spacing_attrs = `${authored('spacing_before_px') ? ' data-spacing-before' : ''}${authored('spacing_after_px') ? ' data-spacing-after' : ''}${d.image_spacing_attrs_v16 ?? ''}`;
  }
  // Render version 44: a logo without a picture, and a comparison that lacks one of its two, would be an <img>
  // without an address. They are not shown; the editor keeps them, so the picture can be chosen.
  if (!options.editable && resolveRenderVersion(options.renderVersion) >= IMAGELESS_MARKUP_RENDER_VERSION) {
    const unset = (name: string) => !String(compiled.flatData[name] ?? '').trim();
    if (effectiveBlock.type === 'core/logo_item' && unset('src')) return '';
    if (effectiveBlock.type === 'core/before_after' && (unset('before_image') || unset('after_image'))) return '';
  }
  if (effectiveBlock.type === 'core/logo_item' && resolveRenderVersion(options.renderVersion) >= LOGO_CLOUD_SOURCES_RENDER_VERSION) {
    // Render version 36: a link carries its rel and new tab; a logo without one is no empty link.
    const d = compiled.flatData;
    const img = `<img src="${escapeHtml(d.src ?? '')}" alt="${escapeHtml(d.alt ?? '')}" loading="lazy" />`;
    const link = typeof d.link === 'string' ? d.link.trim() : '';
    d.logo_html = link
      ? `<a href="${escapeHtml(link)}" class="block-logo-link"${linkTargetAttributes(d.link_rel === 'follow' ? '' : d.link_rel, d.new_tab === true)}>${img}</a>`
      : `<span class="block-logo-link">${img}</span>`;
  }
  const columnThreshold = effectiveBlock.type === 'core/columns' && typeof compiled.flatData.stack_below_px === 'number' && Number.isFinite(compiled.flatData.stack_below_px)
    ? Math.min(1600, Math.max(320, Math.round(compiled.flatData.stack_below_px))) : null;
  if (columnThreshold !== null) compiled.flatData.stack_below = 'custom';
  if (effectiveBlock.type === 'core/button') {
    // Only the typed opt-in may change browsing context; never trust a supplied
    // prepared flag or coerce strings such as 'false' to true.
    // Byte-identical to earlier output when no rel is set (render version references).
    compiled.flatData.button_link_attrs = linkTargetAttributes(compiled.flatData.link_rel, compiled.flatData.new_tab).trimStart();
  }
  if (effectiveBlock.type === 'core/icon_box') {
    const d = compiled.flatData;
    const linked = d.whole_card_link === true && String(d.link ?? '').trim() !== '' && String(d.heading ?? '').trim() !== '';
    d.iconbox_linked = linked;
    d.iconbox_unlinked = !linked;
    d.iconbox_secondary = !linked && Boolean(String(d.link ?? '').trim());
    d.link_label ||= d.heading || 'Learn more';
  }
  if (resolveRenderVersion(options.renderVersion) >= 4) {
    prepareListBlockItems(effectiveBlock.type, compiled.flatData);
    // A container set to link without a usable address renders as a plain
    // container, so linked and unlinked items of one list can share a design.
    if (effectiveBlock.type === 'core/container' && compiled.flatData.tag === 'a' && !safeLinkHref(compiled.flatData.href)) compiled.flatData.tag = 'div';
  }
  prepareArticleBlockData(effectiveBlock.type, compiled.flatData, options.context?.page?.language ?? options.context?.site?.language);
  // From render version 12 a flex container that is a column at every
  // breakpoint says so, and its width-constrained child containers fill it.
  if (effectiveBlock.type === 'core/container' && compiled.flatData.container_kind === 'container' && resolveRenderVersion(options.renderVersion) >= 12) {
    const direction = effectiveBlock.data?.direction;
    const values = direction && typeof direction === 'object' ? Object.values(direction as Record<string, unknown>) : [direction];
    if (values.every(value => value === undefined || value === null || value === '' || value === 'column')) {
      compiled.flatData.container_attributes_html = `${compiled.flatData.container_attributes_html ?? ''} data-column-only="true"`.trim();
    }
  }
  // From render version 23 an article container that sets its heading spacing
  // says so, and that spacing is the space around its headings (content-well.ts).
  // A value set only from a larger breakpoint applies from there; below it the
  // container spaces its headings as one without the value.
  const headingSpaceFrom: Partial<Record<'before' | 'after', Breakpoint>> = {};
  if (effectiveBlock.type === 'core/container' && compiled.flatData.rhythm === 'article' && resolveRenderVersion(options.renderVersion) >= HEADING_SPACE_RENDER_VERSION) {
    for (const side of ['before', 'after'] as const) {
      const from = firstSetBreakpoint(effectiveBlock.data?.[`heading_${side}_px`]);
      if (from) headingSpaceFrom[side] = from;
    }
    const marks = (['before', 'after'] as const).filter(side => headingSpaceFrom[side] === 'mobile').map(side => `data-heading-${side}`);
    if (marks.length) compiled.flatData.container_attributes_html = `${compiled.flatData.container_attributes_html ?? ''} ${marks.join(' ')}`.trim();
  }
  // Link fields resolve to href/target/rel; a template that loops gets the
  // same derived values inside every array item (block-fields.ts).
  const loops = usesExtendedSections(template);
  if (loops || blockType.schema?.some(field => field.type === 'link')) {
    const derived = deriveFieldValues(
      (blockType.schema ?? []).filter(field => field.type === 'link' || (loops && (field.type === 'array' || field.type === 'object'))),
      compiled.flatData, pageUrlResolverFromSource(options.pageSource));
    Object.assign(compiled.flatData, derived);
  }
  const storyAttrs = prepareStoryBlock(blockType, compiled.flatData, { language: options.context?.page?.language ?? options.context?.site?.language, reduced: resolveRenderVersion(options.renderVersion) >= 14 && options.context?.site?.motion === 'reduced' });
  let html = substituteFields(template, compiled.flatData, options.context);
  const numericStyles = (blockType.schema ?? []).flatMap(field => {
    if (!fieldRendersAt(field, options.renderVersion)) return [];
    const value = numericPresentationValue(field, compiled.flatData[field.name]);
    return value === undefined ? [] : [`--${field.name}:${value}`];
  });
  if (numericStyles.length) html = mergeAttrsIntoFirstTag(html, { style: numericStyles.join(';') }) ?? html;
  // Render version 26: a card in a grid with one link destination is
  // clickable everywhere (clickable-cards.ts).
  let clickableCard = false;
  const cardCandidate = gridCell && effectiveBlock.type === 'core/container' && compiled.flatData.tag !== 'a'
    && compiled.flatData.clickable !== 'off' && resolveRenderVersion(options.renderVersion) >= CLICKABLE_CARDS_RENDER_VERSION;
  html = substituteChildren(html, effectiveBlock, options, blockType, cardCandidate ? (inner) => {
    const marked = clickableCardContent(inner);
    if (marked === null) return inner;
    clickableCard = true;
    return marked;
  } : undefined);
  html = substituteSlots(html, effectiveBlock, blockType, options);
  if (effectiveBlock.type === 'core/navigation_menu' && compiled.flatData.collapse_below === 'auto') html = resolveAutomaticMenuCollapse(html);
  // Insert prepared field rows after all template passes. Authored values and
  // row markup must never become a second Page-context template evaluation.
  if (fieldListHtml !== undefined) html = html.replace('<!--typeroll-field-list-->', () => fieldListHtml!);
  // Render version 14: media behind the block and its entrance animation (block-effects.ts).
  const effects = effectContext(options);
  const background = backgroundMedia(blockType, compiled.flatData, effects);
  html = insertAfterFirstTag(html, background.html);

  // Inject responsive / visibility attributes onto the outermost element.
  // Both rely on the block's id being CSS-safe (alphanumeric + _ + -);
  // sanitizeCssId() escapes anything else.
  const bid = sanitizeCssId(effectiveBlock.id);
  const overText = textOverMedia(blockType, compiled.flatData, effects, effectiveBlock.data ?? {});
  if (overText.style) html = mergeAttrsIntoFirstTag(html, { style: overText.style }) ?? html;
  // Render version 25: the block's image zooms on hover (block-effects.ts).
  const zoom = hoverZoom(blockType, compiled.flatData, effects);
  if (zoom.style) html = mergeAttrsIntoFirstTag(html, { style: zoom.style }) ?? html;
  const rootAttrs: Record<string, string> = { ...background.attrs, ...overText.attrs, ...zoom.attrs, ...motionAttributes(blockType, compiled.flatData, effects), ...storyAttrs };
  if (clickableCard) rootAttrs['data-clickable-card'] = '';
  if (blockType.id === 'core/grid' && isResponsiveValue(effectiveBlock.data.cols)) rootAttrs['data-responsive-cols'] = 'true';
  // An image whose aspect ratio is auto declares none, so its width and height attributes keep its space before it
  // loads. With a ratio per screen width the ratio is declared at every width, as before (core-blocks.ts, tier1-blocks.ts).
  const aspectField = RESPONSIVE_ASPECT_FIELDS[blockType.id];
  if (aspectField && isResponsiveValue(effectiveBlock.data?.[aspectField]) &&
    (blockType.id !== 'core/hero' || resolveRenderVersion(options.renderVersion) >= HERO_RESPONSIVE_ASPECT_RENDER_VERSION)) rootAttrs['data-responsive-aspect'] = 'true';
  if (consentGated) rootAttrs['data-tr-consent-embed'] = 'optional';
  // Render version 25: a block's own text size wins over its style's size (site-styles.ts).
  if (resolveRenderVersion(options.renderVersion) >= OWN_TEXT_SIZE_RENDER_VERSION && blockType.schema.some(field => field.name === 'font_size_px') &&
    hasFieldValue(effectiveBlock.data?.font_size_px)) rootAttrs['data-own-size'] = 'true';
  if (blockType.schema.some(field => field.css_unit && fieldRendersAt(field, options.renderVersion))) rootAttrs['data-presentation'] = encodeURIComponent(blockType.id);
  // This block's own focal point wins over the picture's; the image transform reads and removes the marker.
  if (options.sharedFocalItem !== block.id && ownFocalWins(block, blockType)) rootAttrs[OWN_FOCAL_MARKER] = '';
  Object.assign(rootAttrs, versionSettingAttributes(blockType, compiled.flatData, options.renderVersion));
  // Render version 37: the layout of a Site logo in the image and text mode (site-logo.ts).
  if (effectiveBlock.type === SITE_LOGO_TYPE_ID) Object.assign(rootAttrs, siteLogoAttributes(compiled.flatData, Boolean(compiled.flatData.image || options.context?.site?.logo || logoAnimationSource(compiled.flatData)), options.renderVersion));
  // data-bid is normally only needed when responsive overrides target it —
  // but an instance script's IIFE resolves its own element by this selector,
  // so a block carrying code in a declared script_field needs it too or its
  // JS silently no-ops on the published site.
  const carriesInstanceScript = (blockType.script_fields ?? []).some((f) => {
    const v = effectiveBlock.data?.[f];
    return typeof v === 'string' && v.trim() !== '';
  });
  if (compiled.hasOverrides || carriesInstanceScript || columnThreshold !== null) rootAttrs['data-bid'] = bid;
  // The instance's own part styles (block-parts.ts); absent without a choice.
  if (blockType.parts?.length) Object.assign(rootAttrs, partStyleAttributes(blockType, effectiveBlock.data, options.renderVersion));
  // Block provenance — lets an agent map the rendered element back to the
  // authored block it should edit. Uses the original (pre-alias-expansion)
  // id + type so it matches what get_page_blocks returns.
  if (options.provenance && block.id) { rootAttrs['data-source-block-id'] = block.id; rootAttrs['data-source-block-type'] = block.type; }
  if (options.annotate && block.id) {
    rootAttrs['data-block-id'] = block.id;
    rootAttrs['data-block-type'] = block.type;
  } else if (blockOutputForVersion(blockType, options.renderVersion).script) {
    // Script-bearing blocks ALWAYS need the type attribute — it's the
    // selector the client runtime's init() uses to find instances
    // (window.TyperollBlocks.register(id, …) → querySelectorAll on
    // [data-block-type=id]). Without this, scripted blocks initialized in
    // the editor preview (annotate on) but were DEAD on deployed sites.
    // Uses the resolved type id: that's the id the script registers under
    // (aliases run the target's script).
    rootAttrs['data-block-type'] = blockType.id;
  } else if (compiled.flatData.navigation_submenus === 'true') {
    // The submenu runtime finds its blocks the same way (render version 15).
    rootAttrs['data-block-type'] = 'core/navigation_links';
  }
  if (blockType.extension) {
    // Extension values are identifiers and public block props only. Dynamic
    // URL context is captured later by the browser host and is never written
    // into this markup or the static build snapshot.
    rootAttrs['data-tr-extension'] = blockType.extension.extension_id;
    rootAttrs['data-tr-extension-installation'] = blockType.extension.installation_id;
    rootAttrs['data-tr-extension-component'] = blockType.extension.component_id;
    if (blockType.extension.render_mode === 'contract_component') {
      // App contracts: the mount names a variant and never carries settings;
      // the app's default markup is written inside it at build.
      rootAttrs['data-tr-extension-variant'] = extensionContractVariant(effectiveBlock.data?.[EXTENSION_VARIANT_PROP]);
      const reserve = extensionContractReservePx(effectiveBlock.data?.[EXTENSION_RESERVE_PROP]);
      if (reserve) html = mergeAttrsIntoFirstTag(html, { style: `min-height:${reserve}px` }) ?? html;
    } else {
      rootAttrs['data-block-data'] = JSON.stringify(effectiveBlock.data ?? {});
    }
  }
  // Render version 37: a section, container, hero or call to action says
  // whether it is a light or a dark surface, so button styles use their
  // colours for it (site-styles.ts).
  if (SURFACE_BLOCK_TYPES.includes(blockType.id) && resolveRenderVersion(options.renderVersion) >= BUTTON_SURFACE_COLORS_RENDER_VERSION) {
    const tone = surfaceToneOfBlock(blockType.id, effectiveBlock.data ?? {}, surfacePalette(options.context?.site?.colors), resolveRenderVersion(options.renderVersion), options.context?.site?.motion);
    if (tone) rootAttrs['data-surface'] = tone;
  }
  if (blockType.id === 'core/section') {
    const list = sectionOfEmptyList(html);
    html = list.html;
    Object.assign(rootAttrs, list.attrs);
  }
  if (Object.keys(rootAttrs).length > 0) {
    html = injectAttrsIntoFirstTag(html, rootAttrs);
  }
  // Render version 23: a site template type's root carries data-block="<name>",
  // the attribute its scoped stylesheet selects, unless the template sets one.
  if (blockType.origin !== 'core' && !blockType.extension && resolveRenderVersion(options.renderVersion) >= BLOCK_ROOT_NAME_RENDER_VERSION) {
    html = withBlockRootName(html, blockType.name);
  }

  // Append a per-instance <style> block for responsive CSS variable
  // overrides. Mobile baseline values are already in the substituted
  // template; the style block only carries @media overrides for
  // breakpoints above mobile.
  if (compiled.hasOverrides) {
    const taken = takeResponsiveBaselines(html, compiled.cssVars, options.renderVersion);
    html = taken.html;
    html += renderResponsiveStyleBlock(bid, compiled.cssVars, compiled.mappedCss, resolveBreakpointWidths(effectiveBlock.data?.responsive_breakpoints ?? options.context?.site?.responsive_breakpoints), options.renderVersion, taken.values);
  }

  const laterHeadingSpace = (['before', 'after'] as const).filter(side => headingSpaceFrom[side] && headingSpaceFrom[side] !== 'mobile');
  if (laterHeadingSpace.length && compiled.hasOverrides) {
    const widths = resolveBreakpointWidths(effectiveBlock.data?.responsive_breakpoints ?? options.context?.site?.responsive_breakpoints);
    const rules = laterHeadingSpace.map(side => `${mediaQuery(headingSpaceFrom[side]!, widths)} { ${headingSpaceCss(side, `[data-bid="${bid}"]`).replace(/\n/g, ' ')} }`).join('\n');
    html += `<style data-bid="${bid}">${platformLayer('instance', rules, options.renderVersion)}</style>`;
  }

  if (columnThreshold !== null) {
    // Render version 16: the instance layer already beats block CSS, so the rule needs no !important.
    const layeredColumns = resolveRenderVersion(options.renderVersion) >= DATA_ATTRIBUTE_RENDER_VERSION;
    const stack = columnStackCss(columnThreshold, `[data-block="columns"][data-bid="${bid}"]`, !layeredColumns);
    html += `<style data-bid="${bid}">${layeredColumns ? platformLayer('instance', stack, options.renderVersion) : stack}</style>`;
  }
  html = applyVisibility(html, effectiveBlock, options);
  html = applySiteStyle(html, effectiveBlock, blockType, options.renderVersion);
  html = applyStyleOverrides(html, effectiveBlock, blockType, options.renderVersion);

  return html;
}

/**
 * Render a composed block type: its composition, with ids made unique for
 * this instance and the instance's props (plus derived values) in context,
 * inside one wrapper element named after the block type. Inner blocks are
 * not annotated or inline-editable: in the editor the whole block is one
 * selectable unit, edited through its props.
 */
function renderComposedBlock(block: Block, effectiveBlock: Block, blockType: BlockType, options: RenderBlocksOptions): string {
  const instance = composedInstance(effectiveBlock, blockType, options);
  if (!instance) return `<!-- composed block ${escapeHtml(blockType.id)}: nested too deep -->`;
  const inner = instance.blocks.map(child => renderBlock(child, instance.options)).join('');
  const attrs: Record<string, string> = {};
  if (options.provenance && block.id) { attrs['data-source-block-id'] = block.id; attrs['data-source-block-type'] = block.type; }
  if (options.annotate && block.id) { attrs['data-block-id'] = block.id; attrs['data-block-type'] = block.type; }
  // Render version 36: a block type that is one band of the page (a section,
  // hero or full-width container) says so, and spans the page like that block.
  if (resolveRenderVersion(options.renderVersion) >= COMPOSED_BLOCK_LAYOUT_RENDER_VERSION && isPageBandComposition(blockType.composition!)) attrs['data-composed-band'] = '';
  const extra = Object.entries(attrs).map(([name, value]) => value === '' ? ` ${name}` : ` ${name}="${escapeHtml(value)}"`).join('');
  let html = `<div data-block="${escapeHtml(blockType.name)}" class="tr-composed"${extra}>${inner}</div>`;
  html = applyVisibility(html, effectiveBlock, options);
  html = applySiteStyle(html, effectiveBlock, blockType, options.renderVersion);
  html = applyStyleOverrides(html, effectiveBlock, blockType, options.renderVersion);
  return html;
}

/**
 * The blocks a composed block instance renders and the options they render
 * with: the composition with instance ids, and the instance's props (with
 * derived values) in context. Null past the nesting limit or in a loop.
 * Rendering and route planning (findPaginatedListing) both use it.
 */
function composedInstance(effectiveBlock: Block, blockType: BlockType, options: RenderBlocksOptions): { blocks: Block[]; options: RenderBlocksOptions } | null {
  const stack = options.compositionStack ?? [];
  if (stack.includes(blockType.id) || stack.length >= COMPOSITION_MAX_DEPTH) return null;
  const compiled = compileResponsiveData(effectiveBlock, blockType, options.renderVersion);
  resolveFieldBindings(blockType, compiled.flatData, options);
  const props = deriveFieldValues(blockType.schema, withFieldDefaults(blockType.schema, compiled.flatData), pageUrlResolverFromSource(options.pageSource));
  return {
    blocks: instanceTree(blockType.composition!, sanitizeCssId(effectiveBlock.id || blockType.name)),
    options: {
      ...options,
      annotate: false,
      provenance: false,
      editable: false,
      compositionStack: [...stack, blockType.id],
      context: { ...options.context, props },
    },
  };
}

/** A composition of one section, hero or full-width container: a band of the page. */
function isPageBandComposition(composition: readonly Block[]): boolean {
  if (composition.length !== 1) return false;
  const root = composition[0]!;
  return root.type === 'core/section' || root.type === 'core/hero'
    || (root.type === 'core/container' && root.data?.width === 'full');
}

/**
 * Render version 36: a custom block type that is a band of the page spans it as
 * its section does (the wrapper leaves the layout), and one in a grid cell
 * fills the cell, so a row of cards is equally tall.
 */
const COMPOSED_BLOCK_CSS_V36 = `/* A custom block built from one section, hero or full-width container spans the page as that block does. */
.page-content--blocks > .tr-composed[data-composed-band] { display:contents; }
/* A custom block in a grid cell fills the cell, so the cards of a row are equally tall. */
:is([data-block="grid"], [data-block="repeater"][data-layout="grid"]) > .tr-composed:not(:has(> :not(style,script) ~ :not(style,script))) { display:flex; flex-direction:column; }
:is([data-block="grid"], [data-block="repeater"][data-layout="grid"]) > .tr-composed > :not(style,script) { flex:1 1 auto; }`;

/**
 * Inline a global block's published content. No wrapper element: the blocks
 * render exactly as if they were on the page, so layout rules for direct
 * children still apply. In the editor each top-level element is annotated
 * with the reference block, so a click selects the reference, not the
 * global block's inner blocks (those are edited in the global block).
 */
function renderGlobalBlockRef(block: Block, effectiveBlock: Block, options: RenderBlocksOptions): string {
  const id = String(effectiveBlock.data?.global_block_id ?? '').trim();
  const stack = options.globalBlockStack ?? [];
  const content = id && !stack.includes(id) && stack.length < GLOBAL_BLOCK_MAX_DEPTH ? options.globalBlockSource?.(id) : undefined;
  const marker: Record<string, string> = { 'data-global-block': id };
  if (options.annotate && block.id) { marker['data-block-id'] = block.id; marker['data-block-type'] = block.type; }
  if (options.provenance && block.id) { marker['data-source-block-id'] = block.id; marker['data-source-block-type'] = block.type; }
  if (!content || (!content.blocks?.length && !content.html?.trim())) {
    const reason = !id ? 'No global block chosen' : stack.includes(id) ? `Global block "${id}" includes itself` : `Global block "${id}" is missing or not published`;
    return options.annotate
      ? injectAttrsIntoFirstTag(`<div data-block="global_block" data-missing="true" style="padding:1rem;border:2px dashed #b45309;color:#78350f;background:#fffbeb;font:14px/1.4 system-ui,sans-serif">${escapeHtml(reason)}</div>`, marker)
      : `<!-- ${escapeHtml(reason).replace(/--/g, '- -')} -->`;
  }
  if (content.html !== undefined && !content.blocks) {
    const html = content.html.trim();
    return /^<[a-zA-Z]/.test(html) ? injectAttrsIntoFirstTag(html, marker) : html;
  }
  const inner: RenderBlocksOptions = { ...options, annotate: false, editable: false, provenance: false, globalBlockStack: [...stack, id] };
  return (content.blocks ?? []).map(child => {
    const html = renderBlock(child, inner);
    return /^<[a-zA-Z]/.test(html) ? injectAttrsIntoFirstTag(html, marker) : html;
  }).join('\n');
}

/**
 * Give images without their own `sizes` the width their layout renders them
 * at, so the browser picks a fitting responsive variant instead of the generic
 * 800px default. An inner block that already set `sizes` (a nested grid, an
 * image with a maximum width) keeps it.
 */
export function withImageSizes(html: string, sizes: string | null): string {
  if (!sizes || !html.includes('<img')) return html;
  // The layout estimate. The SEO transform adds `auto` on the generated
  // <source> elements where the browser may use the rendered width instead.
  return html.replace(/<img\b(?![^>]*\ssizes=)/g, `<img sizes="${escapeHtml(sizes)}"`);
}

const COLUMN_RATIOS: Record<string, [number, number]> = { '1-1': [1, 1], '2-1': [2, 1], '1-2': [1, 2], '3-1': [3, 1], '1-3': [1, 3] };

/** Rendered width of one side of core/columns: full width once stacked, its share of the row above. */
export function columnSlotSizes(data: Record<string, unknown>, slotIndex: number): string {
  const custom = Number(data.stack_below_px);
  const threshold = Number.isFinite(custom) && custom > 0 ? Math.min(1600, Math.max(320, Math.round(custom))) : Number(data.stack_below) || 721;
  const fixed = Number(slotIndex === 0 ? data.left_width_px : data.right_width_px);
  const [left, right] = COLUMN_RATIOS[String(data.ratio ?? '1-1')] ?? COLUMN_RATIOS['1-1']!;
  const share = Number.isFinite(fixed) && fixed > 0 ? `${Math.round(fixed)}px` : `${Math.ceil(((slotIndex === 0 ? left : right) / (left + right)) * 100)}vw`;
  // Columns that never stack keep their share at every width.
  if (!(Number.isFinite(custom) && custom > 0) && data.stack_below === 'never') return share;
  return `(max-width: ${threshold - 1}px) 100vw, ${share}`;
}

const GRID_STACK_PX: Record<string, number> = { sm: 720, md: 900, lg: 1000 };

/** Rendered width of one core/grid cell: full width once stacked, one column's share above. */
export function gridItemSizes(data: Record<string, unknown>): string | null {
  const declared = Number(data.cols ?? data.columns);
  if (!Number.isFinite(declared) || declared <= 1) return null;
  const columns = Math.min(6, Math.max(1, Math.round(declared)));
  if (columns === 1) return null;
  return `(max-width: ${GRID_STACK_PX[String(data.stack_at ?? 'sm')] ?? 720}px) 100vw, ${Math.ceil(100 / columns)}vw`;
}

/**
 * Column-count fallback for any container whose block type declares a `cols`
 * or `columns` field: core/grid and custom block types that follow the same
 * convention. Only declared fields are read.
 */
function columnFieldSizes(blockType: BlockType, data: Record<string, unknown>): string | null {
  const field = blockType.schema?.find(candidate => candidate.name === 'cols' || candidate.name === 'columns');
  if (!field) return null;
  const stack = blockType.schema?.some(candidate => candidate.name === 'stack_at') ? data.stack_at : undefined;
  return gridItemSizes({ cols: data[field.name], ...(stack !== undefined ? { stack_at: stack } : {}) });
}

/** Rendered width of one repeater item in a multi-column layout; null for single-column layouts. */
export function repeaterItemSizes(data: Record<string, unknown>): string | null {
  const layout = String(data.layout ?? 'grid');
  if (!['grid', 'masonry', 'carousel', 'justified'].includes(layout)) return null;
  const columns = Math.min(6, Math.max(1, Math.round(Number(data.cols) || 3)));
  const mobile = Math.min(6, Math.max(1, Math.round(Number(data.mobile_cols) || 1)));
  if (columns === 1 && mobile === 1) return null;
  return `(max-width: 767px) ${Math.ceil(100 / mobile)}vw, ${Math.ceil(100 / columns)}vw`;
}

/**
 * Render a repeater block. Loops over the resolved item list and renders
 * each item via the configured `item_block` BlockType. Item data is
 * supplied either statically (`source_type: 'static'`) or by the caller's
 * `pageSource` resolver for collection-backed repeaters.
 *
 * Layout shell:
 *   - `grid`     — flex/grid wrap with `--cols` + `--gap`
 *   - `list`     — vertical stack
 *   - `carousel` — horizontal scroll-snap container (CSS-only; the alias
 *     blocks can layer in JS controls via their own scripts)
 *   - `stack`    — inline-flex row
 *   - `masonry`  — CSS columns (good enough for image galleries)
 *   - `justified` — same as grid but with `auto-fit`
 *
 * The shell is rendered by the repeater itself; each item is rendered
 * standalone via `renderBlock`. Item-compatible blocks already have the
 * right layout shape (no outer padding/section), so they tile cleanly.
 */
function renderRepeater(
  block: Block,
  blockType: BlockType,
  options: RenderBlocksOptions,
): string {
  let data = block.data ?? {};
  const sourceType = (data.source_type as string) || 'static';
  const itemBlockId = String(data.item_block ?? '');
  // Without an item_block, a repeater's children are the item template: they
  // render once per item with `{{item.…}}` bindings (composed block types).
  const itemTemplate = !itemBlockId && sourceType !== 'children_blocks' && block.children?.length ? block.children : undefined;
  const itemBlockType = itemBlockId ? getRegistryEntry(options.registry, itemBlockId) : itemTemplate ? blockType : undefined;

  if (!itemBlockType) {
    return `<!-- repeater missing item_block: ${escapeHtml(itemBlockId)} -->`;
  }

  const language = options.context?.page?.language ?? options.context?.site?.language;
  // Render version 37: the list that generates category pages on this route
  // links to them; a visitor filter on the same field gives way to the links.
  const categoryScope = sourceType === 'pages' && block.id && options.context?.category?.block_id === block.id && !options.context?.facet ? options.context.category : undefined;
  const categories = categoryScope ? categoryListSettings(data, options.renderVersion, options.pageSource?.taxonomy) : null;
  const viewData = categories && Array.isArray(data.visitor_filters)
    ? { ...data, visitor_filters: data.visitor_filters.filter(row => !(row && typeof row === 'object' && String((row as Record<string, unknown>).field ?? '').trim() === categories.field)) }
    : data;
  let categoryNav = '';
  const withCategories = (html: string) => categoryNav ? `<div class="tr-list-categories-view">${categoryNav}${html}</div>` : html;
  let view = listView(viewData, { language, site: options.context?.site as { time_zone?: unknown; language?: unknown } | undefined, now: options.now, paginated: sourceType === 'pages' && typeof data.paginate === 'number' && data.paginate > 0 });
  // A live list is the same wherever it is shown, and only the main version has live files.
  // A list with category pages shows what the publication planned (render version 37).
  // Render version 37: a list over several content types (content_types) shows what the publication planned.
  const listedTypes = sourceType === 'pages' ? listedContentTypes(data, options.renderVersion) : [];
  if (view?.live && (categories || listedTypes.length > 1 || (options.context?.facet?.filters?.length && !data.filter_field) || options.context?.site?.live_lists === false
    || dependsOnPage(itemTemplate ?? [itemBlockType.template, itemBlockType.composition]))) view = { ...view, live: false };
  // Resolve items: static array from data, or external collection source.
  let items: Record<string, unknown>[] = [];
  if (sourceType === 'static') {
    const raw = data.items;
    if (Array.isArray(raw)) {
      items = raw.filter((x): x is Record<string, unknown> => x !== null && typeof x === 'object');
    }
  } else if (sourceType === 'derived') {
    // Absent is empty, deliberately: a site that publishes before an app has
    // derived anything renders an empty listing, not a broken page. The
    // publication refuses to activate when a required provider fails, so an
    // empty source here means the app genuinely produced nothing.
    const query: DerivedQuery = {
      source: String(data.derived_source ?? ''),
      ...(typeof data.filter_field === 'string' && data.filter_field ? { filter_field: data.filter_field } : {}),
      ...(typeof data.filter_value === 'string' ? { filter_value: data.filter_value } : {}),
      ...(typeof data.limit === 'number' ? { limit: data.limit } : {}),
    };
    items = options.context?.derivedSource
      ? options.context.derivedSource(query)
      : queryDerivedSource(options.context?.derived ?? {}, query);
  } else if (sourceType === 'pages') {
    if (!options.pageSource) {
      return `<!-- repeater needs a pageSource for collection-backed sources -->`;
    }
    const perPage = typeof data.paginate === 'number' && data.paginate > 0
      ? Math.floor(data.paginate) : 0;
    // Inherit the page's taxonomy scope when the block declares no filter of
    // its own. Only the first filter is applied here; a combination page
    // narrows the rest below, since pageSource takes a single pair.
    const inherited = options.context?.facet?.filters?.[0];
    const filterField = typeof data.filter_field === 'string' && data.filter_field
      ? data.filter_field : inherited?.field;
    let filterValue = typeof data.filter_value === 'string' && data.filter_value !== undefined
      ? data.filter_value : inherited?.value;
    const logoLimit = itemBlockType.id === 'core/logo_item' && resolveRenderVersion(options.renderVersion) >= LOGO_CLOUD_SOURCES_RENDER_VERSION;
    // Render version 36: several values of the filter field, any of which a Page may have.
    const filterValues = listFilterValues(data, options.renderVersion);
    // From version 14 a list of ordinary pages with no filter and no chosen pages lists the
    // current page's children, so a section index does not list Home, Contact and every other page.
    const generic = !data.content_type || data.content_type === 'page';
    const pageId = options.context?.page?.id;
    const childrenOf = resolveRenderVersion(options.renderVersion) >= 14 && generic && !filterField && pageId
      && !(Array.isArray(data.page_ids) && data.page_ids.length);
    if (childrenOf) filterValue = String(pageId);
    // The current page is left out of a live list where it is shown: the file is the same for every page.
    const omitsCurrent = Boolean(view?.live) && data.exclude_current === true;
    const shared = data.shared_list === true && view?.live && liveListAddress(options.context?.site?.live_base_url, '') !== null;
    const listLimit = typeof data.limit === 'number' ? data.limit : undefined;
    items = options.pageSource({
      content_type: String(data.content_type ?? ''),
      ...(listedTypes.length > 1 ? { content_types: listedTypes } : {}),
      ids: Array.isArray(data.page_ids) && data.page_ids.length ? refIds(data.page_ids) : undefined,
      exclude_id: data.exclude_current === true && !omitsCurrent ? String(options.context?.page?.id ?? '') : undefined,
      // paginate supersedes limit: the archive owns the full item list and
      // slices per page; a limit would silently cap the archive.
      // A date condition decides before the limit does.
      // Render version 36: a logo list counts its limit in logos shown (logoListItems).
      // Render version 37: categories come from every record; the limit applies after.
      limit: perPage > 0 || view?.condition || logoLimit || categories ? undefined : omitsCurrent && listLimit && listLimit > 0 ? listLimit + 1 : listLimit,
      sort_by: typeof data.sort_by === 'string' ? data.sort_by : undefined,
      sort_order: data.sort_order === 'asc' || data.sort_order === 'desc' ? data.sort_order : undefined,
      filter_field: childrenOf ? 'parent' : filterField,
      filter_value: filterValue,
      ...(filterValues && !childrenOf && filterField === data.filter_field ? { filter_values: filterValues, ...(data.order_by_filter_values === true ? { order_by_filter_values: true } : {}) } : {}),
      pinned_ids: Array.isArray(data.pinned_ids) ? (data.pinned_ids as string[]) : undefined,
      ...(shared ? { shared_list: true } : {}),
      ...(view?.live && followsPublication(data) ? { as_published: true } : {}),
    });
    // Several content types in one list: each item also names its type's
    // label ({{item.content_type_label}}), for cards that show it.
    if (listedTypes.length > 1) {
      const label = options.pageSource.contentTypeLabel;
      items = items.map(item => ({ ...item, content_type_label: label?.(String(item.content_type ?? '')) ?? String(item.content_type ?? '') }));
    }
    // A combination page carries more than one filter; apply the remainder
    // in-process rather than widening the source contract for a rare shape.
    for (const extra of (options.context?.facet?.filters ?? []).slice(1)) {
      items = items.filter((it) => {
        const v = (it as Record<string, unknown>)[extra.field];
        return Array.isArray(v) ? v.includes(extra.value) : String(v ?? '') === extra.value;
      });
    }
    // Render version 37: the categories in use, and on a category page only its records.
    const shownCategory = categoryScope?.current;
    if (categories && categoryScope) {
      const { perItem, values } = categoryValues(items, categories, options.pageSource, language);
      if (shownCategory) items = items.filter((_item, index) => perItem[index]!.includes(shownCategory.value));
      if (perPage === 0 && !view?.condition && !logoLimit && typeof data.limit === 'number' && data.limit > 0) items = items.slice(0, data.limit);
      categoryNav = renderCategoryNav({ id: sanitizeCssId(block.id), settings: categories, values, scope: categoryScope,
        trailingSlash: options.context?.pagination?.trailing_slash, language, buttonStyleId: data.filter_button_style_id });
      // A term with no Pages yet: its archive page says so in the page's
      // language, unless the list has an empty-state message of its own
      // (render version 37 taxonomies; the intro renders above the list).
      if (categories.taxonomy && shownCategory && items.length === 0 && !data.empty_state)
        data = { ...data, empty_state: `<p class="tr-list-empty-term">${escapeHtml(interactionText(language, 'nothing_here'))}</p>` };
    }
    if (view?.condition) {
      const ordered = Boolean(data.sort_by) || (Array.isArray(data.page_ids) && data.page_ids.length > 0) || (Array.isArray(data.pinned_ids) && data.pinned_ids.length > 0);
      items = datedItems(items, view, undefined, ordered, perPage > 0);
    }
    if (perPage > 0) {
      // A category page numbers its own pages under its own address.
      const current = categories && shownCategory ? Math.max(1, shownCategory.page) : Math.max(1, options.context?.pagination?.current ?? 1);
      const totalPages = Math.max(1, Math.ceil(items.length / perPage));
      const baseUrl = categories && shownCategory && categoryScope
        ? categoryUrl(categories, categoryScope.listing_url, shownCategory.slug, 1, 'always')
        : options.context?.pagination?.base_url ?? '';
      items = items.slice((current - 1) * perPage, current * perPage);
      const pager = totalPages > 1
        ? renderPager(current, totalPages, baseUrl, options.context?.pagination?.trailing_slash, data.pager_link_style_id, options.context?.page?.language ?? options.context?.site?.language)
        : '';
      return withCategories(renderRepeaterItems(block, blockType, itemBlockType, data, items, options, view?.hideSection ? { ...view, condition: '' } : null) + pager);
    }
  } else if (sourceType === 'related' || sourceType === 'backlinks') {
    // Reference-driven sources. Both reduce to "render exactly this list of
    // ids from that collection"; they differ only in where the ids come from
    // — a ref field on the current item, or the computed reverse index.
    if (!options.pageSource) {
      return `<!-- repeater needs a pageSource for reference-backed sources -->`;
    }
    const ctxItem = (options.context?.item ?? options.context?.page) as Record<string, unknown> | undefined;
    // `collection` names where the RENDERED items live. For `related` that's
    // the ref field's target; for `backlinks` it's the collection doing the
    // referencing (articles pointing at this company), which is also what
    // narrows a multi-collection backlink list down to one renderable shape.
    const target = String(data.content_type ?? '');
    let ids: string[] = [];
    if (sourceType === 'related') {
      const fieldName = String(data.field ?? '');
      if (!fieldName) return `<!-- related repeater needs a \`field\` naming the ref field -->`;
      // After expandItemRefs a single ref holds the resolved object and the
      // raw id moves to `{field}_id`; list refs keep their ids in place.
      ids = refIds(ctxItem?.[fieldName]);
      if (ids.length === 0) ids = refIds(ctxItem?.[`${fieldName}_id`]);
    } else {
      const currentId = typeof ctxItem?.id === 'string' ? ctxItem.id : '';
      ids = currentId && options.context?.backlinks
        ? backlinksFor(options.context.backlinks, currentId, target || undefined)
            .map((b) => b.id)
        : [];
    }
    if (data.exclude_current === true) ids = ids.filter(id => id !== String(options.context?.page?.id ?? ''));
    ids = [...new Set(ids)];
    if (ids.length === 0) return data.empty_state || view?.hideSection ? renderRepeaterItems(block, blockType, itemBlockType, data, [], options, view) : '';
    const cap = typeof data.limit === 'number' && data.limit > 0 ? data.limit : undefined;
    // Render version 36: the list's own filter narrows the referenced Pages,
    // as it does a list of Pages. Before, it was ignored.
    const ownFilter = resolveRenderVersion(options.renderVersion) >= REFERENCE_LIST_FILTER_RENDER_VERSION && typeof data.filter_field === 'string' && data.filter_field;
    const ownValues = ownFilter ? listFilterValues(data, options.renderVersion) : undefined;
    items = options.pageSource({
      content_type: target,
      ids,
      ...(ownFilter && ownValues ? { filter_field: data.filter_field as string, filter_values: ownValues }
        : ownFilter && typeof data.filter_value === 'string' ? { filter_field: data.filter_field as string, filter_value: data.filter_value } : {}),
    });
    // Reference order is intentional unless the author selects a sort field.
    // Sort the complete resolved set before applying the visible-item limit.
    if (typeof data.sort_by === 'string' && data.sort_by) {
      const sort = pageSort(undefined, { sort_by: data.sort_by, sort_order: data.sort_order === 'desc' ? 'desc' : 'asc' });
      items = [...items].sort((a, b) => comparePageValues(a, b, sort));
    }
    items = datedItems(items, view, cap, Boolean(data.sort_by));
  } else if (sourceType === 'children_blocks') {
    // Render each direct child block as one repeater item, preserving the
    // child's authored block type. Useful for "I want each item to be a
    // different block type" cases.
    const children = block.children ?? [];
    const inner = children.map((c) => renderBlock(c, options)).join('');
    return wrapRepeater(block, blockType, data, inner, options, children.length);
  }

  if (view && (sourceType === 'static' || sourceType === 'derived')) items = datedItems(items, view, undefined, sourceType === 'static');
  if (view?.live) items = items.slice(0, MAX_LIVE_ITEMS);
  return withCategories(renderRepeaterItems(block, blockType, itemBlockType, data, items, options, view));
}

/**
 * Render version 36: the logos of a list of core/logo_item. Pages give their
 * logo (`logo_field`), name as alt text (`name_field`) and link (`url_field`);
 * an item without a logo is left out. Logos entered here stay the same
 * objects, so the editor still finds them in the list.
 */
function logoListItems(items: Record<string, unknown>[], data: Record<string, unknown>): Record<string, unknown>[] {
  const fieldName = (value: unknown, fallback: string) => typeof value === 'string' && value.trim() ? value.trim() : fallback;
  const fromPages = ['pages', 'related', 'backlinks'].includes(String(data.source_type));
  const logoField = fieldName(data.logo_field, 'logo'), nameField = fieldName(data.name_field, 'title'), urlField = fieldName(data.url_field, '');
  const text = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
  const imageUrl = (value: unknown): string => {
    if (typeof value === 'string') return value.trim();
    if (value && typeof value === 'object') { const image = value as Record<string, unknown>; return text(image.src ?? image.url); }
    return '';
  };
  return items.flatMap(item => {
    if (!fromPages) return typeof item.src === 'string' ? (item.src.trim() ? [item] : []) : imageUrl(item.src) ? [{ ...item, src: imageUrl(item.src) }] : [];
    const src = imageUrl(item[logoField]);
    return src ? [{ ...item, src, alt: text(item[nameField]), link: urlField ? text(item[urlField]) : '' }] : [];
  });
}

/** Render version 36: a logo list's link settings, which apply to every logo (item overrides). */
function logoListOverrides(data: Record<string, unknown>): Record<string, unknown> {
  return {
    ...(data.link_rel === 'nofollow' || data.link_rel === 'sponsored' ? { link_rel: data.link_rel } : {}),
    ...(data.new_tab === true ? { new_tab: true } : {}),
    ...(data.link_logos === false ? { link: '' } : {}),
  };
}

/** Render a repeater's resolved items into the layout shell. Shared by the
 *  plain path and the paginated path (which slices items first and appends
 *  a pager after the shell). */
function renderRepeaterItems(
  block: Block,
  blockType: BlockType,
  itemBlockType: BlockType,
  data: Record<string, unknown>,
  items: Record<string, unknown>[],
  options: RenderBlocksOptions,
  view: ListView | null = null,
): string {
  // A live list renders the current page too, for the file, and leaves it out here and in the browser.
  const omit = view?.live && data.exclude_current === true ? String(options.context?.page?.id ?? '') : '';
  if (itemBlockType.id === 'core/logo_item' && resolveRenderVersion(options.renderVersion) >= LOGO_CLOUD_SOURCES_RENDER_VERSION) {
    items = logoListItems(items, data);
    // A list of Pages left its limit to here, so Pages without a logo do not count.
    const paginated = typeof data.paginate === 'number' && data.paginate > 0;
    if (data.source_type === 'pages' && !paginated && !view?.condition && typeof data.limit === 'number' && data.limit > 0) items = items.slice(0, data.limit + (omit ? 1 : 0));
  }
  const limit = view?.condition && typeof data.limit === 'number' && data.limit > 0 ? data.limit : undefined;
  const most = omit && !view?.condition && typeof data.limit === 'number' && data.limit > 0 ? data.limit : undefined;
  const listed = omit ? items.filter(item => String(item.id ?? '') !== omit).slice(0, most) : items;
  const listedShown = view ? initiallyShown(listed, view, limit) : null;
  const shown = view ? omit ? new Set(listed.flatMap((item, index) => listedShown!.has(index) ? [items.indexOf(item)] : [])) : listedShown : null;
  const choices = view ? listChoices(items, view.filters, options.pageSource) : [];
  const position = new Map(items.map((item, index) => [item, index]));
  const marked = (html: string, item: Record<string, unknown>) => {
    if (!view || !html.trim()) return html;
    const index = position.get(item)!;
    return injectAttrsIntoFirstTag(html.trimStart(), listItemAttributes(item, index, view, choices[index] ?? [], shown!.has(index)));
  };
  const language = options.context?.page?.language ?? options.context?.site?.language;
  const key = view?.live ? liveListKey(data, data.item_block ? null : block.children, language) : '';
  // Render version 23: the empty-state message can be centred or right-aligned across the whole list.
  const emptyAlign = resolveRenderVersion(options.renderVersion) >= EMPTY_STATE_ALIGN_RENDER_VERSION && ['center', 'right'].includes(String(data.empty_state_align)) ? String(data.empty_state_align) : '';
  const emptyHtml = (value: unknown) => {
    const html = resolveRenderVersion(options.renderVersion) >= 14 ? String(value) : escapeHtml(value);
    return emptyAlign ? `<div class="tr-repeater-empty tr-repeater-empty--${emptyAlign}">${html}</div>` : html;
  };
  const renderedItems: string[] = [];
  const liveChoices = key ? view!.filters.map((filter, index) => filterOptions(choices, index, language, filter.order).map((choice): [string, string] => [choice.value, choice.label])) : [];
  const inView = (html: string) => view ? wrapListView(html, view, {
    id: sanitizeCssId(block.id), limit, choices, shown: shown!.size, language,
    liveUrl: key ? liveListAddress(options.context?.site?.live_base_url, key) : null, liveHash: key ? liveListHash(renderedItems, liveChoices) : '', liveOmit: omit, liveMost: most, liveSince: typeof options.context?.site?.live_since === 'string' ? options.context.site.live_since : '', unsearched: Boolean(key) && followsPublication(data),
    emptyHtml: (view.condition || view.live) && data.empty_state ? emptyHtml(data.empty_state) : undefined,
  }) : html;
  const logoList = itemBlockType.id === 'core/logo_item' && resolveRenderVersion(options.renderVersion) >= LOGO_CLOUD_SOURCES_RENDER_VERSION;
  const overrides = { ...(logoList ? logoListOverrides(data) : {}), ...((data.item_overrides as Record<string, unknown> | undefined) ?? {}) };
  // For each iteration, push the current item into the render context so
  // the item template can reference `{{item.title}}`, `{{item.url}}` etc.
  // The collection name flows along too for `{{collection.name}}`.
  const collectionName = String(data.content_type ?? '');
  const itemSizes = repeaterItemSizes(data);
  // Editor only. Looped items are synthetic blocks, not in the page tree, so
  // they are never stamped under their own ids (an edit there could not be
  // stored). A static item's text fields are stamped with their path in the
  // authored repeater instead; every item says why the rest of its text is not
  // editable in place, so the canvas can point to the panel or the source.
  const editable = options.editable === true;
  const editSource = editable && block.id && data.item_block ? inlineEditableRepeaterSource(block, options.registry) : null;
  const sourceIndex = editSource ? new Map(editSource.items.map((item, index) => [item, index])) : null;
  const editLock: RepeaterItemEditLock = ((data.source_type as string) || 'static') === 'static' ? 'panel' : 'source';
  // Render version 37: in a list over several content types a post card
  // names its item's type in its meta row, unless the list turns it off.
  const typeLabels = itemBlockType.id === 'core/post_card' && data.source_type === 'pages' && data.show_content_type !== false && listedContentTypes(data, options.renderVersion).length > 1;
  const withTypeLabel = (html: string, item: Record<string, unknown>) => {
    const label = typeLabels && typeof item.content_type_label === 'string' ? item.content_type_label.trim() : '';
    return label ? html.replace(/<div class="block-postcard-meta\b[^>]*>/, tag => `${tag}<span class="block-postcard-type">${escapeHtml(label)}</span>`) : html;
  };
  const withEditLock = (html: string) => editable && /^\s*<[a-zA-Z]/.test(html) ? injectAttrsIntoFirstTag(html.trimStart(), { 'data-edit-locked': editLock }) : html;
  const renderItems = (source: Record<string, unknown>[], offset = 0) => source
    .map((item, i) => {
      const iterOptions: RenderBlocksOptions = {
        ...options,
        ...(editable ? { editable: false } : {}),
        context: {
          ...options.context,
          item,
          content_type: collectionName
            ? { name: collectionName, ...(options.context?.content_type ?? {}) }
            : options.context?.content_type,
        },
      };
      const itemTemplate = !data.item_block && block.children?.length ? block.children : undefined;
      if (itemTemplate) {
        const parts = withImageSizes(instanceTree(itemTemplate, `${sanitizeCssId(block.id)}__i${offset + i}`)
          .map(child => withEditLock(renderBlock(child, iterOptions))).join(''), itemSizes);
        // Several blocks per item show and hide together.
        return marked(view && itemTemplate.length > 1 ? `<div>${parts}</div>` : parts, item);
      }
      const itemBlock: Block = {
        id: `${block.id}__i${offset + i}`,
        type: itemBlockType.id,
        // Item data takes precedence over the repeater's defaults; the
        // overrides win over BOTH (use this to lock heading levels etc.
        // regardless of item data).
        data: { ...item, ...overrides },
      };
      const index = sourceIndex?.get(item);
      // One point for every picture of the list is only the fallback (media-focal.ts).
      if (editLock === 'source' || !hasOwnFocal(item, itemBlockType)) iterOptions.sharedFocalItem = itemBlock.id;
      const itemOptions: RenderBlocksOptions = index === undefined ? iterOptions : {
        ...iterOptions,
        repeaterItemEdit: { itemId: itemBlock.id, repeaterId: block.id, index, locked: Object.keys(overrides) },
      };
      return marked(withImageSizes(withEditLock(withTypeLabel(renderBlock(itemBlock, itemOptions), item)), itemSizes), item);
    })
    .map(html => { renderedItems.push(html); return html; })
    .filter((_html, index) => !omit || listed.includes(source[index]!))
    .join('');

  if (items.length === 0 && data.empty_state && !view?.condition && !view?.live) {
    // A richtext field: from render version 14 its formatting renders (the final sanitizer pass still applies).
    return inView(wrapRepeater(block, blockType, data, emptyHtml(data.empty_state), options, 0));
  }

  const groupBy = typeof data.group_by === 'string' ? data.group_by.trim() : '';
  if (key) {
    const html = renderItems(items);
    options.onLiveList?.({ key, hash: liveListHash(renderedItems, liveChoices), items: renderedItems, choices: liveChoices,
      ids: items.map(item => typeof item.id === 'string' ? item.id : ''), shown: items.map((_item, index) => shown!.has(index)), list_settings: data, follows_publication: followsPublication(data) });
    return inView(wrapRepeater(block, blockType, data, html, options, listed.length));
  }
  if (!groupBy) return inView(wrapRepeater(block, blockType, data, renderItems(items), options, items.length));

  const groups = new Map<string, Record<string, unknown>[]>();
  for (const item of items) {
    const raw = item[groupBy];
    const labels = Array.isArray(raw) ? raw.map(String) : [String(raw ?? '')];
    for (const candidate of labels.length ? labels : ['']) {
      const label = candidate.trim() || String(data.ungrouped_label ?? 'Other');
      const group = groups.get(label) ?? [];
      group.push(item);
      groups.set(label, group);
    }
  }
  const direction = data.group_sort_order === 'desc' ? -1 : 1;
  const level = ['h2', 'h3', 'h4'].includes(String(data.group_heading_level))
    ? String(data.group_heading_level) : 'h2';
  // The titles sit outside each group's repeater root, where no block part
  // reaches; their style field puts the chosen style class on every title.
  const titleStyle = typeof data.group_title_style_id === 'string' && STYLE_ID_PATTERN.test(data.group_title_style_id)
    ? ` ${styleClassName(data.group_title_style_id)}` : '';
  // Render version 36: groups of a choice field follow its choices' order;
  // values that are not choices follow, alphabetically.
  const choiceOrder = resolveRenderVersion(options.renderVersion) >= GROUP_CHOICE_ORDER_RENDER_VERSION && typeof data.content_type === 'string' && data.content_type
    ? options.pageSource?.choiceOrder?.(data.content_type, groupBy) : undefined;
  const rank = (label: string) => { const index = choiceOrder?.indexOf(label) ?? -1; return index < 0 ? Infinity : index; };
  let offset = 0;
  return inView([...groups.entries()]
    .sort(([a], [b]) => (choiceOrder && rank(a) !== rank(b) ? (rank(a) < rank(b) ? -1 : 1) : a.localeCompare(b, undefined, { numeric: true })) * direction)
    .map(([label, group]) => {
      const inner = renderItems(group, offset);
      offset += group.length;
      return `<section class="tr-repeater-group" data-repeater-group="${escapeHtml(label)}"><${level} class="tr-repeater-group-title${titleStyle}">${escapeHtml(label)}</${level}>${wrapRepeater(block, blockType, data, inner, options, group.length)}</section>`;
    })
    .join(''));
}

/** Archive pager: prev/next + numbered links. Page 1 is the page's own
 *  URL, page N lives at `${base}page/N/`. rel=prev/next help crawlers walk
 *  the archive even though paged routes stay out of the sitemap. */
function renderPager(
  current: number,
  totalPages: number,
  baseUrl: string,
  trailingSlash: TrailingSlashPolicy = 'always',
  linkStyle?: unknown,
  language?: unknown,
): string {
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const urlFor = (n: number) => applyTrailingSlash(n <= 1 ? base : `${base}page/${n}`, trailingSlash);
  // The pager follows the repeater root, where no block part reaches; the
  // repeater's pager link style puts its class on every link and the current page.
  const style = typeof linkStyle === 'string' && STYLE_ID_PATTERN.test(linkStyle) ? styleClassName(linkStyle) : '';
  const link = (n: number, label: string, rel?: string, current_ = false) =>
    current_
      ? `<span class="tr-pager-current${style ? ` ${style}` : ''}" aria-current="page">${label}</span>`
      : `<a href="${escapeHtml(urlFor(n))}"${rel ? ` rel="${rel}"` : ''}${style ? ` class="${style}"` : ''}>${label}</a>`;

  const parts: string[] = [];
  if (current > 1) parts.push(link(current - 1, '‹', 'prev'));
  for (let n = 1; n <= totalPages; n++) {
    // Compact windows on long archives: 1 … c-1 c c+1 … N
    if (totalPages > 7 && n !== 1 && n !== totalPages && Math.abs(n - current) > 1) {
      if (n === 2 || n === totalPages - 1) parts.push('<span class="tr-pager-gap">…</span>');
      continue;
    }
    parts.push(link(n, String(n), undefined, n === current));
  }
  if (current < totalPages) parts.push(link(current + 1, '›', 'next'));

  return `<nav data-block="pager" class="tr-pager" aria-label="${escapeHtml(uiText(language, 'pagination'))}">${parts.join('')}</nav>`;
}

/**
 * Wrap the rendered items in a layout shell. Single function so the
 * static / collection / children_blocks branches share the same layout
 * logic.
 */
function wrapRepeater(
  block: Block,
  blockType: BlockType,
  data: Record<string, unknown>,
  inner: string,
  options?: RenderBlocksOptions,
  count = 0,
): string {
  const bid = sanitizeCssId(block.id);
  const layout = String(data.layout ?? 'grid');
  const cols = String(data.cols ?? 3);
  const authoredCols = block.data?.cols;
  const mobile = data.mobile_cols ?? (isResponsiveValue(authoredCols) ? authoredCols.mobile : undefined);
  const mobileCols = typeof mobile === 'number' && Number.isInteger(mobile) && mobile >= 1 && mobile <= 6 ? mobile : 1;
  const gap = String(data.gap ?? 'md');
  const align = String(data.align ?? 'stretch');
  const dimensions = blockType.schema.flatMap(field => {
    if (!fieldRendersAt(field, options?.renderVersion)) return [];
    const value = numericPresentationValue(field, data[field.name]);
    return value === undefined ? [] : [`--${field.name}:${value}`];
  }).join(';');

  // The repeater's own outer element. Tier 1 grid styles map --cols → grid;
  // the additional layouts (list, carousel, stack, masonry) get inline
  // CSS classes that the runtime CSS bundle styles.
  const style = `--cols:${escapeHtml(cols)};--mobile-cols:${mobileCols};--gap:${escapeHtml(gap)};--align:${escapeHtml(align)};${dimensions}`;
  // Render version 36: a logo cloud shown as tiles (logo_item styles read it).
  const logoTiles = data.display === 'tiles' && data.item_block === 'core/logo_item' && resolveRenderVersion(options?.renderVersion) >= LOGO_CLOUD_SOURCES_RENDER_VERSION ? ' data-logo-display="tiles"' : '';
  // The instance's own part styles (block-parts.ts) mark every repeater root,
  // one per group; absent without a choice, so output is otherwise unchanged.
  const partAttrs = blockType.parts?.length ? partStyleAttributes(blockType, data, options?.renderVersion) : {};
  Object.assign(partAttrs, versionSettingAttributes(blockType, data, options?.renderVersion));
  // Render version 31: the list's pictures share one shape; Original adds nothing (image-shape.ts).
  const imageShape = imageShapeOf(data, options?.renderVersion);
  if (imageShape) partAttrs['data-image-shape'] = imageShape;
  const marked = (html: string) => Object.keys(partAttrs).length ? injectAttrsIntoFirstTag(html, partAttrs) : html;
  // Render version 7: a carousel's items scroll in a track, followed by the
  // controls its settings ask for (block-media.ts).
  const effects = effectContext(options);
  // Render version 14: a logo row that moves slowly sideways (block-effects.ts).
  if (layout === 'marquee' && effects.renderVersion >= 14) {
    const still = effects.siteMotion === 'reduced' ? ' data-static' : '';
    return marked(`<div data-block="repeater" data-presentation="${encodeURIComponent(blockType.id)}" data-bid="${bid}" data-layout="marquee"${still}${logoTiles} data-label-pause="${escapeHtml(uiLabel(effects.language, 'pause_animation'))}" data-label-play="${escapeHtml(uiLabel(effects.language, 'play_animation'))}" style="${style}"><div class="tr-marquee-track">${inner}</div></div>`);
  }
  if (layout === 'carousel' && resolveRenderVersion(options?.renderVersion) >= 7) {
    const language = options?.context?.page?.language ?? options?.context?.site?.language;
    // A site with reduced motion never autoplays (render version 14).
    const autoplay = data.autoplay === true && !(effects.renderVersion >= 14 && effects.siteMotion === 'reduced');
    const controls = carouselControlsHtml({ ...data, autoplay }, count, language);
    const hooks = controls ? ` data-block-type="core/repeater" data-carousel-autoplay="${autoplay}" role="region" aria-roledescription="carousel" aria-label="${escapeHtml(carouselRegionLabel(language))}"` : '';
    return marked(`<div data-block="repeater" data-presentation="${encodeURIComponent(blockType.id)}" data-bid="${bid}" data-layout="carousel"${hooks}${logoTiles} style="${style}"><div class="tr-carousel-track">${inner}</div>${controls}</div>`);
  }
  return marked(`<div data-block="repeater" data-presentation="${encodeURIComponent(blockType.id)}" data-bid="${bid}" data-layout="${escapeHtml(layout)}"${logoTiles} style="${style}">${inner}</div>`);
}

/**
 * The `site` slice of a RenderContext, built from the SiteSettings doc.
 *
 * Exists for one reason: **`{{site.name}}` is the documented token and
 * `SiteSettings` has no `name` field — it has `site_name`.** Every caller
 * previously passed the settings doc verbatim, so `template/site_title`
 * rendered an empty heading and `template/site_logo` an empty `alt`, on the
 * live site and in the portal preview alike. Nothing failed; the text was
 * just missing.
 *
 * Both renderers must build the context the same way or they drift, which is
 * exactly the class of bug this fixes — so the mapping lives here, in the
 * package they share, rather than being repeated at each call site.
 *
 * `site_name` stays reachable too: a site that already worked around this
 * with `{{site.site_name}}` keeps working.
 */
/** The site palette with the default colours for any it leaves out, for surface measurements. */
export function surfacePalette(colors: unknown): SiteColors {
  return { ...defaultSiteSettings.colors, ...(colors && typeof colors === 'object' && !Array.isArray(colors) ? colors as SiteColors : {}) } as SiteColors;
}

export function siteContext(
  settings: Record<string, unknown> | null | undefined,
  year: number = new Date().getUTCFullYear(),
  fields?: Pick<SiteFields, 'groups' | 'values'> | null,
): Record<string, unknown> {
  const s = settings ?? {};
  // Site field values only, as `{{site.fields.*}}`; definitions stay out (site-field-blocks.ts).
  return { ...s, name: s.site_name ?? s.name ?? '', current_year: year, ...(fields ? { fields: siteFieldValues(fields) } : {}) };
}

/** Only this reserved build variable expands inside authored text/HTML.
 * Other tokens are never evaluated recursively. The result is static digits,
 * with one UTC year captured by the publication build and shared by all routes.
 */
export function resolveBuildVariables(value: string, year: unknown = new Date().getUTCFullYear()): string {
  if (!Number.isInteger(year) || Number(year) < 1 || Number(year) > 9999) throw new Error('Invalid build year');
  return value.replace(/\{\{\s*site\.current_year\s*\}\}/g, String(year));
}

/** First render version that expands `{{site.name}}` and `{{site.fields.<name>}}` in authored text. */
export const AUTHORED_SITE_VARIABLES_VERSION = 15;

// Braces too, so an expanded value is never read as another variable when an enclosing block's HTML is expanded.
const escapeVariable = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/\{/g, '&#123;').replace(/\}/g, '&#125;');

/**
 * Build variables in authored text/HTML. Every version expands
 * `{{site.current_year}}`. From render version 15 `{{site.name}}` and
 * `{{site.fields.<name>}}` expand too, so a template's text can name the site
 * it is inserted into. Only text, number and true/false field values expand,
 * escaped as text; other values and unknown names expand to nothing. Values
 * are never evaluated again.
 */
export function resolveAuthoredVariables(value: string, context: { year?: unknown; renderVersion?: number; siteName?: unknown; fields?: Record<string, unknown> | null }): string {
  const withYear = resolveBuildVariables(value, context.year ?? new Date().getUTCFullYear());
  if ((context.renderVersion ?? 1) < AUTHORED_SITE_VARIABLES_VERSION || !withYear.includes('{{')) return withYear;
  return withYear.replace(/\{\{\s*site\.(name|fields\.([a-z][a-z0-9_]{0,63}))\s*\}\}/g, (_, key: string, field?: string) => {
    const raw = field ? context.fields?.[field] : context.siteName;
    return typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean' ? escapeVariable(String(raw)) : '';
  });
}

/**
 * Render an ordered list of blocks (e.g. a page's top-level `blocks`, or one
 * slot's contents).
 */
export function renderBlocks(blocks: Block[], options: RenderBlocksOptions): string {
  return blocks.map((b) => renderBlock(b, options)).join('');
}

const TEMPLATE_SLOT_ID = 'template_content_slot';

/**
 * Compose a page template with a page's blocks. Replaces every
 * `template_content_slot` block in the template's tree with the page's
 * own `blocks` (inline expansion — the slot block itself disappears and
 * is replaced by the page blocks at that position).
 *
 * If the template has no slot, the page blocks render after the template
 * tree as a fallback so content isn't silently dropped on a misconfigured
 * template.
 *
 * Returns a new tree; inputs are not mutated.
 */
export function composePageWithTemplate(
  templateBlocks: Block[],
  pageBlocks: Block[],
): Block[] {
  if (countBlockH1s(templateBlocks)) pageBlocks = demoteBodyH1s(pageBlocks);
  let foundSlot = false;
  function walk(list: Block[]): Block[] {
    const out: Block[] = [];
    for (const b of list) {
      if (b.type === TEMPLATE_SLOT_ID) {
        foundSlot = true;
        const width = ({ narrow: '560px', normal: '720px', wide: '1120px' } as Record<string, string>)[String(b.data?.max_width)];
        const typography = [
          ['font_size', 12, 32, 'px', '--page-body-font-size'],
          ['line_height', 1, 2.5, '', '--page-body-line-height'],
          ['paragraph_spacing', 0, 3, 'em', '--page-body-paragraph-spacing'],
        ] as const;
        const declarations = typography.flatMap(([field, min, max, unit, property]) => {
          const value = b.data?.[field];
          const token = scaleValue(field === 'font_size' ? 'type_size' : field === 'line_height' ? 'leading' : 'space', value);
          if (token) return [`${property}:${token}`];
          return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
            ? [`${property}:${value}${unit}`] : [];
        });
        const headingScale = Object.fromEntries([...[1,2,3,4,5,6].map(level => `h${level}_size_px`), 'heading_before_px', 'heading_after_px'].filter(field => b.data?.[field] != null).map(field => [field,b.data[field]]));
        const styles = [
          ...(width ? [`width:100%;max-width:${width};margin-inline:auto`] : []),
          ...declarations,
          ...(declarations.length ? ['font-size:var(--page-body-font-size,inherit)', 'line-height:var(--page-body-line-height,inherit)'] : []),
        ].join(';');
        if (width || declarations.length || Object.keys(headingScale).length || b.style_overrides || b.data?.rhythm === 'article') out.push({ id: `${b.id}-body`, type: 'core/container', data: { tag: 'div', layout: 'flow', width: 'full', padding_x_px: 0, padding_y_px: 0, rhythm: b.data?.rhythm === 'article' ? 'article' : 'default', inline_style: styles, ...headingScale, ...(b.data?.responsive_breakpoints ? { responsive_breakpoints: b.data.responsive_breakpoints } : {}) }, ...(b.style_overrides ? { style_overrides: b.style_overrides } : {}), children: pageBlocks });
        else out.push(...pageBlocks);
        continue;
      }
      const next: Block = { ...b };
      if (b.children?.length) next.children = walk(b.children);
      if (b.slots?.length) next.slots = b.slots.map((slot) => walk(slot));
      out.push(next);
    }
    return out;
  }
  const composed = walk(templateBlocks);
  if (!foundSlot) {
    // Template forgot to declare a slot — append page blocks at the end
    // rather than dropping them silently. Render logs (caller's
    // responsibility) should surface this.
    composed.push(...pageBlocks);
  }
  return composed;
}

function defaultMissingType(typeId: string, _block: Block): string {
  return `<!-- unknown block type: ${escapeHtml(typeId)} -->`;
}

/**
 * Allowlist of HTML tag names that the {{=field}} tag-substitution may
 * resolve to. Anything outside this set falls back to `div`. The list is
 * intentionally narrow — semantic elements only, no media or interactive
 * tags. Adding to this list is a deliberate decision (security review).
 */
const SAFE_TAG_NAMES = new Set([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'p', 'div', 'span',
  // Link containers (core/container tag=a). The href is added separately and
  // validated in prepareArticleBlockData; a bare <a> without href is inert.
  'a',
  'section', 'article', 'aside', 'nav',
  'header', 'footer', 'main',
  'figure', 'figcaption',
  'blockquote', 'cite', 'em', 'strong', 'small',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd',
]);

/**
 * Resolve a dotted-path token (`page.title`, `item.author.name`) against
 * the render context. Walks `.`-separated segments; returns `undefined`
 * if any segment is missing. The first segment must match a context
 * namespace (`page` / `site` / `item` / `collection`) — anything else
 * falls back to the block-local data lookup.
 */
function resolveDottedToken(
  name: string,
  data: Record<string, unknown>,
  context: RenderContext | undefined,
): unknown {
  if (name === 'site.current_year') return context?.site?.current_year ?? new Date().getUTCFullYear();
  if (!name.includes('.')) return data[name];
  const [head, ...rest] = name.split('.');
  const root: Record<string, unknown> | undefined = (() => {
    switch (head) {
      case 'page':       return context?.page;
      case 'site':       return context?.site;
      case 'item':       return context?.item;
      case 'props':      return context?.props;
      case 'content_type': return context?.content_type;
      // Render version 37: only a route with category pages has this namespace.
      case 'category':   return context?.category ? categoryBindingValues(context.category) : data[head!] as Record<string, unknown> | undefined;
      default:           return data[head!] as Record<string, unknown> | undefined;
    }
  })();
  if (!root || typeof root !== 'object') return undefined;
  let cur: unknown = root;
  for (const seg of rest) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

/** Per-item values the version 4 list templates of core blocks read. */
function prepareListBlockItems(type: string, data: Record<string, unknown>): void {
  const items = (value: unknown) => Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && !Array.isArray(item)) : [];
  if (type === 'core/accordion') {
    const open = String(data.default_open ?? 'none');
    data.items = items(data.items).map((item, index) => ({ ...item, accordion_open: open === 'all' || (open === 'first' && index === 0) }));
  }
  if (type === 'core/pricing_plan') {
    data.features = items(data.features).map(item => ({ ...item, feature_included: item.included === false ? 'false' : 'true' }));
  }
}

const BINDING = /^\s*\{\{\s*((?:page|site|item|props|content_type)\.[\w.-]+)\s*\}\}\s*$/;
/** Field types whose bound value keeps its own type instead of becoming text. */
const STRUCTURED_BINDING_TYPES = new Set(['array', 'object', 'list', 'link', 'boolean', 'number', 'page_ref_list', 'multiselect']);

/** Field types that may hold tokens among other text (render version 23). */
const INLINE_BINDING_TYPES = new Set(['text', 'textarea', 'url', 'email']);
// `site.*` is not here: resolveAuthoredVariables expands it in the finished text.
const INLINE_TOKEN = /(?<!\{)\{\{\s*((?:page|item|props|content_type)\.[\w.-]+)\s*\}\}(?!\})/g;
// Render version 37: on a route with category pages (RenderContext.category) `{{category.…}}` binds too.
const BINDING_WITH_CATEGORY = /^\s*\{\{\s*((?:page|site|item|props|content_type|category)\.[\w.-]+)\s*\}\}\s*$/;
const INLINE_TOKEN_WITH_CATEGORY = /(?<!\{)\{\{\s*((?:page|item|props|content_type|category)\.[\w.-]+)\s*\}\}(?!\})/g;

/** True when the template prints the field as markup: its tokens then resolve, escaped, when the template is filled in. */
function isRawField(blockType: BlockType, field: FieldDefinition): boolean {
  return new RegExp(`\\{\\{\\{\\s*${field.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\}\\}\\}`).test(
    [blockType.template, ...(blockType.render_versions ?? []).map(entry => entry.template)].join('\n'));
}

/**
 * Render version 37: `{{item.<field>}}` or `{{page.<field>}}` of a field
 * linked to a site taxonomy, shown as text, gives the terms' labels (in term
 * order, comma-separated for tags) instead of the stored term ids. Values
 * that are no term show as stored. Conditions and structured bindings keep
 * the ids.
 */
function termLabelText(token: string, resolved: unknown, options: Pick<RenderBlocksOptions, 'context' | 'renderVersion' | 'pageSource'>): unknown {
  const taxonomies = options.pageSource?.taxonomy;
  if (resolved == null || !taxonomies || !rendersTaxonomies(options.renderVersion)) return resolved;
  const match = /^(item|page)\.([\w-]+)$/.exec(token);
  if (!match) return resolved;
  const record = (match[1] === 'item' ? options.context?.item : options.context?.page) as Record<string, unknown> | undefined;
  const ownType = typeof record?.content_type === 'string' ? record.content_type : '';
  const contextType = match[1] === 'page' ? options.context?.content_type as Record<string, unknown> | undefined : undefined;
  const type = ownType || (typeof contextType?.name === 'string' ? contextType.name : typeof contextType?.id === 'string' ? contextType.id : '');
  const taxonomy = type ? taxonomies.ofField(type, match[2]!) : undefined;
  if (!taxonomy) return resolved;
  const rank = (id: string) => { const index = taxonomy.terms.findIndex(term => term.id === id); return index < 0 ? Infinity : index; };
  const label = (id: string) => taxonomy.terms.find(term => term.id === id)?.label ?? id;
  if (typeof resolved === 'string') return label(resolved);
  if (!Array.isArray(resolved)) return resolved;
  const ids = [...new Set(resolved.filter((id): id is string => typeof id === 'string' && id !== ''))];
  return ids.sort((a, b) => rank(a) - rank(b)).map(label).join(', ');
}

/** Tokens among other text. A value without a text form shows nothing. One pass: an inserted value is never read as a token. */
function resolveInlineTokens(value: string, data: Record<string, unknown>, context: RenderContext | undefined, withCategory = false, display: (token: string, resolved: unknown) => unknown = (_token, resolved) => resolved): string {
  if (!value.includes('{{')) return value;
  return value.replace(withCategory ? INLINE_TOKEN_WITH_CATEGORY : INLINE_TOKEN, (_, token: string) => {
    const resolved = display(token, resolveDottedToken(token, data, context));
    if (resolved == null) return '';
    if (typeof resolved !== 'object') return String(resolved);
    return typeof (resolved as { href?: unknown }).href === 'string' ? (resolved as { href: string }).href : '';
  });
}

/**
 * A block field may bind exactly to typed render context, e.g.
 * core/button.href = "{{item.pdf_url}}" or a composed block's heading text =
 * "{{props.title}}". The value is never evaluated as a template again. From
 * render version 23 a text field may also hold such tokens among other text
 * ("Area: {{page.title}}", "tel:{{props.phone}}"). Text-like
 * fields receive text; arrays, objects, links, booleans and numbers keep their
 * value so a repeater can loop over `{{props.items}}`.
 */
function resolveFieldBindings(blockType: BlockType, data: Record<string, unknown>, options: Pick<RenderBlocksOptions, 'context' | 'renderVersion' | 'pageSource'>): void {
  const context = options.context;
  // Blocks that carry their own code keep their text exactly as written.
  const inlineTokens = resolveRenderVersion(options.renderVersion) >= INLINE_BINDINGS_RENDER_VERSION && !blockType.script_fields?.length;
  // Render version 37: `{{category.…}}` binds on a route with category pages.
  const withCategory = Boolean(context?.category) && resolveRenderVersion(options.renderVersion) >= CATEGORY_PAGES_RENDER_VERSION;
  for (const field of blockType.schema ?? []) {
    const value = data[field.name];
    if (typeof value !== 'string') continue;
    const match = value.match(withCategory ? BINDING_WITH_CATEGORY : BINDING);
    if (!match) {
      if (inlineTokens && INLINE_BINDING_TYPES.has(field.type) && !isRawField(blockType, field)) data[field.name] = resolveInlineTokens(value, data, context, withCategory, (token, resolved) => termLabelText(token, resolved, options));
      continue;
    }
    const resolved = resolveDottedToken(match[1]!, data, context);
    if (!STRUCTURED_BINDING_TYPES.has(field.type)) {
      const shown = termLabelText(match[1]!, resolved, options);
      if (shown !== resolved) { data[field.name] = String(shown); continue; }
    }
    if (STRUCTURED_BINDING_TYPES.has(field.type)) {
      data[field.name] = field.type === 'boolean' ? resolved === true
        : field.type === 'number' ? (typeof resolved === 'number' && Number.isFinite(resolved) ? resolved : undefined)
        : resolved;
    } else {
      data[field.name] = resolved == null ? '' : typeof resolved === 'object' ? (typeof (resolved as { href?: unknown }).href === 'string' ? (resolved as { href: string }).href : '') : String(resolved);
    }
    if (field.type === 'color' && typeof data[field.name] === 'string') data[field.name] = colorCss(data[field.name] as string, options.renderVersion);
  }
}

/** The smallest breakpoint at which a responsive number field has a value (inherited upward), or undefined. */
const HEADING_SPACE_FIELDS: ReadonlySet<string> = new Set(['heading_before_px', 'heading_after_px']);

function firstSetBreakpoint(value: unknown): Breakpoint | undefined {
  if (!isResponsiveValue(value)) return hasFieldValue(value) ? 'mobile' : undefined;
  return (['mobile', 'tablet', 'laptop', 'desktop', 'wide'] as const).find(bp => hasFieldValue((value as Record<string, unknown>)[bp]));
}

/** A number field's value is set: a number, numeric text or a responsive value with one. */
function hasFieldValue(value: unknown): boolean {
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') return value.trim() !== '';
  return !!value && typeof value === 'object' && Object.values(value as Record<string, unknown>).some(hasFieldValue);
}

/** True when `index` into `s` falls inside an HTML tag (between < and >). */
function insideTag(s: string, index: number): boolean {
  const lastLt = s.lastIndexOf('<', index);
  const lastGt = s.lastIndexOf('>', index);
  return lastLt > lastGt;
}

/**
 * True when the editor canvas may stamp (and write back) `field` of `block`
 * inline: a plain `text` schema field that is not a script field and whose
 * stored value carries no `{{…}}` context binding.
 */
function isInlineEditableTextField(blockType: BlockType, block: Block, name: string): boolean {
  const field = (blockType.schema ?? []).find(candidate => candidate.name === name);
  if (!field || field.type !== 'text' || blockType.script_fields?.includes(name)) return false;
  const raw = block.data?.[name];
  return !(typeof raw === 'string' && raw.includes('{{'));
}

/**
 * The fields of `block` the editor canvas marks with `data-edit` and may
 * therefore write back from an inline edit. The editor accepts an edit
 * message only for one of these: never a script, markup or other non-text
 * field, and never for blocks the renderer does not stamp (global
 * references, composed types, repeaters and conditionals).
 */
export function inlineEditableTextFields(block: Block, registry: RenderBlocksOptions['registry']): string[] {
  const expanded = expandBlockAlias(block, registry);
  if (!expanded) return [];
  const { block: effectiveBlock, blockType } = expanded;
  if (effectiveBlock.type === GLOBAL_BLOCK_TYPE_ID || isComposedBlockType(blockType)
    || blockType.container === 'repeater' || blockType.container === 'conditional') return [];
  return (blockType.schema ?? []).map(field => field.name)
    .filter(name => isInlineEditableTextField(blockType, effectiveBlock, name));
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * The repeater's items as the renderer reads them when the editor may stamp
 * them for inline editing: a static source with an item block, whose items
 * no route override replaces. Null when its items cannot be edited in place.
 */
function inlineEditableRepeaterSource(block: Block, registry: RenderBlocksOptions['registry']): { items: unknown[]; itemBlockType: BlockType; overrides: Record<string, unknown> } | null {
  const expanded = expandBlockAlias(block, registry);
  if (!expanded || expanded.blockType.container !== 'repeater') return null;
  const data = expanded.block.data ?? {};
  if (((data.source_type as string) || 'static') !== 'static') return null;
  const itemBlockType = data.item_block ? getRegistryEntry(registry, String(data.item_block)) : undefined;
  // Items the block omits render from the schema default, as compileResponsiveData does.
  const items = data.items !== undefined ? data.items : expanded.blockType.schema?.find(field => field.name === 'items')?.default;
  if (!itemBlockType || !Array.isArray(items)) return null;
  if (isRecord(block.route_overrides) && Object.values(block.route_overrides).some(override =>
    isRecord(override) && isRecord(override.data_overrides) && 'items' in override.data_overrides)) return null;
  const overrides = isRecord(data.item_overrides) ? data.item_overrides : {};
  return { items, itemBlockType, overrides };
}

/**
 * The text fields of item `index` of a static repeater (or one of its
 * aliases, such as core/feature_grid) that the editor canvas marks as
 * `{repeaterId}:items.{index}.{field}` and may write back to that item.
 * Fields locked by `item_overrides` are excluded: the rendered text is the
 * override, not the item's own value.
 */
export function inlineEditableRepeaterItemFields(block: Block, registry: RenderBlocksOptions['registry'], index: number): string[] {
  const source = inlineEditableRepeaterSource(block, registry);
  const item = source?.items[index];
  if (!source || !Number.isInteger(index) || !isRecord(item)) return [];
  const itemBlock: Block = { id: `${block.id}__i${index}`, type: source.itemBlockType.id, data: { ...item, ...source.overrides } };
  return inlineEditableTextFields(itemBlock, registry).filter(name => !(name in source.overrides));
}

/**
 * The block-data patch that stores an inline edit of `field` in item `index`
 * of a static repeater: the whole `items` list with that one value replaced.
 * Null when the renderer would not have marked that field editable.
 */
export function inlineRepeaterItemPatch(block: Block, registry: RenderBlocksOptions['registry'], index: number, field: string, value: string): { items: unknown[] } | null {
  if (!inlineEditableRepeaterItemFields(block, registry, index).includes(field)) return null;
  const source = inlineEditableRepeaterSource(block, registry)!;
  return { items: source.items.map((item, i) => (i === index ? { ...(item as Record<string, unknown>), [field]: value } : item)) };
}

/**
 * Wrap text-context `{{field}}` tokens of plain-text schema fields in an
 * inline-edit marker span. Attribute-context tokens (href, style vars) are
 * left alone — insideTag() guards them — as are triple-brace raw tokens
 * (the brace-neighbor check) and fields whose stored value carries a
 * `{{…}}` context binding (their rendered text differs from the stored
 * value, so a text edit couldn't round-trip).
 */
function stampEditableTextTokens(
  template: string,
  blockType: BlockType,
  block: Block,
  target: (field: string) => string | null,
): string {
  let out = template;
  for (const field of blockType.schema ?? []) {
    if (!isInlineEditableTextField(blockType, block, field.name)) continue;
    const marker = target(field.name);
    if (!marker) continue;
    const src = out;
    const re = new RegExp(`\\{\\{\\s*${field.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\}\\}`, 'g');
    out = src.replace(re, (m, offset: number) => {
      // Part of a {{{raw}}} token or inside a tag → leave untouched.
      if (src[offset - 1] === '{' || src[offset + m.length] === '}') return m;
      if (insideTag(src, offset)) return m;
      return `<span data-edit="${escapeHtml(marker)}" data-edit-kind="text">${m}</span>`;
    });
  }
  return out;
}

function substituteFields(
  template: string,
  data: Record<string, unknown>,
  context?: RenderContext,
): string {
  // Loops, inverted sections and link sections (template-sections.ts). Only
  // templates that use them take this path; a structurally broken template
  // falls back to the original passes, which leave unknown tags in place.
  if (usesExtendedSections(template)) {
    const parsed = parseSections(template);
    if (parsed.nodes) {
      return renderSections(parsed.nodes, data,
        (text, scope) => substituteFlatFields(text, scope, context),
        (name, scope) => resolveDottedToken(name, scope, context));
    }
  }
  return substituteFlatFields(template, data, context);
}

function substituteFlatFields(
  template: string,
  data: Record<string, unknown>,
  context?: RenderContext,
): string {
  // Resolve nested optional template sections before interpolating field values.
  // Bound the pass count so malformed templates cannot recurse indefinitely.
  let source = template;
  for (let depth = 0; depth < 32; depth++) {
    let changed = false;
    source = source.replace(/\{\{#\s*([\w.-]+)\s*\}\}((?:(?!\{\{#)[\s\S])*?)\{\{\/\s*\1\s*\}\}/g,
      (_match, name: string, body: string) => {
        changed = true;
        const value = resolveDottedToken(name, data, context);
        return (Array.isArray(value) ? value.length > 0 : Boolean(value)) ? body : '';
      });
    if (!changed) break;
  }
  // {{{field}}} — raw. Must be matched BEFORE the escaped variant or the
  // double-brace regex eats the leading brace of a triple-brace token.
  let out = source.replace(/\{\{\{\s*([\w.-]+)\s*\}\}\}/g, (_m, name: string) => {
    const v = resolveDottedToken(name, data, context);
    return v == null ? '' : String(v);
  });
  // {{=field}} — HTML tag-name substitution. Validates against SAFE_TAG_NAMES;
  // unknown values become `div`. Run BEFORE the plain {{field}} pass so the
  // `=` prefix is consumed and doesn't fall through.
  out = out.replace(/\{\{=\s*([\w.-]+)\s*\}\}/g, (_m, name: string) => {
    const v = String(resolveDottedToken(name, data, context) ?? '').trim().toLowerCase();
    return SAFE_TAG_NAMES.has(v) ? v : 'div';
  });
  out = out.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (m, name: string) => {
    // Reserved tokens that have their own substitution pass — leave them
    // alone here so the next pass can handle them.
    if (name === 'children') return m;
    if (name.startsWith('slot:')) return m;
    return escapeHtml(resolveDottedToken(name, data, context));
  });
  return out;
}

function renderBreadcrumbs(raw: unknown, homeLabel: string, homeHref = '/'): string {
  const candidates = Array.isArray(raw) ? raw : [];
  const crumbs: Array<{ label: string; href: string; current: boolean }> = [
    { label: homeLabel, href: homeHref, current: false },
  ];
  const sameRoute = (a: string, b: string) => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') continue;
    const item = candidate as Record<string, unknown>;
    const label = String(item.label ?? '').trim();
    if (!label) continue;
    // A section's home page is already the home crumb.
    if (homeHref !== '/' && typeof item.href === 'string' && sameRoute(item.href, homeHref)) continue;
    crumbs.push({
      label,
      href: typeof item.href === 'string' ? item.href : '',
      current: item.current === true,
    });
  }
  return `<ol role="list">${crumbs.map((crumb, index) => {
    const current = crumb.current || index === crumbs.length - 1 || !crumb.href;
    return current
      ? `<li><span aria-current="page">${escapeHtml(crumb.label)}</span></li>`
      : `<li><a href="${escapeHtml(crumb.href)}">${escapeHtml(crumb.label)}</a></li>`;
  }).join('')}</ol>`;
}

function navigationLinkData(
  direction: 'previous' | 'next',
  data: Record<string, unknown>,
  item: Record<string, unknown>,
  collection: Record<string, unknown>,
): { url: string; title: string } {
  const explicitUrlField = String(data[`${direction}_url_field`] ?? '').trim();
  const explicitTitleField = String(data[`${direction}_title_field`] ?? '').trim();
  const sorted = collection[direction] && typeof collection[direction] === 'object'
    ? collection[direction] as Record<string, unknown>
    : {};
  const url = explicitUrlField
    ? String(item[explicitUrlField] ?? '')
    : String(sorted.url ?? '');
  const title = explicitTitleField
    ? String(item[explicitTitleField] ?? '')
    : String(sorted.title ?? '');
  return { url, title };
}

function contextString(
  data: Record<string, unknown>,
  item: Record<string, unknown> | undefined,
  valueKey: string,
  fieldKey: string,
  fallbackField: string,
): string {
  const selectedField = String(data[fieldKey] ?? fallbackField).trim();
  const selected = item && selectedField ? item[selectedField] : undefined;
  const value = selected ?? data[valueKey];
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

/** CSS heights of the site logo's height presets from render version 16 (template-blocks.ts). */
const SITE_LOGO_PRESET_HEIGHTS: Readonly<Record<string, number>> = { sm: 32, md: 40, lg: 64 };

/**
 * The tallest CSS height in px a site logo image is shown at, over its base
 * data and its breakpoint overrides: its own height_px or its height preset.
 */
export function siteLogoHeight(data: Record<string, unknown>, overrides: ReadonlyArray<Record<string, unknown>> = []): number {
  const heightOf = (values: Record<string, unknown>) => {
    const own = Number(values.height_px);
    if (values.height_px !== undefined && values.height_px !== '' && Number.isFinite(own) && own > 0) return Math.min(240, Math.ceil(own));
    return values.height === undefined ? 0 : SITE_LOGO_PRESET_HEIGHTS[String(values.height)] ?? 0;
  };
  const base = heightOf(data) || SITE_LOGO_PRESET_HEIGHTS.md!;
  return Math.max(base, ...overrides.map(heightOf));
}

/**
 * Date format of a post card. From render version 36 a Swedish card without
 * a site date_format writes the month in full ("3 april 2027"): the short
 * Swedish month ("3 apr. 2027") read as an abbreviation on a card. A site
 * date_format always wins.
 */
export function postCardDateFormat(siteFormat: unknown, language: unknown, renderVersion: number): unknown {
  if (String(siteFormat ?? '').trim()) return siteFormat;
  if (renderVersion >= LONG_MONTH_DATE_RENDER_VERSION && /^sv(-|$)/i.test(String(language ?? '').trim())) return 'long';
  return siteFormat;
}

const DATE_FIELD_ALIASES: Record<string, string> = { date_published: 'published_at', published_at: 'date_published' };

function preparePostCardData(
  data: Record<string, unknown>,
  item: Record<string, unknown> | undefined,
  renderVersion: number,
): void {
  const title = contextString(data, item, 'title', 'title_field', 'title');
  const excerpt = contextString(data, item, 'excerpt', 'excerpt_field', 'excerpt');
  const image = contextString(data, item, 'image', 'image_field', 'image').trim();
  const imageAlt = contextString(data, item, 'image_alt', 'image_alt_field', 'image_alt');
  // Render version 36: a listed item without the selected date field gives
  // the date under the other name (date_published or published_at).
  const dateField = String(data.date_field ?? 'date_published').trim();
  const otherDateField = DATE_FIELD_ALIASES[dateField];
  const date = renderVersion >= POST_CARD_DATE_FIELD_RENDER_VERSION && item && otherDateField && item[dateField] == null && item[otherDateField] != null
    ? contextString({ ...data, date_field: otherDateField }, item, 'date', 'date_field', otherDateField)
    : contextString(data, item, 'date', 'date_field', 'date_published');
  const author = contextString(data, item, 'author', 'author_field', 'author');
  const href = contextString(data, item, 'href', 'href_field', 'url');
  const downloadField = String(data.download_url_field ?? '').trim();
  const downloadUrl = item && downloadField ? String(item[downloadField] ?? '') : '';
  const downloadLabel = String(data.download_label ?? 'Download PDF');
  const headingLevel = ['h2', 'h3', 'h4'].includes(String(data.heading_level))
    ? String(data.heading_level) : 'h3';

  data.title = title;
  data.excerpt = excerpt;
  data.date = date;
  data.author = author;
  data.href = href;
  data.heading_level = headingLevel;
  const icon = String(data.title_icon ?? '').trim();
  const titleContent = `${icon ? `<span class="block-postcard-title-icon" aria-hidden="true">${renderIconHtml(icon)}</span>` : ''}<span>${escapeHtml(title)}</span>`;
  const separateAction = String(data.action_label ?? '').trim();
  // The action label links to the same page as the title; from render version
  // 22 it no longer turns the whole-card link off. A download goes elsewhere.
  const actionAllowed = !separateAction || renderVersion >= WHOLE_CARD_ACTION_RENDER_VERSION;
  // From render version 36 title_display 'without_image' leaves the heading out
  // of a card that shows an image (a logo in a partner list). The image then
  // carries the link, named by its alt text or else by the title.
  const titleHidden = renderVersion >= CARD_TITLE_DISPLAY_RENDER_VERSION && data.title_display === 'without_image'
    && data.show_image !== false && !!image;
  const whole = !titleHidden && data.whole_card_link === true && data.title_link !== false && !!href && !!title.trim() && !downloadUrl && actionAllowed;
  const linkImage = !!href && !whole;
  data.background ||= 'var(--color-background,#fff)';
  data.border_color ||= 'transparent';
  data.download_color ||= 'var(--color-primary,currentColor)';
  // From render version 34 the hover box (tinted background and frame) is
  // drawn only on a card with a panel or one that sets its own hover colours.
  // Read the authored values before the defaults below fill them in.
  data.card_hover_box = String(data.appearance === 'card' || !!surfaceColor(data.hover_background) || !!surfaceColor(data.hover_border_color));
  // From render version 36 hover_effect chooses the feedback; automatic is the version 34 choice.
  data.card_hover = ['none', 'underline', 'background', 'border'].includes(String(data.hover_effect)) ? String(data.hover_effect)
    : data.card_hover_box === 'true' ? 'box' : 'underline';
  // From render version 36 a card without a title writes no heading (the template's section reads this).
  data.post_card_has_title = title.trim() && !titleHidden ? 'true' : '';
  data.hover_background = surfaceColor(data.hover_background) || 'color-mix(in srgb,var(--color-primary,currentColor) 8%,var(--card-bg,white))';
  data.hover_border_color = surfaceColor(data.hover_border_color) || 'var(--color-primary,currentColor)';
  data.hover_color = surfaceColor(data.hover_color) || 'inherit';
  data.download_hover_background = surfaceColor(data.download_hover_background) || 'var(--download-color,var(--color-primary,currentColor))';
  data.download_hover_color = surfaceColor(data.download_hover_color) || 'var(--color-on-primary,#fff)';
  data.card_interactive = String(!!href && !!title.trim() && data.title_link !== false);
  data.download_weight ||= data.action_weight || '600';
  data.post_card_sizing_css = postCardImageSizing[String(data.image_sizing)] ?? postCardImageSizing.auto;
  data.post_card_download_css = data.download_width === 'full'
    ? '--download-flex:0 0 auto;--download-width:100%;--download-align:stretch;'
    : data.download_width === 'fill' ? '--download-flex:1 1 auto;--download-width:auto;--download-align:auto;'
    : '--download-flex:0 1 auto;--download-width:auto;--download-align:auto;';
  data.card_whole_link = String(whole);
  data.card_media_width = data.layout === 'row' ? 'calc(var(--image_width_percent,40) * 1%)' : '100%';
  data.post_card_action_html = href && separateAction ? `<a class="block-postcard-action" href="${escapeHtml(href)}">${escapeHtml(separateAction)}</a>` : '';
  data.post_card_title_html = href && data.title_link !== false
    ? `<a href="${escapeHtml(href)}" class="block-postcard-link">${titleContent}</a>`
    : titleContent;
  const imageLabel = title.trim() || 'View page';
  const imageLinkLabel = !image || !imageAlt.trim() ? ` aria-label="${escapeHtml(imageLabel)}"` : '';
  const placeholderIcon = String(data.placeholder_icon ?? '').trim();
  const placeholder = data.missing_image === 'placeholder'
    ? `<div class="block-postcard-image block-postcard-placeholder" aria-hidden="true" style="--placeholder-bg:${escapeHtml(surfaceColor(data.placeholder_background) || 'var(--color-bg-subtle,#f3f4f6)')};--placeholder-fg:${escapeHtml(surfaceColor(data.placeholder_color) || 'currentColor')}">${placeholderIcon ? `<span>${renderIconHtml(placeholderIcon)}</span>` : ''}</div>` : '';
  const media = image ? `<img class="block-postcard-image" src="${escapeHtml(image)}" alt="${escapeHtml(imageAlt)}" loading="lazy" decoding="async" />` : placeholder;
  data.post_card_image_html = data.show_image !== false && media
    ? `<div class="block-postcard-media">${linkImage ? `<a href="${escapeHtml(href)}" class="block-postcard-link"${imageLinkLabel}>` : ''}${media}${linkImage ? '</a>' : ''}</div>`
    : '';
  data.post_card_download_html = downloadUrl
    ? `<a class="block-postcard-download" href="${escapeHtml(downloadUrl)}"${data.download_behavior === 'download' ? ' download' : ''}>${escapeHtml(downloadLabel)}</a>`
    : '';
}

/** Render routed content through the same block pipeline in preview and builds. */
export function renderPageBody(options: RenderBlocksOptions, field = 'body'): string {
  const item = options.context?.page;
  if (field === 'body' && item?.content_mode === 'blocks' && Array.isArray(item.blocks)) {
    const html = renderBlocks(item.blocks as Block[], {
      ...options,
      context: { ...options.context, page: { ...item, content_mode: 'html', body: '' } },
    });
    return prepareHeadingOutline(normalizePageH1s(html), true).html;
  }
  const raw = item?.[field];
  return prepareHeadingOutline(normalizePageH1s(typeof raw === 'string' ? raw : ''), true).html;
}

function renderNavigationLinks(
  raw: unknown,
  page: Record<string, unknown> | undefined,
  withIcons = false,
  siteUrl = '',
): string {
  if (!Array.isArray(raw)) return '';
  const currentRaw = String(page?.path ?? page?.url ?? page?.slug ?? '/');
  const normalize = (value: string) => {
    try {
      const path = new URL(value, 'https://typeroll.invalid').pathname;
      return path === '/' ? '/' : path.replace(/\/+$/, '');
    } catch {
      return value === '/' ? '/' : value.replace(/[?#].*$/, '').replace(/\/+$/, '');
    }
  };
  const base = /^https?:\/\//i.test(siteUrl) ? siteUrl : /^https?:\/\//i.test(currentRaw) ? currentRaw : 'https://typeroll.invalid';
  const currentUrl = new URL(currentRaw.startsWith('/') || /^https?:/i.test(currentRaw) ? currentRaw : `/${currentRaw}`, base);
  const current = normalize(currentUrl.href);
  return raw
    .filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object')
    .map((entry) => {
      const label = String(entry.label ?? '').trim();
      const href = String(entry.href ?? '').trim();
      if (!label || !href) return '';
      let sameOrigin = false, targetPath = '';
      try { const target = new URL(href, currentUrl); sameOrigin = target.origin === currentUrl.origin; targetPath = normalize(target.href); } catch { /* Not a navigable URL. */ }
      const ariaCurrent = sameOrigin && !href.startsWith('#') && targetPath === current ? ' aria-current="page"' : '';
      const icon = withIcons ? String(entry.icon ?? '').trim() : '';
      return `<li><a href="${escapeHtml(href)}"${ariaCurrent}${linkTargetAttributes(entry.link_rel, false)}>${icon ? `<span class="block-nav-icon" aria-hidden="true">${renderIconHtml(icon)}</span><span>${escapeHtml(label)}</span>` : escapeHtml(label)}</a></li>`;
    })
    .join('');
}

function substituteChildren(
  html: string,
  block: Block,
  options: RenderBlocksOptions,
  blockType?: BlockType,
  transformChildren?: (inner: string) => string,
): string {
  if (!html.includes('{{children}}')) return html;
  // The cells of a grid know they are cells (clickable cards, render version 26).
  const childOptions = blockType?.id === 'core/grid' && resolveRenderVersion(options.renderVersion) >= CLICKABLE_CARDS_RENDER_VERSION ? { ...options, gridCell: true } : options;
  let inner = block.children ? renderBlocks(block.children, childOptions) : '';
  // Any container that lays out its children in `cols` columns (core/grid,
  // and custom block types that follow the same field convention).
  if (blockType && block.type !== 'core/columns') inner = withImageSizes(inner, columnFieldSizes(blockType, block.data ?? {}));
  if (transformChildren) inner = transformChildren(inner);
  return html.split('{{children}}').join(inner);
}

function substituteSlots(
  html: string,
  block: Block,
  blockType: BlockType,
  options: RenderBlocksOptions,
): string {
  if (!html.includes('{{slot:')) return html;
  return html.replace(/\{\{\s*slot:([\w-]+)\s*\}\}/g, (_m, ref: string) => {
    const slotIndex = resolveSlotIndex(ref, blockType);
    if (slotIndex < 0) return '';
    if (blockType.id === 'core/tabs' && Array.isArray(block.data.labels) && block.data.labels[slotIndex]?.href) return '';
    const slot = block.slots?.[slotIndex];
    if (!slot) return '';
    const html = renderBlocks(slot, options);
    return withImageSizes(html, blockType.id === 'core/columns' ? columnSlotSizes(block.data ?? {}, slotIndex) : columnFieldSizes(blockType, block.data ?? {}));
  });
}

function resolveSlotIndex(ref: string, blockType: BlockType): number {
  // Numeric reference: slot:0, slot:1
  const asNumber = Number(ref);
  if (Number.isInteger(asNumber)) return asNumber;
  // Label reference: slot:left → find in slot_labels (case-insensitive)
  const labels = blockType.slot_labels ?? [];
  const idx = labels.findIndex((l) => l.toLowerCase() === ref.toLowerCase());
  return idx;
}

/**
 * Apply Block.style_overrides as a wrapping span/div with inline style. The
 * renderer only handles spacing + custom_class + html_id here — `custom_css`
 * is a separate per-block stylesheet concern and is collected by the build
 * pipeline, not inlined per-element.
 */
/** Form fields whose control is one input, text area or select that takes aria-required. */
const ARIA_REQUIRED_FIELD_TYPES: ReadonlySet<string> = new Set([
  'form/text', 'form/email', 'form/phone', 'form/url', 'form/number', 'form/date', 'form/time', 'form/textarea', 'form/select',
]);

/**
 * Build the markup a 'choices' field derives ({name}_options_html). A select
 * starts with an unselectable, empty answer, which shows `placeholder` when
 * there is one (render version 30). An answer keeps its value as written, so
 * a value of "" stays value="" and sends nothing; only an answer without a
 * value sends its label.
 */
function renderChoicesHtml(
  raw: unknown,
  markup: 'select' | 'radio' | 'checkbox',
  inputName: string,
  required = false,
  placeholderText = '',
): string {
  const esc = escapeHtml;
  const placeholderOption = `<option value="" selected disabled hidden>${esc(placeholderText)}</option>`;
  if (!Array.isArray(raw)) return markup === 'select' && placeholderText ? placeholderOption : '';
  const items = raw.filter(
    (x): x is { value?: unknown; label?: unknown } => x !== null && typeof x === 'object',
  );
  if (markup === 'select') {
    const placeholder = placeholderText ? placeholderOption : '<option value="" disabled selected hidden></option>';
    return (
      placeholder +
      items
        .map((c) => `<option value="${esc(String(c.value ?? c.label ?? ''))}">${esc(String(c.label ?? c.value ?? ''))}</option>`)
        .join('')
    );
  }
  const type = markup; // 'radio' | 'checkbox'
  // A required group was enforced only by the server. A required radio
  // makes the group required in the browser (the runtime promotes
  // data-required); "at least one checkbox" is kept by the runtime
  // (data-required-group). Unrequired groups render exactly as before.
  const requiredAttr = !required ? '' : type === 'radio' ? ' data-required="true"' : ' data-required-group="true"';
  return items
    .map(
      (c) =>
        `<label class="form-choice"><input type="${type}" name="${esc(inputName)}" value="${esc(String(c.value ?? c.label ?? ''))}"${requiredAttr} /><span>${esc(String(c.label ?? c.value ?? ''))}</span></label>`,
    )
    .join('\n');
}

/**
 * Put the class of a selected site style (`data.style_id`) on the block's
 * semantic element: the element carrying `style_element_class`, else the root.
 */
function effectContext(options: RenderBlocksOptions | undefined): EffectContext {
  return {
    renderVersion: resolveRenderVersion(options?.renderVersion),
    siteMotion: options?.context?.site?.motion,
    language: options?.context?.page?.language ?? options?.context?.site?.language,
  };
}

function applySiteStyle(html: string, block: Block, blockType: BlockType, renderVersion: number | undefined): string {
  // A style field added in a later render version (template/page_title, 32) styles nothing on older sites.
  const field = blockType.schema?.find(entry => entry.type === 'style' && entry.name === 'style_id');
  if (!field || !fieldRendersAt(field, renderVersion)) return html;
  const id = block.data?.style_id;
  if (typeof id !== 'string' || !STYLE_ID_PATTERN.test(id)) return html;
  const cls = styleClassName(id);
  return addClassToSemanticElement(html, blockType, cls) ?? mergeAttrsIntoFirstTag(html, { class: cls }) ?? html;
}

/** Add a class to the element carrying `style_element_class`; null when the block has none. */
function addClassToSemanticElement(html: string, blockType: BlockType, cls: string): string | null {
  if (!blockType.style_element_class) return null;
  const target = new RegExp(`(\\sclass="(?:[^"]*\\s)?${blockType.style_element_class.replace(/[^\w-]/g, '')}(?:\\s[^"]*)?)"`);
  return target.test(html) ? html.replace(target, (_m, attr: string) => `${attr} ${escapeHtml(cls)}"`) : null;
}

/** From render version 14 a label left at its English default speaks the page language. */
function localizeDefaultLabels(blockType: BlockType, data: Record<string, unknown>, options: RenderBlocksOptions): void {
  if (resolveRenderVersion(options.renderVersion) < 14) return;
  const language = options.context?.page?.language ?? options.context?.site?.language;
  for (const field of blockType.schema ?? []) {
    if (field.ui_text) data[field.name] = localizeDefaultLabel(data[field.name], field.ui_text, language);
  }
}

function applyStyleOverrides(html: string, block: Block, blockType: BlockType, renderVersion: number | undefined): string {
  const so = block.style_overrides;
  if (!so) return html;
  // Render version 2 puts a custom class on the meaningful element (the <h2>,
  // the button link), so `.my-class` styles it directly.
  if (so.custom_class && resolveRenderVersion(renderVersion) >= 2) {
    const moved = addClassToSemanticElement(html, blockType, so.custom_class);
    if (moved !== null) return applyStyleOverrides(moved, { ...block, style_overrides: { ...so, custom_class: undefined } }, blockType, renderVersion);
  }

  const inlineStyleParts: string[] = [];
  // Render version 16 writes spacing as custom properties, applied from the
  // instance layer (INSTANCE_RUNTIME_CSS_V16), so site CSS can change it.
  const spacingVars = resolveRenderVersion(renderVersion) >= DATA_ATTRIBUTE_RENDER_VERSION;
  const spacingAttrs: Record<string, string> = {};
  if (so.spacing_before) {
    inlineStyleParts.push(spacingVars ? `--space-before:${cssValue(so.spacing_before)}` : `margin-top:${cssValue(so.spacing_before)}`);
    if (spacingVars) spacingAttrs['data-space-before'] = '';
  }
  if (so.spacing_after) {
    inlineStyleParts.push(spacingVars ? `--space-after:${cssValue(so.spacing_after)}` : `margin-bottom:${cssValue(so.spacing_after)}`);
    if (spacingVars) spacingAttrs['data-space-after'] = '';
  }

  if (inlineStyleParts.length === 0 && !so.custom_class && !so.html_id) {
    return html;
  }

  // Merge into the block's own root element when possible. A wrapper <div>
  // changes layout semantics: the full-bleed shell matches direct
  // `<section>` children of the page container, so a section wrapped for
  // the sake of an anchor id or custom class silently loses full-bleed
  // (and picks up the constrained-child margins). Wrapping remains the
  // fallback for templates whose root tag can't be merged into safely.
  const merged = mergeAttrsIntoFirstTag(html, {
    id: so.html_id,
    class: so.custom_class,
    style: inlineStyleParts.length > 0 ? inlineStyleParts.join(';') : undefined,
  });
  if (merged !== null) return Object.keys(spacingAttrs).length ? injectAttrsIntoFirstTag(merged, spacingAttrs) : merged;

  const attrs: string[] = Object.keys(spacingAttrs);
  if (so.html_id) attrs.push(`id="${escapeHtml(so.html_id)}"`);
  if (so.custom_class) attrs.push(`class="${escapeHtml(so.custom_class)}"`);
  if (inlineStyleParts.length > 0) attrs.push(`style="${escapeHtml(inlineStyleParts.join(';'))}"`);

  return `<div ${attrs.join(' ')}>${html}</div>`;
}

/**
 * Merge id/class/style into the first opening tag of `html`. Unlike
 * injectAttrsIntoFirstTag (which skips already-present attributes),
 * `class` and `style` are APPENDED to existing double-quoted values.
 * Returns null — caller falls back to wrapping — when the html doesn't
 * start with a parseable opening tag, when the root already has an `id`
 * (an author-set id wins; the override must not be dropped), or when an
 * existing class/style attribute isn't double-quoted.
 */
function mergeAttrsIntoFirstTag(
  html: string,
  attrs: { id?: string; class?: string; style?: string },
): string | null {
  const FIRST_TAG_RE = /^(<[a-zA-Z][\w-]*)((?:\s+[^>]*?)?)(\s*\/?>)/;
  const m = html.match(FIRST_TAG_RE);
  if (!m) return null;
  let existing = m[2] ?? '';

  if (attrs.id) {
    if (/\sid\s*=/.test(existing)) return null;
    existing += ` id="${escapeHtml(attrs.id)}"`;
  }
  if (attrs.class) {
    if (/\sclass\s*=/.test(existing)) {
      const re = /(\sclass\s*=\s*")([^"]*)(")/;
      if (!re.test(existing)) return null;
      existing = existing.replace(re, (_cm, p1, p2, p3) => `${p1}${p2} ${escapeHtml(attrs.class!)}${p3}`);
    } else {
      existing += ` class="${escapeHtml(attrs.class)}"`;
    }
  }
  if (attrs.style) {
    if (/\sstyle\s*=/.test(existing)) {
      const re = /(\sstyle\s*=\s*")([^"]*)(")/;
      if (!re.test(existing)) return null;
      existing = existing.replace(re, (_cm, p1, p2: string, p3) => {
        const sep = p2 && !p2.trimEnd().endsWith(';') ? ';' : '';
        return `${p1}${p2}${sep}${escapeHtml(attrs.style!)}${p3}`;
      });
    } else {
      existing += ` style="${escapeHtml(attrs.style)}"`;
    }
  }

  return html.replace(FIRST_TAG_RE, (_m2, open, _ex, close) => `${open}${existing}${close}`);
}

/**
 * Whether a conditional block (core/show_if) shows its children. Render
 * version 36: a block type's default condition applies, and values may be
 * written as bindings ({{props.logo}}), as in other block fields. Rendering
 * and route planning (findPaginatedListing) both use it.
 */
function conditionShows(effectiveBlock: Block, blockType: BlockType, options: Pick<RenderBlocksOptions, 'context' | 'renderVersion'>): boolean {
  const bindings = resolveRenderVersion(options.renderVersion) >= CONDITION_BINDINGS_RENDER_VERSION;
  const conditionData = bindings ? withFieldDefaults(blockType.schema, effectiveBlock.data ?? {}) : effectiveBlock.data ?? {};
  let cond = String(conditionData.condition ?? '');
  if (bindings) cond = cond.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, '$1');
  return evaluateCondition(cond, options.context, conditionData);
}

/**
 * Tiny condition evaluator for `container: 'conditional'` blocks. Keeps
 * the surface area small on purpose — no `eval`, no arbitrary JS. Supports:
 *
 *   - Bare identifier (truthy check):   `page.featured_image`
 *   - Negation:                          `!page.draft`
 *   - String equality:                   `page.category === "blog"`
 *   - String inequality:                 `page.status !== "draft"`
 *   - Boolean &&, ||:                    `page.show_hero && !item.archived`
 *
 * Tokens with dotted paths resolve against the render context (page /
 * site / item / collection) or block-local data. Any unrecognised
 * expression returns `false` — a misconfigured conditional fails closed
 * (block doesn't render) rather than rendering on every page.
 */
function evaluateCondition(
  expr: string,
  context: RenderContext | undefined,
  data: Record<string, unknown>,
): boolean {
  const trimmed = expr.trim();
  if (!trimmed) return false;

  // Split on `||` first (lowest precedence), then `&&` per group.
  const orGroups = splitTopLevel(trimmed, '||');
  for (const orGroup of orGroups) {
    const andTerms = splitTopLevel(orGroup, '&&');
    const allTrue = andTerms.every((t) => evaluateTerm(t.trim(), context, data));
    if (allTrue) return true;
  }
  return false;
}

function splitTopLevel(input: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let last = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (depth === 0 && input.startsWith(sep, i)) {
      out.push(input.slice(last, i));
      i += sep.length - 1;
      last = i + 1;
    }
  }
  out.push(input.slice(last));
  return out;
}

function evaluateTerm(
  term: string,
  context: RenderContext | undefined,
  data: Record<string, unknown>,
): boolean {
  // Negation
  if (term.startsWith('!')) {
    return !evaluateTerm(term.slice(1).trim(), context, data);
  }
  // Equality comparison
  const eqMatch = term.match(/^([\w.-]+)\s*(===|!==)\s*(?:"([^"]*)"|'([^']*)'|(\d+))$/);
  if (eqMatch) {
    const [, path, op, dq, sq, num] = eqMatch;
    const lhs = resolveDottedToken(path!, data, context);
    const rhs = dq ?? sq ?? (num != null ? Number(num) : undefined);
    return op === '===' ? lhs === rhs : lhs !== rhs;
  }
  // Bare truthy check
  if (/^[\w.-]+$/.test(term)) {
    const v = resolveDottedToken(term, data, context);
    return !!v;
  }
  // Unknown shape — fail closed
  return false;
}

function cssValue(v: string): string {
  // Reject anything that looks like CSS injection (semicolons, braces, urls).
  if (/[;{}()<>]/.test(v)) return '';
  return v;
}

/**
 * Per-block CSS-variable value sanitiser. Allows the printable subset that
 * shows up in real design values — alphanumerics, dots/percentages/units,
 * commas, spaces, parentheses (for `clamp(`, `var(`, `rgb(`), hex colors,
 * and the minus sign. Rejects anything with semicolons, braces, quotes, or
 * angle brackets that could break out of the rule.
 */
function sanitizeCssVarValue(v: string): string {
  if (/[;{}<>"]/.test(v)) return '';
  return v;
}

/**
 * Sanitize a CSS *declaration* string (`prop: value; …`) from a field's
 * `responsive_css` map before injecting it into a per-instance <style>.
 * Unlike a single var value, declarations legitimately contain `:` and `;`,
 * so we can't reuse sanitizeCssVarValue. We reject anything that could break
 * out of the rule or open a new at-rule (`{ } < > " @`) and fall back to an
 * empty string. Field schemas can be author-controlled (custom block types),
 * so this is a security boundary, not just tidiness.
 */
function sanitizeCssDeclarations(s: string): string {
  if (/[{}<>"@]/.test(s)) return '';
  return s.trim();
}

/**
 * Strip block.id to a CSS-attribute-safe slug. Block IDs in this codebase
 * are normally `blk_<random>` / `b_<random>` which are already safe, but
 * we defensively clamp anything weird.
 */
function sanitizeCssId(id: string | undefined | null): string {
  // Defensive: hand-authored trees have reached the renderer without ids
  // (write paths now normalise via ensureBlockIds, but the renderer must
  // never 500 a whole page over one malformed block). An empty bid just
  // means per-instance responsive styles can't target this block.
  return (id ?? '').replace(/[^a-zA-Z0-9_\-]/g, '_');
}

/**
 * Per-field responsive resolver. For each field marked `responsive: true`
 * in the BlockType schema whose data is a per-breakpoint object, the
 * mobile value flows into `flatData` (so existing `{{field}}` substitutions
 * just work), and the breakpoint deltas are collected as CSS variable
 * overrides keyed by breakpoint.
 *
 * **Convention** for templates: expose responsive fields as CSS variables
 * with name `--{field-name}` on the outermost block element via
 * `style="--field-name:{{field-name}}"`. The @media overrides target the
 * same variable. Block CSS reads `var(--field-name)` to apply the value.
 */
interface ResponsiveCompileResult {
  flatData: Record<string, unknown>;
  cssVars: Partial<Record<Breakpoint, Record<string, string>>>;
  /** Raw CSS declaration strings per breakpoint, from a field's
   *  `responsive_css` token map (token isn't a usable CSS value). */
  mappedCss: Partial<Record<Breakpoint, string>>;
  hasOverrides: boolean;
}

function numericPresentationValue(field: FieldDefinition, raw: unknown): string | undefined {
  const scale = tokenScale(field);
  const token = scale && scaleValue(scale, raw);
  if (token) return token;
  if (field.type !== 'number' || !['px', 'em', 'number'].includes(field.css_unit ?? '') ||
      !/^[a-z][a-z0-9_]*$/.test(field.name) || typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  const value = Math.min(field.max ?? 10000, Math.max(field.min ?? 0, raw));
  return `${value}${field.css_unit === 'number' ? '' : field.css_unit}`;
}

/** A field added in a later render version renders nothing on older sites. */
function fieldRendersAt(field: FieldDefinition, renderVersion: number | undefined): boolean {
  return !field.min_render_version || field.min_render_version <= resolveRenderVersion(renderVersion);
}

/**
 * The CSS a core block type renders with at a version, as the version 16
 * attribute and breakpoint passes see it (both apply from 16 only).
 */
export function blockCssForVersion(blockType: BlockType, css: string, renderVersion: number | undefined, widths?: BreakpointWidths): string {
  if (!css || resolveRenderVersion(renderVersion) < DATA_ATTRIBUTE_RENDER_VERSION || blockType.origin !== 'core') return css;
  return mapMediaBreakpoints(rewriteSettingSelectors(css, blockType.schema), widths);
}

/** Version 16 CSS of a type: own styles plus platform defaults, for the attribute pass. */
function versionCssOf(blockType: BlockType, renderVersion: number | undefined): string {
  const id = blockType.id;
  const v36 = resolveRenderVersion(renderVersion) >= SPACING_DEFAULTS_RENDER_VERSION ? [BLOCK_TYPE_DEFAULTS_V36[id] ?? ''] : [];
  const v37 = resolveRenderVersion(renderVersion) >= STACKED_HERO_GAP_RENDER_VERSION ? [BLOCK_TYPE_DEFAULTS_V37[id] ?? ''] : [];
  const v39 = resolveRenderVersion(renderVersion) >= MOBILE_DIVIDERS_RENDER_VERSION ? [BLOCK_TYPE_DEFAULTS_V39[id] ?? ''] : [];
  const v40 = resolveRenderVersion(renderVersion) >= CARD_WIDTH_PADDING_RENDER_VERSION ? [BLOCK_TYPE_DEFAULTS_V40[id] ?? ''] : [];
  const v43 = resolveRenderVersion(renderVersion) >= FLOW_CONTAINER_GAP_RENDER_VERSION ? [BLOCK_TYPE_DEFAULTS_V43[id] ?? ''] : [];
  return blockCssForVersion(blockType, [blockOutputForVersion(blockType, renderVersion).styles, BLOCK_TYPE_DEFAULTS_V14[id] ?? '', BLOCK_TYPE_DEFAULTS_V16[id] ?? '', ...v36, ...v37, ...v39, ...v40, ...v43].join('\n'), renderVersion);
}

/** Data attributes for the settings a version 16 core block's CSS reads. */
function versionSettingAttributes(blockType: BlockType, data: Record<string, unknown>, renderVersion: number | undefined): Record<string, string> {
  if (resolveRenderVersion(renderVersion) < DATA_ATTRIBUTE_RENDER_VERSION || blockType.origin !== 'core') return {};
  return settingDataAttributes(blockType, data, versionCssOf(blockType, renderVersion), numericPresentationValue);
}

function compileResponsiveData(
  block: Block,
  blockType: BlockType,
  renderVersion?: number,
): ResponsiveCompileResult {
  // API imports and repeater items can omit editor defaults. Resolve them
  // here as well, preserving authored false, zero, null and empty strings.
  // A default that changed at a render version (versioned_default) is the
  // one of the site's version (render version 33, core/post_card).
  const version = resolveRenderVersion(renderVersion);
  const data: Record<string, unknown> = Object.fromEntries(
    (blockType.schema ?? []).flatMap(field => {
      const value = field.versioned_default ? fieldDefaultAt(field, version) : field.default;
      return value === undefined ? [] : [[field.name, structuredClone(value)]];
    }),
  );
  for (const [name, value] of Object.entries(block.data ?? {})) if (value !== undefined) data[name] = value;
  // Numeric text in a number field renders as that number (block-field-types.ts).
  for (const field of blockType.schema ?? []) {
    if (data[field.name] !== undefined) data[field.name] = coerceFieldValue(field, data[field.name]);
  }
  const resolveColors = (fields: FieldDefinition[], values: Record<string, unknown>): void => {
    for (const field of fields) {
      const raw = values[field.name];
      if (field.type === 'color') {
        if (typeof raw === 'string') values[field.name] = BINDING.test(raw) ? raw : colorCss(raw, renderVersion);
        else if (field.responsive && isResponsiveValue(raw)) values[field.name] = Object.fromEntries(Object.entries(raw as object).map(([bp, val]) => [bp, typeof val === 'string' ? colorCss(val, renderVersion) : '']));
      } else if (field.fields) {
        if (Array.isArray(raw)) values[field.name] = raw.map(item => { if (!item || typeof item !== 'object') return item; const copy = { ...item }; resolveColors(field.fields!, copy); return copy; });
        else if (raw && typeof raw === 'object') { const copy = { ...raw } as Record<string, unknown>; resolveColors(field.fields, copy); values[field.name] = copy; }
      }
    }
  };
  resolveColors(blockType.schema ?? [], data);
  const flatData: Record<string, unknown> = { ...data };
  const cssVars: Partial<Record<Breakpoint, Record<string, string>>> = {};
  const mappedCss: Partial<Record<Breakpoint, string>> = {};
  let hasOverrides = false;

  const bps: Breakpoint[] = ['mobile', 'tablet', 'laptop', 'desktop', 'wide'];
  const responsiveFields = (blockType.schema ?? []).filter(
    (f: FieldDefinition) => f.responsive,
  );
  for (const field of responsiveFields) {
    const raw = data[field.name];
    if (!isResponsiveValue(raw)) continue;
    // A field that became responsive later renders a breakpoint object as unset before that version.
    if (field.responsive_from && resolveRenderVersion(renderVersion) < field.responsive_from) {
      delete flatData[field.name];
      continue;
    }

    // Token field with a CSS map: the value (e.g. 'icon-left') isn't usable
    // CSS, so emit the MAPPED declarations per breakpoint instead of the raw
    // --{field} var. The mobile baseline is still surfaced inline so the
    // block's own baseline rule handles it; only the deltas need overriding.
    if (field.responsive_css) {
      const cssMap = [...(field.responsive_css_versions ?? [])].reverse().find(entry => version >= entry.from)?.css ?? field.responsive_css;
      let prevTok: unknown = undefined;
      for (const bp of bps) {
        const v = resolveResponsive(raw as never, bp);
        if (v === undefined) continue;
        if (bp === 'mobile') {
          flatData[field.name] = v;
        } else if (v !== prevTok) {
          const decls = sanitizeCssDeclarations(cssMap[String(v)] ?? '');
          if (decls) {
            mappedCss[bp] = (mappedCss[bp] ?? '') + decls;
            hasOverrides = true;
          }
        }
        prevTok = v;
      }
      continue;
    }

    // Render version 36: a choice the block's CSS reads from a data attribute
    // (which holds the phone value) repeats that choice's declarations per width.
    const choiceCss = field.type === 'select' && version >= RESPONSIVE_CHOICE_RENDER_VERSION ? responsiveChoiceCss(blockType, field.name, renderVersion) : null;
    if (choiceCss) {
      let previous: unknown = undefined;
      for (const bp of bps) {
        const v = resolveResponsive(raw as never, bp);
        if (v === undefined) continue;
        if (bp !== 'mobile' && v !== previous) {
          const decls = choiceCss(String(v));
          if (decls) { mappedCss[bp] = (mappedCss[bp] ?? '') + decls; hasOverrides = true; }
        }
        previous = v;
      }
    }

    // Render version 23: a container's heading spacing set only from a larger
    // breakpoint is unset below it, so phones keep the default heading space.
    const from = block.type === 'core/container' && HEADING_SPACE_FIELDS.has(field.name) && resolveRenderVersion(renderVersion) >= HEADING_SPACE_RENDER_VERSION
      ? firstSetBreakpoint(raw) : undefined;
    if (from && from !== 'mobile') delete flatData[field.name];
    // Resolve baseline (mobile) and emit deltas for each larger BP.
    let prev: unknown = undefined;
    for (const bp of bps) {
      if (from && bps.indexOf(bp) < bps.indexOf(from)) continue;
      const v = resolveResponsive(raw as never, bp);
      if (v === undefined) continue;
      if (bp === 'mobile') {
        flatData[field.name] = v;
      } else if (v !== prev) {
        const safe = field.css_unit ? numericPresentationValue(field, v) : sanitizeCssVarValue(String(v));
        if (safe) {
          (cssVars[bp] ??= {})[field.name] = safe;
          hasOverrides = true;
        }
      }
      prev = v;
    }
  }

  return { flatData, cssVars, mappedCss, hasOverrides };
}

const choiceRuleCache = new WeakMap<BlockType, Map<string, Map<string, Record<string, string>>>>();

/** The declarations of the rules at the top level of `css` whose selector list holds exactly `selector`, later ones winning. */
function topLevelDeclarations(css: string, selectors: readonly string[]): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>(selectors.map(selector => [selector, {}]));
  let depth = 0, start = 0;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === '{') {
      if (depth === 0) {
        const selectorText = css.slice(start, i);
        const close = css.indexOf('}', i);
        if (close < 0) break;
        const body = css.slice(i + 1, close);
        if (!body.includes('{') && !selectorText.includes('@')) {
          const list = selectorText.split(',').map(item => item.replace(/\/\*[\s\S]*?\*\//g, '').trim().replace(/\s+/g, ' '));
          for (const selector of list) {
            const target = out.get(selector);
            if (!target) continue;
            for (const declaration of body.split(';')) {
              const colon = declaration.indexOf(':');
              if (colon > 0) target[declaration.slice(0, colon).trim()] = declaration.slice(colon + 1).trim();
            }
          }
          i = close; start = close + 1;
          continue;
        }
      }
      depth++;
    } else if (ch === '}') {
      depth = Math.max(0, depth - 1);
      if (depth === 0) start = i + 1;
    }
  }
  return out;
}

/**
 * Render version 36: for a responsive choice field whose block CSS reads it as
 * `[data-block="<name>"][data-<field>="<value>"] { … }`, the declarations to
 * apply at a width that chooses `value`: that rule's declarations, and for a
 * value without a rule the block's base declarations of the same properties.
 * Null when the CSS has no such rule, so other choices compile as before.
 */
function responsiveChoiceCss(blockType: BlockType, fieldName: string, renderVersion: number | undefined): ((value: string) => string) | null {
  if (blockType.origin !== 'core' || resolveRenderVersion(renderVersion) < DATA_ATTRIBUTE_RENDER_VERSION) return null;
  const field = blockType.schema.find(candidate => candidate.name === fieldName);
  const options = (field?.options ?? []).map(String);
  if (!options.length) return null;
  let byField = choiceRuleCache.get(blockType);
  if (!byField) choiceRuleCache.set(blockType, byField = new Map());
  const key = `${fieldName}@${resolveRenderVersion(renderVersion)}`;
  let rules = byField.get(key);
  if (!rules) {
    const base = `[data-block="${blockType.name}"]`;
    const attr = `data-${fieldName.replace(/_/g, '-')}`;
    const parsed = topLevelDeclarations(versionCssOf(blockType, renderVersion), [base, ...options.map(option => `${base}[${attr}="${option}"]`)]);
    rules = new Map(options.map(option => [option, parsed.get(`${base}[${attr}="${option}"]`)!]));
    rules.set('', parsed.get(base)!);
    byField.set(key, rules);
  }
  const properties = [...new Set(options.flatMap(option => Object.keys(rules!.get(option) ?? {})))];
  if (!properties.length) return null;
  const baseRule = rules.get('')!;
  return value => properties.flatMap(property => {
    const declared = rules!.get(value)?.[property] ?? baseRule[property];
    return declared === undefined ? [] : [`${property}:${declared};`];
  }).join('');
}

/**
 * Inject HTML attributes into the first opening tag of `html`. Existing
 * attributes with the same name are left alone (the renderer doesn't
 * overwrite author intent). Used for `data-bid` and `data-hidden-{bp}`.
 *
 * Templates are expected to begin with the outermost element directly
 * (no leading whitespace or comments). The Tier 1 + core templates all
 * follow this; if a template doesn't, the attribute injection is a no-op
 * and responsive overrides won't apply — surfaceable in tests.
 */
function injectAttrsIntoFirstTag(html: string, attrs: Record<string, string>): string {
  return html.replace(/^(<[a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\s*\/?>)/, (_m, open, existing, close) => {
    let updated = existing ?? '';
    for (const [k, v] of Object.entries(attrs)) {
      // Skip if attribute already present
      const presentRe = new RegExp(`\\s${k.replace(/[-]/g, '\\$&')}(=|\\s|$)`);
      if (presentRe.test(updated)) continue;
      if (v === '') {
        updated += ` ${k}`;
      } else {
        updated += ` ${k}="${escapeHtml(v)}"`;
      }
    }
    return `${open}${updated}${close}`;
  });
}

/** The opening tags of a list's own roots: one per group, wherever they sit in its markup. */
function mapRepeaterRoots(html: string, bid: string, map: (tag: string) => string): string {
  const own = ` data-bid="${bid}"`;
  return html.replace(/<div data-block="repeater"(?:[^>"']|"[^"]*"|'[^']*')*>/g, tag => tag.includes(own) ? map(tag) : tag);
}

/** Render version 36: attributes for every root of a list, as injectAttrsIntoFirstTag does for one. */
function injectAttrsIntoRepeaterRoots(html: string, bid: string, attrs: Record<string, string>): string {
  return mapRepeaterRoots(html, bid, tag => injectAttrsIntoFirstTag(tag, attrs));
}

/** Render version 36: takeResponsiveBaselines for every root of a list. */
function takeRepeaterRootBaselines(html: string, bid: string, cssVars: Partial<Record<Breakpoint, Record<string, string>>>): { html: string; values?: Record<string, string> } {
  const names = [...new Set(Object.values(cssVars).flatMap(vars => Object.keys(vars ?? {})))];
  const values: Record<string, string> = {};
  const updated = mapRepeaterRoots(html, bid, tag => {
    const taken = takeInlineCustomProperties(tag, names);
    Object.assign(values, taken.values);
    return taken.html;
  });
  return { html: updated, values };
}

/**
 * Emit a per-instance `<style>` block carrying @media rules that override
 * CSS variables for each non-mobile breakpoint that has overrides.
 */
/**
 * Render version 16: the mobile values of responsive settings leave the inline
 * style and are set from the instance layer, so the breakpoint overrides need
 * no !important and site CSS can change them.
 */
function takeResponsiveBaselines(html: string, cssVars: Partial<Record<Breakpoint, Record<string, string>>>, renderVersion: number | undefined): { html: string; values?: Record<string, string> } {
  if (resolveRenderVersion(renderVersion) < DATA_ATTRIBUTE_RENDER_VERSION) return { html };
  const names = [...new Set(Object.values(cssVars).flatMap(vars => Object.keys(vars ?? {})))];
  return takeInlineCustomProperties(html, names);
}

function renderResponsiveStyleBlock(
  bid: string,
  cssVars: Partial<Record<Breakpoint, Record<string, string>>>,
  mappedCss: Partial<Record<Breakpoint, string>>,
  widths: BreakpointWidths = defaultBreakpointWidths,
  renderVersion?: number,
  baseline?: Record<string, string>,
): string {
  const parts: string[] = [];
  // Without baselines in the inline style (render version 16) the overrides need no !important.
  const important = baseline ? '' : ' !important';
  if (baseline && Object.keys(baseline).length) {
    parts.push(`[data-bid="${bid}"] { ${Object.entries(baseline).map(([name, value]) => `--${name}: ${value};`).join(' ')} }`);
  }
  for (const bp of BREAKPOINTS_ABOVE_MOBILE) {
    const inner: string[] = [];
    const vars = cssVars[bp];
    if (vars) {
      // `!important` is REQUIRED here. The mobile baseline is emitted inline as
      // `style="--field:…"` (so `{{field}}` substitution just works), but an
      // inline custom-property declaration outranks any stylesheet rule in the
      // cascade — so a plain `[data-bid] { --field: … }` @media override is
      // silently shadowed and the value never changes across breakpoints.
      // Marking the override important lets it beat the (non-important) inline
      // baseline. Verified in-browser: without it, responsive cols/gap/etc. and
      // grid stack_at are all no-ops above mobile.
      const decls = Object.entries(vars)
        .map(([name, value]) => `--${name}: ${value}${important};`)
        .join(' ');
      inner.push(`[data-bid="${bid}"] { ${decls} }`);
    }
    const mapped = mappedCss[bp];
    if (mapped) {
      // Doubled attribute → specificity (0,2,0), matching a block's
      // `[data-block][style*="--field:token"]` baseline rule; the per-instance
      // <style> is emitted inline (after the bundle) so source order breaks
      // the tie in the override's favour. This is what lets a token field
      // (icon-top → icon-left) flip behaviour per breakpoint.
      inner.push(`[data-bid="${bid}"][data-bid="${bid}"] { ${mapped} }`);
    }
    if (inner.length) parts.push(`${mediaQuery(bp, widths)} { ${inner.join(' ')} }`);
  }
  if (parts.length === 0) return '';
  return `<style data-bid="${bid}">${platformLayer('instance', parts.join('\n'), renderVersion)}</style>`;
}

/**
 * Runtime CSS shared across all sites that render blocks. Defines the
 * universal `[data-hidden-{bp}]` rules so individual block styles don't
 * have to. Concatenate this into the per-site blocks bundle once.
 */
export const BLOCKS_RUNTIME_CSS = `
/* Universal visibility control set by Block.hidden_on */
@media (max-width: 639px)                       { [data-hidden-mobile]  { display: none !important; } }
@media (min-width: 640px) and (max-width: 1023px)  { [data-hidden-tablet]  { display: none !important; } }
@media (min-width: 1024px) and (max-width: 1279px) { [data-hidden-laptop]  { display: none !important; } }
@media (min-width: 1280px) and (max-width: 1535px) { [data-hidden-desktop] { display: none !important; } }
@media (min-width: 1536px)                         { [data-hidden-wide]    { display: none !important; } }

/* Text links remain recognizable without changing card, image, button or navigation links. */
:is([data-block="prose"], [data-block="list"], [data-block="table"], [data-block="rich_heading"], .block-image-caption, .block-iconbox-text, .block-hero-sub, .block-cta-sub, .block-testimonial-quote, .block-team-bio, .block-step-text, .block-mediacard-text, .block-frow-text, .form-help-body, .form-consent-text) a[href] { text-decoration: var(--link-decoration, underline); text-underline-offset: 0.15em; overflow-wrap: anywhere; }
:is([data-block="prose"], [data-block="list"], [data-block="table"], [data-block="rich_heading"], .block-image-caption, .block-iconbox-text, .block-hero-sub, .block-cta-sub, .block-testimonial-quote, .block-team-bio, .block-step-text, .block-mediacard-text, .block-frow-text, .form-help-body, .form-consent-text) a[href]:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }

/* Archive pager (repeater paginate) */
.tr-pager { display: flex; gap: 0.35rem; justify-content: center; align-items: center; flex-wrap: wrap; margin: 2rem auto 0; }
.tr-pager a, .tr-pager .tr-pager-current {
  display: inline-flex; align-items: center; justify-content: center;
  min-width: 2.25rem; height: 2.25rem; padding: 0 0.6rem; border-radius: 0.5rem;
  text-decoration: none; font-weight: 600; font-size: 0.9rem;
  color: var(--color-text, #111); border: 1px solid rgba(0,0,0,0.12);
}
.tr-pager a:hover { border-color: var(--color-primary, #111); color: var(--color-primary, #111); }
.tr-pager .tr-pager-current { background: var(--color-primary, #111); color: var(--color-primary-fg, #fff); border-color: var(--color-primary, #111); }
.tr-pager .tr-pager-gap { opacity: 0.5; padding: 0 0.2rem; }
`.trim();

const PAGER_GAP_CSS = '.tr-pager .tr-pager-gap { opacity: 0.5; padding: 0 0.2rem; }';
if (!BLOCKS_RUNTIME_CSS.includes(PAGER_GAP_CSS)) throw new Error('BLOCKS_RUNTIME_CSS changed; update the render version 29 pager gap');
/**
 * Render version 29: the pager's "…" (pages left out) takes the full text
 * colour. At .5 even the default text on white fell to 3.4:1.
 */
const BLOCKS_RUNTIME_CSS_V29 = BLOCKS_RUNTIME_CSS.replace(PAGER_GAP_CSS, '.tr-pager .tr-pager-gap { padding: 0 0.2rem; }');

/**
 * Render version 33: paragraphs, lists and quotes in the rich text of a
 * component (a feature row's, hero's or call to action's text, a card's
 * text, a bio, a step or a testimonial quote) are spaced apart. The reset
 * removes every margin, so two paragraphs there read as one block of text.
 * The space is the page's paragraph spacing (the page body's
 * paragraph_spacing), else 1em, as in a Text block.
 */
const COMPONENT_TEXT_SPACING_CSS = `/* Paragraphs, lists and quotes in a component's rich text are spaced like those of a Text block. */
:is(.block-frow-text, .block-hero-sub, .block-cta-sub, .block-mediacard-text, .block-iconbox-text, .block-team-bio, .block-step-text, .block-testimonial-quote) > :is(p,ul,ol,blockquote) + :is(p,ul,ol,blockquote) { margin-block-start: var(--page-body-paragraph-spacing, 1em); }`;
const BLOCKS_RUNTIME_CSS_V33 = `${BLOCKS_RUNTIME_CSS_V29}\n\n${COMPONENT_TEXT_SPACING_CSS}`;

/**
 * Walk a block tree and collect the set of BlockType ids actually used.
 * Used by the build pipeline (Phase 3) to tree-shake the CSS/JS bundle.
 */
/**
 * Client capabilities the blocks on a page ask for — third-party browser
 * scripts backed by an owner-configured key, see `renderClientCapabilityScripts`.
 *
 * Collected from block DATA rather than from block types, because whether a
 * capability is needed is an authoring decision: one navigation_form wants
 * address suggestions, the next one on the same site does not. Collecting per
 * type would put a provider script on every page carrying the block.
 *
 * Returning a set is what makes "one script per page" fall out — a header and
 * a footer banner both asking for addresses produce one loader.
 */
export function collectClientCapabilities(blocks: Block[], out: Set<string> = new Set()): Set<string> {
  for (const block of blocks) {
    if (block.type === 'core/navigation_form') {
      const fields = (block.data?.fields as Array<Record<string, unknown>> | undefined) ?? [];
      if (Array.isArray(fields) && fields.some((field) => field?.suggest_address === true)) {
        out.add('address_autocomplete');
      }
    }
    if (block.children) collectClientCapabilities(block.children, out);
    if (block.slots) for (const slot of block.slots) collectClientCapabilities(slot, out);
  }
  return out;
}

export function collectUsedBlockTypeIds(blocks: Block[], out: Set<string> = new Set()): Set<string> {
  for (const b of blocks) {
    out.add(b.type);
    if (b.children) collectUsedBlockTypeIds(b.children, out);
    if (b.slots) {
      for (const slot of b.slots) collectUsedBlockTypeIds(slot, out);
    }
  }
  return out;
}

/** Include types instantiated by aliases and repeaters, as well as authored nodes. */
function collectBlockAssetTypeIds(blocks: Block[], registry: RenderBlocksOptions['registry'], renderVersion?: number, onList?: (data: Record<string, unknown>) => void, onBlock?: (block: Block) => void): Set<string> {
  const used = collectUsedBlockTypeIds(blocks);
  const activeItems = new Set<object>();
  const compositionPath = new Set<string>();
  function visit(block: Block, defaultPath = new Set<string>()): void {
    const expanded = expandBlockAlias(block, registry, used);
    if (expanded) onBlock?.(expanded.block);
    // Page titles render the heading markup even when the page body contains
    // no standalone heading block. Keep its typography in that page's bundle.
    if (expanded?.block.type === 'template/page_title') used.add('core/heading');
    // From render version 16 the site title, excerpt and tagline also bring the
    // heading or text CSS their markup uses, so their settings work on any page.
    if (resolveRenderVersion(renderVersion) >= DATA_ATTRIBUTE_RENDER_VERSION) {
      if (expanded?.block.type === 'template/site_title') used.add('core/heading');
      if (expanded?.block.type === 'template/page_excerpt' || expanded?.block.type === 'template/site_tagline') used.add('core/prose');
    }
    // A composed block type ships the assets of the blocks it is built from.
    if (expanded && isComposedBlockType(expanded.blockType) && !compositionPath.has(expanded.blockType.id) && compositionPath.size < COMPOSITION_MAX_DEPTH) {
      compositionPath.add(expanded.blockType.id);
      walkComposition(expanded.blockType.composition, inner => used.add(inner.type));
      for (const inner of expanded.blockType.composition!) visit(inner);
      compositionPath.delete(expanded.blockType.id);
    }
    if (expanded?.blockType.container === 'repeater') {
      const data = compileResponsiveData(expanded.block, expanded.blockType, renderVersion).flatData;
      onList?.(data);
      const itemType = String(data.item_block ?? '');
      const overrides = (data.item_overrides as Record<string, unknown> | undefined) ?? {};
      if (itemType && data.source_type !== 'children_blocks') {
        const items = (!data.source_type || data.source_type === 'static') && Array.isArray(data.items)
          ? data.items.filter((item): item is Record<string, unknown> => item !== null && typeof item === 'object')
          : [];
        // Static items can select further nested item types. Inspect each instance,
        // even when a sibling already contributed the same repeater type.
        for (const item of items) {
          if (activeItems.has(item)) continue;
          activeItems.add(item);
          visit({ id: block.id, type: itemType, data: { ...item, ...overrides } });
          activeItems.delete(item);
        }
        // Empty/collection listings still need the declared item's assets. A
        // path-local guard handles cyclic defaults without dropping sibling overrides.
        if (items.length === 0 && !defaultPath.has(itemType)) {
          visit({ id: block.id, type: itemType, data: overrides }, new Set([...defaultPath, itemType]));
        }
      }
    }
    for (const child of block.children ?? []) visit(child);
    for (const slot of block.slots ?? []) for (const child of slot) visit(child);
  }
  for (const block of blocks) visit(block);
  return used;
}

export interface BlockAssetBundle {
  /** Concatenated CSS for every used block type. Stable order — sorted by id. */
  css: string;
  /** Concatenated JS. Same stable order. Empty when no block has `script`. */
  js: string;
  /** The block type ids actually included, in the order they appear in the bundle. */
  used_ids: string[];
  /**
   * `css` in two parts: the platform CSS of the page's block types (the same
   * for every page with the same blocks) and the CSS of block instances
   * (`style_overrides.custom_css`). `css` is `shared_css` and `instance_css`
   * joined by a blank line. Render version 37 publishes `shared_css` as a
   * shared stylesheet (shared-stylesheets.ts) and keeps `instance_css` inline.
   */
  shared_css: string;
  instance_css: string;
}

/**
 * Collect the CSS + JS for every BlockType used in a block tree. Order is
 * stable (sort by id) so the output hashes deterministically — important for
 * cache-busting + asset-manifest workflows that ship later.
 *
 * If `registry` doesn't contain a referenced id, that id is silently skipped
 * — the page renderer already surfaces missing blocks via the
 * `onMissingType` callback, so we don't double-warn here.
 */
export interface CollectAssetsOptions {
  /**
   * Include block JavaScript (per-type `script` and per-instance
   * `script_fields`). Default true. The portal preview sets it false when the
   * viewer's org doesn't own the site — preview renders on the portal's
   * origin, so foreign JS there would run with the viewer's portal session.
   */
  includeScripts?: boolean;
  /** Platform render version; gates shared CSS changes like RenderBlocksOptions.renderVersion. */
  renderVersion?: number;
  /** Includes the assets of referenced global blocks, like RenderBlocksOptions.globalBlockSource. */
  globalBlockSource?: GlobalBlockSource;
  /**
   * The site style library and breakpoints, for block part styles
   * (block-parts.ts): site-wide part styles of the block types on the page
   * and each instance's `part_styles`. Without it no part CSS is emitted.
   */
  /** `colors`: the site palette, for button styles' dark-surface colours (render version 37). */
  siteStyles?: { styles: readonly unknown[] | undefined; breakpoints: BreakpointWidths; colors?: SiteColors };
  /**
   * The site field values (`site.fields`), so a `core/site_field` with an
   * automatic format ships the opening-hours script only for opening hours.
   * Without them an automatic format counts as opening hours.
   */
  siteFieldValues?: unknown;
  /**
   * Where the site's live files are (`site.live_base_url`). With it, live
   * snippets and live site fields ship the script that fetches them; without
   * it they show the published content and ship nothing.
   */
  liveBaseUrl?: unknown;
  /** The site's field definitions, to tell which site field blocks are live. */
  siteFieldDefinitions?: Parameters<typeof usesLiveSiteField>[1];
  /**
   * The route kind the page renders as, like RenderContext.route, so the
   * assets follow the settings a block's `route_overrides` give it there.
   */
  route?: RouteKind;
}

export function collectBlockAssets(
  blocks: Block[],
  registry: RenderBlocksOptions['registry'],
  opts?: CollectAssetsOptions,
): BlockAssetBundle {
  blocks = applyRouteOverridesToTree(withGlobalBlockContent(blocks, opts?.globalBlockSource), opts?.route);
  let listViews = false, liveLists = false, categoryLists = false, animatedLogo = false;
  const ids = [...collectBlockAssetTypeIds(blocks, registry, opts?.renderVersion, data => { listViews ||= usesListView(data); liveLists ||= isLiveList(data); categoryLists ||= usesCategoryPages(data, opts?.renderVersion); },
    block => { animatedLogo ||= block.type === SITE_LOGO_TYPE_ID && logoAnimationSource(block.data) !== ''; })].sort();
  const css: string[] = [];
  const js: string[] = [];
  const used: string[] = [];

  // Visibility runtime — emitted once for any non-empty bundle, regardless
  // of which blocks ended up used. Costs ~250 bytes; saves every block
  // type from having to repeat the rules.
  if (ids.length > 0) css.push(`/* blocks-runtime */\n${resolveRenderVersion(opts?.renderVersion) >= COMPONENT_TEXT_SPACING_RENDER_VERSION ? BLOCKS_RUNTIME_CSS_V33 : resolveRenderVersion(opts?.renderVersion) >= READABLE_TEXT_RENDER_VERSION ? BLOCKS_RUNTIME_CSS_V29 : BLOCKS_RUNTIME_CSS}`);

  for (const id of ids) {
    const bt = getRegistryEntry(registry, id);
    if (!bt) continue;
    used.push(id);
    // A Site logo's image and text fields are reset by that mode's own CSS, which ships only with it (site-logo.ts).
    const numericFields = bt.schema.filter(field => field.css_unit && /^[a-z][a-z0-9_]*$/.test(field.name) && fieldRendersAt(field, opts?.renderVersion)
      && !(bt.id === SITE_LOGO_TYPE_ID && (SITE_LOGO_TEXT_FIELDS as readonly string[]).includes(field.name)));
    if (numericFields.length) css.push(`[data-presentation="${encodeURIComponent(bt.id)}"]{${numericFields.map(field => `--${field.name}:${/^(?:h[1-6]_size_px|heading_(?:before|after)_px)$/.test(field.name) ? 'inherit' : 'initial'}`).join(';')}}`);
    const output = blockOutputForVersion(bt, opts?.renderVersion);
    const rawStyles = output.styles;
    // Site block types written with block scope never style outside their blocks.
    const btStyles = rawStyles && bt.css_scope === 'block' ? scopeBlockCss(rawStyles, bt.name).css : rawStyles;
    // Render version 16: settings are read from data attributes and media queries follow the site's breakpoints.
    const versioned = (text: string) => blockCssForVersion(bt, text, opts?.renderVersion, opts?.siteStyles?.breakpoints);
    if (btStyles) css.push(`/* ${id} */\n${styleElementText(versioned(btStyles))}`);
    if (resolveRenderVersion(opts?.renderVersion) >= 14 && BLOCK_TYPE_DEFAULTS_V14[id]) css.push(`/* ${id} defaults */\n${versioned(BLOCK_TYPE_DEFAULTS_V14[id])}`);
    if (resolveRenderVersion(opts?.renderVersion) >= 16 && BLOCK_TYPE_DEFAULTS_V16[id]) css.push(`/* ${id} defaults v16 */\n${versioned(BLOCK_TYPE_DEFAULTS_V16[id])}`);
    if (resolveRenderVersion(opts?.renderVersion) >= SPACING_DEFAULTS_RENDER_VERSION && BLOCK_TYPE_DEFAULTS_V36[id]) css.push(`/* ${id} defaults v36 */\n${versioned(BLOCK_TYPE_DEFAULTS_V36[id])}`);
    if (resolveRenderVersion(opts?.renderVersion) >= STACKED_HERO_GAP_RENDER_VERSION && BLOCK_TYPE_DEFAULTS_V37[id]) css.push(`/* ${id} defaults v37 */\n${versioned(BLOCK_TYPE_DEFAULTS_V37[id])}`);
    if (resolveRenderVersion(opts?.renderVersion) >= MOBILE_DIVIDERS_RENDER_VERSION && BLOCK_TYPE_DEFAULTS_V39[id]) css.push(`/* ${id} defaults v39 */\n${versioned(BLOCK_TYPE_DEFAULTS_V39[id])}`);
    if (resolveRenderVersion(opts?.renderVersion) >= CARD_WIDTH_PADDING_RENDER_VERSION && BLOCK_TYPE_DEFAULTS_V40[id]) css.push(`/* ${id} defaults v40 */\n${versioned(BLOCK_TYPE_DEFAULTS_V40[id])}`);
    if (resolveRenderVersion(opts?.renderVersion) >= FLOW_CONTAINER_GAP_RENDER_VERSION && BLOCK_TYPE_DEFAULTS_V43[id]) css.push(`/* ${id} defaults v43 */\n${versioned(BLOCK_TYPE_DEFAULTS_V43[id])}`);
    if (output.script) js.push(`/* ${id} */\n${output.script}`);
  }

  // Render version 36: the blocks inside the custom block types on the page
  // bring their own part styles and custom CSS, as the page's blocks do.
  const styledBlocks = resolveRenderVersion(opts?.renderVersion) >= COMPOSITION_STYLES_RENDER_VERSION
    ? [...blocks, ...withGlobalBlockContent(used.flatMap(id => { const type = getRegistryEntry(registry, id); return isComposedBlockType(type) ? type!.composition! : []; }), opts?.globalBlockSource)]
    : blocks;
  if (resolveRenderVersion(opts?.renderVersion) >= COMPOSED_BLOCK_LAYOUT_RENDER_VERSION && used.some(id => isComposedBlockType(getRegistryEntry(registry, id)))) css.push(`/* custom block layout */\n${COMPOSED_BLOCK_CSS_V36}`);
  if (opts?.siteStyles) {
    // An animated logo's picture is not an <img>, and takes the image's part style too.
    const partRegistry = animatedLogo ? new Map(registry instanceof Map ? registry : Object.entries(registry)).set(SITE_LOGO_TYPE_ID, withAnimatedLogoPart(getRegistryEntry(registry, SITE_LOGO_TYPE_ID)!)) : registry;
    const partCss = blockPartStylesCss(styledBlocks, partRegistry, used, { ...opts.siteStyles, renderVersion: opts.renderVersion, ...(opts.siteStyles.colors ? { colors: surfacePalette(opts.siteStyles.colors) } : {}) });
    if (partCss) css.push(`/* block parts */\n${partCss}`);
  }

  if (listViews) { css.push(`/* list view */\n${LIST_VIEW_CSS}`); js.push(`/* list view */\n${LIST_VIEW_RUNTIME}`); }
  // Render version 37: the links of a list with category pages.
  if (categoryLists) css.push(`/* list categories */\n${CATEGORY_PAGES_CSS}`);
  const effects = effectAssets(blocks, resolveRenderVersion(opts?.renderVersion));
  css.push(...effects.css);
  js.push(...effects.js);
  // Submenus of a site menu need their small runtime; other link lists stay without script.
  if (resolveRenderVersion(opts?.renderVersion) >= 15 && used.includes('core/navigation_links') && usesMenuSubmenus(blocks)) {
    js.push(`/* core/navigation_links submenus */\n${NAVIGATION_SUBMENU_SCRIPT}`);
  }
  // The placeholder of an embed that waits for cookie consent; other embeds ship no CSS.
  if (used.includes('core/embed') && usesConsentGatedEmbed(blocks)) css.push(`/* core/embed consent */\n${CONSENT_EMBED_CSS}`);
  // Render version 37: only an embed with fallback content brings the script that shows it.
  if (used.includes('core/embed') && resolveRenderVersion(opts?.renderVersion) >= EMBED_FALLBACK_RENDER_VERSION && usesEmbedFallback(blocks)) js.push(`/* core/embed fallback */\n${EMBED_FALLBACK_RUNTIME}`);
  // Lists whose pictures share one shape (render version 31); a list left at Original adds no CSS.
  if (usesImageShape(blocks, type => getRegistryEntry(registry, type)?.container === 'repeater', opts?.renderVersion)) css.push(`/* image shape */\n${IMAGE_SHAPE_CSS}`);
  // Render version 37: a Site logo with its image and text in one link; other logos add no CSS.
  if (used.includes(SITE_LOGO_TYPE_ID) && usesSiteLogoImageAndText(styledBlocks, opts?.renderVersion)) css.push(`/* template/site_logo image and text */\n${siteLogoImageAndTextCss(opts?.siteStyles?.breakpoints)}`);
  // A Site logo with an animation, at any render version; other logos add no CSS (logo-animation.ts).
  if (animatedLogo) {
    const type = getRegistryEntry(registry, SITE_LOGO_TYPE_ID)!;
    css.push(`/* template/site_logo animation */\n${logoAnimationCss(blockCssForVersion(type, blockOutputForVersion(type, opts?.renderVersion).styles, opts?.renderVersion, opts?.siteStyles?.breakpoints))}`);
  }
  // Today's opening hours and the like refresh in the browser; other site fields need no script.
  if (used.includes('core/site_field') && usesSiteFieldClock(blocks, opts?.siteFieldValues)) {
    js.push(`/* core/site_field opening hours */\n${SITE_FIELD_CLOCK_SCRIPT}`);
  }
  // Live content fetches its files only where the site has them.
  if (liveBaseUrlOf(opts?.liveBaseUrl)) {
    if (liveLists) js.push(`/* live lists */\n${LIVE_LIST_RUNTIME}`);
    if (used.includes('core/snippet') && usesLiveSnippet(blocks)) js.push(`/* core/snippet live content */\n${SNIPPET_LIVE_SCRIPT}`);
    if (used.includes('core/site_field') && usesLiveSiteField(blocks, opts?.siteFieldDefinitions)) js.push(`/* core/site_field live values */\n${SITE_FIELD_LIVE_SCRIPT}`);
  }
  if (resolveRenderVersion(opts?.renderVersion) >= 14 && css.length) css.push(`/* block defaults */\n${BLOCK_DEFAULTS_V14_CSS}`);
  if (resolveRenderVersion(opts?.renderVersion) >= SPACING_DEFAULTS_RENDER_VERSION && css.length) css.push(`/* block defaults v36 */\n${BLOCK_DEFAULTS_V36_CSS}`);
  // From render version 14 platform block CSS is one layer; an author's
  // per-block CSS stays unlayered and overrides it like site CSS does.
  if (usesCascadeLayers(opts?.renderVersion) && css.length) css.splice(0, css.length, platformLayer('blocks', css.join('\n\n'), opts?.renderVersion));
  // Render version 16: authored spacing and image widths apply from the instance layer instead of inline styles.
  if (resolveRenderVersion(opts?.renderVersion) >= DATA_ATTRIBUTE_RENDER_VERSION && css.length) css.push(platformLayer('instance', used.includes('core/image') ? `${INSTANCE_RUNTIME_CSS_V16}\n${IMAGE_INSTANCE_CSS_V16}` : INSTANCE_RUNTIME_CSS_V16, opts?.renderVersion));
  const sharedParts = css.length;
  for (const block of collectInstanceStyles(styledBlocks)) {
    css.push(`/* instance ${sanitizeCssId(block.id)} */\n${styleElementText(block.style_overrides!.custom_css!)}`);
  }

  // Per-INSTANCE scripts, for block types that declare code fields
  // (BlockType.script_fields — core/embed is the first). These can't ride
  // in the block markup: everything the renderer emits into the body runs
  // through the customer-HTML sanitizer, which strips <script>. Joining the
  // same bundle as per-type scripts puts them outside the sanitized body,
  // exactly where BlockType.script already lives.
  //
  // `includeScripts: false` drops ALL JS from the bundle — both per-type and
  // per-instance. The portal's preview uses it when the viewer isn't a member
  // of the org that owns the site, because preview HTML renders on the
  // portal's own origin next to the session cookie. See render-preview.ts.
  if (opts?.includeScripts !== false) {
    for (const { block, code } of collectInstanceScripts(blocks, registry)) {
      const bid = sanitizeCssId(block.id);
      const bt = getRegistryEntry(registry, block.type);
      // A consent-gated embed's code waits for the consent runtime (consent-embed.ts).
      js.push(bt?.id === 'core/embed' && isConsentGatedEmbed('core/embed', block.data) ? consentEmbedScript(bid, neutraliseScriptClose(code)) : instanceScriptIife(bid, code));
    }
  } else {
    js.length = 0;
  }

  return { css: css.join('\n\n'), js: js.join('\n\n'), used_ids: used, shared_css: css.slice(0, sharedParts).join('\n\n'), instance_css: css.slice(sharedParts).join('\n\n') };
}

function collectInstanceStyles(blocks: Block[], out: Block[] = []): Block[] {
  for (const block of blocks) {
    if (typeof block.style_overrides?.custom_css === 'string' && block.style_overrides.custom_css.trim()) {
      out.push(block);
    }
    if (block.children) collectInstanceStyles(block.children, out);
    if (block.slots) for (const slot of block.slots) collectInstanceStyles(slot, out);
  }
  return out;
}

/**
 * Walk the tree for blocks whose type declares `script_fields`, yielding each
 * non-empty code value in document order. Deliberately NOT sorted by id like
 * the per-type pass: instance scripts may depend on DOM order, and document
 * order is the only ordering an author can reason about.
 */
function collectInstanceScripts(
  blocks: Block[],
  registry: RenderBlocksOptions['registry'],
  out: Array<{ block: Block; code: string }> = [],
): Array<{ block: Block; code: string }> {
  for (const b of blocks) {
    const bt = getRegistryEntry(registry, b.type);
    for (const field of bt?.script_fields ?? []) {
      const code = b.data?.[field];
      if (typeof code === 'string' && code.trim()) out.push({ block: b, code });
    }
    if (b.children) collectInstanceScripts(b.children, registry, out);
    if (b.slots) for (const slot of b.slots) collectInstanceScripts(slot, registry, out);
  }
  return out;
}

function neutraliseScriptClose(code: string): string {
  return code.replace(/<\/script/gi, '<\\/script');
}

/** True when the tree holds a core/embed that waits for cookie consent. */
function usesEmbedFallback(blocks: Block[]): boolean {
  return blocks.some(block => (block.type === 'core/embed' && hasEmbedFallback(block.data?.fallback))
    || (block.children ? usesEmbedFallback(block.children) : false)
    || (block.slots ?? []).some(slot => usesEmbedFallback(slot)));
}

function usesConsentGatedEmbed(blocks: Block[]): boolean {
  return blocks.some(block => isConsentGatedEmbed(block.type, block.data)
    || (block.children ? usesConsentGatedEmbed(block.children) : false)
    || (block.slots ?? []).some(slot => usesConsentGatedEmbed(slot)));
}

/**
 * Wrap one instance's code so it runs scoped to its own element.
 *
 * The author's contract: `el` is the block's root element, already in the
 * document. No return value, no registration call — unlike BlockType.script
 * (which registers a per-type initializer and runs once per instance), this
 * IS the instance, so there's nothing to key it by.
 *
 * `</script` inside the code would close the wrapping tag early and drop the
 * rest of the bundle into the document as markup, so it's neutralised the
 * same way SEOHead escapes JSON-LD.
 */
function instanceScriptIife(bid: string, code: string): string {
  const safe = neutraliseScriptClose(code);
  return `/* instance ${bid} */\n(function(){var el=document.querySelector('[data-bid="${bid}"]');if(!el)return;\n${safe}\n})();`;
}

/**
 * Deterministic non-cryptographic hash for asset filenames. Same input →
 * same output across processes (Node + browser). 8 hex chars is enough for
 * collision-free per-site bundles — sites won't have 65k blocks.
 *
 * Uses the FNV-1a 32-bit variant. Crypto-grade hashing is overkill for a
 * filename hint; the file's integrity is implicit in being served from your
 * own CDN.
 */
export function fnv1aHex(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    // Math.imul keeps the multiplication in 32-bit signed; >>>0 forces unsigned.
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** A list's `filter_values` from render version 36: nonempty strings, or none. */
export function listFilterValues(data: Record<string, unknown>, renderVersion: number | undefined): string[] | undefined {
  if (resolveRenderVersion(renderVersion) < LIST_FILTER_VALUES_RENDER_VERSION || !Array.isArray(data.filter_values)) return undefined;
  const values = data.filter_values.filter((value): value is string => typeof value === 'string' && value !== '');
  return values.length ? values : undefined;
}

/** A collection listing with `paginate` set — what archive route
 *  generation needs from a page's block tree. */
export interface PaginatedListing {
  content_type: string;
  /** Render version 37: every content type the list shows, when it shows several. */
  content_types?: string[];
  per_page: number;
  sort_by?: string;
  sort_order?: 'asc' | 'desc';
  filter_field?: string;
  filter_value?: string;
  filter_values?: string[];
}

/**
 * What route planning knows of the render context a Page renders with, for
 * lists inside composed block types (render version 37): the Page's values
 * (`page`) and the site (`site`), which a block instance's bindings and a
 * core/show_if condition may read, and the records lists read (`pageSource`),
 * for derived values of the instance's page links.
 */
export interface PaginatedListingPlan {
  context?: RenderContext;
  pageSource?: RenderBlocksOptions['pageSource'];
}

/**
 * Find the first paginating collection listing in a block tree (repeater
 * or any alias that expands to one — expand_to defaults are merged under
 * the authored data, mirroring render-time alias expansion). The SSG uses
 * this to decide which /page/N/ routes a page needs; one paginated listing
 * per page is the supported shape (the first found wins, matching what the
 * renderer's pager links assume).
 *
 * From render version 37 a list inside a composed block type counts too,
 * when the tree has none outside one: planned as the instance renders it,
 * with its props substituted for `{{props.…}}` and each core/show_if inside
 * the composition evaluated (a hidden list plans no pages), with the
 * renderer's nesting limit and loop check. `plan` gives what those read.
 * A list placed in the tree itself still wins, so earlier plans keep their
 * pages, and every site on render version 36 or earlier is planned as before.
 */
export function findPaginatedListing(
  blocks: Block[],
  registry: RenderBlocksOptions['registry'],
  renderVersion?: number,
  plan?: PaginatedListingPlan,
): PaginatedListing | null {
  const direct = findDirectPaginatedListing(blocks, registry, renderVersion);
  if (direct || resolveRenderVersion(renderVersion) < COMPOSED_LIST_PAGES_RENDER_VERSION) return direct;
  return findComposedPaginatedListing(blocks, { registry, renderVersion, context: plan?.context, pageSource: plan?.pageSource }, false);
}

/** A list's pagination for route planning, from its (expanded) data; null when it does not paginate Pages. */
function paginatedListingFrom(data: Record<string, unknown>, renderVersion: number | undefined): PaginatedListing | null {
  if (data.source_type !== 'pages' || typeof data.paginate !== 'number' || !(data.paginate > 0) || !data.content_type) return null;
  const types = listedContentTypes(data, renderVersion);
  return {
    content_type: String(data.content_type),
    ...(types.length > 1 ? { content_types: types } : {}),
    per_page: Math.floor(data.paginate),
    sort_by: typeof data.sort_by === 'string' ? data.sort_by : undefined,
    sort_order: data.sort_order === 'asc' || data.sort_order === 'desc' ? data.sort_order : undefined,
    filter_field: typeof data.filter_field === 'string' ? data.filter_field : undefined,
    filter_value: typeof data.filter_value === 'string' ? data.filter_value : undefined,
    ...(typeof data.filter_field === 'string' && data.filter_field && listFilterValues(data, renderVersion) ? { filter_values: listFilterValues(data, renderVersion) } : {}),
  };
}

/** A paginated list placed in the tree itself, as authored (every render version). */
function findDirectPaginatedListing(
  blocks: Block[],
  registry: RenderBlocksOptions['registry'],
  renderVersion?: number,
): PaginatedListing | null {
  for (const b of blocks) {
    const bt = getRegistryEntry(registry, b.type);
    let data: Record<string, unknown> | null = null;
    if (b.type === 'core/repeater') data = b.data ?? {};
    else if (bt?.expand_to?.target === 'core/repeater') {
      data = { ...bt.expand_to.defaults, ...(b.data ?? {}) };
    }
    const listing = data ? paginatedListingFrom(data, renderVersion) : null;
    if (listing) return listing;
    const nested =
      (b.children && findDirectPaginatedListing(b.children, registry, renderVersion)) ||
      (b.slots ?? []).map((s) => findDirectPaginatedListing(s, registry, renderVersion)).find(Boolean);
    if (nested) return nested;
  }
  return null;
}

/**
 * Render version 37: the first paginated list inside a composed block type,
 * found as renderBlock renders the tree. Outside a composition the tree is
 * searched as authored (as findDirectPaginatedListing does); inside one
 * (`inside`) each block gets its route overrides, a list's settings are
 * compiled and bound with the instance's props, and a core/show_if whose
 * condition fails hides what it holds.
 */
function findComposedPaginatedListing(blocks: Block[], options: RenderBlocksOptions, inside: boolean): PaginatedListing | null {
  for (const authored of blocks) {
    if (!authored || typeof authored !== 'object') continue;
    const block = inside ? applyRouteOverrides(authored, options.context?.route) : authored;
    const expanded = expandBlockAlias(block, options.registry);
    let found: PaginatedListing | null = null;
    if (expanded && isComposedBlockType(expanded.blockType)) {
      const instance = composedInstance(expanded.block, expanded.blockType, options);
      found = instance ? findComposedPaginatedListing(instance.blocks, instance.options, true) : null;
    } else if (inside && expanded?.blockType.container === 'conditional') {
      if (!conditionShows(expanded.block, expanded.blockType, options)) continue;
      found = expanded.block.children ? findComposedPaginatedListing(expanded.block.children, options, true) : null;
    } else {
      if (inside && expanded?.block.type === 'core/repeater') {
        const compiled = compileResponsiveData(expanded.block, expanded.blockType, options.renderVersion);
        resolveFieldBindings(expanded.blockType, compiled.flatData, options);
        found = paginatedListingFrom(compiled.flatData, options.renderVersion);
      }
      const container = inside && expanded ? expanded.block : block;
      found ??= (container.children && findComposedPaginatedListing(container.children, options, inside))
        || (container.slots ?? []).map(slot => findComposedPaginatedListing(slot, options, inside)).find(Boolean)
        || null;
    }
    if (found) return found;
  }
  return null;
}

/** A list that generates category pages (render version 37): what route planning needs from a page's block tree. */
export interface CategoryListing {
  block_id: string;
  settings: CategoryListSettings;
  /** The list's `paginate`; 0 for one page per category. */
  per_page: number;
  /** The query the list renders, without its limit (every record counts towards the categories). */
  query: Parameters<NonNullable<RenderBlocksOptions['pageSource']>>[0];
}

/**
 * Find the first list of Pages with category pages in a block tree (repeater
 * or an alias, expand_to defaults under the authored data), as
 * findPaginatedListing does. `pageId` is the page the tree renders on, for
 * `exclude_current`. The SSG plans the category routes from it and tells the
 * renderer which list links to them (RenderContext.category).
 */
export function findCategoryListing(
  blocks: Block[],
  registry: RenderBlocksOptions['registry'],
  renderVersion?: number,
  pageId?: string,
  /** The site's taxonomies: a list over a field linked to one plans its terms' archive pages. */
  taxonomies?: TaxonomyIndex,
): CategoryListing | null {
  if (resolveRenderVersion(renderVersion) < CATEGORY_PAGES_RENDER_VERSION) return null;
  for (const b of blocks) {
    const bt = getRegistryEntry(registry, b.type);
    let data: Record<string, unknown> | null = null;
    if (b.type === 'core/repeater') data = b.data ?? {};
    else if (bt?.expand_to?.target === 'core/repeater') data = { ...bt.expand_to.defaults, ...(b.data ?? {}) };
    const settings = data && b.id ? categoryListSettings(data, renderVersion, taxonomies) : null;
    if (data && settings) {
      const filterField = typeof data.filter_field === 'string' && data.filter_field ? data.filter_field : undefined;
      const filterValues = filterField ? listFilterValues(data, renderVersion) : undefined;
      const types = listedContentTypes(data, renderVersion);
      return {
        block_id: b.id,
        settings,
        per_page: typeof data.paginate === 'number' && data.paginate > 0 ? Math.floor(data.paginate) : 0,
        query: {
          content_type: String(data.content_type),
          ...(types.length > 1 ? { content_types: types } : {}),
          ids: Array.isArray(data.page_ids) && data.page_ids.length ? refIds(data.page_ids) : undefined,
          exclude_id: data.exclude_current === true && pageId ? pageId : undefined,
          sort_by: typeof data.sort_by === 'string' ? data.sort_by : undefined,
          sort_order: data.sort_order === 'asc' || data.sort_order === 'desc' ? data.sort_order : undefined,
          filter_field: filterField,
          filter_value: typeof data.filter_value === 'string' ? data.filter_value : undefined,
          ...(filterValues ? { filter_values: filterValues, ...(data.order_by_filter_values === true ? { order_by_filter_values: true } : {}) } : {}),
          pinned_ids: Array.isArray(data.pinned_ids) ? (data.pinned_ids as string[]) : undefined,
        },
      };
    }
    const nested =
      (b.children && findCategoryListing(b.children, registry, renderVersion, pageId, taxonomies)) ||
      (b.slots ?? []).map((s) => findCategoryListing(s, registry, renderVersion, pageId, taxonomies)).find(Boolean);
    if (nested) return nested;
  }
  return null;
}

/**
 * Media query for core/image's mobile image. Unset keeps the original
 * `(max-width: 640px)`. An exact `mobile_src_below_px` wins; otherwise a
 * breakpoint name in `mobile_src_below` switches below that breakpoint's
 * width from the block's or site's responsive widths.
 */
/** Rendered maximum width of the featured image per `width` (rem at 16px). */
const FEATURED_IMAGE_MAX_PX: Record<string, number> = { narrow: 512, normal: 768, wide: 1024 };

/**
 * Template values of template/page_featured_image: the alt text, the image's
 * attributes and an optional mobile <picture>. With none of its newer settings
 * in use, the output is the markup the block rendered before they existed.
 */
function featuredImageMarkup(block: Block, d: Record<string, unknown>, imageField: string, options: RenderBlocksOptions): Record<string, string> {
  const page = options.context?.page as Record<string, unknown> | undefined;
  const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
  const title = String(page?.title ?? '');
  const altField = text(d.alt_field);
  const alt = altField
    ? text(page?.[altField]) || title
    : resolveRenderVersion(options.renderVersion) >= FEATURED_IMAGE_ALT_RENDER_VERSION ? text(page?.[`${imageField}_alt`]) || title : title;

  // The image never renders wider than its width setting, so its sizes say so
  // (a column around it would otherwise suggest a larger image).
  const maxPx = FEATURED_IMAGE_MAX_PX[String(d.width)];
  const sizes = maxPx ? ` sizes="(max-width: ${maxPx}px) 100vw, ${maxPx}px"` : '';

  // A ratio per screen width, or one the block CSS has no rule for, is set on
  // the image: the mobile value inline, larger widths through --featured-aspect.
  const style: string[] = [];
  const authoredAspect = block.data?.aspect_ratio;
  if (isResponsiveValue(authoredAspect) || authoredAspect === '21:9') {
    if (typeof d.aspect_ratio !== 'string' || !(d.aspect_ratio in FEATURED_IMAGE_ASPECTS)) d.aspect_ratio = 'auto';
    style.push(`aspect-ratio:var(--featured-aspect,${FEATURED_IMAGE_ASPECTS[d.aspect_ratio as string]})`);
  }
  // The mobile value inline, larger widths through --max_height_px (a plain number).
  const maxHeight = Number(d.max_height_px);
  if (block.data?.max_height_px != null && block.data.max_height_px !== '' && Number.isFinite(maxHeight) && maxHeight > 0) {
    style.push(`max-height:calc(var(--max_height_px,${Math.min(2400, Math.max(80, Math.round(maxHeight)))}) * 1px)`);
  }
  const styleAttr = style.length ? ` style="${style.join(';')}"` : '';

  const loading = d.loading === 'eager' ? ' loading="eager" fetchpriority="high"' : ' loading="lazy"';
  const mobile = text(d.mobile_field) ? text(page?.[text(d.mobile_field)]) : '';
  return {
    selected_page_image_alt: alt,
    featured_image_attrs: `${sizes}${styleAttr}${loading}`,
    // The marker lets the SEO transform add AVIF/WebP sources for both images.
    featured_picture_open: mobile ? `<picture data-tr-art-direction><source media="${mobileImageMedia(block.data, options)}" srcset="${escapeHtml(mobile)}" />` : '',
    featured_picture_close: mobile ? '</picture>' : '',
  };
}

function mobileImageMedia(data: Record<string, unknown> | undefined, options: RenderBlocksOptions): string {
  const px = Number(data?.mobile_src_below_px);
  if (data?.mobile_src_below_px != null && data.mobile_src_below_px !== '' && Number.isInteger(px) && px >= 320 && px <= 2560) return `(width < ${px}px)`;
  const below = data?.mobile_src_below;
  if (typeof below === 'string' && (BREAKPOINTS_ABOVE_MOBILE as readonly string[]).includes(below)) {
    const widths = resolveBreakpointWidths(data?.responsive_breakpoints ?? options.context?.site?.responsive_breakpoints);
    return `(width < ${widths[below as keyof typeof widths]}px)`;
  }
  return '(max-width: 640px)';
}

function applyVisibility(html: string, block: Block, options: RenderBlocksOptions): string {
  const hidden = block.hidden_on?.filter(bp => BREAKPOINT_ORDER.includes(bp));
  if (!hidden?.length) return html;
  const configured = block.data?.responsive_breakpoints ?? options.context?.site?.responsive_breakpoints;
  if (!configured) return injectAttrsIntoFirstTag(html, Object.fromEntries(hidden.map(bp => [`data-hidden-${bp}`, ''])));
  const widths = resolveBreakpointWidths(configured);
  const bid = sanitizeCssId(block.id);
  const css = hidden.map(bp => {
    const next = BREAKPOINT_ORDER[BREAKPOINT_ORDER.indexOf(bp) + 1];
    const upper = next ? ` and (width < ${widths[next]}px)` : '';
    return `@media (min-width: ${widths[bp]}px)${upper} { [data-bid="${bid}"] { display:none !important; } }`;
  }).join('');
  // Render version 16 keeps the rule in the instance layer, where its !important still wins over site CSS.
  const layered = resolveRenderVersion(options.renderVersion) >= DATA_ATTRIBUTE_RENDER_VERSION ? platformLayer('instance', css, options.renderVersion) : css;
  return injectAttrsIntoFirstTag(html, { 'data-bid': bid }) + `<style data-bid="${bid}">${layered}</style>`;
}
