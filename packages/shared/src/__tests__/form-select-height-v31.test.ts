import { describe, expect, it } from 'vitest';
import { buildCoreBlockRegistry, FORM_SELECT_HEIGHT_RENDER_VERSION, formShellCss, RENDER_VERSIONS } from '../index';
import { FORM_SELECT_CSS_V31 } from '../form-blocks';

// P027: Safari draws a styled select about 23px tall beside 48px text
// fields. From render version 31 the select drops the browser's own drawing
// so the field's padding applies; older versions keep their output.
describe('form select height (render version 31)', () => {
  it('ships the select rule from version 31 only', () => {
    expect(FORM_SELECT_HEIGHT_RENDER_VERSION).toBe(31);
    for (const { version } of RENDER_VERSIONS) {
      expect(formShellCss(version).includes(FORM_SELECT_CSS_V31)).toBe(version >= FORM_SELECT_HEIGHT_RENDER_VERSION);
    }
    expect(formShellCss(30)).not.toContain('select.form-input');
  });

  it('keeps the browser\'s own select in forced colours', () => {
    expect(FORM_SELECT_CSS_V31).toMatch(/appearance: none/);
    expect(FORM_SELECT_CSS_V31).toMatch(/@media \(forced-colors: active\) \{ select\.form-input \{[^}]*appearance: auto/);
  });

  it('lists the change under version 31', () => {
    expect(RENDER_VERSIONS.find(entry => entry.version === 31)?.changes.some(change => change.includes('form/select'))).toBe(true);
  });
});

describe('core/form inspector schema', () => {
  const form = buildCoreBlockRegistry().get('core/form')!;
  const field = (name: string) => form.schema.find(entry => entry.name === name)!;

  it('offers the site\'s forms for form_id, still stored as a text id', () => {
    expect(field('form_id')).toMatchObject({ type: 'text', label: 'Form', required: true, options_source: 'forms' });
  });

  it('names every placement option in plain words without changing the stored values', () => {
    expect(field('align')).toMatchObject({ options: ['start', 'center', 'end'], option_labels: ['Left', 'Center', 'Right'], default: 'start' });
    expect(field('submit_align')).toMatchObject({ options: ['start', 'center', 'end'], option_labels: ['Left', 'Center', 'Right'], default: 'start' });
    expect(field('submit_width')).toMatchObject({ options: ['auto', 'full'], option_labels: ['Fit the text', 'Full width'], default: 'auto' });
  });
});
