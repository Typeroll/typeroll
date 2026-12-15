import { KEYBOARD_FOCUS_RING_RENDER_VERSION, resolveRenderVersion } from './render-version.js';

/**
 * Remembers whether the visitor last used a pointer (a tap or a click) or the
 * keyboard, on `<html data-tr-input="pointer|keyboard">` (render version 36).
 *
 * Browsers show a focus ring (`:focus-visible`) on an element a script
 * focuses, even right after a tap: a menu link that a closing dialog returns
 * focus to, a menu button, a dialog's close button. While the attribute says
 * pointer, platform CSS hides those rings (POINTER_FOCUS_RING_CSS in
 * content-well.ts); the first key press brings them back. Focus itself still
 * moves, so screen readers land where they should, and keyboard users always
 * see the ring. Without the script (or before any input) nothing changes.
 */
export const INPUT_MODALITY_RUNTIME_JS = `(function(){var root=document.documentElement;function mark(mode){if(root.getAttribute("data-tr-input")!==mode)root.setAttribute("data-tr-input",mode);}
addEventListener("pointerdown",function(){mark("pointer");},true);
addEventListener("keydown",function(e){if(e.metaKey||e.ctrlKey||e.altKey)return;mark("keyboard");},true);})();`;

/** The input-modality runtime for a site at `renderVersion`, or an empty string before version 36. */
export function inputModalityRuntime(renderVersion: unknown): string {
  return resolveRenderVersion(renderVersion) >= KEYBOARD_FOCUS_RING_RENDER_VERSION ? INPUT_MODALITY_RUNTIME_JS : '';
}
