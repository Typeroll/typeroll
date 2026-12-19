// core/embed from render version 37: reserved height and fallback content.
//
// A third-party widget arrives late or not at all: its iframe loads after the
// page, a script builds it after the visitor's browser fetched the vendor
// code, or the browser blocks it (third-party cookie or storage blocking,
// a content blocker, a host the site does not allow). Two settings keep the
// page usable:
//
//   - `reserved_height` keeps space for the widget while it loads, so the
//     content below does not jump. Empty: the tallest pixel height an iframe
//     in the HTML names (`height="600"`), when it names one. That height is
//     only kept while the iframe is missing (waiting for consent, or dropped)
//     or replaced by the fallback: an iframe on the page takes its own space,
//     and a vendor script may make it lower than its attribute once it loads.
//   - `fallback` is shown in the block's place when its iframe has not
//     loaded a few seconds after the block came into view, when the iframe
//     has no address (the published page drops addresses on hosts the site
//     does not allow), or when a script widget has drawn nothing by then.
//     The iframe is hidden while the fallback shows, and comes back if it
//     loads after all.
//
// Without a fallback the block ships no script. An embed without either
// setting and without an iframe height renders exactly as in version 36.

/** Milliseconds after the block came into view before an embed that has not loaded shows its fallback. */
export const EMBED_FALLBACK_DELAY_MS = 4000;

const LENGTH_RE = /^(\d{1,4}(?:\.\d{1,3})?)(px|rem|em|vh|svh|lvh|dvh)?$/i;
const IFRAME_RE = /<iframe\b[^>]*>/gi;
const HEIGHT_ATTRIBUTE_RE = /\sheight\s*=\s*(?:"\s*(\d{1,4})(?:px)?\s*"|'\s*(\d{1,4})(?:px)?\s*'|(\d{1,4})(?:px)?(?=[\s>/]))/i;

/** The authored reserved height as a CSS length: a number is pixels; px, rem, em and viewport units are kept. Anything else is ignored. */
export function embedReservedHeightSetting(value: unknown): string | null {
  const raw = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  const match = LENGTH_RE.exec(raw);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!(amount > 0)) return null;
  return `${match[1]}${(match[2] ?? 'px').toLowerCase()}`;
}

/** The tallest pixel height an iframe in the HTML names, as `<n>px`, or null. Percentages and other units are ignored. */
export function embedIframeHeight(html: unknown): string | null {
  if (typeof html !== 'string' || !/<iframe\b/i.test(html)) return null;
  let tallest = 0;
  for (const tag of html.match(IFRAME_RE) ?? []) {
    const match = HEIGHT_ATTRIBUTE_RE.exec(tag);
    const value = Number(match?.[1] ?? match?.[2] ?? match?.[3] ?? 0);
    if (value > tallest) tallest = value;
  }
  return tallest > 0 ? `${tallest}px` : null;
}

/** The height an embed keeps: the authored setting, otherwise its iframe's height, which applies only while the iframe is not shown. */
export function embedReservedHeight(setting: unknown, html: unknown): string | null {
  return embedReservedHeightSetting(setting) ?? embedIframeHeight(html);
}

/** True when the fallback has visible content (text or an element such as an image or a link). */
export function hasEmbedFallback(value: unknown): value is string {
  return typeof value === 'string' && /\S/.test(value.replace(/<(?!img\b|a\b|iframe\b|video\b|picture\b|svg\b)[^>]*>|&nbsp;/gi, ''));
}

/** Attributes the block root gets: the reserved height and, with a fallback, the hook for the runtime. */
export function embedRootAttributes(data: { reserved_height?: unknown; html?: unknown; fallback?: unknown }): string {
  const height = embedReservedHeight(data.reserved_height, data.html);
  const source = embedReservedHeightSetting(data.reserved_height) ? '' : '="iframe"';
  return (height ? ` data-embed-height${source} style="--embed-height:${height}"` : '')
    + (hasEmbedFallback(data.fallback) ? ' data-tr-embed-state="loading"' : '');
}

/** The fallback element, hidden until the runtime shows it; empty without fallback content. */
export function embedFallbackHtml(value: unknown): string {
  return hasEmbedFallback(value) ? `<div class="tr-embed-fallback" data-tr-embed-fallback hidden>${value}</div>` : '';
}

/**
 * Block styles of core/embed from render version 37: layout only; the fallback
 * looks like the page's own text. A height read from the iframe
 * (data-embed-height="iframe") holds only while no iframe of the embed is
 * shown, so an iframe that gets lower after it loaded leaves no empty space.
 */
export const EMBED_STYLES_V37 = `[data-block="embed"][data-embed-height]:not([data-embed-height="iframe"]) { min-height: var(--embed-height); }
[data-block="embed"][data-embed-height="iframe"]:not(:has(iframe:not([data-tr-embed-fallback] iframe))) { min-height: var(--embed-height); }
[data-block="embed"][data-embed-height="iframe"][data-tr-embed-state="fallback"] { min-height: var(--embed-height); }
[data-block="embed"][data-tr-embed-state="fallback"] iframe:not([data-tr-embed-fallback] iframe) { display: none; }
[data-block="embed"] > [data-tr-embed-fallback][hidden] { display: none; }`;

/**
 * The runtime of embeds with fallback content, shipped only on pages that have
 * one. An iframe counts as loaded when its load event fired or the browser's
 * resource timing lists its address (it may have loaded before this script
 * ran). When the resource timing buffer is full the evidence is unknown and
 * the iframe is left as it is.
 */
export const EMBED_FALLBACK_RUNTIME = String.raw`(function(){
var DELAY=${EMBED_FALLBACK_DELAY_MS},full=false;
try{performance.addEventListener('resourcetimingbufferfull',function(){full=true;});}catch(_){}
function own(el,node){for(var n=node;n&&n!==el;n=n.parentElement){if(n.hasAttribute&&n.hasAttribute('data-tr-embed-fallback'))return false;}return true;}
function frames(el){var out=[],all=el.querySelectorAll('iframe');for(var i=0;i<all.length;i++)if(own(el,all[i]))out.push(all[i]);return out;}
function timed(src){if(!src)return false;try{var list=performance.getEntriesByName(src);for(var i=0;i<list.length;i++)if(list[i].responseEnd>0)return true;}catch(_){}return false;}
function drawn(el){for(var c=el.firstElementChild;c;c=c.nextElementSibling){if(c.hasAttribute('data-tr-embed-fallback')||c.hasAttribute('data-tr-consent-placeholder')||/^(SCRIPT|TEMPLATE|STYLE|NOSCRIPT|LINK)$/.test(c.tagName))continue;if(c.offsetHeight>0)return true;}return false;}
function arm(el){
  if(el.__trEmbed)return;el.__trEmbed=true;
  var fallback=null;for(var c=el.firstElementChild;c;c=c.nextElementSibling)if(c.hasAttribute('data-tr-embed-fallback'))fallback=c;
  if(!fallback)return;
  var loaded=false,timer=null;
  function show(on){fallback.hidden=!on;el.setAttribute('data-tr-embed-state',on?'fallback':'loaded');}
  function onload(e){var f=e.target;if(f.getAttribute('src')){loaded=true;if(timer){clearTimeout(timer);timer=null;}show(false);}}
  function watch(f){if(f.__trEmbed)return;f.__trEmbed=true;f.addEventListener('load',onload);}
  function blocked(){var fs=frames(el);if(!fs.length)return false;for(var i=0;i<fs.length;i++)if(fs[i].getAttribute('src')||fs[i].hasAttribute('srcdoc'))return false;return true;}
  function decide(){timer=null;if(loaded)return;var fs=frames(el);
    if(!fs.length){show(!drawn(el));return;}
    for(var i=0;i<fs.length;i++){if(timed(fs[i].src)){loaded=true;show(false);return;}}
    if(full)return;show(true);}
  frames(el).forEach(watch);
  if(window.MutationObserver)new MutationObserver(function(){frames(el).forEach(watch);}).observe(el,{childList:true,subtree:true});
  if(blocked()){show(true);return;}
  function start(){if(!timer&&!loaded)timer=setTimeout(decide,DELAY);}
  if(window.IntersectionObserver){var io=new IntersectionObserver(function(entries){for(var i=0;i<entries.length;i++)if(entries[i].isIntersecting){io.disconnect();start();return;}},{rootMargin:'200px'});io.observe(el);}else start();
}
var els=document.querySelectorAll('[data-block="embed"][data-tr-embed-state]');
for(var i=0;i<els.length;i++){(function(el){
  if(el.querySelector('template[data-tr-consent-embed-content]')){el.addEventListener('typeroll:consent-embed',function(){arm(el);});return;}
  arm(el);
})(els[i]);}
})();`;
