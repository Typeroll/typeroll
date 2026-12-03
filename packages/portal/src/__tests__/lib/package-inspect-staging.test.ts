// Inspecting a package writes nothing to the site, so read permission is
// enough, but only a caller who may write stages the uploaded file in the
// organization's private storage (as import does). A read-only member's or
// key's package is held in memory, at most the 16 MB data_base64 limit.
// Offline: private storage and the package download are stubs.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAIN_VERSION_ID, type SharePermission } from '@typeroll/shared';

const ORG = 'orgone';
const SITE = 'mysite';
const MB = 1024 * 1024;
const staged = vi.hoisted(() => ({ starts: 0 }));

vi.mock('../../lib/packages/package-storage', async () => {
  const actual = await vi.importActual<typeof import('../../lib/packages/package-storage')>('../../lib/packages/package-storage');
  return {
    ...actual,
    startPackageUpload: vi.fn(async () => {
      staged.starts++;
      const { memoryStaging } = await vi.importActual<typeof import('../../lib/packages/package-requests')>('../../lib/packages/package-requests');
      return memoryStaging()({ maxBytes: 200 * MB, tooLarge: () => new Error('too large') });
    }),
  };
});

function mockSessionAccess(permission: SharePermission): void {
  vi.doMock('../../lib/access', async () => {
    const actual = await vi.importActual<typeof import('../../lib/access')>('../../lib/access');
    return {
      ...actual,
      requireSiteAccess: vi.fn(async () => ({
        ok: true as const,
        value: {
          session: { orgId: ORG, userId: 'u1', email: 't@example.com' },
          site: { id: SITE, name: 'My Site', hosting_adapter: 'cloudflare', status: 'live', created_at: '' },
          versionId: MAIN_VERSION_ID, owner_org_id: ORG, permission,
        },
      })),
    };
  });
}

function mockApiKey(permission: SharePermission, download: Uint8Array): void {
  vi.doMock('../../lib/api-auth', async () => {
    const actual = await vi.importActual<typeof import('../../lib/api-auth')>('../../lib/api-auth');
    return {
      ...actual,
      requireApiKey: vi.fn(async (request: Request) => ({
        ok: true as const,
        value: { orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID, permission, request, keyPrefix: 'tr_test', extensionIdentity: undefined },
      })),
    };
  });
  vi.doMock('../../lib/net/safe-fetch', async () => {
    const actual = await vi.importActual<typeof import('../../lib/net/safe-fetch')>('../../lib/net/safe-fetch');
    return { ...actual, createSafeFetch: () => async () => new Response(download as BodyInit) };
  });
}

function multipart(file: Uint8Array): Request {
  const head = new TextEncoder().encode('--x\r\nContent-Disposition: form-data; name="file"; filename="p.typeroll"\r\n\r\n');
  const tail = new TextEncoder().encode('\r\n--x--\r\n');
  const body = new Uint8Array(head.byteLength + file.byteLength + tail.byteLength);
  body.set(head, 0); body.set(file, head.byteLength); body.set(tail, head.byteLength + file.byteLength);
  return new Request(`https://portal.example/api/sites/${SITE}/packages/inspect`, { method: 'POST', body, headers: { 'content-type': 'multipart/form-data; boundary=x' } });
}

async function inspectSession(permission: SharePermission, file: Uint8Array): Promise<Response> {
  vi.resetModules();
  mockSessionAccess(permission);
  const mod = await import('../../pages/api/sites/[siteId]/packages/inspect');
  return mod.POST({ request: multipart(file), cookies: { get: () => undefined }, params: { siteId: SITE }, locals: {} } as never) as Promise<Response>;
}

async function inspectV1(permission: SharePermission, download: Uint8Array): Promise<Response> {
  vi.resetModules();
  mockApiKey(permission, download);
  const mod = await import('../../pages/api/v1/sites/[siteId]/packages/inspect');
  const request = new Request(`https://portal.example/api/v1/sites/${SITE}/packages/inspect`, {
    method: 'POST', body: JSON.stringify({ source_url: 'https://packages.example/p.typeroll' }), headers: { 'content-type': 'application/json' },
  });
  return mod.POST({ request, params: { siteId: SITE } } as never) as Promise<Response>;
}

// Not a zip: the inspection refuses it, after the file was received.
const notAPackage = new Uint8Array(1024).fill(7);

describe('package inspect staging', () => {
  beforeEach(() => { staged.starts = 0; });
  afterEach(() => { vi.doUnmock('../../lib/access'); vi.doUnmock('../../lib/api-auth'); vi.doUnmock('../../lib/net/safe-fetch'); });

  it('does not stage a read-only member\'s upload in private storage', async () => {
    const response = await inspectSession('read', notAPackage);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect((await response.json()).code).not.toBe('package_too_large');
    expect(staged.starts).toBe(0);
  });

  it('stages an upload in private storage for a member who may write, as import does', async () => {
    await inspectSession('write', notAPackage);
    expect(staged.starts).toBe(1);
  });

  it('refuses a read-only member\'s upload over 16 MB without staging it', async () => {
    const response = await inspectSession('read', new Uint8Array(17 * MB));
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ code: 'package_too_large', error: expect.stringContaining('write permission') });
    expect(staged.starts).toBe(0);
  });

  it('does not stage a source_url download for a read-only API key', async () => {
    const response = await inspectV1('read', notAPackage);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(staged.starts).toBe(0);
    await inspectV1('write', notAPackage);
    expect(staged.starts).toBe(1);
  });
});
