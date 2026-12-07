/**
 * A preview without block scripts (the editor canvas serves `script-src
 * 'none'`) still shows the layout those scripts give the published page.
 *
 * Some blocks render a fallback until their script marks them
 * `data-enhanced`: the block menu shows its links instead of the menu button
 * that phones get, and before-and-after shows two pictures side by side
 * instead of the slider. In a script-free preview the editor's phone width then
 * showed a header the published page never has (links squeezed beside the
 * site name, broken inside words). Marking those blocks as their script would
 * gives the published layout; their buttons do nothing here.
 *
 * A block menu the canvas can edit (annotated with `data-block-id`) is left
 * alone, so its links stay reachable. A before-and-after block is marked also
 * then: its halves stay selectable, each where it shows.
 */
const ENHANCED_BY_SCRIPT: Readonly<Record<string, { value: string; editable: boolean }>> = {
  navigation_menu: { value: 'true', editable: false },
  before_after: { value: '', editable: true },
};

const START_TAG = /<(nav|figure)(\s(?:[^>"']|"[^"]*"|'[^']*')*?)(\s*\/?)>/gi;

export function withScriptEnhancedLayout(html: string): string {
  if (!html.includes('data-block="navigation_menu"') && !html.includes('data-block="before_after"')) return html;
  return html.replace(START_TAG, (tag, name: string, attributes: string, close: string) => {
    const block = /\sdata-block="([a-z_]+)"/.exec(attributes)?.[1];
    const enhancement = block && Object.hasOwn(ENHANCED_BY_SCRIPT, block) ? ENHANCED_BY_SCRIPT[block] : undefined;
    if (!enhancement || /\sdata-enhanced(?=[\s=]|$)/.test(attributes)) return tag;
    if (!enhancement.editable && /\sdata-block-id(?=[\s=]|$)/.test(attributes)) return tag;
    return `<${name}${attributes} data-enhanced="${enhancement.value}"${close}>`;
  });
}
