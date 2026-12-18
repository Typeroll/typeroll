/**
 * Render version 37: a Site logo (`template/site_logo`) can show its image and
 * a text in one link to the home page, `mode: "image_and_text"`, such as a
 * club crest with the club's name beside it.
 *
 * Before, a site put two Site logo blocks in a container: two home links in a
 * row, and screen readers heard the name twice (the image's alt text and the
 * text). In this mode the image has empty alt text and the text names the
 * link. The text can sit beside the image (after it in the reading direction)
 * or below it, per breakpoint, with its own text style and gap, and can be
 * hidden below a breakpoint. Hidden text stays in the link for screen readers
 * (visually hidden, never display:none), so the link keeps its name.
 *
 * Opt-in: the mode's CSS ships only with a page that shows such a logo, and
 * its fields render nothing in the Image and Text modes, so every other logo
 * renders byte for byte as before. Below render version 37 the mode renders as
 * the Image mode did (the image with the text as its alt text); writes warn
 * (`site_logo_mode_unavailable`).
 */
import { mapMediaBreakpoints } from './render-v16.js';
import { defaultBreakpointWidths, type BreakpointWidths } from './breakpoints.js';
import { SITE_LOGO_IMAGE_AND_TEXT_RENDER_VERSION, resolveRenderVersion } from './render-version.js';
import { STYLE_ID_PATTERN, styleClassName } from './site-styles.js';
import type { Block } from './types.js';
import type { BlockTreeWarning } from './block-tree-warnings.js';

export const SITE_LOGO_TYPE_ID = 'template/site_logo';

/** The Site logo mode that shows the image and the text in one link. */
export const SITE_LOGO_IMAGE_AND_TEXT = 'image_and_text';

/** Fields only the image_and_text mode reads; the other modes render none of them. */
export const SITE_LOGO_TEXT_FIELDS = ['text_style_id', 'text_position', 'text_gap_px', 'text_hidden_below'] as const;

/** Where the text sits: after the image in the reading direction, or below it. */
export const SITE_LOGO_TEXT_POSITIONS = ['end', 'below'] as const;

/** Breakpoints below whose width the text can be hidden ("never": always shown). */
export const SITE_LOGO_TEXT_HIDDEN_BELOW = ['never', 'tablet', 'laptop', 'desktop', 'wide'] as const;

/** Declarations per text position, also emitted per breakpoint (`responsive_css`). */
export const SITE_LOGO_TEXT_POSITION_CSS: Record<string, string> = {
  end: 'flex-direction:row;text-align:start;',
  below: 'flex-direction:column;text-align:center;',
};

/** Whether a Site logo's data asks for the image and text mode, at a render version that renders it. */
export function siteLogoShowsImageAndText(data: Record<string, unknown> | undefined, renderVersion: unknown): boolean {
  return data?.mode === SITE_LOGO_IMAGE_AND_TEXT && resolveRenderVersion(renderVersion) >= SITE_LOGO_IMAGE_AND_TEXT_RENDER_VERSION;
}

/**
 * The block a Site logo renders from: without the image and text mode its
 * text fields are left out, so a value stored for them (or a per-breakpoint
 * value) adds no variable, attribute or responsive rule to the other modes.
 */
export function siteLogoRenderBlock(block: Block, renderVersion: unknown): Block {
  if (siteLogoShowsImageAndText(block.data, renderVersion)) return block;
  const data = block.data ?? {};
  if (!SITE_LOGO_TEXT_FIELDS.some(name => Object.hasOwn(data, name))) return block;
  const kept = { ...data };
  for (const name of SITE_LOGO_TEXT_FIELDS) delete kept[name];
  return { ...block, data: kept };
}

/**
 * The link's content in the image and text mode: the image with empty alt
 * text (the text names the link) and the text, or the text alone when there
 * is no image. `imageAttributes` are the image's extra attributes (its
 * displayed height and logo variants), written as in the Image mode.
 */
export function siteLogoImageAndTextHtml(input: { image: string; text: string; textStyleId: unknown; imageAttributes: string }, escape: (value: string) => string): string {
  const styleId = typeof input.textStyleId === 'string' && STYLE_ID_PATTERN.test(input.textStyleId) ? ` ${styleClassName(input.textStyleId)}` : '';
  const text = `<span class="block-site-logo-text${styleId}">${escape(input.text)}</span>`;
  return input.image ? `<img src="${escape(input.image)}" alt=""${input.imageAttributes} />${text}` : text;
}

/** The root attributes of a Site logo in the image and text mode; none in the other modes. */
export function siteLogoAttributes(data: Record<string, unknown>, hasImage: boolean, renderVersion: unknown): Record<string, string> {
  if (!siteLogoShowsImageAndText(data, renderVersion)) return {};
  // Without an image there is nothing to place the text against, and hiding
  // it would leave the link empty on small screens.
  if (!hasImage) return { 'data-mode': SITE_LOGO_IMAGE_AND_TEXT };
  const position = SITE_LOGO_TEXT_POSITIONS.includes(data.text_position as never) ? String(data.text_position) : 'end';
  const hiddenBelow = SITE_LOGO_TEXT_HIDDEN_BELOW.includes(data.text_hidden_below as never) ? String(data.text_hidden_below) : 'never';
  return {
    'data-mode': SITE_LOGO_IMAGE_AND_TEXT,
    'data-text-position': position,
    ...(hiddenBelow !== 'never' ? { 'data-text-hidden-below': hiddenBelow } : {}),
  };
}

// Visually hidden, not display:none: the text still names the link for
// screen readers, and the image keeps its empty alt text.
const VISUALLY_HIDDEN = 'position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0;';
const HIDDEN_BELOW_RULES = (['tablet', 'laptop', 'desktop', 'wide'] as const).map(bp =>
  `@media (max-width: ${defaultBreakpointWidths[bp] - 1}px) { [data-block="site-logo"][data-mode="image_and_text"][data-text-hidden-below="${bp}"] .block-site-logo-text { ${VISUALLY_HIDDEN} } }`).join('\n');

/**
 * Platform CSS of the image and text mode, added to a page only when it shows
 * such a logo. Media queries use the default widths; collectBlockAssets maps
 * them to the site's (siteLogoImageAndTextCss).
 */
export const SITE_LOGO_IMAGE_AND_TEXT_CSS = `[data-block="site-logo"][data-mode="image_and_text"] { --text_gap_px:initial; gap:var(--text_gap_px, 0.5rem); }
[data-block="site-logo"][data-mode="image_and_text"][data-text-position="below"] { ${SITE_LOGO_TEXT_POSITION_CSS.below} }
[data-block="site-logo"] .block-site-logo-text { min-width:0; }
${HIDDEN_BELOW_RULES}`;

/** The mode's CSS with its media queries at the site's breakpoint widths. */
export function siteLogoImageAndTextCss(widths?: BreakpointWidths): string {
  return mapMediaBreakpoints(SITE_LOGO_IMAGE_AND_TEXT_CSS, widths);
}

/** True when a block tree (children and slots included) has a Site logo in the image and text mode. */
export function usesSiteLogoImageAndText(blocks: readonly Block[], renderVersion: unknown): boolean {
  if (resolveRenderVersion(renderVersion) < SITE_LOGO_IMAGE_AND_TEXT_RENDER_VERSION) return false;
  return blocks.some(block => (block.type === SITE_LOGO_TYPE_ID && siteLogoShowsImageAndText(block.data, renderVersion))
    || usesSiteLogoImageAndText(block.children ?? [], renderVersion)
    || (block.slots ?? []).some(slot => usesSiteLogoImageAndText(slot, renderVersion)));
}

// ─── Write-time warnings ─────────────────────────────────────────────────

function modeWarning(blockId: string | undefined, path: string, renderVersion: number): BlockTreeWarning {
  return {
    code: 'site_logo_mode_unavailable',
    ...(blockId ? { block_id: blockId } : {}),
    block_type: SITE_LOGO_TYPE_ID,
    path,
    field: 'mode',
    message: `Logo mode "image_and_text" needs render version ${SITE_LOGO_IMAGE_AND_TEXT_RENDER_VERSION}; this site renders with version ${renderVersion}, `
      + 'where the logo shows the image alone, with the text as its alt text, and text_style_id, text_position, text_gap_px and text_hidden_below have no effect. '
      + `Upgrade the site's render version (tr-upgrade-rendering), or use mode "image".`,
  };
}

/**
 * `site_logo_mode_unavailable` warnings for Site logos in the image and text
 * mode in a block tree (children and slots included) on a site below render
 * version 37. `root` is the tree's path in the write, e.g. `blocks`.
 */
export function siteLogoTreeWarnings(value: unknown, renderVersion: unknown, root = 'blocks'): BlockTreeWarning[] {
  const version = resolveRenderVersion(renderVersion);
  if (version >= SITE_LOGO_IMAGE_AND_TEXT_RENDER_VERSION) return [];
  const warnings: BlockTreeWarning[] = [];
  const visit = (node: unknown, path: string) => {
    if (!Array.isArray(node)) return;
    node.forEach((block, index) => {
      if (!block || typeof block !== 'object' || Array.isArray(block)) return;
      const b = block as { id?: unknown; type?: unknown; data?: { mode?: unknown }; children?: unknown; slots?: unknown };
      const at = `${path}[${index}]`;
      if (b.type === SITE_LOGO_TYPE_ID && b.data?.mode === SITE_LOGO_IMAGE_AND_TEXT) warnings.push(modeWarning(typeof b.id === 'string' && b.id ? b.id : undefined, `${at}.data.mode`, version));
      visit(b.children, `${at}.children`);
      if (Array.isArray(b.slots)) b.slots.forEach((slot, s) => visit(slot, `${at}.slots[${s}]`));
    });
  };
  visit(value, root);
  return warnings;
}

/** The single-block form, for add_block / update_block writes. */
export function siteLogoBlockWarnings(block: { id?: string; type?: string; data?: Record<string, unknown> }, renderVersion: unknown, path = 'block'): BlockTreeWarning[] {
  const version = resolveRenderVersion(renderVersion);
  return block.type === SITE_LOGO_TYPE_ID && block.data?.mode === SITE_LOGO_IMAGE_AND_TEXT && version < SITE_LOGO_IMAGE_AND_TEXT_RENDER_VERSION
    ? [modeWarning(block.id, `${path}.data.mode`, version)] : [];
}
