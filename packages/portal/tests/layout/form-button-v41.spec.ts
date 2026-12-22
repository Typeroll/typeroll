// Render version 41: a form's submit button has the site's button style, as a
// button block on the same page. Version 40 gives it the corners of the fields.
import { test, expect } from '@playwright/test';
import {
  buildCoreBlockRegistry, collectBlockAssets, defaultSiteSettings, formShellCss, newSiteStyles, platformLayer,
  PLATFORM_LAYER_ORDER_CSS, renderBlocks, resolveBreakpointWidths, siteStylesCss, siteThemeCss, type Block,
} from '@typeroll/shared';

const registry = buildCoreBlockRegistry();
const breakpoints = resolveBreakpointWidths(undefined);
const styles = newSiteStyles().map(style => style.role === 'button'
  ? { ...style, base: { ...style.base, radius: '999px', padding: '0.9rem 2rem', background: 'accent' }, hover: { background: 'text' } } : style);
const blocks: Block[] = [
  { id: 'b', type: 'core/button', data: { label: 'Contact us', href: '/contact/' } },
  { id: 'f', type: 'core/form', data: { form_id: 'contact', submit_width: 'full' } },
];
const formSource = () => '<div data-tr-form="contact" data-submit-width="full"><form><div class="form-actions"><button type="button" class="form-back">Back</button><button type="submit" class="form-submit">Send</button></div></form></div>';

const html = (version: number, chosen: unknown[] = styles) => `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>${PLATFORM_LAYER_ORDER_CSS}
${platformLayer('reset', '*{box-sizing:border-box;margin:0}', version)}\n${platformLayer('tokens', siteThemeCss({ ...defaultSiteSettings, render_version: version }), version)}</style>
<style>${collectBlockAssets(blocks, registry, { renderVersion: version, siteStyles: { styles: chosen as never, breakpoints, colors: defaultSiteSettings.colors } }).css}</style><style>${siteStylesCss(chosen as never, { breakpoints, colors: defaultSiteSettings.colors, renderVersion: version })}</style>
<style>${platformLayer('blocks', formShellCss(version), version)}</style></head><body><main>${renderBlocks(blocks, { registry, renderVersion: version, formSource })}</main></body></html>`;

test('the submit button looks like the other buttons of the site', async ({ page }) => {
  const look = (selector: string) => page.locator(selector).evaluate(element => {
    const { borderTopLeftRadius, backgroundColor, color, paddingLeft, paddingTop, fontWeight, width } = getComputedStyle(element);
    return { look: { borderTopLeftRadius, backgroundColor, color, paddingLeft, paddingTop, fontWeight }, width };
  });
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 700 });
    await page.setContent(html(40));
    const before = await look('.form-submit'), back = await look('.form-back');
    expect(before.look.borderTopLeftRadius).toBe('8px');
    await page.setContent(html(41));
    const button = await look('.block-button-link'), after = await look('.form-submit');
    expect(button.look.borderTopLeftRadius).toBe('999px');
    expect(after.look).toEqual(button.look);
    // The block's own width setting still applies, and Back is not a call to action.
    expect(after.width).toBe(before.width);
    expect(await look('.form-back')).toEqual(back);
    await page.locator('.form-submit').hover();
    expect((await look('.form-submit')).look.backgroundColor).not.toBe(after.look.backgroundColor);
    await page.mouse.move(0, 0);
    // Without a style with the role Button nothing changes.
    await page.setContent(html(41, []));
    expect((await look('.form-submit')).look).toEqual(before.look);
  }
});
