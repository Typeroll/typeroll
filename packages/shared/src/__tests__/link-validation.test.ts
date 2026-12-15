import { describe, expect, it } from 'vitest';
import {
  LINK_ISSUE_SEVERITY,
  POST_BUILD_LINK_CODE,
  collectLinks,
  linkFragmentIssue,
  linkIssueSeverity,
  linkSyntaxIssue,
  linkTargetIssue,
  normalizeLinkPath,
} from '../link-validation.mjs';

const code = (href: string, attribute = true) => linkSyntaxIssue(href, { attribute })?.code ?? null;

describe('linkSyntaxIssue', () => {
  it('refuses what the build cannot parse', () => {
    // An old news post: a space after the scheme made a 2,051-page build fail after 20 minutes.
    expect(linkSyntaxIssue('http:// www.example.com')).toMatchObject({ code: 'link_invalid', message: expect.stringContaining('contains a space') });
    expect(code('https://')).toBe('link_invalid');
    expect(code('http://exa mple.com/')).toBe('link_invalid');
    expect(code('//exa mple.com/')).toBe('link_invalid');
  });

  it('reports malformed URLs the build tolerates as warnings', () => {
    expect(code('')).toBe('link_empty');
    expect(code('   ')).toBe('link_empty');
    expect(code('', false)).toBeNull(); // an empty link field means "no link"
    expect(code('http://Http://shop.example')).toBe('link_scheme_doubled');
    expect(code('https://https//shop.example')).toBe('link_scheme_doubled');
    expect(code('https:example.com')).toBe('link_scheme_slashes');
    expect(code('http:/example.com')).toBe('link_scheme_slashes');
    expect(code('https:///example.com')).toBe('link_scheme_slashes');
    expect(code('https://shop')).toBe('link_host_invalid');
    expect(code('http://localhost:3000/x')).toBe('link_host_invalid');
    expect(code('htp://example.com')).toBe('link_scheme_unknown');
    expect(linkSyntaxIssue('htp://example.com')!.message).toContain('Did you mean https:?');
    expect(code('foo:bar')).toBe('link_scheme_unknown');
    expect(code('javascript:void(0)')).toBe('link_scheme_unknown');
    expect(code('news/post')).toBe('link_relative');
    expect(code('../news/post')).toBe('link_relative');
    expect(linkSyntaxIssue('www.example.com')).toMatchObject({ code: 'link_relative', message: expect.stringContaining('https://') });
    expect(code('/a b')).toBe('link_whitespace');
    expect(code('https://www.example.com/a b')).toBe('link_whitespace');
    expect(code('mailto:info@example.com ')).toBeNull();
    for (const issue of ['link_empty', 'link_scheme_doubled', 'link_scheme_slashes', 'link_host_invalid', 'link_scheme_unknown', 'link_relative', 'link_whitespace'] as const) {
      expect(LINK_ISSUE_SEVERITY[issue]).toBe('warning');
    }
  });

  it('accepts well-formed links, fragments, queries and bindings', () => {
    for (const href of ['/', '/news/post/', 'https://www.example.com/a?b=1#c', '//cdn.example.com/x.js', 'mailto:info@example.com', 'tel:+4612345',
      '#ar-1900', '#', '?page=2', '{{page.url}}', 'https://[::1]/', 'https://example.com/a%20b']) {
      expect(code(href), href).toBeNull();
    }
  });
});

describe('linkTargetIssue', () => {
  it('classifies targets exactly as the post-build validator does', () => {
    expect(linkTargetIssue({ invalid: true })).toEqual({ code: 'link_invalid' });
    expect(linkTargetIssue({ loop: true })).toEqual({ code: 'link_redirect_loop' });
    expect(linkTargetIssue({})).toEqual({ code: 'link_target_missing' });
    expect(linkTargetIssue({ redirected: true })).toEqual({ code: 'link_target_missing' });
    expect(linkTargetIssue({ file: 'a/index.html' })).toBeNull();
    expect(linkTargetIssue({ file: 'a/index.html', redirected: true })).toEqual({ code: 'link_redirected' });
    expect(linkTargetIssue({ external: true })).toBeNull();
    expect(linkTargetIssue({ external: true, redirected: true })).toEqual({ code: 'link_redirected' });
    // A demo publishes links to pages not built yet as planned links.
    expect(linkTargetIssue({}, { demo: true })).toEqual({ code: 'link_target_planned' });
    expect(linkTargetIssue({ invalid: true }, { demo: true })).toEqual({ code: 'link_invalid' });
    // A path another deployment serves is not checked here, unless a redirect led there.
    expect(linkTargetIssue({}, { owner: 'shop' })).toEqual({ code: 'link_target_owned_elsewhere' });
    expect(linkTargetIssue({ redirected: true }, { owner: 'shop' })).toEqual({ code: 'link_target_missing' });
  });

  it('blocks only what post-build validation refuses', () => {
    const blocking = Object.entries(LINK_ISSUE_SEVERITY).filter(([, severity]) => severity === 'error').map(([issue]) => issue).sort();
    expect(blocking).toEqual(['link_invalid', 'link_redirect_loop', 'link_target_missing']);
    for (const issue of blocking) expect(POST_BUILD_LINK_CODE[issue as keyof typeof POST_BUILD_LINK_CODE]).toBe('internal_target_missing');
    expect(linkIssueSeverity('link_target_missing')).toBe('error');
    expect(linkIssueSeverity('link_target_missing', { mayNotRender: true })).toBe('warning');
    expect(linkIssueSeverity('link_relative')).toBe('warning');
  });
});

describe('linkFragmentIssue', () => {
  it('reports anchors no element carries, and same-page anchors written as links to the homepage', () => {
    expect(linkFragmentIssue({ href: '#kept', fragment: 'kept', resolves: true, targetPath: '/history' })).toBeNull();
    expect(linkFragmentIssue({ href: '#gone', fragment: 'gone', resolves: false, targetPath: '/history', sourcePath: '/history' }))
      .toMatchObject({ code: 'link_fragment_missing', message: expect.stringContaining('/history has no element with that id') });
    // `/#ar-1900` on /history opens the homepage, not the year heading on /history.
    const sameDocument = linkFragmentIssue({ href: '/#ar-1900', fragment: 'ar-1900', resolves: false, targetPath: '/', sourcePath: '/history', sourceHasFragment: true });
    expect(sameDocument).toMatchObject({ code: 'link_fragment_missing', message: expect.stringContaining('Write #ar-1900') });
    expect(LINK_ISSUE_SEVERITY.link_fragment_missing).toBe('warning');
  });
});

describe('collectLinks', () => {
  it('finds hrefs in HTML and link fields with their block and field', () => {
    const blocks = [
      { id: 'b1', type: 'core/button', data: { href: '/x', label: 'Go' } },
      { id: 'b2', type: 'core/prose', data: { html: '<p><a class="a" href="http:// www.example.com">x</a><a href=\'/q?a=1&amp;b=2\'>q</a><link rel="stylesheet" href="/s.css"></p>' } },
      { id: 'b3', type: 'custom/card', data: { video_url: '/v', link: { page_id: 'p', url: '/fallback' }, cta: { href: '/cta' } } },
      { id: 'b4', type: 'core/container', data: {}, children: [{ id: 'b5', type: 'core/image', data: { link: '/inner', alt: 'x' } }] },
    ];
    expect(collectLinks(blocks, { field: 'blocks' }).map(link => [link.href, link.block?.id, link.field, link.mayNotRender, link.attribute])).toEqual([
      ['/x', 'b1', 'href', false, false],
      ['http:// www.example.com', 'b2', 'html', false, true],
      ['/q?a=1&b=2', 'b2', 'html', false, true],
      ['/s.css', 'b2', 'html', true, true], // not an <a>
      ['/v', 'b3', 'video_url', true, false], // a url field need not render as a link
      ['/fallback', 'b3', 'link', true, false], // the linked page's address renders instead
      ['/cta', 'b3', 'cta', false, false],
      ['/inner', 'b5', 'link', false, false],
    ]);
  });

  it('names Page fields and marks them as values that may not render', () => {
    expect(collectLinks({ website_link: 'https://shop', body: '<a href="">x</a>' }, { field: 'fields', mayNotRender: true })).toEqual([
      { href: 'https://shop', attribute: false, block: null, field: 'fields.website_link', mayNotRender: true },
      { href: '', attribute: true, block: null, field: 'fields.body', mayNotRender: true },
    ]);
    expect(collectLinks('<a href=/plain>x</a>', { field: 'html_content' })).toEqual([{ href: '/plain', attribute: true, block: null, field: 'html_content', mayNotRender: false }]);
    expect(collectLinks({ style_overrides: { link: '/styled' } })).toEqual([]);
  });
});

describe('normalizeLinkPath', () => {
  it('compares paths decoded and without trailing slash, as the build file index does', () => {
    expect(normalizeLinkPath('/caf%C3%A9/')).toBe('/café');
    expect(normalizeLinkPath('/')).toBe('/');
    expect(normalizeLinkPath('/a//')).toBe('/a');
    expect(normalizeLinkPath('/100%')).toBe('/100%');
  });
});
