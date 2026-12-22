// The Site logo's hover animation in Chromium and WebKit: it plays whole
// frames forward and backward, also when it is interrupted, stands still where
// it should, and takes the same space as the ordinary logo image.
import { test, expect, chromium, webkit, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';
import {
  buildCoreBlockRegistry, buildMediaLookup, collectBlockAssets, defaultSiteSettings, LATEST_RENDER_VERSION, platformLayer, PLATFORM_LAYER_ORDER_CSS,
  renderBlocks, siteThemeCss, transformBodyForSeo, type Block,
} from '@typeroll/shared';
import { FRAME_COLOURS, lampLogo } from '../../../shared/src/__tests__/animated-logo-fixture';

const registry = buildCoreBlockRegistry();
const FRAMES = 6, WIDTH = 160, HEIGHT = 40;
const ANIMATION = '/api/media/lamp.svg';
const svg = lampLogo({ frames: FRAMES, hidden: true });
const image = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
const logo = (id: string, data: Record<string, unknown> = {}): Block => ({ id, type: 'template/site_logo', data: { image, height_px: HEIGHT, hover_animation: ANIMATION, hover_duration_ms: 1200, ...data } });

function documentHtml(options: { header?: Block[]; body?: Block[]; footer?: Block[]; motion?: string; version?: number; css?: string } = {}): string {
  const version = options.version ?? LATEST_RENDER_VERSION;
  const lookup = buildMediaLookup([{ id: 'lamp', filename: 'lamp.svg', cdn_url: ANIMATION, created_at: '', logo_animation_svg: svg }]);
  const parts = { header: options.header ?? [logo('logo')], body: options.body ?? [], footer: options.footer ?? [] };
  const render = (blocks: Block[], chrome?: 'header' | 'footer') => transformBodyForSeo(renderBlocks(blocks, { registry, renderVersion: version, context: { site: { name: 'Lamp & Co', ...(options.motion ? { motion: options.motion } : {}) } } } as never),
    lookup, chrome ? { leadingImage: false, chrome } : { renderVersion: version });
  return `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width"><style>${PLATFORM_LAYER_ORDER_CSS}
${platformLayer('reset', '*{box-sizing:border-box;margin:0}', version)}\n${platformLayer('tokens', siteThemeCss({ ...defaultSiteSettings, render_version: version }), version)}</style>
<style>${collectBlockAssets([...parts.header, ...parts.body, ...parts.footer], registry, { renderVersion: version }).css}</style><style>body{padding:20px;color:#a01060}${options.css ?? ''}</style></head>
<body><a href="#skip" id="skip">Skip</a><header>${render(parts.header, 'header')}</header><main style="padding-top:60px">${render(parts.body)}<p id="below">Below</p></main><footer>${render(parts.footer, 'footer')}</footer></body></html>`;
}

/** The frame in view, as a fraction when the strip stands between two. */
const frameNow = (page: Page, scope = 'header') => page.locator(`${scope} .tr-logo-strip`).evaluate((strip, width) => {
  const matrix = getComputedStyle(strip).transform;
  return matrix === 'none' ? 0 : -new DOMMatrix(matrix).m41 / width + 0;
}, WIDTH);

/** Every frame the strip shows from now until it has stood still for a while. */
const watch = (page: Page) => page.evaluate(width => new Promise<{ frames: number[]; ms: number }>(done => {
  const strip = document.querySelector('header .tr-logo-strip')!, frames: number[] = [], started = performance.now();
  let changed = started;
  const look = () => {
    const matrix = getComputedStyle(strip).transform, frame = matrix === 'none' ? 0 : -new DOMMatrix(matrix).m41 / width + 0;
    if (frame !== frames.at(-1)) { frames.push(frame); changed = performance.now(); }
    if (performance.now() - changed > 500) done({ frames, ms: changed - started }); else requestAnimationFrame(look);
  };
  look();
}), WIDTH);

const upTo = (last: number, from = 0) => Array.from({ length: Math.abs(last - from) + 1 }, (_, index) => from + index * Math.sign(last - from || 1));
/** Whole frames in order, without skipping back and forth. Slow machines may miss one. */
function expectSteps(seen: number[], from: number, to: number) {
  const all = upTo(to, from);
  for (const frame of seen) expect(all, `frame ${frame} of ${seen}`).toContain(frame);
  expect(seen).toEqual([...seen].sort((a, b) => (a - b) * Math.sign(to - from || 1)));
  expect(seen.at(-1)).toBe(to);
}

for (const [engine, browserType] of Object.entries({ chromium, webkit })) {
  test.describe(engine, () => {
    let browser: Browser;
    test.beforeAll(async () => { browser = await browserType.launch(); });
    test.afterAll(async () => { await browser.close(); });
    const open = async (html: string, options: BrowserContextOptions = {}) => {
      const page = await (await browser.newContext({ viewport: { width: 1000, height: 600 }, ...options })).newPage();
      await page.setContent(html);
      return page;
    };
    const point = (page: Page, scope = 'header') => page.locator(`${scope} [data-block="site-logo"]`).hover();

    test('plays every frame forward on hover and backward when the pointer leaves', async () => {
      const page = await open(documentHtml());
      expect(await frameNow(page)).toBe(0);
      await point(page);
      const forward = await watch(page);
      expectSteps(forward.frames, 0, FRAMES - 1);
      expect(forward.frames.length).toBeGreaterThanOrEqual(FRAMES - 1);
      expect(forward.ms).toBeGreaterThan(700);
      await page.mouse.move(900, 500);
      const back = await watch(page);
      expectSteps(back.frames, FRAMES - 1, 0);
      expect(back.frames.length).toBeGreaterThanOrEqual(FRAMES - 1);
    });

    test('goes back through whole frames, in less time, when it is left halfway', async () => {
      const page = await open(documentHtml());
      await point(page);
      await expect.poll(() => frameNow(page), { intervals: [20] }).toBeGreaterThanOrEqual(2);
      await page.mouse.move(900, 500);
      const back = await watch(page);
      expect(back.frames[0]).toBeLessThan(FRAMES - 1);
      expectSteps(back.frames, back.frames[0]!, 0);
      expect(back.ms).toBeLessThan(1100);
    });

    test('plays when the link has keyboard focus, and back when focus leaves', async () => {
      const page = await open(documentHtml());
      await page.locator('#skip').focus();
      await page.keyboard.press(engine === 'webkit' ? 'Alt+Tab' : 'Tab');
      expect(await page.evaluate(() => document.activeElement?.getAttribute('data-block'))).toBe('site-logo');
      expectSteps((await watch(page)).frames, 0, FRAMES - 1);
      await page.keyboard.press(engine === 'webkit' ? 'Alt+Shift+Tab' : 'Shift+Tab');
      expectSteps((await watch(page)).frames, FRAMES - 1, 0);
    });

    test('stands still with reduced motion, by the visitor or the site', async () => {
      for (const [html, options] of [[documentHtml(), { reducedMotion: 'reduce' }], [documentHtml({ motion: 'reduced' }), {}]] as const) {
        const page = await open(html, options);
        await point(page);
        await page.waitForTimeout(300);
        expect(await frameNow(page)).toBe(0);
        await page.locator('#skip').focus();
        await page.keyboard.press(engine === 'webkit' ? 'Alt+Tab' : 'Tab');
        await page.waitForTimeout(300);
        expect(await frameNow(page)).toBe(0);
      }
    });

    test('stands still on a touch screen', async () => {
      const page = await open(documentHtml({ header: [logo('logo', { link_to_home: false })] }), { hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });
      expect(await page.evaluate(() => matchMedia('(hover: hover)').matches)).toBe(false);
      await page.evaluate(() => document.querySelector('[data-block="site-logo"]')!.addEventListener('click', event => event.preventDefault()));
      await page.locator('[data-block="site-logo"]').tap();
      await page.waitForTimeout(300);
      expect(await frameNow(page)).toBe(0);
    });

    test('plays each logo by itself, with ids of its own', async () => {
      const page = await open(documentHtml({ body: [logo('inside')], footer: [logo('foot')] }));
      expect(await page.evaluate(() => { const ids = [...document.querySelectorAll('[id]')].map(element => element.id); return ids.length - new Set(ids).size; })).toBe(0);
      await point(page, 'footer');
      await expect.poll(() => frameNow(page, 'footer')).toBe(FRAMES - 1);
      expect(await frameNow(page)).toBe(0);
      expect(await frameNow(page, 'main')).toBe(0);
    });

    test('takes exactly the space of the ordinary image, and nothing moves while it plays', async () => {
      const box = (page: Page, selector: string) => page.locator(selector).evaluate(element => { const { x, y, width, height } = element.getBoundingClientRect(); return [x, y, width, height].map(value => Math.round(value * 100) / 100); });
      for (const version of [1, 15, 16, LATEST_RENDER_VERSION]) for (const data of [{ height_px: 40 }, { height_px: undefined, height: 'sm' }, { height_px: undefined, height: 'lg' }, { height_px: 90 }, { mode: 'image_and_text' }, { mode: 'image_and_text', text_position: 'below' }]) {
        for (const css of ['', 'header{width:120px}']) {
          const image = await open(documentHtml({ header: [logo('logo', { ...data, hover_animation: undefined })], version, css }));
          const plain = { image: await box(image, 'header img'), link: await box(image, '[data-block="site-logo"]'), below: await box(image, '#below') };
          const page = await open(documentHtml({ header: [logo('logo', data)], version, css }));
          const animated = async () => ({ image: await box(page, 'header svg'), link: await box(page, '[data-block="site-logo"]'), below: await box(page, '#below') });
          expect(await animated(), `version ${version} ${JSON.stringify(data)} ${css}`).toEqual(plain);
          await point(page);
          await page.waitForTimeout(60);
          expect(await animated()).toEqual(plain);
          await image.context().close(); await page.context().close();
        }
      }
    });

    test('shows one frame and the wordmark, in the text colour, sharp at 1x and 2x', async () => {
      for (const scale of [1, 2]) {
        const page = await open(documentHtml({ header: [logo('logo', { height_px: 80, hover_duration_ms: 100 })] }), { deviceScaleFactor: scale });
        const { x, y } = (await page.locator('header svg').boundingBox())!;
        /** Colours on a row of device pixels through the svg, 80 px tall: 2 px per unit. */
        const row = async (unitY: number, from: number, to: number) => {
          const shot = await page.screenshot({ clip: { x, y, width: 320, height: 80 } });
          return page.evaluate(async ({ data, unitY, from, to, scale }) => {
            const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
            const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
            context.drawImage(bitmap, 0, 0);
            const start = Math.round(from * 2 * scale), pixels = context.getImageData(start, Math.round(unitY * 2 * scale), Math.round((to - from) * 2 * scale), 1).data;
            return Array.from({ length: pixels.length / 4 }, (_, index) => `#${[0, 1, 2].map(channel => pixels[index * 4 + channel]!.toString(16).padStart(2, '0')).join('')}`);
          }, { data: shot.toString('base64'), unitY, from, to, scale });
        };
        // The bar has sharp edges: its colour begins and ends on exact device pixels.
        const edge = async (colour: string) => expect(await row(38, 2, 38)).toEqual([...Array(4 * scale).fill('#ffffff'), ...Array(64 * scale).fill(colour), ...Array(4 * scale).fill('#ffffff')]);
        await edge(FRAME_COLOURS[0]!);
        expect(await row(20, 48, 56)).toEqual(Array(16 * scale).fill('#a01060'));
        await point(page);
        await expect.poll(() => frameNow(page)).toBe(FRAMES - 1);
        await edge(FRAME_COLOURS[FRAMES - 1]!);
        expect(await row(20, 48, 56)).toEqual(Array(16 * scale).fill('#a01060'));
        await page.context().close();
      }
    });

    test('gives the link one accessible name', async () => {
      const page = await open(documentHtml());
      await expect(page.locator('header')).toMatchAriaSnapshot('- link "Lamp & Co"');
      await page.setContent(documentHtml({ header: [logo('logo', { mode: 'image_and_text' })] }));
      await expect(page.locator('header')).toMatchAriaSnapshot('- link "Lamp & Co"');
      expect(await page.locator('header').ariaSnapshot()).not.toContain('img');
    });
  });
}
