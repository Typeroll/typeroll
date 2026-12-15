// The inspector flags block CSS whose declarations sit outside any rule, the
// same warning an API or MCP write of it returns.

import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import BlockCssWarnings from '../../components/BlockCssWarnings';

const render = (style_overrides: Record<string, string> | undefined) =>
  renderToStaticMarkup(createElement(BlockCssWarnings, { block: { id: 'b1', style_overrides } }));

describe('block CSS warnings in the inspector', () => {
  it('shows the rule to write for declarations outside any rule', () => {
    const html = render({ custom_class: 'note', custom_css: 'color: red' });
    expect(html).toContain('data-custom-css-warning');
    expect(html).toContain('.note { color: red; }');
  });

  it('shows nothing for CSS inside rules or no CSS at all', () => {
    expect(render({ custom_css: '.note { color: red }' })).toBe('');
    expect(render(undefined)).toBe('');
  });
});
