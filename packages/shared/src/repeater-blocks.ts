import { pixels } from './presentation-fields.js';
// `core/repeater` and its alias blocks. Together they replace the
// "specialised widget per layout × per item-shape" model with a single
// primitive that takes a source (static items or a collection query), an
// item block type, and a layout. Gallery / logo cloud / testimonial
// carousel / pricing table / collection list / feature grid all collapse
// into thin alias blocks that expand to `core/repeater` at render time
// with curated defaults — see `BlockType.expand_to`.

import type { BlockType, FieldDefinition } from './types.js';
import { blockOutputForVersion, CATEGORY_PAGES_RENDER_VERSION, MULTI_TYPE_LIST_RENDER_VERSION, EMPTY_BLOCKS_HIDDEN_RENDER_VERSION, LIST_FILTER_VALUES_RENDER_VERSION, LIST_MIN_ITEM_WIDTH_RENDER_VERSION, LOGO_CLOUD_SOURCES_RENDER_VERSION, MOBILE_DIVIDERS_RENDER_VERSION, READABLE_TEXT_RENDER_VERSION } from './render-version.js';
import { LIST_LIVE_FIELD } from './live-list.js';
import { LIST_DATE_FIELDS, LIST_FILTER_FIELDS } from './list-view.js';
import { CAROUSEL_RUNTIME, CAROUSEL_RUNTIME_V14 } from './block-media.js';
import { IMAGE_SHAPE_FIELD } from './image-shape.js';

/** Render version from which a list's empty-state message can be aligned. */
export const EMPTY_STATE_ALIGN_RENDER_VERSION = 23;
const EMPTY_STATE_ALIGN_FIELD: FieldDefinition = { name: 'empty_state_align', type: 'select', label: 'Empty-state alignment', options: ['left', 'center', 'right'], option_labels: ['Left', 'Centre', 'Right'], default: 'left', min_render_version: EMPTY_STATE_ALIGN_RENDER_VERSION };
const REPEATER_EMPTY_ALIGN_CSS = `[data-block="repeater"] > .tr-repeater-empty { grid-column:1 / -1; flex-basis:100%; }
.tr-repeater-empty--center { text-align:center; }
.tr-repeater-empty--right { text-align:right; }`;

/** Render version 39: the line between plain cards with images that are stacked on a phone (block-defaults.ts). */
const MOBILE_DIVIDERS_FIELD: FieldDefinition = { name: 'mobile_dividers', type: 'select', label: 'Between cards on a phone', options: ['line', 'none'], option_labels: ['A thin line', 'Only space'], default: 'line', min_render_version: MOBILE_DIVIDERS_RENDER_VERSION,
  help: 'A grid or list of plain Post cards with images has a thin line between the cards on a phone, so it is clear which text an image belongs to. Cards with a panel, border or shadow never have it.' };

const ISO_EPOCH = '1970-01-01T00:00:00Z';

// ─── The primitive ──────────────────────────────────────────────────────

/** Render version 36: a list of Pages shows any of several values of its filter field, optionally in that order. */
const LIST_FILTER_VALUES_FIELDS: FieldDefinition[] = [
  { name: 'filter_values', type: 'list_simple', label: 'Filter values (any of)', min_render_version: LIST_FILTER_VALUES_RENDER_VERSION,
    help: 'Pages whose filter field has any of these values. Replaces the single filter value.' },
  { name: 'order_by_filter_values', type: 'boolean', label: 'Order by the filter values', min_render_version: LIST_FILTER_VALUES_RENDER_VERSION,
    help: 'Pages with the first value come first, then the second, and so on; the sort orders Pages within a value. Pinned Pages still come first.' },
];

/**
 * Render version 37: a list of Pages shows the Pages of several content types
 * together, merged, sorted and paginated as one list (page-source.ts).
 */
const LIST_CONTENT_TYPES_FIELD: FieldDefinition = { name: 'content_types', type: 'list_simple', label: 'Also list these content types', min_render_version: MULTI_TYPE_LIST_RENDER_VERSION,
  help: 'Content types whose Pages this list shows too, merged with the content type above and sorted and paginated together (newest first by publication date unless they share a default sort or a sort field is set). Items show the fields they share, such as title, address, date, excerpt and image; {{item.content_type_label}} names each item\'s type.' };
/** Render version 37: in a list over several content types, post cards name their item's content type. */
const LIST_SHOW_CONTENT_TYPE_FIELD: FieldDefinition = { name: 'show_content_type', type: 'boolean', label: 'Show each item\'s content type', default: true, min_render_version: MULTI_TYPE_LIST_RENDER_VERSION,
  help: 'In a list over several content types, each post card shows its content type\'s name (such as Video or Article) before the date. Other item blocks can show it with {{item.content_type_label}}.' };

/**
 * Render version 37: a list of Pages gives each value of one field a page of
 * its own and links to them (category-pages.ts, docs/plans/category-pages.md).
 */
const LIST_CATEGORY_FIELDS: FieldDefinition[] = [
  { name: 'category_field', type: 'text', label: 'Category pages for field', min_render_version: CATEGORY_PAGES_RENDER_VERSION,
    help: 'Each value of this field gets a page of its own, at the list page\'s address followed by the field and the value (/news/topic/events/), with only the Pages that have it, paginated like the list. The list links to them. Use a reference, choice or text field of the content type; a reference uses the referenced Page\'s slug and title. A field linked to a site taxonomy gives each of its terms an archive page at the taxonomy\'s address instead, listing the Pages of every listed content type that links the taxonomy.' },
  { name: 'category_path', type: 'text', label: 'Address segment of the category pages', min_render_version: CATEGORY_PAGES_RENDER_VERSION,
    help: 'The part of the address between the list page and the value. Empty: the field name (topic, service-area).' },
  { name: 'category_label', type: 'text', label: 'Label of the category links', min_render_version: CATEGORY_PAGES_RENDER_VERSION,
    help: 'Shown before the links and read out as their name. Empty: the label of a visitor filter on the same field, else none.' },
];

/**
 * Render version 36: a logo cloud lists logos entered here or the Pages of a
 * content type (logo, name and link fields), links them or not, and shows
 * them as they are or on equal white tiles. Read by the renderer for any list
 * of core/logo_item (logoListItems in render-blocks.ts).
 */
const LOGO_CLOUD_V36_FIELDS: FieldDefinition[] = ([
  { name: 'source_type', type: 'select', label: 'Logos from', options: ['static', 'pages'], option_labels: ['Logos entered here', 'Pages of a content type'], default: 'static',
    help: 'Pages of a content type: each Page with a logo shows its logo, named by its name field and linked to its link field.' },
  { name: 'content_type', type: 'content_type_ref', label: 'Content type' },
  { name: 'logo_field', type: 'text', label: 'Logo field', default: 'logo', help: 'The image field that holds the logo. Pages without a logo are left out.' },
  { name: 'name_field', type: 'text', label: 'Name field', default: 'title', help: 'The field that names the logo; it becomes the alt text.' },
  { name: 'url_field', type: 'text', label: 'Link field', help: 'The field that holds the address the logo links to, or url for the Page itself. Empty: no link.' },
  { name: 'filter_field', type: 'text', label: 'Filter on field' },
  { name: 'filter_value', type: 'text', label: 'Filter value', help: 'May be a binding such as {{page.id}}.' },
  ...LIST_FILTER_VALUES_FIELDS,
  { name: 'sort_by', type: 'text', label: 'Sort by field' },
  { name: 'sort_order', type: 'select', label: 'Sort order', options: ['asc', 'desc'], default: 'asc' },
  { name: 'limit', type: 'number', label: 'Max logos', min: 1, help: 'Logos of Pages shown at most; 12 when empty, as in other lists of Pages. Pages without a logo do not count.' },
  { name: 'link_logos', type: 'boolean', label: 'Link the logos', default: true, help: 'Off: the logos show without links, also when a link is set.' },
  { name: 'link_rel', type: 'select', label: 'Link relationship', options: ['follow', 'nofollow', 'sponsored'], option_labels: ['Follow', 'Nofollow', 'Sponsored'], default: 'follow' },
  { name: 'new_tab', type: 'boolean', label: 'Open links in a new tab', default: false },
  { name: 'display', type: 'select', label: 'Display', options: ['logos', 'tiles'], option_labels: ['Logos as they are', 'Equal white tiles'], default: 'logos',
    help: 'Equal white tiles: every logo sits centred on a white tile of the same size, whole and in its own colours.' },
] as FieldDefinition[]).map(field => ({ ...field, min_render_version: LOGO_CLOUD_SOURCES_RENDER_VERSION }));

/**
 * `core/repeater` — generic looping container. Power users (and the AI
 * when prompted explicitly) build novel patterns with this directly.
 * Everyday composition uses the alias blocks below.
 */
const repeater: BlockType = {
  id: 'core/repeater',
  name: 'repeater',
  label: 'Repeater',
  icon: 'list-tree',
  category: 'layout',
  container: 'repeater',
  // The carousel controls after the track (render version 7), anchored at
  // the root so a carousel nested in an item keeps its own. The aliases
  // (core/gallery, core/testimonials …) render as this block and share them.
  parts: [
    { name: 'carousel_controls', label: 'Carousel controls', selector: '> .tr-carousel-controls', target: 'container', decorative: true, min_render_version: 7 },
    { name: 'carousel_button', label: 'Carousel arrow and pause buttons', selector: '> .tr-carousel-controls > .tr-carousel-button', target: 'button', min_render_version: 7 },
    { name: 'carousel_dot', label: 'Carousel dots', selector: '> .tr-carousel-controls > .tr-carousel-dots > .tr-carousel-dot', target: 'button', decorative: true, min_render_version: 7 },
  ],
  schema: [
    // SOURCE
    { name: 'source_type', type: 'select', label: 'Source',
      options: ['static', 'pages', 'related', 'backlinks', 'children_blocks', 'derived'],
      option_labels: ['Items entered here', 'Pages', 'Related pages', 'Pages that link here', 'Blocks inside', 'Derived source'], default: 'static' },
    { name: 'derived_source', type: 'text', label: 'Derived source id (e.g. directory.profiles)' },
    { name: 'items', type: 'array', label: 'Items',
      // The item-shape is dynamic — the editor mirrors the item_block's
      // schema for each row in the array. The renderer just walks the
      // array of objects without caring about the shape.
      fields: [] },
    { name: 'content_type', type: 'content_type_ref', label: 'Content type (empty = all types)' },
    LIST_CONTENT_TYPES_FIELD,
    LIST_SHOW_CONTENT_TYPE_FIELD,
    { name: 'field', type: 'text', label: 'Related Page reference field' },
    { name: 'page_ids', type: 'page_ref_list', label: 'Selected Pages (optional, in order)' },
    { name: 'exclude_current', type: 'boolean', label: 'Exclude current Page', default: false },
    { name: 'limit', type: 'number', label: 'Max items', default: 12 },
    // Archive pagination (collection sources only): items per page. The
    // build generates /page/2/, /page/3/… routes for the page holding this
    // listing and the repeater renders the slice + a pager. Supersedes
    // `limit`. One paginated listing per page (the first found drives the
    // routes).
    { name: 'paginate', type: 'number', label: 'Items per page (archive)', min: 1 },
    // Each page link and the current page, styled like a button; the current
    // page is `&[aria-current="page"]` in the style's advanced CSS.
    { name: 'pager_link_style_id', type: 'style', label: 'Page link style (archive)', style_target: 'button' },
    { name: 'sort_by', type: 'text', label: 'Sort field (empty = content type default)', default: '' },
    { name: 'sort_order', type: 'select', label: 'Sort direction', options: ['', 'asc', 'desc'], default: '' },
    { name: 'filter_field', type: 'text', label: 'Filter on field' },
    { name: 'filter_value', type: 'text', label: 'Filter value' },
    ...LIST_FILTER_VALUES_FIELDS,
    ...LIST_CATEGORY_FIELDS,
    { name: 'pinned_ids', type: 'list_simple', label: 'Pinned item ids' },
    { name: 'group_by', type: 'text', label: 'Group by field' },
    { name: 'group_sort_order', type: 'select', label: 'Group order', options: ['asc', 'desc'], default: 'asc', help: 'Alphabetical, or from render version 36 the order of the choices when grouping a list of Pages by a choice field. Descending reverses it.' },
    { name: 'group_heading_level', type: 'select', label: 'Group heading level', options: ['h2', 'h3', 'h4'], default: 'h2' },
    { name: 'group_title_style_id', type: 'style', label: 'Group title style', style_target: 'heading' },
    { name: 'ungrouped_label', type: 'text', label: 'Ungrouped label', default: 'Other' },

    // ITEM BLOCK
    { name: 'item_block', type: 'block_type_ref', label: 'Item block', required: true },
    { name: 'item_overrides', type: 'object', label: 'Item overrides' },

    // LAYOUT
    { name: 'layout', type: 'select', label: 'Layout',
      options: ['grid', 'masonry', 'list', 'carousel', 'justified', 'stack'], default: 'grid' },
    { name: 'cols', type: 'number', label: 'Columns', default: 3, min: 1, max: 6, responsive: true },
    pixels('gap_px', 'Gap (px)', 0, 240),
    { name: 'mobile_cols', type: 'number', label: 'Mobile columns (below 768px)', min: 1, max: 6 },
    MOBILE_DIVIDERS_FIELD,
    { name: 'gap', type: 'select', label: 'Gap', options: ['auto', 'none', 'xs', 'sm', 'md', 'lg', 'xl'], default: 'auto', responsive: true },
    { name: 'align', type: 'select', label: 'Item alignment', options: ['start', 'center', 'end', 'stretch'], default: 'stretch', responsive: true },
    // Render version 16. Unset keeps the version 16 default: logos centre a
    // short last row, other grids start it at the left.
    { name: 'last_row', type: 'select', label: 'Last row alignment', options: ['start', 'center'], min_render_version: 16 },
    { ...pixels('logo_height_px', 'Logo height (px)', 16, 240), min_render_version: 16 },
    { ...pixels('min_item_width_px', 'Minimum item width (px)', 40, 960), min_render_version: LIST_MIN_ITEM_WIDTH_RENDER_VERSION, help: 'In a grid, each item is at least this wide, so a narrow screen or column shows fewer columns. Empty keeps the default for the item block.' },
    // Render version 31: every item's picture cropped to one shape (image-shape.ts).
    IMAGE_SHAPE_FIELD,

    // CAROUSEL OPTIONS
    { name: 'autoplay', type: 'boolean', label: 'Autoplay (carousel)' },
    { name: 'show_arrows', type: 'boolean', label: 'Show arrows (carousel)', default: true },
    { name: 'show_dots', type: 'boolean', label: 'Show dots (carousel)', default: true },

    // CHROME
    { name: 'show_pagination', type: 'boolean', label: 'Show pagination' },
    { name: 'empty_state', type: 'richtext', label: 'Empty-state message' },
    EMPTY_STATE_ALIGN_FIELD,
    ...LIST_FILTER_FIELDS,
    ...LIST_DATE_FIELDS,
    LIST_LIVE_FIELD,
  ],
  // The renderer special-cases `container: 'repeater'` and wraps the
  // items in a div with data-block="repeater". The template here is a
  // fallback — not normally used — surfaced if someone wires the block
  // without a proper repeater handler.
  template: `<div data-block="repeater" data-layout="{{layout}}"><!-- repeater items render here --></div>`,
  styles: `
[data-block="repeater"] { --rep-gap: var(--grid-gap, 1rem); }
[data-block="repeater"][style*="--gap:none"] { --rep-gap: 0px; }
[data-block="repeater"][style*="--gap:xs"]   { --rep-gap: 0.25rem; }
[data-block="repeater"][style*="--gap:sm"]   { --rep-gap: 0.5rem; }
[data-block="repeater"][style*="--gap:md"]   { --rep-gap: 1rem; }
[data-block="repeater"][style*="--gap:lg"]   { --rep-gap: 2rem; }
[data-block="repeater"][style*="--gap:xl"]   { --rep-gap: 3rem; }

[data-block="repeater"][data-layout="grid"] {
  /* Read --cols directly so the responsive @media compiler's per-breakpoint
     --cols overrides take effect. (The old [style*="--cols:N"] overrides were
     redundant with this rule AND shadowed the responsive values via higher
     specificity — an attribute-substring match can't see a computed var.) */
  display: grid; grid-template-columns: repeat(var(--cols, 3), minmax(0, 1fr));
  gap: var(--gap_px, var(--rep-gap)); align-items: var(--align, stretch);
}

[data-block="repeater"][data-layout="justified"] {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
  gap: var(--gap_px, var(--rep-gap)); align-items: var(--align, stretch);
}

[data-block="repeater"][data-layout="list"] {
  display: flex; flex-direction: column; gap: var(--gap_px, var(--rep-gap));
}

[data-block="repeater"][data-layout="stack"] {
  display: flex; flex-wrap: wrap; gap: var(--gap_px, var(--rep-gap)); align-items: var(--align, center);
}

[data-block="repeater"][data-layout="masonry"] {
  column-count: var(--cols, 3); column-gap: var(--gap_px, var(--rep-gap));
}
[data-block="repeater"][data-layout="masonry"] > * { break-inside: avoid; margin-bottom: var(--gap_px, var(--rep-gap)); }

[data-block="repeater"][data-layout="carousel"] {
  display: flex; overflow-x: auto; scroll-snap-type: x mandatory; gap: var(--gap_px, var(--rep-gap));
  scrollbar-width: thin;
}
[data-block="repeater"][data-layout="carousel"] > * { flex: 0 0 calc((100% - (var(--cols, 3) - 1) * var(--gap_px, var(--rep-gap))) / var(--cols, 3)); scroll-snap-align: start; }

.tr-repeater-group + .tr-repeater-group { margin-top: 2rem; }
.tr-repeater-group-title { margin: 0 0 0.75rem; }

@media (max-width: 767px) {
  /* The mobile count is independent of desktop/tablet column defaults. */
  [data-block="repeater"][data-layout="grid"]:not([data-responsive-cols]) { grid-template-columns: repeat(var(--mobile-cols, 1), minmax(0, 1fr)); }
  [data-block="repeater"][data-layout="masonry"]:not([data-responsive-cols]) { column-count: var(--mobile-cols, 1); }
}
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

// ─── Alias blocks ───────────────────────────────────────────────────────
//
// Each alias has a curated schema (only the fields a user actually wants
// to set in editor) plus an `expand_to` that fills in repeater defaults.
// The page tree stays readable (`type: 'core/gallery'`); the renderer
// resolves the alias to the repeater at render time.
//
// IMPORTANT: aliases are stored with their own type id (`core/gallery`)
// but the renderer ignores their schema and template — it follows
// `expand_to.target` and merges defaults. We keep a token template here
// so older renderers (without expand_to support) don't break with empty
// HTML — they just render whatever the alias template says.

/**
 * `core/gallery` — image grid. The most common alias.
 */
const gallery: BlockType = {
  id: 'core/gallery',
  name: 'gallery',
  label: 'Gallery',
  icon: 'images',
  category: 'media',
  container: 'repeater',
  expand_to: {
    target: 'core/repeater',
    defaults: {
      source_type: 'static',
      item_block: 'core/image',
      layout: 'grid',
      cols: 3,
      gap: 'auto',
    },
  },
  // The editor only surfaces these two fields. The rest of the repeater's
  // schema is hidden behind the alias.
  schema: [
    { name: 'items', type: 'array', label: 'Images',
      fields: [
        { name: 'src', type: 'image', label: 'Image' },
        { name: 'alt', type: 'text', label: 'Alt text' },
        { name: 'caption', type: 'text', label: 'Caption' },
        { name: 'link', type: 'url', label: 'Link' },
      ] },
    { name: 'cols', type: 'number', label: 'Columns', default: 3, min: 1, max: 6, responsive: true },
    pixels('gap_px', 'Gap (px)', 0, 240),
    { name: 'mobile_cols', type: 'number', label: 'Mobile columns (below 768px)', min: 1, max: 6 },
    { name: 'layout', type: 'select', label: 'Layout', options: ['grid', 'masonry', 'justified'], default: 'grid' },
    IMAGE_SHAPE_FIELD,
    { name: 'gap', type: 'select', label: 'Gap', options: ['auto', 'none', 'xs', 'sm', 'md', 'lg', 'xl'], default: 'auto', responsive: true },
    { name: 'lightbox', type: 'boolean', label: 'Open images larger on click', default: true, min_render_version: 14, help: 'Images without a link open full size, with previous and next, the arrow keys and swiping.' },
  ],
  origin: 'core',
  created_at: ISO_EPOCH,
};

/**
 * `core/logo_cloud` — "trusted by" logo row / grid.
 */
const logoCloud: BlockType = {
  id: 'core/logo_cloud',
  name: 'logo_cloud',
  label: 'Logo Cloud',
  icon: 'badges',
  category: 'content',
  container: 'repeater',
  expand_to: {
    target: 'core/repeater',
    defaults: {
      source_type: 'static',
      item_block: 'core/logo_item',
      layout: 'grid',
      cols: 6,
      gap: 'lg',
      align: 'center',
    },
  },
  schema: [
    { name: 'items', type: 'array', label: 'Logos',
      fields: [
        { name: 'src', type: 'image', label: 'Logo' },
        { name: 'alt', type: 'text', label: 'Alt text' },
        { name: 'link', type: 'url', label: 'Link' },
        { name: 'grayscale', type: 'boolean', label: 'Greyscale', default: true },
      ] },
    { name: 'cols', type: 'number', label: 'Columns', default: 6, min: 2, max: 8, responsive: true },
    pixels('gap_px', 'Gap (px)', 0, 240),
    { name: 'mobile_cols', type: 'number', label: 'Mobile columns (below 768px)', min: 1, max: 6 },
    { name: 'layout', type: 'select', label: 'Layout', options: ['grid', 'marquee'], option_labels: ['Grid', 'Moving row'], default: 'grid', min_render_version: 14, help: 'A moving row scrolls the logos slowly sideways, pauses on hover, focus and its pause button, and stands still for visitors who prefer reduced motion.' },
    { name: 'last_row', type: 'select', label: 'Last row alignment', options: ['start', 'center'], default: 'center', min_render_version: 16, help: 'Center puts a short last row in the middle, for example one card under a row of three.' },
    { ...pixels('logo_height_px', 'Logo height (px)', 16, 240), min_render_version: 16 },
    { ...pixels('min_item_width_px', 'Minimum item width (px)', 40, 960), min_render_version: LIST_MIN_ITEM_WIDTH_RENDER_VERSION, help: 'In a grid, each item is at least this wide, so a narrow screen or column shows fewer columns. Empty keeps the default for the item block.' },
    ...LOGO_CLOUD_V36_FIELDS,
  ],
  origin: 'core',
  created_at: ISO_EPOCH,
};

/**
 * `core/testimonials` — testimonial carousel (or grid).
 */
const testimonials: BlockType = {
  id: 'core/testimonials',
  name: 'testimonials',
  label: 'Testimonials',
  icon: 'message-circle',
  category: 'content',
  container: 'repeater',
  expand_to: {
    target: 'core/repeater',
    defaults: {
      source_type: 'static',
      item_block: 'core/testimonial',
      layout: 'carousel',
      cols: 3,
      gap: 'lg',
      show_dots: true,
      show_arrows: true,
    },
  },
  schema: [
    { name: 'items', type: 'array', label: 'Testimonials',
      fields: [
        { name: 'quote', type: 'richtext', label: 'Quote' },
        { name: 'name', type: 'text', label: 'Name' },
        { name: 'role', type: 'text', label: 'Role' },
        { name: 'company', type: 'text', label: 'Company' },
        { name: 'avatar', type: 'image', label: 'Avatar' },
        { name: 'rating', type: 'number', label: 'Rating', min: 0, max: 5 },
      ] },
    { name: 'layout', type: 'select', label: 'Layout', options: ['carousel', 'grid'], default: 'carousel' },
    { name: 'cols', type: 'number', label: 'Columns', default: 3, min: 1, max: 4, responsive: true },
    pixels('gap_px', 'Gap (px)', 0, 240),
    { name: 'mobile_cols', type: 'number', label: 'Mobile columns (below 768px)', min: 1, max: 6 },
    { name: 'last_row', type: 'select', label: 'Last row alignment', options: ['start', 'center'], default: 'start', min_render_version: 16, help: 'Center puts a short last row in the middle, for example one card under a row of three.' },
  ],
  origin: 'core',
  created_at: ISO_EPOCH,
};

/**
 * `core/feature_grid` — icon_box grid for "Why us" / features sections.
 */
const featureGrid: BlockType = {
  id: 'core/feature_grid',
  name: 'feature_grid',
  label: 'Feature Grid',
  icon: 'sparkles',
  category: 'content',
  container: 'repeater',
  expand_to: {
    target: 'core/repeater',
    defaults: {
      source_type: 'static',
      item_block: 'core/icon_box',
      layout: 'grid',
      cols: 3,
      gap: 'lg',
    },
  },
  schema: [
    { name: 'items', type: 'array', label: 'Features',
      fields: [
        { name: 'icon', type: 'icon', label: 'Icon' },
        { name: 'heading', type: 'text', label: 'Heading' },
        { name: 'text', type: 'richtext', label: 'Body' },
        { name: 'link', type: 'url', label: 'Link' },
        { name: 'link_label', type: 'text', label: 'Link label', placeholder: 'Learn more' },
      ] },
    { name: 'cols', type: 'number', label: 'Columns', default: 3, min: 1, max: 4, responsive: true },
    pixels('gap_px', 'Gap (px)', 0, 240),
    { name: 'mobile_cols', type: 'number', label: 'Mobile columns (below 768px)', min: 1, max: 6 },
    { name: 'last_row', type: 'select', label: 'Last row alignment', options: ['start', 'center'], default: 'start', min_render_version: 16, help: 'Center puts a short last row in the middle, for example one card under a row of three.' },
  ],
  origin: 'core',
  created_at: ISO_EPOCH,
};

/**
 * `core/pricing_table` — grid of pricing_plan items.
 */
const pricingTable: BlockType = {
  id: 'core/pricing_table',
  name: 'pricing_table',
  label: 'Pricing Table',
  icon: 'table',
  category: 'content',
  container: 'repeater',
  expand_to: {
    target: 'core/repeater',
    defaults: {
      source_type: 'static',
      item_block: 'core/pricing_plan',
      layout: 'grid',
      cols: 3,
      gap: 'auto',
      align: 'stretch',
    },
  },
  schema: [
    { name: 'items', type: 'array', label: 'Plans',
      fields: [
        { name: 'name', type: 'text', label: 'Name' },
        { name: 'price', type: 'text', label: 'Price' },
        { name: 'period', type: 'text', label: 'Period' },
        { name: 'description', type: 'text', label: 'Tagline' },
        { name: 'features', type: 'array', label: 'Features',
          fields: [
            { name: 'text', type: 'text', label: 'Text' },
            { name: 'included', type: 'boolean', label: 'Included', default: true },
          ] },
        { name: 'cta_label', type: 'text', label: 'Button label' },
        { name: 'cta_href', type: 'url', label: 'Button link' },
        { name: 'highlight', type: 'boolean', label: 'Highlight' },
        { name: 'badge', type: 'text', label: 'Badge' },
      ] },
    { name: 'cols', type: 'number', label: 'Columns', default: 3, min: 2, max: 4, responsive: true },
    pixels('gap_px', 'Gap (px)', 0, 240),
    { name: 'mobile_cols', type: 'number', label: 'Mobile columns (below 768px)', min: 1, max: 6 },
    { name: 'last_row', type: 'select', label: 'Last row alignment', options: ['start', 'center'], default: 'start', min_render_version: 16, help: 'Center puts a short last row in the middle, for example one card under a row of three.' },
  ],
  origin: 'core',
  created_at: ISO_EPOCH,
};

/**
 * `core/team_grid` — grid of team_member items.
 */
const teamGrid: BlockType = {
  id: 'core/team_grid',
  name: 'team_grid',
  label: 'Team',
  icon: 'users',
  category: 'content',
  container: 'repeater',
  expand_to: {
    target: 'core/repeater',
    defaults: {
      source_type: 'static',
      item_block: 'core/team_member',
      layout: 'grid',
      cols: 4,
      gap: 'lg',
    },
  },
  schema: [
    { name: 'items', type: 'array', label: 'Team members',
      fields: [
        { name: 'name', type: 'text', label: 'Name' },
        { name: 'role', type: 'text', label: 'Role' },
        { name: 'bio', type: 'richtext', label: 'Bio' },
        { name: 'photo', type: 'image', label: 'Photo' },
        { name: 'link', type: 'url', label: 'Profile link' },
      ] },
    { name: 'cols', type: 'number', label: 'Columns', default: 4, min: 2, max: 6, responsive: true },
    pixels('gap_px', 'Gap (px)', 0, 240),
    { name: 'mobile_cols', type: 'number', label: 'Mobile columns (below 768px)', min: 1, max: 6 },
    { name: 'last_row', type: 'select', label: 'Last row alignment', options: ['start', 'center'], default: 'start', min_render_version: 16, help: 'Center puts a short last row in the middle, for example one card under a row of three.' },
  ],
  origin: 'core',
  created_at: ISO_EPOCH,
};

/**
 * `core/page_list` — repeater with a collection source. Replaces
 * the AI hand-rolled listing HTML pattern with a structured block. The
 * site renderer's collection-source resolver fills in items at build
 * time.
 */
const collectionList: BlockType = {
  id: 'core/page_list',
  name: 'page_list',
  label: 'Content type List',
  icon: 'list',
  category: 'content',
  container: 'repeater',
  expand_to: {
    target: 'core/repeater',
    defaults: {
      source_type: 'pages',
      item_block: 'core/post_card',
      layout: 'grid',
      cols: 3,
      gap: 'auto',
    },
  },
  schema: [
    { name: 'content_type', type: 'content_type_ref', label: 'Content type', required: true },
    LIST_CONTENT_TYPES_FIELD,
    LIST_SHOW_CONTENT_TYPE_FIELD,
    { name: 'limit', type: 'number', label: 'Max items', default: 12 },
    // The repeater's archive pagination, offered here so the editor shows it.
    { name: 'paginate', type: 'number', label: 'Items per page (archive)', min: 1 },
    { name: 'pager_link_style_id', type: 'style', label: 'Page link style (archive)', style_target: 'button' },
    { name: 'sort_by', type: 'text', label: 'Sort field (empty = content type default)', default: '' },
    { name: 'sort_order', type: 'select', label: 'Sort direction', options: ['', 'asc', 'desc'], default: '' },
    { name: 'filter_field', type: 'text', label: 'Filter field' },
    { name: 'filter_value', type: 'text', label: 'Filter value' },
    ...LIST_FILTER_VALUES_FIELDS,
    ...LIST_CATEGORY_FIELDS,
    { name: 'item_block', type: 'block_type_ref', label: 'Item block', default: 'core/post_card' },
    { name: 'item_overrides', type: 'object', label: 'Item field mapping', fields: [
      { name: 'title_field', type: 'text', label: 'Title field', default: 'title' },
      { name: 'excerpt_field', type: 'text', label: 'Excerpt field', default: 'excerpt' },
      { name: 'image_field', type: 'text', label: 'Image field', default: 'image' },
      { name: 'image_alt_field', type: 'text', label: 'Image alt field', default: 'image_alt' },
      { name: 'date_field', type: 'text', label: 'Date field', default: 'date_published' },
      { name: 'author_field', type: 'text', label: 'Author field', default: 'author' },
      { name: 'href_field', type: 'text', label: 'Link field', default: 'url' },
      { name: 'heading_level', type: 'select', label: 'Heading level', options: ['h2', 'h3', 'h4'], default: 'h2' },
      { name: 'download_url_field', type: 'text', label: 'Download URL field' },
      { name: 'download_label', type: 'text', label: 'Download label', default: 'Download PDF', ui_text: 'download_pdf' },
    ] },
    { name: 'layout', type: 'select', label: 'Layout', options: ['grid', 'list', 'carousel', 'masonry'], default: 'grid' },
    IMAGE_SHAPE_FIELD,
    { name: 'cols', type: 'number', label: 'Columns', default: 3, min: 1, max: 4, responsive: true },
    pixels('gap_px', 'Gap (px)', 0, 240),
    { name: 'mobile_cols', type: 'number', label: 'Mobile columns (below 768px)', min: 1, max: 6 },
    MOBILE_DIVIDERS_FIELD,
    { name: 'gap', type: 'select', label: 'Gap', options: ['sm', 'md', 'lg'], default: 'md' },
    { name: 'empty_state', type: 'richtext', label: 'Empty-state message' },
    EMPTY_STATE_ALIGN_FIELD,
    ...LIST_FILTER_FIELDS,
    ...LIST_DATE_FIELDS,
    LIST_LIVE_FIELD,
  ],
  origin: 'core',
  created_at: ISO_EPOCH,
};

/**
 * Ordered for the editor's block picker.
 */
// Render version 7: the carousel's items scroll in a track inside the block,
// with arrows, dots and autoplay controls after it (block-media.ts). The
// block root stays the first element, so visibility and style overrides land
// where they did.
/**
 * Render version 16. `last_row: center` wraps the grid's items in centred
 * rows of equal-width items: the column count and its responsive values still
 * set the width, each item keeps the grid's minimum width, and phones use the
 * mobile column count. `--logo-height` is undefined unless a height is set,
 * so the logo's own default applies.
 */
const REPEATER_V16_CSS = `[data-block="repeater"][data-layout="grid"][data-last-row="center"] { display:flex; flex-wrap:wrap; justify-content:center; }
[data-block="repeater"][data-layout="grid"][data-last-row="center"] > * { flex:0 1 calc((100% - (var(--cols, 3) - 1) * var(--gap_px, var(--rep-gap, 1rem))) / var(--cols, 3)); min-inline-size:min(100%, var(--min-item, 10rem)); }
[data-block="repeater"][data-layout="grid"][data-last-row="center"] > :is(p,ul,ol,div:not([data-block])) { flex-basis:100%; }
@media (max-width: 767px) {
  [data-block="repeater"][data-layout="grid"][data-last-row="center"]:not([data-responsive-cols]) > * { flex-basis:calc((100% - (var(--mobile-cols, 1) - 1) * var(--gap_px, var(--rep-gap, 1rem))) / var(--mobile-cols, 1)); }
}
[data-block="repeater"] { --logo-height:var(--logo_height_px); }`;

const CAROUSEL_V6 = `[data-block="repeater"][data-layout="carousel"] {
  display: flex; overflow-x: auto; scroll-snap-type: x mandatory; gap: var(--gap_px, var(--rep-gap));
  scrollbar-width: thin;
}
[data-block="repeater"][data-layout="carousel"] > * { flex: 0 0 calc((100% - (var(--cols, 3) - 1) * var(--gap_px, var(--rep-gap))) / var(--cols, 3)); scroll-snap-align: start; }`;
const CAROUSEL_V7 = `[data-block="repeater"][data-layout="carousel"] { position: relative; }
[data-block="repeater"][data-layout="carousel"] > .tr-carousel-track {
  display: flex; overflow-x: auto; scroll-snap-type: x mandatory; gap: var(--gap_px, var(--rep-gap));
  scrollbar-width: thin; scroll-behavior: smooth;
}
[data-block="repeater"][data-layout="carousel"] > .tr-carousel-track > * { flex: 0 0 calc((100% - (var(--cols, 3) - 1) * var(--gap_px, var(--rep-gap))) / var(--cols, 3)); scroll-snap-align: start; }
[data-block="repeater"] > .tr-carousel-controls { display: flex; align-items: center; justify-content: center; gap: 0.5rem; margin-top: 0.75rem; }
[data-block="repeater"] > .tr-carousel-controls[hidden], [data-block="repeater"] .tr-carousel-button[hidden] { display: none; }
[data-block="repeater"] .tr-carousel-button { inline-size: 2.5rem; block-size: 2.5rem; display: inline-flex; align-items: center; justify-content: center; padding: 0; border: 1px solid currentColor; border-radius: 50%; background: transparent; color: inherit; cursor: pointer; }
[data-block="repeater"] .tr-carousel-button:disabled { opacity: 0.4; cursor: default; }
[data-block="repeater"] .tr-carousel-dots { display: flex; flex-wrap: wrap; justify-content: center; }
[data-block="repeater"] .tr-carousel-dot { inline-size: 24px; block-size: 24px; padding: 7px; border: 0; border-radius: 50%; background: currentColor; background-clip: content-box; opacity: 0.35; cursor: pointer; }
[data-block="repeater"] .tr-carousel-dot[aria-current="true"] { opacity: 1; }
[data-block="repeater"] .tr-carousel-button:focus-visible, [data-block="repeater"] .tr-carousel-dot:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) { [data-block="repeater"][data-layout="carousel"] > .tr-carousel-track { scroll-behavior: auto; } }`;
if (!repeater.styles!.includes(CAROUSEL_V6)) throw new Error('repeater carousel styles changed; update CAROUSEL_V6');
repeater.render_versions = [{ from: 7, styles: repeater.styles!.replace(CAROUSEL_V6, CAROUSEL_V7), script: CAROUSEL_RUNTIME }];
repeater.render_versions.push({ from: 14, script: CAROUSEL_RUNTIME_V14 });
// Render version 16: a grid can centre a short last row (one card under a row
// of three), and a logo grid passes its logo height to the logos.
repeater.render_versions.push({ from: 16, styles: `${repeater.render_versions[0]!.styles}\n${REPEATER_V16_CSS}` });
// Render version 23: an aligned empty-state message spans the whole list.
repeater.render_versions.push({ from: EMPTY_STATE_ALIGN_RENDER_VERSION, styles: `${repeater.render_versions[0]!.styles}\n${REPEATER_V16_CSS}\n${REPEATER_EMPTY_ALIGN_CSS}` });

// Render version 29: a carousel dot is a control, so it needs 3:1 against
// the page (WCAG 1.4.11). Faded to .35, a dot of #0f172a on white was 2.2:1.
// Every dot now has the full text colour: the current one filled, the others
// a ring, so the current slide shows by shape rather than by shade. A
// disabled arrow keeps its fade: inactive controls are exempt.
const CAROUSEL_DOTS_V28 = `[data-block="repeater"] .tr-carousel-dot { inline-size: 24px; block-size: 24px; padding: 7px; border: 0; border-radius: 50%; background: currentColor; background-clip: content-box; opacity: 0.35; cursor: pointer; }
[data-block="repeater"] .tr-carousel-dot[aria-current="true"] { opacity: 1; }`;
const CAROUSEL_DOTS_V29 = `[data-block="repeater"] .tr-carousel-dot { inline-size: 24px; block-size: 24px; padding: 7px; border: 0; border-radius: 50%; color: inherit; background: radial-gradient(closest-side, transparent 55%, currentColor 60% 95%, transparent) content-box; cursor: pointer; }
[data-block="repeater"] .tr-carousel-dot[aria-current="true"] { background: currentColor content-box; }`;
const repeaterStylesV28 = blockOutputForVersion(repeater, READABLE_TEXT_RENDER_VERSION - 1).styles;
if (!repeaterStylesV28.includes(CAROUSEL_DOTS_V28)) throw new Error('repeater carousel dot styles changed; update CAROUSEL_DOTS_V28');
repeater.render_versions.push({ from: READABLE_TEXT_RENDER_VERSION, styles: repeaterStylesV28.replace(CAROUSEL_DOTS_V28, CAROUSEL_DOTS_V29) });

// Render version 31: a list without items and without an empty-state message
// (an empty grid, or a carousel with an empty track) takes no space, so it
// does not leave the gap of a block between its neighbours. A live list that
// fills in later shows as soon as it has items.
repeater.render_versions.push({ from: EMPTY_BLOCKS_HIDDEN_RENDER_VERSION, styles: `${blockOutputForVersion(repeater, EMPTY_BLOCKS_HIDDEN_RENDER_VERSION - 1).styles}
[data-block="repeater"]:not([data-block-id]):not(:has(> :not(.tr-carousel-track), > .tr-carousel-track > *)) { display: none; }` });

// Render version 36: a grid list's own minimum item width (min_item_width_px)
// replaces the default for its item block (10rem, 7rem for logos, 14rem for
// cards), and a logo grid's minimum logo width. The rules outrank those
// defaults (block-defaults.ts), which come after the block's own styles.
repeater.render_versions.push({ from: LIST_MIN_ITEM_WIDTH_RENDER_VERSION, styles: `${blockOutputForVersion(repeater, LIST_MIN_ITEM_WIDTH_RENDER_VERSION - 1).styles}
[data-block="repeater"][data-layout="grid"][data-layout][style*="--min_item_width_px:"] { --min-item:var(--min_item_width_px); }
[data-block="repeater"][data-layout="grid"][style*="--min_item_width_px:"] > [data-block="logo_item"]:not(#\\#) { min-inline-size:min(100%, var(--min_item_width_px)); }` });

export const REPEATER_BLOCK_TYPES: readonly BlockType[] = [
  repeater,
  gallery,
  logoCloud,
  testimonials,
  featureGrid,
  pricingTable,
  teamGrid,
  collectionList,
] as const;
