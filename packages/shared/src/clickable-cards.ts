/**
 * Clickable cards (render version 26).
 *
 * A container that is a direct child of a grid is a card. When everything
 * that links inside it goes to one address, the whole card opens that
 * address: one of its own links is marked `data-card-link` and stretched over
 * the card with a `::after` layer (the "stretched link" pattern). No link is
 * added or wrapped, so keyboard and screen reader users meet the same links
 * as before, and nothing needs script.
 *
 * A card stays as it was when it links to two or more addresses, links
 * nowhere, is itself a link (`tag: "a"`), holds a clickable card of its own,
 * holds form fields or a player or embedded frame, or sets
 * `clickable: "off"`. Buttons and other focusable controls in a clickable
 * card are lifted above the layer and keep working.
 */

/** Interactive content a card cannot sit over: clicks between fields or on a player must not navigate. */
const BLOCKING_CONTENT = /<(?:form|input|select|textarea|iframe|object|embed|audio)\b|<video\b[^>]*\scontrols\b/i;
const ANCHOR = /<a\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
const HREF = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
const CLASS = /\sclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i;

function decodeHref(raw: string): string {
  return raw.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
}

/**
 * Marks the link that makes a card clickable, or returns null when the card
 * stays as it is. `childrenHtml` is the card's rendered content.
 */
export function clickableCardContent(childrenHtml: string): string | null {
  if (childrenHtml.includes('data-clickable-card') || BLOCKING_CONTENT.test(childrenHtml)) return null;
  const links: Array<{ index: number; length: number; image: boolean }> = [];
  const destinations = new Set<string>();
  for (const match of childrenHtml.matchAll(ANCHOR)) {
    const attrs = match[1] ?? '';
    const href = HREF.exec(attrs);
    if (!href) continue;
    destinations.add(decodeHref(href[1] ?? href[2] ?? href[3] ?? ''));
    if (destinations.size > 1) return null;
    const cls = CLASS.exec(attrs);
    links.push({ index: match.index!, length: 2, image: /(?:^|\s)block-image-link(?:\s|$)/.test(cls?.[1] ?? cls?.[2] ?? '') });
  }
  if (destinations.size !== 1 || destinations.has('')) return null;
  // An image link sits in a frame that may clip; prefer a text or button link.
  const chosen = links.find(link => !link.image) ?? links[0]!;
  const at = chosen.index + chosen.length;
  return `${childrenHtml.slice(0, at)} data-card-link${childrenHtml.slice(at)}`;
}

/**
 * Card styles, shipped with the grid from render version 26. The card is the
 * containing block of the stretched layer; buttons and focusable controls sit
 * above it. Positions use zero specificity so a block's own position wins.
 */
export const CLICKABLE_CARD_CSS = `
/* Clickable cards (render version 26) */
:where([data-clickable-card]) { position:relative; }
[data-clickable-card] { isolation:isolate; }
[data-clickable-card] a[data-card-link]::after { content:""; position:absolute; inset:0; z-index:1; }
:where([data-clickable-card] :is(button, summary, [role="button"], [tabindex]:not([tabindex="-1"]))) { position:relative; z-index:2; }
[data-clickable-card]:has(a[data-card-link]:focus-visible) { outline:2px solid currentColor; outline-offset:3px; }
@media (prefers-reduced-motion: no-preference) {
  [data-clickable-card]:has(a[data-card-link]:focus-visible) [data-block="image"][data-hover-zoom] .block-image-frame img { scale:var(--hover-zoom); }
}
@media (prefers-reduced-motion: no-preference) and (hover: hover) {
  [data-clickable-card]:hover [data-block="image"][data-hover-zoom] .block-image-frame img { scale:var(--hover-zoom); }
}`.trim();

/** Editor canvas only: clicks on a card reach the block under the pointer, so it can be selected. */
export const CLICKABLE_CARD_EDITOR_CSS = '[data-clickable-card] a[data-card-link]::after{pointer-events:none}';
