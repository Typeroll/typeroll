// Previews render app contract components as the published page does: the
// app's default markup for the page's mounts, with its files inlined, through
// the same call and validation as a publication. A failing app leaves the
// mounts empty and the preview shows a notice instead of failing.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { MAIN_VERSION_ID, paths, type ExtensionManifest } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const transport = vi.hoisted(() => ({ calls: [] as Array<{ url: string; body: any }>, answer: vi.fn() }));
vi.mock('../../lib/extensions/admin-request', async (load) => {
  const actual = await load<typeof import('../../lib/extensions/admin-request')>();
  return {
    ...actual,
    requestApprovedAdmin: async (url: URL, input: { body?: unknown }) => {
      transport.calls.push({ url: url.href, body: input.body });
      return transport.answer(url.href, input.body);
    },
  };
});

import { createExtension, installExtension, publishExtensionVersion, saveExtensionVersion } from '../../lib/extensions/registry';
import { buildExtensionRuntimeSnapshot } from '../../lib/extensions/runtime-snapshot';
import { clearPreviewMarkupCache, collectRenderedContractMounts, previewExtensionMarkup } from '../../lib/extensions/preview-markup';
import { TRUSTED_APP_DEVELOPERS_ENV } from '../../lib/extensions/trusted-developers';

const DEV = 'typeroll-apps';
const ORG = 'customer';
const SITE = 'site-one';
const ID = 'com.typeroll.advanced-design';
const BASE = 'https://design.typeroll.example/c1';
const SECRET = 'a-very-long-secret-string-at-least-32-chars-x';
const JS = 'document.documentElement.dataset.morph = "ran";';
const CSS = '.morph{display:block}';

function manifest(): ExtensionManifest {
  return {
    schema_version: 3, id: ID, name: 'Advanced Design', version: '1.0.0', runtime_compatibility: '>=0.38.0 <1.0.0', distribution: 'private', contract: 1,
    developer: { name: 'Typeroll', support_url: 'https://typeroll.example/support', privacy_url: 'https://typeroll.example/privacy' },
    permissions: [{ scope: 'content:read', reason: 'Reads pages.' }],
    frontend: { components: [{ id: 'svg-morph', label: 'SVG morph', render_mode: 'contract_component',
      entry: { module_url: `${BASE}/svg-morph.js` }, default_markup: { path: '/default-markup' } }] },
    api: { base_url: BASE, authentication: 'signed_installation', routes: [] },
  };
}

async function installApp() {
  await createExtension({ developerOrgId: DEV, actorId: 'dev', id: ID, name: 'Advanced Design',
    trustedOrigins: ['https://design.typeroll.example', 'https://typeroll.example'], allowedSiteIds: [`${ORG}/${SITE}`] });
  await saveExtensionVersion({ developerOrgId: DEV, extensionId: ID, actorId: 'dev', manifest: manifest() });
  await publishExtensionVersion({ developerOrgId: DEV, extensionId: ID, version: '1.0.0', verifyAssets: async () => {} });
  const installation = await installExtension({ developerOrgId: DEV, ownerOrgId: ORG, siteId: SITE, actorId: 'admin', extensionId: ID, version: '1.0.0', grantedScopes: ['content:read'] });
  const snapshot = await buildExtensionRuntimeSnapshot(ORG, SITE, { reconcileBlocks: false, strict: true });
  return { installation, snapshot, blockType: snapshot.installations[0]!.components[0]!.block_type_id };
}

const answering = () => transport.answer.mockImplementation(async (_url: string, body: { mounts: Array<{ key: string; variant: string; language: string }> }) => ({
  status: 200,
  data: {
    markup: Object.fromEntries(body.mounts.map((mount) => [mount.key,
      `<svg class="morph" data-lang="${mount.language}"></svg><a href="/about/">About</a><script type="module" src="{{asset:morph.js}}"></script>`])),
    assets: [
      { name: 'morph.js', content_type: 'text/javascript', body_base64: Buffer.from(JS).toString('base64') },
      { name: 'morph.css', content_type: 'text/css', body_base64: Buffer.from(CSS).toString('base64') },
    ],
    styles: ['morph.css'],
  },
}));

const mount = (installationId: string, variant = 'standard') =>
  `<div class="tr-extension-mount" data-tr-extension="${ID}" data-tr-extension-installation="${installationId}" data-tr-extension-component="svg-morph" data-tr-extension-variant="${variant}"><p class="tr-extension-placeholder">SVG morph loads on the published site.</p></div>`;
const page = (lang: string, body: string) => `<!doctype html><html lang="${lang}"><head><title>t</title><style>body{}</style></head><body>${body}</body></html>`;
const dataUrl = (type: string, text: string) => `data:${type};base64,${Buffer.from(text).toString('base64')}`;

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  process.env.PORTAL_PUBLIC_URL = 'https://admin.customer.example';
  process.env[TRUSTED_APP_DEVELOPERS_ENV] = DEV;
  delete process.env.EXTENSION_SIGNING_PRIVATE_JWK;
  transport.calls.length = 0;
  transport.answer.mockReset();
  clearPreviewMarkupCache();
});
afterEach(() => { delete process.env[TRUSTED_APP_DEVELOPERS_ENV]; vi.restoreAllMocks(); });

describe('previewExtensionMarkup', () => {
  it('collects only the rendered page\'s contract mounts, in its language', async () => {
    const { installation, snapshot } = await installApp();
    const html = page('sv', mount(installation.id, 'hero') + mount(installation.id, 'hero') + mount('other-installation') + mount(installation.id));
    const { mounts, language } = collectRenderedContractMounts(html, snapshot);
    expect(language).toBe('sv');
    expect([...mounts.keys()]).toEqual([installation.id]);
    expect([...mounts.get(installation.id)!.keys()]).toEqual(['svg-morph|hero|sv', 'svg-morph|standard|sv']);
  });

  it('writes the app\'s markup into the mounts with its files as data: URLs, and reuses the answer briefly', async () => {
    const { installation, snapshot } = await installApp();
    answering();
    const html = page('sv', mount(installation.id, 'hero'));
    const rewrite = (value: string) => value.replace(/href="(\/[^"]*)"/g, 'href="/preview/site-one$1?t=x"');
    const result = await previewExtensionMarkup({ orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID, html, snapshot, rewriteMarkup: rewrite });
    expect(result.warnings).toEqual([]);
    expect(transport.calls).toHaveLength(1);
    expect(transport.calls[0]!.url).toBe(`${BASE}/default-markup`);
    expect(transport.calls[0]!.body).toEqual({ mounts: [{ key: 'svg-morph|hero|sv', component_id: 'svg-morph', variant: 'hero', language: 'sv' }] });
    expect(result.html).toContain(`data-tr-extension-variant="hero"><svg class="morph" data-lang="sv"></svg><a href="/preview/site-one/about/?t=x">About</a><script type="module" src="${dataUrl('text/javascript', JS)}"></script></div>`);
    expect(result.html).not.toContain('tr-extension-placeholder');
    expect(result.html).not.toContain('/_assets/apps/');
    // The app stylesheet is linked before the page's own styles, as published.
    expect(result.html).toContain(`<title>t</title><link rel="stylesheet" href="${dataUrl('text/css', CSS)}" data-tr-extension-style><style>`);

    await previewExtensionMarkup({ orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID, html, snapshot });
    expect(transport.calls).toHaveLength(1);
    // Another language is another mount set.
    await previewExtensionMarkup({ orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID, html: page('en', mount(installation.id, 'hero')), snapshot });
    expect(transport.calls).toHaveLength(2);
  });

  it('keeps the mounts empty and reports why when the app fails or answers something invalid', async () => {
    const { installation, snapshot } = await installApp();
    const html = page('sv', mount(installation.id));
    transport.answer.mockRejectedValue(new Error('timeout'));
    const failed = await previewExtensionMarkup({ orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID, html, snapshot });
    expect(failed.html).toBe(html);
    expect(failed.warnings).toEqual([`extension_default_markup_unavailable: ${ID} (${installation.id}): timeout. Its 1 mount stays empty until the app answers.`]);

    clearPreviewMarkupCache();
    transport.answer.mockResolvedValue({ status: 200, data: { markup: {}, assets: [{ name: 'x.html', content_type: 'text/html', body_base64: '' }] } });
    const invalid = await previewExtensionMarkup({ orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID, html, snapshot });
    expect(invalid.html).toBe(html);
    expect(invalid.warnings[0]).toContain('unsupported content type');
  });

  it('does nothing for a page without contract mounts', async () => {
    const html = page('sv', '<p>Plain</p>');
    expect(await previewExtensionMarkup({ orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID, html })).toEqual({ html, warnings: [] });
    expect(transport.calls).toHaveLength(0);
  });
});

describe('preview link with an app contract component', () => {
  async function call(route: Promise<Partial<Record<'GET' | 'POST', APIRoute>>>, method: 'GET' | 'POST', url: string, params: Record<string, string>, init: { headers?: HeadersInit; body?: unknown } = {}) {
    const handler = (await route)[method]!;
    const request = new Request(url, { method, headers: { 'content-type': 'application/json', ...(init.headers ?? {}) }, body: init.body ? JSON.stringify(init.body) : undefined });
    return handler({ request, params, cookies: { get: () => undefined } as any, locals: {} as any } as any) as Promise<Response>;
  }

  async function seed() {
    process.env.PREVIEW_HMAC_SECRET = SECRET;
    const { installation, blockType } = await installApp();
    const { getStore } = await import('../../lib/datastore');
    const store = getStore();
    await store.setDoc(paths.site(ORG, SITE), { name: 'Design', created_at: new Date().toISOString() });
    await store.setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false });
    await store.setDoc(paths.settings(ORG, SITE), { site_name: 'Design', language: 'sv', trailing_slash: 'always', render_version: 16 });
    await store.setDoc(paths.page(ORG, SITE, 'home'), { title: 'Home', slug: 'home', content_type: 'page', status: 'published', content_mode: 'blocks',
      blocks: [{ id: 'morph', type: blockType, data: { variant: 'hero' } }] });
    const { createApiKey } = await import('../../lib/api-keys');
    const apiKey = (await createApiKey({ orgId: ORG, siteId: SITE, name: 'test', createdBy: 'admin' })).token;
    const res = await call(import('../../pages/api/v1/sites/[siteId]/preview-link'), 'POST', `http://localhost/api/v1/sites/${SITE}/preview-link`, { siteId: SITE },
      { headers: { authorization: `Bearer ${apiKey}` }, body: { slug: 'home' } });
    expect(res.status).toBe(200);
    const link = await res.json() as { url: string };
    return { installation, url: link.url };
  }
  const frame = (url: string) => call(import('../../pages/preview/[siteId]/[...slug]'), 'GET', `${url}&frame=1&bridge=${crypto.randomUUID()}`,
    { siteId: SITE, slug: new URL(url).pathname.replace(`/preview/${SITE}/`, '') });

  afterEach(() => { vi.unstubAllEnvs(); });

  it('shows the app\'s markup and runs its files in the frame, under the unchanged sandbox CSP', async () => {
    const { installation, url } = await seed();
    answering();
    const res = await frame(url);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toMatch(new RegExp(`data-tr-extension-installation="${installation.id}"[^>]*data-tr-extension-variant="hero"[^>]*><svg class="morph" data-lang="sv">`));
    expect(html).toContain(`<script type="module" src="${dataUrl('text/javascript', JS)}"></script>`);
    expect(html).toContain(`<link rel="stylesheet" href="${dataUrl('text/css', CSS)}" data-tr-extension-style>`);
    // The app's internal link stays inside the preview.
    expect(html).toMatch(/<a href="\/preview\/site-one\/about\/\?t=[^"]+">About<\/a>/);
    expect(res.headers.get('content-security-policy')).toBe('sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox');
    expect(res.headers.get('x-typeroll-preview-state')).toBeNull();
  });

  it('still answers 200 with an empty mount and a notice when the app fails', async () => {
    const { url } = await seed();
    transport.answer.mockRejectedValue(new Error('app is down'));
    const res = await frame(url);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<p class="tr-extension-placeholder">');
    expect(html).not.toContain('class="morph"');
    expect(res.headers.get('x-typeroll-preview-state')).toBe('app-markup-unavailable');
    expect(html).toMatch(/<meta name="typeroll-preview-notice" data-kind="app-markup-unavailable" content="[^"]*app is down/);
  });
});
