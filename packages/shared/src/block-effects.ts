// Shared presentation effects from render version 14: entrance motion,
// background media behind sections, containers and calls to action, the
// gallery lightbox and the logo marquee.
//
// Each effect is a field on the block types that offer it. The renderer marks
// the block's root element (data-motion, data-bg-media, data-lightbox,
// data-layout="marquee"); one small runtime per effect enhances the marked
// elements. Content is complete and visible without script: the runtimes only
// hide something they are about to reveal, and only when the visitor allows
// motion. A site that sets `motion: "reduced"` renders no motion at all.
//
// Hooks for a site's own CSS and scripts (documented in the block reference):
// - custom properties: --motion-duration, --motion-easing, --motion-distance,
//   --motion-scale, --motion-stagger, --bg-overlay, --bg-overlay-color,
//   --marquee-duration, --marquee-gap;
// - attributes: [data-motion-in] once an element has entered,
//   motion "custom" for an animation written entirely in site CSS;
// - events: `typeroll:motion-in` (bubbles) on each element that enters.

import type { Block, BlockType, FieldDefinition } from './types.js';
import { heroVideoFile, mediaAddress, videoFileAddress, videoSource, videoSoundControlsHtml, videoSources, PAUSE_ICON, PLAY_ICON, SOUND_OFF_ICON, SOUND_ON_ICON } from './block-media.js';
import { uiLabel } from './ui-text.js';
import { ACCESSIBLE_MOTION_RENDER_VERSION, BACKGROUND_VIDEO_PAUSE_OPTIONAL_RENDER_VERSION, BACKGROUND_VIDEO_SOUND_RENDER_VERSION, HOVER_ZOOM_RENDER_VERSION, LATEST_RENDER_VERSION, READABLE_TEXT_RENDER_VERSION, fieldDefaultAt } from './render-version.js';

const escapeAttr = (value: unknown) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

/** A later version's text from an earlier one; throws when the earlier text no longer has `from`. */
function swap(source: string, from: string, to: string): string {
  if (!source.includes(from)) throw new Error(`block effects: versioned source changed (${from.slice(0, 60)})`);
  return source.replace(from, to);
}

export const MOTION_OPTIONS = ['none', 'fade', 'rise', 'scale', 'custom'] as const;
export type MotionOption = typeof MOTION_OPTIONS[number];

export const motionField: FieldDefinition = {
  name: 'motion',
  type: 'select',
  label: 'Entrance animation',
  options: [...MOTION_OPTIONS],
  option_labels: ['None', 'Fade in', 'Rise', 'Scale up', 'Custom (site CSS)'],
  default: 'none',
  min_render_version: 14,
  editor_group: 'appearance',
  help: 'Plays once when the block scrolls into view. Containers, grids and lists bring in their blocks one after another. Visitors who prefer reduced motion, and sites with reduced motion, see no animation. "Custom" only marks the moment with [data-motion-in] for an animation in your own CSS.',
};

/** Block types whose image can zoom on hover (render version 25). */
export const HOVER_ZOOM_TYPES: ReadonlySet<string> = new Set(['core/container', 'core/image', 'core/post_card']);

/** Block types whose items take settings from item_overrides. */
const LIST_TYPES: ReadonlySet<string> = new Set(['core/repeater', 'core/page_list']);

export const hoverZoomField: FieldDefinition = {
  name: 'hover_zoom',
  type: 'number',
  label: 'Zoom image on hover (%)',
  min: 0,
  max: 50,
  default: 0,
  min_render_version: HOVER_ZOOM_RENDER_VERSION,
  editor_group: 'appearance',
  help: 'How much the image grows inside its frame when a visitor points at the block or reaches it with the keyboard, for example 15. The frame and the text stay still. 0 turns it off. Visitors who prefer reduced motion, and sites with reduced motion, see no zoom.',
};

/**
 * The pause button switch for a background video. It has no stored default:
 * the default depends on the site's render version (versioned_default), so a
 * site that upgrades gets the new default unless it chose one.
 */
export function backgroundVideoPauseField(minRenderVersion: number): FieldDefinition {
  return {
    name: 'background_video_pause', type: 'boolean', label: 'Pause button on the video', min_render_version: minRenderVersion, editor_group: 'appearance',
    versioned_default: { render_version: BACKGROUND_VIDEO_PAUSE_OPTIONAL_RENDER_VERSION, before: true, from: false },
    help: 'Shows a button that pauses and plays the video. Off by default from render version 27, on before it. A decorative, silent loop needs none: it never plays for visitors who prefer reduced motion. Turn the button on when the video carries content or runs longer than a few seconds.',
  };
}

/**
 * Whether a background video has a pause button: background_video_pause when
 * it is true or false, else the default for the render version (on below 27,
 * off from it).
 */
export function backgroundVideoPauseButton(data: Record<string, unknown>, renderVersion: number): boolean {
  const value = data.background_video_pause;
  return typeof value === 'boolean' ? value : fieldDefaultAt(backgroundVideoPauseField(14), renderVersion) === true;
}

/**
 * Sound for a background video (render version 27): off by default, so the
 * video stays muted and has no sound controls. On, it still starts muted,
 * because browsers block autoplay with sound.
 */
export const backgroundVideoSoundFields: readonly FieldDefinition[] = [
  { name: 'background_video_sound', type: 'boolean', label: 'Sound', default: false, min_render_version: BACKGROUND_VIDEO_SOUND_RENDER_VERSION, editor_group: 'appearance',
    help: 'Lets visitors hear the video\'s own sound, with a mute button and a volume slider beside the pause button. Off, the video is always silent and has no sound controls. The video still starts muted: browsers do not let a page play sound on its own.' },
  { name: 'background_video_start_muted', type: 'boolean', label: 'Start with the sound off', default: true, min_render_version: BACKGROUND_VIDEO_SOUND_RENDER_VERSION, editor_group: 'appearance',
    help: 'Applies when Sound is on. Turned off, the sound comes on at the visitor\'s first click, tap or key press on the page, since browsers allow sound only after the visitor has interacted with it. Visitors can always mute it again.' },
];

/** Whether a background video has sound controls: from render version 27, when background_video_sound is true. */
export function backgroundVideoSound(data: Record<string, unknown>, renderVersion: number): boolean {
  return renderVersion >= BACKGROUND_VIDEO_SOUND_RENDER_VERSION && data.background_video_sound === true;
}

/** Fields for media behind a block; `withImage` adds the image itself (the section has none yet). */
export function backgroundMediaFields(withImage: boolean): FieldDefinition[] {
  return [
    ...(withImage ? [
      { name: 'background_image', type: 'image', label: 'Background image', min_render_version: 14, editor_group: 'appearance' } as FieldDefinition,
      ...(['x', 'y'] as const).map((axis): FieldDefinition => ({
        name: `background_focal_${axis}`, label: `Background focal ${axis === 'x' ? 'horizontal' : 'vertical'} position (%)`,
        type: 'number', min: 0, max: 100, default: 50, min_render_version: 14, editor_group: 'appearance',
      })),
    ] : []),
    { name: 'background_video', type: 'url', label: 'Background video (MP4 or WebM file)', min_render_version: 14, editor_group: 'appearance', media: 'video',
      help: 'A muted, looping video file behind the content. It starts when the block is in view, pauses out of view and never plays for visitors who prefer reduced motion. It has a pause button when "Pause button on the video" is on, and plays without sound unless "Sound" is on. YouTube and Vimeo addresses are not used as backgrounds.' },
    { name: 'background_video_sources', type: 'array', label: 'Background video sizes and formats', min_render_version: 14, editor_group: 'appearance',
      help: 'The same loop in several widths and formats (MP4, WebM); the smallest that fills the block is played. Advanced Design fills this in.',
      fields: [{ name: 'src', type: 'url', label: 'File', media: 'video' }, { name: 'width', type: 'number', label: 'Width (px)', min: 1, max: 7680 }, { name: 'type', type: 'select', label: 'Format', options: ['video/mp4', 'video/webm'], option_labels: ['MP4', 'WebM'] }] },
    { name: 'background_overlay', type: 'number', label: 'Background darkening (0-100)', min: 0, max: 100, default: 40, min_render_version: 14, editor_group: 'appearance',
      help: 'Darkens a background image or video so white text stays readable. 0 turns it off; then set a text color that suits the image.' },
    { name: 'background_video_phones', type: 'select', label: 'Background video on phones', options: ['poster', 'play'], option_labels: ['Show the image only', 'Play the video'], default: 'poster', min_render_version: 14, editor_group: 'appearance' },
    backgroundVideoPauseField(14),
    ...backgroundVideoSoundFields,
  ];
}

/** Where text sits over media, as CSS for each of the nine places. */
const TEXT_PLACES = ['top-start', 'top-center', 'top-end', 'center-start', 'center', 'center-end', 'bottom-start', 'bottom-center', 'bottom-end'] as const;
const PLACE_LABELS = ['Top left', 'Top center', 'Top right', 'Middle left', 'Middle', 'Middle right', 'Bottom left', 'Bottom center', 'Bottom right'];
/** Render version from which a section's minimum height can differ per screen size. */
export const SECTION_MIN_HEIGHT_RESPONSIVE_RENDER_VERSION = 23;
const SECTION_MIN_HEIGHTS: Readonly<Record<string, string>> = { sm: '24rem', md: '36rem', lg: '48rem', screen: 'calc(100svh - var(--tr-header-height, 0px))' };
/**
 * A section's minimum height above phones (render version 23), as the
 * data-min-h rules below give it on phones: the height, and the column that
 * places the text in it.
 */
const SECTION_MIN_HEIGHT_CSS: Readonly<Record<string, string>> = {
  auto: 'min-block-size:auto;',
  ...Object.fromEntries(Object.entries(SECTION_MIN_HEIGHTS).map(([size, height]) => [size, `min-block-size:${height};display:flex;flex-direction:column;justify-content:var(--text-y, flex-start);`])),
};

function placeCss(place: string): string {
  const [y, x] = place === 'center' ? ['center', 'center'] : place.split('-') as [string, string];
  const justify = { top: 'flex-start', center: 'center', bottom: 'flex-end' }[y]!;
  const margins = { start: 'var(--tr-edge) auto', center: 'auto', end: 'auto var(--tr-edge)' }[x]!;
  const spot = { start: '20%', center: '50%', end: '80%' }[x]!;
  const spotY = { top: '20%', center: '50%', bottom: '80%' }[y]!;
  return `--text-y:${justify};--text-margins:${margins};--spot-x:${spot};--spot-y:${spotY};--text-align:${x === 'center' ? 'center' : x};`;
}

export const OVERLAY_STYLES = ['solid', 'gradient', 'spot'] as const;
export const TEXT_PANELS = ['none', 'solid', 'dark_translucent', 'light_translucent', 'dark_glass', 'light_glass', 'band'] as const;
export const TEXT_PANEL_SHAPES = ['rounded', 'square', 'pill', 'blob', 'slant', 'custom'] as const;

/**
 * Readable text over an image or video: how the media darkens (evenly, from
 * one side or behind the text), a plate behind the text and its shape, and
 * for a section where the text sits, per screen size.
 */
export function textOverMediaFields(withPlacement: boolean): FieldDefinition[] {
  const v14 = { min_render_version: 14, editor_group: 'appearance' } as const;
  const fields: FieldDefinition[] = [
    { name: 'overlay_style', type: 'select', label: 'Darkening', options: [...OVERLAY_STYLES], option_labels: ['Even', 'From one side', 'Behind the text'], default: 'solid', ...v14,
      help: 'Even darkens the whole image; from one side fades from the chosen side; behind the text darkens a soft spot where the text is.' },
    { name: 'overlay_side', type: 'select', label: 'Darkest side', options: ['bottom', 'top', 'start', 'end'], option_labels: ['Bottom', 'Top', 'Left', 'Right'], default: 'bottom', ...v14 },
    { name: 'overlay_color', type: 'color', label: 'Darkening color', ...v14 },
    { name: 'text_panel', type: 'select', label: 'Plate behind the text', options: [...TEXT_PANELS],
      option_labels: ['None', 'Solid (page colors)', 'Dark, see-through', 'Light, see-through', 'Dark glass (blurs the image)', 'Light glass (blurs the image)', 'Full-width band'], default: 'none', ...v14 },
    { name: 'text_panel_shape', type: 'select', label: 'Plate shape', options: [...TEXT_PANEL_SHAPES],
      option_labels: ['Rounded', 'Square', 'Pill', 'Organic', 'Slanted edge', 'Custom (--panel-clip and --panel-radius in site CSS)'], default: 'rounded', ...v14 },
    ...(withPlacement ? [
      { name: 'text_position', type: 'select', label: 'Text position', options: [...TEXT_PLACES], option_labels: PLACE_LABELS, default: 'top-center', responsive: true,
        responsive_css: Object.fromEntries(TEXT_PLACES.map(place => [place, placeCss(place)])), ...v14,
        help: 'Where the text sits over the background, for each screen size. Give the section a height so there is room to move it.' } as FieldDefinition,
      { name: 'min_height', type: 'select', label: 'Minimum height', options: ['auto', 'sm', 'md', 'lg', 'screen'], option_labels: ['Content', 'Small', 'Medium', 'Large', 'Full screen'], default: 'auto', ...v14,
        responsive: true, responsive_from: SECTION_MIN_HEIGHT_RESPONSIVE_RENDER_VERSION, responsive_css: SECTION_MIN_HEIGHT_CSS,
        help: 'From render version 23 it can differ per screen size, for example full screen on desktop and content height on phones.' } as FieldDefinition,
    ] : []),
  ];
  return fields;
}

/** Block types with text over media, and whether the text can be placed. */
const TEXT_OVER_MEDIA_TYPES: Readonly<Record<string, boolean>> = { 'core/section': true, 'core/hero': false, 'core/cta': false };
/** Block types that take only the darkening over their media: a container holds any blocks, so it gets no text plate. */
const OVERLAY_ONLY_TYPES: ReadonlySet<string> = new Set(['core/container']);

/** Block types that take the entrance animation field. */
export const MOTION_BLOCK_TYPES: ReadonlySet<string> = new Set([
  'core/section', 'core/container', 'core/grid', 'core/columns', 'core/repeater',
  'core/gallery', 'core/logo_cloud', 'core/feature_grid', 'core/testimonials', 'core/team_grid', 'core/pricing_table',
  'core/hero', 'core/cta', 'core/feature_row', 'core/media_card', 'core/image', 'core/heading', 'core/video',
  'core/stats', 'core/timeline', 'core/before_after', 'core/audio',
]);

/** The element that moves when it is not the block itself. */
const MOTION_TARGETS: Readonly<Record<string, string>> = {
  'core/hero': '.block-hero-inner',
  'core/cta': '.block-cta-inner',
};

/** Block types with media behind them, and whether the field set adds the image. */
const BACKGROUND_MEDIA_TYPES: Readonly<Record<string, boolean>> = { 'core/section': true, 'core/container': false, 'core/cta': false };

/** Registry pass: the effect fields for the types that offer them. */
export function withPresentationEffectFields(block: BlockType): BlockType {
  const extra: FieldDefinition[] = [];
  const has = (name: string) => block.schema.some(field => field.name === name);
  if (block.id in BACKGROUND_MEDIA_TYPES) {
    for (const field of backgroundMediaFields(BACKGROUND_MEDIA_TYPES[block.id]!)) if (!has(field.name)) extra.push(field);
  }
  if (block.id in TEXT_OVER_MEDIA_TYPES) {
    for (const field of textOverMediaFields(TEXT_OVER_MEDIA_TYPES[block.id]!)) if (!has(field.name)) extra.push(field);
  }
  if (OVERLAY_ONLY_TYPES.has(block.id)) {
    for (const field of textOverMediaFields(false).filter(field => field.name.startsWith('overlay_'))) if (!has(field.name)) extra.push(field);
  }
  if (MOTION_BLOCK_TYPES.has(block.id) && !has('motion')) extra.push(motionField);
  if (HOVER_ZOOM_TYPES.has(block.id) && !has('hover_zoom')) extra.push(hoverZoomField);
  // The hero's own background video (video_url) plays from render version 7.
  if (block.id === 'core/hero') {
    if (!has('background_video_pause')) extra.push(backgroundVideoPauseField(7));
    for (const field of backgroundVideoSoundFields) if (!has(field.name)) extra.push(field);
  }
  return extra.length ? { ...block, schema: [...block.schema, ...extra] } : block;
}

export interface EffectContext {
  renderVersion: number;
  /** The site's `motion` setting. */
  siteMotion?: unknown;
  language?: unknown;
}

const MOTION_VALUES = new Set<string>(MOTION_OPTIONS.filter(value => value !== 'none'));

/** Root attributes for a block's entrance animation, or none. */
export function motionAttributes(blockType: BlockType, data: Record<string, unknown>, context: EffectContext): Record<string, string> {
  if (context.renderVersion < 14 || context.siteMotion === 'reduced' || !blockType.schema.some(field => field.name === 'motion')) return {};
  const motion = String(data.motion ?? '');
  if (!MOTION_VALUES.has(motion)) return {};
  const attrs: Record<string, string> = { 'data-motion': motion };
  if (blockType.container) attrs['data-motion-children'] = '';
  const target = MOTION_TARGETS[blockType.id];
  if (target) attrs['data-motion-target'] = target;
  return attrs;
}

/** The scale a block's hover_zoom asks for, or 0 when it has none. */
function hoverZoomScale(value: unknown): number {
  const percent = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(percent) || percent <= 0) return 0;
  return Math.round((1 + Math.min(percent, 50) / 100) * 1000) / 1000;
}

/**
 * Root attributes and the inline scale for an image that zooms on hover
 * (render version 25). A container zooms only its background image.
 */
export function hoverZoom(blockType: BlockType, data: Record<string, unknown>, context: EffectContext): { attrs: Record<string, string>; style: string } {
  const none = { attrs: {}, style: '' };
  if (context.renderVersion < HOVER_ZOOM_RENDER_VERSION || context.siteMotion === 'reduced' || !HOVER_ZOOM_TYPES.has(blockType.id)) return none;
  const scale = hoverZoomScale(data.hover_zoom);
  if (!scale) return none;
  if (blockType.id === 'core/container' && !mediaAddress(data.background_image)) return none;
  return { attrs: { 'data-hover-zoom': '' }, style: `--hover-zoom:${scale}` };
}

/**
 * Media behind a section, container or call to action: root attributes and
 * the markup that goes first inside the root element.
 */
export function backgroundMedia(blockType: BlockType, data: Record<string, unknown>, context: EffectContext): { attrs: Record<string, string>; html: string } {
  const none = { attrs: {}, html: '' };
  if (context.renderVersion < 14 || !(blockType.id in BACKGROUND_MEDIA_TYPES)) return none;
  const ownImage = BACKGROUND_MEDIA_TYPES[blockType.id] ? mediaAddress(data.background_image) : '';
  // Container and CTA paint their own background image; it is the video's poster.
  const paintedImage = blockType.id === 'core/container' || (blockType.id === 'core/cta' && data.image_position === 'background') ? mediaAddress(data.background_image) : '';
  const reduced = context.siteMotion === 'reduced';
  const sources = reduced ? [] : videoSources(data.background_video_sources);
  const video = reduced ? '' : videoFileAddress(data.background_video) || sources.at(-1)?.src || '';
  if (!ownImage && !video) return none;
  const overlayRaw = Number(data.background_overlay ?? 40);
  const overlay = Number.isFinite(overlayRaw) ? Math.min(100, Math.max(0, overlayRaw)) : 40;
  const poster = ownImage || paintedImage;
  const phones = data.background_video_phones === 'play' ? 'play' : 'poster';
  const attrs: Record<string, string> = { 'data-bg-media': video ? 'video' : 'image' };
  if (String(data.text_color ?? '').trim() || overlay === 0) attrs['data-bg-own-fg'] = '';
  const layers = [
    ownImage ? `<img src="${escapeAttr(ownImage)}" alt="" loading="lazy" decoding="async" />` : '',
    video ? `<video data-src="${escapeAttr(video)}"${sources.length ? ` data-sources="${escapeAttr(JSON.stringify(sources))}"` : ''}${poster ? ` poster="${escapeAttr(poster)}"` : ''} data-phones="${phones}" muted loop playsinline preload="none"></video>` : '',
  ].join('');
  const toggle = video && backgroundVideoPauseButton(data, context.renderVersion)
    ? `<button type="button" class="tr-bg-media-toggle" data-label-pause="${escapeAttr(uiLabel(context.language, 'pause_animation'))}" data-label-play="${escapeAttr(uiLabel(context.language, 'play_animation'))}" aria-label="${escapeAttr(uiLabel(context.language, 'pause_animation'))}" hidden>${PAUSE_ICON}</button>`
    : '';
  const sound = video && backgroundVideoSound(data, context.renderVersion) ? videoSoundControlsHtml(context.language, data.background_video_start_muted !== false) : '';
  const focal = (axis: 'x' | 'y') => {
    const value = Number(data[`background_focal_${axis}`]);
    return Number.isFinite(value) && value >= 0 && value <= 100 && value !== 50 ? `;--focal_${axis}:${value}` : '';
  };
  return { attrs, html: `<div class="tr-bg-media" aria-hidden="true" style="--bg-overlay:${overlay / 100}${focal('x')}${focal('y')}">${layers}</div>${toggle}${sound}` };
}

/**
 * Root attributes and inline custom properties for text over media. Absent
 * fields render nothing, so a block that uses none of them is unchanged.
 */
export function textOverMedia(blockType: BlockType, data: Record<string, unknown>, context: EffectContext, authored: Record<string, unknown> = {}): { attrs: Record<string, string>; style: string } {
  const none = { attrs: {}, style: '' };
  const overlayOnly = OVERLAY_ONLY_TYPES.has(blockType.id);
  if (context.renderVersion < 14 || !(blockType.id in TEXT_OVER_MEDIA_TYPES || overlayOnly)) return none;
  const attrs: Record<string, string> = {};
  const style: string[] = [];
  const overlay = String(data.overlay_style ?? 'solid');
  if (overlay === 'gradient' || overlay === 'spot') {
    attrs['data-overlay'] = overlay;
    if (overlay === 'gradient') attrs['data-overlay-side'] = ['top', 'start', 'end'].includes(String(data.overlay_side)) ? String(data.overlay_side) : 'bottom';
  }
  const color = String(data.overlay_color ?? '').trim();
  if (color && /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%/]+\)|hsla?\([\d\s.,%/deg]+\)|[a-z]+)$/i.test(color)) style.push(`--bg-overlay-color:${color}`);
  const panel = String(data.text_panel ?? 'none');
  if (!overlayOnly && (TEXT_PANELS as readonly string[]).includes(panel) && panel !== 'none') {
    attrs['data-panel'] = panel;
    const shape = String(data.text_panel_shape ?? 'rounded');
    attrs['data-panel-shape'] = (TEXT_PANEL_SHAPES as readonly string[]).includes(shape) ? shape : 'rounded';
  }
  if (TEXT_OVER_MEDIA_TYPES[blockType.id]) {
    const place = String(data.text_position ?? 'top-center');
    const varies = authored.text_position !== null && typeof authored.text_position === 'object';
    if ((TEXT_PLACES as readonly string[]).includes(place) && (place !== 'top-center' || varies)) {
      attrs['data-text-place'] = '';
      style.push(placeCss(place).replace(/;$/, ''));
    }
    const height = String(data.min_height ?? 'auto');
    if (['sm', 'md', 'lg', 'screen'].includes(height)) attrs['data-min-h'] = height;
  }
  if (blockType.id === 'core/hero' && attrs['data-overlay'] === 'spot') {
    // The hero places its text with its own fields; the spot follows them.
    const x = { start: '25%', center: '50%', end: '75%' }[String(data.text_align ?? 'start')] ?? '25%';
    const y = { start: '25%', center: '50%', end: '75%' }[String(data.text_vertical ?? 'center')] ?? '50%';
    style.push(`--spot-x:${x};--spot-y:${y}`);
  }
  return { attrs, style: style.join(';') };
}

/** Insert markup right after the opening tag of the first element. */
export function insertAfterFirstTag(html: string, inner: string): string {
  if (!inner) return html;
  return html.replace(/^(\s*<[a-zA-Z][\w-]*(?:[^>"']|"[^"]*"|'[^']*')*?>)/, (open) => `${open}${inner}`);
}

/** Root attributes for a gallery that opens its images larger. */
export function lightboxAttributes(language: unknown): Record<string, string> {
  return {
    'data-lightbox': '',
    'data-label-enlarge': uiLabel(language, 'enlarge_image'),
    'data-label-close': uiLabel(language, 'close'),
    'data-label-previous': uiLabel(language, 'previous'),
    'data-label-next': uiLabel(language, 'next'),
  };
}

const boundValue = (value: unknown) => typeof value === 'string' && /\{\{[^}]+\}\}/.test(value);

/** Which shared effects a block tree uses at a render version, so only their CSS and runtimes ship. */
export function usedEffects(blocks: readonly Block[], renderVersion: number = LATEST_RENDER_VERSION): { motion: boolean; backgroundVideo: boolean; backgroundVideoPause: boolean; videoSound: boolean; backgroundMedia: boolean; lightbox: boolean; marquee: boolean; textOverMedia: boolean; hoverZoom: boolean; decorativeVideo: boolean } {
  const used = { motion: false, backgroundVideo: false, backgroundVideoPause: false, videoSound: false, backgroundMedia: false, lightbox: false, marquee: false, textOverMedia: false, hoverZoom: false, decorativeVideo: false };
  const visit = (list: readonly Block[] | undefined) => {
    for (const block of list ?? []) {
      const data = block.data ?? {};
      if (MOTION_BLOCK_TYPES.has(block.type) && MOTION_VALUES.has(String(data.motion ?? ''))) used.motion = true;
      if (block.type in BACKGROUND_MEDIA_TYPES) {
        if (videoFileAddress(data.background_video) || videoSources(data.background_video_sources).length) {
          used.backgroundVideo = true;
          used.backgroundMedia = true;
          if (backgroundVideoPauseButton(data, renderVersion)) used.backgroundVideoPause = true;
          if (backgroundVideoSound(data, renderVersion)) used.videoSound = true;
        }
        // A template can bind the picture to a page field ({{page.hero_image}}); it is known only per page, so its styles ship.
        if (BACKGROUND_MEDIA_TYPES[block.type] && (mediaAddress(data.background_image) || boundValue(data.background_image))) used.backgroundMedia = true;
      }
      if (block.type === 'core/hero' && heroVideoFile(data.video_url) && backgroundVideoSound(data, renderVersion)) used.videoSound = true;
      // A hero's video, and a video file that autoplays and loops without controls: decorative motion.
      if (block.type === 'core/hero' && heroVideoFile(data.video_url)) used.decorativeVideo = true;
      if (block.type === 'core/video' && videoSource(data, renderVersion) === 'url' && data.autoplay === true && data.loop === true && data.controls === false
        && (mediaAddress(data.video_url) || videoSources(data.sources).length)) used.decorativeVideo = true;
      if (OVERLAY_ONLY_TYPES.has(block.type) && (['gradient', 'spot'].includes(String(data.overlay_style)) || data.overlay_color)) used.textOverMedia = true;
      if (block.type in TEXT_OVER_MEDIA_TYPES && (['gradient', 'spot'].includes(String(data.overlay_style)) || (data.text_panel && data.text_panel !== 'none') || data.overlay_color || (TEXT_OVER_MEDIA_TYPES[block.type] && ((data.text_position && data.text_position !== 'top-center') || (data.min_height && data.min_height !== 'auto'))))) used.textOverMedia = true;
      if (block.type === 'core/gallery' && data.lightbox !== false) used.lightbox = true;
      if (HOVER_ZOOM_TYPES.has(block.type) && hoverZoomScale(data.hover_zoom)) used.hoverZoom = true;
      // A list's cards take their settings from its item overrides.
      if (LIST_TYPES.has(block.type) && hoverZoomScale((data.item_overrides as Record<string, unknown> | undefined)?.hover_zoom)) used.hoverZoom = true;
      if (block.type === 'core/logo_cloud' && data.layout === 'marquee') used.marquee = true;
      visit(block.children);
      for (const slot of block.slots ?? []) visit(slot);
    }
  };
  visit(blocks);
  return used;
}

export const MOTION_CSS = `
:where(:root) { --motion-duration:.6s; --motion-easing:cubic-bezier(.2,.65,.25,1); --motion-distance:1.5rem; --motion-scale:.94; --motion-stagger:90ms; }
/* Only the runtime hides an element, and only until it enters. Print and no-script show everything. */
@media screen {
  html[data-tr-motion] [data-motion-item]:not([data-motion-item="custom"]):not([data-motion-in]) { opacity:0; }
  html[data-tr-motion] [data-motion-item="rise"]:not([data-motion-in]) { translate:0 var(--motion-distance); }
  html[data-tr-motion] [data-motion-item="scale"]:not([data-motion-in]) { scale:var(--motion-scale); }
  html[data-tr-motion] [data-motion-in="run"]:not([data-motion-item="custom"]) {
    transition:opacity var(--motion-duration) var(--motion-easing), translate var(--motion-duration) var(--motion-easing), scale var(--motion-duration) var(--motion-easing);
    transition-delay:calc(var(--motion-index, 0) * var(--motion-stagger));
  }
  ${Array.from({ length: 8 }, (_, i) => `[data-motion-index="${i + 1}"] { --motion-index:${i + 1}; }`).join(' ')}
}`.trim();

/*
 * Hover zoom (render version 25). A container paints its background on a
 * layer behind its content (::before) and clips it, so only the image grows;
 * an image and a post card grow the picture inside their own frame. The
 * `scale` property leaves the image's own transform (its focal offset) alone.
 */
export const HOVER_ZOOM_CSS = `
:where([data-block="container"][data-hover-zoom]) { position:relative; }
[data-block="container"][data-hover-zoom] { isolation:isolate; overflow:clip; background-image:none; }
[data-block="container"][data-hover-zoom]::before { content:""; position:absolute; inset:0; z-index:-1; pointer-events:none; border-radius:inherit; background-image:var(--surface-gradient,var(--bg-image,none)); background-size:var(--background_fit,cover); background-position:calc(var(--focal_x,50) * 1%) calc(var(--focal_y,50) * 1%); }
[data-block="post_card"][data-hover-zoom] .block-postcard-media { overflow:hidden; }
@media (prefers-reduced-motion: no-preference) {
  [data-block="container"][data-hover-zoom]::before, [data-block="container"][data-hover-zoom] > .tr-bg-media > *, [data-block="image"][data-hover-zoom] .block-image-frame img, [data-block="post_card"][data-hover-zoom] .block-postcard-image { transition:scale .5s ease; }
  [data-block="container"][data-hover-zoom]:is(:focus-visible, :has(:focus-visible))::before,
  [data-block="container"][data-hover-zoom]:is(:focus-visible, :has(:focus-visible)) > .tr-bg-media > *,
  :is([data-block="image"], [data-block="post_card"])[data-hover-zoom]:is(:has(:focus-visible), a:focus-visible *) :is(.block-image-frame img, .block-postcard-image) { scale:var(--hover-zoom); }
}
@media (prefers-reduced-motion: no-preference) and (hover: hover) {
  [data-block="container"][data-hover-zoom]:hover::before,
  [data-block="container"][data-hover-zoom]:hover > .tr-bg-media > *,
  :is([data-block="image"], [data-block="post_card"])[data-hover-zoom]:is(:hover, a:hover *) :is(.block-image-frame img, .block-postcard-image) { scale:var(--hover-zoom); }
}`.trim();

/** Media layers behind a block, and the white text over them. */
const BACKGROUND_MEDIA_LAYER_CSS = `
[data-bg-media] { position:relative; isolation:isolate; }
/* White text over the darkened media, unless the block sets its own text color. */
[data-bg-media]:not([data-bg-own-fg]) { color:#fff; --color-text:#fff; --color-text-light:rgb(255 255 255 / .82); }
[data-bg-media] > .tr-bg-media { position:absolute; inset:0; z-index:-1; overflow:hidden; pointer-events:none; border-radius:inherit; margin:0; max-inline-size:none; }
/* A published image with smaller files is wrapped in a <picture>. */
.tr-bg-media > :is(img, video), .tr-bg-media > picture > img { position:absolute; inset:0; inline-size:100%; block-size:100%; max-inline-size:none; object-fit:cover; object-position:calc(var(--focal_x, 50) * 1%) calc(var(--focal_y, 50) * 1%); }
.tr-bg-media > video { opacity:0; transition:opacity .4s ease; }
.tr-bg-media > video[data-playing] { opacity:1; }
.tr-bg-media::after { content:""; position:absolute; inset:0; background:var(--bg-overlay-color, #000); opacity:var(--bg-overlay, .4); }`.trim();

const BACKGROUND_VIDEO_TOGGLE_RULES = `
.tr-bg-media-toggle { position:absolute; inset-block-end:.75rem; inset-inline-end:.75rem; z-index:1; display:inline-grid; place-items:center; inline-size:2.5rem; block-size:2.5rem; padding:0; border:0; border-radius:999px; background:rgb(0 0 0 / .55); color:#fff; cursor:pointer; }
.tr-bg-media-toggle[hidden] { display:none; }
.tr-bg-media-toggle:focus-visible { outline:2px solid #fff; outline-offset:2px; }`.trim();

const BACKGROUND_MEDIA_EYEBROW_CSS = `
/* An eyebrow in the accent color does not read on darkened media; it takes the text color there. */
[data-bg-media]:not([data-bg-own-fg], [data-panel="solid"], [data-panel="light_translucent"], [data-panel="light_glass"]) .tr-role-eyebrow:not(#\\#) { color:var(--on-media-accent, inherit); }`.trim();

/** Background media styles before render version 27: the pause button always ships with them. */
export const BACKGROUND_MEDIA_CSS = [
  BACKGROUND_MEDIA_LAYER_CSS,
  BACKGROUND_VIDEO_TOGGLE_RULES,
  '@media (prefers-reduced-motion: reduce) { .tr-bg-media > video, .tr-bg-media-toggle { display:none; } }',
  BACKGROUND_MEDIA_EYEBROW_CSS,
].join('\n');

/** Background media styles from render version 27, without the pause button. */
export const BACKGROUND_MEDIA_V27_CSS = [
  BACKGROUND_MEDIA_LAYER_CSS,
  '@media (prefers-reduced-motion: reduce) { .tr-bg-media > video { display:none; } }',
  BACKGROUND_MEDIA_EYEBROW_CSS,
].join('\n');

/**
 * Background media styles from render version 29: secondary text over the
 * media is as white as the text. At 82% it lost contrast the darkening may
 * not have to spare (over a white picture behind 40% darkening, white text
 * has 2.85:1 and 82% white 2.5:1); how dark the media is stays the block's
 * choice (background_overlay).
 */
export const BACKGROUND_MEDIA_V29_CSS = swap(BACKGROUND_MEDIA_V27_CSS, '--color-text-light:rgb(255 255 255 / .82);', '--color-text-light:#fff;');

/** The pause button's styles from render version 27, only where a background video has one. */
export const BACKGROUND_VIDEO_TOGGLE_CSS = [
  BACKGROUND_VIDEO_TOGGLE_RULES,
  '@media (prefers-reduced-motion: reduce) { .tr-bg-media-toggle { display:none; } }',
].join('\n');

/*
 * Sound controls (render version 27): in the corner of the pause button, next
 * to it when the block has one, for section, container and CTA videos and
 * the hero's video alike.
 */
export const VIDEO_SOUND_CSS = `
.tr-video-sound { position:absolute; z-index:3; display:flex; align-items:center; gap:.375rem; box-sizing:border-box; block-size:2.5rem; padding-block:.25rem; padding-inline:.25rem .75rem; border-radius:999px; background:rgb(0 0 0 / .55); color:#fff; }
.tr-video-sound[hidden] { display:none; }
[data-bg-media] > .tr-video-sound { inset-block-end:.75rem; inset-inline-end:.75rem; }
[data-bg-media] > .tr-bg-media-toggle + .tr-video-sound { inset-inline-end:3.75rem; }
[data-block="hero"] > .tr-video-sound { inset-block-end:1rem; inset-inline-end:1rem; block-size:2.75rem; }
[data-block="hero"] > .block-hero-video-toggle + .tr-video-sound { inset-inline-end:4.25rem; }
.tr-video-mute { display:inline-grid; place-items:center; inline-size:2rem; block-size:2rem; padding:0; border:0; border-radius:999px; background:transparent; color:inherit; cursor:pointer; }
.tr-video-volume { inline-size:6rem; margin:0; accent-color:#fff; cursor:pointer; }
.tr-video-sound :focus-visible { outline:2px solid #fff; outline-offset:2px; }
@media (prefers-reduced-motion: reduce) { .tr-video-sound { display:none; } }`.trim();

/*
 * The sound controls' runtime (render version 27). A video always starts
 * muted: browsers block autoplay with sound. The mute button and the slider
 * are visitor gestures, so they may turn the sound on; a block that does not
 * start muted turns it on at the visitor's first click, tap or key press on
 * the page. Nothing shows where the video does not play (reduced motion, a
 * section's poster on phones).
 */
export const VIDEO_SOUND_RUNTIME = String.raw`
(function () {
  if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  var phone = window.matchMedia && matchMedia('(max-width: 767px)');
  var ON = ${JSON.stringify(SOUND_ON_ICON)}, OFF = ${JSON.stringify(SOUND_OFF_ICON)};
  document.querySelectorAll('[data-bg-media] > .tr-video-sound, [data-block="hero"] > .tr-video-sound').forEach(function (group) {
    var host = group.parentElement;
    var video = host.querySelector(':scope > .block-hero-video, :scope > .tr-bg-media > video');
    var mute = group.querySelector('.tr-video-mute'), volume = group.querySelector('.tr-video-volume');
    if (!video || !mute || !volume) return;
    // A section's video plays only with IntersectionObserver, and on phones only when asked.
    if (video.hasAttribute('data-src') && (!('IntersectionObserver' in window) || (video.getAttribute('data-phones') !== 'play' && phone && phone.matches))) return;
    var level = 1, chosen = false;
    function show() {
      mute.setAttribute('aria-pressed', video.muted ? 'true' : 'false');
      mute.innerHTML = video.muted ? OFF : ON;
      volume.value = String(video.muted ? 0 : Math.round(level * 100));
    }
    function set(muted) { video.muted = muted; if (!muted) video.volume = level; show(); }
    mute.addEventListener('click', function () { chosen = true; set(!video.muted); });
    volume.addEventListener('input', function () {
      chosen = true;
      var value = Number(volume.value) / 100;
      if (value > 0) level = value;
      set(value === 0);
    });
    if (group.hasAttribute('data-sound-start')) {
      var events = ['click', 'keydown', 'touchend'];
      var first = function (event) {
        // Escape does not count as an interaction that allows sound.
        if (event.key === 'Escape') return;
        events.forEach(function (name) { document.removeEventListener(name, first, true); });
        if (!chosen && !group.contains(event.target)) set(false);
      };
      events.forEach(function (name) { document.addEventListener(name, first, true); });
    }
    group.hidden = false;
    show();
  });
})();
`.trim();

const PANEL_TARGETS = (root: string) => `${root}[data-block="hero"] .block-hero-text, ${root}[data-block="cta"] .block-cta-inner, ${root}[data-block="section"] > .block-section-inner`;

export const TEXT_OVER_MEDIA_CSS = `
/* Darkening from one side, or a soft spot behind the text. */
[data-overlay="gradient"] { --tr-overlay-angle:0deg; --tr-overlay-image:linear-gradient(var(--tr-overlay-angle), var(--bg-overlay-color, #000) 0%, color-mix(in srgb, var(--bg-overlay-color, #000) 55%, transparent) 40%, transparent 75%); }
[data-overlay-side="top"] { --tr-overlay-angle:180deg; }
[data-overlay-side="start"] { --tr-overlay-angle:90deg; }
[data-overlay-side="end"] { --tr-overlay-angle:270deg; }
:dir(rtl)[data-overlay-side="start"] { --tr-overlay-angle:270deg; }
:dir(rtl)[data-overlay-side="end"] { --tr-overlay-angle:90deg; }
/* On phones text runs the full width, so darkening from a side darkens from the bottom instead. */
@media (max-width: 767px) { [data-overlay-side]:is([data-overlay-side="start"], [data-overlay-side="end"]) { --tr-overlay-angle:0deg; } }
[data-overlay="spot"] { --tr-overlay-image:radial-gradient(ellipse 70% 65% at var(--spot-x, 50%) var(--spot-y, 50%), var(--bg-overlay-color, #000) 0%, color-mix(in srgb, var(--bg-overlay-color, #000) 50%, transparent) 45%, transparent 80%); }
[data-overlay] > .tr-bg-media::after { background:var(--tr-overlay-image); }
[data-block="hero"][data-overlay] > .block-hero-overlay { background:var(--tr-overlay-image); }
[data-block="hero"]:not([data-overlay]) > .block-hero-overlay { background:var(--bg-overlay-color, rgba(0,0,0,0.5)); }
/* A section that places its text: room to move it, and the text box at the chosen place. */
[data-block="section"][data-min-h="sm"] { min-block-size:24rem; }
[data-block="section"][data-min-h="md"] { min-block-size:36rem; }
[data-block="section"][data-min-h="lg"] { min-block-size:48rem; }
[data-block="section"][data-min-h="screen"] { min-block-size:calc(100svh - var(--tr-header-height, 0px)); }
[data-block="section"]:is([data-text-place], [data-min-h]) { display:flex; flex-direction:column; justify-content:var(--text-y, flex-start); }
/* The text lines up with the content column of the sections around it. */
[data-block="section"][data-text-place] { --tr-band:var(--content-normal, 65rem); --tr-edge:max(0px, (100% - var(--max_width_px, var(--tr-band))) / 2); }
[data-block="section"][data-text-place][data-width="narrow"] { --tr-band:var(--content-narrow, 42rem); }
[data-block="section"][data-text-place][data-width="wide"] { --tr-band:var(--content-wide, 80rem); }
[data-block="section"][data-text-place][data-width="full"] { --tr-band:100%; }
[data-block="section"][data-text-place] > .block-section-inner { box-sizing:border-box; inline-size:100%; max-inline-size:min(100%, var(--panel-width, 40rem)); margin-inline:var(--text-margins, auto); text-align:var(--text-align, start); }
/* Plates behind the text. */
:is(${PANEL_TARGETS('[data-panel]')}) { box-sizing:border-box; padding:var(--panel-padding, clamp(1.25rem, 4vw, 2.5rem)); border-radius:var(--panel-radius, 1rem); clip-path:var(--panel-clip, none); }
/* A plate holds a readable measure of text, except a full-width band. */
:is(${PANEL_TARGETS('[data-panel]:not([data-panel="band"])')}) { max-inline-size:min(100%, var(--panel-width, 40rem)); }
:is(${PANEL_TARGETS('[data-panel="solid"]')}) { background:var(--panel-bg, var(--color-background, #fff)); color:var(--panel-fg, var(--color-text, #111)); --color-text:var(--panel-fg, #111); --color-text-light:color-mix(in srgb, var(--panel-fg, #111) 72%, transparent); }
:is(${PANEL_TARGETS('[data-panel="dark_translucent"]')}) { background:var(--panel-bg, rgb(0 0 0 / .58)); color:#fff; --color-text:#fff; }
:is(${PANEL_TARGETS('[data-panel="light_translucent"]')}) { background:var(--panel-bg, rgb(255 255 255 / .82)); color:#111; --color-text:#111; --color-text-light:#3f3f46; }
:is(${PANEL_TARGETS('[data-panel="dark_glass"]')}) { background:var(--panel-bg, rgb(12 12 16 / .38)); -webkit-backdrop-filter:blur(var(--panel-blur, 16px)) saturate(140%); backdrop-filter:blur(var(--panel-blur, 16px)) saturate(140%); box-shadow:inset 0 0 0 1px rgb(255 255 255 / .18); color:#fff; --color-text:#fff; }
:is(${PANEL_TARGETS('[data-panel="light_glass"]')}) { background:var(--panel-bg, rgb(255 255 255 / .55)); -webkit-backdrop-filter:blur(var(--panel-blur, 16px)) saturate(160%); backdrop-filter:blur(var(--panel-blur, 16px)) saturate(160%); box-shadow:inset 0 0 0 1px rgb(255 255 255 / .5); color:#111; --color-text:#111; --color-text-light:#3f3f46; }
:is(${PANEL_TARGETS('[data-panel="band"]')}) { max-inline-size:none; inline-size:100%; border-radius:0; background:var(--panel-bg, rgb(0 0 0 / .5)); -webkit-backdrop-filter:blur(var(--panel-blur, 10px)); backdrop-filter:blur(var(--panel-blur, 10px)); color:#fff; --color-text:#fff; }
:is(${PANEL_TARGETS('[data-panel="dark_translucent"]')}, ${PANEL_TARGETS('[data-panel="dark_glass"]')}, ${PANEL_TARGETS('[data-panel="band"]')}) .tr-role-eyebrow:not(#\\#) { color:var(--on-media-accent, inherit); }
:is(${PANEL_TARGETS('[data-panel-shape="square"]')}) { --panel-radius:0; }
:is(${PANEL_TARGETS('[data-panel-shape="pill"]')}) { --panel-radius:2.5rem; padding-inline:var(--panel-padding-inline, clamp(1.5rem, 5vw, 3rem)); }
:is(${PANEL_TARGETS('[data-panel-shape="blob"]')}) { --panel-radius:46% 54% 52% 48% / 40% 44% 56% 60%; padding:var(--panel-padding, clamp(2rem, 7vw, 4rem)); }
:is(${PANEL_TARGETS('[data-panel-shape="slant"]')}) { --panel-radius:0; --panel-clip:polygon(0 0, 100% 0, calc(100% - 2.5rem) 100%, 0 100%); padding-inline-end:calc(var(--panel-padding, clamp(1.25rem, 4vw, 2.5rem)) + 2.5rem); }
:dir(rtl):is(${PANEL_TARGETS('[data-panel-shape="slant"]')}) { --panel-clip:polygon(0 0, 100% 0, 100% 100%, 2.5rem 100%); }
/* Glass needs something behind it to blur; browsers without blur get a stronger see-through plate. */
@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))) {
  :is(${PANEL_TARGETS('[data-panel="dark_glass"]')}) { background:var(--panel-bg, rgb(12 12 16 / .62)); }
  :is(${PANEL_TARGETS('[data-panel="light_glass"]')}) { background:var(--panel-bg, rgb(255 255 255 / .85)); }
}`.trim();

/*
 * Plates from render version 29 keep WCAG 2 AA (4.5:1) for their text over
 * any picture. The worst case is a white picture under white text and a black
 * one under dark text; blur and saturation cannot make either worse (they
 * average and keep luminance, then clip). Darkening below the plate only helps
 * white text. Relative luminance L; ratio = (L1 + .05) / (L2 + .05).
 * - Dark see-through, dark glass and band: black at 58% over white leaves
 *   rgb(107 107 107), L .147, so white text has 1.05 / .197 = 5.3:1 (dark
 *   glass rgb(12 12 16) at 58%: L .169, 4.8:1). Glass at 38% was 2.5:1 and the
 *   band at 50% 4.0:1. Secondary text is white too: 82% white over the dark
 *   plate is 4.2:1, and the site's own secondary colour is meant for its page.
 * - Light see-through: white at 82% over black is L .638; #111 has 12.4:1 and
 *   #3f3f46 6.8:1, unchanged.
 * - Light glass: white at 55% over black is L .263; #111 has 5.6:1 but
 *   #3f3f46 only 3.1:1, so secondary text is #111 too.
 * - Solid (page colours): secondary text is the plate's text colour instead of
 *   72% of it, so it reads as well as the text.
 * A plate colour set in site CSS (--panel-bg) is the site's choice.
 */
export const TEXT_OVER_MEDIA_V29_CSS = [
  ['--color-text-light:color-mix(in srgb, var(--panel-fg, #111) 72%, transparent); }', '--color-text-light:var(--panel-fg, #111); }'],
  ['background:var(--panel-bg, rgb(0 0 0 / .58)); color:#fff; --color-text:#fff; }', 'background:var(--panel-bg, rgb(0 0 0 / .58)); color:#fff; --color-text:#fff; --color-text-light:#fff; }'],
  ['background:var(--panel-bg, rgb(12 12 16 / .38));', 'background:var(--panel-bg, rgb(12 12 16 / .58));'],
  ['box-shadow:inset 0 0 0 1px rgb(255 255 255 / .18); color:#fff; --color-text:#fff; }', 'box-shadow:inset 0 0 0 1px rgb(255 255 255 / .18); color:#fff; --color-text:#fff; --color-text-light:#fff; }'],
  ['box-shadow:inset 0 0 0 1px rgb(255 255 255 / .5); color:#111; --color-text:#111; --color-text-light:#3f3f46; }', 'box-shadow:inset 0 0 0 1px rgb(255 255 255 / .5); color:#111; --color-text:#111; --color-text-light:#111; }'],
  ['background:var(--panel-bg, rgb(0 0 0 / .5)); -webkit-backdrop-filter:blur(var(--panel-blur, 10px)); backdrop-filter:blur(var(--panel-blur, 10px)); color:#fff; --color-text:#fff; }',
    'background:var(--panel-bg, rgb(0 0 0 / .58)); -webkit-backdrop-filter:blur(var(--panel-blur, 10px)); backdrop-filter:blur(var(--panel-blur, 10px)); color:#fff; --color-text:#fff; --color-text-light:#fff; }'],
].reduce((css, [from, to]) => swap(css, from!, to!), TEXT_OVER_MEDIA_CSS);

export const LIGHTBOX_CSS = `
[data-lightbox] img[data-lightbox-index] { cursor:zoom-in; }
[data-lightbox] img[data-lightbox-index]:focus-visible { outline:3px solid var(--color-primary, #111); outline-offset:3px; }
.tr-lightbox { box-sizing:border-box; inline-size:100vw; block-size:100dvh; max-inline-size:none; max-block-size:none; margin:0; padding:0; border:0; background:rgb(10 10 12 / .94); color:#fff; overscroll-behavior:contain; }
.tr-lightbox::backdrop { background:rgb(0 0 0 / .6); }
.tr-lightbox-figure { box-sizing:border-box; display:grid; grid-template-rows:minmax(0,1fr) auto; place-items:center; gap:.75rem; block-size:100%; margin:0; padding:3.75rem clamp(.75rem, 6vw, 4.5rem) 1.25rem; }
.tr-lightbox-figure img { display:block; max-inline-size:100%; max-block-size:100%; inline-size:auto; block-size:auto; object-fit:contain; touch-action:pan-y pinch-zoom; }
.tr-lightbox-figure figcaption { max-inline-size:48rem; text-align:center; font-size:.9375rem; line-height:1.5; opacity:.9; }
.tr-lightbox-figure figcaption:empty { display:none; }
.tr-lightbox-count { position:absolute; inset-block-start:1rem; inset-inline-start:1rem; margin:0; font-size:.875rem; opacity:.8; }
.tr-lightbox-button { position:absolute; display:inline-grid; place-items:center; inline-size:2.75rem; block-size:2.75rem; padding:0; border:0; border-radius:999px; background:rgb(255 255 255 / .14); color:#fff; cursor:pointer; }
.tr-lightbox-button:hover { background:rgb(255 255 255 / .24); }
.tr-lightbox-button:focus-visible { outline:2px solid #fff; outline-offset:2px; }
.tr-lightbox-button[hidden] { display:none; }
.tr-lightbox-close { inset-block-start:.625rem; inset-inline-end:.625rem; }
.tr-lightbox-prev, .tr-lightbox-next { inset-block-start:50%; translate:0 -50%; }
.tr-lightbox-prev { inset-inline-start:.625rem; }
.tr-lightbox-next { inset-inline-end:.625rem; }
@media (max-width: 640px) { .tr-lightbox-prev, .tr-lightbox-next { inset-block-start:auto; inset-block-end:.75rem; translate:none; } }`.trim();

/*
 * The lightbox from render version 29. Its caption (90% white, 14:1) and
 * count (80% white, 11:1) sit on the dialog's own dark background, at worst
 * rgb(25 25 27) over a white page, and keep their look. The previous and next
 * buttons can sit over the picture between 641 and 900 pixels, where white at
 * 14% over a white picture left the icon at 1:1; a 55% black button keeps the
 * white icon at 4.8:1 over any picture (non-text needs 3:1), with a faint
 * ring that shows the button on the dark dialog. The focus ring is white
 * outside black, so it shows on light and dark pictures alike. On phones the
 * buttons sit below the caption instead of over it.
 */
export const LIGHTBOX_V29_CSS = [
  ['background:rgb(255 255 255 / .14); color:#fff; cursor:pointer; }', 'background:rgb(0 0 0 / .55); box-shadow:inset 0 0 0 1px rgb(255 255 255 / .35); color:#fff; cursor:pointer; }'],
  ['.tr-lightbox-button:hover { background:rgb(255 255 255 / .24); }', '.tr-lightbox-button:hover { background:rgb(0 0 0 / .75); }'],
  ['.tr-lightbox-button:focus-visible { outline:2px solid #fff; outline-offset:2px; }', '.tr-lightbox-button:focus-visible { outline:2px solid #fff; outline-offset:2px; box-shadow:inset 0 0 0 1px rgb(255 255 255 / .35), 0 0 0 4px #000; }'],
  ['@media (max-width: 640px) { .tr-lightbox-prev, .tr-lightbox-next {', '@media (max-width: 640px) { .tr-lightbox-figure { padding-block-end:4.25rem; } .tr-lightbox-prev, .tr-lightbox-next {'],
].reduce((css, [from, to]) => swap(css, from!, to!), LIGHTBOX_CSS);

export const MARQUEE_CSS = `
[data-block="repeater"][data-layout="marquee"] { --marquee-gap:clamp(2rem, 5vw, 4rem); position:relative; overflow:hidden; }
[data-layout="marquee"] > .tr-marquee-track { display:flex; flex-wrap:wrap; justify-content:center; align-items:center; gap:1.5rem var(--marquee-gap); }
[data-layout="marquee"] > .tr-marquee-track > * { flex:0 0 auto; inline-size:var(--marquee-item, clamp(6rem, 18vw, 9rem)); }
[data-layout="marquee"][data-marquee-ready] { mask-image:linear-gradient(90deg, transparent, #000 8%, #000 92%, transparent); }
[data-layout="marquee"][data-marquee-ready] > .tr-marquee-track { flex-wrap:nowrap; justify-content:flex-start; inline-size:max-content; animation:tr-marquee var(--marquee-duration, 30s) linear infinite; }
[data-layout="marquee"][data-marquee-ready]:is(:hover, :focus-within, [data-paused]) > .tr-marquee-track { animation-play-state:paused; }
[dir="rtl"] [data-layout="marquee"][data-marquee-ready] > .tr-marquee-track, [data-layout="marquee"][data-marquee-ready]:dir(rtl) > .tr-marquee-track { animation-direction:reverse; }
.tr-marquee-toggle { display:flex; align-items:center; justify-content:center; inline-size:2.25rem; block-size:2.25rem; margin:.75rem auto 0; padding:0; border:0; border-radius:999px; background:var(--color-surface, #f4f4f5); color:var(--color-text, #111); cursor:pointer; }
.tr-marquee-toggle[hidden] { display:none; }
.tr-marquee-toggle:focus-visible { outline:2px solid currentColor; outline-offset:2px; }
@keyframes tr-marquee { to { translate:calc(-50% - var(--marquee-gap) / 2) 0; } }
@media (prefers-reduced-motion: reduce) { [data-layout="marquee"] > .tr-marquee-track { animation:none !important; } }`.trim();

export const MOTION_RUNTIME = String.raw`
(function () {
  var root = document.documentElement;
  if (!('IntersectionObserver' in window) || (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches)) return;
  var items = [];
  document.querySelectorAll('[data-motion]').forEach(function (el) {
    var kind = el.getAttribute('data-motion');
    var targets = [];
    if (el.hasAttribute('data-motion-children')) {
      el.querySelectorAll('[data-block]').forEach(function (child) {
        if (child.parentElement && child.parentElement.closest('[data-block]') === el && !child.hasAttribute('data-motion')) targets.push(child);
      });
    } else {
      var selector = el.getAttribute('data-motion-target');
      var target = selector ? el.querySelector(selector) : null;
      targets.push(target || el);
    }
    if (!targets.length) targets.push(el);
    targets.forEach(function (t) { if (!t.hasAttribute('data-motion-item')) { t.setAttribute('data-motion-item', kind); items.push(t); } });
  });
  if (!items.length) return;
  function done(t) { t.setAttribute('data-motion-in', 'done'); }
  var observer = new IntersectionObserver(function (entries) {
    var n = 0;
    entries.forEach(function (entry) {
      if (!entry.isIntersecting) return;
      var t = entry.target;
      observer.unobserve(t);
      // An attribute, not an inline style: a block's own CSS may read its style attribute.
      t.setAttribute('data-motion-index', String(Math.min(n++, 8)));
      t.setAttribute('data-motion-in', 'run');
      t.dispatchEvent(new CustomEvent('typeroll:motion-in', { bubbles: true }));
      var end = function () { t.removeEventListener('transitionend', end); done(t); };
      t.addEventListener('transitionend', end);
      setTimeout(end, 2500);
    });
  }, { rootMargin: '0px 0px -8% 0px' });
  var height = window.innerHeight || root.clientHeight;
  // What is on screen at load stays as it is; the rest enters as it scrolls in.
  items.forEach(function (t) { var r = t.getBoundingClientRect(); if (r.top < height && r.bottom > 0) done(t); else observer.observe(t); });
  root.setAttribute('data-tr-motion', '');
})();
`.trim();

/*
 * Entrance motion from render version 29. Every effect ends at the element's
 * own opacity, position and size: the hiding rules match only until
 * [data-motion-in] is set. An element in the last 8% of the screen at the very
 * end of the page could never reach the entry line and stayed invisible; it
 * now enters once the page is scrolled to its end. The entry line itself is
 * unchanged.
 */
export const MOTION_RUNTIME_V29 = [
  ['  var observer = new IntersectionObserver(function (entries) {', '  var enter = function (entries) {'],
  ['  }, { rootMargin: \'0px 0px -8% 0px\' });', '  };\n  var observer = new IntersectionObserver(enter, { rootMargin: \'0px 0px -8% 0px\' });'],
  ["  root.setAttribute('data-tr-motion', '');", String.raw`  // At the end of the page, what is on screen but below the entry line enters too.
  window.addEventListener('scroll', function () {
    var h = window.innerHeight || root.clientHeight;
    if ((window.scrollY || 0) + h < root.scrollHeight - 2) return;
    enter(items.filter(function (t) { var r = t.getBoundingClientRect(); return !t.hasAttribute('data-motion-in') && r.top < h && r.bottom > 0; })
      .map(function (t) { return { isIntersecting: true, target: t }; }));
  }, { passive: true });
  root.setAttribute('data-tr-motion', '');`],
].reduce((js, [from, to]) => swap(js, from!, to!), MOTION_RUNTIME);

/*
 * Decorative autoplaying video from render version 29: a hero's background
 * video, and a video file that autoplays and loops without controls. It pauses
 * while entirely off-screen and resumes when back (an autoplay that would start
 * off-screen waits); a video the visitor paused stays paused. For visitors who
 * prefer reduced motion such a video shows its poster, or its first frame,
 * instead of playing; the hero's own styles and script already hide and stop
 * its video. Section, container and call to action videos have their own
 * runtime, which already does both.
 */
export const DECORATIVE_VIDEO_RUNTIME = String.raw`
(function () {
  var reduced = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.querySelectorAll('[data-block="hero"] > video.block-hero-video, [data-block="video"] video[autoplay][loop]:not([controls])').forEach(function (video) {
    if (reduced) {
      if (video.classList.contains('block-hero-video')) return;
      video.removeAttribute('autoplay'); video.autoplay = false; video.pause();
      // Back to the poster, or the first frame without one.
      video.load();
      return;
    }
    if (!('IntersectionObserver' in window)) return;
    var visible = true, held = false;
    video.addEventListener('play', function () { if (!visible) { held = true; video.pause(); } });
    new IntersectionObserver(function (entries) {
      visible = entries[entries.length - 1].isIntersecting;
      if (!visible) { if (!video.paused) { held = true; video.pause(); } }
      else if (held) { held = false; var played = video.play(); if (played && played.catch) played.catch(function () {}); }
    }).observe(video);
  });
})();
`.trim();

/**
 * The background video runtime: plays a video while its block is in view.
 * With `withToggle` it also wires the pause button; from render version 27
 * that part ships only where a background video has a button.
 */
function backgroundMediaRuntime(withToggle: boolean): string {
  return String.raw`
(function () {
  if (!('IntersectionObserver' in window) || (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches)) return;
  var phone = window.matchMedia && matchMedia('(max-width: 767px)');
${withToggle ? `  var PAUSE = ${JSON.stringify(PAUSE_ICON)}, PLAY = ${JSON.stringify(PLAY_ICON)};
` : ''}  document.querySelectorAll('[data-bg-media] > .tr-bg-media > video[data-src]').forEach(function (video) {
    var host = video.parentElement.parentElement;
    if (video.getAttribute('data-phones') !== 'play' && phone && phone.matches) return;
${withToggle ? `    var toggle = host.querySelector(':scope > .tr-bg-media-toggle');
` : ''}    var paused = false;
    // Of several sizes and formats: the smallest playable one at least as wide as the block on this screen.
    function choose() {
      var list = []; try { list = JSON.parse(video.getAttribute('data-sources') || '[]'); } catch (e) {}
      var need = host.getBoundingClientRect().width * Math.min(2, window.devicePixelRatio || 1);
      var playable = list.filter(function (s) { return !s.type || video.canPlayType(s.type); });
      var webm = playable.filter(function (s) { return s.type === 'video/webm'; });
      var pool = webm.length ? webm : playable;
      var fit = pool.filter(function (s) { return !s.width || s.width >= need; })[0] || pool[pool.length - 1];
      return fit ? fit.src : video.getAttribute('data-src');
    }
    function play() {
      if (!video.getAttribute('src')) video.setAttribute('src', choose());
      var played = video.play(); if (played && played.catch) played.catch(function () {});
    }
    video.addEventListener('playing', function () { video.setAttribute('data-playing', ''); });
    new IntersectionObserver(function (entries) {
      if (entries[0].isIntersecting && !paused) play(); else video.pause();
    }, { rootMargin: '200px 0px' }).observe(host);
${withToggle ? String.raw`    if (!toggle) return;
    toggle.hidden = false;
    toggle.addEventListener('click', function () {
      paused = !paused;
      if (paused) video.pause(); else play();
      toggle.setAttribute('aria-label', paused ? toggle.dataset.labelPlay : toggle.dataset.labelPause);
      toggle.innerHTML = paused ? PLAY : PAUSE;
    });
` : ''}  });
})();
`.trim();
}

export const BACKGROUND_MEDIA_RUNTIME = backgroundMediaRuntime(true);

/** From render version 27, for pages where no background video has a pause button. */
export const BACKGROUND_MEDIA_RUNTIME_WITHOUT_TOGGLE = backgroundMediaRuntime(false);

const CLOSE_ICON = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6 6 18"/></svg>';
const LEFT_ICON = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m15 18-6-6 6-6"/></svg>';
const RIGHT_ICON = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m9 18 6-6-6-6"/></svg>';

export const LIGHTBOX_RUNTIME = String.raw`
(function () {
  if (typeof HTMLDialogElement !== 'function') return;
  var dialog, image, caption, count, prev, next, list = [], index = 0;
  function largest(img) {
    var best = img.currentSrc || img.src, width = 0;
    (img.getAttribute('srcset') || '').split(',').forEach(function (part) {
      var bits = part.trim().split(/\s+/), w = parseInt(bits[1], 10);
      if (bits[0] && w > width) { width = w; best = bits[0]; }
    });
    return best;
  }
  function textOf(img) {
    var figure = img.closest('figure'), cap = figure && figure.querySelector('figcaption');
    return (cap && cap.textContent.trim()) || '';
  }
  function show(i) {
    index = (i + list.length) % list.length;
    var img = list[index];
    image.src = largest(img);
    image.alt = img.alt || '';
    caption.textContent = textOf(img);
    count.textContent = (index + 1) + ' / ' + list.length;
    prev.hidden = next.hidden = list.length < 2;
  }
  function build(labels) {
    dialog = document.createElement('dialog');
    dialog.className = 'tr-lightbox';
    dialog.innerHTML = '<figure class="tr-lightbox-figure"><img alt=""><figcaption></figcaption></figure><p class="tr-lightbox-count" aria-live="polite"></p>'
      + '<button type="button" class="tr-lightbox-button tr-lightbox-close">${CLOSE_ICON}</button>'
      + '<button type="button" class="tr-lightbox-button tr-lightbox-prev">${LEFT_ICON}</button>'
      + '<button type="button" class="tr-lightbox-button tr-lightbox-next">${RIGHT_ICON}</button>';
    document.body.appendChild(dialog);
    image = dialog.querySelector('img'); caption = dialog.querySelector('figcaption'); count = dialog.querySelector('.tr-lightbox-count');
    prev = dialog.querySelector('.tr-lightbox-prev'); next = dialog.querySelector('.tr-lightbox-next');
    prev.addEventListener('click', function () { show(index - 1); });
    next.addEventListener('click', function () { show(index + 1); });
    dialog.querySelector('.tr-lightbox-close').addEventListener('click', function () { dialog.close(); });
    dialog.addEventListener('click', function (event) { if (event.target === dialog || event.target.classList.contains('tr-lightbox-figure')) dialog.close(); });
    dialog.addEventListener('keydown', function (event) {
      var rtl = getComputedStyle(dialog).direction === 'rtl';
      if (event.key === 'ArrowLeft') show(index + (rtl ? 1 : -1));
      if (event.key === 'ArrowRight') show(index + (rtl ? -1 : 1));
    });
    var startX = null;
    image.addEventListener('pointerdown', function (event) { startX = event.clientX; });
    image.addEventListener('pointerup', function (event) {
      if (startX === null) return;
      var dx = event.clientX - startX; startX = null;
      if (Math.abs(dx) > 50) show(index + (dx < 0 ? 1 : -1));
    });
  }
  function label(labels) {
    dialog.querySelector('.tr-lightbox-close').setAttribute('aria-label', labels.labelClose);
    prev.setAttribute('aria-label', labels.labelPrevious);
    next.setAttribute('aria-label', labels.labelNext);
  }
  document.querySelectorAll('[data-lightbox]').forEach(function (gallery) {
    var images = [].filter.call(gallery.querySelectorAll('img'), function (img) { return img.getAttribute('src') && !img.closest('a[href]'); });
    images.forEach(function (img, i) {
      img.setAttribute('data-lightbox-index', String(i));
      img.setAttribute('tabindex', '0');
      img.setAttribute('role', 'button');
      img.setAttribute('aria-label', gallery.dataset.labelEnlarge + (img.alt ? ': ' + img.alt : ''));
      function open() {
        if (!dialog) build();
        label(gallery.dataset);
        list = images;
        show(i);
        dialog.showModal();
      }
      img.addEventListener('click', open);
      img.addEventListener('keydown', function (event) { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); } });
    });
  });
})();
`.trim();

export const MARQUEE_RUNTIME = String.raw`
(function () {
  if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  var PAUSE = ${JSON.stringify(PAUSE_ICON)}, PLAY = ${JSON.stringify(PLAY_ICON)};
  document.querySelectorAll('[data-layout="marquee"]:not([data-static])').forEach(function (el) {
    var track = el.querySelector(':scope > .tr-marquee-track');
    if (!track || !track.children.length) return;
    var originals = [].slice.call(track.children);
    // A second copy makes the loop seamless; it is hidden from assistive technology and the keyboard.
    originals.forEach(function (item) {
      var copy = item.cloneNode(true);
      copy.setAttribute('aria-hidden', 'true');
      copy.setAttribute('inert', '');
      copy.querySelectorAll('[id]').forEach(function (node) { node.removeAttribute('id'); });
      copy.removeAttribute('id');
      track.appendChild(copy);
    });
    track.style.setProperty('--marquee-duration', Math.max(16, originals.length * 4) + 's');
    el.setAttribute('data-marquee-ready', '');
    var toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'tr-marquee-toggle';
    var paused = false;
    function render() { toggle.setAttribute('aria-label', paused ? el.dataset.labelPlay : el.dataset.labelPause); toggle.innerHTML = paused ? PLAY : PAUSE; }
    toggle.addEventListener('click', function () { paused = !paused; if (paused) el.setAttribute('data-paused', ''); else el.removeAttribute('data-paused'); render(); });
    render();
    el.appendChild(toggle);
  });
})();
`.trim();

/** The shared effect CSS and runtimes a block tree needs from render version 14. */
export function effectAssets(blocks: readonly Block[], renderVersion: number): { css: string[]; js: string[] } {
  if (renderVersion < 14) return { css: [], js: [] };
  const used = usedEffects(blocks, renderVersion);
  const css: string[] = [];
  const js: string[] = [];
  const accessibleMotion = renderVersion >= ACCESSIBLE_MOTION_RENDER_VERSION;
  const readable = renderVersion >= READABLE_TEXT_RENDER_VERSION;
  if (used.motion) { css.push(`/* motion */\n${MOTION_CSS}`); js.push(`/* motion */\n${accessibleMotion ? MOTION_RUNTIME_V29 : MOTION_RUNTIME}`); }
  if (renderVersion < BACKGROUND_VIDEO_PAUSE_OPTIONAL_RENDER_VERSION) {
    if (used.backgroundMedia) css.push(`/* background media */\n${BACKGROUND_MEDIA_CSS}`);
    if (used.backgroundVideo) js.push(`/* background video */\n${BACKGROUND_MEDIA_RUNTIME}`);
  } else {
    // The pause button's styles and script ship only where a video has one.
    const mediaCss = readable ? BACKGROUND_MEDIA_V29_CSS : BACKGROUND_MEDIA_V27_CSS;
    if (used.backgroundMedia) css.push(`/* background media */\n${used.backgroundVideoPause ? `${mediaCss}\n${BACKGROUND_VIDEO_TOGGLE_CSS}` : mediaCss}`);
    if (used.backgroundVideo) js.push(`/* background video */\n${used.backgroundVideoPause ? BACKGROUND_MEDIA_RUNTIME : BACKGROUND_MEDIA_RUNTIME_WITHOUT_TOGGLE}`);
    // Sound controls of section, container, call to action and hero videos alike.
    if (used.videoSound) { css.push(`/* video sound */\n${VIDEO_SOUND_CSS}`); js.push(`/* video sound */\n${VIDEO_SOUND_RUNTIME}`); }
  }
  if (used.decorativeVideo && accessibleMotion) js.push(`/* decorative video */\n${DECORATIVE_VIDEO_RUNTIME}`);
  if (used.textOverMedia) css.push(`/* text over media */\n${readable ? TEXT_OVER_MEDIA_V29_CSS : TEXT_OVER_MEDIA_CSS}`);
  if (used.lightbox) { css.push(`/* lightbox */\n${readable ? LIGHTBOX_V29_CSS : LIGHTBOX_CSS}`); js.push(`/* lightbox */\n${LIGHTBOX_RUNTIME}`); }
  if (used.marquee) { css.push(`/* marquee */\n${MARQUEE_CSS}`); js.push(`/* marquee */\n${MARQUEE_RUNTIME}`); }
  if (used.hoverZoom && renderVersion >= HOVER_ZOOM_RENDER_VERSION) css.push(`/* hover zoom */\n${HOVER_ZOOM_CSS}`);
  return { css, js };
}
