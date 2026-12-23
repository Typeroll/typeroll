/**
 * Block defaults from render version 14. They live in the blocks layer,
 * after each type's own styles. General rules apply to every block and use
 * zero specificity where they set a default a block may change; type rules
 * are emitted only for the block types a page uses.
 * See docs/plans/responsive-defaults-and-cascade.md.
 */
/** Blocks that are size containers themselves (container-type: inline-size). */
const SIZE_CONTAINER_BLOCKS = ['repeater"][data-layout="carousel', 'hero', 'feature_row', 'cta', 'stats', 'timeline', 'audio', 'scroll_steps']
  .map(type => `[data-block="${type}"]`).join(', ');
/** Any element that is a size container: those blocks, cells, columns, tab panels and table scrollers. */
const SIZE_CONTAINERS = `:is([data-block="grid"] > *, [data-block="repeater"][data-layout="grid"] > *, .block-columns-col, .block-tabs-panel, .block-table-scroll, ${SIZE_CONTAINER_BLOCKS})`;

export const BLOCK_DEFAULTS_V14_CSS = `
/* A word longer than its column wraps instead of widening the page. */
:where([data-block]) { overflow-wrap:anywhere; }
/* An image without a source (an optional logo or avatar) takes no space. */
:where([data-block]) :is(img:not([src]), img[src=""]) { display:none; }
/* Media never grows wider than the block it sits in. */
:where([data-block]) :where(img,video,iframe,canvas) { max-inline-size:100%; }
:where([data-block]) :where(img) { block-size:auto; }
/* An image in a block sits where the block places it; only running text adds space around its images. */
:where([data-block]:not([data-block="prose"])) :where(img) { margin-block:0; }
/* Flex and grid children can shrink below their longest word, and nothing
   inside a block grows wider than its parent (tables and code scroll instead). */
:where([data-block], [data-block] *) { min-width:0; }
:where([data-block] *):not(:where(table,thead,tbody,tfoot,tr,td,th,pre,code,pre *,[data-block="prose"])) { max-inline-size:100%; }
/* Running text keeps its reading measure and never grows wider than its column. */
:where([data-block="prose"]) { max-inline-size:min(100%, var(--measure-prose, 65ch)); }
/* Icons keep their size in a row; the text beside them gives way. */
:where([data-block]) :where([class$="-icon"], [class*="-icon "], svg) { flex-shrink:0; }
/* Headings balance their lines, so a title does not end with one word alone. */
:where(h1,h2,h3,h4) { text-wrap:balance; }
/* Grid cells, columns and tab panels are containers: blocks inside them adapt to the cell, not the screen. */
:where([data-block="grid"] > *, [data-block="repeater"][data-layout="grid"] > *, .block-columns-col, .block-tabs-panel) { container-type:inline-size; }
/* A size container gives its content no width to size by, so in a centring or row container a block holding one
   would shrink to nothing. Such a block fills the container instead; its own maximum width still applies. */
:where([data-block="container"]) > :where([data-block]):where(:has(${SIZE_CONTAINERS}), ${SIZE_CONTAINER_BLOCKS}) { inline-size:100%; }
`.trim();

const CONTAINER_CHILDREN = (selector: string) => `/* Containers and grids space their children with gap; children add no margin of their own.
   A list's pager is part of the list, not a child block, and keeps its distance from the items. */
${selector} > [data-block]:not(:where([data-block="pager"])) { margin-block:0; }`;

/** Per block type, keyed by type id. */
export const BLOCK_TYPE_DEFAULTS_V14: Readonly<Record<string, string>> = {
  'core/section': `/* A shape divider fills the space between sections; it never covers the content of the block next to it. */
[data-block="section"]:is([data-divtop="wave"],[data-divtop="curve"],[data-divtop="tilt"]) { margin-block-start:clamp(34px, 6vw, 80px); }
[data-block="section"]:is([data-divbot="wave"],[data-divbot="curve"],[data-divbot="tilt"]) { margin-block-end:clamp(34px, 6vw, 80px); }
/* A section inside a column, grid cell, tab or container groups content; without its own background it adds no padding
   unless its padding is chosen. */
:is(.block-columns-col, [data-block="grid"], .block-tabs-panel, [data-block="container"], [data-block="semantic-container"]) > [data-block="section"]:is([data-pad="auto"],:not([data-pad]))[style*="--block-bg:;"]:not([style*="--surface"]) { padding-block:0; }
:is(.block-columns-col, [data-block="grid"], .block-tabs-panel, [data-block="container"], [data-block="semantic-container"]) > [data-block="section"]:is([style*="--padding_x:auto"],:not([style*="--padding_x:"]))[style*="--block-bg:;"]:not([style*="--surface"]) { padding-inline:0; }
/* Content widths come from the shared narrow, normal and wide widths. */
[data-block="section"] > .block-section-inner { max-width:var(--max_width_px, var(--content-normal, 65rem)); }
[data-block="section"][data-width="narrow"] > .block-section-inner { max-width:var(--max_width_px, var(--content-narrow, 42rem)); }
[data-block="section"][data-width="wide"] > .block-section-inner { max-width:var(--max_width_px, var(--content-wide, 80rem)); }`,
  'core/prose': `/* Text blocks: the first and last element sit flush with the block, so spacing comes from the layout. */
[data-block="prose"] > :first-child { margin-block-start:0; }
[data-block="prose"] > :last-child { margin-block-end:0; }`,
  'core/container': `/* A container without padding settings has none: it groups and lays out, the blocks around it space it. */
:where([data-block="container"]) { --block-px:0; --block-py:0; }
${CONTAINER_CHILDREN(':is([data-block="container"],[data-block="semantic-container"]:not([data-rhythm="article"]))')}
/* A constrained container in a section, column, tab or grid cell starts where the text beside it starts and fills
   the space up to its maximum width, instead of centring and shrinking to its content. */
:is(.block-section-inner, .block-columns-col, .block-tabs-panel, [data-block="grid"]) > [data-block="container"]:is([data-width="narrow"],[data-width="normal"],[data-width="wide"]) { margin-inline:0; inline-size:100%; }
/* Content widths come from the shared narrow, normal and wide widths. */
[data-block="container"][data-width="narrow"] { max-width:var(--max_width_px, var(--content-narrow, 42rem)); }
[data-block="container"][data-width="normal"] { max-width:var(--max_width_px, var(--content-normal, 65rem)); }
[data-block="container"][data-width="wide"] { max-width:var(--max_width_px, var(--content-wide, 80rem)); }`,
  'core/columns': CONTAINER_CHILDREN('[data-block="columns"]'),
  'core/grid': `${CONTAINER_CHILDREN('[data-block="grid"]')}
/* The column count is the maximum, and a cell keeps at least 10rem, so a grid inside a narrow
   column has fewer, usable columns. Stacking settings still apply first. */
[data-block="grid"]:not([data-last-row="center"]) { grid-template-columns:repeat(auto-fill, minmax(min(100%, max(10rem, (100% - (var(--cols, 3) - 1) * var(--gap_px, var(--container-gap, 1rem))) / var(--cols, 3))), 1fr)); }`,
  'core/repeater': `/* Grids of repeated items: the column setting is the maximum, and each item keeps a minimum
   width, so a grid in a narrow column or on a phone has fewer columns instead of slivers. */
[data-block="repeater"][data-layout="grid"] { --min-item:10rem; }
/* An empty-state message spans the whole grid instead of filling the first cells. */
[data-block="repeater"][data-layout="grid"] > :is(p,ul,ol,div:not([data-block])) { grid-column:1 / -1; }
[data-block="repeater"][data-layout="grid"]:has(> [data-block="logo_item"]) { --min-item:7rem; row-gap:var(--space-md, 1rem); }
[data-block="repeater"][data-layout="grid"]:has(> :is([data-block="icon_box"],[data-block="pricing_plan"],[data-block="team_member"],[data-block="testimonial"],[data-block="post_card"],[data-block="step_card"],[data-block="media_card"])) { --min-item:14rem; }
/* The column setting is the maximum; fewer items than columns keep one column's width (last_row centres them). */
[data-block="repeater"][data-layout="grid"][data-layout] { grid-template-columns:repeat(auto-fill, minmax(min(100%, max(var(--min-item), (100% - (var(--cols, 3) - 1) * var(--gap_px, var(--rep-gap, 1rem))) / var(--cols, 3))), 1fr)); }
/* Carousels show one card and a glimpse of the next on narrow screens. */
[data-block="repeater"][data-layout="carousel"] { container-type:inline-size; }
@container (max-width: 560px) {
  [data-block="repeater"][data-layout="carousel"] > .tr-carousel-track > * { flex-basis:85%; }
}`,
  'core/testimonial': `/* The author keeps a readable column: the avatar never shrinks and the company logo moves below when space runs out. */
[data-block="testimonial"] .block-testimonial-cite { flex-wrap:wrap; }
[data-block="testimonial"] .block-testimonial-avatar { flex:none; }
[data-block="testimonial"] .block-testimonial-meta { flex:1 1 10rem; }
/* The avatar sits beside the name, and the company logo is readable. */
[data-block="testimonial"] .block-testimonial-cite { align-items:flex-start; }
[data-block="testimonial"] .block-testimonial-logo { max-height:2rem; min-width:3rem; opacity:.8; align-self:center; }`,
  'core/hero': `/* Centred heroes centre their buttons too. */
[data-block="hero"][style*="--layout:centered"] .block-hero-actions,
[data-block="hero"][style*="--hero-text-align:center"] .block-hero-actions { justify-content:center; }
/* Pill buttons keep pill ends on one line and become rounded rectangles when their label wraps. */
[data-block="hero"] .block-btn { border-radius:1.6rem; }
/* The heading scales with the hero, so a hero in a narrow column keeps whole words on a line. */
[data-block="hero"] { container-type:inline-size; }
[data-block="hero"] .block-hero-heading { font-size:min(var(--type-h1, 1.75rem), max(1.5rem, 9cqi)); }
/* Inside a column, grid cell, tab or container the hero keeps compact padding: the block around it spaces it. */
:is(.block-columns-col, [data-block="grid"], .block-tabs-panel, [data-block="container"], [data-block="semantic-container"]) > [data-block="hero"] { padding:clamp(1.25rem, 4cqi, 2.5rem); }
/* The hero's content lines up with sections of the same width. */
[data-block="hero"] .block-hero-inner { max-width:var(--content-normal, 65rem); }
[data-block="hero"][data-width="narrow"] .block-hero-inner { max-width:var(--content-narrow, 42rem); }
[data-block="hero"][data-width="wide"] .block-hero-inner { max-width:var(--content-wide, 80rem); }`,
  'core/feature_row': `/* Each column keeps its maximum width without leaving its grid track. */
[data-block="feature_row"] .block-frow-body { max-width:min(34rem, 100%); }
/* Phones get compact padding; desktops keep the previous space. */
[data-block="feature_row"], [data-block="feature_row"][style*="--padding_y:lg"] { --block-py:clamp(2rem, 1rem + 4vw, 4rem); }
[data-block="feature_row"][style*="--padding_y:md"] { --block-py:clamp(1.5rem, .75rem + 3vw, 3rem); }
[data-block="feature_row"][style*="--padding_y:xl"] { --block-py:clamp(2.5rem, .5rem + 7vw, 6rem); }
@media (max-width: 767px) { [data-block="feature_row"] .block-frow-inner { gap:var(--space-md,1rem); } }
/* Pill buttons keep pill ends on one line and become rounded rectangles when their label wraps. */
[data-block="feature_row"] .block-btn { border-radius:1.6rem; }
/* The row's content lines up with sections of the same width. */
[data-block="feature_row"] .block-frow-inner { max-width:var(--content-normal, 65rem); }
[data-block="feature_row"][data-width="wide"] .block-frow-inner { max-width:var(--content-wide, 80rem); }
/* In a wide row the default image and the text fill their columns, so they reach the same edges as a wide hero or section. */
[data-block="feature_row"][data-width="wide"][data-image-max="lg"] { --frow-img-max:100%; }
[data-block="feature_row"][data-width="wide"] .block-frow-body { max-width:100%; }
/* Inside a section, column or tab a row without its own background starts where the text beside it starts. */
:is(.block-section-inner, .block-columns-col, .block-tabs-panel) > [data-block="feature_row"][style$="--bg:"] { padding-inline:0; }
/* Inside a tab, column, grid cell or container the row drops its default outer padding: the block around it spaces it. */
:is(.block-tabs-panel, .block-columns-col, [data-block="grid"], [data-block="container"], [data-block="semantic-container"]) > [data-block="feature_row"][style*="--padding_y:lg"] { --block-py:0; }
:is(.block-tabs-panel, .block-columns-col, [data-block="grid"], [data-block="container"], [data-block="semantic-container"]) > [data-block="feature_row"][style$="--bg:"] { padding-inline:0; }
/* A row inside another block fills it: the block around it sets the width, so the row's edges match the content beside it. */
:is(.block-section-inner, .block-tabs-panel, .block-columns-col, [data-block="grid"], [data-block="container"], [data-block="semantic-container"]) > [data-block="feature_row"] .block-frow-inner { max-width:none; }
:is(.block-section-inner, .block-tabs-panel, .block-columns-col, [data-block="grid"], [data-block="container"], [data-block="semantic-container"]) > [data-block="feature_row"][data-image-max="lg"] { --frow-img-max:100%; }
:is(.block-section-inner, .block-tabs-panel, .block-columns-col, [data-block="grid"], [data-block="container"], [data-block="semantic-container"]) > [data-block="feature_row"] .block-frow-body { max-width:100%; }
/* The row stacks by its own width, so it also stacks in a narrow column or grid cell on a wide screen. */
[data-block="feature_row"] { container-type:inline-size; }
/* The heading scales with the row, not the screen. */
[data-block="feature_row"] .block-frow-heading { font-size:clamp(1.375rem, 1rem + 2.5cqi, 2.25rem); }
@container (max-width: 42rem) {
  [data-block="feature_row"] .block-frow-inner { grid-template-columns: 1fr; gap: var(--space-md, 1rem); }
  [data-block="feature_row"] .block-frow-media,
  [data-block="feature_row"][data-image-side="right"] .block-frow-media { order: 1; }
  [data-block="feature_row"] .block-frow-body,
  [data-block="feature_row"][data-image-side="right"] .block-frow-body { order: 2; margin-inline: 0; max-width: none; }
  [data-block="feature_row"] .block-frow-media img,
  [data-block="feature_row"][data-image-side="right"] .block-frow-media img { margin-inline: auto; }
  [data-block="feature_row"][data-stack-order="text-first"] .block-frow-media { order: 2; }
  [data-block="feature_row"][data-stack-order="text-first"] .block-frow-body { order: 1; }
}`,
  'core/post_card': `/* A card title link stays a comfortable target even when it holds only an icon. */
/* A title icon sits on the first line of a title that wraps. */
[data-block="post_card"] .block-postcard-title:has(.block-postcard-title-icon) > a { align-items:flex-start; }
[data-block="post_card"] .block-postcard-title-icon { margin-block-start:calc((1lh - 1em) / 2); }
/* A card image never fills a whole screen: on a wide card it is cropped to a comfortable height. */
[data-block="post_card"] .block-postcard-media img { max-block-size:min(26rem, 70vh); object-fit:cover; }
[data-block="post_card"] .block-postcard-title > a { display:inline-block; min-block-size:24px; }`,
  'core/table_of_contents': `/* Links in the outline are touch targets of at least 24px. */
[data-block="table_of_contents"] a { padding-block:.15rem; }
/* An outline with no headings to list takes no space. */
[data-block="table_of_contents"][data-empty="true"] { display:none; }
/* A nested level is a plain list, so its numbers do not look like they continue the level above. */
[data-block="table_of_contents"] :is(ol,ul) :is(ol,ul) { list-style:disc; }`,
  'core/icon': `/* A linked icon is a touch target of at least 24 × 24 px (WCAG 2.2 AA). */
[data-block="icon"] .block-icon-link { display:inline-flex; align-items:center; justify-content:center; min-inline-size:24px; min-block-size:24px; }`,
  'core/team_member': `/* A photo in a one-column layout stays portrait-sized instead of filling a phone screen. */
[data-block="team_member"] .block-team-photo, [data-block="team_member"] img { max-inline-size:min(100%, 16rem); margin-inline:auto; }
/* Social links are touch targets of at least 24px. */
[data-block="team_member"] .block-team-socials a { display:inline-flex; align-items:center; min-block-size:24px; }`,
  'template/page_breadcrumbs': `/* Breadcrumb links are touch targets of at least 24px. */
[data-block="breadcrumbs"] a { padding-block:.25rem; }`,
  'core/cta': `/* Without a chosen background a call to action uses the theme's primary colour, so its text stays readable. */
[data-block="cta"][style*="--bg:;"], [data-block="cta"]:not([style*="--bg:"]) { background-color:var(--color-primary,#111); }
/* Headings take the block's text colour, which is chosen for its background. */
[data-block="cta"] :is(h1,h2,h3,h4,h5,h6) { color:inherit; }
/* Phones get compact padding; desktops keep the previous space. */
[data-block="cta"] { padding:clamp(2rem, 1rem + 4vw, 4rem) clamp(1.25rem, 1rem + 1vw, 1.5rem); }
/* Pill buttons keep pill ends on one line and become rounded rectangles when their label wraps. */
[data-block="cta"] .block-btn { border-radius:1.6rem; }
/* The heading scales with the call to action, so a narrow one keeps whole words on a line. */
[data-block="cta"] { container-type:inline-size; }
[data-block="cta"] .block-cta-heading { font-size:clamp(1.25rem, .75rem + 3.5cqi, 2.5rem); }
/* Left-aligned text uses the full width of the band, so it lines up with sections of the same width. */
[data-block="cta"][style*="--align:left"] .block-cta-inner { max-width:none; }`,
  'core/logo_item': `/* A logo row is as tall as its logos. */
[data-block="logo_item"] { min-height:3rem; }`,
  'core/pricing_plan': `/* The period sits a space after the price. */
[data-block="pricing_plan"] .block-pricing-period:not(:empty) { margin-inline-start:.35em; }
/* A single plan on its own keeps the width of a plan card instead of stretching across the page. */
:is(.page-content--blocks, .block-section-inner, .block-tabs-panel, [data-block="container"]) > [data-block="pricing_plan"] { max-inline-size:26rem; }`,
  'core/table': `/* Table cells keep words whole (hyphenating a long one); a table wider than its column scrolls. */
[data-block="table"] :is(th,td) { overflow-wrap:normal; }
/* The caption wraps to the visible width and stays in view while a wide table scrolls. */
[data-block="table"] .block-table-scroll { container-type:inline-size; }
[data-block="table"] .block-table-scroll > table > caption { position:sticky; inset-inline-start:0; max-inline-size:100cqi; text-align:start; }`,
  'core/search': `/* In a column or a grid cell the search field starts where the content beside it starts. */
:is(.block-section-inner, .block-columns-col, .block-tabs-panel, [data-block="container"], [data-block="grid"]) > [data-block="search"] { margin-inline:0; padding-inline:0; }`,
  'core/step_card': `/* The step marker is a circle for a number and grows with a label: wider first, then taller, wrapping between words. */
[data-block="step_card"] .block-step-number { display:inline-block; box-sizing:border-box; inline-size:auto; block-size:auto; min-inline-size:2.5rem; max-inline-size:min(100%, 18rem); padding:.3rem .65rem; line-height:1.9rem; border-radius:1.25rem; text-align:center; overflow-wrap:break-word; }
/* A label that wraps stays a compact badge at text size, with its icon on the first line. */
[data-block="step_card"] .block-step-number { font-size:1rem; }
[data-block="step_card"] .block-step-marker { align-items:flex-start; }`,
  'core/heading': `/* The heading sits right under its eyebrow wherever the block is placed. */
[data-block="heading"] .block-heading-eyebrow + .block-heading-text:not(#\\#) { margin-block-start:0; }
/* A heading in a narrow column or grid cell scales down with it, so it keeps whole words on a line. */
[data-block="heading"]:not([data-size="theme"]) .block-heading-text { font-size:min(var(--heading-fs), max(1.25rem, 8cqi)); }`,
  'core/accordion': `/* The open-close mark keeps a gap from a title that wraps. */
[data-block="accordion"] summary { gap:1rem; }
[data-block="accordion"] summary::after { flex:none; }`,
  'core/media_card': `/* Pill buttons keep pill ends on one line and become rounded rectangles when their label wraps. */
[data-block="media_card"] .block-btn { border-radius:1.6rem; }
/* The card wraps when its text column would be narrower than 18rem, image above text, so it also
   stacks in a narrow column or grid cell. The text column takes the free space; the image keeps its width. */
@media (min-width: 721px) {
  [data-block="media_card"] { flex-wrap:wrap-reverse; }
  [data-block="media_card"] .block-mediacard-body { flex:999 1 18rem; }
  [data-block="media_card"] .block-mediacard-media { flex-grow:1; }
}`,
};

/**
 * Block defaults added in render version 16, per block type, after the
 * version 14 defaults. Older sites never get them.
 */
export const BLOCK_TYPE_DEFAULTS_V16: Record<string, string> = {
  'core/container': `/* An icon followed by content sits beside it, like a line of contact details, and the pairs are spaced apart so it is clear what belongs together. */
[data-block="container"][data-column-only="true"]:not([data-icon-pairing="off"]):has(> [data-block="icon"] + [data-block], > [data-block="icon"] + style + [data-block]) { display:grid; grid-template-columns:auto minmax(0, 1fr); column-gap:.75rem; row-gap:max(var(--gap_px, 1rem), 1.25rem); align-items:start; }
[data-block="container"][data-column-only="true"]:not([data-icon-pairing="off"]):has(> [data-block="icon"] + [data-block], > [data-block="icon"] + style + [data-block]) > * { grid-column:1 / -1; }
[data-block="container"][data-column-only="true"]:not([data-icon-pairing="off"]):has(> [data-block="icon"] + [data-block], > [data-block="icon"] + style + [data-block]) > [data-block="icon"]:has(+ [data-block], + style + [data-block]) { grid-column:1; }
[data-block="container"][data-column-only="true"]:not([data-icon-pairing="off"]):has(> [data-block="icon"] + [data-block], > [data-block="icon"] + style + [data-block]) > [data-block="icon"] + :is([data-block], style + [data-block]) { grid-column:2; margin-block:0; }`,
  'core/feature_row': `/* Feature rows that follow each other inside a section or column are clearly separate rows. */
:is(.block-section-inner, .block-columns-col, .block-tabs-panel, [data-block="container"], [data-block="semantic-container"]) > [data-block="feature_row"] + [data-block="feature_row"] { margin-block-start:clamp(2.5rem, 1.5rem + 4vw, 5rem); }
/* A row without its own background inside another block keeps its edges in line with the content beside it, also when it has spacing of its own. */
:is(.block-section-inner, .block-columns-col, .block-tabs-panel, [data-block="grid"], [data-block="container"], [data-block="semantic-container"]) > [data-block="feature_row"][style*="--bg:;"] { padding-inline:0; }`,
  'core/logo_item': `/* Logos wrap in centred rows: a short last row sits in the middle, and a phone fits three across.
   A logo grid set to last_row start keeps its grid. */
[data-block="repeater"][data-layout="grid"][data-layout]:not([data-last-row="start"]):has(> [data-block="logo_item"]) { display:flex; flex-wrap:wrap; justify-content:center; }
[data-block="repeater"][data-layout="grid"]:not([data-last-row="start"]):has(> [data-block="logo_item"]) > [data-block="logo_item"] { flex:0 1 calc((100% - (var(--cols, 6) - 1) * var(--gap_px, var(--rep-gap, 1rem))) / var(--cols, 6)); min-inline-size:min(100%, 5.5rem); }
/* A logo grid's logo height (logo_height_px) applies to logos without a height of their own. */
[data-block="repeater"] > [data-block="logo_item"]:not([data-height-px]) img { max-height:var(--logo-height, 3rem); }
[data-block="repeater"] > [data-block="logo_item"]:not([data-height-px]) { min-height:max(3rem, var(--logo-height, 0px)); }`,
  'core/navigation': `/* The collapsed menu is a button with a clearly visible menu symbol before its label, not a full-width field. */
[data-block="navigation"] .block-navigation-toggle { inline-size:auto; justify-content:flex-start; flex-direction:row-reverse; gap:.6rem; min-block-size:44px; padding:.55rem .9rem; border-radius:999px; }
[data-block="navigation"] .block-navigation-toggle-icon { font-size:0; inline-size:1.375rem; block-size:1rem; background:linear-gradient(currentColor, currentColor) top / 100% 2px no-repeat, linear-gradient(currentColor, currentColor) center / 100% 2px no-repeat, linear-gradient(currentColor, currentColor) bottom / 100% 2px no-repeat; }`,
  'core/navigation_form': `/* A form with a single field and no layout settings of its own is as wide as it needs to be, with its button to the right. */
[data-block="navigation_form"][data-compact="true"] { grid-template-columns:minmax(0, 1fr) auto; max-inline-size:var(--max_width_px, 32rem); }
[data-block="navigation_form"][data-compact="true"] .navigation-actions :is(a, button) { inline-size:auto; max-inline-size:16rem; }`,
};


/** Blocks that are cards: a grid or list of them keeps a minimum card width (the list of core/repeater). */
const CARD_BLOCKS = ':is([data-block="icon_box"],[data-block="pricing_plan"],[data-block="team_member"],[data-block="testimonial"],[data-block="post_card"],[data-block="step_card"],[data-block="media_card"])';
const HEADINGS = ':is(h1,h2,h3,h4,h5,h6)';
const COLUMN = '[data-block="columns"] > .block-columns-col';
const TEXT_BLOCK = ':is([data-block="prose"],[data-block="text"],[data-block="list"],[data-block="table"],[data-block="image"],[data-block="video"])';
const HEADING_BLOCK = ':is([data-block="heading"],[data-block="rich_heading"])';
/** A card's padding follows its own width: 12px on a 170px card, 16px at 320px, at most 24px from 640px (percentages read the card's width). */
export const CARD_PADDING_V36 = 'clamp(.75rem, .5rem + 2.5%, 1.5rem)';

/**
 * Block defaults added in render version 36 (SPACING_DEFAULTS_RENDER_VERSION
 * and HEADING_WRAP_RENDER_VERSION), after the version 14 general defaults.
 * Older sites never get them.
 */
export const BLOCK_DEFAULTS_V36_CSS = `
/* Buttons keep their words whole: a label wraps between words, never inside one. */
:where([data-block]) :where(.block-btn, .block-button-link, .block-pricing-cta, .block-postcard-download, .navigation-actions a) { overflow-wrap:normal; }
/* Headings break between words, or inside a word only when it is wider than its line. */
:where([data-block]) ${HEADINGS} { overflow-wrap:break-word; }
/* Running text avoids a lone word on its last line. */
:where([data-block]) :where(p, li, dd, blockquote, figcaption) { text-wrap:pretty; }
`.trim();

/**
 * Block defaults added in render version 36, per block type, after the
 * version 14 and 16 defaults. Older sites never get them.
 */
export const BLOCK_TYPE_DEFAULTS_V36: Record<string, string> = {
  'core/section': `/* The md, lg and xl padding steps follow the screen, like auto: phones get less space, desktops keep it. */
[data-block="section"][data-pad="md"] { padding-block:clamp(2.5rem, 1.5rem + 4vw, 4rem); }
[data-block="section"][data-pad="lg"] { padding-block:clamp(3rem, 1.5rem + 6vw, 6rem); }
[data-block="section"][data-pad="xl"] { padding-block:clamp(4rem, 2rem + 8vw, 8rem); }`,
  'core/container': `/* The padding steps follow the container's own width: a narrow card gets less space, a wide band keeps the step. */
[data-block="container"][style*="--padding_y:sm"]   { --block-py:clamp(1rem, .5rem + 5%, 2rem); }
[data-block="container"][style*="--padding_y:md"]   { --block-py:clamp(1.5rem, .5rem + 10%, 4rem); }
[data-block="container"][style*="--padding_y:lg"]   { --block-py:clamp(2rem, .5rem + 15%, 6rem); }
[data-block="container"][style*="--padding_y:xl"]   { --block-py:clamp(2.5rem, .5rem + 20%, 8rem); }
[data-block="container"][style*="--padding_x:md"]   { --block-px:clamp(.75rem, .5rem + 2.5%, 1rem); }
[data-block="container"][style*="--padding_x:lg"]   { --block-px:clamp(1rem, .5rem + 5%, 2rem); }
[data-block="container"][style*="--padding_x:xl"]   { --block-px:clamp(1.25rem, .5rem + 7.5%, 3rem); }
/* A button after text keeps at least 16px from it, also in a container with a small gap. */
[data-block="container"][data-column-only="true"] > :not([data-block="button"],style,script) + [data-block="button"],
[data-block="container"][data-column-only="true"] > :not([data-block="button"],style,script) + :is(style,script) + [data-block="button"] { margin-block-start:max(0px, 1rem - var(--gap_px, var(--container-gap,var(--block-gap,1rem)))); }`,
  'core/grid': `/* A cell keeps a minimum width, so a grid has fewer, usable columns in a narrow column or on a phone:
   10rem, 12rem for containers and 14rem for cards, as in a list. */
[data-block="grid"] { --min-item:10rem; }
[data-block="grid"]:has(> [data-block="container"]) { --min-item:12rem; }
[data-block="grid"]:has(> ${CARD_BLOCKS}) { --min-item:14rem; }
[data-block="grid"]:not([data-last-row="center"]) { grid-template-columns:repeat(auto-fill, minmax(min(100%, max(var(--min-item), (100% - (var(--cols, 3) - 1) * var(--gap_px, var(--container-gap, 1rem))) / var(--cols, 3))), 1fr)); }
[data-block="grid"][data-last-row="center"] > * { flex-basis:max(min(100%, var(--min-item)), (100% - (var(--cols, 3) - 1) * var(--gap_px, var(--container-gap,var(--grid-gap,1rem)))) / var(--cols, 3)); }
/* A clickable card underlines its link on hover and tap, like a plain post card; the outline stays the keyboard focus ring. */
@media (hover:hover) {
  [data-clickable-card]:hover a[data-card-link] { text-decoration:underline; text-underline-offset:.15em; }
}
[data-clickable-card]:has(a[data-card-link]:is(:active, :focus-visible)) a[data-card-link] { text-decoration:underline; text-underline-offset:.15em; }`,
  'core/columns': `/* A column spaces its blocks like a section does: margins instead of a gap, so a heading keeps the same distance from the text before it in both. */
${COLUMN} { display:flow-root; --column-child-gap:var(--content_gap_px,var(--block-gap,1.5rem)); --heading-flow-before:calc(var(--column-child-gap) * 1.75); --heading-flow-after:min(var(--column-child-gap), .75rem); }
${COLUMN} > :not(style,script) ~ :not(style,script) { margin-block-start:var(--column-child-gap); }
${COLUMN} > :first-child { margin-block-start:0; }
${COLUMN} > :last-child { margin-block-end:0; }
${COLUMN} > ${TEXT_BLOCK} + ${HEADING_BLOCK} { margin-block-start:var(--heading-flow-before); }
${COLUMN} > ${HEADING_BLOCK} + ${TEXT_BLOCK} { margin-block-start:var(--heading-flow-after); }`,
  'core/hero': `/* A split hero stacks while it is narrower than about 768px, by its own width, also in a column. */
@container (max-width: 45rem) {
  [data-block="hero"] .block-hero-inner { grid-template-columns:1fr; gap:var(--hero-gap, 1.25rem); }
  [data-block="hero"][data-stack-order="text-first"] .block-hero-media { order:2; }
  [data-block="hero"][data-stack-order="text-first"] .block-hero-text { order:1; }
  [data-block="hero"][data-stack-order="image-first"] .block-hero-media { order:1; }
  [data-block="hero"][data-stack-order="image-first"] .block-hero-text { order:2; }
}`,
  'core/button': `/* The label keeps its words whole. */
[data-block="button"] .block-button-link { overflow-wrap:normal; }`,
  'core/heading': `/* Headings break between words, or inside a word only when it is wider than its line. */
[data-block="heading"], [data-block="heading"] :is(.block-heading-text, .block-heading-eyebrow, .block-heading-subtitle) { overflow-wrap:break-word; }`,
  'core/rich_heading': `[data-block="rich_heading"][data-level] { overflow-wrap:break-word; }`,
  'core/prose': `/* Headings in text break between words, or inside a word only when it is wider than its line. */
[data-block="prose"] ${HEADINGS} { overflow-wrap:break-word; }`,
  'core/testimonial': `/* The padding follows the card's width (the shared card padding). */
[data-block="testimonial"] { padding:var(--card-padding, ${CARD_PADDING_V36}); }`,
  'core/pricing_plan': `/* The padding follows the card's width (the shared card padding). */
[data-block="pricing_plan"] { padding:calc(var(--card-padding, ${CARD_PADDING_V36}) * 4 / 3) var(--card-padding, ${CARD_PADDING_V36}); }`,
  'core/audio': `/* The padding follows the card's width (the shared card padding). */
[data-block="audio"] { padding:var(--card-padding, ${CARD_PADDING_V36}); }`,
  'core/navigation_links': `/* A dropdown panel has the same side padding as a wide one, so its links do not touch its edge. */
[data-block="navigation_links"] li[data-submenu="dropdown"] > .block-nav-sub:not(.block-nav-sub--columns):where(:not(dialog *)) { padding-inline:var(--space-md,1rem); }`,
};

/**
 * Render version 37 type defaults (STACKED_HERO_GAP_RENDER_VERSION): applied
 * after the version 36 defaults, like them per block type.
 */
export const BLOCK_TYPE_DEFAULTS_V37: Record<string, string> = {
  'core/hero': `/* A stacked hero (centred, or split while narrow) keeps its text and image closer than blocks are to each other (1rem; blocks are 1.5rem to 2rem apart). The hero's own gap setting still wins. */
[data-block="hero"][style*="--layout:centered"] .block-hero-inner { gap:var(--hero-gap, 1rem); }
@media (max-width: 767px) {
  [data-block="hero"] .block-hero-inner { gap:var(--hero-gap, 1rem); }
}
@container (max-width: 45rem) {
  [data-block="hero"] .block-hero-inner { gap:var(--hero-gap, 1rem); }
}`,
};

/** Plain post cards: nothing but space separates them. A panel, border, shadow or card style already does. */
const PLAIN_CARD = '[data-block="post_card"][data-appearance="plain"]:not([data-shadow="subtle"],[style*="--border_width_px:"],[class^="s-"],[class*=" s-"])';
/** A grid or list whose cards are in one column on a phone: an own minimum item width can fit two. */
const DIVIDED_LIST = `[data-block="repeater"]:is([data-layout="grid"],[data-layout="list"]):not([data-mobile-dividers="none"],[style*="--min_item_width_px:"]):has(> ${PLAIN_CARD}[data-img="true"])`;

/**
 * Render version 39 type defaults (MOBILE_DIVIDERS_RENDER_VERSION): applied
 * after the version 37 defaults, like them per block type.
 */
export const BLOCK_TYPE_DEFAULTS_V39: Record<string, string> = {
  'core/repeater': `/* Plain cards with images, stacked on a phone, have a thin line between them, so it is clear which text an image
   belongs to. Below 29rem a grid of cards (at least 14rem each) has one column; the width is in rem because the
   site's own breakpoints replace widths in px, and at those two cards can fit. A hidden card before the first
   visible one adds no line. */
@media (max-width: 29rem) {
  ${DIVIDED_LIST} { --mobile-divider-gap:var(--gap_px, max(var(--rep-gap, 1rem), 2rem)); row-gap:var(--mobile-divider-gap); }
  ${DIVIDED_LIST} > ${PLAIN_CARD}:not([hidden]) ~ ${PLAIN_CARD}::before { content:""; position:absolute; inset-inline:0; inset-block-start:calc(var(--mobile-divider-gap) / -2); border-block-start:1px solid color-mix(in srgb, currentColor 20%, transparent); pointer-events:none; }
}`,
};

/** A call to action that is a band of the page: placed directly in it, or in a section without side padding, so it reaches the edges. */
const CTA_BAND = '.page-content--blocks > *, [data-block="section"][data-padding-x="none"] > .block-section-inner > *';
/** From the shared card padding at 28rem up to the band's own padding from about 50rem of the block's width. */
const ctaPadding = (band: string) => `max(var(--card-padding, ${CARD_PADDING_V36}), min(${band}, 12.5% - 2.25rem))`;
const CONTAINER = '[data-block="container"]';
const containerStep = (side: 'x' | 'y', step: string, least: string, share: number, most: string) =>
  `${CONTAINER}[style*="--padding_${side}:${step}"] { --block-p${side}:clamp(${least}, .5rem + ${share} * var(--padding-basis), ${most}); }`;

/**
 * Render version 40 type defaults (CARD_WIDTH_PADDING_RENDER_VERSION): applied
 * after the version 39 defaults, like them per block type.
 *
 * A percentage in padding reads the width of the box a block sits in. For a
 * call to action that is its own width, except in a section it fills. A
 * container can be narrower than that box: its Width, its Maximum width or the
 * containers beside it limit it, so its steps read a basis of its own.
 */
export const BLOCK_TYPE_DEFAULTS_V40: Record<string, string> = {
  'core/cta': `/* In a card or narrow box a call to action has the shared card padding; a wide band keeps its roomy padding. */
[data-block="cta"]:where(:not(${CTA_BAND})) { padding:${ctaPadding('clamp(2rem, 1rem + 4vw, 4rem)')} ${ctaPadding('clamp(1.25rem, 1rem + 1vw, 1.5rem)')}; }`,
  'core/container': `/* The padding steps follow the container's own width, also when its width setting or the containers beside it make it narrower than the box it sits in. */
${CONTAINER} { --padding-basis:min(100%, var(--max_width_px, 65rem)); }
${CONTAINER}[data-width="narrow"] { --padding-basis:min(100%, var(--max_width_px, 42rem)); }
${CONTAINER}[data-width="wide"] { --padding-basis:min(100%, var(--max_width_px, 80rem)); }
${CONTAINER}[data-width="full"] { --padding-basis:min(100%, var(--max_width_px, 100%)); }
/* Containers that share one line, two, three or at least four of them. A browser without style queries keeps the width of the row. */
@container style(--direction: row) and style(--wrap: nowrap) {
  ${CONTAINER}:has(> ${CONTAINER} ~ ${CONTAINER}) > ${CONTAINER} { --padding-basis:min(50%, var(--max_width_px, 50%)); }
  ${CONTAINER}:has(> ${CONTAINER} ~ ${CONTAINER} ~ ${CONTAINER}) > ${CONTAINER} { --padding-basis:min(33.3%, var(--max_width_px, 33.3%)); }
  ${CONTAINER}:has(> ${CONTAINER} ~ ${CONTAINER} ~ ${CONTAINER} ~ ${CONTAINER}) > ${CONTAINER} { --padding-basis:min(25%, var(--max_width_px, 25%)); }
}
${[
    containerStep('y', 'sm', '1rem', .05, '2rem'), containerStep('y', 'md', '1.5rem', .1, '4rem'),
    containerStep('y', 'lg', '2rem', .15, '6rem'), containerStep('y', 'xl', '2.5rem', .2, '8rem'),
    containerStep('x', 'md', '.75rem', .025, '1rem'), containerStep('x', 'lg', '1rem', .05, '2rem'), containerStep('x', 'xl', '1.25rem', .075, '3rem'),
  ].join('\n')}`,
};

const FLOW_CONTAINER = '[data-block="semantic-container"]:not([data-rhythm="article"])';
/** Bands that follow each other touch, as they do directly in a page: their own padding is the space. */
const FLOW_BAND = '[data-block="section"],[data-block="hero"],[data-block="container"][data-width="full"],[data-block="semantic-container"][data-width="full"],style,script';
const flowSiblings = (container: string, before: string, block: string) =>
  `${container} > ${before} + ${block},\n${container} > ${before} + :is(style,script) + ${block}`;
const FLOW_GAP_CHOSEN = `:is(${['none', 'xs', 'sm', 'md', 'lg', 'xl'].map(step => `[style*="--gap:${step}"]`).join(',')},[style*="--gap_px:"])`;
/** The blocks of a flow container that stand apart: all but touching bands, and with a chosen gap those too. */
const flowGap = (parent: string, variable: string) => `${flowSiblings(`${parent}${FLOW_CONTAINER}`, `:where(:not(${FLOW_BAND}))`, `[data-block]:where(:not(${FLOW_BAND}))`)},
${flowSiblings(`${parent}${FLOW_CONTAINER}${FLOW_GAP_CHOSEN}`, ':not(style,script)', '[data-block]')} { margin-block-start:var(${variable}, var(--block-gap-tight, .75rem)); }`;

/**
 * Render version 43 type defaults (FLOW_CONTAINER_GAP_RENDER_VERSION): applied
 * after the version 40 defaults, like them per block type.
 *
 * A container with the layout Flow is not a flex box, so its Gap did nothing,
 * and since version 14 its blocks had no margin either: a button sat flush
 * against the text above it and against the next button.
 *
 * The gap is written to --container-gap, as for a flex container, so a Gap per
 * screen size works too. A block's margin cannot read its parent's gap from a
 * variable it sets itself, so a flow container directly in another one hands
 * its own gap to its blocks in a second variable.
 */
export const BLOCK_TYPE_DEFAULTS_V43: Record<string, string> = {
  'core/container': `/* Blocks in a flow container keep the tight step of an article apart; a Gap that is chosen, also none, sets it for all of them. */
[data-block="semantic-container"] { --container-gap:initial; --flow-gap:var(--gap_px, var(--container-gap)); }
${FLOW_CONTAINER} > [data-block="semantic-container"] { --flow-gap:inherit; --flow-gap-inner:var(--gap_px, var(--container-gap)); }
${Object.entries({ none: '0px', xs: '.25rem', sm: '.5rem', md: '1rem', lg: '2rem', xl: '3rem' }).map(([step, value]) => `[data-block="semantic-container"][style*="--gap:${step}"] { --container-gap:${value}; }`).join('\n')}
${flowGap('', '--flow-gap')}
${flowGap(`${FLOW_CONTAINER} > `, '--flow-gap-inner')}`,
};
