import { describe, expect, it } from 'vitest';
import { buildCoreBlockRegistry } from '../core-blocks.js';
import { renderBlocks } from '../render-blocks.js';
import type { Block, BlockType } from '../types.js';

const contact: BlockType = {
  id: 'contact', name: 'contact', label: 'Contact', category: 'content', container: false, origin: 'user',
  created_at: '2026-12-03T00:00:00Z',
  schema: [{ name: 'phone', type: 'text', label: 'Phone' }],
  composition: [{ id: 'call', type: 'core/button', data: { label: 'Call {{props.phone}}', href: 'tel:{{props.phone}}' } }],
};
const registry = buildCoreBlockRegistry();
registry.set(contact.id, contact);
const page = { title: 'Ergonomi & <b>hälsa</b>', tags: ['a'], tricky: '{{page.title}}' };
const render = (block: Omit<Block, 'id'>, renderVersion = 23) => renderBlocks([{ id: 'x', ...block }], { registry, renderVersion, context: { page } });
const heading = (text: string, version?: number) => render({ type: 'core/heading', data: { text, level: 'h2' } }, version);
const prose = (html: string) => render({ type: 'core/prose', data: { html } });

describe('fields inside text (render version 23)', () => {
  it('fills in a field among other text, as text', () => {
    expect(heading('Område: {{page.title}}')).toContain('Område: Ergonomi &amp; &lt;b&gt;hälsa&lt;/b&gt;');
    expect(prose('<p>Område: <strong>{{ page.title }}</strong></p>')).toContain('<strong>Ergonomi &amp; &lt;b&gt;hälsa&lt;/b&gt;</strong>');
  });

  it('fills in a link of a composed block', () => {
    const html = render({ type: 'contact', data: { phone: '+46812345' } });
    expect(html).toContain('href="tel:+46812345"');
    expect(html).toContain('Call +46812345');
  });

  it('shows nothing for a missing value or a list, and never reads an inserted value as a token', () => {
    expect(heading('A{{page.missing}}B{{page.tags}}C')).toContain('ABC');
    expect(prose('<p>X {{page.tricky}}</p>')).toContain('X {{page.title}}');
    expect(heading('X {{page.tricky}}')).toContain('X {{page.title}}');
  });

  it('keeps text with no known token, raw tags, and older render versions as typed', () => {
    expect(heading('{{other}} och {{{page.title}}} x')).toContain('{{other}} och {{{page.title}}} x');
    expect(heading('Område: {{page.title}}', 22)).toContain('Område: {{page.title}}');
    expect(prose('<p>X {{page.title}}</p>')).toBe(renderBlocks([{ id: 'x', type: 'core/prose', data: { html: '<p>X {{page.title}}</p>' } }], { registry, renderVersion: 22, context: { page } }));
    const code = { type: 'core/embed', data: { html: '<p>a</p>', consent: 'optional', consent_placeholder: 'b {{page.title}}' } };
    expect(render(code)).toBe(render(code, 22));
  });

  it('leaves a token that fills the whole field as before', () => {
    expect(heading('{{page.title}}', 23)).toBe(heading('{{page.title}}', 22));
  });
});
