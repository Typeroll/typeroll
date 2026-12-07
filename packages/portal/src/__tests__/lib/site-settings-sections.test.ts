import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultSiteSettings, paths, type SiteSettings } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { POST } from '../../pages/api/sites/[siteId]/settings';

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  await getStore().setDoc(paths.site('default', 'settings-test'), { name: 'Settings test', staging_url: 'https://preview.example.test' });
  await getStore().setDoc(paths.version('default', 'settings-test', 'main'), { name: 'Main', kind: 'main', robots_blocked: false });
  await getStore().setDoc(paths.settings('default', 'settings-test', 'main'), {
    ...defaultSiteSettings, site_name: 'Original', tagline: 'Keep this', sitewide_noindex: true,
    cookie_consent: { enabled: true, text: 'Consent', scripts_optional: '<script>consent()</script>' },
    scripts_head: '<script>head()</script>', agent_instructions: 'Keep these instructions',
    organization: { name: 'Organization' }, seo_review: { notes: ['Keep the editorial rule'] },
  });
});
async function post(values: Record<string, string>) {
  const body = new FormData();
  for (const [key, value] of Object.entries(values)) body.set(key, value);
  return POST({ request: new Request('http://localhost/api/sites/settings-test/settings', { method: 'POST', headers: { accept: 'application/json' }, body }),
    cookies: { get: () => undefined, set: () => {}, delete: () => {}, has: () => false }, params: { siteId: 'settings-test' }, locals: {},
    redirect: (url: string) => new Response(null, { status: 303, headers: { location: url } }),
  } as never);
}
const read = () => getStore().getDoc<SiteSettings>(paths.settings('default', 'settings-test', 'main'));
describe('independent Site settings sections', () => {
  it('saves identity without clearing SEO, consent, scripts or AI instructions', async () => {
    const before = await read();
    expect((await post({ settings_section: 'general', site_name: 'Changed', tagline: 'Keep this' })).status).toBe(200);
    expect(await read()).toEqual({ ...before, site_name: 'Changed' });
  });
  it('ignores out-of-section fields and cannot change the domain through this form', async () => {
    const before = await read();
    await post({ settings_section: 'access', agent_instructions: 'Updated instructions', sitewide_noindex: '', scripts_head: 'replace', staging_url: 'https://wrong.test', domain: 'wrong.test' });
    expect(await read()).toEqual({ ...before, agent_instructions: 'Updated instructions' });
    expect(await getStore().getDoc(paths.site('default', 'settings-test'))).toMatchObject({ staging_url: 'https://preview.example.test' });
    expect(await getStore().getDoc(paths.site('default', 'settings-test'))).not.toHaveProperty('domain');
  });
  it('clears an unchecked consent toggle only in Integrations', async () => {
    const before = await read();
    await post({ settings_section: 'integrations' });
    const { cookie_consent: _removed, ...rest } = before!;
    expect(await read()).toEqual(rest);
  });
  it('saves the preview address without rewriting versioned settings', async () => {
    const before = await read();
    await post({ settings_section: 'publishing', staging_url: 'https://other.example.test/' });
    expect(await read()).toEqual(before);
    expect(await getStore().getDoc(paths.site('default', 'settings-test'))).toMatchObject({ staging_url: 'https://other.example.test' });
  });
  it('preserves a concurrent save to another section', async () => {
    const store = getStore(), compare = store.compareAndReplaceDoc.bind(store);
    const spy = vi.spyOn(store, 'compareAndReplaceDoc').mockImplementationOnce(async (path, expected, data) => {
      await store.updateDoc(path, { sitewide_noindex: false });
      return compare(path, expected, data);
    });
    try {
      expect((await post({ settings_section: 'general', site_name: 'Changed', tagline: 'Keep this' })).status).toBe(200);
      expect(await read()).toMatchObject({ site_name: 'Changed', sitewide_noindex: false });
      expect(spy).toHaveBeenCalledTimes(2);
    } finally { spy.mockRestore(); }
  });
  it('saves design tokens and fonts without changing other sections', async () => {
    const before = await read();
    expect((await post({ settings_section: 'design', 'colors.surface_hover': '#eeeeee', 'fonts.mono': 'Roboto Mono', 'design_scales.type_size.xs': '0.8rem' })).status).toBe(200);
    const after = await read();
    expect(after).toMatchObject({ design_scales: { type_size: { xs: '0.8rem' } }, colors: { surface_hover: '#eeeeee' }, fonts: { mono: 'Roboto Mono' }, agent_instructions: before!.agent_instructions, sitewide_noindex: true });
    expect((await post({ settings_section: 'general', site_name: 'Renamed' })).status).toBe(200);
    expect(await read()).toMatchObject({ design_scales: after!.design_scales, colors: after!.colors, fonts: after!.fonts });
  });
  it('saves the site language and time zone in General, a typed tag over the choice', async () => {
    const before = await read();
    expect((await post({ settings_section: 'general', site_name: 'Original', tagline: 'Keep this', language: 'sv', language_tag: '', time_zone: 'Europe/Stockholm' })).status).toBe(200);
    expect(await read()).toEqual({ ...before, language: 'sv', time_zone: 'Europe/Stockholm' });
    expect((await post({ settings_section: 'general', site_name: 'Original', tagline: 'Keep this', language: 'en', language_tag: 'en-GB', time_zone: 'Europe/London' })).status).toBe(200);
    expect(await read()).toMatchObject({ language: 'en-GB', time_zone: 'Europe/London' });
    const refused = await post({ settings_section: 'general', site_name: 'Original', language: 'Swedish' });
    expect(refused.status).toBe(400);
    expect(await refused.text()).toMatch(/BCP-47/);
    expect(await read()).toMatchObject({ language: 'en-GB' });
  });
  it('keeps the language when SEO or an older General form without it is saved', async () => {
    await post({ settings_section: 'general', site_name: 'Original', tagline: 'Keep this', language: 'sv', time_zone: 'Europe/Stockholm' });
    const before = await read();
    expect((await post({ settings_section: 'seo', language: 'de', time_zone: 'Europe/Berlin', sitewide_noindex: 'on' })).status).toBe(200);
    expect((await post({ settings_section: 'general', site_name: 'Original', tagline: 'Keep this' })).status).toBe(200);
    expect(await read()).toMatchObject({ language: before!.language, time_zone: before!.time_zone });
  });
  it('accepts only CSS colours for the palette', async () => {
    const before = await read();
    for (const bad of ['red;}body{display:none', 'url(https://example.com/a.png)']) {
      const res = await post({ settings_section: 'design', 'colors.primary': bad });
      expect(res.status, bad).toBe(400);
      expect(await res.text()).toMatch(/^colors\.primary must be a CSS colour/);
    }
    expect(await read()).toEqual(before);
    expect((await post({ settings_section: 'design', 'colors.primary': '#0a6655' })).status).toBe(200);
    expect((await read())!.colors.primary).toBe('#0a6655');
  });
  it('rejects an invalid scope before writing anything', async () => {
    const before = await read();
    expect((await post({ settings_section: 'invalid', site_name: 'Lost' })).status).toBe(400);
    expect(await read()).toEqual(before);
  });
});

it('round-trips responsive scales and typography without changing another section', async () => {
  const result=await post({settings_section:'design','design_scales.type_size.xs':'','design_scales.type_size.3xl':'clamp(2rem, 1rem + 2vw, 3rem)','design_scales.space.lg':'{"mobile":"1rem","desktop":"2rem"}','typography.ratio_mobile':'1.2','typography.ratio_desktop':'1.25','typography.rhythm':'1.2','typography.line_length':'68'});
  expect(result.status).toBe(200);
  expect(await read()).toMatchObject({site_name:'Original',typography:{rhythm:1.2,line_length:68},design_scales:{space:{lg:{mobile:'1rem',desktop:'2rem'}}}});
});
it('saves "No limit" as line_length none and refuses other line lengths',async()=>{
  const typography={settings_section:'design','typography.ratio_mobile':'1.2','typography.ratio_desktop':'1.25','typography.rhythm':'1'};
  expect((await post({...typography,'typography.line_length':'65','typography.line_length_none':'1'})).status).toBe(200);
  expect((await read())?.typography).toEqual({ratio_mobile:1.2,ratio_desktop:1.25,rhythm:1,line_length:'none'});
  const before=await read();
  for (const value of ['auto','30']) expect((await post({...typography,'typography.line_length':value})).status).toBe(400);
  expect(await read()).toEqual(before);
  expect((await post({...typography,'typography.line_length':'72'})).status).toBe(200);
  expect((await read())?.typography?.line_length).toBe(72);
});
it('rejects malformed responsive JSON before saving',async()=>{
  const before=await read();
  expect((await post({settings_section:'design','design_scales.type_size.xs':'{broken'})).status).toBe(400);
  expect(await read()).toEqual(before);
});

describe('the Save button of Site settings', () => {
  it('appears for every section with settings, and not for Publishing, whose addresses have their own form', async () => {
    const { SITE_SETTINGS_SECTIONS, sectionHasSettings } = await import('../../lib/site-settings-sections');
    expect(SITE_SETTINGS_SECTIONS.filter(section => !sectionHasSettings(section.id)).map(section => section.id)).toEqual(['publishing']);
  });
});
