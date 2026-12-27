// Where a published page gets its shared CSS is an admin-only Site setting:
// portal form (Advanced), REST and the copy of a whole Site.

import { beforeEach, describe, expect, it } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { defaultSiteSettings, MAIN_VERSION_ID, paths, type SiteSettings } from '@typeroll/shared';
import { DESIGN_SETTINGS_KEYS, SITE_SETTINGS_SECTION_FIELDS } from '../../lib/site-settings-sections';
import { SITE_COPY_SETTINGS } from '../../lib/packages/new-site-source';

let token: string;
beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(paths.site('org', 'site'), { name: 'Example' });
  await getStore().setDoc(paths.version('org', 'site', MAIN_VERSION_ID), { name: 'Main', kind: 'main' });
  const { createApiKey } = await import('../../lib/api-keys');
  ({ token } = await createApiKey({ orgId: 'org', siteId: 'site', name: 'test', createdBy: 'admin' }));
});

async function patch(body: unknown): Promise<Response> {
  const { PATCH } = await import('../../pages/api/v1/sites/[siteId]/settings');
  return PATCH({ params: { siteId: 'site' }, request: new Request('http://localhost/api/v1/sites/site/settings', {
    method: 'PATCH', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body),
  }), cookies: { get: () => undefined }, locals: {} } as never) as Promise<Response>;
}

async function stored(): Promise<Record<string, unknown>> {
  const { vstore } = await import('../../lib/version-store');
  return ((await vstore.settings('org', 'site', MAIN_VERSION_ID)) ?? {}) as Record<string, unknown>;
}

describe('stylesheet_delivery over REST', () => {
  it('stores inline, rejects other values and stores the default as an absent value', async () => {
    expect((await stored()).stylesheet_delivery).toBeUndefined();
    expect((await patch({ stylesheet_delivery: 'inline' })).status).toBe(200);
    expect((await stored()).stylesheet_delivery).toBe('inline');
    const rejected = await patch({ stylesheet_delivery: 'link' });
    expect(rejected.status).toBe(400);
    expect(await rejected.text()).toContain('files, inline');
    expect((await stored()).stylesheet_delivery).toBe('inline');
    expect((await patch({ stylesheet_delivery: 'files' })).status).toBe(200);
    expect((await stored()).stylesheet_delivery).toBeUndefined();
    await patch({ stylesheet_delivery: 'inline' });
    expect((await patch({ stylesheet_delivery: null })).status).toBe(200);
    expect((await stored()).stylesheet_delivery).toBeUndefined();
  });

  it('leaves the setting alone when another field is changed', async () => {
    await patch({ stylesheet_delivery: 'inline' });
    expect((await patch({ tagline: 'New' })).status).toBe(200);
    expect((await stored()).stylesheet_delivery).toBe('inline');
  });
});

describe('stylesheet_delivery in the portal form', () => {
  const settingsPath = paths.settings('default', 'settings-test', 'main');
  beforeEach(async () => {
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(paths.site('default', 'settings-test'), { name: 'Settings test' });
    await getStore().setDoc(paths.version('default', 'settings-test', 'main'), { name: 'Main', kind: 'main', robots_blocked: false });
    await getStore().setDoc(settingsPath, { ...defaultSiteSettings, site_name: 'Original' });
  });
  async function post(values: Record<string, string>) {
    const { POST } = await import('../../pages/api/sites/[siteId]/settings');
    const body = new FormData();
    for (const [key, value] of Object.entries(values)) body.set(key, value);
    return POST({ request: new Request('http://localhost/api/sites/settings-test/settings', { method: 'POST', headers: { accept: 'application/json' }, body }),
      cookies: { get: () => undefined, set: () => {}, delete: () => {}, has: () => false }, params: { siteId: 'settings-test' }, locals: {},
      redirect: (url: string) => new Response(null, { status: 303, headers: { location: url } }),
    } as never) as Promise<Response>;
  }
  const read = async () => (await import('../../lib/datastore')).getStore().getDoc<SiteSettings>(settingsPath);

  it('belongs to Advanced, which builders cannot save', () => {
    expect(SITE_SETTINGS_SECTION_FIELDS.advanced).toContain('stylesheet_delivery');
    expect(DESIGN_SETTINGS_KEYS.has('stylesheet_delivery')).toBe(false);
  });

  it('is saved from Advanced only, and separate files are stored as an absent value', async () => {
    expect((await post({ settings_section: 'advanced', stylesheet_delivery: 'inline', allow_html_block: 'on' })).status).toBe(200);
    expect((await read())!.stylesheet_delivery).toBe('inline');
    // Another section's save does not carry the field and must not reset it.
    expect((await post({ settings_section: 'general', site_name: 'Changed' })).status).toBe(200);
    expect((await read())!.stylesheet_delivery).toBe('inline');
    expect((await post({ settings_section: 'general', site_name: 'Changed', stylesheet_delivery: 'files' })).status).toBe(200);
    expect((await read())!.stylesheet_delivery).toBe('inline');
    expect((await post({ settings_section: 'advanced', stylesheet_delivery: 'files', allow_html_block: 'on' })).status).toBe(200);
    expect((await read())!.stylesheet_delivery).toBeUndefined();
  });
});

describe('stylesheet_delivery in a copy of a Site', () => {
  it('travels with a copy of the whole Site', () => {
    expect(SITE_COPY_SETTINGS.stylesheet_delivery).toBe('copy');
  });
});
