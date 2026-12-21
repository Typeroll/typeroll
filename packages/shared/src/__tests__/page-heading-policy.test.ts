import { describe, expect, it } from 'vitest';
import { countBlockH1s, htmlHasH1, isRepeatedPageTitle, normalizePageH1s, pageBodyH1s, pageHeadingError, resolveHtmlH1Conflict, resolveTemplateH1Conflict } from '../page-heading-policy.js';
import { composePageWithTemplate, renderBlocks } from '../render-blocks.js';
import { buildCoreBlockRegistry } from '../core-blocks.js';
import type { Block } from '../types.js';

const title: Block = { id: 'title', type: 'template/page_title', data: {} };
const heading: Block = { id: 'body-title', type: 'core/heading', data: { level: 'h1', text: 'Body title' } };

describe('one Page H1', () => {
  it('rejects body H1 with a template title, including nested slots', () => {
    const body = [{ id: 'columns', type: 'core/columns', data: {}, slots: [[heading]] }];
    expect(pageHeadingError({ blocks: body }, [title])).toBe('The page template already shows the page title as the H1, and a page has only one H1. On this page, "Body title" is also H1: change it to H2, or remove a heading that repeats the title, then save.');
    expect(pageHeadingError({ blocks: [heading] })).toBeNull();
    expect(pageHeadingError({ blocks: [heading, { ...heading, id: 'second' }] })).toContain('one H1');
  });
  it('names every body H1 and the block that holds it', () => {
    const html: Block = { id: 'html', type: 'core/html', data: { html: '<h1 class="x">Intro <em>text</em></h1><h2>No</h2>' } };
    const rich: Block = { id: 'rich', type: 'core/rich_heading', data: { level: 'h1', html: 'Rich &amp; bold' } };
    expect(pageBodyH1s([heading, { id: 'c', type: 'core/container', data: {}, children: [html, rich] }, title])).toEqual([
      { block_id: 'body-title', type: 'core/heading', text: 'Body title' },
      { block_id: 'html', type: 'core/html', text: 'Intro text' },
      { block_id: 'rich', type: 'core/rich_heading', text: 'Rich & bold' },
      { block_id: 'title', type: 'template/page_title', text: '' },
    ]);
    expect(pageHeadingError({ blocks: [heading, html, title] }, [title])).toContain('"Body title", "Intro text" and the Page title block are also H1: change them to H2');
  });
  it('removes a heading that repeats the title and demotes other body H1s in one step', () => {
    const repeated: Block = { id: 'seeded', type: 'core/heading', data: { level: 'h1', text: ' Julkampanj ' } };
    const other: Block = { id: 'other', type: 'core/heading', data: { level: 'h1', text: 'Erbjudanden', anchor: 'offers' } };
    const blocks = [repeated, { id: 'cols', type: 'core/columns', data: {}, slots: [[other], [{ ...repeated, id: 'nested' }]] }];
    expect(isRepeatedPageTitle(repeated, 'julkampanj')).toBe(true);
    expect(isRepeatedPageTitle({ ...repeated, data: { ...repeated.data, level: 'h2' } }, 'Julkampanj')).toBe(false);
    const fixed = resolveTemplateH1Conflict(blocks, 'Julkampanj');
    expect(fixed).toEqual([{ id: 'cols', type: 'core/columns', data: {}, slots: [[{ ...other, data: { ...other.data, level: 'h2' } }], []] }]);
    expect(pageHeadingError({ blocks: fixed }, [title])).toBeNull();
    expect(blocks[0]).toBe(repeated);
  });
  it('preserves the template H1 even when the body slot appears first, without mutating data', () => {
    const before = JSON.stringify(heading);
    const blocks = composePageWithTemplate([{ id: 'slot', type: 'template_content_slot', data: {} }, title], [heading]);
    const html = renderBlocks(blocks, { registry: buildCoreBlockRegistry(), context: { page: { title: 'Template title' } } });
    expect(html).toMatch(/<h2\b[^>]*>Body title<\/h2>/);
    expect(html).toMatch(/<h1\b[^>]*>Template title<\/h1>/);
    expect(JSON.stringify(heading)).toBe(before);
  });
  it('ignores comments and raw text while preserving attributes and anchors on legacy HTML', () => {
    const html = '<!-- <h1>comment</h1> --><script>const sample="<h1>x</h1>"</script><h1 id="title">Title</h1><h1 id="details">Details</h1>';
    expect(normalizePageH1s(html)).toBe(html.replace('<h1 id="details">Details</h1>', '<h2 id="details">Details</h2>'));
    expect(countBlockH1s([{ id: 'html', type: 'core/html', data: { html } }])).toBe(2);
    expect(pageHeadingError({ content_mode: 'html', html_content: '<h1>Only title</h1>' }, [title])).toBeNull();
  });
});

describe('body_html H1 under a template title', () => {
  it('removes an H1 that repeats the title and demotes other H1s to H2', () => {
    const fixed = resolveHtmlH1Conflict('<h1 class="x">Our &amp; news</h1><p>Lead</p><h1>Other</h1><h2>Kept</h2>', 'Our & news');
    expect(fixed).toEqual({ html: '<p>Lead</p><h2>Other</h2><h2>Kept</h2>', removed: 1, demoted: 1 });
    expect(htmlHasH1(fixed.html)).toBe(false);
  });

  it('leaves a body without H1 unchanged and ignores H1 text inside code', () => {
    expect(resolveHtmlH1Conflict('<p>Only text</p>', 'Title')).toEqual({ html: '<p>Only text</p>', removed: 0, demoted: 0 });
    expect(htmlHasH1('<pre><code>&lt;h1&gt;x&lt;/h1&gt;</code></pre>')).toBe(false);
  });
});
