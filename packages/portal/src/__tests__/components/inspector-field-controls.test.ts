// Inspector field controls: selects name their options in words, link
// addresses are labelled, prose textareas use the normal font and the rich
// text toolbar is a row of named icon buttons.

import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildCoreBlockRegistry, type FieldDefinition } from '@typeroll/shared';
import FieldInput, { humanizeOptionValue, optionLabel } from '../../components/FieldInput';
import RichTextInput from '../../components/RichTextInput';

const registry = buildCoreBlockRegistry();
const field = (type: string, name: string): FieldDefinition => registry.get(type)!.schema!.find(item => item.name === name)!;
const render = (definition: FieldDefinition, value: unknown = '') =>
  renderToStaticMarkup(createElement(FieldInput, { siteId: 'site-1', field: definition, value, onChange: () => {} }));
const optionTexts = (html: string) => [...html.matchAll(/<option value="([^"]*)"[^>]*>([^<]*)<\/option>/g)].map(match => [match[1], match[2]]);

describe('select option labels', () => {
  it('turns stored values without a label into words', () => {
    expect(humanizeOptionValue('two-columns')).toBe('Two columns');
    expect(humanizeOptionValue('image-first')).toBe('Image first');
    expect(humanizeOptionValue('h2')).toBe('Heading 2');
    expect(humanizeOptionValue('sm')).toBe('Small');
    expect(humanizeOptionValue('2xl')).toBe('2× extra large');
    expect(humanizeOptionValue('auto')).toBe('Automatic');
    expect(humanizeOptionValue('circle-bg')).toBe('Circle background');
    expect(humanizeOptionValue('date_published')).toBe('Date published');
    expect(humanizeOptionValue('')).toBe('Default');
    expect(humanizeOptionValue('600', 'font_weight')).toBe('Semibold (600)');
  });

  it('keeps measurements, ratios and file types as written', () => {
    for (const value of ['16:9', '768', '1px', 'video/mp4', '1-1']) expect(humanizeOptionValue(value)).toBe(value);
  });

  it('prefers the field definition\'s own labels', () => {
    const definition: FieldDefinition = { name: 'tone', type: 'select', label: 'Tone', options: ['sm', 'lg'], option_labels: ['Quiet'] };
    expect(optionLabel(definition, 'sm')).toBe('Quiet');
    expect(optionLabel(definition, 'lg')).toBe('Large');
  });

  it('shows words in the inspector and keeps the stored values', () => {
    expect(optionTexts(render(field('core/columns', 'ratio')))).toContainEqual(['2-1', '2 : 1 (left wider)']);
    expect(optionTexts(render(field('core/columns', 'gap')))).toEqual([['sm', 'Small'], ['md', 'Medium'], ['lg', 'Large']]);
    expect(optionTexts(render(field('core/columns', 'align')))).toEqual([['start', 'Top'], ['center', 'Middle'], ['end', 'Bottom']]);
    expect(optionTexts(render(field('core/gallery', 'layout')))).toEqual([['grid', 'Grid'], ['masonry', 'Masonry'], ['justified', 'Justified']]);
    expect(optionTexts(render(field('core/media_card', 'heading_level')))).toContainEqual(['h2', 'Heading 2']);
    expect(optionTexts(render(field('core/media_card', 'image_width')))).toContainEqual(['two-fifths', 'Two fifths']);
    expect(optionTexts(render(field('core/hero', 'stack_order')))).toEqual([['image-first', 'Image first'], ['text-first', 'Text first']]);
  });

  it('labels the two Button style controls differently', () => {
    const labels = registry.get('core/button')!.schema.filter(item => item.type === 'select' || item.type === 'style').map(item => item.label);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('offers one Default choice when an option is already empty', () => {
    const html = render({ name: 'order', type: 'select', label: 'Order', options: ['', 'asc', 'desc'] });
    expect(optionTexts(html)).toEqual([['', 'Default'], ['asc', 'Ascending'], ['desc', 'Descending']]);
  });
});

describe('inspector text controls', () => {
  it('labels a typed address by its field label', () => {
    const html = render({ name: 'href', type: 'url', label: 'Link to', required: true });
    const id = /<label for="([^"]+)"/.exec(html)![1];
    expect(html).toContain(`<input id="${id}" type="text" inputMode="url"`);
  });

  it('names a link field\'s web address input', () => {
    // The page search shows first; the address input is named for its field as well.
    const html = render({ name: 'link', type: 'link', label: 'Card link' }, { url: 'https://example.com' });
    expect(html).toContain('aria-label="Card link: web address"');
  });

  it('writes descriptions in the normal font and code in monospace', () => {
    expect(render({ name: 'summary', type: 'textarea', label: 'Summary', placeholder: 'A short summary' })).toContain('font-family:inherit');
    expect(render({ name: 'html', type: 'textarea', label: 'HTML' })).toContain('monospace');
  });
});

describe('rich text toolbar', () => {
  const html = renderToStaticMarkup(createElement(RichTextInput, { id: 'text', label: 'Subheading', value: '<p>Hello</p>', onChange: () => {} }));
  const buttons = [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)];

  it('uses compact icon buttons with names and tooltips', () => {
    const names = buttons.map(button => /aria-label="([^"]+)"/.exec(button[0])?.[1]);
    expect(names).toEqual(['Bold', 'Italic', 'Bulleted list', 'Numbered list', 'Link']);
    for (const [button, content] of buttons) {
      expect(button).toMatch(/title="[^"]+"/);
      expect(content).toMatch(/^<svg[^>]*aria-hidden="true"/);
      expect(content.replace(/<[^>]+>/g, '')).toBe('');
    }
  });

  it('edits text at the size of the other inspector inputs', () => {
    expect(html).toMatch(/\.rich-text-editor \{[^}]*font-size: \.85rem/);
    expect(html).toContain('.rich-text-input__button { width: 44px; height: 44px; }');
  });
});
