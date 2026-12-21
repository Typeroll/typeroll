import { COLUMN_STACK_BELOW, COLUMN_STACK_CSS, COLUMN_STACK_CSS_V16, EMPTY_OUTLINE_COLUMN_CSS } from './column-layout.js';
import { pixels, articleHeadingFields, focalPointFields, typographyFields, componentBreakpointsField, groupPresentationField } from './presentation-fields.js';
import { backgroundGradientField } from './surface-presentation.js';
// Core block library — ships with the platform. Six general-purpose blocks
// that cover the vast majority of page composition needs. Custom blocks
// (origin: 'user' or 'third_party') are loaded from the per-site
// block_types collection and merged on top of this list at render time.
//
// Each entry is a complete BlockType: schema (what the editor collects),
// template (HTML with {{field}} placeholders), styles (CSS scoped to the
// block via a `data-block` attribute), and metadata. Templates use
// semantic HTML; the block library does NOT prescribe a design system —
// the colors and fonts come from SiteSettings, applied via CSS variables
// in BaseLayout.

import { ARTICLE_BLOCK_TYPES } from './article-blocks.js';
import { REPEATER_BLOCK_TYPES } from './repeater-blocks.js';
import { FORM_BLOCK_TYPES } from './form-blocks.js';
import { TEMPLATE_BLOCK_TYPES } from './template-blocks.js';
import { TIER1_BLOCK_TYPES } from './tier1-blocks.js';
import { FIELD_LIST_BLOCK } from './field-list.js';
import { withPartStylesField } from './block-parts.js';
import { withPresentationEffectFields } from './block-effects.js';
import { STORY_BLOCK_TYPES } from './story-blocks.js';
import { SITE_FIELD_BLOCK_TYPES } from './site-field-blocks.js';
import { SNIPPET_BLOCK_TYPES } from './snippet-blocks.js';
import { SHARE_BLOCK_TYPES } from './share-blocks.js';
import type { BlockType } from './types.js';
import { blockOutputForVersion, BUTTON_IN_ROW_RENDER_VERSION, EMPTY_COLUMN_HIDDEN_RENDER_VERSION, READABLE_TEXT_RENDER_VERSION, SECTION_TEXT_COLOR_RENDER_VERSION } from './render-version.js';

const ISO_EPOCH = '1970-01-01T00:00:00Z';

/**
 * `section` — outer container. Holds children, optional width constraint,
 * background color/image, and vertical padding. The first block dragged
 * onto an empty page is usually a section.
 */
const section: BlockType = {
  id: 'core/section',
  name: 'section',
  label: 'Section',
  icon: 'square',
  category: 'layout',
  container: true,
  parts: [
    { name: 'inner', label: 'Content area', selector: '> .block-section-inner', target: 'container', decorative: true, min_render_version: 16 },
  ],
  schema: [
    { name: 'style_id', type: 'style', label: 'Style', style_target: 'container', editor_group: 'content' },
    {
      name: 'width',
      type: 'select',
      label: 'Width',
      options: ['narrow', 'normal', 'wide', 'full'],
      default: 'normal',
    },
    pixels('max_width_px', 'Inner maximum width (px)', 240),
    pixels('content_gap_px', 'Space between blocks (px)', 0, 240),
    { name: 'padding_x', type: 'select', label: 'Horizontal padding', options: ['auto', 'none', 'sm', 'md', 'lg'], default: 'auto', responsive: true, responsive_css: { auto: '--section-px:var(--content-gutter,1.25rem);', none: '--section-px:0px;', sm: '--section-px:1rem;', md: '--section-px:2rem;', lg: '--section-px:3rem;' } },
    { name: 'padding_y', type: 'select', label: 'Vertical padding', options: ['auto', 'compact', 'none', 'sm', 'md', 'lg', 'xl'], default: 'auto', responsive: true, responsive_css: Object.fromEntries(Object.entries({ auto:'var(--section-padding,3rem)', compact:'var(--header-padding,1rem)', none:'0px', sm:'2rem', md:'4rem', lg:'6rem', xl:'8rem' }).map(([key,value]) => [key,`padding-block:${value};`])) },
    { name: 'background', type: 'color', label: 'Background color' },
    backgroundGradientField,
    { name: 'text_color', type: 'color', label: 'Text color' },
    { name: 'surface_tone', type: 'select', label: 'Surface for buttons', options: ['auto', 'light', 'dark'], option_labels: ['Automatic (from the background colour)', 'Light', 'Dark'], default: 'auto', min_render_version: 37, editor_group: 'appearance', help: 'Buttons use their style\'s colours for dark surfaces on a dark surface. Automatic measures the background colour; choose Light or Dark when it cannot be measured, such as over a background image.' },
    // Shaped section transitions. The divider is filled with THIS section's
    // own background colour and overlaps the neighbour by 1px — so it never
    // needs to know the adjacent colour and can never leave a hairline seam.
    // Use ONE divider per junction (typically the lower section's top).
    { name: 'divider_top', type: 'select', label: 'Top divider', options: ['none', 'wave', 'curve', 'tilt'], default: 'none' },
    { name: 'divider_bottom', type: 'select', label: 'Bottom divider', options: ['none', 'wave', 'curve', 'tilt'], default: 'none' },
  ],
  template: `<section data-block="section" data-width="{{width}}" data-pad="{{padding_y}}" data-divtop="{{divider_top}}" data-divbot="{{divider_bottom}}" style="--block-bg:{{background}};--block-fg:{{text_color}};--padding_x:{{padding_x}};{{surface_gradient_css}}">
  <span class="block-section-shape block-section-shape--top" aria-hidden="true"></span>
  <div class="block-section-inner">{{children}}</div>
  <span class="block-section-shape block-section-shape--bot" aria-hidden="true"></span>
</section>`,
  styles: `
[data-block="section"] { position: relative; padding: var(--section-padding, 3rem) var(--content-gutter, 1.25rem); background: var(--block-bg, transparent); color: var(--block-fg, inherit); }
[data-block="section"] { --surface-gradient:initial;background-image:var(--surface-gradient,none); }
[data-block="section"][style*="--padding_x:"] { padding-inline:var(--section-px, var(--content-gutter,1.25rem)); }
[data-block="section"][style*="--padding_x:auto"] { --section-px:var(--content-gutter,1.25rem); }
[data-block="section"][style*="--padding_x:none"] { --section-px:0px; }
[data-block="section"][style*="--padding_x:sm"] { --section-px:1rem; }
[data-block="section"][style*="--padding_x:md"] { --section-px:2rem; }
[data-block="section"][style*="--padding_x:lg"] { --section-px:3rem; }
[data-block="section"][data-pad="compact"] { padding-block:var(--header-padding,1rem); }
[data-block="section"][data-pad="none"] { padding-top: 0; padding-bottom: 0; }
[data-block="section"][data-pad="sm"] { padding-top: 2rem; padding-bottom: 2rem; }
[data-block="section"][data-pad="md"] { padding-top: 4rem; padding-bottom: 4rem; }
[data-block="section"][data-pad="lg"] { padding-top: 6rem; padding-bottom: 6rem; }
[data-block="section"][data-pad="xl"] { padding-top: 8rem; padding-bottom: 8rem; }
[data-block="section"] > .block-section-inner { max-width: var(--max_width_px, 65rem); margin: 0 auto; }
[data-block="section"][data-width="narrow"] > .block-section-inner { max-width: var(--max_width_px, 42rem); }
[data-block="section"][data-width="wide"] > .block-section-inner { max-width: var(--max_width_px, 80rem); }
[data-block="section"][data-width="full"] > .block-section-inner { max-width: var(--max_width_px, none); }
/* Section dividers — a full-bleed shape painted in the section's own
   --block-bg, overlapping the neighbour by 1px. Hidden unless a shape is set;
   invisible when the section has no background (nothing to paint). */
[data-block="section"] > .block-section-shape { display: none; position: absolute; left: 0; right: 0; height: clamp(34px, 6vw, 80px); background: var(--block-bg, transparent); pointer-events: none; z-index: 1; -webkit-mask-size: 100% 100%; mask-size: 100% 100%; -webkit-mask-repeat: no-repeat; mask-repeat: no-repeat; }
[data-block="section"][data-divtop="wave"] > .block-section-shape--top,
[data-block="section"][data-divtop="curve"] > .block-section-shape--top,
[data-block="section"][data-divtop="tilt"] > .block-section-shape--top { display: block; top: 0; transform: translateY(calc(-100% + 1px)); }
[data-block="section"][data-divbot="wave"] > .block-section-shape--bot,
[data-block="section"][data-divbot="curve"] > .block-section-shape--bot,
[data-block="section"][data-divbot="tilt"] > .block-section-shape--bot { display: block; bottom: 0; transform: translateY(calc(100% - 1px)); }
[data-block="section"][data-divtop="wave"] > .block-section-shape--top { -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1440 100' preserveAspectRatio='none'%3E%3Cpath d='M0,46 C360,92 1080,4 1440,46 L1440,100 L0,100 Z' fill='%23000'/%3E%3C/svg%3E"); mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1440 100' preserveAspectRatio='none'%3E%3Cpath d='M0,46 C360,92 1080,4 1440,46 L1440,100 L0,100 Z' fill='%23000'/%3E%3C/svg%3E"); }
[data-block="section"][data-divtop="curve"] > .block-section-shape--top { -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1440 100' preserveAspectRatio='none'%3E%3Cpath d='M0,64 C480,8 960,8 1440,64 L1440,100 L0,100 Z' fill='%23000'/%3E%3C/svg%3E"); mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1440 100' preserveAspectRatio='none'%3E%3Cpath d='M0,64 C480,8 960,8 1440,64 L1440,100 L0,100 Z' fill='%23000'/%3E%3C/svg%3E"); }
[data-block="section"][data-divtop="tilt"] > .block-section-shape--top { -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1440 100' preserveAspectRatio='none'%3E%3Cpath d='M0,82 L1440,26 L1440,100 L0,100 Z' fill='%23000'/%3E%3C/svg%3E"); mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1440 100' preserveAspectRatio='none'%3E%3Cpath d='M0,82 L1440,26 L1440,100 L0,100 Z' fill='%23000'/%3E%3C/svg%3E"); }
[data-block="section"][data-divbot="wave"] > .block-section-shape--bot { -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1440 100' preserveAspectRatio='none'%3E%3Cpath d='M0,0 L1440,0 L1440,54 C1080,96 360,8 0,54 Z' fill='%23000'/%3E%3C/svg%3E"); mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1440 100' preserveAspectRatio='none'%3E%3Cpath d='M0,0 L1440,0 L1440,54 C1080,96 360,8 0,54 Z' fill='%23000'/%3E%3C/svg%3E"); }
[data-block="section"][data-divbot="curve"] > .block-section-shape--bot { -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1440 100' preserveAspectRatio='none'%3E%3Cpath d='M0,0 L1440,0 L1440,36 C960,92 480,92 0,36 Z' fill='%23000'/%3E%3C/svg%3E"); mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1440 100' preserveAspectRatio='none'%3E%3Cpath d='M0,0 L1440,0 L1440,36 C960,92 480,92 0,36 Z' fill='%23000'/%3E%3C/svg%3E"); }
[data-block="section"][data-divbot="tilt"] > .block-section-shape--bot { -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1440 100' preserveAspectRatio='none'%3E%3Cpath d='M0,0 L1440,0 L1440,74 L0,18 Z' fill='%23000'/%3E%3C/svg%3E"); mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1440 100' preserveAspectRatio='none'%3E%3Cpath d='M0,0 L1440,0 L1440,74 L0,18 Z' fill='%23000'/%3E%3C/svg%3E"); }
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

// Render version 26: a section with its own text colour says so, so blocks
// inside that otherwise use the theme accent (key figures) can follow it.
section.render_versions = [...(section.render_versions ?? []), {
  from: SECTION_TEXT_COLOR_RENDER_VERSION,
  template: (() => {
    const from = ' style="--block-bg:{{background}};--block-fg:{{text_color}};';
    if (!section.template!.includes(from)) throw new Error('core/section: render version 26 source changed');
    return section.template!.replace(from, `{{#text_color}} data-text-color{{/text_color}}${from}`);
  })(),
}];

/**
 * `columns` — slot-based two-column layout. The editor sees two named
 * drop targets (Left / Right) and can drag any block into either side.
 */
const columns: BlockType = {
  id: 'core/columns',
  name: 'columns',
  label: 'Two columns',
  icon: 'columns',
  category: 'layout',
  container: 'slots',
  slot_count: 2,
  slot_labels: ['Left', 'Right'],
  // Anchored at the root so a nested columns block keeps its own columns.
  // One style may list both parts to style both columns alike.
  parts: [
    { name: 'left_column', label: 'Left column', selector: '> .block-columns-col:first-child', target: 'container', decorative: true },
    { name: 'right_column', label: 'Right column', selector: '> .block-columns-col:last-child', target: 'container', decorative: true },
  ],
  schema: [
    // Styles the block root: the gap between the columns, a surface behind both.
    { name: 'style_id', type: 'style', label: 'Columns style', style_target: 'container', editor_group: 'content' },
    {
      name: 'ratio',
      type: 'select',
      label: 'Ratio',
      options: ['1-1', '2-1', '1-2', '3-1', '1-3'],
      option_labels: ['1 : 1 (equal)', '2 : 1 (left wider)', '1 : 2 (right wider)', '3 : 1 (left much wider)', '1 : 3 (right much wider)'],
      default: '1-1',
    },
    { name: 'gap', type: 'select', label: 'Gap', options: ['sm', 'md', 'lg'], default: 'md' },
    pixels('gap_px', 'Column gap (px)', 0, 240),
    pixels('content_gap_px', 'Space between blocks in each column (px)', 0, 240),
    pixels('right_width_px', 'Right column width (px)', 80, 640),
    pixels('left_width_px', 'Left column width (px)', 80, 640),
    { name: 'stack_below_px', type: 'number', label: 'Custom stacking threshold (px)', min: 320, max: 1600 },
    // `never` has no stacking rule, so the columns stay side by side at every width.
    { name: 'stack_below', type: 'select', label: 'Stack below viewport width', options: [...COLUMN_STACK_BELOW, 'never'], option_labels: ['Phones (narrower than 721 px)', 'Narrower than 768 px', 'Narrower than 1024 px', 'Narrower than 1280 px', 'Never (side by side)'], default: '721' },
    { name: 'mobile_order', type: 'select', label: 'Mobile order', options: ['left-first', 'right-first'], option_labels: ['Left column first', 'Right column first'], default: 'left-first' },
    { name: 'align', type: 'select', label: 'Vertical alignment', options: ['start', 'center', 'end'], option_labels: ['Top', 'Middle', 'Bottom'], default: 'start' },
  ],
  template: `<div data-block="columns" data-stack-below="{{stack_below}}" data-ratio="{{ratio}}" data-gap="{{gap}}" data-align="{{align}}" data-mobile-order="{{mobile_order}}">
  <div class="block-columns-col">{{slot:Left}}</div>
  <div class="block-columns-col">{{slot:Right}}</div>
</div>`,
  styles: `
[data-block="columns"] { display: grid; grid-template-columns: 1fr 1fr; gap: 2rem; }
/* Allow wide tables and other scrollable content to shrink inside a track. */
[data-block="columns"] > .block-columns-col { min-width: 0; display:flex; flex-direction:column; gap:var(--content_gap_px,var(--block-gap,1.5rem)); }
[data-block="columns"][data-ratio="2-1"] { grid-template-columns: 2fr 1fr; }
[data-block="columns"][data-ratio="1-2"] { grid-template-columns: 1fr 2fr; }
[data-block="columns"][data-ratio="3-1"] { grid-template-columns: 3fr 1fr; }
[data-block="columns"][data-ratio="1-3"] { grid-template-columns: 1fr 3fr; }
[data-block="columns"][data-gap="sm"] { gap: 1rem; }
[data-block="columns"][data-gap="lg"] { gap: 3rem; }
[data-block="columns"][style*="--gap_px:"] { gap:var(--gap_px,2rem); }
[data-block="columns"][style*="--right_width_px:"] { grid-template-columns:minmax(0,1fr) minmax(0,var(--right_width_px,280px)); }
[data-block="columns"][style*="--left_width_px:"] { grid-template-columns:minmax(0,var(--left_width_px,150px)) minmax(0,1fr); }
[data-block="columns"][data-align="center"] { align-items: center; }
[data-block="columns"][data-align="end"] { align-items: end; }
${COLUMN_STACK_CSS}
${EMPTY_OUTLINE_COLUMN_CSS}
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};
// Version 16: the stacking rules come after the ratio and width rules instead
// of using !important, so site CSS can change them.
if (!columns.styles!.includes(COLUMN_STACK_CSS)) throw new Error('columns styles changed; update the version 16 stacking rules');
columns.render_versions = [{ from: 16, styles: columns.styles!.replace(COLUMN_STACK_CSS, COLUMN_STACK_CSS_V16) }];
// Version 31: a column with no blocks takes no space, so the other column
// fills the row instead of leaving half of it blank, and two empty columns
// leave no gap. The editor canvas (data-block-id) keeps both to drop into.
columns.render_versions.push({ from: EMPTY_COLUMN_HIDDEN_RENDER_VERSION, styles: `${columns.render_versions[0]!.styles}
[data-block="columns"]:not([data-block-id]):has(> .block-columns-col:empty) { grid-template-columns:minmax(0,1fr); }
[data-block="columns"]:not([data-block-id]) > .block-columns-col:empty { display:none; }
[data-block="columns"]:not([data-block-id]):not(:has(> .block-columns-col:not(:empty))) { display:none; }` });

const PROSE_STYLES = `
[data-block="prose"] { min-width: 0; line-height: var(--line_height, var(--page-body-line-height, var(--body-leading-text, 1.65))); font-size: var(--font_size_px, var(--font_size, var(--page-body-font-size, var(--body-size, clamp(1rem, 0.95rem + 0.25vw, 1.125rem))))); --font_size:initial; --paragraph_spacing:initial; text-align:var(--text_align,inherit); font-weight:var(--font_weight,inherit); overflow-wrap: anywhere; }
[data-block="prose"][data-w="narrow"] { max-width: 38rem; margin-inline: auto; }
[data-block="prose"][data-w="wide"] { max-width: 60rem; margin-inline: auto; }
[data-block="prose"] p { margin: 0 0 var(--paragraph_spacing_px,var(--paragraph_spacing,var(--page-body-paragraph-spacing, 1em))); }
[data-block="prose"][data-font="body"] { font-family:var(--font-body,inherit); }
[data-block="prose"][data-font="heading"] { font-family:var(--font-heading,inherit); }
[data-block="prose"][data-font="mono"] { font-family:var(--font-mono,monospace); }
[data-block="prose"] h1 { margin: 1.5em 0 0.5em; font-size: var(--h1-size, clamp(1.75rem, 1rem + 3.5vw, 3.5rem)); line-height: var(--h1-leading, 1.15); }
[data-block="prose"] h2 { margin: 1.5em 0 0.5em; font-size: var(--h2-size, clamp(1.5rem, 0.875rem + 2.5vw, 2.5rem)); line-height: var(--h2-leading, 1.2); }
[data-block="prose"] h3 { margin: 1.5em 0 0.5em; font-size: var(--h3-size, clamp(1.25rem, 0.75rem + 2vw, 1.75rem)); line-height: var(--h3-leading, 1.25); }
[data-block="prose"] h4 { margin: 1.5em 0 0.5em; font-size: var(--h4-size, clamp(1.125rem, 0.75rem + 1vw, 1.375rem)); line-height: var(--h4-leading, 1.3); }
[data-block="prose"] ul, [data-block="prose"] ol { margin: 0 0 1em 1.5em; }
[data-block="prose"] a { color: var(--link-color, var(--color-primary, currentColor)); overflow-wrap: anywhere; text-decoration:var(--link-decoration, underline); text-underline-offset:.15em; }
[data-block="prose"] a:focus-visible { outline: 2px solid var(--color-primary, currentColor); outline-offset: 2px; }
[data-block="prose"] img { max-width: 100%; height: auto; }
[data-block="prose"] table { display: block; max-width: 100%; overflow-x: auto; border-collapse: collapse; }
[data-block="prose"] th, [data-block="prose"] td { padding: 0.5rem; border: 1px solid color-mix(in srgb, currentColor 16%, transparent); }
`.trim();

/**
 * The site reset sets `overflow-wrap: break-word` on paragraphs and headings.
 * It breaks a long word only when the line is laid out, not when a flex line,
 * grid track or shrink-to-fit box measures its content, so one long word, URL
 * or inline code span set that box's minimum width. `anywhere` lowers it.
 */
const PROSE_BREAK_CSS = `[data-block="prose"] :is(p, li, dt, dd, blockquote, figcaption, h1, h2, h3, h4, h5, h6) { overflow-wrap: anywhere; }
[data-block="prose"] pre { max-width: 100%; overflow-x: auto; }`;

const PROSE_TEMPLATE = `<div data-block="prose" data-w="{{max_width}}" data-font="{{font}}" style="--text_align:{{text_align}};--font_weight:{{font_weight}}{{#color}};color:{{color}}{{/color}}">{{{html}}}</div>`;
const PROSE_TEMPLATE_V16 = PROSE_TEMPLATE
  .replace('data-font="{{font}}"', 'data-font="{{font}}"{{#color}} data-color{{/color}}')
  .replace('{{#color}};color:{{color}}{{/color}}', '{{#color}};--prose-color:{{color}}{{/color}}');
/** The colour applies only when one is chosen; a box narrower than its column sits where its text aligns. */
const PROSE_V16_CSS = `[data-block="prose"][data-color] { color:var(--prose-color); }
[data-block="prose"]:is([data-w="narrow"],[data-w="wide"])[data-text-align="start"] { margin-inline:0 auto; }
[data-block="prose"]:is([data-w="narrow"],[data-w="wide"])[data-text-align="end"] { margin-inline:auto 0; }`;

/**
 * `prose` — a chunk of rich text. The single `html` field is sanitized at
 * save time and emitted raw (triple-brace) so authored formatting survives.
 */
const prose: BlockType = {
  id: 'core/prose',
  name: 'prose',
  label: 'Text',
  icon: 'type',
  category: 'content',
  container: false,
  // Elements of the authored HTML; style_id styles the text block as a whole.
  parts: [
    { name: 'heading_1', label: 'Heading 1', selector: 'h1', target: 'heading' },
    { name: 'heading_2', label: 'Heading 2', selector: 'h2', target: 'heading' },
    { name: 'heading_3', label: 'Heading 3', selector: 'h3', target: 'heading' },
    { name: 'heading_4', label: 'Heading 4', selector: 'h4', target: 'heading' },
    { name: 'link', label: 'Links', selector: 'a', target: 'link', color: 'primary' },
    { name: 'list', label: 'Lists', selector: 'ul, ol', target: 'list' },
    { name: 'list_item', label: 'List items', selector: 'li', target: 'text' },
    { name: 'quote', label: 'Quotes', selector: 'blockquote', target: 'text' },
    { name: 'code', label: 'Inline code', selector: 'p code, li code, td code, th code', target: 'text' },
    { name: 'code_block', label: 'Code blocks', selector: 'pre', target: 'text' },
    { name: 'table_header', label: 'Table header cells', selector: 'th', target: 'text' },
    { name: 'table_cell', label: 'Table cells', selector: 'td', target: 'text' },
    { name: 'image', label: 'Images', selector: 'img', target: 'image' },
  ],
  schema: [
    { name: 'style_id', type: 'style', label: 'Style', style_target: 'text', editor_group: 'content' },
    { name: 'html', type: 'richtext', label: 'Content' },
    ...typographyFields,
    pixels('paragraph_spacing_px', 'Paragraph spacing (px)', 0, 160),
    // Imported templates used these names before prose adopted px fields.
    // Keep their original units; an em value must never be renamed to px.
    { name: 'font_size', type: 'number', css_unit: 'px', design_token: 'type_size', min: 12, max: 160, responsive: true, editor_group: 'advanced', label: 'Legacy text size (px)', help: 'Use font_size_px for new content. The px field takes precedence.' },
    { name: 'paragraph_spacing', type: 'number', css_unit: 'em', design_token: 'space', min: 0, max: 3, responsive: true, editor_group: 'advanced', label: 'Legacy paragraph spacing (em)', help: 'Preserved in em. Use paragraph_spacing_px for new content; do not rename this value without converting its units.' },
    { name: 'text_align', type: 'select', label: 'Text alignment', options: ['inherit', 'start', 'center', 'end', 'justify'], default: 'inherit', responsive: true },
    { name: 'font_weight', type: 'select', label: 'Text weight', options: ['inherit', '400', '500', '600', '700'], default: 'inherit', responsive: true },
    { name: 'font', type: 'select', label: 'Font family', options: ['inherit', 'body', 'heading', 'display', 'accent', 'mono'], default: 'inherit' },
    { name: 'max_width', type: 'select', label: 'Max width', options: ['narrow', 'normal', 'wide'], default: 'normal' },
    // Like core/heading's colour. Written on the block itself so no platform
    // CSS changes: without a value the markup is unchanged on every render version.
    { name: 'color', type: 'color', label: 'Text color' },
  ],
  template: PROSE_TEMPLATE,
  // Fluid type via clamp() — rubriker och brödtext skalar mellan mobil
  // och desktop utan media queries. Behåller läsbarhet på små skärmar
  // utan att gå för stort på desktop.
  styles: PROSE_STYLES,
  // Version 13: long words, URLs and inline code break inside paragraphs,
  // list items and headings too, where the site reset's break-word kept
  // their full width as the block's minimum, and preformatted text scrolls.
  render_versions: [{ from: 13, styles: `${PROSE_STYLES}\n${PROSE_BREAK_CSS}` }, {
    // Version 16: the colour is a custom property applied by the block's CSS,
    // so site CSS can change it, and a narrow or wide box follows an explicit
    // start or end alignment instead of always centring.
    from: 16,
    template: PROSE_TEMPLATE_V16,
    styles: `${PROSE_STYLES}\n${PROSE_BREAK_CSS}\n${PROSE_V16_CSS}`,
  }],
  origin: 'core',
  created_at: ISO_EPOCH,
};

/**
 * `heading` — explicit heading element with semantic level. Separate from
 * prose so the editor can offer per-heading metadata (alignment, eyebrow
 * label) without baking it into prose.
 *
 * `level` controls the semantic element (`<h1>`..`<h6>`). `size` controls
 * the visual scale and is decoupled from level — the common case "this
 * needs to be h1 for SEO but only as big as an h3" is one field change,
 * not a hack. `size: auto` picks a sensible default based on level.
 *
 * All sizes use `clamp()` so they shrink smoothly on mobile without any
 * per-page tuning. The plan to address "headings are too big on mobile"
 * is fluid type by default; per-breakpoint overrides come in Phase 2.
 */
const HEADING_GROUP_CSS = `[data-block="heading"] .block-heading-group { margin: 0; }
[data-block="heading"] .block-heading-eyebrow { font-size: 0.875rem; font-weight: 600; line-height: 1.3; text-transform: uppercase; letter-spacing: 0.05em; margin: 0 0 0.5rem; }
[data-block="heading"] .block-heading-subtitle { font-size: 1.125rem; line-height: 1.5; margin: 0.5rem 0 0; }`;

/**
 * `text` — one line or paragraph of plain text, escaped, in a chosen element.
 * The building block for composed block types (a card's caption, a label):
 * unlike `prose`, its value is never HTML, so a bound value cannot inject
 * markup.
 */
const TEXT_STYLES = `
[data-block="text"] { margin: 0; white-space: pre-line; overflow-wrap: anywhere; }
[data-block="text"][data-align="start"] { text-align: start; }
[data-block="text"][data-align="center"] { text-align: center; }
[data-block="text"][data-align="end"] { text-align: end; }
`.trim();

const text: BlockType = {
  id: 'core/text',
  name: 'text',
  label: 'Text line',
  icon: 'text',
  category: 'content',
  container: false,
  schema: [
    { name: 'text', type: 'textarea', label: 'Text' },
    { name: 'style_id', type: 'style', label: 'Style', style_target: 'text', editor_group: 'content' },
    { name: 'tag', type: 'select', label: 'HTML element', options: ['p', 'span', 'div', 'small', 'strong', 'em'], option_labels: ['Paragraph (p)', 'Inline text (span)', 'Block (div)', 'Small print (small)', 'Strong importance (strong)', 'Emphasis (em)'], default: 'p' },
    { name: 'align', type: 'select', label: 'Alignment', options: ['inherit', 'start', 'center', 'end'], default: 'inherit' },
    { name: 'color', type: 'color', label: 'Text color' },
  ],
  template: `<{{=tag}} data-block="text" class="block-text" data-align="{{align}}"{{#color}} style="color:{{color}}"{{/color}}>{{text}}</{{=tag}}>`,
  styles: TEXT_STYLES,
  // Version 16: the colour is a custom property applied by the block's CSS, so site CSS can change it.
  render_versions: [{
    from: 16,
    template: `<{{=tag}} data-block="text" class="block-text" data-align="{{align}}"{{#color}} data-color style="--text-color:{{color}}"{{/color}}>{{text}}</{{=tag}}>`,
    styles: `${TEXT_STYLES}\n[data-block="text"][data-color] { color:var(--text-color); }`,
  }],
  origin: 'core',
  created_at: ISO_EPOCH,
};

const HEADING_TEMPLATE_V2 = `<div data-block="heading" data-level="{{level}}" data-size="{{size}}" data-font-weight="{{font_weight}}" style="--align:{{align}};text-align:var(--align,left);{{#color}}--heading-color:{{color}}{{/color}}">{{#heading_group}}<hgroup class="block-heading-group">{{/heading_group}}{{#eyebrow}}
  <p class="block-heading-eyebrow {{eyebrow_class}}">{{eyebrow}}</p>{{/eyebrow}}
  <{{=level}}{{{heading_anchor_attr}}} class="block-heading-text">{{text}}</{{=level}}>{{#subtitle}}
  <p class="block-heading-subtitle {{subtitle_class}}">{{subtitle}}</p>{{/subtitle}}{{#heading_group}}</hgroup>{{/heading_group}}
</div>`;
const HEADING_STYLES_V13 = `${headingStyles(HEADING_GROUP_CSS)}\n[data-block="heading"] :is(.block-heading-text, .block-heading-eyebrow, .block-heading-subtitle) { overflow-wrap: anywhere; }`;
/**
 * Version 16 alignment, for core/heading and template/page_title (both set
 * --align on the block and carry data-level). Site title has no data-level
 * and keeps the alignment of the text around it.
 */
const HEADING_ALIGN_CSS_V16 = `[data-block="heading"][data-level] { text-align:var(--align,left); }`;

const heading: BlockType = {
  id: 'core/heading',
  name: 'heading',
  label: 'Heading',
  icon: 'heading',
  category: 'content',
  container: false,
  style_element_class: 'block-heading-text',
  // Each part already has a style field per instance; parts add the site-wide default.
  parts: [
    { name: 'eyebrow', label: 'Eyebrow', selector: '.block-heading-eyebrow', target: 'text', style_field: 'eyebrow_style_id' },
    { name: 'text', label: 'Heading', selector: '.block-heading-text', target: 'heading', style_field: 'style_id' },
    { name: 'subtitle', label: 'Subtitle', selector: '.block-heading-subtitle', target: 'text', style_field: 'subtitle_style_id', min_render_version: 2 },
  ],
  schema: [
    { name: 'eyebrow', type: 'text', label: 'Eyebrow', placeholder: 'Short label above the heading' },
    { name: 'eyebrow_style_id', type: 'style', label: 'Eyebrow style', style_target: 'text', style_default_role: 'eyebrow', min_render_version: 2 },
    { name: 'text', type: 'text', label: 'Heading text', required: true },
    {
      name: 'level',
      type: 'select',
      label: 'Level (semantic)',
      options: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'],
      default: 'h2',
    },
    { name: 'style_id', type: 'style', label: 'Heading style', style_target: 'heading', editor_group: 'content' },
    { name: 'subtitle', type: 'text', label: 'Subtitle', placeholder: 'Line below the heading', min_render_version: 2 },
    { name: 'subtitle_style_id', type: 'style', label: 'Subtitle style', style_target: 'text', style_default_role: 'lead', min_render_version: 2 },
    { name: 'anchor_id', type: 'text', label: 'Anchor ID' },
    {
      name: 'size',
      type: 'select',
      label: 'Visual size',
      options: ['auto', 'theme', 'article', 'sm', 'md', 'lg', 'xl', '2xl', '3xl'],
      default: 'auto',
      responsive: true,
    },
    {
      name: 'align',
      type: 'select',
      label: 'Alignment',
      // match-parent follows the surrounding container's text-align (for
      // headings inside centred cards); the default stays explicit left.
      options: ['left', 'center', 'right', 'match-parent'],
      option_labels: ['Left', 'Center', 'Right', 'Inherit from container'],
      default: 'left',
      responsive: true,
    },
    { name: 'font_weight', type: 'select', label: 'Font weight', options: ['400', '500', '600', '700', '800'] },
    ...typographyFields,
    { name: 'color', type: 'color', label: 'Text color' },
  ],
  // {{=level}} substitutes a validated tag name (h1..h6). The renderer
  // falls back to div if level is missing/invalid, so the output is
  // always well-formed.
  template: `<div data-block="heading" data-level="{{level}}" data-size="{{size}}" data-font-weight="{{font_weight}}" style="--align:{{align}};text-align:var(--align,left);{{#color}}--heading-color:{{color}}{{/color}}">
  <span class="block-heading-eyebrow">{{eyebrow}}</span>
  <{{=level}}{{{heading_anchor_attr}}} class="block-heading-text">{{text}}</{{=level}}>
</div>`,
  // Version 2: eyebrow and subtitle belong to the heading (<hgroup>), are
  // omitted when empty and take a site style instead of fixed, faded text.
  render_versions: [{
    from: 2,
    template: HEADING_TEMPLATE_V2,
    styles: headingStyles(HEADING_GROUP_CSS),
  }, {
    // Version 13: the heading element breaks long words as its block does;
    // the site reset's break-word on h1–h6 kept their full width as minimum.
    from: 13,
    styles: HEADING_STYLES_V13,
  }, {
    // Version 16: the alignment is applied by the block's CSS from --align
    // instead of an inline text-align, so site CSS can change it.
    from: 16,
    template: HEADING_TEMPLATE_V2.replace('text-align:var(--align,left);', ''),
    styles: `${HEADING_STYLES_V13}\n${HEADING_ALIGN_CSS_V16}`,
  }],
  styles: headingStyles(`[data-block="heading"] .block-heading-eyebrow { display: block; font-size: 0.875rem; text-transform: uppercase; letter-spacing: 0.05em; opacity: 0.7; margin-bottom: 0.25rem; }
[data-block="heading"] .block-heading-eyebrow:empty { display: none; }`),
  origin: 'core',
  created_at: ISO_EPOCH,
};

function headingStyles(eyebrowCss: string): string {
  return `
[data-block="heading"] { --heading-fs: clamp(1.75rem, 1rem + 3.5vw, 3.5rem); min-width:0;max-width:100%;overflow-wrap:anywhere; }
[data-block="heading"] .block-heading-text { color:var(--heading-color,var(--heading-role-color,inherit)); letter-spacing:var(--heading-role-tracking); text-transform:var(--heading-role-transform); font-style:var(--heading-role-style); }
[data-block="heading"][data-level="h1"] { --heading-role-color:var(--h1-color); --heading-role-tracking:var(--h1-tracking); --heading-role-transform:var(--h1-transform); --heading-role-style:var(--h1-style); --heading-role-weight:var(--h1-weight,700); }
[data-block="heading"][data-level="h2"] { --heading-role-color:var(--h2-color); --heading-role-tracking:var(--h2-tracking); --heading-role-transform:var(--h2-transform); --heading-role-style:var(--h2-style); --heading-role-weight:var(--h2-weight,700); }
[data-block="heading"][data-level="h3"] { --heading-role-color:var(--h3-color); --heading-role-tracking:var(--h3-tracking); --heading-role-transform:var(--h3-transform); --heading-role-style:var(--h3-style); --heading-role-weight:var(--h3-weight,700); }
[data-block="heading"][data-level="h4"] { --heading-role-color:var(--h4-color); --heading-role-tracking:var(--h4-tracking); --heading-role-transform:var(--h4-transform); --heading-role-style:var(--h4-style); --heading-role-weight:var(--h4-weight,700); }
[data-block="heading"][data-level="h5"] { --heading-role-color:var(--h5-color); --heading-role-tracking:var(--h5-tracking); --heading-role-transform:var(--h5-transform); --heading-role-style:var(--h5-style); --heading-role-weight:var(--h5-weight,700); }
[data-block="heading"][data-level="h6"] { --heading-role-color:var(--h6-color); --heading-role-tracking:var(--h6-tracking); --heading-role-transform:var(--h6-transform); --heading-role-style:var(--h6-style); --heading-role-weight:var(--h6-weight,700); }
${eyebrowCss}
[data-block="heading"]:not([data-size="theme"]) .block-heading-text { font-weight: var(--heading-role-weight, 700); line-height: 1.15; margin: 0; font-size: var(--heading-fs); }

[data-block="heading"][data-font-weight="400"] .block-heading-text { font-weight:400; }
[data-block="heading"][data-font-weight="500"] .block-heading-text { font-weight:500; }
[data-block="heading"][data-font-weight="600"] .block-heading-text { font-weight:600; }
[data-block="heading"][data-font-weight="700"] .block-heading-text { font-weight:700; }
[data-block="heading"][data-font-weight="800"] .block-heading-text { font-weight:800; }
[data-block="heading"][data-size="auto"] .block-heading-text { line-height:1.25; }
[data-block="heading"][data-size="auto"][data-level="h1"] .block-heading-text { line-height:var(--h1-leading,1.2); }
[data-block="heading"][data-size="auto"][data-level="h2"] .block-heading-text { line-height:var(--h2-leading,1.25); }
[data-block="heading"][data-size="auto"][data-level="h3"] .block-heading-text { line-height:var(--h3-leading,1.3); }
[data-block="heading"][data-size="auto"][data-level="h4"] .block-heading-text { line-height:var(--h4-leading,1.35); }
[data-block="heading"][data-size="auto"][data-level="h5"] .block-heading-text { line-height:var(--h5-leading,1.25); }
[data-block="heading"][data-size="auto"][data-level="h6"] .block-heading-text { line-height:var(--h6-leading,1.25); }
/* Explicit visual size — wins over auto */
[data-block="heading"][data-size="3xl"] { --heading-fs: clamp(2rem,    1rem      + 5vw,   4rem); }
[data-block="heading"][data-size="2xl"] { --heading-fs: clamp(1.75rem, 1rem      + 3.5vw, 3.5rem); }
[data-block="heading"][data-size="xl"]  { --heading-fs: clamp(1.5rem,  0.875rem  + 2.5vw, 2.5rem); }
[data-block="heading"][data-size="lg"]  { --heading-fs: clamp(1.25rem, 0.75rem   + 2vw,   1.75rem); }
[data-block="heading"][data-size="md"]  { --heading-fs: clamp(1.125rem, 0.75rem  + 1vw,   1.375rem); }
[data-block="heading"][data-size="sm"]  { --heading-fs: clamp(1rem,    0.85rem   + 0.5vw, 1.125rem); }

/* size=auto: derive from semantic level */
/* Editorial scale, independent of hero sizing and site CSS. */
[data-block="heading"][data-size="article"] { --heading-fs:clamp(1.25rem, 1rem + 1vw, 1.5rem); }
[data-block="heading"][data-size="article"][data-level="h1"] { --heading-fs:clamp(1.75rem, 1.25rem + 2vw, 2.5rem); }
[data-block="heading"][data-size="article"][data-level="h2"] { --heading-fs:clamp(1.5rem, 1.125rem + 1vw, 2rem); }
[data-block="heading"][data-size="article"] .block-heading-text { line-height:1.2; }
${[1,2,3,4,5,6].map(level => `[data-block="heading"][data-level="h${level}"]:not([data-size="theme"]) .block-heading-text { font-size:var(--font_size_px,var(--h${level}_size_px,var(--heading-fs))); }`).join("\n")}
[data-block="heading"][data-size="auto"][data-level="h1"] { --heading-fs: var(--type-h1, 1.75rem); }
[data-block="heading"][data-size="auto"][data-level="h2"] { --heading-fs: var(--type-h2, 1.375rem); }
[data-block="heading"][data-size="auto"][data-level="h3"] { --heading-fs: var(--type-h3, 1.125rem); }
[data-block="heading"][data-size="auto"][data-level="h4"] { --heading-fs: var(--type-h4, 1rem); }
[data-block="heading"][data-size="auto"][data-level="h5"] { --heading-fs: var(--type-h5, 1rem); }
[data-block="heading"][data-size="auto"][data-level="h6"] { --heading-fs: var(--type-h6, .875rem); }
[data-block="heading"][style*="--font_size_px:"] .block-heading-text { font-size:var(--font_size_px, var(--heading-fs)); }
[data-block="heading"][data-level][style*="--line_height:"] .block-heading-text { line-height:var(--line_height,1.2); }
`.trim();
}

/**
 * `image` — single image with optional caption + link. Wraps in <figure>
 * for semantic correctness when a caption is present.
 */
const image: BlockType = {
  id: 'core/image',
  name: 'image',
  label: 'Image',
  icon: 'image',
  category: 'media',
  container: false,
  parts: [
    { name: 'frame', label: 'Image frame', selector: '.block-image-frame', target: 'image' },
    { name: 'image', label: 'Image', selector: '.block-image-frame img', target: 'image' },
    { name: 'caption', label: 'Caption', selector: '.block-image-caption', target: 'text' },
    { name: 'caption_link', label: 'Caption links', selector: '.block-image-caption a', target: 'link' },
  ],
  schema: [
    { name: 'src', type: 'image', label: 'Image', required: true },
    { name: 'alt', type: 'text', label: 'Alt text' },
    { name: 'fit', type: 'select', label: 'Image fit', options: ['contain', 'cover'], default: 'contain', responsive: true, responsive_css: { contain: '--image-fit:contain !important;', cover: '--image-fit:cover !important;' } },
    { name: 'aspect_ratio', type: 'select', label: 'Aspect ratio', options: ['auto', '16:9', '4:3', '1:1', '3:1'], default: 'auto', responsive: true, responsive_css: Object.fromEntries(Object.entries({ auto:'auto', '16:9':'16/9', '4:3':'4/3', '1:1':'1', '3:1':'3/1' }).map(([key,value])=>[key,`--image-aspect:${value} !important;`])) },
    { name: 'scale_percent', type: 'number', label: 'Image scale inside frame (%)', min: 100, max: 200, default: 100, css_unit: 'number', responsive: true },
    ...focalPointFields,
    { name: 'caption', type: 'text', label: 'Caption' },
    { name: 'caption_html', type: 'richtext', label: 'Formatted caption / credit (overrides plain caption)' },
    { name: 'caption_align', type: 'select', label: 'Caption alignment', options: ['left', 'center', 'right'], default: 'center' },
    { name: 'align', type: 'select', label: 'Image alignment', options: ['left', 'center', 'right'], default: 'center' },
    { name: 'max_width', type: 'number', label: 'Maximum width (px)', min: 1 },
    { name: 'never_upscale', type: 'boolean', label: 'Never enlarge beyond the original image', default: false },
    { name: 'original_width', type: 'number', label: 'Original width (px)', min: 1 },
    { name: 'original_height', type: 'number', label: 'Original height (px)', min: 1 },
    { name: 'mobile_src', type: 'image', label: 'Mobile image (optional)' },
    // Where the mobile image takes over. Unset keeps the original 640px switch;
    // a breakpoint name resolves against the block's or site's responsive widths.
    { name: 'mobile_src_below', type: 'select', label: 'Use mobile image below', options: ['640', 'tablet', 'laptop', 'desktop', 'wide'], option_labels: ['640 px', 'Tablet width', 'Laptop width', 'Desktop width', 'Wide width'], default: '640' },
    { name: 'mobile_src_below_px', type: 'number', label: 'Use mobile image below (px, overrides the width above)', min: 320, max: 2560 },
    { name: 'link', type: 'url', label: 'Link to (optional)' },
    { name: 'link_rel', type: 'text', label: 'Link relationship (e.g. nofollow sponsored)' },
    { name: 'new_tab', type: 'boolean', label: 'Open link in new tab', default: false },
    { name: 'width', type: 'select', label: 'Width', options: ['narrow', 'normal', 'wide', 'full', 'original'], default: 'normal' },
    { name: 'radius', type: 'select', label: 'Corner radius', options: ['none', 'md', 'lg', 'xl'], default: 'none' },
    // Unset keeps the surrounding flow's spacing; a value replaces it at that breakpoint.
    pixels('spacing_before_px', 'Space before (px)', 0, 480),
    pixels('spacing_after_px', 'Space after (px)', 0, 480),
  ],
  template: `<figure data-block="image"{{{image_spacing_attrs}}} data-fit="{{fit}}" data-aspect="{{aspect_ratio}}" data-w="{{width}}" data-no-upscale="{{never_upscale}}" data-align="{{align}}" data-caption-align="{{caption_align}}" data-radius="{{radius}}" style="{{image_size_style}}">
  {{{image_markup}}}
  <figcaption class="block-image-caption">{{{image_caption_html}}}</figcaption>
</figure>`,
  styles: `
[data-block="image"] { margin: 0 auto; width:100%; }
[data-block="image"][data-align="left"] { margin-left:0; }
[data-block="image"][data-align="right"] { margin-right:0; }
[data-block="image"][data-w="original"] img { width:auto; max-width:100%; }
[data-block="image"][data-w="narrow"] { max-width: 32rem; }
[data-block="image"][data-w="normal"] { max-width: 48rem; }
[data-block="image"][data-w="wide"] { max-width: 64rem; }
[data-block="image"][data-w="full"] { max-width: none; }

[data-block="image"] { --image-fit:contain;--image-aspect:auto; }
[data-block="image"][data-fit="cover"] { --image-fit:cover; }
[data-block="image"][data-aspect="16:9"] { --image-aspect:16/9; }
[data-block="image"][data-aspect="4:3"] { --image-aspect:4/3; }
[data-block="image"][data-aspect="1:1"] { --image-aspect:1; }
[data-block="image"][data-aspect="3:1"] { --image-aspect:3/1; }
[data-block="image"] .block-image-frame { display:block;overflow:hidden; }
[data-block="image"] .block-image-link { display:block; }
[data-block="image"] .block-image-link:focus-visible { outline:2px solid currentColor;outline-offset:3px; }
[data-block="image"][data-no-upscale="true"] .block-image-frame img { width:auto; max-width:100%; left:0; transform:none; }
[data-block="image"] .block-image-frame img { width:calc(var(--scale_percent,100) * 1%);max-width:none;position:relative;left:calc(var(--focal_x,50) * 1%);transform:translateX(calc(var(--focal_x,50) * -1%));object-fit:var(--image-fit,contain);object-position:calc(var(--focal_x,50) * 1%) calc(var(--focal_y,50) * 1%); }
[data-block="image"]:where(:not([data-aspect="auto"], [data-aspect=""]), [data-responsive-aspect]) .block-image-frame img { aspect-ratio:var(--image-aspect,auto); }
[data-block="image"] img { margin:0; border-radius:0; object-fit:contain; display: block; width: 100%; height: auto; }
[data-block="image"][data-radius="md"] img { border-radius: 0.5rem; }
[data-block="image"][data-radius="lg"] img { border-radius: 1.25rem; }
[data-block="image"][data-radius="xl"] img { border-radius: 1.75rem; }
[data-block="image"] .block-image-link[href=""] { pointer-events: none; }
[data-block="image"][data-caption-align="left"] .block-image-caption { text-align:left; }
[data-block="image"][data-caption-align="right"] .block-image-caption { text-align:right; }
[data-block="image"] .block-image-caption p { margin:0; }
[data-block="image"] .block-image-caption:empty { display: none; }
[data-block="image"] .block-image-caption { padding: 0.5rem 0; font-size: 0.875rem; opacity: 0.7; text-align: center; }
/* Only authored spacing applies, and it wins over flow, gap and rhythm margins around the image. */
[data-block="image"][data-spacing-before] { margin-top: var(--spacing_before_px, 0px) !important; }
[data-block="image"][data-spacing-after] { margin-bottom: var(--spacing_after_px, 0px) !important; }
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

const BUTTON_TEMPLATE = `<p data-block="button" data-variant="{{variant}}" data-size="{{size}}">
  <a href="{{href}}" class="block-button-link" {{{button_link_attrs}}}>{{label}}</a>
</p>`;
const BUTTON_STYLES = `
[data-block="button"] { margin: 1rem 0; }
[data-block="button"] .block-button-link {
  display: inline-block; padding: 0.75rem 1.5rem; border-radius: 0.375rem;
  text-decoration: none; font-weight: 600; transition: opacity 0.15s;
}
[data-block="button"][data-size="sm"] .block-button-link { padding: 0.5rem 1rem; font-size: 0.875rem; }
[data-block="button"][data-size="lg"] .block-button-link { padding: 1rem 2rem; font-size: 1.125rem; }
[data-block="button"][data-variant="primary"] .block-button-link {
  background: var(--color-primary, #111); color: var(--color-primary-fg, #fff);
}
[data-block="button"][data-variant="secondary"] .block-button-link {
  background: var(--color-secondary, #f3f4f6); color: var(--color-secondary-fg, #111);
}
[data-block="button"][data-variant="ghost"] .block-button-link {
  background: transparent; color: var(--color-primary, currentColor);
  border: 1px solid currentColor;
}
[data-block="button"] .block-button-link:hover { opacity: 0.85; }
[data-block="button"] .block-button-link { max-width: 100%; overflow-wrap: anywhere; text-align: center; }
[data-block="button"] .block-button-link:focus-visible { outline: 2px solid var(--color-primary, currentColor); outline-offset: 3px; }
`.trim();
/** Render version 16: alignment (data-align, emitted for the select), full width and the icon. */
const BUTTON_V16_CSS = `[data-block="button"][data-align="start"] { text-align:start; }
[data-block="button"][data-align="center"] { text-align:center; }
[data-block="button"][data-align="end"] { text-align:end; }
[data-block="button"] .block-button-link:has(> .block-button-icon) { display:inline-flex; align-items:center; justify-content:center; gap:.5em; vertical-align:middle; }
[data-block="button"] .block-button-icon { display:inline-flex; flex:none; font-size:var(--icon_size_px, 1em); }
[data-block="button"][data-full-width="true"] .block-button-link { display:block; box-sizing:border-box; inline-size:100%; }
[data-block="button"][data-full-width="true"] .block-button-link:has(> .block-button-icon) { display:flex; }`;

/** Render version 23: the icon before the label (data-icon-position, emitted for the select). */
const BUTTON_V23_CSS = `[data-block="button"][data-icon-position="before"] .block-button-icon { order:-1; }`;

/**
 * Render version 32: the button's 1rem margins only separate it from text in
 * ordinary flow. In a container, a column, a grid cell or a tab panel the gap
 * already spaces the blocks, so the margins went on top of it, and a button
 * first or last in a box added 16px inside its padding.
 */
const BUTTON_V32_CSS = `:is([data-block="container"], .block-columns-col, [data-block="grid"] > *, .block-tabs-panel) > [data-block="button"] { margin-block:0; }
[data-block="button"]:nth-child(1 of :not(style,script)) { margin-block-start:0; }
[data-block="button"]:nth-last-child(1 of :not(style,script)) { margin-block-end:0; }`;

/**
 * Render version 33: in a container or a Block menu's row a button keeps the
 * width of its label instead of shrinking with the row. Every block may
 * shrink below its content (min-width:0 in the block defaults) and the label
 * breaks anywhere, so a header button such as "Kontakta oss" broke onto two
 * lines, even mid-word, while the links beside it kept their width. A label
 * longer than the whole row still wraps, between words, so nothing overflows.
 * A full-width button fills its row as before.
 */
const BUTTON_ROW = ':is([data-block="container"], [data-block="navigation_menu"] > .block-menu-content) > [data-block="button"]:not([data-full-width="true"])';
const BUTTON_V33_CSS = `${BUTTON_ROW} { flex-shrink:0; }
${BUTTON_ROW} .block-button-link { overflow-wrap:break-word; }`;

/**
 * `button` — single call-to-action button. Style variant + size, optional
 * `open in new tab`.
 */
const button: BlockType = {
  id: 'core/button',
  name: 'button',
  label: 'Button',
  icon: 'mouse-pointer-click',
  category: 'content',
  container: false,
  style_element_class: 'block-button-link',
  // Measured on the primary variant's colours, the default.
  parts: [
    { name: 'link', label: 'Button', selector: '.block-button-link', target: 'button', style_field: 'style_id', color: 'on_primary', background: 'primary',
      // Render version 33: primary and secondary buttons take the site's button styles; an outline button keeps its own look.
      default_role: [{ role: 'button', when: '[data-variant="primary"]' }, { role: 'button_secondary', when: '[data-variant="secondary"]', background: 'background' }] },
  ],
  schema: [
    { name: 'style_id', type: 'style', label: 'Style', style_target: 'button', editor_group: 'content' },
    { name: 'label', type: 'text', label: 'Button text', required: true, default: 'Learn more', ui_text: 'learn_more' },
    { name: 'href', type: 'url', label: 'Link to', required: true },
    { name: 'variant', type: 'select', label: 'Variant', options: ['primary', 'secondary', 'ghost'], option_labels: ['Primary', 'Secondary', 'Outline (no fill)'], default: 'primary' },
    { name: 'size', type: 'select', label: 'Size', options: ['sm', 'md', 'lg'], default: 'md' },
    { name: 'new_tab', type: 'boolean', label: 'Open in new tab' },
    { name: 'link_rel', type: 'text', label: 'Link relationship (e.g. nofollow sponsored)' },
    // Render version 16. Inherit keeps the alignment of the text around the button.
    { name: 'align', type: 'select', label: 'Alignment', options: ['inherit', 'start', 'center', 'end'], default: 'inherit', min_render_version: 16 },
    { name: 'full_width', type: 'boolean', label: 'Full width', default: false, min_render_version: 16 },
    { name: 'icon', type: 'icon', label: 'Icon', placeholder: 'arrow-right or →', min_render_version: 16 },
    { ...pixels('icon_size_px', 'Icon size (px)', 8, 64), min_render_version: 16 },
    // Render version 23: the icon can come first, such as a document icon before "Download".
    { name: 'icon_position', type: 'select', label: 'Icon position', options: ['after', 'before'], option_labels: ['After the label', 'Before the label'], default: 'after', min_render_version: 23 },
  ],
  template: BUTTON_TEMPLATE,
  // Version 16: alignment, full width and an icon after the label (decoration: the label names the action).
  render_versions: [{
    from: 16,
    template: BUTTON_TEMPLATE
      .replace('data-size="{{size}}"', 'data-size="{{size}}" data-full-width="{{full_width}}"')
      .replace('{{label}}</a>', '{{label}}{{#icon}}<span class="block-button-icon" aria-hidden="true">{{{icon_svg}}}</span>{{/icon}}</a>'),
    styles: `${BUTTON_STYLES}\n${BUTTON_V16_CSS}`,
  }, {
    // Version 23: icon_position before shows the icon first. The markup keeps
    // its order (the icon is decoration, hidden from screen readers).
    from: 23,
    styles: `${BUTTON_STYLES}\n${BUTTON_V16_CSS}\n${BUTTON_V23_CSS}`,
  }, {
    // Version 32: no margins where a gap spaces the blocks, nor at the start or end of a box.
    from: 32,
    styles: `${BUTTON_STYLES}\n${BUTTON_V16_CSS}\n${BUTTON_V23_CSS}\n${BUTTON_V32_CSS}`,
  }, {
    // Version 33: in a row the button keeps the width of its label.
    from: BUTTON_IN_ROW_RENDER_VERSION,
    styles: `${BUTTON_STYLES}\n${BUTTON_V16_CSS}\n${BUTTON_V23_CSS}\n${BUTTON_V32_CSS}\n${BUTTON_V33_CSS}`,
  }],
  styles: BUTTON_STYLES,
  origin: 'core',
  created_at: ISO_EPOCH,
};


/**
 * Marker block used inside PageTemplate.blocks to indicate where the
 * consuming page's own blocks render. The renderer's template-composition
 * pass replaces these with the page's `blocks` tree before the normal
 * block render runs.
 *
 * The template here renders nothing — if a `template_content_slot` ever
 * survives composition (e.g. a page is rendered standalone without a
 * template), it falls back to an empty placeholder rather than crashing.
 */
const templateContentSlot: BlockType = {
  id: 'template_content_slot',
  name: 'template_content_slot',
  label: 'Page content',
  icon: 'box-select',
  category: 'layout',
  container: false,
  schema: [
    ...articleHeadingFields,
    { name: 'max_width', type: 'select', label: 'Content width', options: ['full', 'narrow', 'normal', 'wide'], default: 'full' },
    { name: 'font_size', type: 'number', css_unit: 'px', design_token: 'type_size', label: 'Body text size (px)', min: 12, max: 32, placeholder: 'Block default' },
    { name: 'line_height', type: 'number', css_unit: 'number', design_token: 'leading', label: 'Body line height', min: 1, max: 2.5, placeholder: 'Block default' },
    { name: 'paragraph_spacing', type: 'number', css_unit: 'number', design_token: 'space', label: 'Paragraph spacing (em)', min: 0, max: 3, placeholder: 'Block default' },
    { name: 'rhythm', type: 'select', label: 'Content spacing', options: ['default', 'article'], default: 'default' },
    // Records built on a template may add an approved raw HTML block
    // (core/html) only where the template's content area allows it.
    { name: 'allow_html_block', type: 'boolean', label: 'Allow approved HTML blocks in the page content', default: false },
  ],
  template: `<!-- template_content_slot: this should be replaced during composition -->`,
  origin: 'core',
  created_at: ISO_EPOCH,
};

/**
 * The default list, exported in render order for editor block-library
 * grouping (layout → content → media). The editor MAY re-sort by category;
 * the renderer doesn't care about order here.
 */
/**
 * `global_block` — a reference to a global block (a free partial). The
 * renderer inlines the global block's published blocks in place, with no
 * wrapper, so editing the global block updates every page using it. See
 * reusable-blocks.ts; the template only shows when nothing resolves.
 */
const globalBlock: BlockType = {
  id: 'core/global_block',
  name: 'global_block',
  label: 'Global block',
  icon: 'repeat',
  category: 'layout',
  container: false,
  schema: [
    { name: 'global_block_id', type: 'global_block', label: 'Global block', required: true },
  ],
  template: '<!-- global block {{global_block_id}} is missing or not published -->',
  styles: '',
  origin: 'core',
  created_at: ISO_EPOCH,
};

/** Version 28 styles of a block with one exact piece replaced, failing loudly if the source changed. */
function readableStyles(type: BlockType, from: string, to: string): string {
  const styles = blockOutputForVersion(type, READABLE_TEXT_RENDER_VERSION - 1).styles;
  if (!styles.includes(from)) throw new Error(`${type.id}: render version 29 source changed (${from.slice(0, 60)})`);
  return styles.replace(from, to);
}

// Render version 29: a caption takes the full text colour. Faded to .7, text
// that just meets 4.5:1 (#767676 on white) fell to 2.6:1.
image.render_versions = [{
  from: READABLE_TEXT_RENDER_VERSION,
  styles: readableStyles(image, 'font-size: 0.875rem; opacity: 0.7; text-align: center;', 'font-size: 0.875rem; text-align: center;'),
}];
// Render version 29: a button underlines its label on hover instead of fading.
// The fade lightened the background behind white text on a light page: a
// label at 4.5:1 dropped to about 3.4:1.
button.render_versions!.push({
  from: READABLE_TEXT_RENDER_VERSION,
  styles: readableStyles(button, '.block-button-link:hover { opacity: 0.85; }', '.block-button-link:hover { text-decoration: underline; text-underline-offset: 0.2em; }'),
});

export const CORE_BLOCK_TYPES: readonly BlockType[] = [
  section,
  globalBlock,
  columns,
  prose,
  text,
  heading,
  image,
  button,
  templateContentSlot,
  FIELD_LIST_BLOCK,
  // Tier 1 library — see tier1-blocks.ts. Kept separate so the file
  // doesn't grow unwieldy, but merged here so a single registry covers
  // every block ID a page could reference.
  ...TIER1_BLOCK_TYPES,
  ...ARTICLE_BLOCK_TYPES,
  // Key figures, timeline, audio, before/after, announcement bar, scroll steps and scroll film — see story-blocks.ts.
  ...STORY_BLOCK_TYPES,
  // A site field value and a container shown by a condition — see site-field-blocks.ts.
  ...SITE_FIELD_BLOCK_TYPES,
  // A live snippet: content as of the publication, updated in the browser — see snippet-blocks.ts.
  ...SNIPPET_BLOCK_TYPES,
  ...SHARE_BLOCK_TYPES,
  // Repeater + aliases — see repeater-blocks.ts. These come after Tier 1
  // because some of them reference Tier 1 item blocks via `expand_to`.
  ...REPEATER_BLOCK_TYPES,
  // Forms 2.0 field blocks (form/*) — see docs/plans/forms-funnels.md
  ...FORM_BLOCK_TYPES,
  // Template/* blocks — read from the dynamic render context
  // (page/site/item). Used inside PageTemplates so a blog template can
  // bind {{page.title}} once and every blog post renders correctly.
  ...TEMPLATE_BLOCK_TYPES,
  // A type with parts gets the part_styles field (block-parts.ts).
].map(block => withPresentationEffectFields(withPartStylesField(block))).map(block => ({ ...block, schema: [...block.schema, componentBreakpointsField].map(groupPresentationField) }));

/**
 * Build a registry Map for use with `renderBlocks`. Custom block types
 * (loaded from the per-site block_types collection) should be merged in
 * after this — they override core if ids collide, but core ids are
 * `core/*`-namespaced to make collisions unlikely.
 */
export function buildCoreBlockRegistry(): Map<string, BlockType> {
  const map = new Map<string, BlockType>();
  for (const bt of CORE_BLOCK_TYPES) map.set(bt.id, bt);
  return map;
}
