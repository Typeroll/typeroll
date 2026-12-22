// Plain JavaScript, so that the publication projection (scripts/lib/static-publication.mjs) checks colours with the same rules as the CMS and the renderer.
export const PALETTE_TOKENS = ['primary', 'secondary', 'accent', 'background', 'surface', 'surface_hover', 'text', 'text_light'];
export const ON_COLOR_TOKENS = ['on_primary', 'on_secondary', 'on_accent'];
export const COLOR_TOKENS = [...PALETTE_TOKENS, ...ON_COLOR_TOKENS];
/** Colour keywords validColor accepts as written. */
const COLOR_KEYWORDS = ['transparent', 'inherit', 'currentColor', 'black', 'white', 'red', 'green', 'blue', 'yellow', 'magenta', 'cyan', 'gray', 'grey', 'orange', 'purple', 'navy', 'teal', 'lime', 'silver', 'maroon', 'olive', 'aqua', 'fuchsia'];
const HEX = /^#(?:[a-f0-9]{3}|[a-f0-9]{4}|[a-f0-9]{6}|[a-f0-9]{8})$/i;
const RGB = /^(?:rgb|rgba|hsl|hsla)\(\s*[0-9.%\s,/+-]+\)$/i;
const COLOR_VAR = /^var\(--color-[a-z][a-z0-9-]*(?:,\s*(?:#[a-f0-9]{3,8}|transparent|currentColor))?\)$/i;
/** A restricted colour expression grammar; never accepts declarations or URLs. */
export function validColor(value) {
  if (typeof value !== 'string') return false;
  if (COLOR_TOKENS.includes(value) || HEX.test(value) || COLOR_VAR.test(value)) return true;
  if (RGB.test(value)) {
    const channels = value.slice(value.indexOf('(') + 1, -1).trim().split(/[\s,/]+/);
    return [3, 4].includes(channels.length) && channels.every(channel => /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)%?$/.test(channel));
  }
  if (COLOR_KEYWORDS.includes(value)) return true;
  const mix = value.match(/^color-mix\(in (?:srgb|oklab|oklch),\s*(.+)\)$/);
  if (!mix) return false;
  let depth = 0, split = -1;
  for (let i = 0; i < mix[1].length; i++) {
    if (mix[1][i] === '(') depth++;
    if (mix[1][i] === ')') depth--;
    if (mix[1][i] === ',' && depth === 0) { if (split !== -1) return false; split = i; }
    if (depth < 0) return false;
  }
  if (depth !== 0 || split < 0) return false;
  return [mix[1].slice(0, split), mix[1].slice(split + 1)].every(part => {
    const color = part.trim().replace(/\s+(?:100|\d{1,2}(?:\.\d+)?)%$/, '');
    return !COLOR_TOKENS.includes(color) && !color.startsWith('color-mix') && validColor(color);
  });
}
/**
 * A colour of the site's own palette: a key of `SiteSettings.colors` other
 * than the theme colours, such as `blush`. Lowercase letters, digits and
 * underscores; written as `--color-<key>` with dashes, like `text_light`.
 */
export const OWN_COLOR_KEY_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;
/** Names platform CSS derives from the palette (`--color-bg`, `--color-border` …): an own colour would overwrite them. */
const DERIVED_COLOR_NAMES = ['bg', 'bg_subtle', 'border', 'primary_fg', 'secondary_fg', 'accent_fg'];

/** Why `key` cannot name a colour of the site's own palette, or null. Theme colour keys are not own colours. */
export function ownColorKeyError(key) {
  if (!OWN_COLOR_KEY_PATTERN.test(key)) return `colors.${key}: a colour name must start with a lowercase letter and hold only lowercase letters, digits and underscores (at most 40 characters)`;
  if (COLOR_TOKENS.includes(key)) return `colors.${key} is a theme colour, not a colour of your own`;
  if (COLOR_KEYWORDS.includes(key) || DERIVED_COLOR_NAMES.includes(key)) return `colors.${key}: "${key}" is reserved (a CSS colour name or a colour Typeroll derives); choose another name`;
  return null;
}
