// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  LATEST_RENDER_VERSION, LOGO_ANIMATION_ATTRIBUTE, LOGO_ANIMATION_MAX_BYTES, LOGO_ANIMATION_MS_ATTRIBUTE, buildCoreBlockRegistry, buildMediaLookup, collectBlockAssets,
  logoAnimationDuration, logoAnimationUrls, readLogoAnimation, renderBlocks, resolveLogoAnimations, transformBodyForSeo, type Block, type LogoAnimation,
} from '../index.js';
import { lampLogo } from './animated-logo-fixture.js';

const registry = buildCoreBlockRegistry();
const URL_ = '/media/lamp-frames.svg';
const site = { name: 'Lamp & Co', logo: '/media/lamp.svg' };
const logo = (data: Record<string, unknown> = {}, id = 'logo'): Block => ({ id, type: 'template/site_logo', data });
const render = (blocks: Block[], renderVersion = LATEST_RENDER_VERSION, context: Record<string, unknown> = { site }, types = registry) => renderBlocks(blocks, { registry: types, renderVersion, context } as never);
const css = (blocks: Block[], renderVersion = LATEST_RENDER_VERSION, types = registry) => collectBlockAssets(blocks, types, { renderVersion }).css;
const lookup = (svg: string | null = lampLogo(), extra: Record<string, unknown> = {}) => buildMediaLookup([
  { id: 'a', filename: 'lamp-frames.svg', cdn_url: URL_, created_at: '', ...(svg === null ? {} : { logo_animation_svg: svg }), ...extra },
  { id: 'b', filename: 'lamp.svg', cdn_url: '/media/lamp.svg', created_at: '', width: 160, height: 40 },
] as never);
const page = (html: string, media = lookup(), chrome: 'header' | 'footer' | 'body' = 'header') => transformBodyForSeo(html, media, chrome !== 'body' ? { leadingImage: false, chrome } : {});
const usable = (svg: string): LogoAnimation => { const result = readLogoAnimation(svg); if (!result.ok) throw new Error(result.reason); return result; };
const inline = (svg: string, prefix = 'p-') => usable(svg).markup(prefix, 840);
const dom = (html: string) => { const root = document.createElement('div'); root.innerHTML = html; return root; };

describe('the frames of an SVG', () => {
  it('are the root\'s direct groups whose id or class starts with "frame", in document order', () => {
    const html = inline(lampLogo({ frames: 3, frame: index => [`<g id="Frame_1"><path d="M1 1"/></g>`, `<g class="shape frame-two"><path d="M2 2"/></g>`, `<g id="frame3"><g id="frame-inside"><path d="M3 3"/></g></g>`][index]! }));
    expect(html).toContain('--tr-logo-last:2');
    const strip = dom(html).querySelector('.tr-logo-strip')!;
    expect([...strip.children].map(child => child.getAttribute('transform'))).toEqual([null, 'translate(160 0)', 'translate(320 0)']);
    expect([...strip.querySelectorAll('path')].map(path => path.getAttribute('d'))).toEqual(['M1 1', 'M2 2', 'M3 3']);
  });

  it('move where the first one stood, and everything else at root level stands still around them', () => {
    const html = inline(lampLogo({ frames: 2, before: '<rect id="ground" width="1" height="1"/>', after: '<circle r="2"/>' }));
    expect(html.indexOf('<rect width="1"')).toBeLessThan(html.indexOf('tr-logo-strip'));
    expect(html.indexOf('tr-logo-strip')).toBeLessThan(html.indexOf('<circle'));
    expect(dom(html).querySelector('.tr-logo-strip circle, .tr-logo-strip [fill="currentColor"]')).toBeNull();
  });

  it('may be hidden in the file, so it also works as an ordinary picture', () => {
    for (const hide of [' display="none"', ' style="display:none;fill:#123"', ' visibility="hidden"', ' opacity="0"']) {
      const html = inline(lampLogo({ frames: 2, frame: index => `<g id="frame-${index}"${index ? hide : ''}><path d="M${index} 0"/></g>` }));
      expect(html, hide).not.toMatch(/none|hidden"|opacity="0"/);
    }
    const byClass = inline(lampLogo({ frames: 2, before: '<style>.off{display:none}</style>', frame: index => `<g id="frame-${index}" class="${index ? 'off' : 'on'}"><path d="M${index} 0"/></g>` }));
    expect(byClass.match(/style="display:inline;visibility:visible"/g)).toHaveLength(2);
  });

  it('are refused, with a plain reason, when there are too few or too many', () => {
    const reason = (svg: string) => { const result = readLogoAnimation(svg); return result.ok ? null : [result.code, result.reason]; };
    expect(reason(lampLogo({ frames: 0 }))).toEqual(['too_few_frames', expect.stringContaining('has no frames')]);
    expect(reason(lampLogo({ frames: 1 }))).toEqual(['too_few_frames', expect.stringContaining('has one frame')]);
    expect(reason(lampLogo({ frames: 2 }))).toBeNull();
    expect(reason(lampLogo({ frames: 60 }))).toBeNull();
    expect(reason(lampLogo({ frames: 61 }))).toEqual(['too_many_frames', expect.stringContaining('61 frames')]);
    // Frames one level down are not at root level, and other elements named frame are no frames.
    expect(reason(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><g id="art">${'<g id="frame-1"/><g id="frame-2"/>'}</g><path id="frame-3"/><path id="frame-4"/></svg>`)?.[0]).toBe('too_few_frames');
  });

  it('are refused when the file is too large, has no size, is nested too deep or is no SVG', () => {
    const code = (svg: string) => { const result = readLogoAnimation(svg); return result.ok ? null : result.code; };
    const path = (length: number) => lampLogo({ frames: 2, after: `<path d="M0 0${' 1'.repeat(length / 2)}"/>` });
    expect(code(path(LOGO_ANIMATION_MAX_BYTES))).toBe('too_large');
    expect(code(path(LOGO_ANIMATION_MAX_BYTES - 2000))).toBeNull();
    expect(code('<svg xmlns="http://www.w3.org/2000/svg" width="100%"><g id="frame1"/><g id="frame2"/></svg>')).toBe('no_size');
    expect(code(lampLogo({ frames: 2, after: '<g>'.repeat(150) + '</g>'.repeat(150) }))).toBe('too_deep');
    expect(code('<html><body>frame</body></html>')).toBe('invalid_svg');
    expect(code('<svg xmlns="http://www.w3.org/2000/svg"><g id="frame1">')).toBe('invalid_svg');
  });

  it('take their size from width and height, else from the viewBox', () => {
    expect(usable(lampLogo())).toMatchObject({ width: 160, height: 40, frames: 6 });
    expect(usable(lampLogo({ root: ' width="320" height="80px"' }))).toMatchObject({ width: 320, height: 80 });
    expect(usable('<svg xmlns="http://www.w3.org/2000/svg" width="50" height="20"><g id="frame1"/><g id="frame2"/></svg>').markup('p-', 840)).toContain('viewBox="0 0 50 20"');
    expect(usable('<svg xmlns="http://www.w3.org/2000/svg" viewBox="-10,-5,50,20"><g id="frame1"/><g id="frame2"/></svg>').markup('p-', 840)).toMatch(/viewBox="-10 -5 50 20".*<rect data-tr-own x="-10" y="-5" width="50" height="20">/);
  });
});

describe('what reaches the page', () => {
  /** Hostile markup inside a file with two proper frames. */
  const hostile = (content: string, root = '') => lampLogo({ frames: 2, root, after: content });

  it('is only what the upload sanitizer keeps, whatever was stored', () => {
    for (const content of [
      '<script>alert(1)</script>', '<path d="M0 0" onclick="alert(1)" ONLOAD="alert(2)"/>', '<foreignObject><iframe src="https://evil.invalid"></iframe></foreignObject>',
      '<image href="https://evil.invalid/track.png"/>', '<use href="https://evil.invalid/x.svg#a"/>', '<a href="javascript:alert(1)"><path d="M0 0"/></a>', '<path fill="url(https://evil.invalid/#a)"/>',
      '<style>@import url(https://evil.invalid/a.css); path{background:url(https://evil.invalid/b.png)}</style>', '<style>@font-face{font-family:x;src:url(https://evil.invalid/f.woff2)}</style>',
      '<path style="background-image:url(//evil.invalid/c.png)"/>', '<style>path{fill:red}</style><style>@media print{path{fill:url("https://evil.invalid")}}</style>',
      '<set attributeName="href" to="javascript:alert(1)"/>', '<path data-x="evil.invalid"/>',
    ]) {
      const html = inline(hostile(content));
      expect(html, content).not.toMatch(/evil|alert|script|onclick|onload|foreignObject|iframe|@import|@font-face|javascript/i);
    }
    expect(readLogoAnimation('<!DOCTYPE svg [<!ENTITY x "<script>alert(1)</script>">]><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><g id="frame1">&x;</g><g id="frame2"/></svg>'))
      .toMatchObject({ ok: true });
  });

  it('cannot break out of the SVG in an HTML parser', () => {
    for (const content of ['<title><style><a title="</style><img src=x onerror=alert(1)>"/></style></title>', '<desc><style>&lt;/style&gt;&lt;img src=x onerror=alert(1)&gt;</style></desc>',
      '<text>&lt;/svg&gt;&lt;img src=x onerror=alert(1)&gt;</text>', '<style>&lt;/style&gt;&lt;/svg&gt;&lt;img src=x onerror=alert(1)&gt;</style>', '<style><![CDATA[</style></svg><img src=x onerror=alert(1)>]]></style>',
      '<g class="&quot;&gt;&lt;img src=x onerror=alert(1)&gt;"/>', '<path d="&quot;&gt;&lt;img src=x onerror=alert(1)&gt;"/>', '<p>text</p><table/><br/>']) {
      const root = dom(inline(hostile(content)));
      expect(root.children, content).toHaveLength(1);
      expect(root.querySelector('img, [onerror], p, table, br'), content).toBeNull();
    }
  });

  it('holds no id or class name from the file, and no reference outside it', () => {
    const svg = lampLogo({ frames: 2, root: ' id="location" class="tr-consent"', before: '<defs><linearGradient id="cookie"><stop stop-color="#fff"/></linearGradient><clipPath id="unused"><rect/></clipPath></defs><style>.hero, #cookie{opacity:.9} #getElementById{fill:red}</style>',
      frame: index => `<g id="frame&quot; onmouseover=&quot;x" class="hero body frame"><path id="parent" class="hero" fill="url(#cookie)" d="M${index}"/></g>`, after: '<use xlink:href="#parent"/><use href="#gone"/>' });
    const html = inline(svg, 'trl-h1-');
    expect(html).not.toMatch(/location|tr-consent|cookie|unused|hero|getElementById|onmouseover|parent|gone|xlink/);
    const ids = [...html.matchAll(/\sid="([^"]*)"/g)].map(match => match[1]!);
    expect(ids.length).toBe(3);
    expect(ids.every(id => id.startsWith('trl-h1-'))).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    const gradient = /<linearGradient id="([^"]+)"/.exec(html)![1];
    expect(html).toContain(`fill="url(#${gradient})" d="M0"`);
    expect(ids).toContain(/<use href="#([^"]+)">/.exec(html)![1]);
    // The control character that stands for the prefix never remains.
    expect(html).not.toMatch(/[\u0000-\u0008]/);
  });

  it('applies the file\'s CSS inside the picture only', () => {
    const rules = (css: string) => /<style>(.*?)<\/style>/.exec(inline(lampLogo({ frames: 2, before: `<style>${css}</style>`, after: '<path class="a b"/><path id="x"/>' })))?.[1] ?? '';
    expect(rules('.a{fill:red}')).toBe('.p-s .p-c1{fill:red}');
    expect(rules('.a.b, #x > .b , path{fill:red !important;stroke : blue}')).toBe('.p-s .p-c1.p-c2,.p-s #p-i1 &gt; .p-c2,.p-s path:not([data-tr-own]){fill:red;stroke:blue}');
    expect(rules('svg{fill:red} svg .a{fill:blue} *{stroke:none} g{opacity:.5}')).toBe('.p-s{fill:red}.p-s .p-c1{fill:blue}.p-s *:not([data-tr-own]){stroke:none}.p-s g:not([data-tr-own]){opacity:.5}');
    // Nothing that reaches outside the picture, plays by itself or needs more than a simple rule.
    for (const css of ['body:has(.a){display:none}', ':root{--color-primary:red}', '.a:hover{fill:red}', '[class]{fill:red}', '@media (min-width:1px){.a{fill:red}}', '@keyframes k{to{fill:red}}', '.a{animation:k 1s;transition:all 1s}', '.a &amp; .b{fill:red}', '}.a{fill:red']) {
      expect(rules(css).replace('.p-s .p-c1{fill:red}', ''), css).toBe('');
    }
    const partly = usable(lampLogo({ before: '<style>.a{fill:red}@media print{.a{fill:blue}}</style>' }));
    expect(partly.notes).toEqual([expect.stringContaining('Some CSS inside the SVG is left out')]);
    expect(usable(lampLogo({ before: '<style>.a{fill:red}</style>' })).notes).toEqual([]);
    expect(usable(lampLogo({ before: '<style>.a{.b{fill:red}}</style>' })).notes).toHaveLength(1);
  });

  it('leaves out timed animation, titles and accessibility attributes', () => {
    const result = usable(lampLogo({ frames: 2, root: ' role="img" aria-label="Other name" lang="sv"', after: '<title>Tooltip</title><path d="M0"><animate attributeName="opacity" values="0;1" dur="1s"/></path>' }));
    expect(result.notes).toEqual([expect.stringContaining('Timed animation')]);
    const html = result.markup('p-', 840);
    expect(html).not.toMatch(/animate|Tooltip|role=|aria-label|lang=/);
    expect(html).toContain('aria-hidden="true" focusable="false"');
  });

  it('keeps currentColor, the root\'s own paint and pictures inside the file', () => {
    const html = inline(lampLogo({ frames: 2, root: ' fill="none" stroke="currentColor" style="stroke-width:2;position:fixed"', after: '<image width="1" height="1" href="data:image/png;base64,iVBORw0KGgo="/>' }));
    expect(html).toMatch(/<g data-tr-own class="p-s" style="stroke-width:2;position:fixed" fill="none" stroke="currentColor">/);
    expect(html).toContain('<g fill="currentColor">');
    expect(html).toContain('href="data:image/png;base64,iVBORw0KGgo="');
    // The page's own element takes no style from the file.
    expect(/^<svg [^>]*>/.exec(html)![0]).not.toContain('position');
  });
});

describe('the Site logo block', () => {
  it('renders byte for byte as before without an animation, at every render version', () => {
    for (let version = 1; version <= LATEST_RENDER_VERSION; version++) for (const data of [{}, { image: '/x.svg' }, { mode: 'text' }, { mode: 'image_and_text' }]) {
      const plain = render([logo(data)], version);
      expect(render([logo({ ...data, hover_animation: '', hover_duration_ms: 500 })], version)).toBe(plain);
      expect(plain).not.toContain('data-tr-hover');
      expect(css([logo({ ...data, hover_animation: '' })], version)).toBe(css([logo(data)], version));
      expect(css([logo(data)], version)).not.toContain('tr-logo');
    }
  });

  it('marks the ordinary image, which stays when there is nothing to show instead', () => {
    const marked = render([logo({ hover_animation: URL_, hover_duration_ms: 1200 })]);
    expect(marked).toContain(`src="/media/lamp.svg" alt="Lamp &amp; Co" data-tr-logo-height="40" data-tr-logo-variants="1" ${LOGO_ANIMATION_ATTRIBUTE}="${URL_}" ${LOGO_ANIMATION_MS_ATTRIBUTE}="1200"`);
    expect(logoAnimationUrls(marked)).toEqual([URL_]);
    const plain = page(render([logo()]));
    for (const media of [lookup(null), lookup(lampLogo({ frames: 1 })), lookup('<script>'), buildMediaLookup([{ id: 'b', cdn_url: '/media/lamp.svg', width: 160, height: 40 }] as never)]) {
      expect(page(marked, media)).toBe(plain);
      expect(resolveLogoAnimations(marked, media)).not.toContain('data-tr-hover');
    }
  });

  it('puts the inline picture in the link, at every render version, with one accessible name', () => {
    for (let version = 1; version <= LATEST_RENDER_VERSION; version++) {
      const root = dom(page(render([logo({ hover_animation: URL_ })], version)));
      expect(root.querySelector('a[data-block="site-logo"] > svg.tr-logo-animation[aria-hidden="true"]')).not.toBeNull();
      expect(root.querySelector('img')).toBeNull();
      const link = root.querySelector('a')!;
      for (const hidden of link.querySelectorAll('[aria-hidden]')) hidden.remove();
      expect(link.textContent).toBe('Lamp & Co');
      expect(root.innerHTML).not.toContain('data-tr-hover');
    }
    const both = dom(page(render([logo({ mode: 'image_and_text', hover_animation: URL_ })])));
    expect(both.querySelector('a')!.children).toHaveLength(2);
    expect(both.querySelector('.tr-logo-name')).toBeNull();
    expect(both.querySelector('a')!.textContent).toBe('Lamp & Co');
  });

  it('shows the animation file when the site has no other logo, and nothing of it in the Text mode', () => {
    const bare = { site: { name: 'Lamp & Co' } };
    expect(page(render([logo({ hover_animation: URL_ })], LATEST_RENDER_VERSION, bare), lookup(null))).toContain(`src="${URL_}"`);
    expect(render([logo({ mode: 'text', hover_animation: URL_ })])).toBe(render([logo({ mode: 'text' })]));
    expect(css([logo({ mode: 'text', hover_animation: URL_ })])).not.toContain('tr-logo');
  });

  it('gives the same logo in the header, twice in the body and in the footer different ids', () => {
    const marked = render([logo({ hover_animation: URL_ })]);
    const root = dom(page(marked) + page(marked + marked, lookup(), 'body') + page(marked, lookup(), 'footer'));
    const ids = [...root.querySelectorAll('[id]')].map(element => element.id);
    expect(ids).toEqual(['trl-h1-v', 'trl-b1-v', 'trl-b2-v', 'trl-f1-v']);
  });

  it('stands still on a site with reduced motion', () => {
    const html = page(render([logo({ hover_animation: URL_ })], LATEST_RENDER_VERSION, { site: { ...site, motion: 'reduced' } }));
    expect(html).toContain('<svg class="tr-logo-animation" data-still');
    expect(html).not.toContain('--tr-logo-ms');
  });

  it('plays for the chosen time, within limits', () => {
    expect([undefined, '', 'fast', null, 840, '1200', 99, 100, 3000, 3001, -5, 250.6].map(logoAnimationDuration)).toEqual([840, 840, 840, 840, 840, 1200, 100, 100, 3000, 3000, 100, 251]);
    expect(page(render([logo({ hover_animation: URL_, hover_duration_ms: 99999 })]))).toContain('--tr-logo-ms:3000ms');
  });

  it('ships its CSS only with a page that uses it, also from inside a custom block type', () => {
    expect(css([{ id: 's', type: 'core/section', data: {}, children: [logo({ hover_animation: URL_ })] }])).toContain('/* template/site_logo animation */');
    const custom = new Map(registry).set('site/brand', { id: 'site/brand', name: 'brand', label: 'Brand', category: 'media', container: false, origin: 'site', created_at: '',
      schema: [{ name: 'moving', type: 'file', label: 'Moving logo' }], composition: [logo({ hover_animation: '{{props.moving}}' }, 'inner')] } as never);
    const brand: Block = { id: 'brand', type: 'site/brand', data: { moving: URL_ } };
    for (const version of [30, LATEST_RENDER_VERSION]) {
      expect(css([brand], version, custom)).toContain('.tr-logo-strip');
      expect(page(render([brand], version, { site }, custom))).toContain('<svg class="tr-logo-animation"');
    }
  });

  it('gives the picture the height rules and part style of the image', () => {
    const image = (text: string) => text.split('\n').filter(line => /^\[data-block="site-logo"\][^{]* img \{/.test(line)).map(line => line.replace(' img {', ' .tr-logo-animation {'));
    for (const version of [1, 15, 16, LATEST_RENDER_VERSION]) {
      const text = css([logo({ hover_animation: URL_ })], version);
      expect(image(text)).toHaveLength(5);
      for (const rule of image(text)) expect(text).toContain(rule);
    }
    const styles = [{ id: 'round', name: 'Round', targets: ['image'], base: { radius: '12px' }, parts: ['template/site_logo.logo'] }];
    const styled = (data: Record<string, unknown>) => collectBlockAssets([logo(data)], registry, { renderVersion: LATEST_RENDER_VERSION, siteStyles: { styles, breakpoints: { tablet: 640, laptop: 1024, desktop: 1280, wide: 1536 } as never } }).css;
    expect(styled({ hover_animation: URL_ })).toMatch(/:where\(\S+ img,\S+ \.tr-logo-animation\).*\{border-radius:12px\}/);
    expect(styled({})).not.toContain('tr-logo');
  });

  it('is written into the finished page only, never into saved HTML', () => {
    const marked = render([logo({ hover_animation: URL_ })]);
    const saved = transformBodyForSeo(marked, lookup(), { deferImageLoading: true });
    expect(saved).not.toContain('<svg');
    expect(saved).toContain(LOGO_ANIMATION_ATTRIBUTE);
    expect(page(saved)).toContain('<svg class="tr-logo-animation"');
    // Running the pass again changes nothing.
    const once = page(marked);
    expect(page(once)).toBe(once);
  });
});
