// Blocks that a script enhances take their enhanced size from the first paint.
//
// On a slow connection the browser paints the part of a page it has parsed
// before the block scripts at the end of <body> run. A Block menu that folds
// into its menu button on small screens was shown unfolded until then (its
// fallback without JavaScript) and then collapsed: on a phone a 705 px menu
// shrank to a 44 px button and the page below it jumped (layout shift 0.84).
// Tabs likewise showed every panel until their script hid all but one, and a
// search block was empty until its script mounted the search field.
//
// A page whose blocks have scripts sets `data-tr-js` on <html> from <head>,
// before anything is painted, and block CSS lays such blocks out as enhanced
// while the attribute is there. A block whose script cannot enhance it (a
// browser without the needed features, missing parts, a script that failed)
// is marked `data-enhanced="false"` and falls back to the layout without
// JavaScript, so its links stay reachable. Without JavaScript nothing changes.

/** The attribute on <html> that says the page's block scripts will run. */
export const BLOCK_SCRIPTS_FLAG = 'data-tr-js';

/**
 * Blocks laid out as enhanced while `data-tr-js` is set, each with the
 * attribute its script sets once it has enhanced the block. A block of these
 * that is not enhanced once the page is parsed (its script did not run or
 * returned early) gets `data-enhanced="false"`.
 */
export const EARLY_ENHANCED_BLOCKS: Readonly<Record<string, string>> = {
  navigation_menu: '[data-enhanced="true"]',
  navigation: '[data-enhanced="true"]',
  tabs: '[data-ready]',
  search: '[data-tr-search-init]',
};

/** For block CSS: matches while the page's block scripts are expected and this block has not given up. */
export const EXPECTS_ENHANCEMENT = `:where([${BLOCK_SCRIPTS_FLAG}] *):not([data-enhanced="false"])`;

const unenhanced = Object.entries(EARLY_ENHANCED_BLOCKS).map(([name, enhanced]) => `[data-block="${name}"]:not(${enhanced})`).join(',');

/**
 * Inline in <head> of a page with block scripts. DOMContentLoaded fires after
 * the inline block scripts at the end of <body> ran, so a block that is still
 * not enhanced then never will be.
 */
export const BLOCK_SCRIPTS_FLAG_JS = `(function(){var d=document;d.documentElement.setAttribute("${BLOCK_SCRIPTS_FLAG}","");d.addEventListener("DOMContentLoaded",function(){var n=d.querySelectorAll('${unenhanced}');for(var i=0;i<n.length;i++)n[i].setAttribute("data-enhanced","false")})})();`;
