// `core/share_buttons`: plain links that share the page. No vendor scripts and
// nothing is sent anywhere until a visitor follows a link.
import type { BlockType } from './types.js';
import { pixels } from './presentation-fields.js';
import { interactionText } from './interaction-text.js';
import { applyTrailingSlash, type TrailingSlashPolicy } from './url-policy.js';

const ICONS = {
  facebook: '<path fill="currentColor" d="M22 12a10 10 0 1 0-11.56 9.88v-6.99H7.9V12h2.54V9.8c0-2.51 1.49-3.89 3.78-3.89 1.09 0 2.24.2 2.24.2v2.46h-1.26c-1.24 0-1.63.77-1.63 1.56V12h2.77l-.44 2.89h-2.33v6.99A10 10 0 0 0 22 12z"/>',
  x: '<path fill="currentColor" d="M18.24 2.25h3.31l-7.23 8.26 8.5 11.24h-6.65l-5.21-6.82-5.97 6.82H1.68l7.73-8.84L1.25 2.25h6.83l4.71 6.23zm-1.16 17.52h1.83L7.08 4.13H5.12z"/>',
  linkedin: '<path fill="currentColor" d="M20.45 20.45h-3.56v-5.57c0-1.33-.02-3.04-1.85-3.04-1.85 0-2.14 1.45-2.14 2.94v5.67H9.35V9h3.41v1.56h.05c.48-.9 1.64-1.85 3.37-1.85 3.6 0 4.27 2.37 4.27 5.46v6.28zM5.34 7.43a2.06 2.06 0 1 1 0-4.13 2.06 2.06 0 0 1 0 4.13zM7.12 20.45H3.56V9h3.56v11.45z"/>',
  email: '<rect x="3" y="5" width="18" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="m3.5 7 8.5 6 8.5-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  copy: '<path d="M9.5 14.5a4 4 0 0 0 5.7 0l3.1-3.1a4 4 0 0 0-5.7-5.7l-.9.9M14.5 9.5a4 4 0 0 0-5.7 0l-3.1 3.1a4 4 0 0 0 5.7 5.7l.9-.9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
} as const;
type Target = keyof typeof ICONS;
const NAMES: Record<'facebook' | 'x' | 'linkedin', string> = { facebook: 'Facebook', x: 'X', linkedin: 'LinkedIn' };
const TARGETS: readonly Target[] = ['facebook', 'x', 'linkedin', 'email', 'copy'];

const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const icon = (target: Target) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true">${ICONS[target]}</svg>`;

/** The address each service shares a page by. */
export function shareAddress(target: Exclude<Target, 'copy'>, url: string, title: string): string {
  const u = encodeURIComponent(url), t = encodeURIComponent(title);
  return target === 'facebook' ? `https://www.facebook.com/sharer/sharer.php?u=${u}`
    : target === 'x' ? `https://x.com/intent/post?url=${u}&text=${t}`
    : target === 'linkedin' ? `https://www.linkedin.com/sharing/share-offsite/?url=${u}`
    : `mailto:?subject=${t}&body=${u}`;
}

/** The page's public address, or '' where the render has none (a shared header, an editor without a site address). */
export function sharedPageUrl(context: { page?: Record<string, unknown>; site?: Record<string, unknown>; pagination?: { base_url?: string; trailing_slash?: TrailingSlashPolicy } } | undefined): string {
  const web = (value: unknown, base?: string) => {
    try { const url = new URL(String(value), base); return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : ''; } catch { return ''; }
  };
  if (typeof context?.page?.canonical_url === 'string' && context.page.canonical_url) return web(context.page.canonical_url);
  const path = context?.pagination?.base_url;
  if (!path || typeof context?.site?.url !== 'string' || !context.site.url) return '';
  return web(applyTrailingSlash(path, context.pagination?.trailing_slash ?? 'always'), context.site.url);
}

const isOff = (value: unknown) => value === false || value === 'false';

/** The buttons' markup; the runtime fills in an address the build did not have. */
export function shareButtonsHtml(data: Record<string, unknown>, options: { url: string; title: string; language?: unknown }): { html: string; attrs: string } {
  const { url, title, language } = options;
  const text = (key: Parameters<typeof interactionText>[1]) => interactionText(language, key);
  const withText = data.display === 'text' || data.display === 'icon_text';
  const withIcon = data.display !== 'text';
  const face = (target: Target, label: string) => `${withIcon ? icon(target) : ''}${withText ? `<span class="block-share-label">${escape(label)}</span>` : ''}`;
  const items = TARGETS.filter(target => !isOff(data[target])).map(target => {
    if (target === 'copy') return `<button type="button" class="block-share-button" data-share="copy" data-done="${escape(text('link_copied'))}" hidden${withText ? '' : ` aria-label="${escape(text('copy_link'))}"`}>${face('copy', text('copy_link'))}</button>`;
    const label = target === 'email' ? text('email') : NAMES[target];
    const opens = target === 'email' ? '' : ' target="_blank" rel="noopener noreferrer"';
    return `<a class="block-share-button" data-share="${target}" href="${escape(url ? shareAddress(target, url, title) : '#')}"${opens} aria-label="${escape(`${text('share')}: ${label}`)}">${face(target, label)}</a>`;
  });
  const label = typeof data.label === 'string' ? data.label.trim() : '';
  return {
    html: items.length ? `${label ? `<span class="block-share-heading">${escape(label)}</span>` : ''}<span class="block-share-items">${items.join('')}</span><span class="block-share-status" role="status"></span>` : '',
    attrs: ` role="group" aria-label="${escape(label || text('share'))}" data-title="${escape(title)}"${url ? '' : ' hidden'}`,
  };
}

const SHARE_STYLES = `
[data-block="share_buttons"] { display:flex; flex-wrap:wrap; align-items:center; gap:.5rem .75rem; }
[data-block="share_buttons"][hidden] { display:none; }
[data-block="share_buttons"][data-align="center"] { justify-content:center; }
[data-block="share_buttons"][data-align="end"] { justify-content:flex-end; }
[data-block="share_buttons"] .block-share-heading { font-weight:var(--share-label-weight, 600); }
[data-block="share_buttons"] .block-share-items { display:flex; flex-wrap:wrap; gap:var(--share-gap, .5rem); }
[data-block="share_buttons"] .block-share-button { display:inline-flex; align-items:center; justify-content:center; gap:.5em; min-inline-size:var(--button_size_px, 2.75rem); min-block-size:var(--button_size_px, 2.75rem); padding:0; border:1px solid currentColor; border-radius:999px; background:transparent; color:inherit; font:inherit; font-size:1rem; line-height:1; text-decoration:none; cursor:pointer; }
[data-block="share_buttons"]:not([data-display="icon"]) .block-share-button { padding-inline:1rem; }
[data-block="share_buttons"] .block-share-button[hidden] { display:none; }
[data-block="share_buttons"] .block-share-button svg { inline-size:1.2em; block-size:1.2em; flex:none; }
[data-block="share_buttons"] .block-share-button:is(:hover, :focus-visible) { background:color-mix(in srgb, currentColor 12%, transparent); }
[data-block="share_buttons"] .block-share-button:focus-visible { outline:2px solid currentColor; outline-offset:2px; }
[data-block="share_buttons"] .block-share-status { font-size:var(--share-status-size, .875rem); }
`.trim();

/** Render version from which share buttons can be filled in each service's colour and choose their shape. */
export const SHARE_VARIANT_RENDER_VERSION = 23;
/** The services' own colours; email and Copy link take the site's primary colour. */
export const SHARE_BRAND_COLORS: Readonly<Record<'facebook' | 'x' | 'linkedin', string>> = { facebook: '#1877F2', x: '#000000', linkedin: '#0A66C2' };
const SHARE_V23_CSS = `[data-block="share_buttons"][data-shape="rounded"] .block-share-button, [data-block="share_buttons"][data-variant="brand"]:not([data-shape]) .block-share-button { border-radius:.375rem; }
[data-block="share_buttons"][data-shape="square"] .block-share-button { border-radius:0; }
[data-block="share_buttons"][data-variant="brand"] .block-share-button { --share-brand:var(--color-primary); border-color:var(--share-brand); background:var(--share-brand); color:var(--color-on-primary, #fff); }
${Object.entries(SHARE_BRAND_COLORS).map(([service, color]) => `[data-block="share_buttons"][data-variant="brand"] .block-share-button[data-share="${service}"] { --share-brand:${color}; color:#fff; }`).join('\n')}
[data-block="share_buttons"][data-variant="brand"] .block-share-button:is(:hover, :focus-visible) { background:color-mix(in srgb, var(--share-brand) 85%, #000); }
[data-block="share_buttons"][data-variant="brand"] .block-share-button:focus-visible { outline-color:var(--share-brand); }`;

export const SHARE_BUTTONS_BLOCK: BlockType = {
  id: 'core/share_buttons',
  name: 'share_buttons',
  label: 'Share buttons',
  icon: 'link',
  category: 'content',
  container: false,
  parts: [
    { name: 'heading', label: 'Label', selector: '.block-share-heading', target: 'text' },
    { name: 'button', label: 'Buttons', selector: '.block-share-button', target: 'button' },
  ],
  schema: [
    { name: 'label', type: 'text', label: 'Label before the buttons' },
    { name: 'facebook', type: 'boolean', label: 'Facebook', default: true },
    { name: 'x', type: 'boolean', label: 'X', default: true },
    { name: 'linkedin', type: 'boolean', label: 'LinkedIn', default: true },
    { name: 'email', type: 'boolean', label: 'Email', default: true },
    { name: 'copy', type: 'boolean', label: 'Copy link', default: true },
    { name: 'display', type: 'select', label: 'Show', options: ['icon', 'icon_text', 'text'], option_labels: ['Icons', 'Icons and text', 'Text'], default: 'icon' },
    { name: 'align', type: 'select', label: 'Alignment', options: ['start', 'center', 'end'], default: 'start' },
    { name: 'variant', type: 'select', label: 'Look', options: ['outline', 'brand'], option_labels: ['Outline in the text colour', 'Filled in each service\'s colour'], default: 'outline', min_render_version: SHARE_VARIANT_RENDER_VERSION,
      help: 'Filled buttons use Facebook, X and LinkedIn blue or black with a white symbol; email and Copy link use the site\'s primary colour.' },
    { name: 'shape', type: 'select', label: 'Shape', options: ['pill', 'rounded', 'square'], option_labels: ['Round', 'Rounded corners', 'Square'], min_render_version: SHARE_VARIANT_RENDER_VERSION,
      help: 'Unset: round outlines and filled buttons with rounded corners.' },
    pixels('button_size_px', 'Button size (px)', 24, 80),
    { name: 'style_id', type: 'style', label: 'Style', style_target: 'container', editor_group: 'content' },
  ],
  template: '{{#share_html}}<div data-block="share_buttons" data-display="{{display}}" data-align="{{align}}"{{{share_attrs}}}>{{{share_html}}}</div>{{/share_html}}',
  styles: SHARE_STYLES,
  // Render version 23: filled buttons in each service's colour and a choice of shape (SHARE_V23_CSS).
  render_versions: [{ from: SHARE_VARIANT_RENDER_VERSION, styles: `${SHARE_STYLES}\n${SHARE_V23_CSS}` }],
  // The page's own canonical address always wins: a shared header is rendered once for many pages.
  script: `window.TyperollBlocks = window.TyperollBlocks || { register(){}, init(){} };
window.TyperollBlocks.register('core/share_buttons', function (el) {
  var canonical = document.querySelector('link[rel="canonical"]');
  var url = canonical && /^https?:/.test(canonical.href) ? canonical.href : location.href.split('#')[0];
  if (!/^https?:/.test(url)) return;
  var title = el.getAttribute('data-title') || document.title, u = encodeURIComponent(url), t = encodeURIComponent(title);
  var links = { facebook: 'https://www.facebook.com/sharer/sharer.php?u=' + u, x: 'https://x.com/intent/post?url=' + u + '&text=' + t,
    linkedin: 'https://www.linkedin.com/sharing/share-offsite/?url=' + u, email: 'mailto:?subject=' + t + '&body=' + u };
  el.querySelectorAll('a[data-share]').forEach(function (link) { var href = links[link.getAttribute('data-share')]; if (href) link.href = href; });
  var copy = el.querySelector('[data-share="copy"]'), status = el.querySelector('.block-share-status');
  if (copy && navigator.clipboard && window.isSecureContext !== false) {
    copy.hidden = false;
    copy.addEventListener('click', function () {
      navigator.clipboard.writeText(url).then(function () {
        if (!status) return;
        status.textContent = copy.getAttribute('data-done') || '';
        setTimeout(function () { status.textContent = ''; }, 4000);
      }, function () {});
    });
  }
  el.hidden = false;
});`,
  origin: 'core',
  created_at: '1970-01-01T00:00:00Z',
};

export const SHARE_BLOCK_TYPES: readonly BlockType[] = [SHARE_BUTTONS_BLOCK];
