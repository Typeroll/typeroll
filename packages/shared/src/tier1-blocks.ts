import { tabs } from './tabs.js';
// Tier 1 block library — the most-used blocks across CMS / page-builder
// products (Elementor, Breakdance, Gutenberg, popular extensions). Together
// with the seven core blocks in `core-blocks.ts`, this covers the ~95% case
// for landing pages, marketing sites, and blog templates.
//
// All blocks here follow the standardised field naming convention (see
// docs/blocks-plan.md §7) so the editor + AI can reason about them
// uniformly. Layout-sensitive fields are marked `responsive: true` and
// exposed as CSS variables (`--{field-name}`) per the renderer convention.
//
// Item-compatible blocks (`testimonial`, `team_member`, `pricing_plan`,
// `post_card`, `logo_item`, `step_card`) are designed as kernels — they
// have no outer section / padding — so they tile cleanly inside repeaters.
// They render fine standalone too.

import type { BlockType, FieldDefinition } from './types.js';
import { BLOCK_SCRIPTS_FLAG, EXPECTS_ENHANCEMENT } from './block-enhancement.js';
import { blockOutputForVersion, IMAGELESS_MARKUP_RENDER_VERSION, CARD_HOVER_RENDER_VERSION, CLICKABLE_CARDS_RENDER_VERSION, FORM_BUTTON_STYLE_RENDER_VERSION, HERO_HEADING_ROLE_RENDER_VERSION, HERO_IMAGE_ASPECT_RENDER_VERSION, PLAIN_CARD_HOVER_RENDER_VERSION, POST_CARD_IMAGE_DEFAULTS_RENDER_VERSION, READABLE_TEXT_RENDER_VERSION, TESTIMONIAL_SEPARATOR_RENDER_VERSION, VIDEO_FACADE_FOCUS_RENDER_VERSION, HERO_RESPONSIVE_ASPECT_RENDER_VERSION, LOGO_CLOUD_SOURCES_RENDER_VERSION, POST_CARD_DATE_FIELD_RENDER_VERSION } from './render-version.js';
import { CLICKABLE_CARD_CSS } from './clickable-cards.js';
import { pixels, articleHeadingFields, focalPointFields, postCardImageSizing } from './presentation-fields.js';
import { backgroundGradientField } from './surface-presentation.js';
import { navigationForm } from './navigation-form.js';
import { HERO_VIDEO_OPTIONAL_PAUSE_RUNTIME, HERO_VIDEO_RUNTIME, VIDEO_FACADE_RUNTIME } from './block-media.js';
import { EMBED_STYLES_V37 } from './embed-fallback.js';
import { navigationMenu, navigationLinks } from './navigation-menu.js';

const ISO_EPOCH = '1970-01-01T00:00:00Z';

/** Column gap tokens shared with feature_row (sm 1rem … xl 4rem); `auto` keeps the block's own gap. */
const GAP_TOKENS: Readonly<Record<string, string>> = { sm: '1rem', md: '1.5rem', lg: '2.5rem', xl: '4rem' };
const gapTokenCss = (variable: string): Record<string, string> => ({
  auto: `${variable}:initial;`,
  ...Object.fromEntries(Object.entries(GAP_TOKENS).map(([token, value]) => [token, `${variable}:${value};`])),
});

// ─── Layout primitives ───────────────────────────────────────────────────

/**
 * From render version 12 a narrow, normal or wide container inside a column
 * container fills the column up to its maximum width and stays centered.
 * Its auto margins used to shrink it to its content (a column's stretch does
 * not apply to a child with auto margins). The stretch keyword keeps padding
 * inside the width, as an ordinary block does.
 */
const FILL_COLUMN_CSS = `[data-block="container"][data-column-only="true"] > [data-block="container"]:is([data-width="narrow"], [data-width="normal"], [data-width="wide"]) { width:-webkit-fill-available; width:-moz-available; width:stretch; }
`;

/**
 * Container CSS. From render version 9 (`raised`) a container with a shadow
 * is raised above the blocks after it (position:relative; z-index:10, as a
 * typical site header does), so the next block's background no longer paints
 * over the shadow, and the header shadow is 0 2px 6px. Sticky containers keep
 * z-index 100. 10 stays above block-internal layers such as the hero's content
 * (z-index 2) that form no stacking context of their own, so menus opening
 * from a shadowed header land above the next block.
 */
/**
 * From render version 13 a container that is a column at every breakpoint
 * lays its children out on one flex line. A wrapping flex container sizes
 * each line to its widest child's min-content width, so one long word, URL
 * or inline code span made every child, and the page, wider than a narrow
 * screen. A single line is as wide as the container. A column only wraps
 * when it has a fixed height, which no container setting gives it.
 */
const SINGLE_LINE_COLUMN_CSS = `[data-block="container"][data-column-only="true"] { flex-wrap:nowrap; }
`;

const containerStyles = (raised: boolean, fill = false, singleLineColumn = false) => `${fill ? FILL_COLUMN_CSS : ''}${singleLineColumn ? SINGLE_LINE_COLUMN_CSS : ''}
 :is([data-block="container"], [data-block="semantic-container"]) { --surface-gradient:initial;border-radius:var(--radius_px,0px); }
:is([data-block="container"], [data-block="semantic-container"])[data-overflow="clip"] { overflow:clip; }
:is([data-block="container"], [data-block="semantic-container"])[data-overflow="clip"] :focus-visible { outline-offset:-3px; }
:is([data-block="container"], [data-block="semantic-container"])[data-shadow="subtle"] { box-shadow:0 2px 8px rgb(0 0 0 / 12%); }
:is([data-block="container"], [data-block="semantic-container"])[data-shadow="header"] { box-shadow:0 2px ${raised ? 6 : 5}px rgb(0 0 0 / 20%); }
${raised ? `:is([data-block="container"], [data-block="semantic-container"]):is([data-shadow="subtle"], [data-shadow="header"]):not([data-sticky="true"]) { position:relative; z-index:10; }\n` : ''}/* Only an explicitly authored scale overrides theme-sized headings. */
${[1,2,3,4,5,6].map(level => `:is([data-block="container"], [data-block="semantic-container"])[style*="--h${level}_size_px:"] [data-block="heading"][data-level="h${level}"][data-size="theme"] .block-heading-text { font-size:var(--font_size_px,var(--h${level}_size_px)); }`).join('\n')}
/* Opt-in article flow; never change heading spacing in unrelated layouts. */
[data-block="semantic-container"][data-rhythm="article"] { display:flow-root; }
:is([data-block="container"], [data-block="semantic-container"])[data-rhythm="article"] > [data-block="heading"],
:is([data-block="container"], [data-block="semantic-container"])[data-rhythm="article"] > [data-block="rich_heading"] { margin-block:var(--heading_before_px,var(--heading-space-before,2rem)) var(--heading_after_px,var(--heading-space-after,.65rem)); }
:is([data-block="container"], [data-block="semantic-container"])[data-rhythm="article"] > :first-child { margin-top:0; }
[data-block="container"] {
  display: flex; flex-direction: var(--direction, column); flex-wrap: var(--wrap, wrap);
  --container-gap:initial;gap: var(--gap_px, var(--container-gap,var(--block-gap,1rem))); justify-content: var(--align_main, flex-start); align-items: var(--align_cross, stretch);
  padding-block: var(--padding_top_px, var(--padding_y_px, var(--block-py, 2rem))) var(--padding_bottom_px, var(--padding_y_px, var(--block-py, 2rem))); padding-inline: var(--padding_x_px, var(--block-px, 1rem));
  background: var(--bg, transparent);
}
:is([data-block="container"], [data-block="semantic-container"]) { background-image:var(--surface-gradient,var(--bg-image,none)); background-size:var(--background_fit,cover); background-position:calc(var(--focal_x,50) * 1%) calc(var(--focal_y,50) * 1%); }
[data-block="container"][data-width="narrow"] { max-width: var(--max_width_px, 42rem); margin-inline: auto; }
[data-block="container"][data-width="normal"] { max-width: var(--max_width_px, 65rem); margin-inline: auto; }
[data-block="container"][data-width="wide"]   { max-width: var(--max_width_px, 80rem); margin-inline: auto; }
[data-block="container"][data-width="full"]   { max-width: var(--max_width_px, none); }
[data-block="container"][data-min-h="sm"]     { min-height: 30vh; }
[data-block="container"][data-min-h="md"]     { min-height: 50vh; }
[data-block="container"][data-min-h="lg"]     { min-height: 70vh; }
[data-block="container"][data-min-h="screen"] { min-height: 100vh; }
:is([data-block="container"], [data-block="semantic-container"])[style*="--min_height_px:"] { min-height:var(--min_height_px); }
[data-block="container"][style*="--gap:none"]       { --container-gap: 0px; }
[data-block="container"][style*="--gap:xs"]         { --container-gap: 0.25rem; }
[data-block="container"][style*="--gap:sm"]         { --container-gap: 0.5rem; }
[data-block="container"][style*="--gap:md"]         { --container-gap: 1rem; }
[data-block="container"][style*="--gap:lg"]         { --container-gap: 2rem; }
[data-block="container"][style*="--gap:xl"]         { --container-gap: 3rem; }
[data-block="container"][style*="--padding_y:none"] { --block-py: 0; }
[data-block="container"][style*="--padding_y:sm"]   { --block-py: 2rem; }
[data-block="container"][style*="--padding_y:md"]   { --block-py: 4rem; }
[data-block="container"][style*="--padding_y:lg"]   { --block-py: 6rem; }
[data-block="container"][style*="--padding_y:xl"]   { --block-py: 8rem; }
[data-block="container"][style*="--padding_x:none"] { --block-px: 0; }
[data-block="container"][style*="--padding_x:sm"]   { --block-px: 0.5rem; }
[data-block="container"][style*="--padding_x:md"]   { --block-px: 1rem; }
[data-block="container"][style*="--padding_x:lg"]   { --block-px: 2rem; }
[data-block="container"][style*="--padding_x:xl"]   { --block-px: 3rem; }
[data-block="semantic-container"] { display: flow-root; max-width:var(--max_width_px, none); padding-inline:var(--padding_x_px, 0); padding-block:var(--padding_top_px, var(--padding_y_px, 0)) var(--padding_bottom_px, var(--padding_y_px, 0)); }
:is([data-block="container"], [data-block="semantic-container"])[data-sticky="true"] { position:sticky; top:var(--sticky_top_px,0px); z-index:100; }
[data-block="semantic-container"][style*="--gap_px:"] > * + * { margin-top:var(--gap_px, 0); }
`.trim();

/**
 * `container` — flex container. Friendlier than `section` when you need
 * direct flex control. Pair with `grid` for tabular layouts.
 */
const container: BlockType = {
  id: 'core/container',
  name: 'container',
  label: 'Container',
  icon: 'box',
  category: 'layout',
  container: true,
  schema: [
    { name: 'style_id', type: 'style', label: 'Style', style_target: 'container', editor_group: 'content' },
    ...articleHeadingFields,
    { name: 'tag', type: 'select', label: 'HTML element', options: ['div', 'section', 'article', 'aside', 'nav', 'header', 'footer', 'main', 'figure', 'a'], option_labels: ['div', 'section', 'article', 'aside', 'nav', 'header', 'footer', 'main', 'figure', 'a (link)'], default: 'div' },
    // Only used when the element is `a`: turns the whole container into one link
    // (a clickable card). http(s), relative, #, mailto: and tel: targets only.
    { name: 'href', type: 'text', label: 'Link URL (element a)' },
    { name: 'new_tab', type: 'boolean', label: 'Open link in a new tab', default: false },
    { name: 'css_class', type: 'text', label: 'CSS classes' },
    { name: 'html_id', type: 'text', label: 'Anchor ID' },
    { name: 'inline_style', type: 'textarea', label: 'Inline CSS' },
    { name: 'aria_label', type: 'text', label: 'Accessible label' },
    // BCP 47 tag of a part written in another language than the page, such as
    // a French column on a Dutch page. Renders `lang` (and `dir` when needed).
    { name: 'lang', type: 'text', label: 'Language of this part', placeholder: 'fr-BE', help: 'Only when this part is written in another language than the page: a language tag such as fr-BE. Screen readers then read every heading, text, button and image description inside it in that language. Leave empty to use the page language.' },
    { name: 'attributes', type: 'array', label: 'Additional attributes', fields: [{ name: 'name', type: 'text', label: 'Attribute' }, { name: 'value', type: 'text', label: 'Value' }] },
    { name: 'layout', type: 'select', label: 'Layout', options: ['flex', 'flow'], default: 'flex' },
    { name: 'rhythm', type: 'select', label: 'Content spacing', options: ['default', 'article'], default: 'default' },
    { name: 'direction', type: 'select', label: 'Direction', options: ['row', 'column'], default: 'column', responsive: true },
    { name: 'wrap', type: 'select', label: 'Wrap', options: ['nowrap', 'wrap'], option_labels: ['Keep on one line', 'Wrap onto more lines'], default: 'wrap', responsive: true },
    { name: 'gap', type: 'select', label: 'Gap', options: ['auto', 'none', 'xs', 'sm', 'md', 'lg', 'xl'], default: 'auto', responsive: true },
    { name: 'align_main', type: 'select', label: 'Main-axis alignment',
      options: ['start', 'center', 'end', 'space-between', 'space-around'], default: 'start', responsive: true },
    { name: 'align_cross', type: 'select', label: 'Cross-axis alignment',
      options: ['start', 'center', 'end', 'stretch'], default: 'stretch', responsive: true },
    { name: 'width', type: 'select', label: 'Width', options: ['narrow', 'normal', 'wide', 'full'], default: 'normal' },
    { name: 'padding_y', type: 'select', label: 'Vertical padding', options: ['none', 'sm', 'md', 'lg', 'xl'], default: 'none', responsive: true },
    { name: 'padding_x', type: 'select', label: 'Horizontal padding', options: ['none', 'sm', 'md', 'lg', 'xl'], default: 'none', responsive: true },
    pixels('max_width_px', 'Maximum width (px)', 240),
    pixels('min_height_px', 'Minimum height (px)', 0, 1600),
    pixels('gap_px', 'Gap (px)', 0, 240),
    pixels('padding_x_px', 'Horizontal padding (px)', 0, 240),
    pixels('padding_y_px', 'Vertical padding (px)', 0, 240),
    pixels('padding_top_px', 'Top padding (px)', 0, 240),
    pixels('padding_bottom_px', 'Bottom padding (px)', 0, 240),
    { name: 'sticky', type: 'boolean', label: 'Sticky at top', default: false },
    pixels('sticky_top_px', 'Sticky top offset (px)', 0, 240),
    { name: 'background', type: 'color', label: 'Background color' },
    backgroundGradientField,
    pixels('radius_px', 'Corner radius (px)', 0, 100),
    { name: 'shadow', type: 'select', label: 'Shadow', options: ['none', 'subtle', 'header'], default: 'none' },
    { name: 'overflow', type: 'select', label: 'Child content', options: ['visible', 'clip'], option_labels: ['Allow overflow', 'Clip to rounded edges'], default: 'visible' },
    ...focalPointFields,
    { name: 'background_fit', type: 'select', label: 'Background fit', options: ['cover','contain'], default: 'cover', responsive: true, responsive_css: { cover:'background-size:cover;',contain:'background-size:contain;background-repeat:no-repeat;' } },
    { name: 'background_image', type: 'image', label: 'Background image' },
    { name: 'min_height', type: 'select', label: 'Minimum height', options: ['auto', 'sm', 'md', 'lg', 'screen'], option_labels: ['Content', 'Small', 'Medium', 'Large', 'Full screen'], default: 'auto' },
    { name: 'text_color', type: 'color', label: 'Text color', min_render_version: 16 },
    { name: 'surface_tone', type: 'select', label: 'Surface for buttons', options: ['auto', 'light', 'dark'], option_labels: ['Automatic (from the background colour)', 'Light', 'Dark'], default: 'auto', min_render_version: 37, editor_group: 'appearance', help: 'Buttons use their style\'s colours for dark surfaces on a dark surface. Automatic measures the background colour; choose Light or Dark when it cannot be measured, such as over a background image.' },
    // Render version 26: a card in a grid with one link destination opens it from anywhere (clickable-cards.ts).
    { name: 'clickable', type: 'select', label: 'Clickable card', options: ['auto', 'off'], option_labels: ['Automatic (in a grid, a card whose links all go to one address opens it from anywhere on the card)', 'Off (only the links themselves are clickable)'], default: 'auto', min_render_version: 26,
      help: 'Applies to a container placed directly in a grid. With Automatic, when every link in the card goes to the same address, the whole card, including its image and heading, opens that address. Its own link stays the one link for keyboard and screen reader users, and buttons in the card keep working. Cards with links to several addresses, form fields or embedded players stay as they are.' },
    { name: 'icon_pairing', type: 'select', label: 'Icon beside content', options: ['auto', 'off'], option_labels: ['Automatic (an icon followed by content sits beside it)', 'Off (every block stacks)'], default: 'auto', min_render_version: 16 },
  ],
  // Convention: every `responsive: true` field is exposed as a CSS var
  // named `--{field-name}` so the @media compiler can override it cleanly.
  // Layout-control CSS reads `var(--gap)` etc. and maps the token (sm/md/lg)
  // to a real rem value via attribute-selectors against the inline style.
  template: `<{{=tag}} class="{{css_class}}" id="{{html_id}}" aria-label="{{aria_label}}" {{{container_attributes_html}}} data-block="{{container_kind}}" data-shadow="{{shadow}}" data-overflow="{{overflow}}" data-rhythm="{{rhythm}}" data-sticky="{{sticky}}" data-width="{{width}}" data-min-h="{{min_height}}" style="--direction:{{direction}};--wrap:{{wrap}};--gap:{{gap}};--align_main:{{align_main}};--align_cross:{{align_cross}};--padding_y:{{padding_y}};--padding_x:{{padding_x}};--bg:{{background}};--bg-image:url({{background_image}});--background_fit:{{background_fit}};{{surface_gradient_css}}{{inline_style}}">{{children}}</{{=tag}}>`,
  styles: containerStyles(false),
  render_versions: [{ from: 9, styles: containerStyles(true) }, { from: 12, styles: containerStyles(true, true) }, { from: 13, styles: containerStyles(true, true, true) }],
  origin: 'core',
  created_at: ISO_EPOCH,
};

/**
 * `grid` — N-column grid that wraps automatically. The most-used layout
 * after section: 3-up feature lists, 4-up logo rows, 2-up image / text
 * pairs. Pairs naturally with `repeater` for collection lists.
 */
const grid: BlockType = {
  id: 'core/grid',
  name: 'grid',
  label: 'Grid',
  icon: 'layout-grid',
  category: 'layout',
  container: true,
  schema: [
    { name: 'style_id', type: 'style', label: 'Grid style', style_target: 'container', editor_group: 'content' },
    { name: 'cols', type: 'number', label: 'Columns', default: 3, min: 1, max: 6, responsive: true },
    { name: 'gap', type: 'select', label: 'Gap', options: ['auto', 'none', 'xs', 'sm', 'md', 'lg', 'xl'], default: 'auto', responsive: true },
    pixels('gap_px', 'Gap (px)', 0, 240),
    { name: 'align', type: 'select', label: 'Alignment', options: ['start', 'center', 'end', 'stretch'], default: 'stretch', responsive: true },
    {
      name: 'stack_at',
      type: 'select',
      label: 'Stack at',
      options: ['sm', 'md', 'lg'],
      default: 'sm',
    },
    {
      // 'center' switches the grid to flex columns so a partial last row
      // (5 cards in 3 cols, 7 in 4, ...) auto-centers instead of leaving
      // left-aligned orphans. The right answer for N equal peer cards
      // where N doesn't divide by cols — never invent a "wide" variant
      // of a peer card just to fill the row.
      name: 'last_row',
      type: 'select',
      label: 'Last row alignment',
      options: ['start', 'center'],
      default: 'start',
    },
  ],
  template: `<div data-block="grid" data-stack-at="{{stack_at}}" data-last-row="{{last_row}}" style="--cols:{{cols}};--gap:{{gap}};--align:{{align}}">{{children}}</div>`,
  styles: `
[data-block="grid"] { --container-gap:var(--grid-gap, 1rem);
  display: grid;
  /* Read --cols DIRECTLY (not a substring-mapped --block-cols): the
     responsive @media compiler overrides --cols per breakpoint, and an
     attribute-substring selector can't see those computed overrides — only
     the static inline value. Reading the variable is necessary but NOT
     sufficient: because the baseline --cols is inline, the @media overrides
     (both the responsive compiler's and stack_at below) must be !important
     to win the cascade. */
  grid-template-columns: repeat(var(--cols, 3), minmax(0, 1fr));
  gap: var(--gap_px, var(--container-gap,var(--block-gap,1rem)));
  align-items: var(--align, stretch);
}
/* last_row:center — flex columns so a partial last row auto-centers.
   flex-basis reproduces the equal-column widths from --cols, so the
   responsive cols overrides and stack_at media rules keep working. */
[data-block="grid"][data-last-row="center"] {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
}
[data-block="grid"][data-last-row="center"] > * {
  flex: 0 0 calc((100% - (var(--cols, 3) - 1) * var(--gap_px, var(--container-gap,var(--grid-gap,1rem)))) / var(--cols, 3));
  min-width: 0;
  /* grid tracks equalized row heights; in flex that job belongs to the
     line's align stretch — a child height:100% (the grid-ism) breaks it */
  height: auto;
}
[data-block="grid"][style*="--gap:none"] { --container-gap: 0px; }
[data-block="grid"][style*="--gap:xs"]   { --container-gap: 0.25rem; }
[data-block="grid"][style*="--gap:sm"]   { --container-gap: 0.5rem; }
[data-block="grid"][style*="--gap:md"]   { --container-gap: 1rem; }
[data-block="grid"][style*="--gap:lg"]   { --container-gap: 2rem; }
[data-block="grid"][style*="--gap:xl"]   { --container-gap: 3rem; }
/* stack_at — collapse to one column below a width. Only for grids WITHOUT
   per-instance responsive cols (:not([data-responsive-cols="true"])); when the author set
   responsive cols, those @media overrides own the column count instead.
   !important is REQUIRED: the column count rides on an inline style=--cols:N
   baseline, and an inline custom property outranks any stylesheet rule — so a
   plain non-important --cols:1 here is shadowed by the inline value and the
   grid never collapses. (Verified in-browser.) */
@media (max-width: 720px) {
  [data-block="grid"][data-stack-at="sm"]:not([data-responsive-cols="true"]),
  [data-block="grid"]:not([data-stack-at]):not([data-bid]) { --cols: 1 !important; }
}
@media (max-width: 900px) {
  [data-block="grid"][data-stack-at="md"]:not([data-responsive-cols="true"]) { --cols: 1 !important; }
}
@media (max-width: 1000px) {
  [data-block="grid"][data-stack-at="lg"]:not([data-responsive-cols="true"]) { --cols: 1 !important; }
}
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

/**
 * `spacer` — pure vertical whitespace. Used to break up sections without
 * adjusting block margins.
 */
const spacer: BlockType = {
  id: 'core/spacer',
  name: 'spacer',
  label: 'Spacer',
  icon: 'arrows-vertical',
  category: 'layout',
  container: false,
  schema: [
    { name: 'height', type: 'select', label: 'Height', options: ['xs', 'sm', 'md', 'lg', 'xl', '2xl'], default: 'md', responsive: true },
  ],
  template: `<div data-block="spacer" aria-hidden="true" style="--height:{{height}}"></div>`,
  styles: `
[data-block="spacer"]                          { height: 1rem; }
[data-block="spacer"][style*="--height:xs"]    { height: 0.5rem; }
[data-block="spacer"][style*="--height:sm"]    { height: 1rem; }
[data-block="spacer"][style*="--height:md"]    { height: 2rem; }
[data-block="spacer"][style*="--height:lg"]    { height: 4rem; }
[data-block="spacer"][style*="--height:xl"]    { height: 6rem; }
[data-block="spacer"][style*="--height:2xl"]   { height: 8rem; }
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

/**
 * `divider` — horizontal rule with style variants. Use over a spacer when
 * the visual break should be explicit (between sections that aren't a
 * different colour).
 */
const divider: BlockType = {
  id: 'core/divider',
  name: 'divider',
  label: 'Divider',
  icon: 'minus',
  category: 'layout',
  container: false,
  schema: [
    // The line is the root: a style sets its opacity, spacing or border.
    { name: 'style_id', type: 'style', label: 'Divider style', style_target: 'container', editor_group: 'content' },
    { name: 'style', type: 'select', label: 'Line style', options: ['solid', 'dashed', 'dotted'], default: 'solid' },
    { name: 'width', type: 'select', label: 'Width', options: ['full', 'narrow', 'normal'], default: 'full' },
    { name: 'color', type: 'color', label: 'Color' },
    { name: 'thickness', type: 'select', label: 'Thickness', options: ['1px', '2px', '4px', '8px'], default: '1px' },
    { name: 'align', type: 'select', label: 'Alignment', options: ['left', 'center', 'right'], default: 'center' },
  ],
  template: `<hr data-block="divider" data-w="{{width}}" data-align="{{align}}" style="--color:{{color}};--thickness:{{thickness}};--style:{{style}}" />`,
  styles: `
[data-block="divider"] {
  border: none; height: 0;
  border-top: var(--thickness, 1px) var(--style, solid) var(--color, currentColor);
  opacity: 0.3; margin: 1.5rem 0;
}
[data-block="divider"][data-w="narrow"][data-align="left"]   { width: 6rem; margin-right: auto; }
[data-block="divider"][data-w="narrow"][data-align="center"] { width: 6rem; margin-inline: auto; }
[data-block="divider"][data-w="narrow"][data-align="right"]  { width: 6rem; margin-left: auto; }
[data-block="divider"][data-w="normal"][data-align="left"]   { width: 16rem; margin-right: auto; }
[data-block="divider"][data-w="normal"][data-align="center"] { width: 16rem; margin-inline: auto; }
[data-block="divider"][data-w="normal"][data-align="right"]  { width: 16rem; margin-left: auto; }
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

// ─── Content primitives ──────────────────────────────────────────────────

/**
 * `icon` — standalone icon. Renders as `<svg>` from an icon library at
 * build time (Lucide). For now, until the icon-name → SVG renderer is
 * wired into the build pipeline, the renderer emits a `data-icon="{name}"`
 * attribute and a `<svg>` placeholder; the site-template's runtime
 * resolver substitutes the actual path.
 */
const icon: BlockType = {
  id: 'core/icon',
  name: 'icon',
  label: 'Icon',
  icon: 'star',
  category: 'content',
  container: false,
  parts: [
    { name: 'link', label: 'Link', selector: '.block-icon-link', target: 'link' },
  ],
  schema: [
    // The icon is the root: a style sets its size, colour or a surface behind it.
    { name: 'style_id', type: 'style', label: 'Icon style', style_target: 'container', editor_group: 'content' },
    { name: 'icon', type: 'icon', label: 'Icon' },
    { name: 'size', type: 'select', label: 'Size', options: ['sm', 'md', 'lg', 'xl'], default: 'md', responsive: true },
    pixels('size_px', 'Icon size (px)', 8, 256),
    { name: 'color', type: 'color', label: 'Color' },
    { name: 'align', type: 'select', label: 'Alignment', options: ['left', 'center', 'right'], default: 'left', responsive: true },
    { name: 'link', type: 'url', label: 'Link to (optional)' },
    { name: 'icon_style', type: 'select', label: 'Icon style', options: ['outline', 'filled', 'circle-bg', 'square-bg'], default: 'outline', min_render_version: 16 },
    { name: 'background', type: 'color', label: 'Icon background (circle or square style)', min_render_version: 16 },
  ],
  template: `<span data-block="icon" data-icon="{{icon}}" style="--size:{{size}};--align:{{align}};--color:{{color}}"><a href="{{link}}" class="block-icon-link">{{{icon_svg}}}</a></span>`,
  // Version 4: no empty link around the icon, so an icon can sit inside a
  // linked card (a composed block) without nesting links.
  render_versions: [{ from: 4, template: `<span data-block="icon" data-icon="{{icon}}" style="--size:{{size}};--align:{{align}};--color:{{color}}">{{#link}}<a href="{{link}}" class="block-icon-link">{{{icon_svg}}}</a>{{/link}}{{^link}}{{{icon_svg}}}{{/link}}</span>` }],
  styles: `
[data-block="icon"] { display: inline-flex; align-items: center; line-height:1; color: var(--color, currentColor); }
[data-block="icon"][style*="--align:center"] { display: flex; justify-content: center; }
[data-block="icon"][style*="--align:right"]  { display: flex; justify-content: flex-end; }
[data-block="icon"][style*="--size:sm"] { font-size: 1rem; }
[data-block="icon"][style*="--size:md"] { font-size: 1.5rem; }
[data-block="icon"][style*="--size:lg"] { font-size: 2rem; }
[data-block="icon"][style*="--size:xl"] { font-size: 3rem; }
[data-block="icon"] .block-icon-link[href=""] { pointer-events: none; }
[data-block="icon"][style*="--size_px:"] { font-size:var(--size_px); }
[data-block="icon"] svg { width: 1em; height: 1em; }
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

/**
 * `icon_box` — the canonical "feature" card: icon + heading + body + link.
 * The most-tiled block on marketing pages. Item-compatible so it slots
 * into a repeater for 3-up / 4-up feature grids without modification.
 */
const iconBox: BlockType = {
  id: 'core/icon_box',
  name: 'icon_box',
  label: 'Icon Box',
  icon: 'square-stack',
  category: 'content',
  container: false,
  item_compatible: true,
  parts: [
    { name: 'icon', label: 'Icon', selector: '.block-iconbox-icon', target: 'container', decorative: true },
    { name: 'heading', label: 'Heading', selector: '.block-iconbox-heading', target: 'heading', background_field: 'background' },
    { name: 'text', label: 'Body text', selector: '.block-iconbox-text', target: 'text', background_field: 'background' },
    { name: 'link', label: 'Link', selector: '.block-iconbox-link', target: 'link', color: 'primary', background_field: 'background' },
    { name: 'body', label: 'Text column', selector: '.block-iconbox-body', target: 'container', decorative: true },
  ],
  schema: [
    { name: 'style_id', type: 'style', label: 'Card style', style_target: 'container', editor_group: 'content' },
    pixels('icon_size_px', 'Icon size (px)', 16, 160),
    pixels('heading_size_px', 'Heading size (px)', 12, 80),
    pixels('min_height_px', 'Minimum height (px)', 0, 800),
    pixels('padding_px', 'Padding (px)', 0, 120),
    pixels('radius_px', 'Corner radius (px)', 0, 120),
    { name: 'background', type: 'color', label: 'Card background' },
    { name: 'shadow', type: 'select', label: 'Shadow', options: ['none', 'subtle'], default: 'none' },
    { name: 'whole_card_link', type: 'boolean', label: 'Link entire card', default: false },
    { name: 'icon', type: 'icon', label: 'Icon' },
    { name: 'icon_style', type: 'select', label: 'Icon style',
      options: ['outline', 'filled', 'circle-bg', 'square-bg'], default: 'outline' },
    { name: 'icon_color', type: 'color', label: 'Icon color' },
    { name: 'icon_bg', type: 'color', label: 'Icon background' },
    { name: 'heading', type: 'text', label: 'Heading' },
    { name: 'heading_level', type: 'select', label: 'Heading level', options: ['h2', 'h3', 'h4', 'h5'], default: 'h3' },
    { name: 'text', type: 'richtext', label: 'Body text' },
    { name: 'link', type: 'url', label: 'Link to' },
    { name: 'link_label', type: 'text', label: 'Link label', default: 'Learn more', ui_text: 'learn_more' },
    { name: 'layout', type: 'select', label: 'Layout', options: ['icon-top', 'icon-left', 'icon-right'], option_labels: ['Icon above the text', 'Icon left of the text', 'Icon right of the text'], default: 'icon-top', responsive: true,
      // Token → flex-direction. The mobile baseline is handled by the
      // [style*="--layout:…"] rules below; these drive the per-breakpoint
      // overrides (icon-top on mobile, icon-left on tablet, …).
      responsive_css: { 'icon-top': '--layout-dir: column;', 'icon-left': '--layout-dir: row;', 'icon-right': '--layout-dir: row-reverse;' } },
    { name: 'align', type: 'select', label: 'Alignment', options: ['left', 'center'], default: 'left', responsive: true,
      responsive_css: { 'left': '--align-text: left; --align-items: flex-start;', 'center': '--align-text: center; --align-items: center;' } },
    { name: 'vertical_align', type: 'select', label: 'Vertical alignment (icon beside the text)', options: ['top', 'center', 'end'], option_labels: ['Top', 'Middle', 'Bottom'], default: 'top', min_render_version: 16 },
  ],
  template: `<div data-block="icon_box" data-icon-style="{{icon_style}}" data-whole-link="{{whole_card_link}}" data-shadow="{{shadow}}" style="--layout:{{layout}};--align:{{align}};--icon-color:{{icon_color}};--icon-bg:{{icon_bg}};--card-background:{{background}}">
  <div class="block-iconbox-icon" data-icon="{{icon}}">{{{icon_svg}}}</div>
  <div class="block-iconbox-body">
    <{{=heading_level}} class="block-iconbox-heading">{{#iconbox_linked}}<a href="{{link}}">{{heading}}</a>{{/iconbox_linked}}{{#iconbox_unlinked}}{{heading}}{{/iconbox_unlinked}}</{{=heading_level}}>
    <div class="block-iconbox-text">{{{text}}}</div>
    {{#iconbox_secondary}}<a href="{{link}}" class="block-iconbox-link">{{link_label}}</a>{{/iconbox_secondary}}
  </div>
</div>`,
  styles: `
[data-block="icon_box"] {
  position:relative; display: flex; gap: 1rem; min-width:0; min-height:var(--min_height_px, 0); padding:var(--padding_px, 0); border-radius:var(--radius_px, 0); background:var(--card-background, transparent);
  flex-direction: var(--layout-dir, column);
  text-align: var(--align-text, left);
  align-items: var(--align-items, flex-start);
}
[data-block="icon_box"][style*="--layout:icon-top"]   { --layout-dir: column; }
[data-block="icon_box"][style*="--layout:icon-left"]  { --layout-dir: row; }
[data-block="icon_box"][style*="--layout:icon-right"] { --layout-dir: row-reverse; }
[data-block="icon_box"][style*="--align:center"]      { --align-text: center; --align-items: center; }
[data-block="icon_box"] .block-iconbox-icon {
  flex: 0 0 auto; width: var(--icon_size_px, 3rem); height: var(--icon_size_px, 3rem); display: flex; align-items: center; justify-content: center;
  color: var(--icon-color, var(--color-primary, currentColor));
  font-size: var(--icon_size_px, 2rem);
}
[data-block="icon_box"][data-icon-style="circle-bg"] .block-iconbox-icon { border-radius: 50%; background: var(--icon-bg, rgba(0,0,0,0.05)); }
[data-block="icon_box"][data-icon-style="square-bg"] .block-iconbox-icon { border-radius: 0.5rem; background: var(--icon-bg, rgba(0,0,0,0.05)); }
[data-block="icon_box"] .block-iconbox-heading { margin: 0 0 0.25rem; font-size: var(--heading_size_px, 1.25rem); font-weight: 600; line-height: 1.3; }
[data-block="icon_box"] .block-iconbox-text { line-height: 1.5; opacity: 0.85; }
[data-block="icon_box"] .block-iconbox-link { display: inline-block; margin-top: 0.5rem; color: var(--color-primary, currentColor); font-weight: 600; }
[data-block="icon_box"] .block-iconbox-link[href=""] { display: none; }
[data-block="icon_box"] .block-iconbox-text:empty { display: none; }
[data-block="icon_box"] .block-iconbox-icon svg { width:100%; height:100%; }
[data-block="icon_box"][data-shadow="subtle"] { box-shadow:0 2px 12px rgb(0 0 0 / .1); }
[data-block="icon_box"] .block-iconbox-heading a { color:inherit; text-decoration:none; }
[data-block="icon_box"] .block-iconbox-heading a::after { content:""; position:absolute; inset:0; border-radius:inherit; }
[data-block="icon_box"] .block-iconbox-heading a:focus-visible::after { outline:2px solid currentColor; outline-offset:3px; }
[data-block="icon_box"] .block-iconbox-text a { position:relative; z-index:1; }
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

// ─── Marketing blocks ────────────────────────────────────────────────────

/** Render version 37: a hero's or call to action's surface for its buttons (site-styles.ts, heroSurfaceTone and ctaSurfaceTone). */
function surfaceToneField(how: string): FieldDefinition {
  return { name: 'surface_tone', type: 'select', label: 'Surface for buttons', options: ['auto', 'light', 'dark'], option_labels: ['Automatic', 'Light', 'Dark'], default: 'auto', min_render_version: 37, editor_group: 'appearance', help: `Buttons use their style's colours for dark surfaces on a dark surface. ${how}` };
}

/**
 * `hero` — top-of-page hero with eyebrow + heading + subheading + buttons.
 * Supports four layouts (split left/right, centered, full-image) — the
 * pattern that covers every landing page from "B2B SaaS clean" to
 * "agency editorial".
 */
const hero: BlockType = {
  id: 'core/hero',
  name: 'hero',
  label: 'Hero',
  icon: 'panel-top',
  category: 'layout',
  container: false,
  parts: [
    { name: 'eyebrow', label: 'Eyebrow', selector: '.block-hero-eyebrow', target: 'text', background_field: 'background' },
    { name: 'heading', label: 'Heading', selector: '.block-hero-heading', target: 'heading', background_field: 'background' },
    { name: 'subheading', label: 'Subheading', selector: '.block-hero-sub', target: 'text', background_field: 'background' },
    { name: 'primary_button', label: 'Primary button', selector: '.block-btn-primary', target: 'button', color: 'on_primary', background: 'primary', default_role: 'button' },
    { name: 'secondary_button', label: 'Secondary button', selector: '.block-btn-secondary', target: 'button', color: 'primary', background_field: 'background', default_role: 'button_secondary' },
    { name: 'media', label: 'Image', selector: '.block-hero-media img', target: 'image' },
    { name: 'layout', label: 'Text and image columns', selector: '.block-hero-inner', target: 'container', decorative: true },
    { name: 'actions', label: 'Button row', selector: '.block-hero-actions', target: 'container', decorative: true },
    { name: 'overlay', label: 'Image overlay', selector: '.block-hero-overlay', target: 'container', decorative: true },
    { name: 'body', label: 'Text column', selector: '.block-hero-text', target: 'container', decorative: true },
    { name: 'media_column', label: 'Image column', selector: '.block-hero-media', target: 'container', decorative: true },
  ],
  schema: [
    { name: 'eyebrow', type: 'text', label: 'Eyebrow' },
    { name: 'heading', type: 'text', label: 'Heading' },
    { name: 'heading_level', type: 'select', label: 'Heading level', options: ['h1', 'h2'], default: 'h1', min_render_version: 16 },
    { name: 'subheading', type: 'richtext', label: 'Subheading' },
    // Server-rendered button pair. The old `buttons` array relied on a
    // client-side hydration pipeline that never shipped (empty
    // data-buttons divs in production) — two explicit buttons cover the
    // real-world cases and render with zero JS. Leave a label empty to
    // hide that button.
    { name: 'primary_label', type: 'text', label: 'Primary button label' },
    { name: 'primary_url', type: 'url', label: 'Primary button link' },
    { name: 'secondary_label', type: 'text', label: 'Secondary button label' },
    { name: 'secondary_url', type: 'url', label: 'Secondary button link' },
    { name: 'image', type: 'image', label: 'Image' },
    { name: 'image_alt', type: 'text', label: 'Image alt text', min_render_version: 16 },
    { name: 'image_max', type: 'select', label: 'Image max width', options: ['sm', 'md', 'lg', 'full'], default: 'full', min_render_version: 16 },
    { name: 'stack_order', type: 'select', label: 'Stacked order (mobile)', options: ['image-first', 'text-first'], default: 'text-first', min_render_version: 16 },
    { name: 'gap', type: 'select', label: 'Column gap', options: ['auto', 'sm', 'md', 'lg', 'xl'], default: 'auto', responsive: true, responsive_css: gapTokenCss('--hero-gap'), min_render_version: 16 },
    { name: 'video_url', type: 'url', label: 'Video URL (optional)', media: 'video' },
    { name: 'video_phone', type: 'url', label: 'Video file on phones (optional)', media: 'video',
      help: 'A smaller copy of the video above for screens up to 767 pixels wide, often upright (about 720 pixels wide). Phones then do not download the large video. Used only with a video file above.' },
    { name: 'layout', type: 'select', label: 'Layout',
      options: ['split-left', 'split-right', 'centered', 'full-image'], option_labels: ['Text left, image right', 'Image left, text right', 'Centered', 'Image behind the text'], default: 'centered', responsive: true },
    ...focalPointFields,
    { name: 'image_fit', type: 'select', label: 'Background image fit', options: ['cover','contain'], default: 'cover', responsive: true, responsive_css: { cover:'--hero-fit:cover;', contain:'--hero-fit:contain;' } },
    { name: 'aspect_ratio', type: 'select', label: 'Aspect ratio', options: ['auto','21:9','16:9','4:3','1:1'], default: 'auto', responsive: true, responsive_css: Object.fromEntries(Object.entries({auto:'auto','21:9':'21/9','16:9':'16/9','4:3':'4/3','1:1':'1'}).map(([key,value])=>[key,`aspect-ratio:${value};`])) },
    { name: 'text_vertical', type: 'select', label: 'Text position', options: ['start','center','end'], option_labels: ['Top', 'Middle', 'Bottom'], default: 'center', responsive: true, responsive_css: { start:'--hero-align:start;',center:'--hero-align:center;',end:'--hero-align:end;' } },
    { name: 'text_align', type: 'select', label: 'Text alignment', options: ['start','center','end'], default: 'start', responsive: true, responsive_css: { start:'--hero-justify:start;--hero-text-align:start;',center:'--hero-justify:center;--hero-text-align:center;',end:'--hero-justify:end;--hero-text-align:end;' } },
    { name: 'height', type: 'select', label: 'Height', options: ['auto', 'half-screen', 'screen'], option_labels: ['Content', 'Half the screen', 'Full screen'], default: 'auto' },
    { name: 'width', type: 'select', label: 'Content width', options: ['narrow', 'normal', 'wide'], default: 'normal', min_render_version: 14 },
    { name: 'overlay_opacity', type: 'number', label: 'Overlay opacity (0-100)', default: 0, min: 0, max: 100 },
    { name: 'background', type: 'color', label: 'Background color' },
    { name: 'text_color', type: 'color', label: 'Text color', min_render_version: 16 },
    surfaceToneField('Automatic measures the background colour under the overlay; over the image or video only an even overlay dark enough for white text counts. Choose Light or Dark when it cannot be measured.'),
  ],
  template: `<section data-block="hero" data-height="{{height}}" data-aspect="{{aspect_ratio}}" style="--hero-fit:{{image_fit}};--hero-align:{{text_vertical}};--hero-justify:{{text_align}};--hero-text-align:{{text_align}};--layout:{{layout}};--bg:{{background}};--overlay:{{overlay_opacity}}%;--bg-image:url({{image}})">
  <div class="block-hero-inner">
    <div class="block-hero-text">
      <span class="block-hero-eyebrow">{{eyebrow}}</span>
      <h1 class="block-hero-heading">{{heading}}</h1>
      <div class="block-hero-sub">{{{subheading}}}</div>
      <div class="block-hero-actions">
        <a class="block-btn block-btn-primary" href="{{primary_url}}">{{primary_label}}</a>
        <a class="block-btn block-btn-secondary" href="{{secondary_url}}">{{secondary_label}}</a>
      </div>
    </div>
    <div class="block-hero-media">
      <img src="{{image}}" alt="" loading="eager" />
    </div>
  </div>
  <div class="block-hero-overlay" aria-hidden="true"></div>
</section>`,
  styles: `
[data-block="hero"] {
  position: relative; padding: var(--section-padding, 3rem) var(--content-gutter, 1.25rem); background: var(--bg, transparent); overflow: hidden;
}
[data-block="hero"][data-aspect="21:9"] { aspect-ratio:21/9; }
[data-block="hero"][data-aspect="16:9"] { aspect-ratio:16/9; }
[data-block="hero"][data-aspect="4:3"] { aspect-ratio:4/3; }
[data-block="hero"][data-aspect="1:1"] { aspect-ratio:1; }
[data-block="hero"][data-height="half-screen"] { min-height: 50vh; display: flex; align-items: center; }
[data-block="hero"][data-height="screen"]      { min-height: 100vh; display: flex; align-items: center; }
[data-block="hero"] .block-hero-inner {
  width:100%; min-width:0; max-width: 65rem; margin: 0 auto; display: grid; grid-template-columns: 1fr 1fr; gap: 3rem; align-items: center;
  position: relative; z-index: 2;
}
[data-block="hero"][style*="--layout:centered"] .block-hero-inner { grid-template-columns: 1fr; text-align: center; }
[data-block="hero"][style*="--layout:centered"] .block-hero-media,
[data-block="hero"][style*="--layout:full-image"] .block-hero-media { grid-column: 1 / -1; }
[data-block="hero"][style*="--layout:split-right"] .block-hero-text  { order: 2; }
[data-block="hero"][style*="--layout:split-right"] .block-hero-media { order: 1; }
[data-block="hero"][style*="--layout:full-image"] {
  display:grid; align-items:var(--hero-align,center); background-size:var(--hero-fit,cover); background-position:calc(var(--focal_x,50) * 1%) calc(var(--focal_y,50) * 1%); background-repeat:no-repeat;
}
[data-block="hero"][style*="--layout:full-image"]:not([style*="--bg-image:url()"]) { background-image: var(--bg-image); color: white; }
[data-block="hero"][style*="--layout:full-image"] .block-hero-inner { grid-template-columns:1fr; }
[data-block="hero"][style*="--layout:full-image"] .block-hero-text { max-width:36rem; justify-self:var(--hero-justify,start); text-align:var(--hero-text-align,start); }
[data-block="hero"][style*="--layout:full-image"] .block-hero-heading { color:inherit; }
[data-block="hero"][style*="--layout:full-image"] .block-hero-media { display: none; }
[data-block="hero"] .block-hero-overlay { position: absolute; inset: 0; background: rgba(0,0,0,0.5); opacity: var(--overlay, 0); z-index: 1; }
[data-block="hero"] .block-hero-eyebrow {
  display: inline-block; font-size: 0.875rem; text-transform: uppercase; letter-spacing: 0.05em;
  opacity: 0.7; margin-bottom: 0.5rem;
}
[data-block="hero"] .block-hero-eyebrow:empty { display: none; }
[data-block="hero"] .block-hero-heading { font-size: var(--type-h1, 1.75rem); margin: 0 0 var(--block-gap-tight, .75rem); font-weight: 700; line-height: 1.2; }
[data-block="hero"] .block-hero-sub     { font-size: var(--type-lead, 1.125rem); line-height: 1.5; opacity: 0.85; margin-bottom: 1.5rem; }
[data-block="hero"] .block-hero-media img { display:block; width: 100%; height: auto; object-fit:contain; border-radius: 0.5rem; }
[data-block="hero"] .block-hero-media:has(img[src=""]) { display: none; }
@media (max-width: 767px) {
  [data-block="hero"] .block-hero-inner { grid-template-columns: 1fr; gap: 2rem; }
  [data-block="hero"] .block-hero-media { order: 2 !important; }
  [data-block="hero"] .block-hero-text  { order: 1 !important; }
}
[data-block="hero"] .block-hero-actions { display: flex; gap: 0.75rem; flex-wrap: wrap; }
[data-block="hero"] .block-btn { display: inline-block; padding: 0.75rem 1.75rem; border-radius: 999px; font-weight: 600; text-decoration: none; }
[data-block="hero"] .block-btn-primary { background: var(--color-primary, #111); color: var(--color-primary-fg, #fff); }
[data-block="hero"] .block-btn-secondary { background: transparent; color: var(--color-primary, #111); box-shadow: inset 0 0 0 2px currentColor; }
[data-block="hero"] .block-btn:empty { display: none; }
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

/**
 * `cta` — call-to-action band. Heading + subheading + buttons, optionally
 * over an image background. Smaller than `hero`; lands between content
 * sections to direct the visitor toward the conversion action.
 */
const cta: BlockType = {
  id: 'core/cta',
  name: 'cta',
  label: 'CTA',
  icon: 'megaphone',
  category: 'content',
  container: false,
  // The band is the primary colour with on-primary text unless `background`
  // sets another; the primary button inverts it. The band itself (its
  // padding) takes a container style through `style_id`.
  parts: [
    { name: 'eyebrow', label: 'Eyebrow', selector: '.block-cta-eyebrow', target: 'text', color: 'on_primary', background: 'primary', background_field: 'background' },
    { name: 'heading', label: 'Heading', selector: '.block-cta-heading', target: 'heading', color: 'on_primary', background: 'primary', background_field: 'background' },
    { name: 'subheading', label: 'Subheading', selector: '.block-cta-sub', target: 'text', color: 'on_primary', background: 'primary', background_field: 'background' },
    { name: 'primary_button', label: 'Primary button', selector: '.block-btn-primary', target: 'button', color: 'primary', background: 'on_primary' },
    { name: 'secondary_button', label: 'Secondary button', selector: '.block-btn-secondary', target: 'button', color: 'on_primary', background: 'primary', background_field: 'background' },
    { name: 'actions', label: 'Button row', selector: '.block-cta-actions', target: 'container', decorative: true },
    { name: 'inner', label: 'Content', selector: '.block-cta-inner', target: 'container', decorative: true },
    { name: 'media', label: 'Image beside the text', selector: '.block-cta-media img', target: 'image', min_render_version: 16 },
  ],
  schema: [
    { name: 'style_id', type: 'style', label: 'CTA style', style_target: 'container', editor_group: 'content' },
    { name: 'eyebrow', type: 'text', label: 'Eyebrow' },
    { name: 'heading', type: 'text', label: 'Heading' },
    { name: 'heading_level', type: 'select', label: 'Heading level', options: ['h2', 'h3'], default: 'h2', min_render_version: 16 },
    { name: 'subheading', type: 'richtext', label: 'Subheading' },
    // Server-rendered button pair. The old `buttons` array relied on a
    // client-side hydration pipeline that never shipped (empty
    // data-buttons divs in production) — two explicit buttons cover the
    // real-world cases and render with zero JS. Leave a label empty to
    // hide that button.
    { name: 'primary_label', type: 'text', label: 'Primary button label' },
    { name: 'primary_url', type: 'url', label: 'Primary button link' },
    { name: 'secondary_label', type: 'text', label: 'Secondary button label' },
    { name: 'secondary_url', type: 'url', label: 'Secondary button link' },
    { name: 'background', type: 'color', label: 'Background color' },
    { name: 'text_color', type: 'color', label: 'Text color', min_render_version: 16 },
    surfaceToneField('Automatic measures the background colour (the primary colour when none is set); over a background video only an even darkening dark enough for white text counts. Choose Light or Dark when it cannot be measured, such as over a background image.'),
    { name: 'background_image', type: 'image', label: 'Background image' },
    { name: 'image_alt', type: 'text', label: 'Image alt text (image beside the text)', min_render_version: 16 },
    ...(['x', 'y'] as const).map((axis): FieldDefinition => ({
      name: `background_focal_${axis}`, label: `Background focal ${axis === 'x' ? 'horizontal' : 'vertical'} position (%)`,
      type: 'number', min: 0, max: 100, default: 50, css_unit: 'number', min_render_version: 16,
    })),
    { name: 'align', type: 'select', label: 'Alignment', options: ['left', 'center'], default: 'center', responsive: true },
    { name: 'width', type: 'select', label: 'Width', options: ['narrow', 'normal', 'wide'], default: 'normal', min_render_version: 14 },
    // Left and right place the background image beside the text from render version 16.
    { name: 'image_position', type: 'select', label: 'Image position', options: ['none', 'left', 'right', 'background'], default: 'none' },
  ],
  template: `<section data-block="cta" data-image-pos="{{image_position}}" style="--align:{{align}};--bg:{{background}};--bg-image:url({{background_image}})">
  <div class="block-cta-inner">
    <span class="block-cta-eyebrow">{{eyebrow}}</span>
    <h2 class="block-cta-heading">{{heading}}</h2>
    <div class="block-cta-sub">{{{subheading}}}</div>
    <div class="block-cta-actions">
      <a class="block-btn block-btn-primary" href="{{primary_url}}">{{primary_label}}</a>
      <a class="block-btn block-btn-secondary" href="{{secondary_url}}">{{secondary_label}}</a>
    </div>
  </div>
</section>`,
  styles: `
[data-block="cta"] {
  padding: 4rem 1.5rem; background: var(--bg, var(--color-primary, #111));
  color: var(--color-primary-fg, white); text-align: var(--align, center);
}
[data-block="cta"][data-image-pos="background"] { background-image: var(--bg-image); background-size: cover; background-position: center; }
[data-block="cta"] .block-cta-inner { max-width: 48rem; margin-inline: auto; }
[data-block="cta"][style*="--align:left"] .block-cta-inner { margin-inline: 0; max-width: 65rem; }
[data-block="cta"] .block-cta-eyebrow { display: inline-block; font-size: 0.875rem; text-transform: uppercase; letter-spacing: 0.05em; opacity: 0.7; margin-bottom: 0.5rem; }
[data-block="cta"] .block-cta-eyebrow:empty { display: none; }
[data-block="cta"] .block-cta-heading { font-size: clamp(1.5rem, 0.875rem + 2.5vw, 2.5rem); margin: 0 0 1rem; font-weight: 700; line-height: 1.2; }
[data-block="cta"] .block-cta-sub     { margin-bottom: 1.5rem; opacity: 0.85; }
[data-block="cta"] .block-cta-actions { display: flex; gap: 0.75rem; justify-content: var(--align-actions, center); flex-wrap: wrap; }
[data-block="cta"][style*="--align:left"] .block-cta-actions { justify-content: flex-start; }
[data-block="cta"] .block-btn { display: inline-block; padding: 0.75rem 1.75rem; border-radius: 999px; font-weight: 600; text-decoration: none; }
[data-block="cta"] .block-btn-primary { background: var(--color-primary-fg, #fff); color: var(--color-primary, #111); }
[data-block="cta"] .block-btn-secondary { background: transparent; color: inherit; box-shadow: inset 0 0 0 2px currentColor; }
[data-block="cta"] .block-btn:empty { display: none; }
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

// ─── Item-compatible blocks (designed for use inside repeaters) ─────────

/**
 * `testimonial` — single quote card with author + role + company. Designed
 * as an item-block so it tiles into a testimonials grid / carousel via
 * `repeater`. Renders fine standalone too.
 */
const testimonial: BlockType = {
  id: 'core/testimonial',
  name: 'testimonial',
  label: 'Testimonial',
  icon: 'quote',
  category: 'content',
  container: false,
  item_compatible: true,
  // Measured on the default card surface.
  parts: [
    { name: 'quote', label: 'Quote', selector: '.block-testimonial-quote', target: 'text', background: 'surface' },
    { name: 'rating', label: 'Rating', selector: '.block-testimonial-rating', target: 'text', background: 'surface', min_render_version: 7 },
    { name: 'attribution', label: 'Attribution row', selector: '.block-testimonial-cite', target: 'text', background: 'surface' },
    { name: 'avatar', label: 'Avatar', selector: '.block-testimonial-avatar', target: 'image' },
    { name: 'name', label: 'Name', selector: '.block-testimonial-name', target: 'text', background: 'surface' },
    { name: 'role', label: 'Role and company', selector: '.block-testimonial-role', target: 'text', background: 'surface' },
    { name: 'logo', label: 'Company logo', selector: '.block-testimonial-logo', target: 'image' },
  ],
  schema: [
    { name: 'style_id', type: 'style', label: 'Card style', style_target: 'container', editor_group: 'content' },
    { name: 'quote', type: 'richtext', label: 'Quote', required: true },
    { name: 'name', type: 'text', label: 'Name' },
    { name: 'role', type: 'text', label: 'Role / title' },
    { name: 'company', type: 'text', label: 'Company' },
    { name: 'avatar', type: 'image', label: 'Avatar' },
    { name: 'logo', type: 'image', label: 'Company logo' },
    { name: 'rating', type: 'number', label: 'Rating (0-5)', min: 0, max: 5 },
    { name: 'style', type: 'select', label: 'Style', options: ['card', 'bordered', 'minimal'], default: 'card' },
    { name: 'align', type: 'select', label: 'Alignment', options: ['center', 'start'], default: 'start', min_render_version: 16 },
    { ...pixels('avatar_size_px', 'Avatar size (px)', 16, 160), min_render_version: 16 },
    { name: 'background', type: 'color', label: 'Card background', min_render_version: 16 },
  ],
  template: `<figure data-block="testimonial" data-style="{{style}}">
  <blockquote class="block-testimonial-quote">{{{quote}}}</blockquote>
  <figcaption class="block-testimonial-cite">
    <img class="block-testimonial-avatar" src="{{avatar}}" alt="" />
    <div class="block-testimonial-meta">
      <span class="block-testimonial-name">{{name}}</span>
      <span class="block-testimonial-role">{{role}}<span class="block-testimonial-sep">, </span>{{company}}</span>
    </div>
    <img class="block-testimonial-logo" src="{{logo}}" alt="{{company}}" />
  </figcaption>
</figure>`,
  styles: `
[data-block="testimonial"] {
  margin: 0; padding: 1.5rem; line-height: 1.5;
  background: var(--color-bg-subtle, #f9fafb); border-radius: 0.75rem;
  display: flex; flex-direction: column; gap: 1rem;
}
[data-block="testimonial"][data-style="bordered"] { background: transparent; border: 1px solid currentColor; }
[data-block="testimonial"][data-style="minimal"]  { background: transparent; padding: 0.5rem 0; }
[data-block="testimonial"] .block-testimonial-quote { margin: 0; font-size: 1.125rem; }
[data-block="testimonial"] .block-testimonial-cite  { display: flex; gap: 0.75rem; align-items: center; font-size: 0.875rem; }
[data-block="testimonial"] .block-testimonial-avatar { width: 2.5rem; height: 2.5rem; border-radius: 50%; object-fit: cover; }
[data-block="testimonial"] .block-testimonial-avatar[src=""] { display: none; }
[data-block="testimonial"] .block-testimonial-meta  { display: flex; flex-direction: column; }
[data-block="testimonial"] .block-testimonial-name  { font-weight: 600; }
[data-block="testimonial"] .block-testimonial-role  { opacity: 0.7; }
[data-block="testimonial"] .block-testimonial-role:has(.block-testimonial-sep:empty) .block-testimonial-sep { display: none; }
[data-block="testimonial"] .block-testimonial-logo { max-height: 1.5rem; margin-left: auto; opacity: 0.6; }
[data-block="testimonial"] .block-testimonial-logo[src=""] { display: none; }
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

/**
 * `team_member` — person card. Photo + name + role + bio + socials. Item-
 * compatible so a team page is a `grid` (or `repeater + grid layout`) of
 * `team_member` items.
 */
const teamMember: BlockType = {
  id: 'core/team_member',
  name: 'team_member',
  label: 'Team Member',
  icon: 'user',
  category: 'content',
  container: false,
  item_compatible: true,
  parts: [
    { name: 'card', label: 'Card', selector: '.block-team-link', target: 'container' },
    { name: 'photo', label: 'Photo', selector: '.block-team-photo', target: 'image' },
    { name: 'body', label: 'Text panel', selector: '.block-team-body', target: 'container' },
    { name: 'name', label: 'Name', selector: '.block-team-name', target: 'heading' },
    { name: 'role', label: 'Role', selector: '.block-team-role', target: 'text' },
    { name: 'bio', label: 'Bio', selector: '.block-team-bio', target: 'text' },
    { name: 'socials', label: 'Social links list', selector: '.block-team-socials', target: 'list' },
    { name: 'social_link', label: 'Social link', selector: '.block-team-social', target: 'link', min_render_version: 4 },
  ],
  schema: [
    { name: 'name', type: 'text', label: 'Name', required: true },
    { name: 'role', type: 'text', label: 'Role' },
    { name: 'bio', type: 'richtext', label: 'Bio' },
    { name: 'photo', type: 'image', label: 'Photo' },
    { name: 'socials', type: 'array', label: 'Social links',
      fields: [
        { name: 'network', type: 'select', label: 'Network',
          options: ['twitter', 'linkedin', 'github', 'instagram', 'facebook', 'youtube', 'website', 'email'],
          option_labels: ['X (Twitter)', 'LinkedIn', 'GitHub', 'Instagram', 'Facebook', 'YouTube', 'Website', 'Email'] },
        { name: 'url', type: 'url', label: 'URL' },
      ] },
    { name: 'link', type: 'url', label: 'Profile link' },
    { name: 'layout', type: 'select', label: 'Layout', options: ['card', 'overlay', 'minimal'], default: 'card' },
    { name: 'heading_level', type: 'select', label: 'Heading level', options: ['h2', 'h3', 'h4', 'h5'], default: 'h3', min_render_version: 16 },
    { name: 'photo_aspect', type: 'select', label: 'Photo aspect', options: ['auto', 'landscape', 'square', 'portrait'], default: 'square', min_render_version: 16 },
    { name: 'align', type: 'select', label: 'Alignment', options: ['left', 'center'], default: 'center', min_render_version: 16 },
    { name: 'radius', type: 'select', label: 'Photo corner radius', options: ['none', 'md', 'lg', 'xl', 'full'], option_labels: ['None', 'Medium', 'Large', 'Extra large', 'Round'], default: 'md', min_render_version: 16 },
  ],
  template: `<div data-block="team_member" data-layout="{{layout}}">
  <a href="{{link}}" class="block-team-link">
    <img class="block-team-photo" src="{{photo}}" alt="{{name}}" />
    <div class="block-team-body">
      <h3 class="block-team-name">{{name}}</h3>
      <span class="block-team-role">{{role}}</span>
      <div class="block-team-bio">{{{bio}}}</div>
      <div class="block-team-socials" data-socials="{{socials}}"></div>
    </div>
  </a>
</div>`,
  // Version 4: social links render (outside the card link, so links never
  // nest), and the card is a link only when it has one.
  render_versions: [{ from: 4, template: `<div data-block="team_member" data-layout="{{layout}}">
  {{#link}}<a href="{{link}}" class="block-team-link">{{/link}}{{^link}}<div class="block-team-link">{{/link}}
    <img class="block-team-photo" src="{{photo}}" alt="{{name}}" />
    <div class="block-team-body">
      <h3 class="block-team-name">{{name}}</h3>
      <span class="block-team-role">{{role}}</span>
      <div class="block-team-bio">{{{bio}}}</div>
    </div>
  {{#link}}</a>{{/link}}{{^link}}</div>{{/link}}
  {{#socials}}<ul class="block-team-socials">{{#each socials}}<li>{{#link url class="block-team-social"}}{{network}}{{/link}}</li>{{/each}}</ul>{{/socials}}
</div>` }],
  styles: `
[data-block="team_member"] { text-align: center; }
[data-block="team_member"] .block-team-link { color: inherit; text-decoration: none; display: block; }
[data-block="team_member"] .block-team-link[href=""] { pointer-events: none; }
[data-block="team_member"] .block-team-photo { width: 100%; aspect-ratio: 1; object-fit: cover; border-radius: 0.5rem; margin-bottom: 0.75rem; background: var(--color-bg-subtle, #f3f4f6); }
[data-block="team_member"] .block-team-photo[src=""] { display: none; }
[data-block="team_member"] .block-team-name { margin: 0 0 0.125rem; font-size: 1.125rem; font-weight: 600; }
[data-block="team_member"] .block-team-role { display: block; opacity: 0.65; font-size: 0.875rem; margin-bottom: 0.5rem; }
[data-block="team_member"] .block-team-bio { font-size: 0.875rem; line-height: 1.5; opacity: 0.85; }
[data-block="team_member"][data-layout="minimal"] .block-team-bio    { display: none; }
[data-block="team_member"][data-layout="overlay"] { position: relative; }
[data-block="team_member"][data-layout="overlay"] .block-team-body  {
  position: absolute; inset: auto 0 0 0; padding: 1rem; background: linear-gradient(transparent, rgba(0,0,0,0.7));
  color: white; text-align: left;
}
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

/**
 * `pricing_plan` — single plan in a pricing table. Designed as an item-
 * block so the pricing table is a `grid` of plans, with one optionally
 * `highlight`ed.
 */
const pricingPlan: BlockType = {
  id: 'core/pricing_plan',
  name: 'pricing_plan',
  label: 'Pricing Plan',
  icon: 'badge-dollar',
  category: 'content',
  container: false,
  item_compatible: true,
  parts: [
    { name: 'badge', label: 'Badge', selector: '.block-pricing-badge', target: 'text', color: 'on_primary', background: 'primary' },
    { name: 'name', label: 'Plan name', selector: '.block-pricing-name', target: 'heading' },
    { name: 'price', label: 'Price', selector: '.block-pricing-price', target: 'text' },
    { name: 'amount', label: 'Amount', selector: '.block-pricing-amount', target: 'text' },
    { name: 'period', label: 'Period', selector: '.block-pricing-period', target: 'text' },
    { name: 'description', label: 'Tagline', selector: '.block-pricing-description', target: 'text' },
    { name: 'features', label: 'Feature list', selector: '.block-pricing-features', target: 'list' },
    { name: 'included_feature', label: 'Included feature', selector: '.block-pricing-features li[data-included="true"]', target: 'text', min_render_version: 4 },
    { name: 'excluded_feature', label: 'Excluded feature', selector: '.block-pricing-features li[data-included="false"]', target: 'text', min_render_version: 4 },
    { name: 'button', label: 'Button', selector: '.block-pricing-cta', target: 'button', color: 'on_primary', background: 'primary' },
  ],
  schema: [
    { name: 'style_id', type: 'style', label: 'Card style', style_target: 'container', editor_group: 'content' },
    { name: 'name', type: 'text', label: 'Plan name', required: true },
    { name: 'price', type: 'text', label: 'Price' },
    { name: 'period', type: 'text', label: 'Period (e.g. /month)' },
    { name: 'description', type: 'text', label: 'Tagline' },
    { name: 'features', type: 'array', label: 'Features',
      fields: [
        { name: 'text', type: 'text', label: 'Text' },
        { name: 'included', type: 'boolean', label: 'Included', default: true },
      ] },
    { name: 'cta_label', type: 'text', label: 'Button label', default: 'Get started', ui_text: 'get_started' },
    { name: 'cta_href', type: 'url', label: 'Button link' },
    { name: 'highlight', type: 'boolean', label: 'Highlight this plan' },
    { name: 'badge', type: 'text', label: 'Badge (e.g. "Most popular")' },
    { name: 'heading_level', type: 'select', label: 'Heading level', options: ['h2', 'h3', 'h4', 'h5'], default: 'h3', min_render_version: 16 },
    { name: 'background', type: 'color', label: 'Card background', min_render_version: 16 },
  ],
  template: `<div data-block="pricing_plan" data-highlight="{{highlight}}">
  <span class="block-pricing-badge">{{badge}}</span>
  <h3 class="block-pricing-name">{{name}}</h3>
  <div class="block-pricing-price"><span class="block-pricing-amount">{{price}}</span><span class="block-pricing-period">{{period}}</span></div>
  <p class="block-pricing-description">{{description}}</p>
  <ul class="block-pricing-features" data-features="{{features}}"></ul>
  <a href="{{cta_href}}" class="block-pricing-cta">{{cta_label}}</a>
</div>`,
  // Version 4 renders the feature list; excluded features are marked.
  render_versions: [{ from: 4, template: `<div data-block="pricing_plan" data-highlight="{{highlight}}">
  <span class="block-pricing-badge">{{badge}}</span>
  <h3 class="block-pricing-name">{{name}}</h3>
  <div class="block-pricing-price"><span class="block-pricing-amount">{{price}}</span><span class="block-pricing-period">{{period}}</span></div>
  <p class="block-pricing-description">{{description}}</p>
  <ul class="block-pricing-features">{{#each features}}<li data-included="{{feature_included}}">{{text}}</li>{{/each}}</ul>
  <a href="{{cta_href}}" class="block-pricing-cta">{{cta_label}}</a>
</div>` }],
  styles: `
[data-block="pricing_plan"] {
  padding: 2rem 1.5rem; border-radius: 0.75rem; border: 1px solid rgba(0,0,0,0.1);
  display: flex; flex-direction: column; gap: 0.75rem; background: var(--color-bg, white);
}
[data-block="pricing_plan"][data-highlight="true"] { border-color: var(--color-primary, #111); border-width: 2px; box-shadow: 0 4px 12px rgba(0,0,0,0.05); }
[data-block="pricing_plan"] .block-pricing-badge { display: inline-block; font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.05em; background: var(--color-primary, #111); color: var(--color-primary-fg, white); padding: 0.125rem 0.5rem; border-radius: 0.25rem; align-self: flex-start; }
[data-block="pricing_plan"] .block-pricing-badge:empty { display: none; }
[data-block="pricing_plan"] .block-pricing-name { margin: 0; font-size: 1.25rem; font-weight: 600; }
[data-block="pricing_plan"] .block-pricing-price { font-size: 2rem; font-weight: 700; line-height: 1; margin: 0.25rem 0; }
[data-block="pricing_plan"] .block-pricing-period { font-size: 1rem; opacity: 0.6; font-weight: 400; }
[data-block="pricing_plan"] .block-pricing-description { margin: 0; opacity: 0.7; }
[data-block="pricing_plan"] .block-pricing-description:empty { display: none; }
[data-block="pricing_plan"] .block-pricing-features { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 0.5rem; }
[data-block="pricing_plan"] .block-pricing-cta {
  margin-top: auto; padding: 0.75rem 1.5rem; text-align: center; border-radius: 0.375rem;
  background: var(--color-primary, #111); color: var(--color-primary-fg, white);
  text-decoration: none; font-weight: 600;
}
[data-block="pricing_plan"] .block-pricing-cta[href=""] { display: none; }
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

/**
 * `post_card` — heading + excerpt + image + date + author + link. The
 * canonical item for blog/news/article listings. Field names mirror the
 * Page / Collection item shape so the repeater can auto-bind to a
 * collection source in Phase 4.
 */
const postCard: BlockType = {
  id: 'core/post_card',
  name: 'post_card',
  label: 'Post Card',
  icon: 'newspaper',
  category: 'content',
  container: false,
  item_compatible: true,
  parts: [
    { name: 'image', label: 'Image or placeholder', selector: '.block-postcard-image', target: 'image' },
    { name: 'image_link', label: 'Image link', selector: '.block-postcard-media > .block-postcard-link', target: 'link', decorative: true },
    { name: 'placeholder_icon', label: 'Placeholder icon', selector: '.block-postcard-placeholder > span', target: 'text', decorative: true },
    { name: 'title', label: 'Title', selector: '.block-postcard-title', target: 'heading', background_field: 'background' },
    { name: 'title_link', label: 'Title link', selector: '.block-postcard-title > .block-postcard-link', target: 'link', background_field: 'background' },
    { name: 'title_icon', label: 'Title icon', selector: '.block-postcard-title-icon', target: 'text', decorative: true },
    { name: 'excerpt', label: 'Excerpt', selector: '.block-postcard-excerpt', target: 'text', background_field: 'background' },
    { name: 'meta', label: 'Date and author', selector: '.block-postcard-meta', target: 'text', background_field: 'background' },
    { name: 'action', label: 'Page action link', selector: '.block-postcard-action', target: 'link', background_field: 'background' },
    { name: 'download', label: 'Download link', selector: '.block-postcard-download', target: 'link', color: 'primary', background_field: 'background' },
    { name: 'media', label: 'Image frame', selector: '.block-postcard-media', target: 'container', decorative: true },
    { name: 'body', label: 'Text panel', selector: '.block-postcard-body', target: 'container', decorative: true },
    { name: 'date', label: 'Date', selector: '.block-postcard-date', target: 'text', background_field: 'background' },
    { name: 'author', label: 'Author', selector: '.block-postcard-author', target: 'text', background_field: 'background' },
    { name: 'actions', label: 'Action row', selector: '.block-postcard-actions', target: 'container', decorative: true },
  ],
  schema: [
    { name: 'style_id', type: 'style', label: 'Card style', style_target: 'container', editor_group: 'content' },
    { name: 'title', type: 'text', label: 'Title' },
    { name: 'excerpt', type: 'text', label: 'Excerpt' },
    { name: 'image', type: 'image', label: 'Featured image' },
    { name: 'date', type: 'date', label: 'Date' },
    { name: 'href', type: 'url', label: 'Link' },
    { name: 'author', type: 'text', label: 'Author' },
    { name: 'title_field', type: 'text', label: 'Title field', default: 'title' },
    { name: 'excerpt_field', type: 'text', label: 'Excerpt field', default: 'excerpt' },
    { name: 'image_field', type: 'text', label: 'Image field', default: 'image' },
    { name: 'image_alt', type: 'text', label: 'Image description (empty for a decorative image)' },
    { name: 'image_alt_field', type: 'text', label: 'Image alt field', default: 'image_alt' },
    // Render version 36: Pages carry date_published; published_at matched no Page, so a card in a list showed no date.
    { name: 'date_field', type: 'text', label: 'Date field', versioned_default: { render_version: POST_CARD_DATE_FIELD_RENDER_VERSION, before: 'published_at', from: 'date_published' }, help: 'The field of the listed item that holds the card date. Pages keep their publication date in date_published. The date is shown in the page language in the site\'s date format (the site setting date_format: medium, long, numeric, iso or a pattern such as "D MMMM YYYY").' },
    { name: 'author_field', type: 'text', label: 'Author field', default: 'author' },
    { name: 'href_field', type: 'text', label: 'Link field', default: 'url' },
    { name: 'heading_level', type: 'select', label: 'Heading level', options: ['h2', 'h3', 'h4'], default: 'h3' },
    { name: 'download_url_field', type: 'text', label: 'Download URL field' },
    { name: 'title_link', type: 'boolean', label: 'Link the title', default: true },
    { name: 'download_behavior', type: 'select', label: 'Download link behavior', options: ['navigate', 'download'], default: 'navigate' },
    { name: 'download_label', type: 'text', label: 'Download label', default: 'Download PDF', ui_text: 'download_pdf' },
    { name: 'show_image', type: 'boolean', label: 'Show image', default: true },
    { name: 'missing_image', type: 'select', label: 'When the image is missing', options: ['omit', 'placeholder'], option_labels: ['Leave the image out', 'Show a placeholder'], default: 'omit' },
    { name: 'placeholder_icon', type: 'icon', label: 'Placeholder icon (optional)' },
    { name: 'placeholder_background', type: 'color', label: 'Placeholder background' },
    { name: 'placeholder_color', type: 'color', label: 'Placeholder icon color' },
    pixels('placeholder_icon_size_px', 'Placeholder icon size (px)', 8, 160),
    { name: 'show_excerpt', type: 'boolean', label: 'Show excerpt', default: true },
    { name: 'show_date', type: 'boolean', label: 'Show date', default: true },
    { name: 'show_author', type: 'boolean', label: 'Show author', default: false },
    // From render version 36: a logo list shows the image alone; the title names the image link instead.
    { name: 'title_display', type: 'select', label: 'Title', options: ['always', 'without_image'], option_labels: ['Always show the title', 'Only when the card has no image'], default: 'always' },
    // No stored default: contain before render version 33, cover from it, so a row of cards with portrait and landscape pictures lines up.
    { name: 'image_fit', type: 'select', label: 'Image fit', options: ['contain', 'cover'], versioned_default: { render_version: POST_CARD_IMAGE_DEFAULTS_RENDER_VERSION, before: 'contain', from: 'cover' }, responsive: true, responsive_css: { contain:'--card-image-fit:contain !important;', cover:'--card-image-fit:cover !important;' } },
    ...focalPointFields,
    // No stored default: auto before render version 33, landscape (16:9) from it.
    { name: 'image_aspect', type: 'select', label: 'Image aspect', options: ['auto', 'landscape', 'square', 'portrait'], versioned_default: { render_version: POST_CARD_IMAGE_DEFAULTS_RENDER_VERSION, before: 'auto', from: 'landscape' }, responsive: true, responsive_css: Object.fromEntries(Object.entries({auto:'auto',landscape:'16/9',square:'1',portrait:'3/4'}).map(([key,value])=>[key,`--card-image-aspect:${value} !important;--card-placeholder-aspect:${key==='auto'?'16/9':value} !important;`])) },
    { name: 'whole_card_link', type: 'boolean', label: 'Link the entire card (without secondary actions)', default: false },
    { name: 'layout', type: 'select', label: 'Card direction', options: ['column', 'row'], default: 'column', responsive: true, responsive_css: { column: '--card-direction:column !important;--card-media-width:100% !important;', row: '--card-direction:row !important;--card-media-width:calc(var(--image_width_percent,40) * 1%) !important;' } },
    { name: 'image_width_percent', type: 'number', label: 'Horizontal image width (%)', min: 10, max: 70, css_unit: 'number', responsive: true, default: 40 },
    { name: 'image_sizing', type: 'select', label: 'Image height mode', options: ['auto', 'intrinsic', 'fixed', 'stretch'], default: 'auto', responsive: true, responsive_css: Object.fromEntries(Object.entries(postCardImageSizing).map(([mode, css]) => [mode, css.replaceAll(";", " !important;")])) },
    pixels('image_height_px', 'Image height (px)', 40, 1200),
    pixels('title_size_px', 'Title size (px)', 12, 96),
    { name: 'title_line_height', type: 'number', label: 'Title line height', min: 1, max: 2.5, css_unit: 'number', responsive: true },
    { name: 'title_weight', type: 'select', label: 'Title weight', options: ['400', '500', '600', '700'], default: '600', responsive: true },
    { name: 'background', type: 'color', label: 'Panel background' },
    { name: 'border_color', type: 'color', label: 'Card border color' },
    { name: 'hover_background', type: 'color', label: 'Interactive card background' },
    { name: 'hover_border_color', type: 'color', label: 'Interactive card border' },
    { name: 'hover_color', type: 'color', label: 'Interactive card text' },
    pixels('border_width_px', 'Card border width (px)', 0, 20),
    { name: 'title_font', type: 'select', label: 'Title font', options: ['heading', 'body', 'mono', 'inherit'], default: 'heading' },
    pixels('body_padding_x_px', 'Panel horizontal padding (px)', 0, 100),
    pixels('body_padding_y_px', 'Panel vertical padding (px)', 0, 100),
    pixels('body_padding_px', 'Panel padding (px)', 0, 100),
    pixels('radius_px', 'Corner radius (px)', 0, 100),
    { name: 'shadow', type: 'select', label: 'Shadow', options: ['default', 'none', 'subtle'], default: 'default' },
    { name: 'action_label', type: 'text', label: 'Separate page action label (optional)' },
    { name: 'actions_direction', type: 'select', label: 'Action layout', options: ['column', 'row'], default: 'column', responsive: true },
    { name: 'actions_align', type: 'select', label: 'Action cross-axis alignment', options: ['start', 'center', 'end', 'stretch'], default: 'start', responsive: true },
    { name: 'download_width', type: 'select', label: 'Download width', options: ['auto', 'fill', 'full'], default: 'auto', responsive: true, responsive_css: {
      auto: '--download-flex:0 1 auto !important;--download-width:auto !important;--download-align:auto !important;',
      fill: '--download-flex:1 1 auto !important;--download-width:auto !important;--download-align:auto !important;',
      full: '--download-flex:0 0 auto !important;--download-width:100% !important;--download-align:stretch !important;',
    } },
    pixels('download_size_px', 'Download text size (px)', 10, 60),
    { name: 'download_weight', type: 'select', label: 'Download text weight', options: ['400', '500', '600', '700'], responsive: true },
    { name: 'download_color', type: 'color', label: 'Download text and border color' },
    { name: 'download_hover_background', type: 'color', label: 'Interactive download background' },
    { name: 'download_hover_color', type: 'color', label: 'Interactive download text' },
    pixels('download_border_width_px', 'Download border width (px)', 0, 20),
    pixels('download_radius_px', 'Download corner radius (px)', 0, 100),
    pixels('download_padding_x_px', 'Download horizontal padding (px)', 0, 100),
    pixels('download_padding_y_px', 'Download vertical padding (px)', 0, 100),
    pixels('actions_gap_px', 'Action gap (px)', 0, 100),
    pixels('action_size_px', 'Action text size (px)', 10, 60),
    { name: 'action_weight', type: 'select', label: 'Action weight', options: ['400', '500', '600', '700'], default: '600', responsive: true },
    pixels('body_gap_px', 'Panel gap (px)', 0, 100),
    { name: 'title_icon', type: 'icon', label: 'Title icon (optional)' },
    pixels('title_icon_size_px', 'Title icon size (px)', 8, 96),
    pixels('title_icon_gap_px', 'Title icon gap (px)', 0, 100),
    { name: 'title_icon_color', type: 'color', label: 'Title icon color' },
    { name: 'download_style', type: 'select', label: 'Download appearance', options: ['link', 'outline'], default: 'link' },
    { name: 'appearance', type: 'select', label: 'Appearance', options: ['plain', 'card'], default: 'plain' },
    // Render version 36: the feedback a linked card gives on hover and tap. Automatic keeps the box on a card
    // with a panel or its own hover colours and underlines the title on a plain card.
    { name: 'hover_effect', type: 'select', label: 'Hover effect', options: ['auto', 'none', 'underline', 'background', 'border'],
      option_labels: ['Automatic (a card with a panel or hover colours: background and border; a plain card: underlined title)', 'None', 'Underline the title', 'Background', 'Border'],
      default: 'auto', min_render_version: CARD_HOVER_RENDER_VERSION,
      help: 'What a linked card shows when it is hovered or tapped. Keyboard focus always shows a focus ring.' },
  ],
  template: `<article data-block="post_card" style="--card-direction:{{layout}};--card-media-width:{{card_media_width}};--title_weight:{{title_weight}};--actions_direction:{{actions_direction}};--action_weight:{{action_weight}};--title_icon_color:{{title_icon_color}};--card-bg:{{background}};--card-border-color:{{border_color}};--actions_align:{{actions_align}};--download_weight:{{download_weight}};--download-color:{{download_color}};--card-hover-bg:{{hover_background}};--card-hover-border:{{hover_border_color}};--card-hover-fg:{{hover_color}};--download-hover-bg:{{download_hover_background}};--download-hover-fg:{{download_hover_color}};{{post_card_sizing_css}}{{post_card_download_css}}" data-title-font="{{title_font}}" data-whole="{{card_whole_link}}" data-interactive="{{card_interactive}}" data-shadow="{{shadow}}" data-download="{{download_style}}" data-fit="{{image_fit}}" data-appearance="{{appearance}}" data-aspect="{{image_aspect}}" data-img="{{show_image}}" data-exc="{{show_excerpt}}" data-date="{{show_date}}" data-author="{{show_author}}">
  {{{post_card_image_html}}}
  <div class="block-postcard-body">
      <{{=heading_level}} class="block-postcard-title">{{{post_card_title_html}}}</{{=heading_level}}>
      <p class="block-postcard-excerpt">{{excerpt}}</p>
      <div class="block-postcard-meta">
        <time class="block-postcard-date">{{date}}</time>
        <span class="block-postcard-author">{{author}}</span>
      </div>
      <div class="block-postcard-actions">{{{post_card_action_html}}}{{{post_card_download_html}}}</div>
  </div>
</article>`,
  styles: `
[data-block="post_card"] { display: flex; flex-direction:var(--card-direction,column); gap:0.75rem; border:var(--border_width_px,0px) solid var(--card-border-color,transparent);min-width:0; position:relative; }
[data-block="post_card"][data-title-font="mono"] .block-postcard-title { font-family:var(--font-mono,monospace); }
[data-block="post_card"][data-appearance="card"] { background:var(--card-bg,var(--color-background,#fff)); border-radius:var(--radius_px,0.5rem); overflow:hidden; box-shadow:0 2px 8px rgb(0 0 0 / 12%); gap:0; }
[data-block="post_card"][data-appearance="card"] .block-postcard-image { display:block; margin:0; border-radius:0; }
[data-block="post_card"][data-appearance="card"] .block-postcard-body { padding:var(--body_padding_y_px,var(--body_padding_px,var(--card-padding,1rem))) var(--body_padding_x_px,var(--body_padding_px,var(--card-padding,1rem))); }
[data-block="post_card"][data-appearance="card"] .block-postcard-title { font-size:var(--title_size_px,1rem); }
[data-block="post_card"][data-date="false"][data-author="false"] .block-postcard-meta { display:none; }
[data-block="post_card"] .block-postcard-link { color: inherit; text-decoration: none; }
[data-block="post_card"] .block-postcard-link:focus-visible,
[data-block="post_card"] .block-postcard-download:focus-visible { outline: 2px solid var(--color-primary, currentColor); outline-offset: 3px; }
[data-block="post_card"] { --card-image-fit:contain;--card-image-aspect:auto; }
[data-block="post_card"] .block-postcard-image { object-position:calc(var(--focal_x,50) * 1%) calc(var(--focal_y,50) * 1%); display:block;position:var(--card-image-position,static);inset:0;width:100%;height:var(--card-image-height,var(--image_height_px,auto)); object-fit:var(--card-image-fit,contain); border-radius: 0.5rem; background: var(--color-bg-subtle, #f3f4f6); }
[data-block="post_card"]:where(:not([data-aspect="auto"], [data-aspect=""]), [data-responsive-aspect]) .block-postcard-image { aspect-ratio:var(--card-image-aspect,auto); }
[data-block="post_card"][data-fit="cover"] { --card-image-fit:cover; }
[data-block="post_card"][data-aspect="landscape"] { --card-image-aspect:16/9; }
[data-block="post_card"][data-aspect="square"] { --card-image-aspect:1; }
[data-block="post_card"][data-aspect="portrait"] { --card-image-aspect:3/4; }
[data-block="post_card"][data-aspect="square"] { --card-placeholder-aspect:1; }
[data-block="post_card"][data-aspect="portrait"] { --card-placeholder-aspect:3/4; }
[data-block="post_card"] .block-postcard-image.block-postcard-placeholder { display:grid;place-items:center;aspect-ratio:var(--card-placeholder-aspect,16/9);background:var(--placeholder-bg,var(--color-bg-subtle,#f3f4f6));color:var(--placeholder-fg,currentColor); }
[data-block="post_card"] .block-postcard-placeholder > span { display:flex;align-items:center;justify-content:center;font-size:var(--placeholder_icon_size_px,48px);line-height:1; }
[data-block="post_card"] .block-postcard-placeholder svg { width:1em;height:1em; }
[data-block="post_card"] .block-postcard-body { display:flex;flex:1;flex-direction:column;gap:var(--body_gap_px,0.65rem);min-width:0;padding:var(--body_padding_y_px,var(--body_padding_px,0)) var(--body_padding_x_px,var(--body_padding_px,0)); }
[data-block="post_card"] .block-postcard-title { margin: 0; font-size:var(--title_size_px,1.25rem);font-weight:var(--title_weight,600);line-height:var(--title_line_height,1.3); }
[data-block="post_card"] .block-postcard-excerpt { margin: 0; line-height: 1.5; }
[data-block="post_card"][data-exc="false"]     .block-postcard-excerpt { display: none; }
[data-block="post_card"] .block-postcard-meta  { font-size: 0.875rem; display: flex; gap: 0.75rem; }
[data-block="post_card"][data-date="false"]    .block-postcard-date    { display: none; }
[data-block="post_card"][data-author="false"]  .block-postcard-author  { display: none; }
[data-block="post_card"] .block-postcard-download { align-self:var(--download-align,auto);flex:var(--download-flex,0 1 auto);width:var(--download-width,auto);text-align:center;overflow-wrap:anywhere;color:var(--download-color,inherit); }
[data-block="post_card"] .block-postcard-media { position:relative;align-self:stretch;flex:none; width:var(--card-media-width,100%); min-width:0; }
[data-block="post_card"] .block-postcard-media > a { display:block; }
[data-block="post_card"] :is(.block-postcard-excerpt,.block-postcard-date,.block-postcard-author):empty { display:none; }
[data-block="post_card"] .block-postcard-meta:not(:has(:is(time,span):not(:empty))) { display:none; }
[data-block="post_card"][data-whole="true"] { isolation:isolate; }
[data-block="post_card"][data-whole="true"] .block-postcard-title > a::after { content:'';position:absolute;inset:0;z-index:1; }
[data-block="post_card"][data-whole="true"]:has(a:focus-visible) { outline:2px solid currentColor;outline-offset:3px; }
[data-block="post_card"][data-shadow="none"] { box-shadow:none; }
[data-block="post_card"][data-shadow="subtle"] { box-shadow:0 2px 8px rgb(0 0 0 / 12%); }
[data-block="post_card"][data-download="outline"] .block-postcard-download { border:var(--download_border_width_px,1px) solid currentColor;padding:var(--download_padding_y_px,.55rem) var(--download_padding_x_px,.8rem);border-radius:var(--download_radius_px,4px);text-decoration:none; }
[data-block="post_card"] .block-postcard-actions { display:flex;flex-direction:var(--actions_direction,column);flex-wrap:wrap;align-items:var(--actions_align,start);gap:var(--actions_gap_px,.65rem); }
[data-block="post_card"][data-download="link"] .block-postcard-download { text-decoration:underline;text-underline-offset:.15em; }
[data-block="post_card"] .block-postcard-actions a { min-height:44px;display:inline-flex;align-items:center;justify-content:center; }
[data-block="post_card"] .block-postcard-actions a:hover { text-decoration:underline;text-decoration-thickness:2px; }
[data-block="post_card"] .block-postcard-actions:empty { display:none; }
[data-block="post_card"] .block-postcard-actions a { font-size:var(--action_size_px,inherit);font-weight:var(--action_weight,600); }
[data-block="post_card"] .block-postcard-actions .block-postcard-download { font-size:var(--download_size_px,var(--action_size_px,inherit));font-weight:var(--download_weight,var(--action_weight,600)); }
[data-block="post_card"][data-title-font="body"] .block-postcard-title { font-family:var(--font-body,inherit); }
[data-block="post_card"][data-title-font="heading"] .block-postcard-title { font-family:var(--font-heading,inherit); }
[data-block="post_card"][data-title-font="inherit"] .block-postcard-title { font-family:inherit; }
[data-block="post_card"] .block-postcard-actions a:focus-visible { outline:2px solid currentColor;outline-offset:3px; }
[data-block="post_card"] .block-postcard-title:has(> .block-postcard-title-icon),
[data-block="post_card"] .block-postcard-title:has(.block-postcard-title-icon) > a { display:flex;align-items:center;gap:var(--title_icon_gap_px,12px); }
[data-block="post_card"] .block-postcard-title-icon { display:inline-flex;flex:none;font-size:var(--title_icon_size_px,24px);line-height:1;color:var(--title_icon_color,currentColor); }
[data-block="post_card"] .block-postcard-title-icon svg { width:1em;height:1em; }
/* Feedback never changes geometry or translates adjacent hit targets. */
[data-block="post_card"][data-interactive="true"] { transition:background-color 160ms,color 160ms,outline-color 160ms; }
@media (hover:hover) {
  [data-block="post_card"][data-interactive="true"]:hover { background:var(--card-hover-bg);color:var(--card-hover-fg,inherit);outline:1px solid var(--card-hover-border);outline-offset:-1px; }
  [data-block="post_card"][data-download="outline"] .block-postcard-download:hover { background:var(--download-hover-bg);color:var(--download-hover-fg);border-color:var(--download-color);text-decoration:none; }
}
[data-block="post_card"][data-interactive="true"]:has(a:active),
[data-block="post_card"][data-interactive="true"]:has(a:focus-visible) { background:var(--card-hover-bg);color:var(--card-hover-fg,inherit);outline:2px solid var(--card-hover-border);outline-offset:-2px; }
[data-block="post_card"][data-download="outline"] .block-postcard-download { transition:background-color 160ms,color 160ms; }
[data-block="post_card"][data-download="outline"] .block-postcard-download:is(:active,:focus-visible) { background:var(--download-hover-bg);color:var(--download-hover-fg);border-color:var(--download-color);text-decoration:none; }
[data-block="post_card"] .block-postcard-download:focus-visible { outline:2px solid var(--download-color,currentColor);outline-offset:2px; }
@media (prefers-reduced-motion:reduce) {
  [data-block="post_card"][data-interactive="true"], [data-block="post_card"] .block-postcard-download { transition:none; }
}

`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

/**
 * `logo_item` — minimal image cell for client logos. Tiles into a row /
 * carousel of "trusted by" logos. Greyscale by default; hover removes it.
 */
const logoItem: BlockType = {
  id: 'core/logo_item',
  name: 'logo_item',
  label: 'Logo',
  icon: 'image-square',
  category: 'media',
  container: false,
  item_compatible: true,
  parts: [
    { name: 'logo', label: 'Logo image', selector: '.block-logo-link img', target: 'image' },
  ],
  schema: [
    { name: 'src', type: 'image', label: 'Logo image', required: true },
    { name: 'alt', type: 'text', label: 'Alt text' },
    { name: 'link', type: 'url', label: 'Link to' },
    { name: 'grayscale', type: 'boolean', label: 'Greyscale (hover to remove)', default: true },
    { ...pixels('height_px', 'Logo height (px)', 16, 240), min_render_version: 16 },
    // Render version 36: the link's relationship and new tab, as on an Image block.
    { name: 'link_rel', type: 'text', label: 'Link relationship (e.g. nofollow sponsored)', min_render_version: LOGO_CLOUD_SOURCES_RENDER_VERSION },
    { name: 'new_tab', type: 'boolean', label: 'Open link in new tab', default: false, min_render_version: LOGO_CLOUD_SOURCES_RENDER_VERSION },
  ],
  template: `<div data-block="logo_item" data-grayscale="{{grayscale}}">
  <a href="{{link}}" class="block-logo-link"><img src="{{src}}" alt="{{alt}}" loading="lazy" /></a>
</div>`,
  styles: `
[data-block="logo_item"] { display: flex; align-items: center; justify-content: center; min-height: 4rem; }
[data-block="logo_item"] .block-logo-link { display: block; line-height: 0; }
[data-block="logo_item"] .block-logo-link[href=""] { pointer-events: none; }
[data-block="logo_item"] img { max-width: 100%; max-height: 3rem; width: auto; transition: filter 0.2s, opacity 0.2s; }
[data-block="logo_item"][data-grayscale="true"] img { filter: grayscale(1); opacity: 0.6; }
[data-block="logo_item"][data-grayscale="true"] img:hover { filter: none; opacity: 1; }
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

/**
 * `step_card` — numbered step in a process / how-it-works section. Item-
 * compatible so a process is a `grid` of `step_card` items.
 */
const stepCard: BlockType = {
  id: 'core/step_card',
  name: 'step_card',
  label: 'Step Card',
  icon: 'list-ordered',
  category: 'content',
  container: false,
  item_compatible: true,
  parts: [
    { name: 'marker', label: 'Number and icon row', selector: '.block-step-marker', target: 'container', decorative: true },
    { name: 'number', label: 'Step number', selector: '.block-step-number', target: 'text', color: 'on_primary', background: 'primary' },
    { name: 'icon', label: 'Icon', selector: '.block-step-icon', target: 'text', decorative: true },
    { name: 'title', label: 'Title', selector: '.block-step-title', target: 'heading' },
    { name: 'text', label: 'Description', selector: '.block-step-text', target: 'text' },
  ],
  schema: [
    { name: 'style_id', type: 'style', label: 'Card style', style_target: 'container', editor_group: 'content' },
    { name: 'number', type: 'text', label: 'Step number / label' },
    { name: 'icon', type: 'icon', label: 'Icon' },
    { name: 'title', type: 'text', label: 'Title', required: true },
    { name: 'text', type: 'richtext', label: 'Description' },
    { name: 'heading_level', type: 'select', label: 'Heading level', options: ['h2', 'h3', 'h4', 'h5'], default: 'h3', min_render_version: 16 },
    { name: 'layout', type: 'select', label: 'Layout', options: ['icon-top', 'icon-left'], option_labels: ['Number and icon above the title', 'Number and icon beside the title'], default: 'icon-top', min_render_version: 16 },
    { name: 'align', type: 'select', label: 'Alignment', options: ['left', 'center'], default: 'left', min_render_version: 16 },
    { ...pixels('icon_size_px', 'Icon size (px)', 12, 160), min_render_version: 16 },
  ],
  template: `<div data-block="step_card">
  <div class="block-step-marker"><span class="block-step-number">{{number}}</span><span class="block-step-icon" data-icon="{{icon}}">{{{icon_svg}}}</span></div>
  <h3 class="block-step-title">{{title}}</h3>
  <div class="block-step-text">{{{text}}}</div>
</div>`,
  styles: `
[data-block="step_card"] { display: flex; flex-direction: column; gap: 0.5rem; }
[data-block="step_card"] .block-step-marker { display: flex; align-items: center; gap: 0.5rem; }
[data-block="step_card"] .block-step-number {
  display: inline-flex; align-items: center; justify-content: center;
  width: 2.5rem; height: 2.5rem; border-radius: 50%;
  background: var(--color-primary, #111); color: var(--color-primary-fg, white);
  font-weight: 700; font-size: 1.125rem;
}
[data-block="step_card"] .block-step-number:empty { display: none; }
[data-block="step_card"] .block-step-icon  { font-size: 1.5rem; }
[data-block="step_card"] .block-step-title { margin: 0.5rem 0 0; font-size: 1.125rem; font-weight: 600; line-height: 1.3; }
[data-block="step_card"] .block-step-text  { line-height: 1.5; opacity: 0.85; }
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

// ─── Interactive blocks ──────────────────────────────────────────────────

/**
 * A page whose block scripts will run shows the folded navigation from the first paint (block-enhancement.ts):
 * the button, and the list closed until the script runs (it then closes it with `hidden`). `data-enhanced="false"`
 * keeps the open list. Same specificity as `[data-enhanced="true"]`.
 */
const NAVIGATION_ENHANCED = `:is([data-enhanced="true"],${EXPECTS_ENHANCEMENT})`;
const NAVIGATION_EXPECTED = `:where([${BLOCK_SCRIPTS_FLAG}] *):not([data-enhanced])`;

/** Semantic site navigation with a progressively enhanced mobile disclosure. */
const navigation: BlockType = {
  id: 'core/navigation',
  name: 'navigation',
  label: 'Navigation',
  icon: 'menu',
  category: 'content',
  container: false,
  // The current page's link is a link too; its own part sets how it differs.
  parts: [
    { name: 'list', label: 'Link list', selector: '.block-navigation-list', target: 'list' },
    { name: 'link', label: 'Links', selector: '.block-navigation-list a', target: 'link' },
    { name: 'current_link', label: 'Current page link', selector: '.block-navigation-list a[aria-current="page"]', target: 'link' },
    { name: 'toggle', label: 'Menu button', selector: '.block-navigation-toggle', target: 'button' },
    { name: 'toggle_icon', label: 'Menu symbol', selector: '.block-navigation-toggle-icon', target: 'text', decorative: true, min_render_version: 16 },
  ],
  schema: [
    { name: 'aria_label', type: 'text', label: 'Accessible label', default: 'Main navigation' },
    { name: 'menu_label', type: 'text', label: 'Mobile menu label', default: 'Menu', ui_text: 'menu' },
    { name: 'links', type: 'array', label: 'Links', fields: [
      { name: 'label', type: 'text', label: 'Label', required: true },
      { name: 'href', type: 'url', label: 'Link', required: true },
      { name: 'link_rel', type: 'text', label: 'Link relationship (e.g. nofollow sponsored)' },
    ] },
    { name: 'collapse_below', type: 'select', label: 'Collapse below (px)', options: ['never', '576', '768', '769', '1024'], option_labels: ['Never', '576 px', '768 px', '769 px', '1024 px'], default: '1024', min_render_version: 16 },
    { ...pixels('toggle_size_px', 'Menu symbol size (px)', 12, 64), min_render_version: 16 },
    { ...pixels('gap_px', 'Link gap (px)', 0, 120), min_render_version: 16 },
    { name: 'color', type: 'color', label: 'Link color', min_render_version: 16 },
  ],
  template: `<nav data-block="navigation" aria-label="{{aria_label}}">
  <button class="block-navigation-toggle" type="button" aria-label="{{menu_label}}" aria-expanded="false"><span>{{menu_label}}</span><span aria-hidden="true">☰</span></button>
  <ul class="block-navigation-list">{{{navigation_links_html}}}</ul>
</nav>`,
  styles: `
[data-block="navigation"] { min-width: 0; }
[data-block="navigation"] .block-navigation-list { display: flex; align-items: center; flex-wrap: wrap; gap: 0.4rem 1.25rem; margin: 0; padding: 0; list-style: none; }
[data-block="navigation"] a { display: inline-block; color: inherit; padding-block: 0.45rem; overflow-wrap: anywhere; text-underline-offset: 0.2em; }
[data-block="navigation"] a[aria-current="page"] { font-weight: 700; text-decoration-thickness: 0.14em; }
[data-block="navigation"] a:focus-visible,
[data-block="navigation"] .block-navigation-toggle:focus-visible { outline: 2px solid var(--color-primary, currentColor); outline-offset: 3px; border-radius: 0.2rem; }
[data-block="navigation"] .block-navigation-toggle { display: none; align-items: center; justify-content: space-between; gap: 1rem; width: 100%; padding: 0.65rem 0.8rem; font: inherit; color: inherit; background: transparent; border: 1px solid color-mix(in srgb, currentColor 22%, transparent); border-radius: 0.4rem; }
@media (max-width: 1023px) {
  [data-block="navigation"] .block-navigation-list { flex-direction: column; align-items: stretch; }
  [data-block="navigation"]${NAVIGATION_ENHANCED} .block-navigation-toggle { display: flex; }
  [data-block="navigation"][data-enhanced="true"] .block-navigation-list[hidden] { display: none; }
  [data-block="navigation"]${NAVIGATION_EXPECTED} .block-navigation-list { display: none; }
}
`.trim(),
  script: `
window.TyperollBlocks = window.TyperollBlocks || { register(){}, init(){} };
window.TyperollBlocks.register('core/navigation', (el) => {
  const button = el.querySelector('.block-navigation-toggle');
  const list = el.querySelector('.block-navigation-list');
  if (!button || !list) { el.dataset.enhanced = 'false'; return; }
  el.dataset.enhanced = 'true';
  const mobile = window.matchMedia('(max-width: 1023px)');
  const close = (focus) => { button.setAttribute('aria-expanded', 'false'); list.hidden = mobile.matches; if (focus) button.focus(); };
  close(false);
  button.addEventListener('click', () => {
    const open = button.getAttribute('aria-expanded') === 'true';
    if (open) close(false); else { button.setAttribute('aria-expanded', 'true'); list.hidden = false; }
  });
  el.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !list.hidden) close(true); });
  mobile.addEventListener('change', () => close(false));
});
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

/**
 * `accordion` — expandable / collapsible items. The most-used pattern for
 * FAQ sections. Uses native `<details>` so it works without JS — JS just
 * enhances animation.
 */
const accordion: BlockType = {
  id: 'core/accordion',
  name: 'accordion',
  label: 'Accordion',
  icon: 'list-collapse',
  category: 'content',
  container: false,
  // Items render from version 4. The outer frame (the bordered style's
  // border, the separated style's gap) takes a container style through
  // `style_id`.
  parts: [
    { name: 'item', label: 'Item', selector: 'details', target: 'container', min_render_version: 4 },
    { name: 'title', label: 'Item title', selector: 'summary', target: 'text', min_render_version: 4 },
    { name: 'panel', label: 'Item content', selector: 'details > div', target: 'text', min_render_version: 4 },
  ],
  schema: [
    { name: 'style_id', type: 'style', label: 'Accordion style', style_target: 'container', editor_group: 'content' },
    { name: 'items', type: 'array', label: 'Items',
      fields: [
        { name: 'title', type: 'text', label: 'Title', required: true },
        { name: 'content', type: 'richtext', label: 'Content' },
      ] },
    { name: 'style', type: 'select', label: 'Style', options: ['bordered', 'separated', 'flush'], default: 'bordered' },
    { name: 'default_open', type: 'select', label: 'Default open', options: ['none', 'first', 'all'], default: 'none' },
    { name: 'icon_style', type: 'select', label: 'Icon', options: ['chevron', 'plus'], default: 'chevron' },
  ],
  // Versions 1–3 rendered no items (the template printed the array into an
  // attribute). Version 4 renders each item as a <details> element.
  template: `<div data-block="accordion" data-style="{{style}}" data-icon="{{icon_style}}" data-default-open="{{default_open}}" data-items="{{items}}"></div>`,
  render_versions: [{ from: 4, template: `<div data-block="accordion" data-style="{{style}}" data-icon="{{icon_style}}" data-default-open="{{default_open}}">{{#each items}}<details{{#accordion_open}} open{{/accordion_open}}><summary>{{title}}</summary><div>{{{content}}}</div></details>{{/each}}</div>` }],
  styles: `
[data-block="accordion"] { display: flex; flex-direction: column; }
[data-block="accordion"][data-style="bordered"]  { border: 1px solid rgba(0,0,0,0.1); border-radius: 0.5rem; }
[data-block="accordion"][data-style="separated"] { gap: 0.5rem; }
[data-block="accordion"][data-style="separated"] details { border: 1px solid rgba(0,0,0,0.1); border-radius: 0.5rem; }
[data-block="accordion"] details { padding: 1rem 1.25rem; border-bottom: 1px solid rgba(0,0,0,0.05); }
[data-block="accordion"] details:last-child { border-bottom: none; }
[data-block="accordion"] summary { cursor: pointer; font-weight: 600; list-style: none; display: flex; justify-content: space-between; align-items: center; }
[data-block="accordion"] summary::-webkit-details-marker { display: none; }
[data-block="accordion"] summary::after { content: "›"; transition: transform 0.15s; font-size: 1.25rem; }
[data-block="accordion"][data-icon="plus"] summary::after { content: "+"; }
[data-block="accordion"] details[open] summary::after { transform: rotate(90deg); }
[data-block="accordion"][data-icon="plus"] details[open] summary::after { content: "−"; transform: none; }
[data-block="accordion"] details > div { margin-top: 0.75rem; line-height: 1.6; }
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

// ─── Media ──────────────────────────────────────────────────────────────

/**
 * `video` — single video player. Source can be YouTube, Vimeo, or a
 * direct URL. For YouTube/Vimeo we render an `<iframe>` with the embed
 * URL (lazy-loaded by default).
 */
const video: BlockType = {
  id: 'core/video',
  name: 'video',
  label: 'Video',
  icon: 'video',
  category: 'media',
  container: false,
  // The embed (YouTube, Vimeo) or the file player, whichever the source renders.
  parts: [
    { name: 'player', label: 'Player', selector: 'iframe, video', target: 'image', decorative: true },
    { name: 'facade', label: 'Video placeholder', selector: '.tr-video-facade', target: 'button', min_render_version: 7 },
    { name: 'facade_label', label: 'Load video label', selector: '.tr-video-facade span', target: 'button', min_render_version: 7 },
    { name: 'caption', label: 'Caption', selector: '.block-video-caption', target: 'text', min_render_version: 16 },
  ],
  schema: [
    { name: 'source', type: 'select', label: 'Source', options: ['youtube', 'vimeo', 'url'], option_labels: ['YouTube', 'Vimeo', 'Video file'], default: 'youtube' },
    { name: 'video_url', type: 'url', label: 'Video URL', media: 'video', help: 'A YouTube or Vimeo address, or a video file from the media library.' },
    { name: 'poster', type: 'image', label: 'Poster image' },
    { name: 'sources', type: 'array', label: 'Sizes and formats (video files)', min_render_version: 14,
      help: 'The same video in several widths and formats (MP4, WebM). The browser picks the smallest that is sharp on the screen. Advanced Design fills this in.',
      fields: [{ name: 'src', type: 'url', label: 'File', media: 'video' }, { name: 'width', type: 'number', label: 'Width (px)', min: 1, max: 7680 }, { name: 'type', type: 'select', label: 'Format', options: ['video/mp4', 'video/webm'], option_labels: ['MP4', 'WebM'] }] },
    { name: 'autoplay', type: 'boolean', label: 'Autoplay (muted)' },
    { name: 'loop', type: 'boolean', label: 'Loop' },
    { name: 'muted', type: 'boolean', label: 'Muted', default: true },
    { name: 'controls', type: 'boolean', label: 'Show controls', default: true },
    { name: 'aspect_ratio', type: 'select', label: 'Aspect ratio',
      options: ['16:9', '4:3', '1:1', '9:16'], default: '16:9', responsive: true },
    { name: 'click_to_load', type: 'boolean', label: 'Load external player only after a click', default: false, min_render_version: 7 },
    { name: 'lazy_load', type: 'boolean', label: 'Lazy-load', default: true },
    { name: 'title', type: 'text', label: 'Accessible title', default: 'Video', min_render_version: 7 },
    { name: 'caption', type: 'text', label: 'Caption', min_render_version: 16 },
    { name: 'width', type: 'select', label: 'Width', options: ['narrow', 'normal', 'wide', 'full'], default: 'full', min_render_version: 16 },
    { name: 'align', type: 'select', label: 'Alignment', options: ['left', 'center', 'right'], default: 'center', min_render_version: 16 },
    { name: 'radius', type: 'select', label: 'Corner radius', options: ['none', 'md', 'lg', 'xl'], default: 'md', min_render_version: 16 },
  ],
  // Up to render version 6 this is a bare iframe with the authored URL, and
  // no option applies. From version 7 the renderer builds the player
  // (block-media.ts): embed addresses for YouTube/Vimeo, a native <video>
  // for a file, and every option.
  template: `<div data-block="video" data-source="{{source}}" style="--aspect_ratio:{{aspect_ratio}}">
  <iframe src="{{video_url}}" loading="lazy" allowfullscreen></iframe>
</div>`,
  styles: `
[data-block="video"] { position: relative; width: 100%; }
[data-block="video"][style*="--aspect_ratio:16:9"] { aspect-ratio: 16/9; }
[data-block="video"][style*="--aspect_ratio:4:3"]  { aspect-ratio: 4/3; }
[data-block="video"][style*="--aspect_ratio:1:1"]  { aspect-ratio: 1/1; }
[data-block="video"][style*="--aspect_ratio:9:16"] { aspect-ratio: 9/16; max-width: 24rem; margin-inline: auto; }
[data-block="video"] iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; border-radius: 0.5rem; }
[data-block="video"] iframe[src=""] { display: none; }
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

// ─── Forms ──────────────────────────────────────────────────────────────

/**
 * `form` — contact form / lead capture. Posts to /api/forms/submit with
 * an HMAC token. Field types and schema are validated server-side before
 * the renderer signs the token; the renderer here just produces the
 * markup the visitor sees.
 *
 * The actual HMAC token + honeypot wiring happens in a render-time
 * post-processor (`forms-signing.ts` in portal) — this block declares
 * the *shape* the renderer needs to fill in.
 */
const form: BlockType = {
  id: 'core/form',
  name: 'form',
  label: 'Form',
  icon: 'inbox',
  category: 'content',
  container: false,
  // The form's markup comes from render-form.ts; its root is [data-tr-form] (blockPartScope).
  parts: [
    { name: 'submit_button', label: 'Submit button', selector: '.form-submit', target: 'button', color: 'on_primary', background: 'primary', min_render_version: FORM_BUTTON_STYLE_RENDER_VERSION, default_role: 'button' },
  ],
  schema: [
    // The stored value is the form's id (create_form / Forms); the editor lists the site's forms by name.
    { name: 'form_id', type: 'text', label: 'Form', required: true, options_source: 'forms' },
    // Empty: the form's own submit text (render-form.ts renderFormHtml).
    { name: 'submit_label', type: 'text', label: 'Submit button label', help: 'Leave empty to use the button text set on the form.' },
    // Render version 16: passed to formSource (render-form.ts formPresentationOptions).
    { name: 'max_width_px', type: 'number', label: 'Maximum width', min: 240, max: 2400, css_unit: 'px', min_render_version: 16 },
    { name: 'align', type: 'select', label: 'Alignment', options: ['start', 'center', 'end'], option_labels: ['Left', 'Center', 'Right'], default: 'start', min_render_version: 16 },
    { name: 'submit_align', type: 'select', label: 'Button alignment', options: ['start', 'center', 'end'], option_labels: ['Left', 'Center', 'Right'], default: 'start', min_render_version: 16 },
    { name: 'submit_width', type: 'select', label: 'Button width', options: ['auto', 'full'], option_labels: ['Fit the text', 'Full width'], default: 'auto', min_render_version: 16 },
  ],
  // Rendered via RenderBlocksOptions.formSource (Forms 2.0): the caller
  // loads the Form doc, mints the submit token, prerenders static steps
  // and ships the runtime. Without a formSource this template is the
  // visible fallback so misconfiguration is obvious in preview.
  template: `<div data-block="form" data-form-id="{{form_id}}">[form: {{form_id}}]</div>`,
  styles: '',
  origin: 'core',
  created_at: ISO_EPOCH,
};


/**
 * `media_card` — image + text side by side: the "photo right of the copy"
 * layout that section+grid can't express cleanly (image needs to fill its
 * column height with object-fit). Image side is configurable; stacks with
 * the image on top below 720px. Born from the Gruppsupporter eval runs
 * (block-gap journal, runs 3-5).
 */
const mediaCard: BlockType = {
  id: 'core/media_card',
  name: 'media_card',
  label: 'Media card',
  icon: 'image-plus',
  category: 'content',
  container: false,
  parts: [
    { name: 'body', label: 'Text column', selector: '.block-mediacard-body', target: 'container', decorative: true },
    { name: 'heading', label: 'Heading', selector: '.block-mediacard-heading', target: 'heading', background_field: 'background' },
    { name: 'text', label: 'Text', selector: '.block-mediacard-text', target: 'text', background_field: 'background' },
    { name: 'button', label: 'Button', selector: '.block-mediacard-button', target: 'button', color: 'on_primary', background: 'primary', default_role: 'button' },
    { name: 'media', label: 'Image', selector: '.block-mediacard-media img', target: 'image' },
    { name: 'media_column', label: 'Image column', selector: '.block-mediacard-media', target: 'container', decorative: true },
    { name: 'eyebrow', label: 'Eyebrow', selector: '.block-mediacard-eyebrow', target: 'text', background_field: 'background', min_render_version: 16 },
    { name: 'secondary_button', label: 'Secondary button', selector: '.block-mediacard-secondary', target: 'button', color: 'primary', background_field: 'background', min_render_version: 16, default_role: 'button_secondary' },
    { name: 'actions', label: 'Button row', selector: '.block-mediacard-actions', target: 'container', decorative: true, min_render_version: 16 },
  ],
  schema: [
    { name: 'style_id', type: 'style', label: 'Card style', style_target: 'container', editor_group: 'content' },
    { name: 'image', type: 'image', label: 'Image', required: true },
    { name: 'image_fit', type: 'select', label: 'Image fit', options: ['contain', 'cover'], default: 'contain' },
    { name: 'image_alt', type: 'text', label: 'Image alt text' },
    { name: 'image_side', type: 'select', label: 'Image side', options: ['right', 'left'], default: 'right' },
    { name: 'image_width', type: 'select', label: 'Image width', options: ['third', 'two-fifths', 'half'], option_labels: ['One third', 'Two fifths', 'Half'], default: 'two-fifths' },
    { name: 'eyebrow', type: 'text', label: 'Eyebrow', min_render_version: 16 },
    { name: 'heading', type: 'text', label: 'Heading' },
    { name: 'heading_level', type: 'select', label: 'Heading level', options: ['h2', 'h3'], default: 'h2' },
    { name: 'text', type: 'richtext', label: 'Text' },
    { name: 'button_label', type: 'text', label: 'Button label' },
    { name: 'button_url', type: 'url', label: 'Button link' },
    { name: 'secondary_label', type: 'text', label: 'Secondary button label', min_render_version: 16 },
    { name: 'secondary_url', type: 'url', label: 'Secondary button link', min_render_version: 16 },
    { name: 'actions_align', type: 'select', label: 'Button alignment', options: ['start', 'center', 'end', 'stretch'], default: 'start', min_render_version: 16 },
    { name: 'background', type: 'color', label: 'Card background' },
    { name: 'radius', type: 'select', label: 'Corner radius', options: ['none', 'md', 'lg', 'xl'], default: 'lg' },
    { name: 'vertical_align', type: 'select', label: 'Vertical alignment', options: ['center', 'top', 'end'], option_labels: ['Middle', 'Top', 'Bottom'], default: 'center', min_render_version: 16 },
    { name: 'stack_order', type: 'select', label: 'Stacked order (mobile)', options: ['image-first', 'text-first'], default: 'image-first', min_render_version: 16 },
    { name: 'gap', type: 'select', label: 'Column gap', options: ['auto', 'sm', 'md', 'lg', 'xl'], default: 'auto', responsive: true, responsive_css: gapTokenCss('--mc-gap'), min_render_version: 16 },
    { ...pixels('padding_px', 'Padding (px)', 0, 120), min_render_version: 16 },
  ],
  template: `<div data-block="media_card" data-fit="{{image_fit}}" data-side="{{image_side}}" data-iw="{{image_width}}" data-radius="{{radius}}" style="--mc-bg:{{background}}">
  <div class="block-mediacard-body">
    <{{=heading_level}} class="block-mediacard-heading">{{heading}}</{{=heading_level}}>
    <div class="block-mediacard-text">{{{text}}}</div>
    <a class="block-btn block-btn-primary block-mediacard-button" href="{{button_url}}">{{button_label}}</a>
  </div>
  <div class="block-mediacard-media"><img src="{{image}}" alt="{{image_alt}}" loading="lazy" decoding="async" /></div>
</div>`,
  styles: `
[data-block="media_card"] { display: flex; align-items: stretch; gap: 2.5rem; background: var(--mc-bg, transparent); overflow: hidden; }
[data-block="media_card"][data-side="left"] { flex-direction: row-reverse; }
[data-block="media_card"][data-radius="md"] { border-radius: 0.5rem; }
[data-block="media_card"][data-radius="lg"] { border-radius: 1.25rem; }
[data-block="media_card"][data-radius="xl"] { border-radius: 1.75rem; }
[data-block="media_card"] .block-mediacard-body { flex: 1 1 0; display: flex; flex-direction: column; justify-content: center; gap: 1rem; min-width: 0; }
[data-block="media_card"] .block-mediacard-media { flex: 0 0 40%; min-width: 0; }
[data-block="media_card"][data-iw="third"] .block-mediacard-media { flex-basis: 33.333%; }
[data-block="media_card"][data-iw="half"] .block-mediacard-media { flex-basis: 50%; }
[data-block="media_card"] .block-mediacard-media img { display: block; width: 100%; height: auto; object-fit: contain; border-radius: inherit; }
[data-block="media_card"][data-fit="cover"] .block-mediacard-media img { height:100%; object-fit:cover; }
[data-block="media_card"] .block-mediacard-heading { margin: 0; }
[data-block="media_card"] .block-mediacard-text { line-height: 1.65; }
[data-block="media_card"] .block-btn { display: inline-block; padding: 0.75rem 1.75rem; border-radius: 999px; font-weight: 600; text-decoration: none; background: var(--color-primary, #111); color: var(--color-primary-fg, #fff); }
[data-block="media_card"] .block-mediacard-button { align-self: flex-start; }
[data-block="media_card"] .block-mediacard-button:empty { display: none; }
@media (max-width: 720px) {
  [data-block="media_card"], [data-block="media_card"][data-side="left"] { flex-direction: column-reverse; gap: 1.25rem; }
  [data-block="media_card"] .block-mediacard-media,
  [data-block="media_card"][data-iw="third"] .block-mediacard-media,
  [data-block="media_card"][data-iw="half"] .block-mediacard-media { flex-basis: auto; }
  [data-block="media_card"][data-fit="cover"] .block-mediacard-media img { max-height:18rem; }
}
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

/**
 * `feature_row` — full-width image + text section row: the "zig-zag"
 * feature/step list shape. Balanced 1fr/1fr columns whose halves hug the
 * CENTER GUTTER, so wide screens never open dead air between text and
 * image (the `columns` + unbalanced ratio + capped-text trap). The image
 * keeps its natural aspect (never cover-cropped — use `media_card` for a
 * boxed card with a filled image), and the row stacks to one column on
 * mobile with an explicit stack order ("image above text" is a field, not
 * a CSS fight). Alternate `image_side` row by row for the zig-zag.
 */
const featureRow: BlockType = {
  id: 'core/feature_row',
  name: 'feature_row',
  label: 'Feature row',
  icon: 'layout-list',
  category: 'content',
  container: false,
  parts: [
    { name: 'eyebrow', label: 'Eyebrow', selector: '.block-frow-eyebrow', target: 'text', background_field: 'background' },
    { name: 'heading', label: 'Heading', selector: '.block-frow-heading', target: 'heading', background_field: 'background' },
    { name: 'text', label: 'Text', selector: '.block-frow-text', target: 'text', background_field: 'background' },
    { name: 'primary_button', label: 'Primary button', selector: '.block-btn-primary', target: 'button', color: 'on_primary', background: 'primary', default_role: 'button' },
    { name: 'secondary_button', label: 'Secondary button', selector: '.block-btn-secondary', target: 'button', color: 'primary', background_field: 'background', default_role: 'button_secondary' },
    { name: 'media', label: 'Image', selector: '.block-frow-media img', target: 'image' },
    { name: 'layout', label: 'Image and text columns', selector: '.block-frow-inner', target: 'container', decorative: true },
    { name: 'actions', label: 'Button row', selector: '.block-frow-actions', target: 'container', decorative: true },
    { name: 'body', label: 'Text column', selector: '.block-frow-body', target: 'container', decorative: true },
  ],
  schema: [
    { name: 'style_id', type: 'style', label: 'Row style', style_target: 'container', editor_group: 'content' },
    { name: 'eyebrow', type: 'text', label: 'Eyebrow' },
    { name: 'heading', type: 'text', label: 'Heading' },
    { name: 'heading_level', type: 'select', label: 'Heading level', options: ['h2', 'h3'], default: 'h2' },
    { name: 'text', type: 'richtext', label: 'Text' },
    // Server-rendered button pair, same convention as hero/cta: leave a
    // label empty to hide that button.
    { name: 'primary_label', type: 'text', label: 'Primary button label' },
    { name: 'primary_url', type: 'url', label: 'Primary button link' },
    { name: 'secondary_label', type: 'text', label: 'Secondary button label' },
    { name: 'secondary_url', type: 'url', label: 'Secondary button link' },
    { name: 'image', type: 'image', label: 'Image', required: true },
    { name: 'image_alt', type: 'text', label: 'Image alt text' },
    { name: 'image_side', type: 'select', label: 'Image side', options: ['left', 'right'], default: 'left' },
    { name: 'image_max', type: 'select', label: 'Image max width', options: ['sm', 'md', 'lg', 'full'], default: 'lg' },
    { name: 'image_aspect', type: 'select', label: 'Image aspect', options: ['auto', 'landscape', 'square', 'portrait'], default: 'auto', min_render_version: 16 },
    { name: 'image_fit', type: 'select', label: 'Image fit (with an image aspect)', options: ['cover', 'contain'], default: 'cover', min_render_version: 16 },
    // `end` renders from render version 16.
    { name: 'vertical_align', type: 'select', label: 'Vertical alignment', options: ['center', 'top', 'end'], option_labels: ['Middle', 'Top', 'Bottom'], default: 'center' },
    { name: 'text_align', type: 'select', label: 'Text alignment', options: ['start', 'center', 'end'], default: 'start', responsive: true, min_render_version: 16,
      responsive_css: { start: '--frow-text-align:start;', center: '--frow-text-align:center;', end: '--frow-text-align:end;' } },
    { name: 'actions_align', type: 'select', label: 'Button alignment', options: ['start', 'center', 'end', 'stretch'], default: 'start', min_render_version: 16 },
    { name: 'stack_order', type: 'select', label: 'Stacked order (mobile)', options: ['image-first', 'text-first'], default: 'image-first' },
    { name: 'gap', type: 'select', label: 'Column gap', options: ['sm', 'md', 'lg', 'xl'], default: 'lg', responsive: true },
    { name: 'width', type: 'select', label: 'Width', options: ['normal', 'wide'], default: 'normal' },
    { name: 'padding_y', type: 'select', label: 'Vertical padding', options: ['none', 'sm', 'md', 'lg', 'xl'], default: 'lg', responsive: true },
    { name: 'background', type: 'color', label: 'Background color' },
    { name: 'text_color', type: 'color', label: 'Text color', min_render_version: 16 },
  ],
  template: `<section data-block="feature_row" data-image-side="{{image_side}}" data-image-max="{{image_max}}" data-valign="{{vertical_align}}" data-stack-order="{{stack_order}}" data-width="{{width}}" style="--gap:{{gap}};--padding_y:{{padding_y}};--bg:{{background}}">
  <div class="block-frow-inner">
    <div class="block-frow-media"><img src="{{image}}" alt="{{image_alt}}" loading="lazy" decoding="async" /></div>
    <div class="block-frow-body">
      <span class="block-frow-eyebrow">{{eyebrow}}</span>
      <{{=heading_level}} class="block-frow-heading">{{heading}}</{{=heading_level}}>
      <div class="block-frow-text">{{{text}}}</div>
      <div class="block-frow-actions">
        <a class="block-btn block-btn-primary" href="{{primary_url}}">{{primary_label}}</a>
        <a class="block-btn block-btn-secondary" href="{{secondary_url}}">{{secondary_label}}</a>
      </div>
    </div>
  </div>
</section>`,
  styles: `
[data-block="feature_row"] { padding-block: var(--block-py, 4rem); padding-inline: 1rem; background: var(--bg, transparent); }
[data-block="feature_row"] .block-frow-inner {
  display: grid; grid-template-columns: 1fr 1fr; gap: var(--block-gap, 2rem);
  align-items: center; max-width: 65rem; margin-inline: auto;
}
[data-block="feature_row"][data-width="wide"] .block-frow-inner { max-width: 80rem; }
[data-block="feature_row"][data-valign="top"] .block-frow-inner { align-items: start; }
/* Both halves hug the center gutter: a capped image in the left column
   pushes right, a capped text column in the right column stays left. This
   is what keeps wide viewports from opening a void between the halves. */
[data-block="feature_row"] .block-frow-media img {
  display: block; width: 100%; max-width: var(--frow-img-max, 34rem); height: auto;
  border-radius: 0.5rem; margin-left: auto;
}
[data-block="feature_row"] .block-frow-body { max-width: 34rem; margin-right: auto; min-width: 0; }
/* image right: swap column order and mirror the gutter-hugging margins */
[data-block="feature_row"][data-image-side="right"] .block-frow-media { order: 2; }
[data-block="feature_row"][data-image-side="right"] .block-frow-body  { order: 1; }
[data-block="feature_row"][data-image-side="right"] .block-frow-media img { margin-left: 0; margin-right: auto; }
[data-block="feature_row"][data-image-side="right"] .block-frow-body { margin-right: 0; margin-left: auto; }
[data-block="feature_row"][data-image-max="sm"]   { --frow-img-max: 20rem; }
[data-block="feature_row"][data-image-max="md"]   { --frow-img-max: 28rem; }
[data-block="feature_row"][data-image-max="full"] { --frow-img-max: none; }
/* no image yet → don't render a half-empty grid */
[data-block="feature_row"] .block-frow-media:has(img[src=""]) { display: none; }
[data-block="feature_row"]:has(.block-frow-media img[src=""]) .block-frow-inner { grid-template-columns: 1fr; }
[data-block="feature_row"] .block-frow-eyebrow { display: inline-block; font-size: 0.875rem; text-transform: uppercase; letter-spacing: 0.05em; opacity: 0.7; margin-bottom: 0.5rem; }
[data-block="feature_row"] .block-frow-eyebrow:empty { display: none; }
[data-block="feature_row"] .block-frow-heading { font-size: clamp(1.5rem, 0.875rem + 2vw, 2.25rem); margin: 0 0 1rem; font-weight: 700; line-height: 1.2; }
[data-block="feature_row"] .block-frow-text { line-height: 1.65; }
[data-block="feature_row"] .block-frow-actions { display: flex; gap: 0.75rem; flex-wrap: wrap; margin-top: 1.5rem; }
[data-block="feature_row"] .block-frow-actions:not(:has(a:not(:empty))) { display: none; }
[data-block="feature_row"] .block-btn { display: inline-block; padding: 0.75rem 1.75rem; border-radius: 999px; font-weight: 600; text-decoration: none; }
[data-block="feature_row"] .block-btn-primary { background: var(--color-primary, #111); color: var(--color-primary-fg, #fff); }
[data-block="feature_row"] .block-btn-secondary { background: transparent; color: var(--color-primary, #111); box-shadow: inset 0 0 0 2px currentColor; }
[data-block="feature_row"] .block-btn:empty { display: none; }
[data-block="feature_row"][style*="--gap:sm"] { --block-gap: 1rem; }
[data-block="feature_row"][style*="--gap:md"] { --block-gap: 1.5rem; }
[data-block="feature_row"][style*="--gap:lg"] { --block-gap: 2.5rem; }
[data-block="feature_row"][style*="--gap:xl"] { --block-gap: 4rem; }
[data-block="feature_row"][style*="--padding_y:none"] { --block-py: 0; }
[data-block="feature_row"][style*="--padding_y:sm"]   { --block-py: 2rem; }
[data-block="feature_row"][style*="--padding_y:md"]   { --block-py: 3rem; }
[data-block="feature_row"][style*="--padding_y:lg"]   { --block-py: 4rem; }
[data-block="feature_row"][style*="--padding_y:xl"]   { --block-py: 6rem; }
@media (max-width: 720px) {
  /* Mobile stack. Selectors are enumerated at >= the specificity of every
     desktop order/margin rule above (see the core/columns collapse
     regression: a bare data-block rule inside a media query silently loses
     to an attribute-qualified base rule). stack_order rules come last so
     they win the order tie against the image-side rules by source order. */
  [data-block="feature_row"] .block-frow-inner { grid-template-columns: 1fr; gap: 1.5rem; }
  [data-block="feature_row"] .block-frow-media,
  [data-block="feature_row"][data-image-side="right"] .block-frow-media { order: 1; }
  [data-block="feature_row"] .block-frow-body,
  [data-block="feature_row"][data-image-side="right"] .block-frow-body { order: 2; margin-inline: 0; max-width: none; }
  [data-block="feature_row"] .block-frow-media img,
  [data-block="feature_row"][data-image-side="right"] .block-frow-media img { margin-inline: auto; }
  [data-block="feature_row"][data-stack-order="text-first"] .block-frow-media { order: 2; }
  [data-block="feature_row"][data-stack-order="text-first"] .block-frow-body  { order: 1; }
}
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

/**
 * `search` — site search over the deployed static site. The deploy
 * pipeline runs Pagefind over the built HTML whenever any page uses this
 * block (index scoped by data-pagefind-body: page content only, noindex
 * pages excluded); the block's script loads the Pagefind UI from /pagefind/
 * once the page has loaded (CORE_SEARCH_LOAD). In the editor preview (no index) it degrades
 * to a friendly note.
 *
 * Until the script has mounted the field, a page whose block scripts will run
 * keeps the height of Pagefind's search field free (its input is 64 px times
 * its 0.8 scale), so the page below does not move down when it appears
 * (block-enhancement.ts).
 */
const CORE_SEARCH_STYLES = `
[data-block="search"] { max-width: 40rem; margin-inline: auto; padding: 1rem; }
[data-block="search"] .block-search-note { opacity: 0.6; font-size: 0.9rem; padding: 0.5rem 0; text-align: center; }
[data-block="search"] .pagefind-ui { --pagefind-ui-primary: var(--color-primary, #111); --pagefind-ui-text: var(--color-text, #111); }
[data-block="search"]${EXPECTS_ENHANCEMENT} .block-search-mount:empty { min-block-size: calc(64px * var(--pagefind-ui-scale, 0.8)); }
`.trim();

/**
 * Fetches Pagefind's UI (its stylesheet and script) and mounts the field.
 * Nothing above the fold needs it, so it waits until the page has loaded and
 * the browser is idle, and no longer competes with the page's own images and
 * fonts. A visitor who reaches for the field first gets it at once.
 */
const CORE_SEARCH_LOAD = `
  let asked = false;
  const load = () => {
    if (asked) return;
    asked = true;
    const link = document.createElement('link');
    link.rel = 'stylesheet'; link.href = '/pagefind/pagefind-ui.css';
    document.head.appendChild(link);
    const s = document.createElement('script');
    s.src = '/pagefind/pagefind-ui.js';
    s.onload = () => {
      try {
        new window.PagefindUI({
          element: mount,
          showSubResults: true,
          showImages: false,
          translations: el.dataset.placeholder ? { placeholder: el.dataset.placeholder } : undefined,
        });
      } catch (e) { fail(); }
    };
    s.onerror = fail;
    document.body.appendChild(s);
  };
  const whenIdle = () => (window.requestIdleCallback ? window.requestIdleCallback(load, { timeout: 2000 }) : setTimeout(load, 200));
  for (const type of ['pointerenter', 'pointerdown', 'focusin', 'keydown']) el.addEventListener(type, load, { once: true, passive: true });
  if (document.readyState === 'complete') whenIdle(); else window.addEventListener('load', whenIdle, { once: true });`.replace(/^\n/, '');

const CORE_SEARCH_SCRIPT = `
window.TyperollBlocks = window.TyperollBlocks || { register(){}, init(){} };
window.TyperollBlocks.register('core/search', (el) => {
  const mount = el.querySelector('.block-search-mount');
  if (!mount || el.dataset.trSearchInit) return;
  el.dataset.trSearchInit = '1';
  const fail = () => { mount.innerHTML = '<p class="block-search-note">Search is available on the published site.</p>'; };
${CORE_SEARCH_LOAD}
});
`.trim();

const CORE_SEARCH_SCRIPT_V16 = `
window.TyperollBlocks = window.TyperollBlocks || { register(){}, init(){} };
window.TyperollBlocks.register('core/search', (el) => {
  const mount = el.querySelector('.block-search-mount');
  if (!mount || el.dataset.trSearchInit) return;
  el.dataset.trSearchInit = '1';
  // Where the index cannot load (a preview), show the field as the published page will, in the site's own words.
  const fail = () => {
    const input = document.createElement('input');
    input.type = 'search'; input.className = 'block-search-preview'; input.disabled = true;
    input.placeholder = el.dataset.placeholder || ''; input.setAttribute('aria-label', el.dataset.placeholder || '');
    mount.replaceChildren(input);
  };
${CORE_SEARCH_LOAD}
});
`.trim();

const search: BlockType = {
  id: 'core/search',
  name: 'search',
  label: 'Search',
  icon: 'search',
  category: 'content',
  container: false,
  // The script mounts Pagefind's UI (its class names are Pagefind's stable
  // markup), or a note where the index cannot load. The block's frame (its
  // padding) takes a container style through `style_id`.
  parts: [
    { name: 'input', label: 'Search field', selector: '.pagefind-ui__search-input', target: 'text' },
    { name: 'message', label: 'Result count', selector: '.pagefind-ui__message', target: 'text' },
    { name: 'result_link', label: 'Result titles', selector: '.pagefind-ui__result-link', target: 'link' },
    { name: 'result_excerpt', label: 'Result excerpts', selector: '.pagefind-ui__result-excerpt', target: 'text' },
    { name: 'more_button', label: 'More results button', selector: '.pagefind-ui__button', target: 'button' },
    { name: 'note', label: 'Unavailable note', selector: '.block-search-note', target: 'text', max_render_version: 15 },
    { name: 'preview_input', label: 'Search field in a preview', selector: '.block-search-preview', target: 'text', min_render_version: 16 },
  ],
  schema: [
    { name: 'style_id', type: 'style', label: 'Search style', style_target: 'container', editor_group: 'content' },
    { name: 'placeholder', type: 'text', label: 'Placeholder', default: 'Search…', ui_text: 'search' },
    { ...pixels('max_width_px', 'Maximum width (px)', 160, 1600), min_render_version: 16 },
    { name: 'align', type: 'select', label: 'Alignment', options: ['left', 'center', 'right'], default: 'center', min_render_version: 16 },
  ],
  template: `<div data-block="search" data-placeholder="{{placeholder}}">
  <div class="block-search-mount"></div>
</div>`,
  styles: CORE_SEARCH_STYLES,
  script: CORE_SEARCH_SCRIPT,
  // From render version 16 a preview shows the field with the site's placeholder instead of an English note.
  render_versions: [{ from: 16, script: CORE_SEARCH_SCRIPT_V16, styles: `${CORE_SEARCH_STYLES.replace('[data-block="search"] .block-search-note { opacity: 0.6; font-size: 0.9rem; padding: 0.5rem 0; text-align: center; }\n', '')}
[data-block="search"] .block-search-preview { inline-size:100%; min-block-size:44px; padding:.6rem .9rem; font:inherit; color:inherit; border:1px solid color-mix(in srgb, currentColor 25%, transparent); border-radius:.5rem; background:transparent; }` }],
  origin: 'core',
  created_at: ISO_EPOCH,
};

/** Server-rendered heading index with a client fallback for standalone pages. */
const tableOfContents: BlockType = {
  id: 'core/table_of_contents',
  name: 'table_of_contents',
  label: 'Table of contents',
  icon: 'list-tree',
  category: 'content',
  container: false,
  // The card itself (border, shadow) takes a container style through
  // `style_id`. The script marks the link of the heading in view as current.
  parts: [
    { name: 'title', label: 'Title', selector: 'strong', target: 'text' },
    { name: 'list', label: 'List', selector: 'ol', target: 'list' },
    { name: 'item', label: 'Item', selector: 'li', target: 'text' },
    { name: 'link', label: 'Links', selector: 'a', target: 'link', color: 'primary' },
    { name: 'current_link', label: 'Current link', selector: 'a[aria-current="location"]', target: 'link', color: 'primary' },
  ],
  schema: [
    { name: 'style_id', type: 'style', label: 'Table of contents style', style_target: 'container', editor_group: 'content' },
    pixels('padding_px', 'Padding (px)', 0, 120),
    pixels('radius_px', 'Corner radius (px)', 0, 120),
    { name: 'link_color', type: 'select', label: 'Link color', options: ['theme', 'neutral'], default: 'theme' },
    { name: 'border', type: 'boolean', label: 'Border', default: true },
    { name: 'shadow', type: 'select', label: 'Shadow', options: ['none', 'subtle'], default: 'none' },
    { name: 'title', type: 'text', label: 'Title', default: 'On this page', ui_text: 'on_this_page' },
    { name: 'levels', type: 'select', label: 'Heading levels', options: ['h2', 'h2-h3', 'h2-h4'], option_labels: ['Heading 2 only', 'Headings 2 and 3', 'Headings 2 to 4'], default: 'h2-h3' },
    { name: 'appearance', type: 'select', label: 'Appearance', options: ['card', 'plain'], default: 'card' },
    { name: 'mobile_display', type: 'select', label: 'Mobile display', options: ['visible', 'hidden'], default: 'visible' },
    { name: 'list_style', type: 'select', label: 'List style', options: ['numbered', 'plain', 'chevron'], default: 'numbered' },
    { name: 'sticky', type: 'boolean', label: 'Sticky on desktop', default: true },
    { name: 'indent', type: 'boolean', label: 'Indent subheadings', default: true },
    { name: 'highlight_active', type: 'boolean', label: 'Highlight current heading', default: true },
  ],
  template: `<nav data-block="table_of_contents" data-link-color="{{link_color}}" data-border="{{border}}" data-shadow="{{shadow}}" data-mobile-display="{{mobile_display}}" data-list-style="{{list_style}}" data-levels="{{levels}}" data-appearance="{{appearance}}" data-sticky="{{sticky}}" data-indent="{{indent}}" data-highlight-active="{{highlight_active}}" data-empty="{{toc_empty}}" aria-label="{{title}}"><strong>{{title}}</strong><ol>{{{toc_items_html}}}</ol></nav>`,
  styles: `
[data-block="table_of_contents"] { position: sticky; top: var(--toc-top, 1rem); max-height:calc(100dvh - var(--toc-top, 1rem) - 1rem); overflow:auto; box-sizing:border-box; min-width: 0; padding: var(--padding_px, 1rem); border: 1px solid color-mix(in srgb, currentColor 18%, transparent); border-radius: var(--radius_px, 0.5rem); background: var(--color-background, Canvas); }
[data-block="table_of_contents"][data-sticky="false"] { position:static; max-height:none; }
.block-columns-col:has(> [data-block="table_of_contents"][data-sticky="true"]) { position:sticky; top:var(--toc-top, 1rem); align-self:start; }
[data-block="table_of_contents"][data-appearance="plain"] { padding:0; border:0; border-radius:0; background:transparent; }
[data-block="table_of_contents"][data-indent="false"] li { margin-left:0; }
[data-block="table_of_contents"] a[aria-current="location"] { font-weight:700; color:var(--color-primary,currentColor); text-decoration:underline; }
[data-block="table_of_contents"] ol { margin: 0.65rem 0 0; padding-left: 1.25rem; }
[data-block="table_of_contents"][data-list-style="plain"] ol { list-style:none; padding-left:0; }
[data-block="table_of_contents"] li + li { margin-top:0.5rem; }
[data-block="table_of_contents"]:not([data-indent="false"]) li[data-level="3"] { margin-left: 1rem; }
[data-block="table_of_contents"]:not([data-indent="false"]) li[data-level="4"] { margin-left: 2rem; }
[data-block="table_of_contents"][data-empty="true"] { display: none; }
[data-block="table_of_contents"] a { overflow-wrap: anywhere; text-underline-offset: 0.15em; }
[data-block="table_of_contents"] a:focus-visible { outline: 2px solid var(--color-primary, currentColor); outline-offset: 2px; }
@media (max-width: 720px) { [data-block="table_of_contents"][data-mobile-display="hidden"], .block-columns-col:has(> [data-block="table_of_contents"][data-mobile-display="hidden"]:only-child) { display:none; } [data-block="table_of_contents"], .block-columns-col:has(> [data-block="table_of_contents"][data-sticky="true"]) { position: static; max-height:none; } }
[data-block="table_of_contents"][data-border="false"] { border:0; }
[data-block="table_of_contents"][data-shadow="subtle"] { box-shadow:0 2px 12px rgb(0 0 0 / .1); }
[data-block="table_of_contents"][data-link-color="neutral"] a { color:inherit; }
[data-block="table_of_contents"][data-list-style="chevron"] ol { list-style:none; padding-left:0; }
[data-block="table_of_contents"][data-list-style="chevron"] li { position:relative; padding-inline-start:1em; }
[data-block="table_of_contents"][data-list-style="chevron"] li::before { content:""; position:absolute; left:0; top:.5em; width:.35em; height:.35em; border-right:1.5px solid; border-top:1.5px solid; transform:rotate(45deg); }
`.trim(),
  script: `
window.TyperollBlocks = window.TyperollBlocks || { register(){}, init(){} };
window.TyperollBlocks.register('core/table_of_contents', (el) => {
  const root = el.closest('main') || document.querySelector('main') || document.body;
  const levels = el.dataset.levels === 'h2' ? 'h2' : el.dataset.levels === 'h2-h4' ? 'h2,h3,h4' : 'h2,h3';
  const list = el.querySelector('ol');
  if (!list) return;
  if (!list.children.length && el.dataset.empty !== 'true') {
    const headings = Array.from(root.querySelectorAll(levels)).filter(heading => !el.contains(heading));
    const used = new Set(Array.from(document.querySelectorAll('[id]')).map(node => node.id));
    headings.forEach((heading, index) => {
      if (!heading.id) {
        const base = (heading.textContent || 'section').toLowerCase().normalize('NFKD').replace(/[\\u0300-\\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'section';
        let id = base, suffix = 2;
        while (used.has(id)) id = base + '-' + suffix++;
        heading.id = id; used.add(id);
      }
      const li = document.createElement('li'); li.dataset.level = heading.tagName.slice(1);
      const a = document.createElement('a'); a.href = '#' + heading.id; a.textContent = heading.textContent || ('Section ' + (index + 1));
      li.appendChild(a); list.appendChild(li);
    });
  }
  el.dataset.empty = list.children.length ? 'false' : 'true';

  const links = Array.from(list.querySelectorAll('a[href^="#"]'));
  const entries = links.map(link => {
    let id = link.getAttribute('href').slice(1);
    try { id = decodeURIComponent(id); } catch {}
    return { link, heading: document.getElementById(id) };
  }).filter(entry => entry.heading);
  // Imported headers may be semantic headers or use the standard site-header class.
  // Only top-sticky/fixed headers outside the article reserve viewport space.
  const headers = Array.from(document.querySelectorAll('header, .site-header, [data-site-header]')).filter(node => !root.contains(node));
  const column = el.parentElement?.classList.contains('block-columns-col') ? el.parentElement : null;
  let scheduled = false;
  let previousTop = -1;
  let previousMargin = -1;
  const observer = new ResizeObserver(() => schedule());
  headers.forEach(header => observer.observe(header));
  const update = () => {
    scheduled = false;
    if (!el.isConnected) { observer.disconnect(); window.removeEventListener('scroll', schedule); window.removeEventListener('resize', schedule); window.removeEventListener('typeroll:header-clearance', schedule); return; }
    const clearance = headers.reduce((bottom, header) => {
      const style = getComputedStyle(header);
      const top = parseFloat(style.top);
      if (!['sticky', 'fixed'].includes(style.position) || !Number.isFinite(top) || style.display === 'none') return bottom;
      const rect = header.getBoundingClientRect();
      return Math.max(bottom, style.position === 'sticky' ? Math.max(0, top + rect.height) : Math.max(0, rect.bottom));
    }, 0);
    const top = clearance + 16;
    // The page runtime already reserves the sticky header as scroll padding;
    // only add what it did not, so outline links land on the same line as
    // every other anchor instead of counting the header twice.
    const reserved = parseFloat(document.documentElement.getAttribute('data-tr-header-clearance') || '') || 0;
    const margin = Math.max(0, top - reserved);
    if (top !== previousTop || margin !== previousMargin) {
      previousTop = top; previousMargin = margin;
      el.style.setProperty('--toc-top', top + 'px');
      if (column) column.style.setProperty('--toc-top', top + 'px');
      entries.forEach(({ heading }) => { heading.style.scrollMarginTop = margin + 'px'; });
    }
    if (el.dataset.highlightActive === 'false') return;
    let current = entries[0];
    // Fragment navigation adds the scroll container's padding to the target's
    // scroll margin. Use that same landing line for active-section feedback.
    const scrollPadding = getComputedStyle(document.scrollingElement || document.documentElement).scrollPaddingTop;
    const padding = (parseFloat(scrollPadding) || 0) * (scrollPadding.endsWith('%') ? window.innerHeight / 100 : 1);
    for (const entry of entries) if (entry.heading.getBoundingClientRect().top <= margin + padding + 1) current = entry;
    links.forEach(link => link.removeAttribute('aria-current'));
    if (current) current.link.setAttribute('aria-current', 'location');
  };
  const schedule = () => { if (!scheduled) { scheduled = true; requestAnimationFrame(update); } };
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule);
  window.addEventListener('typeroll:header-clearance', schedule);
  update();
});
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

/**
 * `html` — raw HTML escape hatch. For the genuinely unique thing no block
 * covers: a third-party embed, a form with a signed hidden token, a
 * hand-crafted one-off. The content renders through the same sanitizer as
 * HTML-mode pages (scripts and event handlers are stripped), so this block
 * is exactly as safe as `update_page_html` — not a script vector.
 *
 * Prefer real blocks when one fits: this block's content is opaque to the
 * editor (no per-field editing, no responsive variables, no template
 * context bindings).
 */
const htmlBlock: BlockType = {
  id: 'core/html',
  name: 'html',
  label: 'HTML',
  icon: 'code',
  category: 'content',
  container: false,
  schema: [
    // textarea (not richtext) — the portal editor shows raw markup in a
    // plain textarea instead of mangling it through a WYSIWYG.
    { name: 'html', type: 'textarea', label: 'HTML', default: '' },
  ],
  template: `<div data-block="html">{{{html}}}</div>`,
  styles: '',
  origin: 'core',
  created_at: ISO_EPOCH,
};

/**
 * The one-off scripting escape hatch.
 *
 * `core/html` covers markup no block models; this covers markup that needs
 * BEHAVIOUR. Before it existed, per-page JS had only two homes: a whole
 * custom BlockType (right for a reusable widget, heavy ceremony for a single
 * placement) or `settings.scripts_head` (site-wide, wrong scope). `<script>`
 * written into page or block markup is stripped by the renderer's sanitizer
 * no matter which credential wrote it, and that stays true — this block gives
 * code a declared home instead of loosening the sanitizer.
 *
 * `js` is listed in `script_fields`, which is what puts it under the platform
 * script gate (lib/block-script-gate.ts): the chat AI is gated on
 * `Site.ai_scripts_enabled`; API keys write it under their own authority with
 * an audit entry, and portal humans are trusted. `html` is an
 * ordinary markup field and stays fully sanitized — a `<script>` tag typed in
 * there is still stripped, which is the point of separating the two.
 *
 * The code runs inside an IIFE with `el` bound to this block's root element
 * (see instanceScriptIife in render-blocks.ts). It ships in the page's block
 * bundle, outside the sanitized body, alongside per-type block scripts.
 */
const embed: BlockType = {
  id: 'core/embed',
  name: 'embed',
  label: 'Embed / Script',
  icon: 'code',
  category: 'content',
  container: false,
  schema: [
    { name: 'html', type: 'textarea', label: 'HTML', default: '', help: 'An iframe loads only from an allowed host: YouTube, Vimeo, Google (Maps), Calendly and the hosts added under Site settings › Advanced › Additional iframe hosts. On other hosts the published iframe stays empty.' },
    {
      name: 'js',
      type: 'textarea',
      label: 'JavaScript',
      default: '',
      placeholder: "// `el` is this block's root element\nel.querySelector('button')?.addEventListener('click', () => {})",
    },
    {
      name: 'consent',
      type: 'select',
      label: 'Load after cookie consent',
      options: ['none', 'optional'],
      option_labels: ['Always', 'Only after the visitor accepts all cookies'],
      default: 'none',
      help: 'Choose "Only after…" for a third-party widget that sets cookies or tracks visitors. Its HTML and JavaScript then stay off until the visitor accepts all cookies in the cookie banner; until then a short note with a button that opens the banner is shown. Needs the cookie banner (Site settings › Integrations). Leave "Always" for a vendor snippet that asks for consent itself.',
    },
    {
      name: 'consent_placeholder',
      type: 'text',
      label: 'Note before consent',
      default: '',
      placeholder: 'This content is shown when you accept all cookies.',
      help: 'Shown in place of the embed until the visitor accepts all cookies. Leave empty for a built-in sentence in the page language.',
    },
    {
      name: 'reserved_height',
      type: 'text',
      label: 'Reserved height',
      default: '',
      placeholder: '480px',
      help: 'Space kept for the embed, so the page does not jump when it appears: pixels (480 or 480px), rem or vh. The block is never lower than this, also after the embed has loaded. Empty: the height its iframe sets, if any, until the iframe is shown.',
      min_render_version: 37,
    },
    {
      name: 'fallback',
      type: 'richtext',
      label: 'Fallback content',
      default: '',
      help: 'Shown instead of the embed when it has not loaded a few seconds after it came into view, or when the browser blocks it (some phones block third-party widgets). Add a sentence and a link to the same content, such as the vendor page. Empty: nothing is shown.',
      min_render_version: 37,
    },
  ],
  script_fields: ['js'],
  template: `<div data-block="embed">{{{html}}}</div>`,
  styles: '',
  origin: 'core',
  created_at: ISO_EPOCH,
};

/**
 * Ordered for grouping in the editor's block picker:
 * layout → content → media → forms.
 */
// Version 4 styles for the lists that version 4 renders.
teamMember.render_versions![0]!.styles = `${teamMember.styles}
[data-block="team_member"] .block-team-socials { list-style: none; display: flex; flex-wrap: wrap; justify-content: center; gap: 0.5rem 1rem; margin: 0.75rem 0 0; padding: 0; font-size: 0.875rem; }
[data-block="team_member"] .block-team-social { color: inherit; text-transform: capitalize; }`;
pricingPlan.render_versions![0]!.styles = `${pricingPlan.styles}
[data-block="pricing_plan"] .block-pricing-features li { display: flex; gap: 0.5rem; align-items: baseline; }
[data-block="pricing_plan"] .block-pricing-features li::before { content: "✓"; color: var(--color-primary, currentColor); font-weight: 700; }
[data-block="pricing_plan"] .block-pricing-features li[data-included="false"] { opacity: 0.55; text-decoration: line-through; }
[data-block="pricing_plan"] .block-pricing-features li[data-included="false"]::before { content: "–"; color: inherit; }`;

// Render version 37: an embed keeps its height while loading and can show fallback content (embed-fallback.ts).
embed.render_versions = [{
  from: 37,
  template: `<div data-block="embed"{{{embed_attrs}}}>{{{html}}}{{{embed_fallback_html}}}</div>`,
  styles: EMBED_STYLES_V37,
}];

// Render version 7: the options these blocks declared now render
// (block-media.ts). Earlier versions keep the templates above.
video.render_versions = [{
  from: 7,
  script: VIDEO_FACADE_RUNTIME,
  template: `<div data-block="video" data-source="{{source}}" style="--aspect_ratio:{{aspect_ratio}}">{{{video_html}}}</div>`,
  styles: `${video.styles}
[data-block="video"]:empty { display: none; }
[data-block="video"] .tr-video-facade { position:absolute;inset:0;width:100%;height:100%;border:0;border-radius:.5rem;overflow:hidden;background:#111;color:#fff;cursor:pointer;display:grid;place-items:center;font:inherit;text-decoration:none; }
[data-block="video"] .tr-video-facade img { position:absolute;inset:0;width:100%;height:100%;object-fit:cover; }
[data-block="video"] .tr-video-facade span { z-index:1;position:relative;padding:.75rem 1rem;background:#111;color:#fff;border-radius:.3rem; }
[data-block="video"] .tr-video-facade:focus-visible { outline:3px solid currentColor;outline-offset:3px; }
[data-block="video"] video { position: absolute; inset: 0; width: 100%; height: 100%; border-radius: 0.5rem; background: #000; object-fit: contain; }`,
}];
navigation.render_versions = [{
  from: 16,
  template: navigation.template!.replace('<span>{{menu_label}}</span><span aria-hidden="true">☰</span>', '<span class="block-navigation-toggle-label">{{menu_label}}</span><span class="block-navigation-toggle-icon" aria-hidden="true">☰</span>'),
}];

hero.render_versions = [{
  from: 7,
  template: hero.template!.replace('<div class="block-hero-inner">', '{{{hero_video_html}}}<div class="block-hero-inner">'),
  styles: `${hero.styles}
[data-block="hero"] > .block-hero-video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; z-index: 0; pointer-events: none; }
[data-block="hero"] > .block-hero-video-toggle { position: absolute; right: 1rem; bottom: 1rem; z-index: 3; inline-size: 2.75rem; block-size: 2.75rem; display: inline-flex; align-items: center; justify-content: center; border: 0; border-radius: 50%; background: rgba(0,0,0,0.6); color: #fff; cursor: pointer; }
[data-block="hero"] > .block-hero-video-toggle[hidden] { display: none; }
[data-block="hero"] > .block-hero-video-toggle:focus-visible { outline: 2px solid #fff; outline-offset: 2px; box-shadow: 0 0 0 4px #000; }
@media (prefers-reduced-motion: reduce) { [data-block="hero"] > .block-hero-video, [data-block="hero"] > .block-hero-video-toggle { display: none; } }`,
  script: HERO_VIDEO_RUNTIME,
}];
// From version 14 a card date reads in the page language and keeps the machine-readable date.
postCard.render_versions = [...(postCard.render_versions ?? []), { from: 14, template: postCard.template!.replace('<time class="block-postcard-date">{{date}}</time>', '<time class="block-postcard-date" datetime="{{date_iso}}">{{date}}</time>') }];
// From version 14 the hero and call to action name their content width, so they line up with sections.
hero.render_versions.push({ from: 14, template: hero.render_versions[0]!.template!.replace('<section data-block="hero" ', '<section data-block="hero" data-width="{{width}}" ') });
// From version 27 the pause button is optional, and reduced motion stops the video without one.
hero.render_versions.push({ from: 27, script: HERO_VIDEO_OPTIONAL_PAUSE_RUNTIME });
cta.render_versions = [{ from: 14, template: cta.template!.replace('<section data-block="cta" ', '<section data-block="cta" data-width="{{width}}" ') }];
testimonial.render_versions = [{
  from: 7,
  template: testimonial.template!.replace('<blockquote class="block-testimonial-quote">', '{{{rating_html}}}<blockquote class="block-testimonial-quote">'),
  styles: `${testimonial.styles}
[data-block="testimonial"] .block-testimonial-rating { margin: 0 0 0.75rem; font-size: 1.125rem; line-height: 1; letter-spacing: 0.1em; color: var(--testimonial-rating-color, #b45309); }`,
}];

// ─── Render version 16 ──────────────────────────────────────────────────
// Settings that reach CSS as data attributes (render-v16.ts emits one for
// each select or number field the version 16 CSS reads), no !important, and
// hooks for site CSS. Each version 16 entry derives from the output the block
// already renders at version 16, so older versions keep theirs unchanged.

/** Replace every occurrence of each search text; throws when the base output no longer contains it. */
function edit(text: string, ...pairs: Array<[string, string]>): string {
  let out = text;
  for (const [search, replacement] of pairs) {
    if (!out.includes(search)) throw new Error(`tier1 render version 16: base output lacks ${JSON.stringify(search.slice(0, 80))}`);
    out = out.split(search).join(replacement);
  }
  return out;
}

/** Set a block's version 16 output, merging with a version 16 entry it already has. */
function atVersion16(type: BlockType, change: (base: { template: string; styles: string; script: string }) => { template?: string; styles?: string; script?: string }): void {
  const entry = change(blockOutputForVersion(type, 16));
  const versions = type.render_versions ??= [];
  const existing = versions.find(version => version.from === 16);
  if (existing) Object.assign(existing, entry);
  else versions.push({ from: 16, ...entry });
}

/** `[data-block="x"][data-gap="sm"] { --var: 1rem }` for each gap token. */
const gapTokenRules = (block: string, variable: string) => Object.entries(GAP_TOKENS)
  .map(([token, value]) => `[data-block="${block}"][data-gap="${token}"] { ${variable}: ${value}; }`).join('\n');

/** A text colour applies only when one is chosen; the block's own headings take it too. */
const textColorRules = (root: string, heading?: string) => `${root}[data-text-color]:not([data-text-color=""]) { color: var(--text-color); }${heading ? `
${root}[data-text-color]:not([data-text-color=""]) ${heading} { color: inherit; }` : ''}`;

atVersion16(container, ({ template, styles }) => ({
  template: edit(template,
    ['data-min-h="{{min_height}}"', 'data-min-h="{{min_height}}" data-text-color="{{text_color}}"'],
    ['--background_fit:{{background_fit}};', '--background_fit:{{background_fit}};--text-color:{{text_color}};']),
  styles: `${styles}
/* Icon pairing off: a stacked container with an icon keeps its ordinary column layout. */
[data-block="container"][data-column-only="true"][data-icon-pairing="off"]:has(> [data-block="icon"] + [data-block], > [data-block="icon"] + style + [data-block]) { display:flex; row-gap:var(--gap_px, var(--container-gap,var(--block-gap,1rem))); column-gap:var(--gap_px, var(--container-gap,var(--block-gap,1rem))); align-items:var(--align_cross, stretch); }
/* A chosen text colour applies to everything inside, headings included. */
:is([data-block="container"], [data-block="semantic-container"])[data-text-color]:not([data-text-color=""]) { color:var(--text-color); --color-text:var(--text-color); }`,
}));

// The stacking rules set a variable that is never written inline, so they need no !important.
atVersion16(grid, ({ styles }) => ({
  styles: edit(styles,
    [`     the static inline value. Reading the variable is necessary but NOT
     sufficient: because the baseline --cols is inline, the @media overrides
     (both the responsive compiler's and stack_at below) must be !important
     to win the cascade. */`, `     the static inline value. stack_at sets --stack-cols, which is never
     inline, so it wins over --cols without !important. */`],
    ['[data-block="grid"] { --container-gap:var(--grid-gap, 1rem);', '[data-block="grid"] { --container-gap:var(--grid-gap, 1rem); --stack-cols:initial;'],
    ['var(--cols, 3)', 'var(--stack-cols, var(--cols, 3))'],
    [`   !important is REQUIRED: the column count rides on an inline style=--cols:N
   baseline, and an inline custom property outranks any stylesheet rule — so a
   plain non-important --cols:1 here is shadowed by the inline value and the
   grid never collapses. (Verified in-browser.) */`, `   The rule sets --stack-cols (never inline) and the columns themselves, so it
   wins over the inline --cols and the grid defaults without !important. */`],
    ['{ --cols: 1 !important; }', '{ --stack-cols: 1; grid-template-columns: minmax(0, 1fr); }']),
}));

atVersion16(icon, ({ template, styles }) => ({
  template: edit(template,
    ['<span data-block="icon" ', '<span data-block="icon" data-background="{{background}}" '],
    ['--color:{{color}}">', '--color:{{color}};--icon-background:{{background}}">']),
  styles: `${styles}
/* Circle and square styles put the icon on a surface: the chosen background, else a faint tint. */
[data-block="icon"]:is([data-icon-style="circle-bg"], [data-icon-style="square-bg"]) svg { box-sizing:content-box; padding:var(--icon-padding, .5em); border-radius:var(--icon-radius, 50%); background:var(--icon-surface, rgba(0,0,0,0.05)); }
[data-block="icon"][data-icon-style="square-bg"] { --icon-radius:.35em; }
[data-block="icon"][data-background]:not([data-background=""]) { --icon-surface:var(--icon-background); }`,
}));

atVersion16(iconBox, ({ styles }) => ({
  styles: `${styles}
/* Beside the text (icon-left, icon-right) the icon and text line up at the top, middle or bottom. */
[data-block="icon_box"][data-vertical-align="center"] > :is(.block-iconbox-icon, .block-iconbox-body) { margin-block:auto; }
[data-block="icon_box"][data-vertical-align="end"] > :is(.block-iconbox-icon, .block-iconbox-body) { margin-block-start:auto; }`,
}));

atVersion16(hero, ({ template, styles }) => ({
  template: edit(template,
    ['<section data-block="hero" ', '<section data-block="hero" data-text-color="{{text_color}}" '],
    [';--bg-image:url({{image}})">', ';--bg-image:url({{image}});--text-color:{{text_color}}">'],
    ['<h1 class="block-hero-heading">{{heading}}</h1>', '<{{=heading_level}} class="block-hero-heading">{{heading}}</{{=heading_level}}>'],
    ['<img src="{{image}}" alt="" loading="eager" />', '<img src="{{image}}" alt="{{image_alt}}" loading="eager" />']),
  styles: `${edit(styles,
    ['grid-template-columns: 1fr 1fr; gap: 3rem;', 'grid-template-columns: 1fr 1fr; gap: var(--hero-gap, 3rem);'],
    ['background: rgba(0,0,0,0.5);', 'background: var(--hero-overlay-color, rgba(0,0,0,0.5));'],
    [`  [data-block="hero"] .block-hero-inner { grid-template-columns: 1fr; gap: 2rem; }
  [data-block="hero"] .block-hero-media { order: 2 !important; }
  [data-block="hero"] .block-hero-text  { order: 1 !important; }`, `  [data-block="hero"] .block-hero-inner { grid-template-columns: 1fr; gap: var(--hero-gap, 2rem); }
  /* Stacked order: after the split-right column order, at the same specificity. */
  [data-block="hero"][data-stack-order="text-first"] .block-hero-media { order: 2; }
  [data-block="hero"][data-stack-order="text-first"] .block-hero-text  { order: 1; }
  [data-block="hero"][data-stack-order="image-first"] .block-hero-media { order: 1; }
  [data-block="hero"][data-stack-order="image-first"] .block-hero-text  { order: 2; }`])}
${gapTokenRules('hero', '--hero-gap')}
[data-block="hero"][data-image-max="sm"] .block-hero-media img { max-inline-size:min(100%, 20rem); margin-inline:auto; }
[data-block="hero"][data-image-max="md"] .block-hero-media img { max-inline-size:min(100%, 28rem); margin-inline:auto; }
[data-block="hero"][data-image-max="lg"] .block-hero-media img { max-inline-size:min(100%, 34rem); margin-inline:auto; }
${textColorRules('[data-block="hero"]', '.block-hero-heading')}`,
}));

atVersion16(cta, ({ template, styles }) => ({
  template: edit(template,
    ['<section data-block="cta" ', '<section data-block="cta" data-text-color="{{text_color}}" '],
    ['--bg-image:url({{background_image}})">', '--bg-image:url({{background_image}});--text-color:{{text_color}}">'],
    ['<h2 class="block-cta-heading">{{heading}}</h2>', '<{{=heading_level}} class="block-cta-heading">{{heading}}</{{=heading_level}}>'],
    ['  </div>\n</section>', '  </div>\n  {{#background_image}}<div class="block-cta-media"><img src="{{background_image}}" alt="{{image_alt}}" loading="lazy" decoding="async" /></div>{{/background_image}}\n</section>']),
  styles: `${edit(styles,
    ['background-size: cover; background-position: center; }', 'background-size: cover; background-position: calc(var(--background_focal_x, 50) * 1%) calc(var(--background_focal_y, 50) * 1%); }'])}
/* Image position left or right puts the image beside the text; it stacks above the text when the band is narrow. */
[data-block="cta"] > .block-cta-media { display:none; }
[data-block="cta"]:is([data-image-pos="left"], [data-image-pos="right"]):has(> .block-cta-media) { display:flex; flex-wrap:wrap-reverse; align-items:center; gap:var(--cta-gap, clamp(1.5rem, 1rem + 3vw, 3rem)); }
[data-block="cta"][data-image-pos="left"]:has(> .block-cta-media) { flex-direction:row-reverse; }
[data-block="cta"]:is([data-image-pos="left"], [data-image-pos="right"]) > .block-cta-media { display:block; flex:1 1 16rem; min-width:0; }
[data-block="cta"]:is([data-image-pos="left"], [data-image-pos="right"]):has(> .block-cta-media) > .block-cta-inner { flex:999 1 18rem; margin-inline:0; }
[data-block="cta"] > .block-cta-media img { display:block; width:100%; height:auto; border-radius:var(--cta-image-radius, 0.5rem); }
${textColorRules('[data-block="cta"]')}`,
}));

atVersion16(testimonial, ({ template, styles }) => ({
  template: edit(template,
    ['<figure data-block="testimonial" data-style="{{style}}">', '<figure data-block="testimonial" data-style="{{style}}" data-background="{{background}}" style="--testimonial-bg:{{background}}">']),
  styles: `${edit(styles,
    ['.block-testimonial-avatar { width: 2.5rem; height: 2.5rem;', '.block-testimonial-avatar { width: var(--avatar_size_px, 2.5rem); height: var(--avatar_size_px, 2.5rem);'])}
[data-block="testimonial"][data-background]:not([data-background=""]) { background:var(--testimonial-bg); }
/* Centred: the quote and the author line are centred, the avatar above the name. */
[data-block="testimonial"][data-align="center"] { text-align:center; }
[data-block="testimonial"][data-align="center"] .block-testimonial-cite { flex-direction:column; align-items:center; }
[data-block="testimonial"][data-align="center"] .block-testimonial-meta { flex:none; }
[data-block="testimonial"][data-align="center"] .block-testimonial-logo { margin-left:0; }`,
}));

atVersion16(teamMember, ({ template, styles }) => ({
  template: edit(template,
    ['<h3 class="block-team-name">{{name}}</h3>', '<{{=heading_level}} class="block-team-name">{{name}}</{{=heading_level}}>']),
  styles: `${edit(styles,
    // An auto photo declares no aspect ratio, so its width and height attributes keep its space before it loads.
    ['aspect-ratio: 1; object-fit: cover; border-radius: 0.5rem; margin-bottom: 0.75rem; background: var(--color-bg-subtle, #f3f4f6); }',
      'object-fit: cover; border-radius: var(--team-photo-radius, 0.5rem); margin-bottom: 0.75rem; background: var(--color-bg-subtle, #f3f4f6); }\n[data-block="team_member"]:where(:not([data-photo-aspect="auto"])) .block-team-photo { aspect-ratio: var(--team-photo-aspect, 1); }'],
    ['rgba(0,0,0,0.7)', 'var(--team-overlay-color, rgba(0,0,0,0.7))'])}
[data-block="team_member"][data-photo-aspect="auto"] { --team-photo-aspect:auto; }
[data-block="team_member"][data-photo-aspect="landscape"] { --team-photo-aspect:16 / 9; }
[data-block="team_member"][data-photo-aspect="portrait"] { --team-photo-aspect:3 / 4; }
[data-block="team_member"][data-radius="none"] { --team-photo-radius:0; }
[data-block="team_member"][data-radius="lg"] { --team-photo-radius:1.25rem; }
[data-block="team_member"][data-radius="xl"] { --team-photo-radius:1.75rem; }
[data-block="team_member"][data-radius="full"] { --team-photo-radius:50%; }
[data-block="team_member"][data-align="left"] { text-align:start; }
[data-block="team_member"][data-align="left"] .block-team-socials { justify-content:flex-start; }
[data-block="team_member"][data-align="left"] .block-team-link .block-team-photo { margin-inline:0; }`,
}));

atVersion16(pricingPlan, ({ template, styles }) => ({
  template: edit(template,
    ['<div data-block="pricing_plan" data-highlight="{{highlight}}">', '<div data-block="pricing_plan" data-highlight="{{highlight}}" data-background="{{background}}" style="--pricing-bg:{{background}}">'],
    ['<h3 class="block-pricing-name">{{name}}</h3>', '<{{=heading_level}} class="block-pricing-name">{{name}}</{{=heading_level}}>']),
  styles: `${edit(styles, ['border: 1px solid rgba(0,0,0,0.1);', 'border: 1px solid var(--pricing-border, rgba(0,0,0,0.1));'])}
[data-block="pricing_plan"][data-background]:not([data-background=""]) { background:var(--pricing-bg); }`,
}));

atVersion16(logoItem, ({ styles }) => ({
  styles: `${styles}
[data-block="logo_item"][data-height-px] img { height:var(--height_px); max-height:none; object-fit:contain; }`,
}));

atVersion16(stepCard, ({ template, styles }) => ({
  template: edit(template,
    ['<h3 class="block-step-title">{{title}}</h3>', '<{{=heading_level}} class="block-step-title">{{title}}</{{=heading_level}}>']),
  styles: `${edit(styles, ['.block-step-icon  { font-size: 1.5rem; }', '.block-step-icon  { font-size: var(--icon_size_px, 1.5rem); }'])}
/* Marker beside the title: the number and icon sit in a column of their own, the description under the title. */
[data-block="step_card"][data-layout="icon-left"] { display:grid; grid-template-columns:auto minmax(0, 1fr); align-items:center; column-gap:var(--step-marker-gap, 0.75rem); }
[data-block="step_card"][data-layout="icon-left"] > .block-step-title { margin-block-start:0; }
[data-block="step_card"][data-layout="icon-left"] > .block-step-text { grid-column:2; }
[data-block="step_card"][data-align="center"] { text-align:center; }
[data-block="step_card"][data-align="center"] .block-step-marker { justify-content:center; }`,
}));

const NAVIGATION_COLLAPSE_WIDTHS = ['576', '768', '769', '1024'];
atVersion16(navigation, ({ template, styles, script }) => ({
  template: edit(template,
    ['<nav data-block="navigation" aria-label="{{aria_label}}">', '<nav data-block="navigation" aria-label="{{aria_label}}" data-color="{{color}}" style="--link-color:{{color}}">']),
  styles: `${edit(styles,
    ['gap: 0.4rem 1.25rem;', 'gap: var(--gap_px, 0.4rem 1.25rem);'],
    [`@media (max-width: 1023px) {
  [data-block="navigation"] .block-navigation-list { flex-direction: column; align-items: stretch; }
  [data-block="navigation"]${NAVIGATION_ENHANCED} .block-navigation-toggle { display: flex; }
  [data-block="navigation"][data-enhanced="true"] .block-navigation-list[hidden] { display: none; }
  [data-block="navigation"]${NAVIGATION_EXPECTED} .block-navigation-list { display: none; }
}`, NAVIGATION_COLLAPSE_WIDTHS.map(width => `@media (max-width: ${Number(width) - 1}px) {
  [data-block="navigation"][data-collapse-below="${width}"] .block-navigation-list { flex-direction: column; align-items: stretch; }
  [data-block="navigation"][data-collapse-below="${width}"]${NAVIGATION_ENHANCED} .block-navigation-toggle { display: flex; }
  [data-block="navigation"][data-collapse-below="${width}"][data-enhanced="true"] .block-navigation-list[hidden] { display: none; }
  [data-block="navigation"][data-collapse-below="${width}"]${NAVIGATION_EXPECTED} .block-navigation-list { display: none; }
}`).join('\n')])}
[data-block="navigation"][data-color]:not([data-color=""]) :is(a, .block-navigation-toggle) { color:var(--link-color); }
[data-block="navigation"][data-toggle-size-px] .block-navigation-toggle > .block-navigation-toggle-icon { inline-size:var(--toggle_size_px); block-size:calc(var(--toggle_size_px) * 8 / 11); }`,
  // The menu collapses below the chosen width; "never" keeps the links in a row.
  script: edit(script, [`const mobile = window.matchMedia('(max-width: 1023px)');`, `const below = Number(el.dataset.collapseBelow || 1024);
  const mobile = window.matchMedia(below > 0 ? '(max-width: ' + (below - 1) + 'px)' : 'not all');`]),
}));

atVersion16(accordion, ({ template, styles }) => ({
  template: edit(template,
    ['<details{{#accordion_open}} open{{/accordion_open}}><summary>{{title}}</summary><div>{{{content}}}</div></details>',
      '<details class="block-accordion-item"{{#accordion_open}} open{{/accordion_open}}><summary class="block-accordion-title">{{title}}</summary><div class="block-accordion-panel">{{{content}}}</div></details>']),
  styles: edit(styles,
    ['rgba(0,0,0,0.1)', 'var(--accordion-border, rgba(0,0,0,0.1))'],
    ['rgba(0,0,0,0.05)', 'var(--accordion-divider, rgba(0,0,0,0.05))']),
}));

atVersion16(video, ({ template, styles }) => ({
  template: edit(template,
    ['{{{video_html}}}</div>', '<div class="block-video-frame">{{{video_html}}}</div>{{#caption}}<p class="block-video-caption">{{caption}}</p>{{/caption}}</div>']),
  // The player keeps its aspect in a frame, so a caption can sit below it.
  styles: `${edit(styles,
    ['[data-block="video"] { position: relative; width: 100%; }', '[data-block="video"] { width: 100%; }\n[data-block="video"] > .block-video-frame { position: relative; }'],
    ['[data-block="video"][style*="--aspect_ratio:16:9"] { aspect-ratio: 16/9; }', '[data-block="video"][data-aspect-ratio="16:9"] > .block-video-frame { aspect-ratio: 16/9; }'],
    ['[data-block="video"][style*="--aspect_ratio:4:3"]  { aspect-ratio: 4/3; }', '[data-block="video"][data-aspect-ratio="4:3"] > .block-video-frame { aspect-ratio: 4/3; }'],
    ['[data-block="video"][style*="--aspect_ratio:1:1"]  { aspect-ratio: 1/1; }', '[data-block="video"][data-aspect-ratio="1:1"] > .block-video-frame { aspect-ratio: 1/1; }'],
    ['[data-block="video"][style*="--aspect_ratio:9:16"] { aspect-ratio: 9/16; max-width: 24rem; margin-inline: auto; }', '[data-block="video"][data-aspect-ratio="9:16"] { max-width: 24rem; margin-inline: auto; }\n[data-block="video"][data-aspect-ratio="9:16"] > .block-video-frame { aspect-ratio: 9/16; }'],
    ['[data-block="video"]:empty { display: none; }', '[data-block="video"]:has(> .block-video-frame:empty) { display: none; }'],
    ['border-radius: 0.5rem;', 'border-radius: var(--video-radius, 0.5rem);'],
    ['border-radius:.5rem;', 'border-radius:var(--video-radius, .5rem);'])}
[data-block="video"][data-width="narrow"] { max-width: 32rem; }
[data-block="video"][data-width="normal"] { max-width: 48rem; }
[data-block="video"][data-width="wide"] { max-width: 64rem; }
[data-block="video"]:not([data-width="full"]) { margin-inline: auto; }
[data-block="video"][data-align="left"] { margin-inline-start: 0; }
[data-block="video"][data-align="right"] { margin-inline-end: 0; }
[data-block="video"][data-radius="none"] { --video-radius: 0; }
[data-block="video"][data-radius="lg"] { --video-radius: 1.25rem; }
[data-block="video"][data-radius="xl"] { --video-radius: 1.75rem; }
[data-block="video"] .block-video-caption { margin: 0; padding: 0.5rem 0; font-size: 0.875rem; opacity: 0.7; text-align: center; }`,
}));

atVersion16(mediaCard, ({ template, styles }) => ({
  template: edit(template,
    ['    <{{=heading_level}} class="block-mediacard-heading">', '    <span class="block-mediacard-eyebrow">{{eyebrow}}</span>\n    <{{=heading_level}} class="block-mediacard-heading">'],
    ['    <a class="block-btn block-btn-primary block-mediacard-button" href="{{button_url}}">{{button_label}}</a>\n', `    <div class="block-mediacard-actions">
      <a class="block-btn block-btn-primary block-mediacard-button" href="{{button_url}}">{{button_label}}</a>
      <a class="block-btn block-btn-secondary block-mediacard-secondary" href="{{secondary_url}}">{{secondary_label}}</a>
    </div>\n`]),
  styles: `${edit(styles,
    ['[data-block="media_card"] { display: flex; align-items: stretch; gap: 2.5rem;', '[data-block="media_card"] { display: flex; align-items: stretch; gap: var(--mc-gap, 2.5rem); padding: var(--padding_px, 0);'],
    ['{ flex-direction: column-reverse; gap: 1.25rem; }', `{ flex-direction: column-reverse; gap: var(--mc-gap, 1.25rem); }
  [data-block="media_card"][data-stack-order="text-first"] { flex-direction: column; }`])}
${gapTokenRules('media_card', '--mc-gap')}
/* Text first: when the card wraps (a narrow column) the text stays above the image. */
[data-block="media_card"][data-stack-order="text-first"] { flex-wrap: wrap; }
[data-block="media_card"][data-vertical-align="top"] .block-mediacard-body { justify-content: flex-start; }
[data-block="media_card"][data-vertical-align="end"] .block-mediacard-body { justify-content: flex-end; }
[data-block="media_card"] .block-mediacard-eyebrow { display: inline-block; align-self: flex-start; font-size: 0.875rem; text-transform: uppercase; letter-spacing: 0.05em; opacity: 0.7; }
[data-block="media_card"] .block-mediacard-eyebrow:empty { display: none; }
[data-block="media_card"] .block-mediacard-actions { display: flex; flex-wrap: wrap; gap: 0.75rem; }
[data-block="media_card"] .block-mediacard-actions:not(:has(a:not(:empty))) { display: none; }
[data-block="media_card"] .block-btn:empty { display: none; }
[data-block="media_card"] .block-btn-secondary { background: transparent; color: var(--color-primary, #111); box-shadow: inset 0 0 0 2px currentColor; }
[data-block="media_card"][data-actions-align="center"] .block-mediacard-actions { justify-content: center; }
[data-block="media_card"][data-actions-align="end"] .block-mediacard-actions { justify-content: flex-end; }
[data-block="media_card"][data-actions-align="stretch"] .block-mediacard-actions > a { flex: 1 1 auto; text-align: center; }`,
}));

atVersion16(featureRow, ({ template, styles }) => ({
  template: edit(template,
    ['<section data-block="feature_row" ', '<section data-block="feature_row" data-text-color="{{text_color}}" '],
    ['style="--gap:{{gap}};', 'style="--text-color:{{text_color}};--gap:{{gap}};']),
  styles: `${styles}
[data-block="feature_row"][data-valign="end"] .block-frow-inner { align-items: end; }
/* Text alignment; unset, the text keeps the alignment it inherits. */
[data-block="feature_row"] .block-frow-body { text-align: var(--frow-text-align); }
[data-block="feature_row"][data-text-align="start"] { --frow-text-align: start; }
[data-block="feature_row"][data-text-align="center"] { --frow-text-align: center; }
[data-block="feature_row"][data-text-align="end"] { --frow-text-align: end; }
[data-block="feature_row"][data-actions-align="center"] .block-frow-actions { justify-content: center; }
[data-block="feature_row"][data-actions-align="end"] .block-frow-actions { justify-content: flex-end; }
[data-block="feature_row"][data-actions-align="stretch"] .block-frow-actions > a { flex: 1 1 auto; text-align: center; }
/* An image aspect gives every row's image the same shape, cropped (cover) or letterboxed (contain). */
[data-block="feature_row"]:not([data-image-aspect="auto"]) .block-frow-media img { object-fit: cover; }
[data-block="feature_row"][data-image-aspect="landscape"] .block-frow-media img { aspect-ratio: 16 / 9; }
[data-block="feature_row"][data-image-aspect="square"] .block-frow-media img { aspect-ratio: 1; }
[data-block="feature_row"][data-image-aspect="portrait"] .block-frow-media img { aspect-ratio: 3 / 4; }
[data-block="feature_row"][data-image-fit="contain"] .block-frow-media img { object-fit: contain; }
${textColorRules('[data-block="feature_row"]', '.block-frow-heading')}`,
}));

atVersion16(search, ({ styles }) => ({
  styles: `${edit(styles, ['[data-block="search"] { max-width: 40rem;', '[data-block="search"] { max-width: var(--max_width_px, 40rem);'])}
[data-block="search"][data-align="left"] { margin-inline-start: 0; }
[data-block="search"][data-align="right"] { margin-inline-end: 0; }`,
}));

atVersion16(tableOfContents, ({ template }) => ({
  template: edit(template, ['<strong>{{title}}</strong><ol>', '<strong class="block-toc-title">{{title}}</strong><ol class="block-toc-list">']),
}));

// Render version 26: the styles of clickable cards travel with the grid (clickable-cards.ts).
grid.render_versions = [...(grid.render_versions ?? []), { from: CLICKABLE_CARDS_RENDER_VERSION, styles: `${blockOutputForVersion(grid, CLICKABLE_CARDS_RENDER_VERSION - 1).styles}\n${CLICKABLE_CARD_CSS}` }];

// ─── Render version 29 ──────────────────────────────────────────────────
// Secondary text (eyebrows, subheadings, roles, captions, card text) is no
// longer faded with opacity. Faded to .7, the default #0f172a on white still
// reads at 6.6:1, but text that just meets 4.5:1 (#767676 on white) falls to
// 2.6:1. Only the full text colour holds on every theme whose text is
// readable; size, case and weight still set the text apart.

/** Add a render version 29 entry: the version 28 styles with each search text replaced, plus `extra`. */
function readableFrom29(type: BlockType, pairs: Array<[string, string]>, extra = ''): void {
  let styles = blockOutputForVersion(type, READABLE_TEXT_RENDER_VERSION - 1).styles;
  for (const [search, replacement] of pairs) {
    if (!styles.includes(search)) throw new Error(`tier1 render version 29: ${type.id} styles lack ${JSON.stringify(search.slice(0, 80))}`);
    styles = styles.split(search).join(replacement);
  }
  type.render_versions = [...(type.render_versions ?? []), { from: READABLE_TEXT_RENDER_VERSION, styles: extra ? `${styles}\n${extra}` : styles }];
}

readableFrom29(iconBox, [['.block-iconbox-text { line-height: 1.5; opacity: 0.85; }', '.block-iconbox-text { line-height: 1.5; }']]);
// White text on a full-width image (or its video) gets a scrim when no text
// colour is chosen: 55% black (--hero-scrim) over the picture, under the
// overlay chosen, which still darkens it further. White on a white image
// behind 55% black (#737373) is 4.76:1. The secondary button takes the white
// text colour there. A hero without text keeps its image as it was.
const HERO_WHITE_TEXT = '[data-block="hero"][style*="--layout:full-image"]:not([style*="--bg-image:url()"])[data-text-color=""]:has(> .block-hero-inner > .block-hero-text :is(.block-hero-eyebrow, .block-hero-heading, .block-hero-sub, .block-btn-secondary):not(:empty))';
readableFrom29(hero, [
  ['\n  opacity: 0.7; margin-bottom: 0.5rem;\n', '\n  margin-bottom: 0.5rem;\n'],
  ['line-height: 1.5; opacity: 0.85; margin-bottom: 1.5rem;', 'line-height: 1.5; margin-bottom: 1.5rem;'],
], `${HERO_WHITE_TEXT}::before { content: ""; position: absolute; inset: 0; z-index: 1; background: var(--hero-scrim, rgb(0 0 0 / .55)); pointer-events: none; }
${HERO_WHITE_TEXT} .block-btn-secondary { color: inherit; }`);
readableFrom29(cta, [
  ['letter-spacing: 0.05em; opacity: 0.7; margin-bottom: 0.5rem;', 'letter-spacing: 0.05em; margin-bottom: 0.5rem;'],
  ['.block-cta-sub     { margin-bottom: 1.5rem; opacity: 0.85; }', '.block-cta-sub     { margin-bottom: 1.5rem; }'],
]);
readableFrom29(testimonial, [['[data-block="testimonial"] .block-testimonial-role  { opacity: 0.7; }\n', '']]);
// The overlay layout's text panel is at least 60% black wherever its text
// starts (below its 1rem padding): white on a white photo is then 5.74:1.
readableFrom29(teamMember, [
  ['.block-team-role { display: block; opacity: 0.65; font-size: 0.875rem;', '.block-team-role { display: block; font-size: 0.875rem;'],
  ['.block-team-bio { font-size: 0.875rem; line-height: 1.5; opacity: 0.85; }', '.block-team-bio { font-size: 0.875rem; line-height: 1.5; }'],
  ['linear-gradient(transparent, var(--team-overlay-color, rgba(0,0,0,0.7)))', 'linear-gradient(transparent, rgb(0 0 0 / .6) 1rem, var(--team-overlay-color, rgba(0,0,0,0.7)))'],
]);
// An excluded feature stays struck through, after its own dash marker.
readableFrom29(pricingPlan, [
  ['.block-pricing-period { font-size: 1rem; opacity: 0.6; font-weight: 400; }', '.block-pricing-period { font-size: 1rem; font-weight: 400; }'],
  ['.block-pricing-description { margin: 0; opacity: 0.7; }', '.block-pricing-description { margin: 0; }'],
  ['li[data-included="false"] { opacity: 0.55; text-decoration: line-through; }', 'li[data-included="false"] { text-decoration: line-through; }'],
]);
readableFrom29(stepCard, [['.block-step-text  { line-height: 1.5; opacity: 0.85; }', '.block-step-text  { line-height: 1.5; }']]);
readableFrom29(featureRow, [['letter-spacing: 0.05em; opacity: 0.7; margin-bottom: 0.5rem;', 'letter-spacing: 0.05em; margin-bottom: 0.5rem;']]);
readableFrom29(video, [['font-size: 0.875rem; opacity: 0.7; text-align: center;', 'font-size: 0.875rem; text-align: center;']]);
readableFrom29(mediaCard, [['letter-spacing: 0.05em; opacity: 0.7; }', 'letter-spacing: 0.05em; }']]);

// Render version 30: the click-to-load button's focus ring is white inside and
// near-black outside, so one ring reaches 3:1 against a light or a dark page
// (WCAG 2.4.13, 1.4.11). The white outline before it vanished on light pages.
{
  const styles = blockOutputForVersion(video, VIDEO_FACADE_FOCUS_RENDER_VERSION - 1).styles;
  const focus = '[data-block="video"] .tr-video-facade:focus-visible { outline:3px solid currentColor;outline-offset:3px; }';
  if (!styles.includes(focus)) throw new Error('tier1 render version 30: core/video styles lack the facade focus rule');
  video.render_versions = [...(video.render_versions ?? []), {
    from: VIDEO_FACADE_FOCUS_RENDER_VERSION,
    styles: styles.replace(focus, '[data-block="video"] .tr-video-facade:focus-visible { outline:3px solid #111;outline-offset:3px;box-shadow:0 0 0 3px #fff; }'),
  }];
}

const HERO_ASPECT_RATIOS: ReadonlyArray<[string, string]> = [['21:9', '21/9'], ['16:9', '16/9'], ['4:3', '4/3'], ['1:1', '1']];

// Render version 31: beside or above the text, a hero's aspect ratio shapes
// its image, cropped by image_fit and the focal point, and the hero is as tall
// as its content. Before, the ratio applied to the whole section: 4:3 made a
// split hero 1080px tall on a 1440px screen, and on a phone the section
// (overflow hidden) cut off the stacked image. A full-image hero keeps the
// ratio for the whole hero.
{
  const split = '[data-block="hero"]:not([style*="--layout:full-image"])';
  const ratios = HERO_ASPECT_RATIOS;
  hero.render_versions = [...(hero.render_versions ?? []), {
    from: HERO_IMAGE_ASPECT_RENDER_VERSION,
    styles: `${blockOutputForVersion(hero, HERO_IMAGE_ASPECT_RENDER_VERSION - 1).styles}
${split}[data-aspect] { aspect-ratio:auto; }
${ratios.map(([token, ratio]) => `${split}[data-aspect="${token}"] .block-hero-media img { aspect-ratio:${ratio}; }`).join('\n')}
${split}:is(${ratios.map(([token]) => `[data-aspect="${token}"]`).join(', ')}) .block-hero-media img { object-fit:var(--hero-fit, cover); object-position:calc(var(--focal_x, 50) * 1%) calc(var(--focal_y, 50) * 1%); }`,
  }];
}

// Render version 33: the hero heading follows the heading role of its level
// (h1 or h2): size, weight and line height, with the hero's previous weight
// and line height as fallbacks. Before, it was always the h1 size, weight 700
// and line height 1.2, and the block defaults capped it at 9cqi, so a
// full-width hero heading on a 390px phone was 31.5px whatever the site's H1
// style said. A hero inside a column, grid cell, tab or container keeps the
// cap, so a narrow hero keeps whole words on a line.
{
  const NESTED = ':is(.block-columns-col, [data-block="grid"], .block-tabs-panel, [data-block="container"], [data-block="semantic-container"]) > [data-block="hero"]';
  const fallback = { h1: '1.75rem', h2: '1.375rem' } as const;
  hero.render_versions = [...(hero.render_versions ?? []), {
    from: HERO_HEADING_ROLE_RENDER_VERSION,
    styles: `${blockOutputForVersion(hero, HERO_HEADING_ROLE_RENDER_VERSION - 1).styles}
/* The heading takes the size, weight and line height of the heading role of its level. */
${(['h1', 'h2'] as const).map(level => `[data-block="hero"] ${level}.block-hero-heading { font-size:var(--type-${level}, ${fallback[level]}); font-weight:var(--${level}-weight, 700); line-height:var(--${level}-leading, 1.2); }`).join('\n')}
/* Inside a column, grid cell, tab or container the heading still scales down with the hero. */
${(['h1', 'h2'] as const).map(level => `${NESTED} ${level}.block-hero-heading { font-size:min(var(--type-${level}, ${fallback[level]}), max(1.5rem, 9cqi)); }`).join('\n')}
/* On a full image the secondary button stays light when it takes the site's secondary button style (default_role, block-parts.ts). */
${HERO_WHITE_TEXT} .block-btn-secondary:not([class^="s-"],[class*=" s-"]):not(#\\#) { color: inherit; border-color: currentColor; }`,
  }];
}

// Render version 31: the comma between a testimonial's role and company only
// when it has both. The rule that was to hide it never matched (the separator
// is never empty), so "Regular," was published for a role without a company.
{
  const template = blockOutputForVersion(testimonial, TESTIMONIAL_SEPARATOR_RENDER_VERSION - 1).template;
  const separator = '{{role}}<span class="block-testimonial-sep">, </span>{{company}}';
  if (!template.includes(separator)) throw new Error('tier1 render version 31: core/testimonial template lacks the role separator');
  testimonial.render_versions = [...(testimonial.render_versions ?? []), {
    from: TESTIMONIAL_SEPARATOR_RENDER_VERSION,
    template: template.replace(separator, '{{role}}{{#role}}{{#company}}<span class="block-testimonial-sep">, </span>{{/company}}{{/role}}{{company}}'),
  }];
}

// Render version 34: a plain post card has no padding, background or border,
// so the hover box (tinted background and an inset frame) hugged its text and
// the edge of its image and looked broken. A plain card underlines its title
// link instead, and a focused link keeps its own focus ring. The box stays on
// a card with a panel (appearance card) and on a card that sets its own
// hover_background or hover_border_color: render-blocks.ts writes
// data-hover-box="true" for those and "false" for every other card. Only
// colours and decorations change, so nothing moves.
{
  const base = blockOutputForVersion(postCard, PLAIN_CARD_HOVER_RENDER_VERSION - 1);
  const attribute = ' data-interactive="{{card_interactive}}"';
  if (!base.template.includes(attribute)) throw new Error('tier1 render version 34: core/post_card template lacks data-interactive');
  const box = '[data-block="post_card"][data-interactive="true"]';
  const boxRules = [`${box}:hover {`, `${box}:has(a:active),`, `${box}:has(a:focus-visible) {`];
  let styles = base.styles;
  for (const rule of boxRules) {
    if (!styles.includes(rule)) throw new Error(`tier1 render version 34: core/post_card styles lack ${JSON.stringify(rule)}`);
    styles = styles.replace(rule, rule.replace(box, `${box}[data-hover-box="true"]`));
  }
  const plain = `${box}[data-hover-box="false"]`;
  const titleLink = '.block-postcard-title > .block-postcard-link';
  postCard.render_versions = [...(postCard.render_versions ?? []), {
    from: PLAIN_CARD_HOVER_RENDER_VERSION,
    template: base.template.replace(attribute, `${attribute} data-hover-box="{{card_hover_box}}"`),
    styles: `${styles}
/* A plain card draws no box: its title link is underlined, and a focused link keeps its own focus ring. */
@media (hover:hover) {
  ${plain}:hover { color:var(--card-hover-fg,inherit); }
  ${plain}:has(.block-postcard-link:hover) ${titleLink} { text-decoration:underline;text-underline-offset:.15em; }
}
${plain}:has(a:active),
${plain}:has(a:focus-visible) { color:var(--card-hover-fg,inherit); }
${plain}:has(.block-postcard-link:active) ${titleLink},
${plain}:has(.block-postcard-link:focus-visible) ${titleLink} { text-decoration:underline;text-underline-offset:.15em; }
/* A zooming image clips its frame, so the image link's focus ring is drawn inside the frame. */
[data-block="post_card"][data-hover-box="false"][data-hover-zoom] .block-postcard-media > .block-postcard-link:focus-visible { outline-offset:-2px; }`,
  }];
}

// Render version 36: post cards, from the defaults site builders had to correct
// on every site.
// - One calm hover. The card's outline animated from the text colour to the
//   hover colour (a dark flash), and the image's frame, positioned above the
//   card, covered the inset outline. Hover and taps now tint the background
//   and/or colour a border the card always has (transparent at rest), so the
//   image never covers it; the outline is only the keyboard focus ring,
//   outside the card and already in its colour at rest. hover_effect chooses
//   the feedback; automatic is the version 34 choice (render-blocks.ts writes
//   data-hover).
// - image_fit contain also applies to the image inside the frame: a later
//   default cropped it with object-fit cover, which cut logos in partner lists.
// - A card without a title writes no empty heading.
// - The meta line wraps between the date and the author, never inside the
//   date, and takes the site's small text size instead of a fixed 14px; the
//   actions sit further from the text than the text lines from each other.
// - Titles break only between words (or inside a word wider than the card),
//   without automatic hyphens; a download button keeps its words whole.
{
  const base = blockOutputForVersion(postCard, CARD_HOVER_RENDER_VERSION - 1);
  const replace = (text: string, from: string, to: string) => {
    if (!text.includes(from)) throw new Error(`tier1 render version 36: core/post_card lacks ${JSON.stringify(from.slice(0, 80))}`);
    return text.replace(from, to);
  };
  let template = replace(base.template, ' data-hover-box="{{card_hover_box}}"', ' data-hover-box="{{card_hover_box}}" data-hover="{{card_hover}}"');
  template = replace(template, '<{{=heading_level}} class="block-postcard-title">{{{post_card_title_html}}}</{{=heading_level}}>',
    '{{#post_card_has_title}}<{{=heading_level}} class="block-postcard-title">{{{post_card_title_html}}}</{{=heading_level}}>{{/post_card_has_title}}');
  let styles = replace(base.styles, '[data-block="post_card"][data-interactive="true"] { transition:background-color 160ms,color 160ms,outline-color 160ms; }',
    '[data-block="post_card"][data-interactive="true"] { transition:background-color 160ms,color 160ms,border-color 160ms; outline-color:var(--card-hover-border); }');
  styles = replace(styles, 'text-align:center;overflow-wrap:anywhere;color:var(--download-color,inherit); }', 'text-align:center;overflow-wrap:normal;color:var(--download-color,inherit); }');
  // The version 34 hover rules, box and plain, give way to the rules below.
  for (const rule of [
    '  [data-block="post_card"][data-interactive="true"][data-hover-box="true"]:hover { background:var(--card-hover-bg);color:var(--card-hover-fg,inherit);outline:1px solid var(--card-hover-border);outline-offset:-1px; }\n',
    '[data-block="post_card"][data-interactive="true"][data-hover-box="true"]:has(a:active),\n[data-block="post_card"][data-interactive="true"][data-hover-box="true"]:has(a:focus-visible) { background:var(--card-hover-bg);color:var(--card-hover-fg,inherit);outline:2px solid var(--card-hover-border);outline-offset:-2px; }\n',
  ]) styles = replace(styles, rule, '');
  const plainStart = styles.indexOf('/* A plain card draws no box:');
  const zoomRule = '/* A zooming image clips its frame, so the image link\'s focus ring is drawn inside the frame. */';
  const plainEnd = styles.indexOf(zoomRule);
  if (plainStart < 0 || plainEnd < plainStart) throw new Error('tier1 render version 36: core/post_card lacks the version 34 plain card rules');
  styles = styles.slice(0, plainStart) + styles.slice(plainEnd);
  const card = '[data-block="post_card"][data-interactive="true"]';
  const tint = `${card}:is([data-hover="box"],[data-hover="background"])`;
  const frame = `${card}:is([data-hover="box"],[data-hover="border"])`;
  const underline = `${card}[data-hover="underline"]`;
  const titleLink = '.block-postcard-title > .block-postcard-link';
  postCard.render_versions = [...(postCard.render_versions ?? []), {
    from: CARD_HOVER_RENDER_VERSION,
    template,
    styles: `${styles}
/* Hover and taps tint the background or colour the card's own border, which the image never covers; nothing flashes or moves. */
${frame} { border-width:var(--border_width_px,1px); }
@media (hover:hover) {
  ${tint}:hover { background:var(--card-hover-bg);color:var(--card-hover-fg,inherit); }
  ${frame}:hover { border-color:var(--card-hover-border); }
  ${underline}:hover { color:var(--card-hover-fg,inherit); }
  ${underline}:has(.block-postcard-link:hover) ${titleLink} { text-decoration:underline;text-underline-offset:.15em; }
}
${tint}:has(a:active),
${tint}:has(a:focus-visible) { background:var(--card-hover-bg);color:var(--card-hover-fg,inherit); }
${frame}:has(a:active),
${frame}:has(a:focus-visible) { border-color:var(--card-hover-border); }
${underline}:has(a:active),
${underline}:has(a:focus-visible) { color:var(--card-hover-fg,inherit); }
${underline}:has(.block-postcard-link:active) ${titleLink},
${underline}:has(.block-postcard-link:focus-visible) ${titleLink} { text-decoration:underline;text-underline-offset:.15em; }
/* The outline is only the keyboard focus ring: outside the card, so the image never covers it. */
${card}:is([data-hover="box"],[data-hover="background"],[data-hover="border"]):has(a:focus-visible) { outline:2px solid var(--card-hover-border);outline-offset:2px; }
/* image_fit contain keeps the whole picture, also inside the frame. */
[data-block="post_card"][data-fit] .block-postcard-media img { object-fit:var(--card-image-fit,cover); }
/* Titles break between words, or inside a word only when it is wider than the card, never with automatic hyphens. */
[data-block="post_card"] .block-postcard-title { -webkit-hyphens:manual;hyphens:manual;overflow-wrap:break-word; }
/* The meta line wraps between the date and the author, in the site's small text size; the actions sit apart from the text. */
[data-block="post_card"] .block-postcard-meta { flex-wrap:wrap;row-gap:.25rem;font-size:var(--type-size-sm,.875rem); }
[data-block="post_card"] .block-postcard-date { white-space:nowrap; }
[data-block="post_card"] .block-postcard-actions:not(:empty) { margin-block-start:.35rem; }`,
  }];
}

// Render version 36: an aspect ratio set per screen width shapes the hero's
// image beside or above the text, like the phone value has since render
// version 31. Before, a wider screen's ratio applied to the whole section, so
// a split hero set to 16:9 on desktop was cut off or padded out. The ratio of
// each width travels as --hero-aspect; a full-image hero reads it for the
// section and a split hero for the image.
{
  const split = '[data-block="hero"]:not([style*="--layout:full-image"])';
  const full = '[data-block="hero"][style*="--layout:full-image"]';
  const ratios: Array<[string, string]> = [['auto', 'auto'], ...HERO_ASPECT_RATIOS];
  const field = hero.schema.find(candidate => candidate.name === 'aspect_ratio');
  if (!field?.responsive_css) throw new Error('tier1 render version 36: core/hero lacks its responsive aspect_ratio field');
  field.responsive_css_versions = [{
    from: HERO_RESPONSIVE_ASPECT_RENDER_VERSION,
    css: Object.fromEntries(ratios.map(([token, ratio]) => [token, `--hero-aspect:${ratio};--hero-aspect-fit:${token === 'auto' ? 'contain' : 'var(--hero-fit, cover)'};`])),
  }];
  hero.render_versions = [...(hero.render_versions ?? []), {
    from: HERO_RESPONSIVE_ASPECT_RENDER_VERSION,
    styles: `${blockOutputForVersion(hero, HERO_RESPONSIVE_ASPECT_RENDER_VERSION - 1).styles}
/* An aspect ratio set per screen width: the whole hero behind a full image, otherwise its image. */
${ratios.map(([token, ratio]) => `${full}[data-aspect="${token}"] { aspect-ratio:var(--hero-aspect, ${ratio}); }`).join('\n')}
${ratios.map(([token, ratio]) => `${split}[data-aspect="${token}"] .block-hero-media img { ${token === 'auto' ? '' : `aspect-ratio:var(--hero-aspect, ${ratio}); `}object-fit:var(--hero-aspect-fit, ${token === 'auto' ? 'contain' : 'var(--hero-fit, cover)'}); object-position:calc(var(--focal_x, 50) * 1%) calc(var(--focal_y, 50) * 1%); }${token === 'auto' ? `\n${split}[data-aspect="auto"]:where([data-responsive-aspect]) .block-hero-media img { aspect-ratio:var(--hero-aspect, auto); }` : ''}`).join('\n')}`,
  }];
}

// Render version 36: a logo with a link is a link with its rel and new tab
// (logo_html, render-blocks.ts); a logo without one is no longer an empty
// link. In a logo cloud shown as tiles, every logo sits whole and in its own
// colours, centred on an equal white tile.
{
  const base = blockOutputForVersion(logoItem, LOGO_CLOUD_SOURCES_RENDER_VERSION - 1);
  const link = '<a href="{{link}}" class="block-logo-link"><img src="{{src}}" alt="{{alt}}" loading="lazy" /></a>';
  if (!base.template.includes(link)) throw new Error('tier1 render version 36: core/logo_item template lacks its link');
  const tiles = '[data-block="repeater"][data-logo-display="tiles"]';
  logoItem.render_versions = [...(logoItem.render_versions ?? []), {
    from: LOGO_CLOUD_SOURCES_RENDER_VERSION,
    template: base.template.replace(link, '{{{logo_html}}}'),
    styles: `${base.styles}
/* Logos on tiles: equal white tiles, each logo whole, centred and in its own colours. */
${tiles} [data-block="logo_item"] { box-sizing:border-box; aspect-ratio:var(--logo-tile-aspect, 3 / 2); min-height:0; padding:var(--logo-tile-padding, 1rem); background:var(--logo-tile-background, #fff); border:1px solid var(--logo-tile-border, rgba(0, 0, 0, .08)); border-radius:var(--logo-tile-radius, .5rem); }
${tiles} [data-block="logo_item"] .block-logo-link { display:flex; align-items:center; justify-content:center; inline-size:100%; block-size:100%; }
${tiles} [data-block="logo_item"] .block-logo-link img:not(#\\#) { inline-size:100%; block-size:100%; max-inline-size:100%; max-height:none; object-fit:contain; filter:none; opacity:1; }`,
  }];
}

// Render version 44: a block without its picture has no <img> for it. Before,
// `<img src="">` was published and hidden with CSS, which is invalid HTML and
// is reported by validators and accessibility checks. The element, and a
// wrapper that exists only for it, is now rendered only with a picture. A
// logo without one is not shown at all (render-blocks.ts).
{
  const withPicture = (type: BlockType, changes: Array<[field: string, markup: string]>, styles?: (base: string) => string) => {
    const base = blockOutputForVersion(type, IMAGELESS_MARKUP_RENDER_VERSION - 1);
    let template = base.template;
    for (const [field, markup] of changes) {
      if (template.split(markup).length !== 2) throw new Error(`tier1 render version 44: ${type.id} template lacks ${JSON.stringify(markup.slice(0, 80))}`);
      template = template.replace(markup, `{{#${field}}}${markup}{{/${field}}}`);
    }
    type.render_versions = [...(type.render_versions ?? []), { from: IMAGELESS_MARKUP_RENDER_VERSION, template, ...(styles ? { styles: styles(base.styles) } : {}) }];
  };
  withPicture(hero, [['image', '<div class="block-hero-media">\n      <img src="{{image}}" alt="{{image_alt}}" loading="eager" />\n    </div>']]);
  withPicture(testimonial, [
    ['avatar', '<img class="block-testimonial-avatar" src="{{avatar}}" alt="" />'],
    ['logo', '<img class="block-testimonial-logo" src="{{logo}}" alt="{{company}}" />'],
  ]);
  withPicture(teamMember, [['photo', '<img class="block-team-photo" src="{{photo}}" alt="{{name}}" />']]);
  withPicture(mediaCard, [['image', '<div class="block-mediacard-media"><img src="{{image}}" alt="{{image_alt}}" loading="lazy" decoding="async" /></div>']]);
  // Without the picture's column the text keeps the whole row, as the `img[src=""]` rule gave it before.
  withPicture(featureRow, [['image', '<div class="block-frow-media"><img src="{{image}}" alt="{{image_alt}}" loading="lazy" decoding="async" /></div>']],
    base => `${base}\n[data-block="feature_row"]:not(:has(.block-frow-media)) .block-frow-inner { grid-template-columns: 1fr; }`);
}

export const TIER1_BLOCK_TYPES: readonly BlockType[] = [
  // Layout
  container,
  grid,
  spacer,
  divider,
  // Content
  navigation, navigationMenu, navigationLinks,
  icon,
  iconBox,
  hero,
  cta,
  testimonial,
  teamMember,
  pricingPlan,
  postCard,
  logoItem,
  stepCard,
  accordion,
  tabs,
  mediaCard,
  featureRow,
  tableOfContents,
  search,
  htmlBlock,
  embed,
  // Media
  video,
  // Forms
  form,
  navigationForm,
] as const;
