// One format for quotes in running text: `<blockquote><p>…</p></blockquote>`.
//
// A quote used to have a second form, a paragraph with the Site's Quote style
// (`<p class="s-quote">`) or a Text block with that style as a whole. The two
// looked different and neither interface could change the other's. Every write
// of blocks turns the old forms into the element; blocks a write does not
// touch keep what they have, so no published page changes by itself.

import type { Block } from './types.js';

/** The standard Quote style. The editor also passes a Site's own quote styles. */
export const QUOTE_STYLE_IDS: readonly string[] = ['quote'];

const ATTRIBUTES = `(?:[^>"']|"[^"]*"|'[^']*')*`;
const TOKEN = new RegExp(`<blockquote\\b(${ATTRIBUTES})>|</blockquote\\s*>|<p\\b(${ATTRIBUTES})>([\\s\\S]*?)</p\\s*>`, 'gi');
const CLASS = /\sclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
const BLOCK_TAG = /<(?:p|h[1-6]|ul|ol|blockquote|pre|table|figure|div|hr)\b/i;

/** The attributes without the quote class, or null when they do not have it. */
function withoutQuoteClass(attributes: string, classes: ReadonlySet<string>): string | null {
  const match = attributes.match(CLASS);
  const tokens = (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').split(/\s+/).filter(Boolean);
  if (!match || !tokens.some(token => classes.has(token))) return null;
  const kept = tokens.filter(token => !classes.has(token));
  return attributes.replace(match[0], kept.length ? ` class="${kept.join(' ')}"` : '');
}

/** Rich text with every quote as the element. Quoted paragraphs after each other share one. */
export function quoteElements(html: string, styleIds: readonly string[] = QUOTE_STYLE_IDS): string {
  if (!styleIds.some(id => html.includes(`s-${id}`))) return html;
  const classes = new Set(styleIds.map(id => `s-${id}`));
  let output = '', end = 0, depth = 0, open = false;
  const close = () => { if (open) { output += '</blockquote>'; open = false; } };
  for (const match of html.matchAll(TOKEN)) {
    const between = html.slice(end, match.index);
    const paragraph = match[2] === undefined ? null : withoutQuoteClass(match[2], classes);
    // Only a quoted paragraph directly after another joins its quote.
    if (between.trim() || paragraph === null || depth > 0) close();
    output += between;
    end = match.index + match[0].length;
    if (match[1] !== undefined) {
      depth += 1;
      output += `<blockquote${withoutQuoteClass(match[1], classes) ?? match[1]}>`;
    } else if (match[2] === undefined) {
      depth = Math.max(0, depth - 1);
      output += match[0];
    } else if (paragraph === null) output += match[0];
    else {
      if (depth === 0 && !open) { output += '<blockquote>'; open = true; }
      output += `<p${paragraph}>${match[3]}</p>`;
    }
  }
  close();
  return output + html.slice(end);
}

function quoteValue(value: unknown, styleIds: readonly string[]): unknown {
  if (typeof value === 'string') return quoteElements(value, styleIds);
  if (Array.isArray(value)) return value.map(item => quoteValue(item, styleIds));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, quoteValue(item, styleIds)]));
  return value;
}

/** A Text block styled as a quote holds the element instead, and no style. */
function quoteTextBlock(data: Record<string, unknown>): Record<string, unknown> {
  const { style_id: _style, ...rest } = data;
  const html = typeof data.html === 'string' ? data.html : '';
  const text = html.trim();
  if (!text || /<blockquote\b/i.test(text)) return rest;
  return { ...rest, html: `<blockquote>${BLOCK_TAG.test(text) ? text : `<p>${text}</p>`}</blockquote>` };
}

/** One block's data with its quotes as elements. Authored code (`core/html`) is left as written. */
export function quoteBlockData(type: string, data: Record<string, unknown>, styleIds: readonly string[] = QUOTE_STYLE_IDS): Record<string, unknown> {
  if (type === 'core/html') return data;
  const next = quoteValue(data, styleIds) as Record<string, unknown>;
  return type === 'core/prose' && typeof next.style_id === 'string' && styleIds.includes(next.style_id) ? quoteTextBlock(next) : next;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * The tree a write leaves, with quotes in the one format. Only what the write
 * adds or changes is converted: a value that `before` holds in the same block
 * stays, and with it the look of a page nobody has edited. Returns the tree
 * itself when nothing changes.
 */
export function oneQuoteFormat(before: readonly Block[] | undefined | null, after: Block[]): Block[] {
  const previous = new Map<string, Block>();
  const index = (blocks: readonly Block[]) => {
    for (const block of blocks) {
      if (!block || typeof block !== 'object') continue;
      if (typeof block.id === 'string') previous.set(block.id, block);
      if (Array.isArray(block.children)) index(block.children);
      for (const slot of block.slots ?? []) if (Array.isArray(slot)) index(slot);
    }
  };
  index(before ?? []);
  const convert = (block: Block): Block => {
    if (!block || typeof block !== 'object') return block;
    const next = { ...block };
    const data = block.data;
    if (data && typeof data === 'object') {
      const old = previous.get(block.id);
      const stored = old?.type === block.type ? old.data ?? {} : {};
      const changed = Object.keys(data).filter(key => !Object.hasOwn(stored, key) || !same(stored[key], data[key]));
      // A Text block's style and text are one quote, so either brings the other.
      if (block.type === 'core/prose' && (changed.includes('html') || changed.includes('style_id'))) changed.push('html', 'style_id');
      const part = Object.fromEntries([...new Set(changed)].filter(key => Object.hasOwn(data, key)).map(key => [key, data[key]]));
      const converted = quoteBlockData(block.type, part);
      if (!same(part, converted)) {
        next.data = { ...data, ...converted };
        for (const key of Object.keys(part)) if (!Object.hasOwn(converted, key)) delete next.data[key];
      }
    }
    if (Array.isArray(block.children)) next.children = block.children.map(convert);
    if (Array.isArray(block.slots)) next.slots = block.slots.map(slot => Array.isArray(slot) ? slot.map(convert) : slot);
    return next;
  };
  const next = after.map(convert);
  return same(after, next) ? after : next;
}
