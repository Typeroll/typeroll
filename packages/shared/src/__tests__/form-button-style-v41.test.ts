import { describe, expect, it } from 'vitest';
import { buildCoreBlockRegistry, blockPartsAt, collectBlockAssets, FORM_BUTTON_STYLE_RENDER_VERSION, formShellCss, renderBlocks, resolveBreakpointWidths, STANDARD_STYLES, stylePartErrors } from '../index';
import type { Block } from '../index';

// Render version 41: a form's submit button looked like its fields, not like the site's buttons.

const registry = buildCoreBlockRegistry();
const form = (data: Record<string, unknown> = {}): Block => ({ id: 'f', type: 'core/form', data: { form_id: 'contact', ...data } });
const button = { ...STANDARD_STYLES.find(style => style.role === 'button')!, id: 'pill', base: { radius: '999px', background: 'primary', color: 'on_primary' } };
const formSource = () => '<div data-tr-form="contact"><form><button type="submit" class="form-submit">Send</button></form></div>';
const css = (block: Block, styles: unknown[], renderVersion: number) =>
  collectBlockAssets([block], registry, { renderVersion, siteStyles: { styles: styles as never, breakpoints: resolveBreakpointWidths(undefined) } }).css;
const rule = (styles: string) => styles.split('\n').find(line => line.includes('.form-submit') && line.includes('999px'));

describe('the submit button of a form (render version 41)', () => {
  it('takes the first style with the role Button', () => {
    expect(rule(css(form(), [button], 41))).toMatch(/^:where\(\[data-tr-form\]:not\(\[data-part-submit_button\]\) \.form-submit\).*:not\(#\\#\)\{/);
  });

  it('leaves older versions, and a site without such a style, as they were', () => {
    expect(css(form(), [button], 40)).toBe(css(form(), [], 40));
    expect(css(form(), [], 41)).not.toContain('form-submit');
    expect(formShellCss(41)).toBe(formShellCss(40));
    expect(blockPartsAt(registry.get('core/form')!, 40)).toEqual([]);
  });

  it('lets one form choose another style, marked on the root of its markup', () => {
    const chosen = form({ part_styles: { submit_button: 'pill' } });
    expect(renderBlocks([chosen], { registry, renderVersion: 41, formSource })).toContain('<div data-tr-form="contact" data-part-submit_button="pill">');
    expect(rule(css(chosen, [{ ...button, role: undefined }], 41))).toContain('[data-tr-form][data-part-submit_button="pill"] .form-submit');
    expect(renderBlocks([chosen], { registry, renderVersion: 40, formSource })).toBe(formSource());
    expect(renderBlocks([form()], { registry, renderVersion: 41, formSource })).toBe(formSource());
  });

  it('can be named in the parts of a style', () => {
    expect(stylePartErrors({ ...button, parts: ['core/form.submit_button'] } as never, registry)).toEqual([]);
    expect(FORM_BUTTON_STYLE_RENDER_VERSION).toBe(41);
  });
});
