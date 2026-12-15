// The style library over the v1 API: validated, contrast-checked writes,
// per-property merges, standard styles, and the rendered result.

import { describe, it, expect, beforeEach } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { MAIN_VERSION_ID, paths, STANDARD_STYLES } from '@typeroll/shared';
import type { APIRoute } from 'astro';
import type { Site, SiteVersion, SiteSettings, SiteStyle } from '@typeroll/shared';

const ORG = 'orgone';
const SITE = 'mysite';
let token = '';

async function setup(settings: Partial<SiteSettings> = {}): Promise<void> {
  makeTmpFixtures();
  await resetDatastore();
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(paths.site(ORG, SITE), { name: 'My Site', created_at: new Date().toISOString() } satisfies Partial<Site>);
  await getStore().setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), {
    name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false,
  } satisfies Partial<SiteVersion>);
  await getStore().setDoc(paths.settings(ORG, SITE, MAIN_VERSION_ID), {
    site_name: 'S', colors: { primary: '#1d4ed8', secondary: '#1e293b', accent: '#f59e0b', background: '#ffffff', surface: '#f8fafc', text: '#0f172a', text_light: '#64748b' }, ...settings,
  });
  await getStore().setDoc(`${paths.pages(ORG, SITE, MAIN_VERSION_ID)}/home`, {
    title: 'Home', slug: 'home', content_mode: 'blocks', status: 'published',
    blocks: [{ id: 'h', type: 'core/heading', data: { text: 'Hello', level: 'h2', style_id: 'eyebrow' } }],
  });
  const { createApiKey } = await import('../../lib/api-keys');
  token = (await createApiKey({ orgId: ORG, siteId: SITE, name: 'test', createdBy: 'admin' })).token;
}

async function call(route: string, method: string, url: string, params: Record<string, string> = {}, body?: unknown): Promise<Response> {
  const mod = (await import(/* @vite-ignore */ `../../pages/api/v1/sites/[siteId]/styles/${route}`)) as Partial<Record<string, APIRoute>>;
  const req = new Request(`http://localhost/api/v1/sites/${SITE}/styles${url}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body != null ? JSON.stringify(body) : undefined,
  });
  return mod[method]!({ request: req, params: { siteId: SITE, ...params }, cookies: { get: () => undefined }, locals: {} } as never) as Promise<Response>;
}

const eyebrow = { id: 'eyebrow', name: 'Överrubrik', targets: ['text', 'heading'], base: { size: '0.8125rem', weight: 700, transform: 'uppercase', color: 'primary' } };

describe('style library API', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('adds standard headings at a weight the heading font has and reports weights it lacks', async () => {
    await setup({ fonts: { heading: 'Abril Fatface', body: 'Inter', size_base: 16 } as SiteSettings['fonts'] });
    const added = await (await call('standard', 'POST', '/standard', {}, {})).json() as { styles: SiteStyle[]; adjusted: string[]; warnings: string[] };
    expect(added.styles.find(style => style.role === 'h1')?.base.weight).toBe(400);
    expect(added.adjusted).toContain('h1');
    expect(added.warnings.join('\n')).toContain('Abril Fatface, the heading font, has no weight 700');
    const bold = await (await call('index', 'POST', '', {}, { id: 'bold-title', name: 'Bold title', role: undefined, targets: ['heading'], base: { font: 'heading', weight: 800 } })).json() as { warnings: string[] };
    expect(bold.warnings.join('\n')).toContain('weight 800 is not available in Abril Fatface');
    const list = await (await call('index', 'GET', '')).json() as { warnings: string[] };
    expect(list.warnings.join('\n')).toContain('Bold title (base): weight 800');
  });

  it('checks a light text style on its surface and removes the surface with null', async () => {
    await setup();
    const onDark = { id: 'on-dark', name: 'On dark', targets: ['text'], base: { color: '#ffffff' } };
    const refused = await call('index', 'POST', '', {}, onDark);
    expect(refused.status).toBe(400);
    expect(JSON.stringify(await refused.json())).toContain('set its surface to that colour');
    expect((await call('index', 'POST', '', {}, { ...onDark, surface: 'secondary' })).status).toBe(201);
    const read = await (await call('[styleId]', 'GET', '/on-dark', { styleId: 'on-dark' })).json() as { style?: { surface?: string }; surface?: string };
    expect(read.style?.surface ?? read.surface).toBe('secondary');
    // Back on the page background the white text is unreadable again.
    expect((await call('[styleId]', 'PATCH', '/on-dark', { styleId: 'on-dark' }, { surface: null })).status).toBe(400);
    expect((await call('[styleId]', 'PATCH', '/on-dark', { styleId: 'on-dark' }, { surface: '#0b1f3a' })).status).toBe(200);
  });

  it('creates, lists, reads and renders a style', async () => {
    await setup();
    expect((await call('index', 'POST', '', {}, eyebrow)).status).toBe(201);
    expect((await call('index', 'POST', '', {}, eyebrow)).status).toBe(409);
    const list = await (await call('index', 'GET', '')).json() as { styles: { id: string }[]; missing_standard_roles: string[]; problems: string[] };
    expect(list.styles.map(s => s.id)).toEqual(['eyebrow']);
    expect(list.missing_standard_roles).toContain('h1');
    expect(list.problems).toEqual([]);
    expect((await call('[styleId]', 'GET', '/eyebrow', { styleId: 'eyebrow' })).status).toBe(200);

    const { renderPreview } = await import('../../lib/render-preview');
    const html = (await renderPreview(ORG, SITE, 'home', MAIN_VERSION_ID))!;
    expect(html).toMatch(/<h2 class="block-heading-text s-eyebrow"[^>]*>Hello<\/h2>/);
    expect(html).toMatch(/<style data-site-styles="1">[^<]*\.s-eyebrow:not\(#\\#\)\{font-size:0\.8125rem/);
  });

  it('refuses invalid values and text that fails contrast', async () => {
    await setup();
    const bad = await call('index', 'POST', '', {}, { ...eyebrow, base: { size: '1px;}' } });
    expect(bad.status).toBe(400);
    const grey = await call('index', 'POST', '', {}, { ...eyebrow, id: 'grey', base: { color: '#cccccc' } });
    expect(grey.status).toBe(400);
    expect(((await grey.json()) as { errors: string[] }).errors.join()).toMatch(/contrast/);
  });

  it('accepts a colour of the site\'s own palette by name from render version 23', async () => {
    const colors = { primary: '#1d4ed8', secondary: '#1e293b', accent: '#f59e0b', background: '#ffffff', surface: '#f8fafc', text: '#0f172a', text_light: '#64748b', blush: '#fdf2f4' };
    const note = { id: 'note', name: 'Note', targets: ['text'], base: { background: 'blush', color: 'text' } };
    await setup({ render_version: 22, colors: colors as never });
    const old = await call('index', 'POST', '', {}, note);
    expect(old.status).toBe(400);
    expect(((await old.json()) as { errors: string[] }).errors.join()).toMatch(/the site has no colour "blush"/);
    await setup({ render_version: 23, colors: colors as never });
    expect((await call('index', 'POST', '', {}, note)).status).toBe(201);
    expect((await call('index', 'POST', '', {}, { ...note, id: 'other', base: { background: 'nosuchcolour' } })).status).toBe(400);
    // The own colour's value is what the contrast check reads.
    const pale = await call('index', 'POST', '', {}, { ...note, id: 'pale', base: { color: 'blush' } });
    expect(pale.status).toBe(400);
    expect(((await pale.json()) as { errors: string[] }).errors.join()).toMatch(/contrast/);
  });

  it('merges updates per property and per breakpoint', async () => {
    await setup();
    await call('index', 'POST', '', {}, { ...eyebrow, at: { desktop: { size: '0.9rem' } } });
    const res = await call('[styleId]', 'PATCH', '/eyebrow', { styleId: 'eyebrow' }, { base: { weight: 800, transform: null }, at: { tablet: { size: '0.85rem' } } });
    expect(res.status).toBe(200);
    const { style } = await res.json() as { style: { base: Record<string, unknown>; at: Record<string, unknown> } };
    expect(style.base).toEqual({ size: '0.8125rem', weight: 800, color: 'primary' });
    expect(style.at).toEqual({ desktop: { size: '0.9rem' }, tablet: { size: '0.85rem' } });
    expect((await call('[styleId]', 'PATCH', '/eyebrow', { styleId: 'eyebrow' }, { id: 'renamed' })).status).toBe(400);
    expect((await call('[styleId]', 'DELETE', '/eyebrow', { styleId: 'eyebrow' })).status).toBe(200);
    expect((await call('[styleId]', 'DELETE', '/eyebrow', { styleId: 'eyebrow' })).status).toBe(404);
  });

  it('stores a button style\'s dark-surface colours, merges them per colour and warns only for a chosen pair below 4.5:1', async () => {
    await setup({ render_version: 37 });
    const cta = { id: 'cta', name: 'CTA', targets: ['button'], base: { background: 'primary', color: 'on_primary' } };
    const created = await call('index', 'POST', '', {}, { ...cta, on_dark: { background: '#ffffff', color: 'primary' } });
    expect(created.status).toBe(201);
    const body = await created.json() as { style: SiteStyle; warnings?: string[] };
    expect(body.style.on_dark).toEqual({ background: '#ffffff', color: 'primary' });
    expect(body.warnings).toBeUndefined();
    const low = await call('[styleId]', 'PATCH', '/cta', { styleId: 'cta' }, { on_dark: { color: '#d1d5db', hover_color: 'text' } });
    expect(low.status).toBe(200);
    const lowBody = await low.json() as { style: SiteStyle; warnings: string[] };
    expect(lowBody.style.on_dark).toEqual({ background: '#ffffff', color: '#d1d5db', hover_color: 'text' });
    expect(lowBody.warnings).toEqual([expect.stringContaining('CTA (on dark surfaces, text): on_dark.color #d1d5db on on_dark.background #ffffff is WCAG 2 1.')]);
    const list = await (await call('index', 'GET', '')).json() as { warnings: string[] };
    expect(list.warnings.join('\n')).toContain('(on dark surfaces, text)');
    const removed = await (await call('[styleId]', 'PATCH', '/cta', { styleId: 'cta' }, { on_dark: { color: null } })).json() as { style: SiteStyle; warnings?: string[] };
    expect(removed.style.on_dark).toEqual({ background: '#ffffff', hover_color: 'text' });
    expect(removed.warnings).toBeUndefined();
    const cleared = await (await call('[styleId]', 'PATCH', '/cta', { styleId: 'cta' }, { on_dark: null })).json() as { style: SiteStyle };
    expect(cleared.style.on_dark).toBeUndefined();
    const refused = await call('[styleId]', 'PATCH', '/cta', { styleId: 'cta' }, { on_dark: { background: 'url(x)' } });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { errors: string[] }).errors.join()).toContain('on_dark.background must be');
    const text = await call('index', 'POST', '', {}, { id: 'note', name: 'Note', targets: ['text'], base: {}, on_dark: { color: '#ffffff' } });
    expect(text.status).toBe(400);
    expect(((await text.json()) as { errors: string[] }).errors).toContain('on_dark applies to button styles only: add button to targets');
  });

  it('adds missing standard styles without touching the author\'s own', async () => {
    await setup({ styles: [{ ...eyebrow, role: 'eyebrow' } as never] });
    const res = await (await call('standard', 'POST', '/standard', {}, {})).json() as { added: string[]; replaced: string[] };
    expect(res.added).toHaveLength(STANDARD_STYLES.length - 1);
    expect(res.added).not.toContain('eyebrow');
    const again = await (await call('standard', 'POST', '/standard', {}, {})).json() as { added: string[] };
    expect(again.added).toEqual([]);
    const reset = await (await call('standard', 'POST', '/standard', {}, { overwrite: true })).json() as { replaced: string[] };
    expect(reset.replaced).toContain('eyebrow');
  });

  it('restores the heading spacing of the site\'s render version', async () => {
    const headings = async () => {
      const res = await (await call('standard', 'POST', '/standard', {}, { overwrite: true })).json() as { styles: SiteStyle[] };
      return res.styles.filter(style => /^h[1-6]$/.test(style.role ?? '')).map(style => [style.base?.space_before, style.base?.space_after]);
    };
    await setup({ render_version: 13 });
    expect(await headings()).toEqual(Array(6).fill(['1em', '0.5em']));
    await setup({ render_version: 14 });
    expect(await headings()).toEqual(Array(6).fill(['1.6em', '0.35em']));
  });
});

describe('palette changes', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('warns when a new palette makes an existing style unreadable', async () => {
    await setup();
    await call('index', 'POST', '', {}, eyebrow);
    const mod = (await import('../../pages/api/v1/sites/[siteId]/settings')) as Partial<Record<string, APIRoute>>;
    const req = new Request(`http://localhost/api/v1/sites/${SITE}/settings`, { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ colors: { primary: '#d4d4d8' } }) });
    const res = await mod.PATCH!({ request: req, params: { siteId: SITE }, cookies: { get: () => undefined }, locals: {} } as never) as Response;
    expect(res.status).toBe(200);
    expect(((await res.json()) as { warnings: string[] }).warnings.join()).toMatch(/Överrubrik.*contrast/);
  });
});

describe('text colour on theme colours', () => {
  beforeEach(async () => { await resetDatastore(); });

  const teal = { primary: '#00a19c', secondary: '#1e293b', accent: '#f59e0b', background: '#ffffff', surface: '#f8fafc', text: '#0f172a', text_light: '#64748b' };
  type SettingsResponse = { warnings?: string[]; on_colors?: Record<string, unknown>[] };

  async function patchSettings(body: unknown): Promise<Response> {
    const mod = (await import('../../pages/api/v1/sites/[siteId]/settings')) as Partial<Record<string, APIRoute>>;
    const req = new Request(`http://localhost/api/v1/sites/${SITE}/settings`, { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    return mod.PATCH!({ request: req, params: { siteId: SITE }, cookies: { get: () => undefined }, locals: {} } as never) as Promise<Response>;
  }
  async function storedColors(): Promise<Record<string, string>> {
    const { vstore } = await import('../../lib/version-store');
    return (await vstore.settings(ORG, SITE, MAIN_VERSION_ID))?.colors as unknown as Record<string, string>;
  }

  it('validates, stores and clears an explicit on-colour', async () => {
    await setup();
    for (const bad of ['white', '#fff8', 'rgb(255,255,255)', 12, '#ffffff;}']) {
      const res = await patchSettings({ colors: { on_secondary: bad } });
      expect(res.status, String(bad)).toBe(400);
      expect(((await res.json()) as { error: string }).error).toMatch(/colors\.on_secondary must be a hex colour/);
    }
    expect((await patchSettings({ colors: { primary: null } })).status).toBe(400);
    const res = await patchSettings({ colors: { secondary: '#00a19c', on_secondary: '#ffffff' } });
    expect(res.status).toBe(200);
    const body = await res.json() as SettingsResponse;
    expect(body.warnings).toBeUndefined();
    expect(body.on_colors?.find(item => item.token === 'on_secondary')).toEqual({ token: 'on_secondary', color: '#ffffff', background: '#00a19c', explicit: true, apca_lc: -63.9, wcag_ratio: 3.19, button_text_ok: true });
    expect((await storedColors()).on_secondary).toBe('#ffffff');
    expect((await storedColors()).primary).toBe('#1d4ed8');
    expect((await patchSettings({ colors: { on_secondary: null } })).status).toBe(200);
    expect(await storedColors()).not.toHaveProperty('on_secondary');
    expect((await storedColors()).secondary).toBe('#00a19c');
  });

  it('keeps a clearly unreadable choice and warns with both measures', async () => {
    await setup({ render_version: 8 });
    const res = await patchSettings({ colors: { secondary: '#00a19c', on_secondary: '#111827' } });
    expect(res.status).toBe(200);
    const body = await res.json() as SettingsResponse;
    expect(body.warnings).toEqual(['colors.on_secondary #111827 on secondary #00a19c is APCA Lc 44.0, WCAG 2 5.56:1, below APCA Lc 60 for 16px/600 non-body text such as buttons. The automatic choice would be #ffffff (APCA Lc 63.9, WCAG 2 3.19:1).']);
    expect((await storedColors()).on_secondary).toBe('#111827');
  });

  it('accepts only CSS colours for the palette and a base size from 12 to 24', async () => {
    await setup();
    for (const bad of ['red;}body{display:none', 'url(https://example.com/a.png)', 'primary', 12]) {
      const res = await patchSettings({ colors: { accent: bad } });
      expect(res.status, String(bad)).toBe(400);
      expect(((await res.json()) as { error: string }).error).toMatch(/^colors\.accent must be a CSS colour/);
    }
    for (const bad of [11, 25, '16px']) {
      const res = await patchSettings({ fonts: { size_base: bad } });
      expect(res.status, String(bad)).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe('fonts.size_base must be a number from 12 to 24');
    }
    expect((await patchSettings({ colors: { accent: 'rgb(245 158 11)', text: 'color-mix(in srgb, #000, #fff 10%)' } })).status).toBe(200);
    expect(await storedColors()).toMatchObject({ accent: 'rgb(245 158 11)', text: 'color-mix(in srgb, #000, #fff 10%)' });
  });

  it('renders an explicit on-colour on every render version', async () => {
    const { renderPreview } = await import('../../lib/render-preview');
    for (const version of [1, 7, 8]) {
      await setup({ render_version: version, colors: { ...teal, on_primary: '#ffffff' } });
      const html = (await renderPreview(ORG, SITE, 'home', MAIN_VERSION_ID))!;
      expect(html, `version ${version}`).toContain('--color-on-primary:#ffffff');
      expect(html, `version ${version}`).toContain(':where(:root){--color-primary-fg:var(--color-on-primary)}');
    }
  });

  it('chooses the automatic on-colour by APCA from render version 8 only', async () => {
    const { renderPreview } = await import('../../lib/render-preview');
    await setup({ render_version: 7, colors: teal });
    expect(await renderPreview(ORG, SITE, 'home', MAIN_VERSION_ID)).toContain('--color-on-primary:#111827');
    await setup({ render_version: 8, colors: teal });
    expect(await renderPreview(ORG, SITE, 'home', MAIN_VERSION_ID)).toContain('--color-on-primary:#ffffff');
  });

  it('accepts a white 16px/600 button on #00a19c and reports a WCAG-only pass', async () => {
    const button = STANDARD_STYLES.find(style => style.role === 'button')!;
    await setup({ render_version: 7, colors: { ...teal, on_primary: '#ffffff' } });
    const white = await call('index', 'POST', '', {}, { ...button, id: 'cta' });
    expect(white.status).toBe(201);
    expect(await white.json()).not.toHaveProperty('warnings');
    // Version 7's automatic #111827 meets WCAG 2 AA (5.56:1) but not APCA Lc 60: saved, with a warning.
    await setup({ render_version: 7, colors: teal });
    const dark = await call('index', 'POST', '', {}, { ...button, id: 'cta' });
    expect(dark.status).toBe(201);
    expect(((await dark.json()) as { warnings: string[] }).warnings.join()).toMatch(/#111827 on #00a19c is APCA Lc 44\.0, WCAG 2 5\.56:1: below APCA Lc 60 .* Render version 8 chooses #ffffff for on_primary here; or set colors\.on_primary\./);
    const list = await (await call('index', 'GET', '')).json() as { problems: string[]; warnings: string[] };
    expect(list.problems).toEqual([]);
    expect(list.warnings).toHaveLength(1);
  });

  it('reports each standard style it adds with the body text colour', async () => {
    await setup({ colors: { ...teal, primary: '#fde047' } });
    const res = await (await call('standard', 'POST', '/standard', {}, {})).json() as { adjusted: string[]; warnings: string[]; styles: { id: string; base: { color?: string } }[] };
    expect(res.adjusted).toEqual(expect.arrayContaining(['link', 'eyebrow']));
    expect(res.styles.find(style => style.id === 'eyebrow')?.base.color).toBe('text');
    expect(res.warnings.find(note => note.startsWith('Eyebrow (base)'))).toMatch(/#fde047 on #ffffff is APCA Lc \d+\.\d, WCAG 2 1\.\d\d:1\. .* Added with the body text colour \(text, #0f172a\) instead of primary/);
  });
});
