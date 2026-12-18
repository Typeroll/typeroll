// Style library tools. A site's look is a library of NAMED styles
// (SiteSettings.styles): element roles (body, h1–h6, link) style every
// matching element, and every other style is chosen per block through the
// block's `style_id` field. A style can also style a block PART (a named
// sub-element such as core/rich_heading's links): site-wide through the
// style's `parts`, on one block through its `part_styles` data. Reuse beats
// one-off values.

import { z } from 'zod';
import { ok, withErrorBoundary, versionParam, type ToolDef } from './helpers.js';

function v(version?: string): Record<string, string | undefined> | undefined {
  return version ? { version } : undefined;
}

const COLOR_HELP = 'A palette token (primary, secondary, accent, background, surface, text, text_light), the text colour for a palette background (on_primary, on_secondary, on_accent: the site\'s colors.on_* when set, else black or white, whichever reads better), a hex/rgb/hsl colour, or from render version 23 a colour of the site\'s own palette by its name (colors.blush → "blush"). Prefer tokens so a palette change flows through.';
const length = z.string().describe('CSS length: px, rem, em, %, vw, ch, or clamp()/min()/max()');
const color = z.string().describe(COLOR_HELP);

const propsSchema = z.object({
  font: z.enum(['heading', 'body', 'mono', 'inherit']).optional(),
  size: length.optional(),
  weight: z.number().int().min(100).max(900).optional(),
  line_height: z.string().optional().describe('Unitless number such as "1.5", or a length'),
  letter_spacing: z.string().optional().describe('e.g. "0.08em" or "normal"'),
  transform: z.enum(['none', 'uppercase', 'lowercase', 'capitalize']).optional(),
  italic: z.boolean().optional(),
  color: color.optional(),
  background: color.optional(),
  align: z.enum(['left', 'center', 'right', 'start', 'end', 'justify']).optional(),
  decoration: z.enum(['none', 'underline']).optional(),
  space_before: length.optional(),
  space_after: length.optional(),
  padding: z.string().optional().describe('One to four CSS lengths'),
  max_width: length.optional(),
  radius: length.optional(),
  border: z.object({
    width: length.optional(),
    style: z.enum(['solid', 'dashed', 'dotted', 'none']).optional(),
    color: color.optional(),
    sides: z.enum(['all', 'top', 'right', 'bottom', 'left', 'block', 'inline']).optional(),
  }).optional(),
  opacity: z.number().min(0).max(1).optional().describe('0 (invisible) to 1 (opaque)'),
  shadow: z.enum(['none', 'sm', 'md', 'lg']).optional().describe('Shadow preset; none removes a shadow the block draws'),
  gap: z.string().optional().describe('Space between the children of a flex or grid element: one CSS length, or row and column'),
}).describe('Style properties. Mobile-first: `base` applies everywhere, `at.<breakpoint>` from that width up.');

const atSchema = z.object({
  tablet: propsSchema.optional(),
  laptop: propsSchema.optional(),
  desktop: propsSchema.optional(),
  wide: propsSchema.optional(),
}).describe('Overrides from each site breakpoint upward (tablet, laptop, desktop, wide).');

const styleFields = {
  name: z.string().describe('Author-facing name, in the site\'s language, e.g. "Överrubrik" or "Hero title".'),
  role: z.enum(['body', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'link', 'lead', 'eyebrow', 'small', 'quote', 'button', 'button_secondary', 'section']).optional()
    .describe('Standard role. body/h1–h6/link style every matching element on the site; the others mark the standard style for that purpose. One style per role. From render version 33 the first button and button_secondary styles also style block buttons by default (hero, feature_row and media_card buttons; core/button with variant primary or secondary) where the block has no part style or style_id; core/cta buttons keep their inverted look.'),
  targets: z.array(z.enum(['text', 'heading', 'list', 'button', 'container', 'link', 'image'])).optional()
    .describe('Kinds of element that can select this style: through a block\'s style_id (text = core/prose, heading = core/heading and core/rich_heading, list, button, container = core/section and core/container) and through a block part with that target (link and image exist for parts, e.g. core/rich_heading.link, core/hero.media).'),
  description: z.string().optional().describe('When to use it; shown to editors and agents.'),
  base: propsSchema.optional(),
  at: atSchema.optional(),
  hover: z.object({ color: color.optional(), background: color.optional(), decoration: z.enum(['none', 'underline']).optional() }).optional(),
  visited: z.object({ color: color.optional() }).optional().describe('Link role only: the colour of visited links (:visited). Hover still wins on a visited link.'),
  on_dark: z.object({ background: color.optional(), color: color.optional(), hover_background: color.optional(), hover_color: color.optional() }).optional()
    .describe('Button styles only (targets include button), from render version 37 (Core 0.3.131): the colours on a dark surface. base/hover are the light-surface colours. A button inside a core/section, core/container, core/hero or core/cta whose background colour (or, over an image or video, even overlay) is dark (white text reaches 4.5:1 on it), or whose surface_tone is "dark", uses these; a light section or container inside it uses base/hover again, and a dark one inside that light one uses these again (three levels). Colours left out are derived so text and background reach 4.5:1 and hover visibly changes (a solid button turns light, an outline button gets white text). A pair you set below 4.5:1 is saved and returned in `warnings`. update_style: merges per colour, null removes one, on_dark: null removes all.'),
  css: z.string().optional().describe('Advanced CSS scoped to the style: bare declarations, or rules where `&` is the style selector (e.g. "&::before { content: \'—\' }"). Prefer structured properties.'),
  surface: z.string().optional().describe('Contrast checks only, never rendered: the background the style\'s text sits on when the style sets no background, as a colour token or hex, e.g. "primary" for a light text style used on dark bands. Without it the text is checked on the site background. update_style: null removes it.'),
  parts: z.array(z.string()).optional()
    .describe('Block parts this style applies to SITE-WIDE, on every instance, as "<block type>.<part>" (e.g. "core/rich_heading.link", "core/hero.primary_button"); read_block_type lists a block\'s `parts` with their targets. The style\'s targets must include each part\'s target; a part takes one site-wide style; not for element roles (body, h1–h6, link). Unknown parts are refused with the closest names. Precedence, lowest first: the block\'s own CSS and fields; this site-wide part style, replaced on one block by its `data.part_styles` choice; a style class on the element itself (a heading\'s eyebrow_style_id, a button\'s style_id). Below render version 37 parts of template/page_breadcrumbs, page_author, site_logo and page_featured_image match nothing; they are saved with a `part_style_needs_render_version` warning.'),
};

export const styleTools: ToolDef[] = [
  {
    name: 'list_styles',
    description:
      'List the site\'s named style library: element roles (body, h1–h6, link) that style every matching element, and the styles blocks select with `style_id`. Also returns missing_standard_roles, contrast/library problems and readability warnings (both APCA Lc and WCAG 2 ratio). READ THIS BEFORE STYLING ANY PAGE: reuse an existing style for a recurring look (eyebrows, leads, card titles, buttons, section spacing) instead of per-block values, raw HTML classes or page CSS.',
    inputSchema: { version: versionParam },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.get(siteId, 'styles', v(args.version)))),
  },
  {
    name: 'create_style',
    description:
      'Create a named style. Do this whenever a look could recur — an eyebrow, a lead paragraph, a card title, a quote, a button variant, a section rhythm — then apply it with the block\'s `style_id` field. Only a clearly unique one-off may use block settings instead. Set values for phones in `base` and grow them in `at.tablet`/`at.desktop`. Text contrast against its background is measured with APCA by use, size and weight (body text Lc 75; secondary/small text Lc 60; headings, eyebrows and buttons Lc 60 from 16px at weight 600+, Lc 45 from 24px bold or 36px; smaller or lighter non-body text Lc 75) and with the WCAG 2 ratio. Text that fails both is refused (a style for dark bands: set `surface` to that background, checks only); text below its APCA level that meets WCAG 2 AA (4.5:1, 3:1 for ≥24px or bold ≥18.7px) is saved and returned in `warnings`. Never light grey on white. To restyle a sub-element of a block (rich-heading links, a hero\'s buttons or image), list it in `parts` (site-wide) or choose the style in that block\'s `data.part_styles`.',
    inputSchema: {
      id: z.string().regex(/^[a-z][a-z0-9-]{0,47}$/).describe('Stable slug; the CSS class becomes s-<id>. Cannot change later.'),
      ...styleFields,
      name: styleFields.name,
      version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const { version, ...style } = args;
      return ok(await client.post(siteId, 'styles', { targets: [], base: {}, ...style }, v(version)));
    }),
  },
  {
    name: 'update_style',
    description:
      'Update a style. `base`, `hover`, `visited`, `on_dark` and each breakpoint in `at` merge property by property (pass null to remove one); name, targets, description, css, parts and surface replace (parts: [] removes the style from every part; surface: null removes it). Every page using the style changes at once — tell the user which pages that affects when it matters.',
    inputSchema: {
      style_id: z.string(),
      name: styleFields.name.optional(),
      role: styleFields.role,
      targets: styleFields.targets,
      description: styleFields.description,
      base: z.record(z.string(), z.unknown()).optional().describe('Property patch for base; null removes a property.'),
      at: z.record(z.string(), z.unknown()).optional().describe('Per-breakpoint property patches; null removes a breakpoint or property.'),
      hover: z.record(z.string(), z.unknown()).optional(),
      visited: z.record(z.string(), z.unknown()).optional(),
      on_dark: z.record(z.string(), z.unknown()).nullable().optional().describe('Patch for the dark-surface colours (background, color, hover_background, hover_color); null removes one, or all when on_dark is null. See create_style.'),
      css: z.string().optional(),
      parts: styleFields.parts,
      surface: styleFields.surface.nullable(),
      version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const { version, style_id, ...patch } = args;
      return ok(await client.patch(siteId, `styles/${encodeURIComponent(style_id)}`, patch, v(version)));
    }),
  },
  {
    name: 'delete_style',
    description: 'Delete a style. Blocks that still reference it fall back to their default look; reassign them first.',
    inputSchema: { style_id: z.string(), version: versionParam },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.del(siteId, `styles/${encodeURIComponent(args.style_id)}`, v(args.version)))),
  },
  {
    name: 'apply_standard_styles',
    description:
      'Add the standard styles the site is missing (body, H1–H6, link, lead, eyebrow, small text, quote, primary/secondary button, section), with considered sizes and spacing for phones, tablets and desktops. The natural first step when building a new site, before pages: then adjust them to the brand (fonts, colours, scale) with update_style. New sites already have them. overwrite:true resets the standard roles to the defaults and changes the site\'s look — ask first. A standard style whose palette colour is unreadable on the background is added with the body text colour instead; `adjusted` lists those and `warnings` says what changed, with the measures — tell the user.',
    inputSchema: { overwrite: z.boolean().optional(), version: versionParam },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.post(siteId, 'styles/standard', { overwrite: args.overwrite === true }, v(args.version)))),
  },
];
