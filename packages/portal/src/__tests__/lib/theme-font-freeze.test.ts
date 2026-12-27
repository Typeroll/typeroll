import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import dns from 'node:dns/promises';
import crypto from 'node:crypto';
import { cssFontFaces, fallbackOverrides, inlineFontFacesCss, isSelfHostedFontFile, readFontFile, selfHostedFontHead, siteThemeCss, webfontFallbackCss, type SiteFontFile } from '@typeroll/shared';
import { makeTmpFixtures } from '../helpers/tmp-fixtures';
import { FONT_CODECS } from '../../lib/fonts/codecs';

const library = vi.hoisted(() => ({ list: vi.fn(), read: vi.fn() }));
// The Fonts library is another module's storage; these tests give it fixed files.
vi.mock('../../lib/fonts/font-library', () => ({ listSiteFonts: library.list, readSiteFontBytes: library.read }));
const { freezeSiteFonts } = await import('../../lib/publishing/theme-font-freeze');
const { writeFrozenThemeFonts } = await import('../../lib/extensions/theme-fonts');

// A real variable WOFF2 (Fraunces, OFL) stands in for every font file.
const fraunces = new Uint8Array(readFileSync(path.resolve('../docs-site/public/brand/fonts/fraunces-latin-normal.woff2')));
const frauncesInfo = readFontFile(fraunces, FONT_CODECS);
const sha = (bytes: Uint8Array) => crypto.createHash('sha256').update(bytes).digest('hex');

const css = "@font-face { font-family: 'Sofia Sans'; src: url(https://fonts.gstatic.com/s/sofia/a.woff2) format('woff2'); }";
const google = (body = css, file: Uint8Array | string = 'font bytes') => vi.fn(async (url: any) => new Response(String(url).includes('googleapis') ? body : file as any));
const delay = async () => {};
const site = { orgId: 'org', siteId: 'site' };
const publication = (fonts: Record<string, unknown>, extra: Record<string, any> = {}) => ({
  settings: { fonts, ...extra.settings },
  pages: extra.pages ?? [{ id: 'home', content_mode: 'html', html_content: '<p>Hello</p>' }],
  partials: extra.partials ?? [], pageTemplates: [], blockTypes: [], forms: [],
});
const uploaded = (overrides: Partial<SiteFontFile> = {}): SiteFontFile => ({
  id: 'font-1', family: 'Brand Serif', weight: [100, 900], style: 'normal',
  file: { format: 'woff2', bytes: fraunces.byteLength, sha256: sha(fraunces), key: 'fonts/font-1.woff2' },
  metrics: frauncesInfo.metrics, category: 'serif',
  licence: { confirmed: true, by: 'user', at: '2026-11-01T00:00:00Z' }, created_at: '2026-11-01T00:00:00Z', ...overrides,
});

beforeEach(() => {
  library.list.mockReset(); library.read.mockReset();
  library.list.mockResolvedValue([]);
  library.read.mockResolvedValue(fraunces);
  vi.spyOn(dns, 'lookup').mockResolvedValue([{ address: '203.0.113.1', family: 4 }] as any);
});
afterEach(() => vi.restoreAllMocks());

it('freezes the theme font files with sha256 and a same-origin stylesheet', async () => {
  const frozen = await freezeSiteFonts(publication({ heading: 'Sofia Sans', body: 'Sofia Sans' }), null, site, { fetchImpl: google() as any, delay });
  expect(frozen.theme_fonts?.css_url).toContain('family=Sofia%20Sans');
  expect(frozen.theme_fonts?.css).toMatch(/url\(\/_typeroll\/fonts\/[a-f0-9]{32}\.woff2\)/);
  expect(frozen.theme_fonts?.files).toEqual([expect.objectContaining({ data: Buffer.from('font bytes').toString('base64'), sha256: expect.stringMatching(/^[a-f0-9]{64}$/) })]);
  expect((await freezeSiteFonts(publication({ heading: 'Sofia Sans', body: 'Sofia Sans', delivery: 'google' }), null, site, { fetchImpl: google() as any, delay })).theme_fonts).toBeNull();
  const system = await freezeSiteFonts(publication({ heading: 'system-ui', body: 'system' }), null, site, { fetchImpl: google() as any, delay });
  expect(system.theme_fonts).toBeNull();
  expect(system.plan.families).toEqual([]);
});

it('keeps the frozen output of render versions before 15 unchanged', async () => {
  const fetch = google();
  const frozen = await freezeSiteFonts(publication({ heading: 'inter', body: 'Sofia Sans', mono: 'Roboto Mono' }, { settings: { render_version: 14 } }), null, site, { fetchImpl: fetch as any, delay });
  // The exact request and record earlier Cores made: the families as written, 400–700.
  const legacy = 'https://fonts.googleapis.com/css2?family=inter:wght@400;500;600;700&family=Sofia%20Sans:wght@400;500;600;700&family=Roboto%20Mono:wght@400;500;600;700&display=swap';
  expect(String(fetch.mock.calls[0][0])).toBe(legacy);
  expect(frozen.plan.google_css_url).toBe(legacy);
  expect(frozen.theme_fonts).toEqual({ css_url: legacy, css: expect.any(String), files: [expect.objectContaining({ name: expect.stringMatching(/^[a-f0-9]{32}\.woff2$/) })] });
  expect(frozen.plan.preload).toBeUndefined();
  expect(frozen.plan.families.some(family => family.fallback)).toBe(false);
  // The theme tokens and fallback faces a v14 page renders do not change with a plan.
  const settings = { render_version: 14, colors: {} as any, fonts: { heading: 'inter', body: 'Sofia Sans', size_base: 16 } };
  expect(siteThemeCss({ ...settings, font_plan: frozen.plan })).toBe(siteThemeCss(settings));
  expect(webfontFallbackCss(14, frozen.plan)).toBe(webfontFallbackCss(14));
});

it('requests only the weights a version 15 site uses, with a fallback and a preload from the copied Latin file', async () => {
  const googleCss = `/* latin-ext */
@font-face { font-family: 'Fraunces'; font-style: normal; font-weight: 400 700; src: url(https://fonts.gstatic.com/s/fraunces/v1/ext.woff2) format('woff2'); unicode-range: U+0100-02BA; }
/* latin */
@font-face { font-family: 'Fraunces'; font-style: normal; font-weight: 400 700; src: url(https://fonts.gstatic.com/s/fraunces/v1/latin.woff2) format('woff2'); unicode-range: U+0000-00FF, U+0131; }`;
  const fetch = vi.fn(async (url: any) => new Response(String(url).includes('googleapis') ? googleCss : String(url).includes('latin.woff2') ? fraunces as any : 'ext bytes'));
  const frozen = await freezeSiteFonts(publication({ heading: 'Fraunces', body: 'Fraunces' }, {
    settings: { render_version: 15 }, pages: [{ id: 'home', content_mode: 'html', html_content: '<p>Some <strong>bold</strong> text</p>' }],
  }), null, site, { fetchImpl: fetch as any, delay });
  expect(String(fetch.mock.calls[0][0])).toBe('https://fonts.googleapis.com/css2?family=Fraunces:wght@400..700&display=swap');
  const [family] = frozen.plan.families;
  expect(family).toMatchObject({ family: 'Fraunces', source: 'google', weights: [400, 700], fallback: fallbackOverrides(frauncesInfo.metrics, 'serif') });
  const latin = frozen.theme_fonts!.files.find(file => file.data === Buffer.from(fraunces).toString('base64'))!;
  expect(frozen.plan.preload).toBe(`/_typeroll/fonts/${latin.name}`);
  expect(webfontFallbackCss(15, frozen.plan)).toContain("font-family:'Fraunces fallback';src:local('Times New Roman')");
});

it('serves uploaded fonts from the site with their own @font-face rules, also with Google delivery', async () => {
  library.list.mockResolvedValue([uploaded(), uploaded({ id: 'unused', family: 'Other' })]);
  const fetch = google();
  const frozen = await freezeSiteFonts(publication({ heading: 'Sofia Sans', body: 'Brand Serif', delivery: 'google' }, { settings: { render_version: 15 } }), null, site, { fetchImpl: fetch as any, delay });
  expect(fetch).not.toHaveBeenCalled();
  expect(library.read).toHaveBeenCalledTimes(1);
  const name = `${sha(fraunces).slice(0, 32)}.woff2`;
  expect(frozen.theme_fonts).toEqual({ css_url: `#library=${sha(fraunces)}`, files: [{ name, sha256: sha(fraunces), data: Buffer.from(fraunces).toString('base64') }],
    css: `@font-face{font-family:'Brand Serif';font-style:normal;font-weight:100 900;font-display:swap;src:url(/_typeroll/fonts/${name}) format('woff2')}\n` });
  // Google's family still loads from its CDN.
  expect(frozen.plan.google_css_url).toMatch(/^https:\/\/fonts\.googleapis\.com\/css2\?family=Sofia%20Sans/);
  expect(frozen.plan.families.find(family => family.source === 'upload')).toMatchObject({ files: ['font-1'], fallback: fallbackOverrides(frauncesInfo.metrics, 'serif') });
  expect(frozen.plan.preload).toBe(`/_typeroll/fonts/${name}`);
  // Older engines write the combined set with the function they already have.
  const dir = makeTmpFixtures().dir;
  expect(await writeFrozenThemeFonts(dir, frozen.theme_fonts!)).toBe(1);
  expect(new Uint8Array(await fs.readFile(path.join(dir, '_typeroll/fonts', name)))).toEqual(fraunces);
});

it('adds uploaded files to self-hosted Google files and keys the set by both', async () => {
  library.list.mockResolvedValue([uploaded({ family: 'Brand', weight: 700 })]);
  const frozen = await freezeSiteFonts(publication({ heading: 'Brand', body: 'Sofia Sans' }), null, site, { fetchImpl: google() as any, delay });
  expect(frozen.theme_fonts!.css_url).toBe(`${frozen.plan.google_css_url}#library=${sha(fraunces)}`);
  expect(frozen.theme_fonts!.files).toHaveLength(2);
  expect(frozen.theme_fonts!.css).toContain("font-family:'Brand';font-style:normal;font-weight:700;");
  // Before version 15 no fallback or preload is added.
  expect(frozen.plan.preload).toBeUndefined();
});

it('stops the publication when an uploaded font cannot be read', async () => {
  library.list.mockResolvedValue([uploaded()]);
  library.read.mockRejectedValue(new Error('object missing'));
  await expect(freezeSiteFonts(publication({ heading: 'Brand Serif' }), null, site, { fetchImpl: google() as any, delay }))
    .rejects.toMatchObject({ code: 'site_fonts_unavailable', status: 503 });
  expect(library.read).toHaveBeenCalledTimes(3);
});

it('loads an all-service site without asking Google, and links its stylesheets from the plan', async () => {
  const fetch = google();
  const frozen = await freezeSiteFonts(publication({ heading: 'proxima-nova', body: 'proxima-nova', services: [{ provider: 'adobe', kit: 'abc1234', families: ['proxima-nova'] }] }), null, site, { fetchImpl: fetch as any, delay });
  expect(fetch).not.toHaveBeenCalled();
  expect(frozen.plan).toMatchObject({ google_css_url: null, service_stylesheets: ['https://use.typekit.net/abc1234.css'] });
  // An empty set, so engines that vendor fonts themselves skip it.
  expect(frozen.theme_fonts).toMatchObject({ files: [] });
});

it('retries a transient DNS failure, then reuses identical earlier fonts, then stops the publication', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const lookup = vi.spyOn(dns, 'lookup');
  lookup.mockRejectedValueOnce(Object.assign(new Error('getaddrinfo EAI_AGAIN fonts.googleapis.com'), { code: 'EAI_AGAIN' }));
  lookup.mockResolvedValue([{ address: '203.0.113.1', family: 4 }] as any);
  const fonts = { heading: 'Sofia Sans', body: 'Sofia Sans' };
  const recovered = (await freezeSiteFonts(publication(fonts), null, site, { fetchImpl: google() as any, delay })).theme_fonts;
  expect(recovered?.files).toHaveLength(1);
  const down = vi.fn(async () => new Response('', { status: 503 }));
  expect((await freezeSiteFonts(publication(fonts), recovered, site, { fetchImpl: down as any, delay })).theme_fonts).toBe(recovered);
  expect(down).toHaveBeenCalledTimes(3);
  await expect(freezeSiteFonts(publication({ heading: 'Inter', body: 'Inter' }), recovered, site, { fetchImpl: down as any, delay })).rejects.toMatchObject({ code: 'theme_fonts_unavailable', status: 503 });
});

it('writes frozen fonts only after verifying each file', async () => {
  const dir = makeTmpFixtures().dir;
  const frozen = (await freezeSiteFonts(publication({ heading: 'Sofia Sans' }), null, site, { fetchImpl: google() as any, delay })).theme_fonts!;
  expect(await writeFrozenThemeFonts(dir, frozen)).toBe(1);
  expect(await fs.readFile(path.join(dir, '_typeroll/fonts/fonts.css'), 'utf8')).toBe(frozen.css);
  expect(await fs.readFile(path.join(dir, '_typeroll/fonts', frozen.files[0].name), 'utf8')).toBe('font bytes');
  await expect(writeFrozenThemeFonts(dir, { ...frozen, files: [{ ...frozen.files[0], data: Buffer.from('tampered').toString('base64') }] })).rejects.toThrow('integrity');
  await expect(writeFrozenThemeFonts(dir, { ...frozen, files: [{ ...frozen.files[0], name: '../escape.woff2' }] })).rejects.toThrow('name');
});

describe('render version 29', () => {
  // As on typeroll.com: Inter body and Fraunces headings, both variable, with italics and other subsets.
  const gstatic = 'https://fonts.gstatic.com/s/';
  const faces: Array<[string, string, string, boolean]> = [
    ['Inter', 'inter/v20/ext.woff2', 'U+0100-02BA, U+02BD-02C5', false], ['Inter', 'inter/v20/latin.woff2', 'U+0000-00FF, U+0131', false],
    ['Inter', 'inter/v20/italic.woff2', 'U+0000-00FF, U+0131', true], ['Fraunces', 'fraunces/v38/cyrillic.woff2', 'U+0301, U+0400-045F', false],
    ['Fraunces', 'fraunces/v38/latin.woff2', 'U+0000-00FF, U+0131', false], ['Fraunces', 'fraunces/v38/italic.woff2', 'U+0000-00FF, U+0131', true],
  ];
  const googleCss = faces.map(([family, file, range, italic]) => `/* subset */\n@font-face {\n  font-family: '${family}';\n  font-style: ${italic ? 'italic' : 'normal'};\n  font-weight: 100 900;\n  font-display: swap;\n  src: url(${gstatic}${file}) format('woff2');\n  unicode-range: ${range};\n}`).join('\n');
  const bytesFor = (url: string) => url.endsWith('fraunces/v38/latin.woff2') ? fraunces : new TextEncoder().encode(url);
  const fetch = () => vi.fn(async (url: any) => new Response(String(url).includes('googleapis') ? googleCss : bytesFor(String(url)) as any));
  const served = (file: string) => `/_typeroll/fonts/${sha(bytesFor(`${gstatic}${file}`)).slice(0, 32)}.woff2`;
  const fonts = { heading: 'Fraunces', body: 'Inter' };

  it('freezes the body and heading preloads and the faces to inline with the plan', async () => {
    const frozen = await freezeSiteFonts(publication(fonts, { settings: { render_version: 29 } }), null, site, { fetchImpl: fetch() as any, delay });
    expect(frozen.plan.preloads).toEqual([served('inter/v20/latin.woff2'), served('fraunces/v38/latin.woff2')]);
    // Engines that read only `preload` keep the body file.
    expect(frozen.plan.preload).toBe(served('inter/v20/latin.woff2'));
    // Every rule of the published fonts.css, italics and other subsets included, with font-display kept.
    expect(frozen.plan.faces_css).toBe(inlineFontFacesCss(frozen.theme_fonts!.css, isSelfHostedFontFile));
    expect(cssFontFaces(frozen.plan.faces_css!)).toEqual(cssFontFaces(frozen.theme_fonts!.css));
    expect(cssFontFaces(frozen.plan.faces_css!)).toHaveLength(6);
    expect(frozen.plan.faces_css).toContain('font-display:swap');
    expect(frozen.plan.faces_css).not.toMatch(/gstatic|</);
    expect(selfHostedFontHead(frozen.plan, 29)).toEqual({ preloads: frozen.plan.preloads, facesCss: frozen.plan.faces_css });
  });

  it('keeps version 28 frozen output as it was, and fonts.css published for older engines', async () => {
    const v28 = await freezeSiteFonts(publication(fonts, { settings: { render_version: 28 } }), null, site, { fetchImpl: fetch() as any, delay });
    const v29 = await freezeSiteFonts(publication(fonts, { settings: { render_version: 29 } }), null, site, { fetchImpl: fetch() as any, delay });
    expect(v28.plan.preloads).toBeUndefined();
    expect(v28.plan.faces_css).toBeUndefined();
    expect(selfHostedFontHead(v28.plan, 28)).toEqual({ preloads: [served('inter/v20/latin.woff2')], facesCss: null });
    // The same files and stylesheet either way.
    expect(v29.theme_fonts).toEqual(v28.theme_fonts);
    const { preloads: _preloads, faces_css: _faces, ...rest } = v29.plan;
    expect(rest).toEqual({ ...v28.plan, render_version: 29 });
    const dir = makeTmpFixtures().dir;
    await writeFrozenThemeFonts(dir, v29.theme_fonts!);
    expect(await fs.readFile(path.join(dir, '_typeroll/fonts/fonts.css'), 'utf8')).toBe(v29.theme_fonts!.css);
  });

  it('preloads and inlines uploaded files the same way, also when Google loads from its CDN', async () => {
    library.list.mockResolvedValue([uploaded(), uploaded({ id: 'italic', style: 'italic' })]);
    library.read.mockImplementation(async (_org: string, _site: string, file: SiteFontFile) => file.id === 'italic' ? new TextEncoder().encode('italic bytes') : fraunces);
    const frozen = await freezeSiteFonts(publication({ heading: 'Sofia Sans', body: 'Brand Serif', delivery: 'google' }, {
      settings: { render_version: 29 }, pages: [{ id: 'home', content_mode: 'html', html_content: '<p>Some <em>emphasis</em></p>' }],
    }), null, site, { fetchImpl: fetch() as any, delay });
    const name = `/_typeroll/fonts/${sha(fraunces).slice(0, 32)}.woff2`;
    expect(frozen.plan.preloads).toEqual([name]);
    expect(cssFontFaces(frozen.plan.faces_css!).map(face => [face.style, face.url])).toEqual([['normal', name], ['italic', `/_typeroll/fonts/${sha(new TextEncoder().encode('italic bytes')).slice(0, 32)}.woff2`]]);
  });
});

describe('variable Google files', () => {
  // Inter (SIL OFL) as Google serves it: every file holds weights 100–900, whatever the stylesheet asks for.
  const inter = (file: string) => new Uint8Array(readFileSync(path.resolve(`../../node_modules/@fontsource-variable/inter/files/${file}`)));
  const latin = inter('inter-latin-wght-normal.woff2'), italic = inter('inter-latin-wght-italic.woff2'), ext = inter('inter-latin-ext-wght-normal.woff2');
  const gstatic = 'https://fonts.gstatic.com/s/inter/v20/';
  const rule = (file: string, weight: string, range: string, style = 'normal') => `@font-face {\n  font-family: 'Inter';\n  font-style: ${style};\n  font-weight: ${weight};\n  font-display: swap;\n  src: url(${gstatic}${file}) format('woff2');\n  unicode-range: ${range};\n}`;
  const LATIN = 'U+0000-00FF, U+0131, U+0152-0153', EXT = 'U+0100-02BA, U+02BD-02C5';
  const stylesheet = (weight: string) => [rule('ext.woff2', weight, EXT), rule('latin.woff2', weight, LATIN), rule('italic.woff2', weight, LATIN, 'italic')].join('\n');
  const files: Record<string, Uint8Array> = { 'ext.woff2': ext, 'latin.woff2': latin, 'italic.woff2': italic };
  const fetch = (body: string, served = files) => vi.fn(async (url: any) => new Response(String(url).includes('googleapis') ? body : served[String(url).slice(gstatic.length)] as any));
  const name = (bytes: Uint8Array) => `${sha(bytes).slice(0, 32)}.woff2`;
  const fonts = { heading: 'Inter', body: 'Inter' };
  const freeze = (body: string, served = files, previous: any = null) => freezeSiteFonts(publication(fonts, { settings: { render_version: 29 } }), previous, site, { fetchImpl: fetch(body, served) as any, delay });
  const frozenFile = (frozen: Awaited<ReturnType<typeof freeze>>, url: string) => new Uint8Array(Buffer.from(frozen.theme_fonts!.files.find(file => `/_typeroll/fonts/${file.name}` === url)!.data, 'base64'));

  it('reduces the basic Latin files to the declared weights and leaves the other subsets', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const frozen = await freeze(stylesheet('400 700'));
    const faces = cssFontFaces(frozen.theme_fonts!.css);
    expect(faces.map(face => [face.style, face.latin, face.weight])).toEqual([['normal', false, [400, 700]], ['normal', true, [400, 700]], ['italic', true, [400, 700]]]);
    // The Latin Extended file is the one Google served.
    expect(faces[0].url).toBe(`/_typeroll/fonts/${name(ext)}`);
    for (const [face, original] of [[faces[1], latin], [faces[2], italic]] as const) {
      const bytes = frozenFile(frozen, face.url);
      expect(face.url).toBe(`/_typeroll/fonts/${name(bytes)}`);
      expect(bytes.byteLength).toBeLessThan(original.byteLength * 0.9);
      const info = readFontFile(bytes, FONT_CODECS), before = readFontFile(original, FONT_CODECS);
      expect(info.variable).toEqual({ axes: ['wght'], wght: [400, 700] });
      expect(info.metrics).toEqual(before.metrics);
    }
    expect(frozen.theme_fonts!.files.map(file => file.name)).toEqual([name(ext), faces[1].url.slice(17), faces[2].url.slice(17)].sort());
    expect(frozen.theme_fonts!.files.every(file => file.sha256 === sha(new Uint8Array(Buffer.from(file.data, 'base64'))))).toBe(true);
    expect(frozen.theme_fonts!.css).not.toContain(name(latin));
    expect(frozen.theme_fonts!.css_url).toBe(frozen.plan.google_css_url);
    // The plan names the reduced file; the fallback is matched to the same metrics as before.
    expect(frozen.plan.preloads).toEqual([faces[1].url]);
    expect(frozen.plan.preload).toBe(faces[1].url);
    expect(frozen.plan.families[0].fallback).toEqual(fallbackOverrides(readFontFile(latin, FONT_CODECS).metrics, 'sans'));
    expect(cssFontFaces(frozen.plan.faces_css!)).toEqual(faces);
    expect(warn).not.toHaveBeenCalled();
    // An engine verifies and writes the set like any other.
    const dir = makeTmpFixtures().dir;
    expect(await writeFrozenThemeFonts(dir, frozen.theme_fonts!)).toBe(3);
    expect(sha(new Uint8Array(await fs.readFile(path.join(dir, faces[1].url))))).toBe(sha(frozenFile(frozen, faces[1].url)));
  });

  it('gives the same files every time, and reuses them when Google is unreachable', async () => {
    const first = await freeze(stylesheet('400 700'));
    const second = await freeze(stylesheet('400 700'));
    expect(second.theme_fonts).toEqual(first.theme_fonts);
    expect(second.plan).toEqual(first.plan);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const down = vi.fn(async () => new Response('', { status: 503 }));
    const reused = await freezeSiteFonts(publication(fonts, { settings: { render_version: 29 } }), first.theme_fonts, site, { fetchImpl: down as any, delay });
    expect(reused.theme_fonts).toBe(first.theme_fonts);
    expect(reused.plan).toEqual(first.plan);
  });

  it('keeps a file that cannot be reduced as Google served it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // A file cut short, and one that is not a font.
    const damaged = latin.slice(0, 20_000), text = new TextEncoder().encode('not a font');
    const frozen = await freeze(stylesheet('400 700'), { 'ext.woff2': ext, 'latin.woff2': damaged, 'italic.woff2': text });
    expect(frozen.theme_fonts!.files.map(file => file.name)).toEqual([name(ext), name(damaged), name(text)].sort());
    expect(cssFontFaces(frozen.theme_fonts!.css).map(face => face.url)).toEqual([ext, damaged, text].map(bytes => `/_typeroll/fonts/${name(bytes)}`));
    expect(Buffer.from(frozenFile(frozen, `/_typeroll/fonts/${name(damaged)}`)).equals(Buffer.from(damaged))).toBe(true);
    const logged = warn.mock.calls.map(([line]) => JSON.parse(String(line)));
    expect(logged).toHaveLength(2);
    expect(logged).toContainEqual({ event: 'font_shrink_skipped', file: name(damaged), weights: [400, 700], reason: 'error', error: 'The WOFF2 file is truncated' });
    expect(logged).toContainEqual(expect.objectContaining({ event: 'font_shrink_skipped', file: name(text), weights: [400, 700], reason: 'error' }));
    expect(frozen.plan.preloads).toEqual([`/_typeroll/fonts/${name(damaged)}`]);
  });

  it('leaves files alone when the stylesheet declares the whole axis or a single weight', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const untouched = [name(ext), name(italic), name(latin)].sort();
    // The declared range is the font's own.
    expect((await freeze(stylesheet('100 900'))).theme_fonts!.files.map(file => file.name)).toEqual(untouched);
    // A static family declares one weight per rule.
    expect((await freeze(stylesheet('400'))).theme_fonts!.files.map(file => file.name)).toEqual(untouched);
    expect(warn).not.toHaveBeenCalled();
  });

  it('keeps every weight of a file that several rules use', async () => {
    const body = [rule('latin.woff2', '400', LATIN), rule('latin.woff2', '600 800', LATIN), rule('ext.woff2', '400 500', LATIN), rule('ext.woff2', '400 500', EXT)].join('\n');
    const frozen = await freeze(body);
    const faces = cssFontFaces(frozen.theme_fonts!.css);
    expect(faces[0].url).toBe(faces[1].url);
    expect(readFontFile(frozenFile(frozen, faces[0].url), FONT_CODECS).variable?.wght).toEqual([400, 800]);
    // A file another subset's rule also loads is not a basic Latin file.
    expect(faces[2].url).toBe(`/_typeroll/fonts/${name(ext)}`);
  });

  it('keeps a file that would not get smaller', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Fraunces without its weights below 400 is under two per cent smaller: not worth a new file.
    const frozen = await freeze(stylesheet('400 900'), { ...files, 'latin.woff2': fraunces });
    expect(frozen.theme_fonts!.files.map(file => file.name)).toContain(name(fraunces));
    expect(warn.mock.calls.map(([line]) => JSON.parse(String(line)))).toContainEqual({ event: 'font_shrink_skipped', file: name(fraunces), weights: [400, 900], reason: 'not_smaller' });
  });
});
