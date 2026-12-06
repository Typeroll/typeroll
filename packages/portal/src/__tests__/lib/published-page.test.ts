import { describe, expect, it } from 'vitest';
import { publishedBodyOptions, publishedBodyPart, publishedPageProjection } from '../../lib/publishing/published-page';
import { publishedMarkdownToHtml } from '../../lib/publishing/published-markdown-html';

function publication() {
  return { site_url: 'https://site.example.test', contentTypes: [{ id: 'company', route_template: '/companies/{slug}/', fields: [
    { name: 'programs', type: 'array', fields: [{ name: 'name', type: 'text' }, { name: 'private_note', type: 'text', rendered: false }] },
    { name: 'claim_email', type: 'text', rendered: false },
  ] }], pages: [{ id: 'company-one', title: 'Published Company', slug: 'company-one', content_type: 'company', status: 'published',
    fields: { programs: [{ name: 'Public program', private_note: 'PRIVATE' }], claim_email: 'private@example.test', unknown: 'UNDECLARED' },
    _provenance: { private: 'INTERNAL' }, html_content: '<p>Arbitrary page content</p>' }] };
}
describe('verified published page projection', () => {
  it('returns public structured facts and a stable source revision without provenance or private fields', () => {
    const result = publishedPageProjection(publication(), 'company-one')!;
    expect(result.page).toEqual({ id: 'company-one', title: 'Published Company', content_type: 'company', status: 'published',
      fields: { programs: [{ name: 'Public program' }] }, url: 'https://site.example.test/companies/company-one' });
    expect(result.revision).toMatch(/^[a-f0-9]{64}$/);
    expect(Object.keys(result)).toEqual(['page', 'revision', 'body']);
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|INTERNAL|UNDECLARED|private@example/);
    const changed = publication(); changed.pages[0]!.fields.claim_email = 'other-private@example.test';
    expect(publishedPageProjection(changed, 'company-one')!.revision).toBe(result.revision);
  });
  it('does not return a draft or substitute a different profile', () => {
    const source = publication(); source.pages[0]!.status = 'draft';
    expect(publishedPageProjection(source, 'company-one')).toBeNull();
    expect(publishedPageProjection(publication(), 'missing')).toBeNull();
  });
  it('binds the revision to actual public facts and address', () => {
    const source = publication(), before = publishedPageProjection(source, 'company-one')!;
    source.pages[0]!.fields.programs[0]!.name = 'New published program';
    expect(publishedPageProjection(source, 'company-one')!.revision).not.toBe(before.revision);
  });
  it('refuses off-site or credential-bearing public addresses', () => {
    const source = publication() as Record<string, any>;
    source.pages[0].path = '//other.example.test/stolen';
    expect(publishedPageProjection(source, 'company-one')).toBeNull();
    source.pages[0].path = '/company'; source.site_url = 'https://user:password@site.example.test';
    expect(publishedPageProjection(source, 'company-one')).toBeNull();
  });
});

function blocksPublication(blocks: unknown[]) {
  return { site_url: 'https://site.example.test', contentTypes: [{ id: 'page', route_template: '/{slug}', fields: [] }], pages: [
    { id: 'about', title: 'About us', slug: 'about', content_type: 'page', status: 'published', content_mode: 'blocks', blocks },
  ] };
}

describe('published page body', () => {
  it('reads the readable text of the frozen blocks, without hidden blocks, forms or private fields', () => {
    const source = blocksPublication([
      { id: 'h', type: 'core/heading', data: { text: 'What we do', level: 'h2' } },
      { id: 'p', type: 'core/prose', data: { html: '<p>We move <strong>homes</strong> and offices. <a href="/contact/">Contact us</a>.</p>' } },
      { id: 'hidden', type: 'core/prose', data: { html: '<p>HIDDEN on every screen</p>' }, hidden_on: ['mobile', 'tablet', 'laptop', 'desktop', 'wide'] },
      { id: 'mobile', type: 'core/prose', data: { html: '<p>Shown on larger screens</p>' }, hidden_on: ['mobile'] },
      { id: 'f', type: 'core/form', data: { form_id: 'SECRET_FORM' } },
      { id: 'raw', type: 'core/html', data: { html: '<script>RAW_SCRIPT()</script>' } },
    ]);
    const body = publishedPageProjection(source, 'about')!.body;
    expect(body).toEqual({ text: expect.any(String), truncated: false, next_offset: null });
    expect(body.text).toContain('# About us');
    expect(body.text).toContain('URL: https://site.example.test/about');
    expect(body.text).toContain('## What we do');
    expect(body.text).toContain('We move **homes** and offices. [Contact us](https://site.example.test/contact/).');
    expect(body.text).toContain('Shown on larger screens');
    expect(body.text).not.toMatch(/HIDDEN|SECRET_FORM|RAW_SCRIPT/);
  });

  it('reads public fields and HTML-mode bodies, never private fields or provenance', () => {
    const source = publication() as Record<string, any>;
    source.contentTypes[0].fields.push({ name: 'summary', type: 'richtext', label: 'Summary' });
    source.pages[0].fields.summary = '<p>Public summary</p>';
    source.pages[0].content_mode = 'html';
    const body = publishedPageProjection(source, 'company-one')!.body;
    expect(body.text).toContain('Public summary');
    expect(body.text).toContain('Arbitrary page content');
    expect(body.text).not.toMatch(/PRIVATE|INTERNAL|UNDECLARED|private@example/);
  });

  it('pages a long body at paragraph boundaries; the parts join to the whole text', () => {
    const paragraphs = Array.from({ length: 40 }, (_, index) => ({ id: `p${index}`, type: 'core/prose', data: { html: `<p>Paragraph ${index} ${'word '.repeat(20)}</p>` } }));
    const source = blocksPublication(paragraphs);
    const whole = publishedPageProjection(source, 'about', { max_chars: 100_000 })!.body;
    expect(whole.truncated).toBe(false);
    const parts: string[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const body: ReturnType<typeof publishedBodyPart> = publishedPageProjection(source, 'about', { max_chars: 500, offset })!.body;
      expect(body.text.length).toBeLessThanOrEqual(500);
      expect(body.truncated).toBe(body.next_offset !== null);
      if (body.next_offset !== null) expect(body.text.endsWith('\n\n')).toBe(true);
      parts.push(body.text);
      offset = body.next_offset;
    }
    expect(parts.length).toBeGreaterThan(5);
    expect(parts.join('')).toBe(whole.text);
    expect(publishedPageProjection(source, 'about', { offset: whole.text.length + 10 })!.body).toEqual({ text: '', truncated: false, next_offset: null });
  });

  it('cuts inside a long paragraph at a word or, failing that, without splitting a character', () => {
    expect(publishedBodyPart('a'.repeat(99) + ' ' + 'b'.repeat(150), { max_chars: 120 })).toEqual({ text: 'a'.repeat(99) + ' ', truncated: true, next_offset: 100 });
    const emoji = 'x'.repeat(99) + '😀' + 'y'.repeat(50);
    const part = publishedBodyPart(emoji, { max_chars: 100 });
    expect(part).toEqual({ text: 'x'.repeat(99), truncated: true, next_offset: 99 });
    expect(publishedBodyPart(emoji, { max_chars: 100, offset: 99 }).text.startsWith('😀')).toBe(true);
  });

  it('returns HTML for the same part only when asked', () => {
    const source = blocksPublication([
      { id: 'h', type: 'core/heading', data: { text: 'Prices & terms', level: 'h2' } },
      { id: 't', type: 'core/table', data: { rows: [{ cells: [{ html: 'Plan', header: true }, { html: 'Price', header: true }] }, { cells: [{ html: 'Basic' }, { html: '10 | 20' }] }] } },
    ]);
    expect(publishedPageProjection(source, 'about')!.body).not.toHaveProperty('html');
    const body = publishedPageProjection(source, 'about', { include_html: true })!.body;
    expect(body.html).toContain('<h1>About us</h1>');
    expect(body.html).toContain('<h2>Prices &amp; terms</h2>');
    expect(body.html).toContain('<table><thead><tr><th>Plan</th><th>Price</th></tr></thead><tbody><tr><td>Basic</td><td>10 | 20</td></tr></tbody></table>');
    const part = publishedPageProjection(source, 'about', { include_html: true, max_chars: 100 })!.body;
    expect(part.truncated).toBe(true);
    expect(part.html).toBe(publishedMarkdownToHtml(part.text));
  });

  it('keeps the revision a digest of the public facts', () => {
    const before = publishedPageProjection(blocksPublication([{ id: 'p', type: 'core/prose', data: { html: '<p>One</p>' } }]), 'about')!;
    const after = publishedPageProjection(blocksPublication([{ id: 'p', type: 'core/prose', data: { html: '<p>Two</p>' } }]), 'about')!;
    expect(after.body.text).not.toBe(before.body.text);
    expect(after.revision).toBe(before.revision);
  });
});

describe('published body options', () => {
  it('reads defaults, bounds and the HTML flag from the query', () => {
    expect(publishedBodyOptions(new URLSearchParams())).toEqual({ max_chars: undefined, offset: undefined, include_html: false });
    expect(publishedBodyOptions(new URLSearchParams('max_chars=500&offset=1200&include_html=true'))).toEqual({ max_chars: 500, offset: 1200, include_html: true });
    for (const query of ['max_chars=99', 'max_chars=100001', 'max_chars=abc', 'max_chars=1.5', 'offset=-1', 'include_html=yes']) {
      expect(publishedBodyOptions(new URLSearchParams(query))).toHaveProperty('error');
    }
  });
});

describe('published Markdown as HTML', () => {
  it('escapes text and keeps only safe link and image addresses', () => {
    const html = publishedMarkdownToHtml([
      '## A <b>bold</b> claim',
      'Text with \\*stars\\* and [a link](https://example.test/a_(b)) and [bad](javascript:alert(1)) and **strong *nested*** words.  \nNext line',
      '- One\n- Two\n   - Nested',
      '3. Third\n4. Fourth',
      '> Quoted',
      '![A <chart>](https://example.test/c.png)',
      '```\n<script>x</script>\n```',
      '---',
    ].join('\n\n'));
    expect(html).toBe([
      '<h2>A &lt;b&gt;bold&lt;/b&gt; claim</h2>',
      '<p>Text with *stars* and <a href="https://example.test/a_(b)">a link</a> and bad and <strong>strong <em>nested</em></strong> words.<br>Next line</p>',
      '<ul><li>One</li><li>Two<ul><li>Nested</li></ul></li></ul>',
      '<ol start="3"><li>Third</li><li>Fourth</li></ol>',
      '<blockquote><p>Quoted</p></blockquote>',
      '<p><img src="https://example.test/c.png" alt="A &lt;chart&gt;"></p>',
      '<pre><code>&lt;script&gt;x&lt;/script&gt;</code></pre>',
      '<hr>',
    ].join('\n'));
  });
});
