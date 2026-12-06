import { describe, it, expect } from 'vitest';
import { FORM_BLOCK_TYPES } from '../form-blocks.js';
import { buildCoreBlockRegistry } from '../core-blocks.js';
import { renderBlock } from '../render-blocks.js';

const registry = buildCoreBlockRegistry();

describe('form/* block family — structural invariants', () => {
  it('all 17 blocks are registered in the core registry', () => {
    expect(FORM_BLOCK_TYPES.length).toBe(17);
    for (const bt of FORM_BLOCK_TYPES) {
      expect(registry.get(bt.id), bt.id).toBeDefined();
      expect(bt.id.startsWith('form/'), bt.id).toBe(true);
      expect(bt.origin).toBe('core');
    }
  });

  it('every input block carries an error slot wired to the field name', () => {
    const inputs = FORM_BLOCK_TYPES.filter((b) =>
      b.schema.some((f) => f.name === 'name'),
    ).filter((b) => b.id !== 'form/hidden');
    for (const bt of inputs) {
      expect(bt.template, bt.id).toContain('data-error-for="{{name}}"');
    }
  });

  it('no form block uses the bare required attribute (conditional-attr trap)', () => {
    for (const bt of FORM_BLOCK_TYPES) {
      // ` required` as a bare attribute would force required="false" to
      // still validate as required — the family uses data-required.
      expect(bt.template, bt.id).not.toMatch(/<(input|textarea|select)[^>]* required[ />]/);
    }
  });
});

describe('form/* rendering', () => {
  it('form/text renders a labelled input with wire name', () => {
    const html = renderBlock(
      {
        id: 'f1', type: 'form/text',
        data: { name: 'company', label: 'Företag', placeholder: 'AB Exempel', required: true },
      },
      { registry },
    );
    expect(html).toContain('name="company"');
    expect(html).toContain('id="ff-company"');
    expect(html).toContain('<label for="ff-company">Företag</label>');
    expect(html).toContain('data-required="true"');
  });

  it('form/select derives escaped <option> rows from choices', () => {
    const html = renderBlock(
      {
        id: 'f2', type: 'form/select',
        data: {
          name: 'storlek', label: 'Lagstorlek',
          choices: [
            { value: 'sm', label: 'Upp till 10' },
            { value: 'lg', label: '"Stort" <lag>' },
          ],
        },
      },
      { registry },
    );
    expect(html).toContain('<option value="sm">Upp till 10</option>');
    expect(html).toContain('&quot;Stort&quot; &lt;lag&gt;');
    expect(html).not.toContain('<lag>');
  });

  it('form/radio_group derives radio rows carrying the group name', () => {
    const html = renderBlock(
      {
        id: 'f3', type: 'form/radio_group',
        data: { name: 'roll', label: 'Roll', choices: [{ value: 'coach', label: 'Tränare' }] },
      },
      { registry },
    );
    expect(html).toContain('type="radio"');
    expect(html).toContain('name="roll"');
    expect(html).toContain('<span>Tränare</span>');
  });

  it('form blocks compose inside ordinary layout containers', () => {
    const html = renderBlock(
      {
        id: 'g1', type: 'core/grid', data: { cols: 2, gap: 'md' },
        children: [
          { id: 'a', type: 'form/text', data: { name: 'fornamn', label: 'Förnamn' } },
          { id: 'b', type: 'form/text', data: { name: 'efternamn', label: 'Efternamn' } },
        ],
      } as never,
      { registry },
    );
    expect(html).toContain('name="fornamn"');
    expect(html).toContain('name="efternamn"');
  });

  it('form/hidden renders a hidden input only', () => {
    const html = renderBlock(
      { id: 'h1', type: 'form/hidden', data: { name: 'campaign', value: 'spring<>' } },
      { registry },
    );
    expect(html).toContain('type="hidden"');
    expect(html).toContain('value="spring&lt;&gt;"');
  });
});

describe('required fields say so in their markup (every render version)', () => {
  const types = ['form/text', 'form/email', 'form/phone', 'form/url', 'form/number', 'form/date', 'form/textarea', 'form/select'];

  it('adds aria-required="true" to a required input, text area or select', () => {
    for (const type of types) {
      for (const renderVersion of [undefined, 16, 25, 30]) {
        const html = renderBlock({ id: 'r', type, data: { name: 'n', label: 'N', required: true } }, { registry, renderVersion });
        expect(html, `${type} at ${renderVersion}`).toMatch(/<(input|textarea|select) [^>]*data-required="true" aria-required="true"/);
      }
    }
  });

  it('leaves optional fields as they were', () => {
    for (const type of types) {
      for (const required of [false, undefined]) {
        const html = renderBlock({ id: 'o', type, data: { name: 'n', label: 'N', required } }, { registry, renderVersion: 30 });
        expect(html, `${type} ${String(required)}`).not.toContain('aria-required');
      }
    }
  });
});

describe('form/select placeholder and empty values', () => {
  const select = (data: Record<string, unknown>, renderVersion?: number) => renderBlock(
    { id: 's', type: 'form/select', data: { name: 'area', label: 'Område', choices: [{ value: 'n', label: 'Norr' }], ...data } },
    { registry, renderVersion },
  );

  it('shows the placeholder as the first, unselectable answer from render version 30', () => {
    expect(select({ placeholder: 'Välj' }, 30)).toContain('<option value="" selected disabled hidden>Välj</option><option value="n">Norr</option>');
    expect(select({ placeholder: '<b>' }, 30)).toContain('<option value="" selected disabled hidden>&lt;b&gt;</option>');
  });

  it('keeps the empty first answer without a placeholder and before render version 30', () => {
    const empty = '<option value="" disabled selected hidden></option><option value="n">Norr</option>';
    expect(select({}, 30)).toContain(empty);
    expect(select({ placeholder: '  ' }, 30)).toContain(empty);
    for (const renderVersion of [undefined, 16, 25, 29]) expect(select({ placeholder: 'Välj' }, renderVersion), String(renderVersion)).toContain(empty);
  });

  it('keeps an empty value as value="" so the label is not sent, and sends the label of an answer without a value', () => {
    const html = select({ choices: [{ value: '', label: 'Välj' }, { label: 'Syd' }, { value: 'v', label: 'Väst' }] }, 30);
    expect(html).toContain('<option value="">Välj</option><option value="Syd">Syd</option><option value="v">Väst</option>');
  });

  it('offers the placeholder setting from render version 30', () => {
    const field = registry.get('form/select')!.schema.find((f) => f.name === 'placeholder');
    expect(field?.min_render_version).toBe(30);
  });
});
