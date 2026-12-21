import type { Block } from './types.js';

const HTML_H1 = /<!--[\s\S]*?-->|<(script|style|textarea)\b[^>]*>[\s\S]*?<\/\1\s*>|<h1\b([^>]*)>([\s\S]*?)<\/h1\s*>/gi;

/** A final guard for legacy/custom HTML. Do not rewrite comments or raw text. */
export function normalizePageH1s(html: string, keepFirst = true): string {
  let seen = false;
  return html.replace(HTML_H1, (whole, rawText: string | undefined, attrs: string | undefined, content: string) => {
    if (rawText || attrs === undefined) return whole;
    if (keepFirst && !seen) { seen = true; return whole; }
    return `<h2${attrs}>${content}</h2>`;
  });
}

function countHtmlH1s(html: string): number {
  return Array.from(html.matchAll(HTML_H1)).filter(match => match[2] !== undefined).length;
}

function isH1(block: Block): boolean {
  return (['core/heading', 'core/rich_heading'].includes(block.type) && block.data?.level === 'h1')
    || (block.type === 'template/page_title' && (block.data?.level ?? 'h1') === 'h1');
}

export function countBlockH1s(blocks: Block[]): number {
  return blocks.reduce((count, block) => count + Number(isH1(block))
    + (['core/html', 'core/prose'].includes(block.type) ? countHtmlH1s(String(block.data?.html ?? '')) : 0)
    + countBlockH1s(block.children ?? [])
    + (block.slots ?? []).reduce((sum, slot) => sum + countBlockH1s(slot), 0), 0);
}

/** Preserve authored text and IDs; only the duplicate semantic level changes. */
export function demoteBodyH1s(blocks: Block[]): Block[] {
  return blocks.map(block => ({ ...block,
    data: { ...block.data,
      ...(isH1(block) ? { level: 'h2' } : {}),
      ...(['core/html', 'core/prose'].includes(block.type) && typeof block.data?.html === 'string'
        ? { html: normalizePageH1s(block.data.html, false) } : {}),
    },
    ...(block.children ? { children: demoteBodyH1s(block.children) } : {}),
    ...(block.slots ? { slots: block.slots.map(demoteBodyH1s) } : {}),
  }));
}

/** Visible text of a heading's stored HTML or text, on one line. */
function plainText(value: unknown): string {
  return String(value ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
}

/** One H1 of a Page body: the block holding it and its visible text ('' when it has none). */
export interface PageBodyH1 { block_id: string; type: string; text: string }

/** The H1s of a Page body, in order, with the block that holds each (HTML blocks once per H1). */
export function pageBodyH1s(blocks: Block[]): PageBodyH1[] {
  return blocks.flatMap(block => [
    ...(isH1(block) ? [{ block_id: block.id, type: block.type, text: block.type === 'template/page_title' ? '' : plainText(block.data?.text ?? block.data?.html) }] : []),
    ...(['core/html', 'core/prose'].includes(block.type)
      ? Array.from(String(block.data?.html ?? '').matchAll(HTML_H1)).filter(match => match[2] !== undefined)
        .map(match => ({ block_id: block.id, type: block.type, text: plainText(match[3]) }))
      : []),
    ...pageBodyH1s(block.children ?? []),
    ...(block.slots ?? []).flatMap(slot => pageBodyH1s(slot)),
  ]);
}

const sameText = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'accent' }) === 0;

/** Heading blocks that only repeat the page title as an H1, which a title-providing template shows already. */
export function isRepeatedPageTitle(block: Block, title: string): boolean {
  return ['core/heading', 'core/rich_heading'].includes(block.type) && isH1(block)
    && Boolean(plainText(title)) && sameText(plainText(block.data?.text ?? block.data?.html), plainText(title));
}

/**
 * The one-step fix when a Page template provides the H1: heading blocks that
 * only repeat the page title are removed (the template shows that title) and
 * every other body H1 becomes an H2, its text and IDs kept.
 */
export function resolveTemplateH1Conflict(blocks: Block[], title: string): Block[] {
  const strip = (list: Block[]): Block[] => list.filter(block => !isRepeatedPageTitle(block, title)).map(block => ({
    ...block,
    ...(block.children ? { children: strip(block.children) } : {}),
    ...(block.slots ? { slots: block.slots.map(strip) } : {}),
  }));
  return demoteBodyH1s(strip(blocks));
}

/**
 * The same fix for an HTML body (body_html, a Text block) when the template
 * already shows the page title as the H1: an H1 that repeats the title is
 * removed and every other H1 becomes an H2 with its attributes and text kept.
 * Comments and raw text are left alone.
 */
export function resolveHtmlH1Conflict(html: string, title: string): { html: string; removed: number; demoted: number } {
  let removed = 0;
  let demoted = 0;
  const out = html.replace(HTML_H1, (whole, rawText: string | undefined, attrs: string | undefined, content: string) => {
    if (rawText || attrs === undefined) return whole;
    if (plainText(title) && sameText(plainText(content), plainText(title))) {
      removed++;
      return '';
    }
    demoted++;
    return `<h2${attrs}>${content}</h2>`;
  });
  return { html: out, removed, demoted };
}

/** Whether an HTML string has an H1 (comments and raw text excluded). */
export function htmlHasH1(html: string): boolean {
  return countHtmlH1s(html) > 0;
}

function quoted(h1s: PageBodyH1[]): string {
  const names = [...new Set(h1s.map(h1 => h1.type === 'template/page_title' ? 'the Page title block'
    : h1.text ? `"${h1.text.length > 60 ? `${h1.text.slice(0, 57)}…` : h1.text}"` : ['core/html', 'core/prose'].includes(h1.type) ? 'the H1 in the HTML' : 'an empty H1 heading'))];
  const shown = names.slice(0, 3);
  const list = shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0] ?? 'the H1';
  return names.length > 3 ? `${list} and ${names.length - 3} more` : list;
}

export function pageHeadingError(body: { blocks?: Block[]; content_mode?: string; html_content?: string }, templateBlocks: Block[] = []): string | null {
  const bodyCount = body.content_mode === 'html'
    ? countHtmlH1s(body.html_content ?? '') : countBlockH1s(body.blocks ?? []);
  const templateCount = body.content_mode === 'html' ? 0 : countBlockH1s(templateBlocks);
  if (templateCount && bodyCount) {
    const h1s = pageBodyH1s(body.blocks ?? []);
    return `The page template already shows the page title as the H1, and a page has only one H1. On this page, ${quoted(h1s)} ${h1s.length === 1 ? 'is' : 'are'} also H1: change ${h1s.length === 1 ? 'it' : 'them'} to H2, or remove a heading that repeats the title, then save.`;
  }
  if (bodyCount > 1) return 'A Page should have one H1. Keep the main title as H1 and change the other headings to H2 before saving.';
  return null;
}
