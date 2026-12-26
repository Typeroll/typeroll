// Script policy across agent surfaces (decided 2026-06-11):
//  - Bearer API keys (v1 REST, and MCP which wraps it) write `script`
//    FREELY — same trust level as scripts_head, which the same token
//    already authorises, and as a person in the portal. The write is
//    audit-logged like every API write and answered without a warning.
//    The ai_scripts_enabled flag has NO effect on bearer paths.
//  - The in-portal chat AI was to write block type `script` and per-block
//    code only when the site has ai_scripts_enabled. gateBlockScript (unit
//    tests here) is that site-setting gate. The assistant now writes through
//    the v1 routes with the person's token and nothing calls the gate for it:
//    see the todo in block-instance-script-gate.test.ts.

import { describe, it, expect, beforeEach } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import type { APIRoute } from 'astro';
import type { BlockType, Site, SiteVersion } from '@typeroll/shared';

const ORG = 'orgone';
const SITE = 'mysite';

async function setup(siteOver: Partial<Site> = {}): Promise<{ token: string }> {
  makeTmpFixtures();
  await resetDatastore();
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(paths.site(ORG, SITE), {
    name: 'My Site', created_at: new Date().toISOString(), ...siteOver,
  } satisfies Partial<Site>);
  await getStore().setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), {
    name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false,
  } satisfies Partial<SiteVersion>);
  const { createApiKey } = await import('../../lib/api-keys');
  const { token } = await createApiKey({ orgId: ORG, siteId: SITE, name: 'test', createdBy: 'admin' });
  return { token };
}

async function callRoute(
  routeImport: Promise<Partial<Record<'GET' | 'POST' | 'PATCH', APIRoute>>>,
  method: 'GET' | 'POST' | 'PATCH',
  url: string,
  params: Record<string, string>,
  init?: { headers?: HeadersInit; body?: unknown },
): Promise<Response> {
  const mod = await routeImport;
  const handler = mod[method];
  if (!handler) throw new Error(`No ${method} handler`);
  const body = init?.body != null ? JSON.stringify(init.body) : undefined;
  const req = new Request(url, {
    method,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
    body,
  });
  return handler({ request: req, params, cookies: { get: () => undefined } as any, locals: {} as any } as any) as Promise<Response>;
}
function bearer(token: string): HeadersInit { return { authorization: `Bearer ${token}` }; }

const CREATE_BODY = {
  name: 'fancy_widget',
  label: 'Fancy widget',
  template: '<div data-block="fancy_widget">{{text}}</div>',
  schema: [{ name: 'text', type: 'text', label: 'Text' }],
  script: 'console.log("hi")',
};

describe('BlockType script via bearer key — accepted like any write', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('POST persists script without a warning (no site flag needed)', async () => {
    const { token } = await setup(); // ai_scripts_enabled NOT set
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/block-types/index'),
      'POST',
      `http://localhost/api/v1/sites/${SITE}/block-types`,
      { siteId: SITE },
      { headers: bearer(token), body: CREATE_BODY },
    );
    expect(res.status).toBe(200);
    const body = await res.json() as { block_type: { script?: string }; warnings: unknown[] };
    expect(body.block_type.script).toBe('console.log("hi")');
    expect(body.warnings).toEqual([]);

    const { getStore } = await import('../../lib/datastore');
    const stored = await getStore().getDoc<BlockType>(
      `${paths.blockTypes(ORG, SITE, MAIN_VERSION_ID)}/fancy_widget`,
    );
    expect(stored?.script).toBe('console.log("hi")');
  });

  it('PATCH persists script; ai_scripts_enabled=false has no effect', async () => {
    const { token } = await setup({ ai_scripts_enabled: false } as Partial<Site>);
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(`${paths.blockTypes(ORG, SITE, MAIN_VERSION_ID)}/fancy_widget`, {
      name: 'fancy_widget', label: 'Old', schema: [], template: '<div></div>', origin: 'ai', created_at: new Date().toISOString(),
    });
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/block-types/[typeId]'),
      'PATCH',
      `http://localhost/api/v1/sites/${SITE}/block-types/fancy_widget`,
      { siteId: SITE, typeId: 'fancy_widget' },
      { headers: bearer(token), body: { label: 'New', script: 'console.log("upd")' } },
    );
    const body = await res.json() as { block_type: { label: string; script?: string }; warnings: unknown[] };
    expect(body.block_type.label).toBe('New');
    expect(body.block_type.script).toBe('console.log("upd")');
    expect(body.warnings).toEqual([]);
  });

  it('script-free writes carry no warning either', async () => {
    const { token } = await setup();
    const { script: _omit, ...noScript } = CREATE_BODY;
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/block-types/index'),
      'POST',
      `http://localhost/api/v1/sites/${SITE}/block-types`,
      { siteId: SITE },
      { headers: bearer(token), body: noScript },
    );
    const body = await res.json() as { warnings: unknown[] };
    expect(body.warnings).toEqual([]);
  });
});

describe('Block instance code via bearer key — accepted like any write', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('core/embed js is stored and the response carries no warning', async () => {
    const { token } = await setup({ ai_scripts_enabled: false } as Partial<Site>);
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(`${paths.pages(ORG, SITE, MAIN_VERSION_ID)}/home`, {
      title: 'Home', slug: 'home', status: 'published', content_mode: 'blocks', blocks: [], html_content: '',
    });
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/pages/[pageId]/blocks/index'),
      'POST',
      `http://localhost/api/v1/sites/${SITE}/pages/home/blocks`,
      { siteId: SITE, pageId: 'home' },
      { headers: bearer(token), body: { block: { type: 'core/embed', data: { html: '<div></div>', js: 'el.dataset.on = "1";' } } } },
    );
    expect(res.status).toBe(200);
    const body = await res.json() as { added_id: string; blocks: Array<{ id: string; data: Record<string, unknown> }>; warnings?: Array<{ code: string }> };
    // No script warning; only that the block is in the unsaved draft.
    expect(body.warnings?.map(warning => warning.code)).toEqual(['working_copy_unsaved']);
    expect(body.blocks.find((b) => b.id === body.added_id)?.data.js).toBe('el.dataset.on = "1";');
  });
});

describe('gateBlockScript unit (chat-only gate)', () => {
  it('no script in payload → no warnings, payload untouched', async () => {
    const { gateBlockScript } = await import('../../lib/block-script-gate');
    const payload: { script?: string; template?: string } = { template: '<div/>' };
    expect(gateBlockScript(payload, {})).toEqual([]);
    expect(payload.template).toBe('<div/>');
  });

  it('strips script when the site has not opted in', async () => {
    const { gateBlockScript } = await import('../../lib/block-script-gate');
    const payload = { script: 'x' };
    const warnings = gateBlockScript(payload, {});
    expect(warnings.length).toBe(1);
    expect(payload.script).toBeUndefined();
  });

  it('truthy-but-not-true flag values do NOT enable', async () => {
    const { gateBlockScript } = await import('../../lib/block-script-gate');
    const payload = { script: 'x' };
    const warnings = gateBlockScript(payload, { ai_scripts_enabled: 'yes' } as any);
    expect(warnings.length).toBe(1);
    expect(payload.script).toBeUndefined();
  });
});
