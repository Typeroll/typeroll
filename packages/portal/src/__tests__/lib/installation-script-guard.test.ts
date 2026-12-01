/**
 * Block code and Extension installation credentials, through the real v1
 * routes: an installation with content:write cannot set a block type's
 * `script`, cannot add or change a code field (the JavaScript of a
 * `core/embed` block) in any block tree, and cannot import a block package
 * that carries code. It may clear code and write back what the target already
 * holds. A site API key keeps writing code as before. Offline.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { APIRoute } from 'astro';
import { buildCoreBlockRegistry, MAIN_VERSION_ID, paths, type Block, type BlockType, type ExtensionManifest, type ExtensionScope } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { carriesCode, forEachCodeValue, installationBlockTypeScriptRefused } from '../../lib/installation-script-guard';

const OWNER = 'customer', SITE = 'client-site';
const cookies = { get: () => undefined, set: () => {}, delete: () => {} } as never;
type Route = Record<string, APIRoute>;

const ROUTES = {
  blockTypes: () => import('../../pages/api/v1/sites/[siteId]/block-types/index'),
  blockType: () => import('../../pages/api/v1/sites/[siteId]/block-types/[typeId]'),
  validate: () => import('../../pages/api/v1/sites/[siteId]/block-types/validate'),
  import: () => import('../../pages/api/v1/sites/[siteId]/blocks/import'),
  page: () => import('../../pages/api/v1/sites/[siteId]/pages/[pageId]'),
  pageBlocks: () => import('../../pages/api/v1/sites/[siteId]/pages/[pageId]/blocks/index'),
  responsive: () => import('../../pages/api/v1/sites/[siteId]/pages/[pageId]/blocks/responsive'),
  partials: () => import('../../pages/api/v1/sites/[siteId]/partials/index'),
} as const;

const EMBED_JS = "el.textContent = 'admin';";
const embed = (id: string, js: string): Block => ({ id, type: 'core/embed', data: { html: '<div></div>', js } } as Block);

async function seed() {
  const store = getStore();
  await store.setDoc(paths.org(OWNER), { name: 'Customer', slug: OWNER, plan: 'free', created_at: '' });
  await store.setDoc(paths.site(OWNER, SITE), { name: 'Client', hosting_adapter: 'cloudflare', created_at: '' });
  await store.setDoc(paths.version(OWNER, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: '', robots_blocked: false });
  await store.setDoc(paths.settings(OWNER, SITE, MAIN_VERSION_ID), { site_name: 'Client' });
  await store.setDoc(paths.page(OWNER, SITE, 'home', MAIN_VERSION_ID), {
    title: 'Home', slug: '', status: 'published', content_mode: 'blocks', blocks: [embed('e1', EMBED_JS)],
  });
  await store.setDoc(paths.blockType(OWNER, SITE, 'ticker', MAIN_VERSION_ID), {
    id: 'ticker', name: 'ticker', label: 'Ticker', category: 'content', container: false, schema: [],
    template: '<div data-block="ticker"></div>', script: 'console.log(1);', origin: 'user', created_at: '',
  } satisfies BlockType);
}

function manifest(id: string, scopes: ExtensionScope[]): ExtensionManifest {
  return {
    schema_version: 3, id, name: id, version: '1.0.0', runtime_compatibility: '>=0.38.0 <1.0.0', distribution: 'private',
    developer: { name: 'Agency AB', support_url: 'https://agency.example/support', privacy_url: 'https://agency.example/privacy' },
    permissions: scopes.map(scope => ({ scope, reason: `Needs ${scope}.` })),
    api: { base_url: 'https://93.184.216.34/typeroll', authentication: 'signed_installation', routes: [{ path: '/hooks', methods: ['POST'] }] },
  };
}

async function installationHeaders(): Promise<Record<string, string>> {
  const { createExtension, installExtension, publishExtensionVersion, saveExtensionVersion } = await import('../../lib/extensions/registry');
  const { rotateInstallationCredential } = await import('../../lib/extensions/auth');
  const id = 'se.agency.content';
  const scopes: ExtensionScope[] = ['content:read', 'content:write'];
  const created = await createExtension({ developerOrgId: 'agency-dev', actorId: 'dev', id, name: id, trustedOrigins: ['https://agency.example', 'https://93.184.216.34'], allowedSiteIds: [`${OWNER}/${SITE}`] });
  await saveExtensionVersion({ developerOrgId: 'agency-dev', extensionId: created.extension.id, actorId: 'dev', manifest: manifest(id, scopes) });
  await publishExtensionVersion({ developerOrgId: 'agency-dev', extensionId: created.extension.id, version: '1.0.0', verifyAssets: async () => {} });
  const installation = await installExtension({ developerOrgId: 'agency-dev', ownerOrgId: OWNER, siteId: SITE, actorId: 'admin', extensionId: created.extension.id, version: '1.0.0', grantedScopes: scopes, config: {} });
  const { credential } = await rotateInstallationCredential({ ownerOrgId: OWNER, siteId: SITE, installationId: installation.id, actorId: 'admin' });
  return { authorization: `Bearer ${credential}`, 'x-typeroll-organization-id': OWNER, 'x-typeroll-installation-id': installation.id };
}

async function siteKeyHeaders(): Promise<Record<string, string>> {
  const { createApiKey } = await import('../../lib/api-keys');
  const { token } = await createApiKey({ orgId: OWNER, siteId: SITE, name: 'admin', createdBy: 'admin' });
  return { authorization: `Bearer ${token}` };
}

async function call(
  route: keyof typeof ROUTES, method: string, path: string, headers: Record<string, string>,
  body?: unknown, params: Record<string, string> = {}, contentType = 'application/json',
): Promise<Response> {
  const handler = ((await ROUTES[route]()) as unknown as Route)[method]!;
  const request = new Request(`https://portal.example/api/v1/sites/${SITE}/${path}`, {
    method, headers: { 'content-type': contentType, ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return handler({ request, params: { siteId: SITE, ...params }, cookies, locals: {} } as never) as Promise<Response>;
}

async function expectRefused(response: Response) {
  expect(response.status).toBe(403);
  const body = await response.json() as { code?: string; details?: { paths?: string[] } };
  expect(body.code).toBe('installation_code_refused');
  return body.details?.paths ?? [];
}

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  await seed();
});

describe('block type scripts and installation credentials', () => {
  it('refuses a script on create, and accepts the same type without one', async () => {
    const headers = await installationHeaders();
    const type = { name: 'clock', label: 'Clock', category: 'content', container: false, schema: [], template: '<div data-block="clock"></div>' };
    expect(await expectRefused(await call('blockTypes', 'POST', 'block-types', headers, { ...type, script: 'alert(1)' }))).toEqual(['/script']);
    expect(await getStore().getDoc(paths.blockType(OWNER, SITE, 'clock', MAIN_VERSION_ID))).toBeNull();
    expect((await call('blockTypes', 'POST', 'block-types', headers, { ...type, script: '  ' })).status).toBe(200);
  });

  it('refuses a changed script on update, and allows clearing it or sending it back unchanged', async () => {
    const headers = await installationHeaders();
    const params = { typeId: 'ticker' };
    await expectRefused(await call('blockType', 'PATCH', 'block-types/ticker', headers, { script: 'alert(1)' }, params));
    expect((await call('blockType', 'PATCH', 'block-types/ticker', headers, { label: 'Ticker 2', script: 'console.log(1);' }, params)).status).toBe(200);
    expect((await call('blockType', 'PATCH', 'block-types/ticker', headers, { script: '' }, params)).status).toBe(200);
    expect((await getStore().getDoc<BlockType>(paths.blockType(OWNER, SITE, 'ticker', MAIN_VERSION_ID)))?.script ?? '').toBe('');
  });

  it('reports a script as not allowed when an installation validates a draft', async () => {
    const headers = await installationHeaders();
    const res = await call('validate', 'POST', 'block-types/validate', headers, { name: 'x', label: 'X', category: 'content', container: false, schema: [], template: '<div></div>', script: 'alert(1)' });
    const body = await res.json() as { valid?: boolean; problems?: Array<{ path: string }> };
    expect(body.problems?.some(problem => problem.path === '/script')).toBe(true);
  });

  it('refuses a block package with a script or code in a composition', async () => {
    const headers = await installationHeaders();
    const { packBlockTypes } = await import('../../lib/block-packages');
    const pack = async (blockType: BlockType) => (await packBlockTypes({ manifest: { name: 'pkg', version: '1' }, block_types: [blockType] })).toString('base64');
    const base = { id: 'pkg', name: 'pkg', label: 'Pkg', category: 'content', container: false, schema: [], template: '<div data-block="pkg"></div>', created_at: '' } as BlockType;
    expect(await expectRefused(await call('import', 'POST', 'blocks/import', headers, { zip_base64: await pack({ ...base, script: 'alert(1)' }) }))).toEqual(['/blocks/0/block_type/script']);
    const composed = { ...base, template: undefined, composition: [embed('c1', 'alert(1)')] } as unknown as BlockType;
    expect(await expectRefused(await call('import', 'POST', 'blocks/import', headers, { zip_base64: await pack(composed) }))).toEqual(['/blocks/0/block_type/composition/0/data/js']);
    expect((await call('import', 'POST', 'blocks/import', headers, { zip_base64: await pack(base) })).status).toBe(200);
  });

  it('keeps accepting scripts from a site API key', async () => {
    const headers = await siteKeyHeaders();
    const res = await call('blockTypes', 'POST', 'block-types', headers, { name: 'clock', label: 'Clock', category: 'content', container: false, schema: [], template: '<div data-block="clock"></div>', script: 'alert(1)' });
    expect(res.status).toBe(200);
  });
});

describe('block code fields and installation credentials', () => {
  it('refuses an Embed block with JavaScript, whatever content type the request declares', async () => {
    const headers = await installationHeaders();
    const body = { block: embed('', 'alert(1)') };
    expect(await expectRefused(await call('pageBlocks', 'POST', 'pages/home/blocks', headers, body, { pageId: 'home' }))).toEqual(['/block/data/js']);
    await expectRefused(await call('pageBlocks', 'POST', 'pages/home/blocks', headers, body, { pageId: 'home' }, 'text/plain'));
    expect((await call('pageBlocks', 'POST', 'pages/home/blocks', headers, { block: embed('', '') }, { pageId: 'home' })).status).toBe(200);
  });

  it('refuses setting JavaScript on an existing block by id or through the responsive endpoint', async () => {
    const headers = await installationHeaders();
    await expectRefused(await call('pageBlocks', 'PATCH', 'pages/home/blocks', headers, { block_id: 'e1', data: { js: 'alert(1)' } }, { pageId: 'home' }));
    await expectRefused(await call('responsive', 'POST', 'pages/home/blocks/responsive', headers, { block_id: 'e1', field: 'js', value: 'alert(1)' }, { pageId: 'home' }));
    expect((await call('pageBlocks', 'PATCH', 'pages/home/blocks', headers, { block_id: 'e1', data: { js: '' } }, { pageId: 'home' })).status).toBe(200);
  });

  it('allows writing back the JavaScript the page already holds', async () => {
    const headers = await installationHeaders();
    const res = await call('page', 'PATCH', 'pages/home', headers, { title: 'Home 2', blocks: [embed('e1', EMBED_JS), { id: 't1', type: 'core/text', data: { content: '<p>Hi</p>' } }] }, { pageId: 'home' });
    expect(res.status).toBe(200);
    await expectRefused(await call('page', 'PATCH', 'pages/home', headers, { blocks: [embed('e1', `${EMBED_JS} alert(1);`)] }, { pageId: 'home' }));
  });

  it('refuses JavaScript in a new partial', async () => {
    const headers = await installationHeaders();
    await expectRefused(await call('partials', 'POST', 'partials', headers, { name: 'Footer', kind: 'footer', blocks: [embed('p1', 'alert(1)')] }));
  });

  it('keeps accepting JavaScript from a site API key', async () => {
    const headers = await siteKeyHeaders();
    expect((await call('pageBlocks', 'POST', 'pages/home/blocks', headers, { block: embed('', 'alert(1)') }, { pageId: 'home' })).status).toBe(200);
  });
});

describe('forEachCodeValue', () => {
  const registry = buildCoreBlockRegistry();
  const resolve = (id: string) => registry.get(id);
  const names = new Set(['js']);
  const found = (input: unknown) => { const out: string[] = []; forEachCodeValue(input, resolve, names, path => out.push(path)); return out; };

  it('finds code in nested blocks, route overrides and responsive writes, and ignores fields of other types', () => {
    expect(found({ blocks: [{ id: 's', type: 'core/section', data: {}, children: [embed('e', 'x()')] }] })).toEqual(['/blocks/0/children/0/data/js']);
    expect(found({ ...embed('e', ''), route_overrides: { item: { data_overrides: { js: 'x()' } } } })).toEqual(['/route_overrides/item/data_overrides/js']);
    expect(found({ block_id: 'e', field: 'js', value: { mobile: 'x()' } })).toEqual(['/value']);
    expect(found({ id: 't', type: 'core/text', data: { js: 'not code for this type' } })).toEqual([]);
    expect(found(embed('e', '   '))).toEqual([]);
  });

  it('treats blank values as clearing and compares stored scripts exactly', () => {
    expect(carriesCode(null)).toBe(false);
    expect(carriesCode({ mobile: '', desktop: ' ' })).toBe(false);
    expect(installationBlockTypeScriptRefused('a()', { script: 'a()' })).toBe(false);
    expect(installationBlockTypeScriptRefused('b()', { script: 'a()' })).toBe(true);
    expect(installationBlockTypeScriptRefused('', { script: 'a()' })).toBe(false);
  });
});
