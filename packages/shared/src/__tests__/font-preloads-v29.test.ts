import { describe, expect, it } from 'vitest';
import {
  cssFontFaces, fontPreloads, inlineFontFacesCss, INLINE_FONT_FACES_RENDER_VERSION, isSelfHostedFontFile, MAX_INLINE_FONT_FACES_BYTES, planSiteFonts,
  selfHostedFontHead, styleElementText, webfontFallbackCss,
  type FontPlan, type FontUsage, type SiteStyle,
} from '../index.js';

const none = { weights: [], italic: [] };
const usage = (partial: Partial<FontUsage> = {}): FontUsage => ({ heading: { weights: [700], italic: [] }, body: { weights: [400], italic: [] }, mono: none, display: none, accent: none, ...partial });
const file = (name: string) => `/_typeroll/fonts/${name.padEnd(32, '0')}.woff2`;
const LATIN = 'U+0000-00FF, U+0131, U+0152-0153';
const face = (family: string, weight: string, url: string, options: { italic?: boolean; range?: string | null; format?: string } = {}) =>
  `/* comment */\n@font-face {\n  font-family: '${family}';\n  font-style: ${options.italic ? 'italic' : 'normal'};\n  font-weight: ${weight};\n  font-display: swap;\n  src: url(${url}) format('${options.format ?? 'woff2'}');\n${options.range === null ? '' : `  unicode-range: ${options.range ?? LATIN};\n`}}\n`;
const plan = (fonts: Record<string, unknown>, used = usage(), library: Parameters<typeof planSiteFonts>[2]['library'] = []) =>
  planSiteFonts(fonts as never, used, { renderVersion: INLINE_FONT_FACES_RENDER_VERSION, library });

describe('fontPreloads (render version 29)', () => {
  // As measured on typeroll.com: variable Inter body, variable Fraunces headings,
  // each with italics and other subsets in the same stylesheet.
  const css = [
    face('Inter', '100 900', file('a1'), { range: 'U+0100-02BA, U+02BD-02C5' }),
    face('Inter', '100 900', file('a2')),
    face('Inter', '100 900', file('a3'), { italic: true }),
    face('Fraunces', '100 900', file('b1'), { range: 'U+0301, U+0400-045F' }),
    face('Fraunces', '100 900', file('b2')),
    face('Fraunces', '100 900', file('b3'), { italic: true }),
  ].join('');

  it('preloads the upright basic-Latin file of the body and the heading family', () => {
    expect(fontPreloads(plan({ heading: 'Fraunces', body: 'Inter' }), cssFontFaces(css))).toEqual([file('a2'), file('b2')]);
  });

  it('preloads one variable file when body and heading share it', () => {
    expect(fontPreloads(plan({ heading: 'Inter', body: 'Inter' }), cssFontFaces(css))).toEqual([file('a2')]);
  });

  it('picks the static file for the weight each role renders', () => {
    const statics = [400, 600, 700].map(weight => face('Sofia Sans', String(weight), file(`s${weight}`))).join('')
      + face('Sofia Sans', '600', file('x600'), { range: 'U+0100-02BA' });
    const p = plan({ heading: 'Sofia Sans', body: 'Sofia Sans' }, usage({ heading: { weights: [600, 700], italic: [] } }));
    // Headings without a styled weight are bold.
    expect(fontPreloads(p, cssFontFaces(statics))).toEqual([file('s400'), file('s700')]);
    // The H1 style's weight, else H2's.
    const styles = (h1?: number, h2?: number) => [
      { id: 'h1', name: 'H1', role: 'h1', targets: [], base: h1 ? { weight: h1 } : {} },
      { id: 'h2', name: 'H2', role: 'h2', targets: [], base: h2 ? { weight: h2 } : {} },
    ] as SiteStyle[];
    expect(fontPreloads(p, cssFontFaces(statics), { styles: styles(600) })).toEqual([file('s400'), file('s600')]);
    expect(fontPreloads(p, cssFontFaces(statics), { styles: styles(undefined, 600) })).toEqual([file('s400'), file('s600')]);
    // A weight without its own file: the one CSS font matching draws it with.
    expect(fontPreloads(p, cssFontFaces(statics), { styles: styles(800) })).toEqual([file('s400'), file('s700')]);
  });

  it('never preloads italics, other subsets, other formats or mono', () => {
    const italicOnly = face('Inter', '400', file('i1'), { italic: true });
    const extOnly = face('Inter', '400', file('e1'), { range: 'U+0100-02BA' });
    const woff = face('Inter', '400', '/_typeroll/fonts/w1.woff', { format: 'woff' });
    for (const only of [italicOnly, extOnly, woff]) expect(fontPreloads(plan({ heading: 'Inter', body: 'Inter' }), cssFontFaces(only))).toEqual([]);
    const mono = face('Roboto Mono', '400', file('m1'));
    expect(fontPreloads(plan({ heading: 'Inter', body: 'Inter', mono: 'Roboto Mono' }), cssFontFaces(css + mono))).toEqual([file('a2')]);
  });

  it('adds display and accent only for their own family when used, and preloads at most three files', () => {
    const faces = cssFontFaces(css + face('Outfit', '100 900', file('c1')) + face('Lora', '400', file('d1')) + face('Lora', '700', file('d2')));
    const fonts = { heading: 'Fraunces', body: 'Inter', display: 'Outfit', accent: 'Lora' };
    // Not used anywhere: no extra file.
    expect(fontPreloads(plan(fonts), faces, { usage: usage() })).toEqual([file('a2'), file('b2')]);
    const used = usage({ display: { weights: [800], italic: [] }, accent: { weights: [700], italic: [] } });
    expect(fontPreloads(plan(fonts, used), faces, { usage: used })).toEqual([file('a2'), file('b2'), file('c1')]);
    // Accent's file (its lightest used weight) comes in when display adds none.
    expect(fontPreloads(plan({ ...fonts, display: undefined }, used), faces, { usage: used })).toEqual([file('a2'), file('b2'), file('d2')]);
    // Display that falls back to the heading family adds nothing of its own.
    expect(fontPreloads(plan({ heading: 'Fraunces', body: 'Inter' }, used), faces, { usage: used })).toEqual([file('a2'), file('b2')]);
  });

  it('treats uploaded files like Google files, and leaves service families to their CDN', () => {
    const library = [
      { id: 'u400', family: 'Brand', weight: 400, style: 'normal' as const },
      { id: 'u700', family: 'Brand', weight: 700, style: 'normal' as const },
      { id: 'u400i', family: 'Brand', weight: 400, style: 'italic' as const },
    ];
    const rules = `@font-face{font-family:'Brand';font-style:normal;font-weight:400;font-display:swap;src:url(${file('u400')}) format('woff2')}
@font-face{font-family:'Brand';font-style:normal;font-weight:700;font-display:swap;src:url(${file('u700')}) format('woff2')}
@font-face{font-family:'Brand';font-style:italic;font-weight:400;font-display:swap;src:url(${file('u400i')}) format('woff2')}`;
    expect(fontPreloads(plan({ heading: 'Brand', body: 'Brand' }, usage(), library), cssFontFaces(rules))).toEqual([file('u400'), file('u700')]);
    const services = plan({ heading: 'proxima-nova', body: 'Brand', services: [{ provider: 'adobe', kit: 'abc1234', families: ['proxima-nova'] }] }, usage(), library);
    expect(fontPreloads(services, cssFontFaces(rules + face('proxima-nova', '700', file('p1'))))).toEqual([file('u400')]);
  });
});

describe('inlineFontFacesCss', () => {
  const rewritten = face('Inter', '100 900', file('a2')) + face('Inter', '100 900', file('a3'), { italic: true });

  it('keeps every rule and descriptor, without comments and extra whitespace', () => {
    const css = inlineFontFacesCss(rewritten, isSelfHostedFontFile)!;
    expect(css).toBe([
      `@font-face{font-family:'Inter';font-style:normal;font-weight:100 900;font-display:swap;src:url(${file('a2')}) format('woff2');unicode-range:${LATIN}}`,
      `@font-face{font-family:'Inter';font-style:italic;font-weight:100 900;font-display:swap;src:url(${file('a3')}) format('woff2');unicode-range:${LATIN}}`,
    ].join('\n'));
    // The same faces as the stylesheet, so text draws the same.
    expect(cssFontFaces(css)).toEqual(cssFontFaces(rewritten));
  });

  it('inlines nothing unless every part is a plain @font-face rule with an allowed file', () => {
    const reject = [
      face("Inter'; } </style><script>alert(1)</script>", '400', file('a2')),
      face('Inter', '400', 'https://fonts.gstatic.com/s/inter/v20/a.woff2'),
      face('Inter', '400', '/_typeroll/fonts/../secret.woff2'),
      `${rewritten}@import url(${file('a2')});`,
      `${rewritten}body{color:red}`,
      rewritten.replace('font-display: swap;', 'font-display: swap; color: red;'),
      rewritten.replace('font-display: swap;', 'font-display: expression(alert(1));'),
      rewritten.replace("format('woff2')", "format('woff2') \\3c /style"),
      `@font-face { font-family: 'Inter'; font-weight: 400; }`,
      '/* No webfonts are served from this site. */\n',
      '',
    ];
    for (const css of reject) expect(inlineFontFacesCss(css, isSelfHostedFontFile)).toBeNull();
  });

  it('links the stylesheet instead when the rules are too large', () => {
    const many = Array.from({ length: 120 }, (_, index) => face('Inter', '400', file(`f${index}`), { range: `U+${(index + 1) * 100}-${(index + 1) * 100 + 50}` })).join('');
    expect(many.length).toBeGreaterThan(MAX_INLINE_FONT_FACES_BYTES);
    expect(inlineFontFacesCss(many, isSelfHostedFontFile)).toBeNull();
  });
});

describe('selfHostedFontHead', () => {
  const frozen = (renderVersion: number): FontPlan => ({
    render_version: renderVersion, families: [], google_css_url: null, service_stylesheets: [],
    preload: file('a2'), preloads: [file('a2'), file('b2'), 'https://evil.example/x.woff2', file('c1'), file('d1')],
    faces_css: face('Inter', '100 900', file('a2')),
  });

  it('keeps versions before 29 at the single body preload and the linked stylesheet', () => {
    expect(selfHostedFontHead(frozen(28), 28)).toEqual({ preloads: [file('a2')], facesCss: null });
    expect(selfHostedFontHead(frozen(15), 15)).toEqual({ preloads: [file('a2')], facesCss: null });
    expect(selfHostedFontHead(frozen(14), 14)).toEqual({ preloads: [], facesCss: null });
    expect(selfHostedFontHead({ ...frozen(28), preload: 'https://evil.example/x.woff2' }, 28)).toEqual({ preloads: [], facesCss: null });
    expect(selfHostedFontHead(null, 29)).toEqual({ preloads: [], facesCss: null });
  });

  it('inlines the frozen faces and preloads up to three own files from 29', () => {
    const head = selfHostedFontHead(frozen(29), 29);
    expect(head.preloads).toEqual([file('a2'), file('b2'), file('c1')]);
    expect(head.facesCss).toBe(`@font-face{font-family:'Inter';font-style:normal;font-weight:100 900;font-display:swap;src:url(${file('a2')}) format('woff2');unicode-range:${LATIN}}`);
    expect(styleElementText(head.facesCss!)).toBe(head.facesCss);
  });

  it('keeps a plan frozen by an older Core working at 29, and rejects faces that are not safe to inline', () => {
    const older = { ...frozen(29), preloads: undefined, faces_css: undefined };
    expect(selfHostedFontHead(older, 29)).toEqual({ preloads: [file('a2')], facesCss: null });
    expect(selfHostedFontHead({ ...frozen(29), faces_css: '@font-face{font-family:x;src:url(/x)}</style><script>' }, 29).facesCss).toBeNull();
  });

  it('leaves the fallback faces as they are', () => {
    const base: FontPlan = { render_version: 29, families: [{ family: 'Inter', roles: ['body', 'heading'], source: 'google', weights: [400, 700], italic: [], fallback: { local: ['Arial'], size_adjust: 107, ascent: 90, descent: 22, line_gap: 0 } }], google_css_url: null, service_stylesheets: [] };
    expect(webfontFallbackCss(29, { ...base, preloads: [file('a2')], faces_css: 'x' })).toBe(webfontFallbackCss(29, base));
    expect(webfontFallbackCss(29, base)).toBe(webfontFallbackCss(28, base));
  });
});
