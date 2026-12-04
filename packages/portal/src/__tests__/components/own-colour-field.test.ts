// A colour field offers the site's own colours by name from render version 23,
// and still calls a name the site does not have an unknown colour.

import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { FieldDefinition } from '@typeroll/shared';
import FieldInput, { RenderVersionContext, SiteColorsContext } from '../../components/FieldInput';

const field: FieldDefinition = { name: 'background', type: 'color', label: 'Background' } as FieldDefinition;

function colourField(renderVersion: number, value: string) {
  return renderToStaticMarkup(createElement(RenderVersionContext.Provider, { value: renderVersion },
    createElement(SiteColorsContext.Provider, { value: { primary: '#0a7c86', blush: '#f6e3e1' } },
      createElement(FieldInput, { siteId: 'site-1', field, value, onChange: () => {} }))));
}

describe('a colour field', () => {
  it('offers an own colour by name from render version 23', () => {
    const html = colourField(23, 'blush');
    expect(html).toContain('<optgroup label="Own colours"><option value="blush" selected="">blush</option></optgroup>');
    expect(html).not.toContain('Unknown colour');
  });

  it('calls a misspelt name an unknown colour', () => {
    expect(colourField(23, 'surfase')).toContain('Unknown colour');
  });

  it('does not offer own colours before render version 23', () => {
    const html = colourField(22, 'blush');
    expect(html).not.toContain('Own colours');
    expect(html).toContain('Unknown colour');
  });
});
