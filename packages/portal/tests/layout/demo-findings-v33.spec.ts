// Render version 33 (demo build findings): a plain section after a section
// with no vertical padding that ends in a full-bleed hero keeps its top
// padding; block buttons take the site's button styles; paragraphs in a
// component's text are spaced; a hero heading follows its heading role on a
// phone; a Block menu lays its links and button out in one row. Version 32
// keeps its geometry.
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  buildCoreBlockRegistry, collectBlockAssets, contentWellCss, defaultSiteSettings, getPartialCompositionStarter, platformLayer,
  PLATFORM_LAYER_ORDER_CSS, renderBlocks, resolveBreakpointWidths, siteStylesCss, siteThemeCss, STANDARD_STYLES,
  type Block, type Menu, type RenderBlocksOptions,
} from '@typeroll/shared';

const registry = buildCoreBlockRegistry();
const styles = (name: string) => readFileSync(fileURLToPath(new URL(`../../../site-template/src/styles/${name}`, import.meta.url)), 'utf8');
const breakpoints = resolveBreakpointWidths();
// The block runtime finds each scripted block by its type, as the site's runtime does.
const RUNTIME = `window.TyperollBlocks = { register(id, init) { document.querySelectorAll('[data-block-type="' + id + '"]').forEach(init); }, init() {} };`;

/** A page with the standard style library, as a new site has it. */
function html(blocks: Block[], version: number, options: Partial<RenderBlocksOptions> = {}): string {
  const settings = { ...defaultSiteSettings, render_version: version };
  const assets = collectBlockAssets(blocks, registry, { renderVersion: version, siteStyles: { styles: STANDARD_STYLES, breakpoints } });
  const library = siteStylesCss(STANDARD_STYLES, { colors: settings.colors, breakpoints, renderVersion: version });
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>${PLATFORM_LAYER_ORDER_CSS}\n${platformLayer('reset', styles('reset.css'), version)}\n${platformLayer('base', styles('global.css'), version)}</style>
<style>${platformLayer('tokens', siteThemeCss(settings), version)}\n${platformLayer('content', contentWellCss(version), version)}</style><style>${assets.css}</style>
<style>${platformLayer('styles', library, version)}</style></head>
<body><main class="page-content page-content--blocks">${renderBlocks(blocks, { registry, renderVersion: version, context: { site: { language: 'sv', name: 'Demo AB' }, page: { title: 'Hem', path: '/' } }, ...options })}</main>
<script>${RUNTIME}\n${assets.js}</script></body></html>`;
}

const PHOTO = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><rect width="1600" height="900" fill="#203040"/></svg>')}`;
const hero = (data: Record<string, unknown> = {}): Block => ({ id: 'hero', type: 'core/hero', data: {
  heading: 'Ergonomi som håller', subheading: '<p>Vi hjälper er.</p>', primary_label: 'Boka', primary_url: '/boka/', secondary_label: 'Läs mer', secondary_url: '/om/', ...data,
} });
const text = (id: string): Block => ({ id, type: 'core/text', data: { text: '<p>Text efter hjälten.</p>' } });

test.setTimeout(60_000);

test('a section after a section that ends in a full-bleed hero keeps its top padding', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 800 });
  const blocks: Block[] = [
    { id: 'band', type: 'core/section', data: { padding_y: 'none' }, children: [hero()] },
    { id: 'after', type: 'core/section', data: {}, children: [text('t')] },
  ];
  const paddingTop = () => page.locator('[data-block="section"]').nth(1).evaluate(element => parseFloat(getComputedStyle(element).paddingTop));
  await page.setContent(html(blocks, 33));
  expect(await paddingTop()).toBeGreaterThan(16);
  await page.setContent(html(blocks, 32));
  expect(await paddingTop()).toBe(0);
});

test('hero buttons and primary and secondary Button blocks take the site button styles', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 800 });
  const blocks: Block[] = [
    hero(),
    { id: 'b1', type: 'core/button', data: { label: 'Primär', href: '/a/', variant: 'primary' } },
    { id: 'b2', type: 'core/button', data: { label: 'Sekundär', href: '/b/', variant: 'secondary' } },
    { id: 'b3', type: 'core/button', data: { label: 'Kontur', href: '/c/', variant: 'ghost' } },
  ];
  const look = (selector: string) => page.locator(selector).first().evaluate(element => {
    const style = getComputedStyle(element);
    return { padding: `${style.paddingTop} ${style.paddingLeft}`, radius: style.borderTopLeftRadius, border: style.borderTopWidth, shadow: style.boxShadow, background: style.backgroundColor };
  });
  await page.setContent(html(blocks, 33));
  // Standard Primary button: padding .75rem 1.25rem, radius .5rem; Secondary: a 1px border and no inset outline.
  expect(await look('.block-btn-primary')).toMatchObject({ padding: '12px 20px', radius: '8px' });
  expect(await look('.block-btn-secondary')).toMatchObject({ border: '1px', shadow: 'none' });
  expect(await look('[data-variant="primary"] .block-button-link')).toMatchObject({ padding: '12px 20px', radius: '8px' });
  expect(await look('[data-variant="secondary"] .block-button-link')).toMatchObject({ border: '1px', background: 'rgba(0, 0, 0, 0)' });
  const ghost33 = await look('[data-variant="ghost"] .block-button-link');

  await page.setContent(html(blocks, 32));
  expect((await look('.block-btn-primary')).padding).not.toBe('12px 20px');
  expect((await look('.block-btn-secondary')).shadow).toContain('inset');
  expect((await look('[data-variant="secondary"] .block-button-link')).background).not.toBe('rgba(0, 0, 0, 0)');
  // An outline Button keeps its own look in both versions.
  expect(await look('[data-variant="ghost"] .block-button-link')).toEqual(ghost33);
});

test('a full-image hero keeps its secondary button light with the site style', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 800 });
  const blocks = [hero({ layout: 'full-image', image: PHOTO })];
  await page.setContent(html(blocks, 33));
  const colors = await page.evaluate(() => ({
    button: getComputedStyle(document.querySelector('.block-btn-secondary')!).color,
    heading: getComputedStyle(document.querySelector('.block-hero-heading')!).color,
  }));
  expect(colors.button).toBe(colors.heading);
});

test('paragraphs in a feature row text are spaced like a Text block', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 800 });
  const row: Block = { id: 'row', type: 'core/feature_row', data: { heading: 'Så jobbar vi', text: '<p>Först lyssnar vi.</p><p>Sedan bygger vi.</p>', image: PHOTO } };
  const gap = () => page.evaluate(() => {
    const [first, second] = document.querySelectorAll('.block-frow-text > p');
    return Math.round(second!.getBoundingClientRect().top - first!.getBoundingClientRect().bottom);
  });
  await page.setContent(html([row], 33));
  const spaced = await gap();
  await page.setContent(html([row], 32));
  const before = await gap();
  expect(spaced).toBeGreaterThanOrEqual(12);
  expect(spaced).toBeGreaterThan(before);
});

test('a hero heading on a phone takes the H1 role size and weight; version 32 caps it at 9% of the hero', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const heading = () => page.evaluate(() => {
    const element = document.querySelector<HTMLElement>('.block-hero-heading')!;
    const probe = document.createElement('div');
    probe.style.cssText = 'font-size:var(--type-h1, 1.75rem);font-weight:var(--h1-weight, 700);position:absolute';
    document.body.append(probe);
    const role = getComputedStyle(probe);
    const hero = document.querySelector<HTMLElement>('[data-block="hero"]')!;
    return { size: parseFloat(getComputedStyle(element).fontSize), weight: getComputedStyle(element).fontWeight, roleSize: parseFloat(role.fontSize), roleWeight: role.fontWeight, heroWidth: hero.getBoundingClientRect().width };
  });
  await page.setContent(html([hero()], 33));
  const v33 = await heading();
  expect(v33.size).toBeCloseTo(v33.roleSize, 1);
  expect(v33.weight).toBe(v33.roleWeight);
  await page.setContent(html([hero()], 32));
  const v32 = await heading();
  expect(v32.size).toBeLessThanOrEqual(Math.max(24, v32.heroWidth * 0.09) + 0.5);
});

const menu = (labels: string[]): Menu => ({ id: 'main', name: 'Huvudmeny', locations: ['primary'], items: labels.map(label => ({ id: label, type: 'url' as const, href: `/${label.toLowerCase()}/`, label })) });
/** The Starter header with a "Kontakta oss" button after the desktop links, as the demo built it. */
function header(version: number): Block[] {
  const blocks = getPartialCompositionStarter('header', { links: [], renderVersion: version });
  const visit = (list: Block[]) => {
    for (const block of list) {
      if (block.type === 'core/navigation_menu') block.slots![0]!.push({ id: 'cta', type: 'core/button', data: { label: 'Kontakta oss', href: '/kontakt/' } });
      if (block.children) visit(block.children);
    }
  };
  visit(blocks);
  return blocks;
}
const links = { menuSource: { menus: [menu(['Tjänster', 'Om oss', 'Kunder'])], pages: () => [] } };

test('a Block menu lays its links and button out in one row on a desktop', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const layout = () => page.evaluate(() => {
    const list = document.querySelector('[data-block="navigation_menu"] > .block-menu-content [data-block="navigation_links"]')!.getBoundingClientRect();
    const button = document.querySelector('[data-block="navigation_menu"] > .block-menu-content .block-button-link')!.getBoundingClientRect();
    const label = document.querySelector('[data-block="navigation_menu"] > .block-menu-content .block-button-link')!;
    const range = document.createRange();
    range.selectNodeContents(label);
    return { centres: Math.abs((list.top + list.bottom) / 2 - (button.top + button.bottom) / 2), buttonBelowLinks: button.top >= list.bottom, labelLines: new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size };
  });
  await page.setContent(html(header(33), 33, links));
  await expect(page.locator('[data-block="navigation_menu"]')).toHaveAttribute('data-enhanced', 'true');
  const v33 = await layout();
  expect(v33.buttonBelowLinks).toBe(false);
  expect(v33.centres).toBeLessThan(4);
  expect(v33.labelLines).toBe(1);
  await page.setContent(html(header(32), 32, links));
  expect((await layout()).buttonBelowLinks).toBe(true);
});

test('the header with a button has no horizontal overflow on a 375px phone', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.setContent(html(header(33), 33, links));
  await expect(page.locator('[data-block="navigation_menu"]')).toHaveAttribute('data-enhanced', 'true');
  await expect(page.locator('[data-block="navigation_menu"] > .block-menu-open')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
