import { CARD_PADDING_V36 } from './block-defaults.js';
import { HEADING_WRAP_RENDER_VERSION, KEYBOARD_FOCUS_RING_RENDER_VERSION, PAGE_BLOCK_WIDTH_RENDER_VERSION, SECTION_AFTER_BAND_RENDER_VERSION, SPACING_DEFAULTS_RENDER_VERSION } from './render-version.js';

/** Shared geometry for static output and editor preview. Full-bleed sections
 * own their gutter; semantic sections such as field lists are ordinary content. */
export const CONTENT_WELL_CSS = `
:root {
 --space-1:.25rem; --space-2:.5rem; --space-3:.75rem; --space-4:1rem;
 --space-5:1.5rem; --space-6:2rem; --space-7:2.5rem; --space-8:3rem;
 --space-9:4rem; --space-10:5rem; --space-11:6rem; --space-12:8rem;
 --content-gutter:1.25rem; --section-padding:var(--space-8);
 --block-gap:var(--space-5); --block-gap-tight:var(--space-3); --block-gap-loose:var(--space-6);
 --card-padding:var(--space-4); --grid-gap:var(--space-4);
 --type-h1:1.75rem; --type-h2:1.375rem; --type-h3:1.125rem; --type-h4:1rem; --type-h5:1rem; --type-h6:.875rem;
 --heading-space-before:var(--space-6);--heading-space-after:.65rem;--header-padding:var(--space-4);
 --type-lead:1.0625rem; --body-leading:1.55;
 --breadcrumbs-before:.75rem; --breadcrumbs-after:2rem;
}
@media (min-width:768px) { :root { --content-gutter:1.75rem; --section-padding:var(--space-9); --card-padding:var(--space-5); --grid-gap:var(--space-5); --type-h1:2rem; --type-h2:1.5rem; --type-h3:1.25rem; --type-h4:1.0625rem; --type-lead:1.125rem; } }
@media (min-width:1024px) { :root { --breadcrumbs-before:1rem; --breadcrumbs-after:2.5rem; } }
@media (min-width:1280px) { :root { --section-padding:var(--space-10); --block-gap:var(--space-6); --block-gap-loose:var(--space-7); --type-h1:2.25rem; --type-h4:1.125rem; } }
.page-content { max-width:var(--container-medium); margin:0 auto; padding:var(--spacing-lg) var(--content-gutter); }
.page-content--blocks { max-width:none; padding:0; }
.page-content--blocks > * + * { margin-top:0; }
.page-content--blocks > :not([data-block="section"],[data-block="hero"],[data-block="container"][data-width="full"],[data-block="semantic-container"][data-width="full"],style,script) {
  box-sizing:border-box; max-width:var(--container-medium); margin-inline:auto; padding-inline:var(--content-gutter);
}
.page-content--blocks > :not([data-block="section"],[data-block="hero"],[data-block="container"][data-width="full"],[data-block="semantic-container"][data-width="full"],style,script) + :not([data-block="section"],[data-block="hero"],[data-block="container"][data-width="full"],[data-block="semantic-container"][data-width="full"],style,script) { margin-top:var(--block-gap); }
/* Low-specificity defaults let block settings and site styles win. */
:where(.page-content) { line-height:var(--body-leading); }
:where(.page-content) :is(h1,h2,h3,h4,h5,h6) { font-weight:600; overflow-wrap:anywhere; }
:where(.page-content) h1 { font-size:var(--type-h1); line-height:var(--h1-leading,1.2); font-weight:var(--h1-weight,600); letter-spacing:var(--h1-tracking); text-transform:var(--h1-transform); font-style:var(--h1-style); }
:where(.page-content) h2 { font-size:var(--type-h2); line-height:var(--h2-leading,1.25); font-weight:var(--h2-weight,600); letter-spacing:var(--h2-tracking); text-transform:var(--h2-transform); font-style:var(--h2-style); }
:where(.page-content) h3 { font-size:var(--type-h3); line-height:var(--h3-leading,1.3); font-weight:var(--h3-weight,600); letter-spacing:var(--h3-tracking); text-transform:var(--h3-transform); font-style:var(--h3-style); }
:where(.page-content) h4 { font-size:var(--type-h4); line-height:var(--h4-leading,1.35); font-weight:var(--h4-weight,600); letter-spacing:var(--h4-tracking); text-transform:var(--h4-transform); font-style:var(--h4-style); }
:where(.page-content) h5 { font-size:var(--type-h5); line-height:var(--h5-leading,1.4); font-weight:var(--h5-weight,600); letter-spacing:var(--h5-tracking); text-transform:var(--h5-transform); font-style:var(--h5-style); }
:where(.page-content) h6 { font-size:var(--type-h6); line-height:var(--h6-leading,1.4); font-weight:var(--h6-weight,600); letter-spacing:var(--h6-tracking); text-transform:var(--h6-transform); font-style:var(--h6-style); }
.page-content .block-section-inner { --section-child-gap:var(--content_gap_px,var(--block-gap)); }
.block-section-inner > :not(style,script) ~ :not(style,script) { margin-block-start:var(--section-child-gap,var(--block-gap)); }
.block-section-inner > :first-child { margin-block-start:0; }
.block-section-inner > :last-child { margin-block-end:0; }
.block-section-inner > [data-block="breadcrumbs"] + * { margin-block-start:0; }
/* Flow spacing belongs to the parent; hidden optional blocks render no node. */
[data-block="semantic-container"][data-rhythm="article"] > :not(style,script) ~ :not(style,script) { margin-block-start:var(--block-gap-tight,.75rem); }
[data-block="semantic-container"][data-rhythm="article"] > :is([data-block="heading"],[data-block="rich_heading"]) { margin-block:var(--heading-space-before,2rem) var(--heading-space-after,.65rem); }
[data-block="semantic-container"][data-rhythm="article"] > :is([data-block="heading"],[data-block="rich_heading"]):first-child { margin-block-start:0; }
[data-block="semantic-container"][data-rhythm="article"] > :is([data-block="heading"],[data-block="rich_heading"]) + :not(style,script) { margin-block-start:0; }
[data-block="semantic-container"][data-rhythm="article"] > :last-child { margin-block-end:0; }
`.trim();

/**
 * Render version 14: space before the footer and heading rhythm in block flow.
 * - A page that ends with content outside a section keeps the section padding
 *   before the footer; a last section or hero pads itself.
 * - A Heading block between blocks of running text sits much closer to the
 *   text it introduces than to the text before it, like a heading inside a
 *   Text block.
 */
const FLOW = ':is(.block-section-inner,.page-content--blocks,:is([data-block="container"],[data-block="semantic-container"])[data-rhythm="article"])';
const HEADING_BLOCK = ':is([data-block="heading"],[data-block="rich_heading"])';
// Running text: the blocks a heading can introduce or follow inside an article-like flow.
const TEXT_BLOCK = ':is([data-block="prose"],[data-block="text"],[data-block="list"],[data-block="table"],[data-block="image"],[data-block="video"])';
/** A section without background, surface, shape or background media. */
const PLAIN_SECTION = '[data-block="section"][style*="--block-bg:;"]:not([style*="--surface"],[data-divtop="wave"],[data-divtop="curve"],[data-divtop="tilt"],[data-divbot="wave"],[data-divbot="curve"],[data-divbot="tilt"],[data-bg-media])';
const PLAIN_SECTIONS_COLLAPSE = `.page-content--blocks > ${PLAIN_SECTION} + ${PLAIN_SECTION} { padding-block-start:0; }`;
export const CONTENT_WELL_V14_CSS = `
@media (max-width:639px) { :root { --section-padding:calc(var(--space-xl) * .75); } }
:root { --heading-flow-before:calc(var(--block-gap) * 1.75); --heading-flow-after:min(var(--block-gap), .75rem); --breadcrumbs-after:clamp(1rem, .5rem + 2vw, 2.5rem); }

.block-section-inner { --heading-flow-before:calc(var(--section-child-gap,var(--block-gap)) * 1.75); --heading-flow-after:min(var(--section-child-gap,var(--block-gap)), .75rem); }
.page-content--blocks > :nth-last-child(1 of :not(style,script)):not([data-block="section"],[data-block="hero"],[data-block="container"][data-width="full"],[data-block="semantic-container"][data-width="full"]) { margin-block-end:var(--page-end-space,var(--section-padding)); }
${FLOW} > ${TEXT_BLOCK} + ${HEADING_BLOCK} { margin-block-start:var(--heading-flow-before); }
${FLOW} > ${HEADING_BLOCK} + ${TEXT_BLOCK} { margin-block-start:var(--heading-flow-after); }
/* Two plain sections in a row (no background or shape) are one flow: the second does not repeat the space above it. */
${PLAIN_SECTIONS_COLLAPSE}
/* A block placed directly in the page is its content width plus the page gutter, so its content starts where a section's does. */
.page-content--blocks > :not([data-block="section"],[data-block="hero"],[data-block="container"][data-width="full"],[data-block="semantic-container"][data-width="full"],style,script) { max-width:calc(var(--band-width, var(--content-normal, 65rem)) + 2 * var(--content-gutter)); }
.page-content--blocks > :is([data-block="container"],[data-block="semantic-container"],[data-block="feature_row"],[data-block="cta"])[data-width="narrow"] { --band-width:var(--content-narrow, 42rem); }
.page-content--blocks > :is([data-block="container"],[data-block="semantic-container"],[data-block="feature_row"],[data-block="cta"])[data-width="wide"] { --band-width:var(--content-wide, 80rem); }
`.trim();

/**
 * Render version 23: a container's heading spacing decides the space around
 * its headings. In a container with the article rhythm, heading_before_px and
 * heading_after_px are the visible space before and after a Heading or Rich
 * heading block, whether the container is a flex column or flowing text
 * (semantic). The heading element inside carries the space (its margins read
 * the same values); the block around it adds nothing, and in a flex column
 * the container's gap is taken back. The renderer marks a container that sets
 * a value on phones with data-heading-before / data-heading-after; one that
 * sets it only from a larger breakpoint gets the same rules in its own
 * <style> from that breakpoint (headingSpaceCss). Where no value is set the
 * spacing is as before.
 */
const ARTICLE_CONTAINER = ':is([data-block="container"],[data-block="semantic-container"])[data-rhythm="article"]';
const CONTAINER_GAP = 'var(--gap_px, var(--container-gap,var(--block-gap,1rem)))';

/** The rules that let heading_before_px or heading_after_px decide the space, for containers matching `scope` (an attribute selector). */
export function headingSpaceCss(side: 'before' | 'after', scope: string): string {
  return side === 'before' ? `${ARTICLE_CONTAINER}${scope} > ${HEADING_BLOCK}:not(:first-child) { margin-block-start:0; }
[data-block="container"][data-rhythm="article"]${scope} > ${HEADING_BLOCK}:not(:first-child) { margin-block-start:calc(-1 * ${CONTAINER_GAP}); }`
    : `${ARTICLE_CONTAINER}${scope} > ${HEADING_BLOCK} { margin-block-end:0; }
${ARTICLE_CONTAINER}${scope} > ${HEADING_BLOCK} + :not(style,script) { margin-block-start:0; }
[data-block="container"][data-rhythm="article"]${scope} > ${HEADING_BLOCK} + :not(style,script) { margin-block-start:calc(-1 * ${CONTAINER_GAP}); }`;
}
export const CONTENT_WELL_V23_CSS = `${headingSpaceCss('before', '[data-heading-before]')}\n${headingSpaceCss('after', '[data-heading-after]')}`;

/** Render version from which a container's heading spacing decides the space around its headings. */
export const HEADING_SPACE_RENDER_VERSION = 23;

/**
 * Render version 31: blocks placed directly in the page share the content
 * width of the sections around them.
 * - Such a block keeps the page gutter outside its box, as a block in a
 *   section does. Before, the gutter was the block's own padding, so a block
 *   that paints a box (an Audio card, a bordered Accordion, a card) reached
 *   a gutter's width past the edge of the blocks above and below it, and the
 *   gutter replaced its own padding. Its content width (the band) is
 *   unchanged; a feature row without a background and a search field have no
 *   side padding of their own, as in a section.
 * - Blocks that act as a band of the page, like a section (a call to action,
 *   a feature row with a background, a container or a repeater), keep the
 *   version 30 geometry: their background reaches into the gutter and their
 *   content starts where a section's content does.
 * - Blocks that follow a plain narrow section (no background or shape), up to
 *   the next section or hero, keep that narrow width unless they set a width
 *   of their own. A Page template frames its title in such a section, so a
 *   button or text added after the frame lines up with the title instead of
 *   starting at the wider normal edge.
 */
const PAGE_BLOCK_PADDING = 'box-sizing:border-box; max-width:var(--container-medium); margin-inline:auto; padding-inline:var(--content-gutter);';
const PAGE_BLOCK_BAND_NOTE = '/* A block placed directly in the page is its content width plus the page gutter, so its content starts where a section\'s does. */';
const PAGE_BLOCK_BAND = 'max-width:calc(var(--band-width, var(--content-normal, 65rem)) + 2 * var(--content-gutter));';
const PAGE_BREAK = ':is([data-block="section"],[data-block="hero"],[data-block="container"][data-width="full"],[data-block="semantic-container"][data-width="full"])';
const PLAIN_NARROW_SECTION = '[data-block="section"][data-width="narrow"][style*="--block-bg:;"]:not([style*="--surface"],[style*="--max_width_px"],[data-divtop="wave"],[data-divtop="curve"],[data-divtop="tilt"],[data-divbot="wave"],[data-divbot="curve"],[data-divbot="tilt"],[data-bg-media])';
const PAGE_BAND = ':is([data-block="cta"],[data-block="feature_row"]:not([style$="--bg:"]),[data-block="container"],[data-block="semantic-container"],[data-block="repeater"])';
const CONTENT_WELL_V31_CSS = `
/* A band of the page, like a section, keeps the gutter as its padding: its background reaches into the gutter and its content starts where a section's does. */
.page-content--blocks > ${PAGE_BAND}:not(${PAGE_BREAK}) { padding-inline:var(--content-gutter); ${PAGE_BLOCK_BAND} }
/* As in a section: a feature row without a background and a search field have no side padding of their own. */
.page-content--blocks > [data-block="feature_row"][style$="--bg:"], .page-content--blocks > [data-block="search"] { padding-inline:0; }
/* Blocks after a plain narrow section, up to the next section or hero, keep its width unless they set their own. */
.page-content--blocks > ${PLAIN_NARROW_SECTION} ~ :not(${PAGE_BREAK},[data-width="narrow"],[data-width="wide"],style,script):not(${PLAIN_NARROW_SECTION} ~ ${PAGE_BREAK} ~ *) { --band-width:var(--content-narrow, 42rem); }
`.trim();

function contentWellV31(css: string): string {
  if (!css.includes(PAGE_BLOCK_PADDING) || !css.includes(PAGE_BLOCK_BAND) || !css.includes(PAGE_BLOCK_BAND_NOTE)) throw new Error('contentWellCss: the page block rules to move the gutter from were not found');
  return `${css
    .replace(PAGE_BLOCK_PADDING, 'box-sizing:border-box; max-width:var(--container-medium); margin-inline:auto;')
    .replace(PAGE_BLOCK_BAND, 'max-width:min(var(--band-width, var(--content-normal, 65rem)), 100% - 2 * var(--content-gutter));')
    .replace(PAGE_BLOCK_BAND_NOTE, '/* A block placed directly in the page is its content width with the page gutter outside it, so it starts where a section\'s content does. */')}\n${CONTENT_WELL_V31_CSS}`;
}

/**
 * Render version 33: a plain section that ends with a band of the page (a
 * hero, a call to action, a feature row with a background or a full-width
 * container) and has no vertical padding of its own, the usual frame of a
 * full-bleed hero, does not take the next plain section's top padding away.
 * The band reaches the section's bottom edge, so without its padding the
 * next section's content would touch the band. A section that keeps its
 * own padding below the band still joins the next one into one flow.
 */
const ENDING_BAND = ':nth-last-child(1 of :not(style,script)):is([data-block="hero"],[data-block="cta"],[data-block="feature_row"]:not([style$="--bg:"]),:is([data-block="container"],[data-block="semantic-container"])[data-width="full"])';
const SECTION_AFTER_BAND_COLLAPSE = `.page-content--blocks > ${PLAIN_SECTION}:not([data-pad="none"]:has(> .block-section-inner > ${ENDING_BAND})) + ${PLAIN_SECTION} { padding-block-start:0; }`;

function contentWellV33(css: string): string {
  if (!css.includes(PLAIN_SECTIONS_COLLAPSE)) throw new Error('contentWellCss: the rule that joins plain sections was not found');
  return css.replace(PLAIN_SECTIONS_COLLAPSE, SECTION_AFTER_BAND_COLLAPSE);
}

/**
 * Render version 36:
 * - The shared card padding (--card-padding, used by post cards, testimonials,
 *   pricing plans and audio players) follows the card's own width instead of
 *   the screen: a percentage reads the width of the box the card sits in.
 * - Headings in the page break between words, or inside a word only when it
 *   is wider than its line (overflow-wrap break-word instead of anywhere).
 * - Focus rings show after keyboard input only. The input-modality runtime
 *   marks <html data-tr-input="pointer"> after a tap or click, and
 *   "keyboard" after a key; while it says pointer, a focused element (moved
 *   there by a script, such as a dialog that closes and returns focus) shows
 *   no outline. Text fields keep theirs, and the keyboard ring is unchanged.
 */
const PAGE_HEADING_WRAP = ':where(.page-content) :is(h1,h2,h3,h4,h5,h6) { font-weight:600; overflow-wrap:anywhere; }';
const POINTER_FOCUS = ':focus-visible:not(input,textarea,select,[contenteditable])';
export const POINTER_FOCUS_RING_CSS = `/* After a tap or click, focus that a script moves shows no ring; after a key it does. Text fields keep theirs. */
html[data-tr-input="pointer"] ${POINTER_FOCUS}, html[data-tr-input="pointer"] [data-block]:has(${POINTER_FOCUS}) { outline-color:transparent !important; }`;

function contentWellV36(css: string): string {
  if (!css.includes(PAGE_HEADING_WRAP)) throw new Error('contentWellCss: the page heading rule was not found');
  return `${css.replace(PAGE_HEADING_WRAP, ':where(.page-content) :is(h1,h2,h3,h4,h5,h6) { font-weight:600; overflow-wrap:break-word; }')}
/* A card's padding follows its own width: 12px on a narrow card, at most 24px. */
:root { --card-padding:${CARD_PADDING_V36}; }
${POINTER_FOCUS_RING_CSS}`;
}
if (SPACING_DEFAULTS_RENDER_VERSION !== HEADING_WRAP_RENDER_VERSION || SPACING_DEFAULTS_RENDER_VERSION !== KEYBOARD_FOCUS_RING_RENDER_VERSION) throw new Error('contentWellCss: the version 36 changes share one version');

/** Preserve historical geometry; new versions consume the configurable scales. */
export function contentWellCss(version: number): string {
  if (version >= SPACING_DEFAULTS_RENDER_VERSION) return contentWellV36(contentWellCss(SPACING_DEFAULTS_RENDER_VERSION - 1));
  if (version >= SECTION_AFTER_BAND_RENDER_VERSION) return contentWellV33(contentWellCss(SECTION_AFTER_BAND_RENDER_VERSION - 1));
  if (version >= PAGE_BLOCK_WIDTH_RENDER_VERSION) return contentWellV31(contentWellCss(PAGE_BLOCK_WIDTH_RENDER_VERSION - 1));
  if (version < 10) return CONTENT_WELL_CSS;
  if (version >= HEADING_SPACE_RENDER_VERSION) return `${contentWellCss(HEADING_SPACE_RENDER_VERSION - 1)}\n${CONTENT_WELL_V23_CSS}`;
  if (version >= 14) return `${contentWellCss(13)}\n${CONTENT_WELL_V14_CSS}`;
  const slots: Record<string,string> = {'1':'var(--space-xs)','2':'var(--space-sm)','3':'calc(var(--space-sm) * 1.5)','4':'var(--space-md)','5':'var(--space-lg)','6':'calc(var(--space-md) * 2)','7':'calc(var(--space-md) * 2.5)','8':'var(--space-xl)','9':'calc(var(--space-xl) * 1.33333)','10':'calc(var(--space-xl) * 1.66667)','11':'calc(var(--space-xl) * 2)','12':'calc(var(--space-xl) * 2.66667)'};
  return CONTENT_WELL_CSS.replace(/var\(--space-(\d+)\)/g, (match,step) => slots[step] ?? match)
    .replace(/--type-h([1-6]):[^;]+;/g, (_,level) => `--type-h${level}:var(--type-size-${['3xl','2xl','xl','lg','md','sm'][Number(level)-1]});`)
    .replace(/--section-padding:[^;]+;/g, '--section-padding:var(--space-xl);');
}
