import { describe, expect, it } from 'vitest';
import { oneQuoteFormat, quoteBlockData, quoteElements } from '../quote-format.js';
import type { Block } from '../types.js';

const prose = (id: string, data: Record<string, unknown>): Block => ({ id, type: 'core/prose', data });

describe('quotes have one format', () => {
  it('turns styled paragraphs into the element, and paragraphs after each other into one', () => {
    expect(quoteElements('<p>A</p><p class="s-quote">B</p>\n<p class="s-quote">C</p><p>D</p><p class=\'s-quote\'>E</p>'))
      .toBe('<p>A</p><blockquote><p>B</p>\n<p>C</p></blockquote><p>D</p><blockquote><p>E</p></blockquote>');
  });
  it('keeps other attributes and classes, and text between quotes separates them', () => {
    expect(quoteElements('<p id="q" class="s-quote s-lead" title="a > b">B</p>text<p class="s-quote">C</p>'))
      .toBe('<blockquote><p id="q" class="s-lead" title="a > b">B</p></blockquote>text<blockquote><p>C</p></blockquote>');
  });
  it('never nests a quote in a quote, and leaves similar class names alone', () => {
    expect(quoteElements('<blockquote class="s-quote"><p class="s-quote">A</p></blockquote>')).toBe('<blockquote><p>A</p></blockquote>');
    const other = '<p class="s-quote-large">A</p><p data-class="s-quote">B</p>';
    expect(quoteElements(other)).toBe(other);
  });
  it('gives the same result a second time', () => {
    const once = quoteElements('<p class="s-quote">A</p><p>B</p>');
    expect(quoteElements(once)).toBe(once);
  });
  it('turns a Text block styled as a quote into a quote in its text', () => {
    expect(quoteBlockData('core/prose', { style_id: 'quote', html: '<p>A</p><p>B</p>' })).toEqual({ html: '<blockquote><p>A</p><p>B</p></blockquote>' });
    expect(quoteBlockData('core/prose', { style_id: 'quote', html: 'A <b>b</b>' })).toEqual({ html: '<blockquote><p>A <b>b</b></p></blockquote>' });
    expect(quoteBlockData('core/prose', { style_id: 'quote', html: '<p class="s-quote">A</p>' })).toEqual({ html: '<blockquote><p>A</p></blockquote>' });
    expect(quoteBlockData('core/prose', { style_id: 'lead', html: '<p>A</p>' })).toEqual({ style_id: 'lead', html: '<p>A</p>' });
  });
  it('leaves authored code and other block types with a style as written', () => {
    const code = { html: '<p class="s-quote">A</p>' };
    expect(quoteBlockData('core/html', code)).toBe(code);
    expect(quoteBlockData('core/text', { style_id: 'quote', text: 'A' })).toEqual({ style_id: 'quote', text: 'A' });
  });
});

describe('a write converts only what it changes', () => {
  const old = '<p class="s-quote">A</p>';
  it('keeps untouched blocks, at any depth', () => {
    const before: Block[] = [{ id: 's', type: 'core/section', data: {}, children: [prose('a', { html: old }), prose('b', { style_id: 'quote', html: '<p>B</p>' })] }];
    const after = structuredClone(before);
    after[0]!.children!.push(prose('c', { html: old }));
    after[0]!.children![1]!.data!.max_width = 'wide';
    const result = oneQuoteFormat(before, after)[0]!.children!;
    expect(result[0]!.data).toEqual({ html: old });
    expect(result[1]!.data).toEqual({ style_id: 'quote', html: '<p>B</p>', max_width: 'wide' });
    expect(result[2]!.data).toEqual({ html: '<blockquote><p>A</p></blockquote>' });
    expect(after[0]!.children![2]!.data).toEqual({ html: old });
  });
  it('converts a block whose text or quote style the write changes', () => {
    const before = [prose('a', { style_id: 'quote', html: '<p>A</p>' }), prose('b', { html: '<p>B</p>', max_width: 'wide' })];
    const after = [prose('a', { style_id: 'quote', html: '<p>A!</p>' }), prose('b', { style_id: 'quote', html: '<p>B</p>', max_width: 'wide' })];
    expect(oneQuoteFormat(before, after).map(block => block.data)).toEqual([
      { html: '<blockquote><p>A!</p></blockquote>' },
      { html: '<blockquote><p>B</p></blockquote>', max_width: 'wide' },
    ]);
  });
  it('reaches slots and repeated items, and returns the tree itself when there is nothing to do', () => {
    const tree: Block[] = [{ id: 'c', type: 'core/columns', data: {}, slots: [[{ id: 'f', type: 'core/faq', data: { items: [{ question: 'Q', answer: old }] } }]] }];
    expect(oneQuoteFormat([], tree)[0]!.slots![0]![0]!.data).toEqual({ items: [{ question: 'Q', answer: '<blockquote><p>A</p></blockquote>' }] });
    const plain = [prose('a', { html: '<p>A</p>' })];
    expect(oneQuoteFormat([], plain)).toBe(plain);
  });
});
