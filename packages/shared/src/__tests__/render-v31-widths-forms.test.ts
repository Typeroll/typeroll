import { describe, it, expect } from 'vitest';
import {
  buildCoreBlockRegistry, collectBlockAssets, collectStepFields, contentWellCss, defaultFormTexts, fieldsToStepBlocks, formShellCss,
  formStepBodyHtml, renderBlocks, RENDER_VERSIONS, EMPTY_COLUMN_HIDDEN_RENDER_VERSION, FORM_FIELD_TOUCH_RENDER_VERSION,
  PAGE_BLOCK_WIDTH_RENDER_VERSION, SELECT_DEFAULT_PLACEHOLDER_RENDER_VERSION, validateFieldValues,
} from '../index';
import { FORM_FIELD_TOUCH_CSS_V31, FORM_BLOCKS_CSS } from '../form-blocks';
import type { Block, FormStep } from '../index';

// Render version 31 (UX audit F059, F060, F057, P034, F035, F062): page
// widths, empty columns and form touch targets. Version 30 and older keep
// their output; the render reference snapshots hold it byte for byte.
const registry = buildCoreBlockRegistry();

describe('blocks placed directly in the page (render version 31)', () => {
  it('moves the page gutter from the block\'s padding to outside its box', () => {
    expect(PAGE_BLOCK_WIDTH_RENDER_VERSION).toBe(31);
    expect(contentWellCss(30)).toContain('margin-inline:auto; padding-inline:var(--content-gutter);');
    expect(contentWellCss(30)).toContain('max-width:calc(var(--band-width, var(--content-normal, 65rem)) + 2 * var(--content-gutter));');
    const v31 = contentWellCss(31);
    expect(v31).not.toContain('margin-inline:auto; padding-inline:var(--content-gutter);');
    expect(v31).toContain('box-sizing:border-box; max-width:var(--container-medium); margin-inline:auto;\n');
    expect(v31).toContain('max-width:min(var(--band-width, var(--content-normal, 65rem)), 100% - 2 * var(--content-gutter));');
    expect(v31).toContain('.page-content--blocks > [data-block="feature_row"][style$="--bg:"], .page-content--blocks > [data-block="search"] { padding-inline:0; }');
  });

  it('keeps the version 30 geometry for bands of the page such as a call to action', () => {
    const v31 = contentWellCss(31);
    expect(v31).toMatch(/\.page-content--blocks > :is\(\[data-block="cta"\],[^{]+\{ padding-inline:var\(--content-gutter\); max-width:calc\(var\(--band-width, var\(--content-normal, 65rem\)\) \+ 2 \* var\(--content-gutter\)\); \}/);
  });

  it('keeps blocks after a plain narrow section at its width, up to the next section', () => {
    const v31 = contentWellCss(31);
    expect(v31).toMatch(/\[data-block="section"\]\[data-width="narrow"\]\[style\*="--block-bg:;"\][^{]+ ~ :not\([^{]+\{ --band-width:var\(--content-narrow, 42rem\); \}/);
    expect(contentWellCss(30)).not.toContain('[data-block="section"][data-width="narrow"][style*="--block-bg:;"]');
  });

  it('builds every later version on the version 30 rules', () => {
    for (const { version } of RENDER_VERSIONS) {
      expect(contentWellCss(version).includes('100% - 2 * var(--content-gutter)')).toBe(version >= PAGE_BLOCK_WIDTH_RENDER_VERSION);
    }
  });
});

describe('an empty half of Two columns (render version 31)', () => {
  const columns: Block = { id: 'c', type: 'core/columns', data: {}, slots: [[{ id: 'p', type: 'core/prose', data: { html: '<p>Left</p>' } }], []] };
  const css = (version: number) => collectBlockAssets([columns], registry, { renderVersion: version }).css;

  it('gives the row to the other column and hides the empty one on the published page', () => {
    expect(EMPTY_COLUMN_HIDDEN_RENDER_VERSION).toBe(31);
    expect(css(31)).toContain('[data-block="columns"]:not([data-block-id]):has(> .block-columns-col:empty) { grid-template-columns:minmax(0,1fr); }');
    expect(css(31)).toContain('[data-block="columns"]:not([data-block-id]) > .block-columns-col:empty { display:none; }');
    expect(css(30)).not.toContain('.block-columns-col:empty');
  });

  it('renders an empty column with nothing inside, so :empty matches it', () => {
    expect(renderBlocks([columns], { registry, renderVersion: 31 })).toContain('<div class="block-columns-col"></div>');
  });
});

describe('form touch targets and validation scrolling (render version 31)', () => {
  it('ships the consent size, scroll margin and time field rules from version 31 only', () => {
    expect(FORM_FIELD_TOUCH_RENDER_VERSION).toBe(31);
    for (const { version } of RENDER_VERSIONS) {
      expect(formShellCss(version).includes(FORM_FIELD_TOUCH_CSS_V31)).toBe(version >= FORM_FIELD_TOUCH_RENDER_VERSION);
    }
    expect(FORM_FIELD_TOUCH_CSS_V31).toContain('[data-block="form_consent"] .form-choice > input { flex: none; width: 1.5rem; height: 1.5rem; margin: 0; }');
    expect(FORM_FIELD_TOUCH_CSS_V31).toContain('min-height: 2.75rem;');
    expect(FORM_FIELD_TOUCH_CSS_V31).toContain('scroll-margin-top: 3.5rem;');
  });
});

describe('a select without a placeholder (render version 31)', () => {
  const step: FormStep = { id: 'main', blocks: [{ id: 's', type: 'form/select', data: { name: 'topic', label: 'Ärende', choices: [{ value: 'a', label: 'A' }] } }] };

  it('shows "Välj…" or "Choose…" as its first, unselectable answer', () => {
    expect(SELECT_DEFAULT_PLACEHOLDER_RENDER_VERSION).toBe(31);
    expect(formStepBodyHtml(step, registry, 31, 'sv')).toContain('<option value="" selected disabled hidden>Välj…</option>');
    expect(formStepBodyHtml(step, registry, 31, 'en')).toContain('<option value="" selected disabled hidden>Choose…</option>');
  });

  it('keeps a placeholder of its own', () => {
    const own: FormStep = { id: 'main', blocks: [{ ...step.blocks![0]!, data: { ...step.blocks![0]!.data, placeholder: 'Pick one' } }] };
    expect(formStepBodyHtml(own, registry, 31, 'sv')).toContain('>Pick one</option>');
  });

  it('keeps the empty first answer before version 31', () => {
    expect(formStepBodyHtml(step, registry, 30, 'sv')).toContain('<option value="" disabled selected hidden></option>');
  });
});

describe('date and time fields in the Forms manager', () => {
  it('turns date and time fields into form/date and form/time blocks and back', () => {
    const blocks = fieldsToStepBlocks([
      { name: 'day', type: 'date', label: 'Datum', required: true },
      { name: 'at', type: 'time', label: 'Tid' },
    ]);
    expect(blocks.map(block => block.type)).toEqual(['form/date', 'form/time']);
    expect(collectStepFields(blocks)).toMatchObject([
      { name: 'day', type: 'date', label: 'Datum', required: true },
      { name: 'at', type: 'time', label: 'Tid', required: false },
    ]);
  });

  it('renders a time field as a native time input that says when it is required', () => {
    const html = renderBlocks([{ id: 't', type: 'form/time', data: { name: 'at', label: 'Tid', required: true } }], { registry, renderVersion: 31 });
    expect(html).toContain('type="time"');
    expect(html).toContain('aria-required="true"');
    expect(html).toContain('<label for="ff-at">Tid</label>');
  });

  it('validates date and time answers like other fields', () => {
    const fields = collectStepFields(fieldsToStepBlocks([{ name: 'day', type: 'date', label: 'Datum', required: true }, { name: 'at', type: 'time', label: 'Tid', required: true }]));
    expect(validateFieldValues(fields, { day: '2026-12-24', at: '18:30' })).toEqual([]);
    expect(validateFieldValues(fields, { day: '', at: '' })).toEqual([{ field: 'day', code: 'required' }, { field: 'at', code: 'required' }]);
  });

  it('leaves the shared field stylesheet of every form unchanged', () => {
    expect(FORM_BLOCKS_CSS).not.toContain('form/time');
  });
});

describe('default texts of a new form', () => {
  it('follow the site language', () => {
    expect(defaultFormTexts('sv-SE')).toEqual({ submit_text: 'Skicka', success_message: 'Tack! Vi har tagit emot ditt meddelande.' });
    expect(defaultFormTexts('en')).toEqual({ submit_text: 'Submit', success_message: 'Thanks — your message has been received.' });
    expect(defaultFormTexts(undefined).submit_text).toBe('Submit');
  });
});
