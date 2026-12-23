// `template/*` block family. These blocks read from the dynamic render
// context (page/site/item) rather than authored block-local data. Used
// inside PageTemplates to build a blog-post layout once, then have every
// blog post render with its own title / featured image / date inserted
// automatically.
//
// The blocks here are intentionally thin — they're convenience wrappers
// over the substitution syntax. A template author could equivalently
// write `<core/heading text="{{page.title}}">` directly, but the
// template/* blocks surface in the editor as named entities ("Page
// title") which is much clearer.

import type { BlockType } from './types.js';
import { IMAGELESS_MARKUP_RENDER_VERSION, PAGE_TITLE_STYLE_RENDER_VERSION, READABLE_TEXT_RENDER_VERSION, SITE_LOGO_IMAGE_AND_TEXT_RENDER_VERSION } from './render-version.js';
import { LOGO_ANIMATION_DEFAULT_MS, LOGO_ANIMATION_DURATION_FIELD, LOGO_ANIMATION_FIELD, LOGO_ANIMATION_MAX_FRAMES, LOGO_ANIMATION_MAX_MS, LOGO_ANIMATION_MIN_FRAMES, LOGO_ANIMATION_MIN_MS } from './logo-animation.js';
import { SITE_LOGO_IMAGE_AND_TEXT, SITE_LOGO_TEXT_HIDDEN_BELOW, SITE_LOGO_TEXT_POSITION_CSS, SITE_LOGO_TEXT_POSITIONS } from './site-logo.js';
import { focalPointFields, pixels, typographyFields } from './presentation-fields.js';

const ISO_EPOCH = '1970-01-01T00:00:00Z';

// ─── Page-context blocks ────────────────────────────────────────────────

const PAGE_TITLE_TEMPLATE = `<div data-block="heading" data-level="{{level}}" data-size="{{size}}" data-font-weight="{{font_weight}}" style="--align:{{align}};text-align:var(--align,left);{{#color}}--heading-color:{{color}}{{/color}}">
  <{{=level}} class="block-heading-text">{{page.title}}</{{=level}}>
</div>`;

/**
 * Template blocks render with the markup of the block they stand in for
 * (`data-block="heading"`, `"image"` or `"prose"`), so they share its CSS.
 * From render version 16 each also carries `data-template-block="<type name>"`, so
 * site CSS and the block's own rules can tell it apart.
 */
const pageTitle: BlockType = {
  id: 'template/page_title',
  name: 'page_title',
  label: 'Page title',
  icon: 'heading',
  category: 'layout',
  container: false,
  // Render version 32: a heading style's class goes on the title element, as on core/heading.
  style_element_class: 'block-heading-text',
  schema: [
    { name: 'level', type: 'select', label: 'Level (semantic)',
      options: ['h1', 'h2', 'h3', 'h4'], default: 'h1' },
    { name: 'style_id', type: 'style', label: 'Heading style', style_target: 'heading', editor_group: 'content', min_render_version: PAGE_TITLE_STYLE_RENDER_VERSION },
    { name: 'size', type: 'select', label: 'Visual size',
      options: ['auto', 'theme', 'article', 'sm', 'md', 'lg', 'xl', '2xl', '3xl'], default: 'auto', responsive: true },
    { name: 'align', type: 'select', label: 'Alignment',
      options: ['left', 'center', 'right'], default: 'left', responsive: true },
    ...typographyFields,
    { name: 'color', type: 'color', label: 'Text color' },
    { name: 'font_weight', type: 'select', label: 'Font weight', options: ['400', '500', '600', '700', '800'] },
    { name: 'fallback_text', type: 'text', label: 'Fallback (when no page)', default: 'Page title' },
  ],
  template: PAGE_TITLE_TEMPLATE,
  // Version 16: its own data-template-block name, and the alignment applied by the
  // heading CSS from --align instead of an inline text-align.
  render_versions: [{
    from: 16,
    template: PAGE_TITLE_TEMPLATE
      .replace('<div data-block="heading" ', '<div data-block="heading" data-template-block="page_title" ')
      .replace('text-align:var(--align,left);', ''),
  }],
  origin: 'core',
  created_at: ISO_EPOCH,
};

// The renderer fills the alt text, the image attributes (sizes, style, loading)
// and the optional mobile <picture> around the image; with none of the newer
// settings in use the markup is the same as before they existed.
const FEATURED_IMAGE_TEMPLATE = `<figure data-block="image" data-w="{{width}}" data-fit="{{fit}}" data-aspect="{{aspect_ratio}}">
  {{{featured_picture_open}}}<img src="{{selected_page_image}}" alt="{{selected_page_image_alt}}"{{{featured_image_attrs}}} decoding="async" />{{{featured_picture_close}}}
</figure>`;
/** CSS values of the aspect ratios, for an aspect ratio set per screen width. */
export const FEATURED_IMAGE_ASPECTS: Record<string, string> = { auto: 'auto', '16:9': '16/9', '4:3': '4/3', '1:1': '1', '3:1': '3/1', '21:9': '21/9' };
const FEATURED_IMAGE_STYLES = `[data-block="image"] img { display:block; width:100%; height:auto; object-fit:contain; }
[data-block="image"][data-fit="cover"] img { object-fit:cover; }
[data-block="image"][data-aspect="16:9"] img { aspect-ratio:16/9; }
[data-block="image"][data-aspect="4:3"] img { aspect-ratio:4/3; }
[data-block="image"][data-aspect="1:1"] img { aspect-ratio:1; }
[data-block="image"][data-aspect="3:1"] img { aspect-ratio:3/1; }
`;

const pageFeaturedImage: BlockType = {
  id: 'template/page_featured_image',
  name: 'page_featured_image',
  label: 'Page featured image',
  icon: 'image',
  category: 'media',
  container: false,
  parts: [
    { name: 'image', label: 'Image', selector: 'img', target: 'image', min_render_version: 16 },
  ],
  schema: [
    { name: 'fit', type: 'select', label: 'Image fit', options: ['contain', 'cover'], default: 'contain' },
    { name: 'field', type: 'text', label: 'Image field', default: 'og_image' },
    // The page field with the image's alt text. Unset: the page title, and from
    // render version 21 the `<field>_alt` page field when it has a value.
    { name: 'alt_field', type: 'text', label: 'Alt text field' },
    { name: 'width', type: 'select', label: 'Width',
      options: ['narrow', 'normal', 'wide', 'full'], default: 'wide' },
    // A ratio per screen width, and 21:9, are set on the image itself, at any
    // render version; the other single ratios keep the block's CSS rules.
    { name: 'aspect_ratio', type: 'select', label: 'Aspect ratio',
      options: ['auto', '16:9', '4:3', '1:1', '3:1', '21:9'], default: 'auto', responsive: true,
      responsive_css: Object.fromEntries(Object.entries(FEATURED_IMAGE_ASPECTS).map(([key, value]) => [key, `--featured-aspect:${value};`])) },
    // Caps the image's height (it keeps the full width and is cropped or fitted per `fit`).
    // Set on the image itself (no block CSS reads it), so it adds no rule to existing pages.
    { name: 'max_height_px', type: 'number', label: 'Maximum height (px)', min: 80, max: 2400, responsive: true },
    // `auto`: lazy in the markup; the published build loads the page's first image
    // eagerly with high priority. `eager` always does, `lazy` never.
    { name: 'loading', type: 'select', label: 'Loading', options: ['auto', 'eager', 'lazy'],
      option_labels: ['Automatic', 'Immediately, high priority', 'When scrolled near'], default: 'auto' },
    // A different page image below a screen width, like core/image's mobile image.
    { name: 'mobile_field', type: 'text', label: 'Mobile image field (optional)' },
    { name: 'mobile_src_below', type: 'select', label: 'Use mobile image below', options: ['640', 'tablet', 'laptop', 'desktop', 'wide'], option_labels: ['640 px', 'Tablet width', 'Laptop width', 'Desktop width', 'Wide width'], default: '640' },
    { name: 'mobile_src_below_px', type: 'number', label: 'Use mobile image below (px, overrides the width above)', min: 320, max: 2560 },
    // Render version 16, like core/image.
    { name: 'align', type: 'select', label: 'Image alignment', options: ['left', 'center', 'right'], default: 'center', min_render_version: 16 },
    { name: 'radius', type: 'select', label: 'Corner radius', options: ['none', 'md', 'lg', 'xl'], default: 'none', min_render_version: 16 },
    ...focalPointFields.map(field => ({ ...field, min_render_version: 16 })),
  ],
  template: FEATURED_IMAGE_TEMPLATE,
  styles: FEATURED_IMAGE_STYLES,
  // Version 16: its rules reach only the featured image (they used to style
  // every Image block on the page), it keeps its width setting whether or not
  // the page has an Image block, and it takes an alignment, a corner radius
  // and a focal point.
  render_versions: [{
    from: 16,
    template: FEATURED_IMAGE_TEMPLATE.replace('<figure data-block="image" ', '<figure data-block="image" data-template-block="page_featured_image" '),
    styles: `${FEATURED_IMAGE_STYLES.replaceAll('[data-block="image"]', '[data-template-block="page_featured_image"]')}
[data-template-block="page_featured_image"] { margin:0 auto; width:100%; max-width:64rem; }
[data-template-block="page_featured_image"][data-w="narrow"] { max-width:32rem; }
[data-template-block="page_featured_image"][data-w="normal"] { max-width:48rem; }
[data-template-block="page_featured_image"][data-w="full"] { max-width:none; }
[data-template-block="page_featured_image"][data-align="left"] { margin-inline-start:0; }
[data-template-block="page_featured_image"][data-align="right"] { margin-inline-end:0; }
[data-template-block="page_featured_image"] img { object-position:calc(var(--focal_x, 50) * 1%) calc(var(--focal_y, 50) * 1%); }
[data-template-block="page_featured_image"][data-radius="md"] img { border-radius:.5rem; }
[data-template-block="page_featured_image"][data-radius="lg"] img { border-radius:1.25rem; }
[data-template-block="page_featured_image"][data-radius="xl"] img { border-radius:1.75rem; }`,
  }],
  origin: 'core',
  created_at: ISO_EPOCH,
};

/**
 * Version 16 markup of the page excerpt and site tagline: prose markup, whose
 * CSS reads the size, alignment and colour (core/prose ships with them from
 * render version 16), with its own data-template-block name.
 */
function templateTextV16(name: string, value: string): string {
  return `<p data-block="prose" data-template-block="${name}" data-w="{{max_width}}" data-text-align="{{text_align}}"{{#color}} data-color{{/color}} style="--text_align:{{text_align}}{{#color}};--prose-color:{{color}}{{/color}}">${value}</p>`;
}

const pageExcerpt: BlockType = {
  id: 'template/page_excerpt',
  name: 'page_excerpt',
  label: 'Page excerpt',
  icon: 'text',
  category: 'content',
  container: false,
  schema: [
    { name: 'max_width', type: 'select', label: 'Max width', options: ['narrow', 'normal', 'wide'], default: 'normal' },
    // Render version 16, like core/prose (whose CSS the block uses).
    { ...pixels('font_size_px', 'Text size (px)', 12, 160), min_render_version: 16 },
    { name: 'text_align', type: 'select', label: 'Text alignment', options: ['inherit', 'start', 'center', 'end', 'justify'], default: 'inherit', responsive: true, min_render_version: 16 },
    { name: 'color', type: 'color', label: 'Text color', min_render_version: 16 },
  ],
  template: `<p data-block="prose" data-w="{{max_width}}">{{page.excerpt}}</p>`,
  render_versions: [{ from: 16, template: templateTextV16('page_excerpt', '{{page.excerpt}}') }],
  origin: 'core',
  created_at: ISO_EPOCH,
};

const pageDate: BlockType = {
  id: 'template/page_date',
  name: 'page_date',
  label: 'Page date',
  icon: 'calendar',
  category: 'content',
  container: false,
  schema: [
    // The date is the block root: a text style (size, colour, opacity) styles it.
    { name: 'style_id', type: 'style', label: 'Date style', style_target: 'text', editor_group: 'content' },
    { name: 'field', type: 'select', label: 'Field',
      options: ['date_published', 'date_updated', 'created_at'], default: 'date_published' },
    { name: 'format', type: 'text', label: 'Format', default: 'MMM D, YYYY' },
  ],
  template: `<time data-block="page-date" datetime="{{selected_page_date}}">{{selected_page_date}}</time>`,
  // From version 14 the date reads in the page language and the chosen format.
  // From version 29 it takes the full text colour: faded to .7, text that
  // just meets 4.5:1 (#767676 on white) fell to 2.6:1.
  render_versions: [
    { from: 14, template: `<time data-block="page-date" datetime="{{selected_page_date}}">{{selected_page_date_text}}</time>` },
    { from: READABLE_TEXT_RENDER_VERSION, styles: '[data-block="page-date"] { font-size: 0.875rem; }' },
  ],
  styles: `
[data-block="page-date"] { font-size: 0.875rem; opacity: 0.7; }
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

const pageAuthor: BlockType = {
  id: 'template/page_author',
  name: 'page_author',
  label: 'Page author',
  icon: 'user',
  category: 'content',
  container: false,
  parts: [
    { name: 'avatar', label: 'Avatar', selector: '.block-author-avatar', target: 'image' },
    { name: 'prefix', label: 'Prefix', selector: '.block-author-prefix', target: 'text' },
    { name: 'name', label: 'Author name', selector: '.block-author-name', target: 'text' },
  ],
  schema: [
    // Styles the block root: text size and the space between avatar, prefix and name.
    { name: 'style_id', type: 'style', label: 'Author style', style_target: 'container', editor_group: 'content' },
    { name: 'show_avatar', type: 'boolean', label: 'Show avatar', default: true },
    { name: 'prefix', type: 'text', label: 'Prefix', default: 'By' },
  ],
  template: `<div data-block="page-author">
  <img src="{{page.author.avatar}}" alt="" class="block-author-avatar" />
  <span class="block-author-prefix">{{prefix}}</span>
  <span class="block-author-name">{{page.author.name}}</span>
</div>`,
  styles: `
[data-block="page-author"] { display: inline-flex; gap: 0.5rem; align-items: center; font-size: 0.875rem; }
[data-block="page-author"] .block-author-avatar { width: 2rem; height: 2rem; border-radius: 50%; object-fit: cover; }
[data-block="page-author"] .block-author-avatar[src=""] { display: none; }
[data-block="page-author"] .block-author-prefix:empty { display: none; }
`.trim(),
  // Render version 44: an author without an avatar has no <img> for it (it was `<img src="">`).
  render_versions: [{ from: IMAGELESS_MARKUP_RENDER_VERSION, template: `<div data-block="page-author">
  {{#page.author.avatar}}<img src="{{page.author.avatar}}" alt="" class="block-author-avatar" />{{/page.author.avatar}}
  <span class="block-author-prefix">{{prefix}}</span>
  <span class="block-author-name">{{page.author.name}}</span>
</div>` }],
  origin: 'core',
  created_at: ISO_EPOCH,
};

const pageBreadcrumbs: BlockType = {
  id: 'template/page_breadcrumbs',
  name: 'page_breadcrumbs',
  label: 'Breadcrumbs',
  icon: 'chevron-right',
  category: 'content',
  container: false,
  // The separator is each item's ::after: an item style sets it with
  // `&:not(:last-child)::after` in its advanced CSS.
  parts: [
    { name: 'item', label: 'Items', selector: 'ol > li', target: 'text' },
    { name: 'link', label: 'Links', selector: 'ol > li > a', target: 'link', color: 'primary' },
    { name: 'current', label: 'Current page', selector: 'ol > li > [aria-current="page"]', target: 'text' },
  ],
  schema: [
    // Styles the block root: text size, colour and the bottom divider.
    { name: 'style_id', type: 'style', label: 'Breadcrumbs style', style_target: 'container', editor_group: 'content' },
    pixels('padding_before_px', 'Space above (px)', 0, 160),
    pixels('padding_after_px', 'Space below (px)', 0, 160),
    { name: 'divider', type: 'boolean', label: 'Bottom divider', default: false },
    { name: 'separator', type: 'select', label: 'Separator', options: ['chevron', 'slash', 'arrow'], default: 'chevron' },
    { name: 'home_label', type: 'text', label: 'Home label', default: 'Home', ui_text: 'home' },
    { name: 'aria_label', type: 'text', label: 'Accessible navigation label', default: 'Breadcrumb' },
  ],
  template: `<nav data-block="breadcrumbs" data-divider="{{divider}}" data-sep="{{separator}}" aria-label="{{aria_label}}">{{{breadcrumbs_html}}}</nav>`,
  styles: `
[data-block="breadcrumbs"] { padding-block:var(--padding_before_px, var(--breadcrumbs-before, .75rem)) var(--padding_after_px, var(--breadcrumbs-after, 2rem)); width: 100%; min-width: 0; font-size: 0.875rem; color: var(--color-text-light, currentColor); }
[data-block="breadcrumbs"][data-divider="true"] { border-bottom:1px solid color-mix(in srgb, currentColor 18%, transparent); }
[data-block="breadcrumbs"] ol { list-style: none; padding: 0; margin: 0; display: block; }
[data-block="breadcrumbs"] li { display:inline; min-width: 0; overflow-wrap: anywhere; }
[data-block="breadcrumbs"] li:not(:last-child)::after { content: " › "; margin-inline: 0.35rem; opacity: 0.55; speak: never; }
[data-block="breadcrumbs"][data-sep="slash"] li:not(:last-child)::after { content: " / "; }
[data-block="breadcrumbs"][data-sep="arrow"] li:not(:last-child)::after { content: " → "; }
[data-block="breadcrumbs"] a { color: var(--color-primary, currentColor); text-underline-offset: 0.15em; }
[data-block="breadcrumbs"] a:focus-visible { outline: 2px solid var(--color-primary, currentColor); outline-offset: 3px; border-radius: 0.125rem; }
[data-block="breadcrumbs"] [aria-current="page"] { color: var(--color-text, currentColor); font-weight: 600; }
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

// ─── Site-context blocks ────────────────────────────────────────────────

const siteLogo: BlockType = {
  id: 'template/site_logo',
  name: 'site_logo',
  label: 'Site logo',
  icon: 'image-square',
  category: 'media',
  container: false,
  parts: [
    { name: 'logo', label: 'Logo image', selector: 'img', target: 'image' },
  ],
  schema: [
    // The root is the home link; without a logo image it shows the site name.
    { name: 'style_id', type: 'style', label: 'Logo link style', style_target: 'link', editor_group: 'content' },
    // Render version 37: image_and_text shows the image and the text in one home link (site-logo.ts).
    { name: 'mode', type: 'select', label: 'Logo mode', options: ['image', 'text', SITE_LOGO_IMAGE_AND_TEXT], option_labels: ['Image', 'Text', 'Image and text'], default: 'image',
      help: 'Image and text (render version 37) shows the image with the text beside or below it in one link to the home page; the text names the link, so the image has no alt text of its own.' },
    { name: 'text', type: 'text', label: 'Wordmark (defaults to site name)' },
    { name: 'image', type: 'image', label: 'Image override for this background' },
    pixels('height_px', 'Height (px)', 16, 240),
    { name: 'height', type: 'select', label: 'Height', options: ['sm', 'md', 'lg'], default: 'md' },
    { name: 'link_to_home', type: 'boolean', label: 'Link to home', default: true },
    // Any render version: without a file the block renders as before (logo-animation.ts).
    { name: LOGO_ANIMATION_FIELD, type: 'file', media: 'image', label: 'Animation on hover (SVG)', editor_group: 'appearance',
      help: `Plays when a visitor points at the logo, and back again after. Phones show the first frame. The SVG needs ${LOGO_ANIMATION_MIN_FRAMES} to ${LOGO_ANIMATION_MAX_FRAMES} frames: groups directly under the root with an id that starts with "frame".` },
    { name: LOGO_ANIMATION_DURATION_FIELD, type: 'number', label: 'Animation time (ms)', min: LOGO_ANIMATION_MIN_MS, max: LOGO_ANIMATION_MAX_MS, placeholder: String(LOGO_ANIMATION_DEFAULT_MS), editor_group: 'appearance',
      help: `From the first frame to the last. Empty: ${LOGO_ANIMATION_DEFAULT_MS} ms.` },
    // The image and text mode only; the other modes render none of these.
    { name: 'text_style_id', type: 'style', label: 'Text style', style_target: 'text', editor_group: 'appearance', min_render_version: SITE_LOGO_IMAGE_AND_TEXT_RENDER_VERSION,
      help: 'Image and text mode: the style of the text. Its sizes per screen width apply. Without one the text takes the logo link\'s look.' },
    { name: 'text_position', type: 'select', label: 'Text position', options: [...SITE_LOGO_TEXT_POSITIONS], option_labels: ['Beside the image (after it)', 'Below the image'], default: 'end',
      responsive: true, responsive_css: SITE_LOGO_TEXT_POSITION_CSS, editor_group: 'appearance', min_render_version: SITE_LOGO_IMAGE_AND_TEXT_RENDER_VERSION,
      help: 'Image and text mode: where the text sits. Can differ per screen width.' },
    { ...pixels('text_gap_px', 'Space between image and text (px)', 0, 96), editor_group: 'appearance', min_render_version: SITE_LOGO_IMAGE_AND_TEXT_RENDER_VERSION,
      help: 'Image and text mode. Empty: 8 px. Can differ per screen width.' },
    { name: 'text_hidden_below', type: 'select', label: 'Hide the text below', options: [...SITE_LOGO_TEXT_HIDDEN_BELOW],
      option_labels: ['Never', 'Tablet width (phones show the image only)', 'Laptop width', 'Desktop width', 'Wide width'], default: 'never',
      editor_group: 'appearance', min_render_version: SITE_LOGO_IMAGE_AND_TEXT_RENDER_VERSION,
      help: 'Image and text mode: below this width only the image shows. Screen readers still read the text as the link\'s name.' },
  ],
  template: `<a data-block="site-logo" data-size="{{height}}" href="{{site_logo_href}}">{{{site_logo_html}}}</a>`,
  styles: `
[data-block="site-logo"] { display:inline-flex;align-items:center;min-width:0;max-width:100%;font-weight:600;overflow-wrap:anywhere;text-decoration:none;color:inherit; }
[data-block="site-logo"]:focus-visible { outline:2px solid currentColor;outline-offset:3px; }
[data-block="site-logo"][data-size="sm"] img { height: 1.5rem; }
[data-block="site-logo"][data-size="md"] img { height: 2.5rem; }
[data-block="site-logo"][data-size="lg"] img { height: 4rem; }
[data-block="site-logo"][style*="--height_px:"] img { height:var(--height_px, 40px); }
[data-block="site-logo"] img { width:auto; max-width:100%; object-fit:contain; margin:0; border-radius:0; }
[data-block="site-logo"] img[src=""] { display: none; }
`.trim(),
  // Version 16: the small height is 2rem instead of 1.5rem. At 1.5rem (24px) a
  // logo with a wordmark or tagline, as in the starter footer, could not be read.
  render_versions: [{ from: 16, styles: '' }],
  origin: 'core',
  created_at: ISO_EPOCH,
};

siteLogo.render_versions![0]!.styles = siteLogo.styles!.replace('[data-block="site-logo"][data-size="sm"] img { height: 1.5rem; }', '[data-block="site-logo"][data-size="sm"] img { height: 2rem; }');
if (siteLogo.render_versions![0]!.styles === siteLogo.styles) throw new Error('site_logo styles changed; update the version 16 small height');

const siteTitle: BlockType = {
  id: 'template/site_title',
  name: 'site_title',
  label: 'Site title',
  icon: 'type',
  category: 'content',
  container: false,
  schema: [
    { name: 'level', type: 'select', label: 'Level', options: ['h1', 'h2', 'h3', 'span'], option_labels: ['Heading 1', 'Heading 2', 'Heading 3', 'Plain text (not a heading)'], default: 'h1' },
    { name: 'size', type: 'select', label: 'Visual size',
      options: ['sm', 'md', 'lg', 'xl', '2xl'], default: 'lg', responsive: true },
    // Render version 16. The default keeps the alignment of the text around it.
    { name: 'align', type: 'select', label: 'Alignment', options: ['match-parent', 'left', 'center', 'right'], option_labels: ['Inherit from container', 'Left', 'Center', 'Right'], default: 'match-parent', min_render_version: 16 },
    { name: 'link_to_home', type: 'boolean', label: 'Link to home', default: false, min_render_version: 16 },
  ],
  template: `<div data-block="heading" data-size="{{size}}"><{{=level}} class="block-heading-text">{{site.name}}</{{=level}}></div>`,
  // Version 16: its own data-template-block name, an alignment and a link to the
  // home page (of the page's language section; "/" without one).
  render_versions: [{
    from: 16,
    template: `<div data-block="heading" data-template-block="site_title" data-size="{{size}}"><{{=level}} class="block-heading-text">{{#link_to_home}}<a class="block-site-title-link" href="{{site_title_href}}{{^site_title_href}}/{{/site_title_href}}">{{site.name}}</a>{{/link_to_home}}{{^link_to_home}}{{site.name}}{{/link_to_home}}</{{=level}}></div>`,
    styles: `[data-template-block="site_title"][data-align="left"] { text-align:left; }
[data-template-block="site_title"][data-align="center"] { text-align:center; }
[data-template-block="site_title"][data-align="right"] { text-align:right; }
[data-template-block="site_title"] .block-site-title-link { color:inherit; text-decoration:inherit; }
[data-template-block="site_title"] .block-site-title-link:focus-visible { outline:2px solid currentColor; outline-offset:3px; }`,
  }],
  origin: 'core',
  created_at: ISO_EPOCH,
};

const siteTagline: BlockType = {
  id: 'template/site_tagline',
  name: 'site_tagline',
  label: 'Site tagline',
  icon: 'quote',
  category: 'content',
  container: false,
  schema: [
    { name: 'max_width', type: 'select', label: 'Max width', options: ['narrow', 'normal', 'wide'], default: 'normal' },
    // Render version 16, like core/prose (whose CSS the block uses).
    { ...pixels('font_size_px', 'Text size (px)', 12, 160), min_render_version: 16 },
    { name: 'text_align', type: 'select', label: 'Text alignment', options: ['inherit', 'start', 'center', 'end', 'justify'], default: 'inherit', responsive: true, min_render_version: 16 },
    { name: 'color', type: 'color', label: 'Text color', min_render_version: 16 },
  ],
  template: `<p data-block="prose" data-w="{{max_width}}">{{site.tagline}}</p>`,
  render_versions: [{ from: 16, template: templateTextV16('site_tagline', '{{site.tagline}}') }],
  origin: 'core',
  created_at: ISO_EPOCH,
};

// ─── Conditional container ──────────────────────────────────────────────

const showIf: BlockType = {
  id: 'template/show_if',
  name: 'show_if',
  label: 'Show if…',
  icon: 'eye',
  category: 'layout',
  container: 'conditional',
  schema: [
    { name: 'condition', type: 'text', label: 'Condition',
      placeholder: 'page.featured_image (truthy) | page.status === "published"' },
  ],
  origin: 'core',
  created_at: ISO_EPOCH,
};

const PAGE_NAVIGATION_TEMPLATE = `<nav data-block="page_navigation" aria-label="{{aria_label}}"><a class="page-navigation-previous" data-empty="{{previous_empty}}" rel="prev" href="{{previous_url}}"><small>{{previous_label}}</small><span>{{previous_title}}</span></a><a class="page-navigation-next" data-empty="{{next_empty}}" rel="next" href="{{next_url}}"><small>{{next_label}}</small><span>{{next_title}}</span></a></nav>`;

const pageNavigation: BlockType = {
  id: 'template/page_navigation',
  name: 'page_navigation',
  label: 'Previous / next page',
  icon: 'arrow-left-right',
  category: 'content',
  container: false,
  parts: [
    { name: 'previous_link', label: 'Previous link', selector: '> .page-navigation-previous', target: 'button' },
    { name: 'next_link', label: 'Next link', selector: '> .page-navigation-next', target: 'button' },
    { name: 'label', label: 'Previous and Next labels', selector: '> a > small', target: 'text' },
    { name: 'title', label: 'Page titles', selector: '> a > span', target: 'text' },
  ],
  schema: [
    // Styles the block root: the space between the two links.
    { name: 'style_id', type: 'style', label: 'Navigation style', style_target: 'container', editor_group: 'content' },
    { name: 'previous_label', type: 'text', label: 'Previous label', default: 'Previous', ui_text: 'previous' },
    { name: 'next_label', type: 'text', label: 'Next label', default: 'Next', ui_text: 'next' },
    { name: 'aria_label', type: 'text', label: 'Accessible navigation label', default: 'Item navigation' },
    { name: 'previous_url_field', type: 'text', label: 'Previous URL field (optional)' },
    { name: 'previous_title_field', type: 'text', label: 'Previous title field (optional)' },
    { name: 'next_url_field', type: 'text', label: 'Next URL field (optional)' },
    { name: 'next_title_field', type: 'text', label: 'Next title field (optional)' },
  ],
  template: PAGE_NAVIGATION_TEMPLATE,
  // Version 16: the labels and titles have classes site CSS can select.
  render_versions: [{
    from: 16,
    template: PAGE_NAVIGATION_TEMPLATE.replaceAll('<small>', '<small class="page-navigation-label">').replaceAll('<span>', '<span class="page-navigation-title">'),
  }],
  styles: `
[data-block="page_navigation"] { display: flex; justify-content: space-between; align-items: stretch; gap: 1rem; margin-block: 2rem; }
[data-block="page_navigation"] a { display: flex; flex: 1 1 0; min-width: 0; flex-direction: column; padding: 0.85rem 1rem; border: 1px solid color-mix(in srgb, currentColor 16%, transparent); border-radius: 0.5rem; overflow-wrap: anywhere; text-decoration: none; }
[data-block="page_navigation"] a[data-empty="true"] { display: none; }
[data-block="page_navigation"] .page-navigation-next { margin-left: auto; text-align: right; }
[data-block="page_navigation"] a:focus-visible { outline: 2px solid var(--color-primary, currentColor); outline-offset: 3px; }
@media (max-width: 540px) { [data-block="page_navigation"] { flex-direction: column; } [data-block="page_navigation"] .page-navigation-next { margin-left: 0; } }
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

export const TEMPLATE_BLOCK_TYPES: readonly BlockType[] = [
  // Page-context
  pageTitle,
  pageFeaturedImage,
  pageExcerpt,
  pageDate,
  pageAuthor,
  pageBreadcrumbs,
  // Site-context
  siteLogo,
  siteTitle,
  siteTagline,
  // Conditional
  showIf,
  // Item-context (for collection-item templates)
  pageNavigation,
] as const;
