import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, PORTAL_ORIGIN, e2eStore } from './helpers/store';
import { test, expect } from '@playwright/test';
import { buildCoreBlockRegistry, collectBlockAssets, renderBlocks, siteThemeCss, siteStylesCss, defaultSiteSettings, resolveBreakpointWidths, type Block, type SiteStyle } from '@typeroll/shared';
import { sanitizeBody } from '../../../site-template/src/lib/sanitize';
const registry = buildCoreBlockRegistry();
test('named Grid Style gaps preserve columns, responsive spacing and centered rows', async ({ page }) => {
  const styles: SiteStyle[] = [{ id: 'cards', name: 'Cards', targets: ['container'], base: { gap: '24px 32px' }, at: { tablet: { gap: '40px 48px' } } }];
  const cards = (id: string, centered: boolean, styled = true): Block => ({
    id, type: 'core/grid', data: { cols: { mobile: 1, tablet: 3 }, gap: 'none', last_row: centered ? 'center' : 'start', ...(styled ? { style_id: 'cards' } : {}) },
    children: Array.from({ length: 5 }, (_, i) => ({ id: `${id}-${i}`, type: 'core/prose', data: { html: `<p>Card ${i + 1}</p>` } })),
  });
  const override = cards('override', false);
  override.data.gap_px = 0;
  const blocks = [cards('start', false), cards('center', true), cards('unstyled', false, false), override];
  const widths = resolveBreakpointWidths({ tablet: 768 });
  const options = { registry, renderVersion: 18, context: { site: { responsive_breakpoints: widths } } };
  const assets = collectBlockAssets(blocks, registry, options);
  const markup = sanitizeBody(renderBlocks(blocks, options));
  const theme = siteStylesCss(styles, { colors: defaultSiteSettings.colors, breakpoints: widths, renderVersion: 18 });
  for (const width of [375, 768, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.setContent(`<style>${siteThemeCss({ ...defaultSiteSettings, render_version: 18 })}${assets.css}${theme} body{margin:0} main{width:min(100%,1180px);margin:auto}</style><main>${markup}</main>`);
    await page.mouse.move(0, 999);
    for (const id of ['start', 'center']) {
      const grid = page.locator(`[data-bid="${id}"]`);
      await expect(grid).toHaveCSS('column-gap', width < 768 ? '32px' : '48px');
      const positions = await grid.locator(':scope > *').evaluateAll(elements => elements.map(el => ({ x: el.getBoundingClientRect().x, y: el.getBoundingClientRect().y })));
      expect(positions.filter(p => Math.abs(p.y - positions[0].y) < 1)).toHaveLength(width < 768 ? 1 : 3);
    }
    await expect(page.locator('[data-bid="unstyled"]')).toHaveCSS('gap', '0px');
    await expect(page.locator('[data-bid="override"]')).toHaveCSS('gap', '0px');
  }
});
const blocks: Block[] = [
  { id:'header',type:'core/section',data:{background:'primary',text_color:'on_primary',padding_y:'compact'},children:[{id:'nav',type:'core/navigation_links',data:{color:'on_primary',links:[{label:'Home',href:'#home'},{label:'About',href:'#about'}]}}]},
  { id:'card',type:'core/post_card',data:{title:'A reusable card',excerpt:'The site palette controls this card.',background:'surface',hover_background:'surface_hover',href:'#about',appearance:'card',whole_card_link:true,body_padding_x_px:'lg',body_padding_y_px:'lg'}},
  { id:'button',type:'core/button',data:{label:'Continue',href:'#about'}},
  { id:'text',type:'core/prose',data:{html:'<p>One scale, everywhere.</p>',font_size_px:{mobile:'md',desktop:'xl'},line_height:'relaxed'}},
  { id:'footer',type:'core/section',data:{background:'primary',text_color:'on_primary',padding_y:'compact'},children:[{id:'footer-text',type:'core/prose',data:{html:'<p>Footer</p>'}}]},
];
for (const width of [375,768,1280]) test(`palette changes propagate without block edits at ${width}px`, async ({page}, info) => {
  await page.setViewportSize({width,height:900});
  const before = JSON.stringify(blocks);
  const assets = collectBlockAssets(blocks,registry,{renderVersion:9});
  const markup = sanitizeBody(renderBlocks(blocks,{registry,renderVersion:9,annotate:true}));
  const settings = {...structuredClone(defaultSiteSettings),render_version:9};
  const theme = () => siteThemeCss(settings) + siteStylesCss(settings.styles,{colors:settings.colors,breakpoints:resolveBreakpointWidths(),renderVersion:9});
  await page.setContent(`<style>body{margin:0}#home{padding:1rem}${assets.css}</style><style id="theme">${theme()}</style><main id="home">${markup}</main>`);
  await expect(page.locator('[data-block="post_card"]')).toHaveCSS('background-color', settings.colors.surface === '#f3f4f6' ? 'rgb(243, 244, 246)' : 'rgb(248, 250, 252)');
  settings.colors.primary = '#be185d'; settings.colors.surface = '#fce7f3';
  await page.locator('#theme').evaluate((el,css)=>el.textContent=css,theme());
  for (const id of ['header','footer']) await expect(page.locator(`[data-block-id="${id}"]`)).toHaveCSS('background-color','rgb(190, 24, 93)');
  await expect(page.locator('[data-block="post_card"]')).toHaveCSS('background-color','rgb(252, 231, 243)');
  await expect(page.locator('[data-block-id="text"]')).toHaveCSS('font-size',width >= 1280 ? '24px' : '16px');
  await expect(page.locator('[data-block="navigation_links"] a').first()).toHaveCSS('color', 'rgb(255, 255, 255)');
  await expect(page.locator('.block-button-link')).toHaveCSS('background-color', 'rgb(190, 24, 93)');
  expect(JSON.stringify(blocks)).toBe(before);
  await page.screenshot({path:info.outputPath(`tokens-${width}.png`),fullPage:true});
});

test.afterEach(async ({ page }, info) => {
  if (!info.title.startsWith('editor stores palette')) return;
  await page.goto('about:blank');
  try {
    const response = await page.request.delete('/api/sites/default/working-copy/page/token-editor', { timeout: 10_000, headers: { Origin: PORTAL_ORIGIN } });
    expect(response.ok()).toBe(true);
  } finally {
    await e2eStore.deleteTree(`${DEFAULT_MAIN}/pages/token-editor`);
  }
});

test('editor stores palette and scale names and labels fixed values as exceptions', async ({page}, info) => {
  await page.request.delete('/api/sites/default/working-copy/page/token-editor', { headers: { Origin: PORTAL_ORIGIN } });
  await e2eStore.set(`${DEFAULT_MAIN}/pages/token-editor`, {id:'token-editor',title:'Token editor',slug:'token-editor',status:'draft',content_mode:'blocks',blocks:[{id:'heading',type:'core/heading',data:{text:'Palette preview',level:'h2'}}]});
    await page.setViewportSize({width:1280,height:1000});
    await gotoReady(page,'/app/sites/default/pages/token-editor');
    await page.getByRole('button',{name:'Structure',exact:true}).click();
    await page.getByRole('button',{name:'Edit Palette preview',exact:true}).click();
    await page.getByText('Advanced settings',{exact:true}).click();
    await page.getByText('Appearance',{exact:true}).click();
    const color = page.getByLabel('Text color',{exact:true});
    await color.selectOption('primary');
    const size = page.getByLabel('Text size (px)',{exact:true});
    await size.selectOption('xl');
    const heading = page.frameLocator('iframe[title="Preview"]').getByRole('heading',{name:'Palette preview'});
    await expect(heading).toHaveCSS('font-size','24px');
    await expect(color).toHaveValue('primary');
    await color.selectOption('__custom');
    await expect(page.getByText("Exception: a fixed colour does not follow palette changes. Record the reason as a decision in the Site's notebook.")).toBeVisible();
    await page.getByLabel('Text color custom colour').fill('surfase');
    await expect(page.getByRole('alert').filter({hasText:'Unknown colour'})).toBeVisible();
    await color.selectOption('primary');
    await expect(page.locator('iframe[title="Preview"]')).toHaveAttribute('aria-busy', 'false');
    await expect(heading).toHaveCSS('font-size', '24px');
    await page.screenshot({path:info.outputPath('token-editor.png'), animations: 'disabled', timeout: 10_000});
});
