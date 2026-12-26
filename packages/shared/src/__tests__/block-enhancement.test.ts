// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import {
  BLOCK_SCRIPTS_FLAG,
  BLOCK_SCRIPTS_FLAG_JS,
  EARLY_ENHANCED_BLOCKS,
  EXPECTS_ENHANCEMENT,
  LATEST_RENDER_VERSION,
  blockOutputForVersion,
  buildCoreBlockRegistry,
  renderBlock,
} from '../index';
import type { Block } from '../index';

// A page whose block scripts will run lays the blocks they enhance out as
// enhanced from the first paint (block-enhancement.ts). A Block menu on a
// phone otherwise showed its 705 px unfolded fallback until the scripts at the
// end of <body> ran and then shrank to a 44 px button.
const registry = buildCoreBlockRegistry();

afterEach(() => {
  document.documentElement.removeAttribute(BLOCK_SCRIPTS_FLAG);
  document.body.innerHTML = '';
});

/** Runs a block's script on the elements of that type, as the page's TyperollBlocks.init does. */
function runBlockScript(type: string, version = LATEST_RENDER_VERSION) {
  const { script } = blockOutputForVersion(registry.get(type)!, version);
  const registered: Record<string, (el: HTMLElement) => void> = {};
  (window as unknown as { TyperollBlocks: unknown }).TyperollBlocks = { register: (id: string, init: (el: HTMLElement) => void) => { registered[id] = init; }, init() {} };
  new Function(script)();
  document.querySelectorAll<HTMLElement>(`[data-block-type="${type}"]`).forEach(el => { try { registered[type]!(el); } catch { /* a failing script is what the fallback is for */ } });
}

describe('the flag that block scripts will run', () => {
  it('marks <html> at once and gives up on blocks still not enhanced once the page is parsed', () => {
    document.body.innerHTML = `
      <nav data-block="navigation_menu" id="menu-done" data-enhanced="true"></nav>
      <nav data-block="navigation_menu" id="menu-missed"></nav>
      <nav data-block="navigation" id="nav-missed"></nav>
      <div data-block="tabs" id="tabs-done" data-ready></div>
      <div data-block="tabs" id="tabs-missed"></div>
      <div data-block="search" id="search-done" data-tr-search-init="1"></div>
      <div data-block="search" id="search-missed"></div>
      <div data-block="hero" id="other"></div>`;
    new Function(BLOCK_SCRIPTS_FLAG_JS)();
    expect(document.documentElement.hasAttribute(BLOCK_SCRIPTS_FLAG)).toBe(true);
    document.dispatchEvent(new Event('DOMContentLoaded'));
    const enhanced = (id: string) => document.getElementById(id)!.getAttribute('data-enhanced');
    expect(['menu-done', 'tabs-done', 'search-done'].map(enhanced)).toEqual(['true', null, null]);
    expect(['menu-missed', 'nav-missed', 'tabs-missed', 'search-missed'].map(enhanced)).toEqual(['false', 'false', 'false', 'false']);
    expect(enhanced('other')).toBeNull();
  });

  it('covers every block whose CSS lays it out as enhanced early', () => {
    expect(Object.keys(EARLY_ENHANCED_BLOCKS).sort()).toEqual(['navigation', 'navigation_menu', 'search', 'tabs']);
  });
});

describe('block CSS while the scripts are expected', () => {
  // A bug fix that restores the intended layout, so every render version gets it.
  it.each([1, 16, 31, LATEST_RENDER_VERSION])('folds menus, picks one tab and keeps the search field free at render version %i', version => {
    const css = (type: string) => blockOutputForVersion(registry.get(type)!, version).styles;
    expect(css('core/navigation_menu')).toContain(`[data-collapse="1024"]:is([data-enhanced="true"],${EXPECTS_ENHANCEMENT}) > :is(.block-menu-content,.block-menu-mobile) { display:none; }`);
    expect(css('core/navigation')).toContain(`:is([data-enhanced="true"],${EXPECTS_ENHANCEMENT}) .block-navigation-toggle { display: flex; }`);
    expect(css('core/tabs')).toContain(`[data-block="tabs"][data-initial="2"]${EXPECTS_ENHANCEMENT}:not([data-ready])>.block-tabs-content>.block-tabs-panels>.block-tabs-panel:not(:nth-child(3)){display:none}`);
    expect(css('core/tabs')).toContain(`[data-block="tabs"]:is([data-ready],${EXPECTS_ENHANCEMENT})[data-collapse="768"]:not([data-collapse-mode="panels"])>.block-tabs-toggle{display:flex;width:100%}`);
    expect(css('core/search')).toContain(`[data-block="search"]${EXPECTS_ENHANCEMENT} .block-search-mount:empty { min-block-size: calc(64px * var(--pagefind-ui-scale, 0.8)); }`);
  });
});

describe('the tab a page opens first', () => {
  const text = (value: string) => [{ id: `t-${value}`, type: 'core/text', data: { content: `<p>${value}</p>` } }];
  const tabs = (data: Record<string, unknown>, slots: unknown[][]) => renderBlock({ id: 'tabs', type: 'core/tabs', data, slots } as Block, { registry });
  const initial = (html: string) => html.match(/data-initial="([^"]*)"/)?.[1];

  it('is the default tab when it has a panel', () => {
    expect(initial(tabs({ default_open: 2, labels: [{ label: 'A' }, { label: 'B' }, { label: 'C' }] }, [text('a'), text('b'), text('c')]))).toBe('2');
  });

  it('is the first tab with a panel when the default has none, as the script picks it', () => {
    expect(initial(tabs({ default_open: 0, labels: [{ label: 'Link', href: '/x' }, { label: 'B' }, { label: 'C' }] }, [[], text('b'), text('c')]))).toBe('1');
    expect(initial(tabs({ default_open: 5, labels: [{ label: 'A' }, { label: 'B' }] }, [text('a'), text('b')]))).toBe('0');
  });

  it('is empty when there are only links: the script then hides no panel', () => {
    expect(initial(tabs({ labels: [{ label: 'Link', href: '/x' }] }, []))).toBe('');
  });
});

describe('scripts that cannot enhance their block', () => {
  it('leave a Block menu unfolded when the browser has no modal dialogs', () => {
    const html = renderBlock({ id: 'menu', type: 'core/navigation_menu', data: { collapse_below: '1024' }, slots: [] } as Block, { registry });
    document.body.innerHTML = html;
    document.querySelector('dialog')?.remove();
    runBlockScript('core/navigation_menu');
    expect(document.querySelector('[data-block="navigation_menu"]')!.getAttribute('data-enhanced')).toBe('false');
  });

  it('leave tabs without choices as they are', () => {
    document.body.innerHTML = renderBlock({ id: 'tabs', type: 'core/tabs', data: {}, slots: [] } as Block, { registry });
    runBlockScript('core/tabs');
    expect(document.querySelector('[data-block="tabs"]')!.getAttribute('data-enhanced')).toBe('false');
  });
});

describe('when the search field is fetched', () => {
  // Pagefind's script and stylesheet competed with the page's first picture
  // and fonts when they were fetched as soon as the page was parsed.
  const asked = () => [document.querySelectorAll('script[src="/pagefind/pagefind-ui.js"]').length, document.querySelectorAll('link[href="/pagefind/pagefind-ui.css"]').length];
  const mountSearch = (version: number) => {
    document.body.innerHTML = '<div data-block="search" data-block-type="core/search" data-placeholder="Sök"><div class="block-search-mount"></div></div>';
    Object.defineProperty(document, 'readyState', { configurable: true, get: () => 'loading' });
    runBlockScript('core/search', version);
    return document.querySelector<HTMLElement>('[data-block="search"]')!;
  };
  afterEach(() => { delete (document as unknown as { readyState?: string }).readyState; document.head.querySelectorAll('link[href^="/pagefind/"]').forEach(link => link.remove()); });

  it.each([1, 16, LATEST_RENDER_VERSION])('waits until the page has loaded at render version %i, and keeps the field free meanwhile', async version => {
    const el = mountSearch(version);
    // Marked at once, so the page keeps the height of the field free and does not fall back.
    expect(el.dataset.trSearchInit).toBe('1');
    expect(asked()).toEqual([0, 0]);
    window.dispatchEvent(new Event('load'));
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(asked()).toEqual([1, 1]);
  });

  it('fetches it at once, and only once, for a visitor who reaches for the field first', async () => {
    const el = mountSearch(LATEST_RENDER_VERSION);
    el.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(asked()).toEqual([1, 1]);
    el.dispatchEvent(new Event('focusin', { bubbles: true }));
    window.dispatchEvent(new Event('load'));
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(asked()).toEqual([1, 1]);
  });
});
