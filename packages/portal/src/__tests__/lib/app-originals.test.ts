// Originals an app keeps in the Organization's own storage (lib/app-originals).
// Storage is a multipart-capable stand-in served through fetch: nothing here
// reaches a network, and no file byte passes through the portal's own code.

import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { MAIN_VERSION_ID, paths, siteTransferPaths, type ExtensionManifest, type ExtensionScope } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { createApiKey } from '../../lib/api-keys';
import { extensionScopeForApiRequest } from '../../lib/api-auth';
import { createExtension, installExtension, publishExtensionVersion, saveExtensionVersion } from '../../lib/extensions/registry';
import { rotateInstallationCredential } from '../../lib/extensions/auth';
import { connectionPath, sealCredentials } from '../../lib/publishing/connections';
import {
  ORIGINAL_LIMITS, ORIGINAL_MAX_BYTES, ORIGINAL_PART_BYTES, ORIGINAL_PART_URL_SECONDS, ORIGINAL_UPLOAD_HOURS, appOriginalsPath, originalPartBytes, startAppOriginal,
  type AppOriginal,
} from '../../lib/app-originals/service';
import { ORIGINALS_BODY_BYTES } from '../../lib/app-originals/api';

const DEV_ORG = 'developer';
const ORG = 'customer';
const SITE = 'site-one';
const ACCOUNT = 'a'.repeat(32);
const BUCKET = 'customer-private';
const BASE = `/api/v1/sites/${SITE}/app-originals`;

// ── Storage ──────────────────────────────────────────────────────────────────

interface FakeUpload { key: string; parts: Map<number, { size: number; etag: string }> }
const storage = {
  uploads: new Map<string, FakeUpload>(),
  objects: new Map<string, { size: number; type: string | null }>(),
  requests: [] as Array<{ method: string; url: URL }>,
  /** Answer the next CompleteMultipartUpload with this instead. */
  completeWith: null as null | ((upload: FakeUpload) => Response),
};
const xml = (body: string, status = 200) => new Response(`<?xml version="1.0" encoding="UTF-8"?>${body}`, { status, headers: { 'content-type': 'application/xml' } });
const s3Error = (code: string, status: number) => xml(`<Error><Code>${code}</Code><Message>${code}</Message></Error>`, status);

async function storageAnswer(request: Request): Promise<Response> {
  const url = new URL(request.url);
  storage.requests.push({ method: request.method, url });
  expect(url.hostname).toBe(`${ACCOUNT}.r2.cloudflarestorage.com`);
  const [, bucket, ...rest] = url.pathname.split('/');
  expect(bucket).toBe(BUCKET);
  const key = decodeURIComponent(rest.join('/'));
  const uploadId = url.searchParams.get('uploadId');
  if (request.method === 'POST' && url.searchParams.has('uploads')) {
    const id = `upload-${storage.uploads.size + 1}`;
    storage.uploads.set(id, { key, parts: new Map() });
    return xml(`<InitiateMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${key}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
  }
  if (request.method === 'PUT' && uploadId) {
    const upload = storage.uploads.get(uploadId);
    if (!upload || upload.key !== key) return s3Error('NoSuchUpload', 404);
    // A presigned part address: the signature binds the part's length.
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;host');
    expect(url.searchParams.get('x-id')).toBe('UploadPart');
    const bytes = new Uint8Array(await request.arrayBuffer());
    const etag = `"${crypto.createHash('md5').update(bytes).digest('hex')}"`;
    upload.parts.set(Number(url.searchParams.get('partNumber')), { size: bytes.byteLength, etag });
    return new Response(null, { status: 200, headers: { etag } });
  }
  if (request.method === 'POST' && uploadId) {
    const upload = storage.uploads.get(uploadId);
    if (!upload || upload.key !== key) return s3Error('NoSuchUpload', 404);
    if (storage.completeWith) { const answer = storage.completeWith(upload); storage.completeWith = null; return answer; }
    const listed = [...(await request.text()).matchAll(/<PartNumber>(\d+)<\/PartNumber><ETag>([^<]*)<\/ETag>/g)].map(match => ({ number: Number(match[1]), etag: match[2]!.replace(/&quot;/g, '"') }));
    if (listed.some(part => upload.parts.get(part.number)?.etag !== part.etag)) return s3Error('InvalidPart', 400);
    storage.objects.set(key, { size: listed.reduce((sum, part) => sum + upload.parts.get(part.number)!.size, 0), type: null });
    storage.uploads.delete(uploadId);
    return xml(`<CompleteMultipartUploadResult><Key>${key}</Key><ETag>&quot;joined-${listed.length}&quot;</ETag></CompleteMultipartUploadResult>`);
  }
  if (request.method === 'DELETE' && uploadId) return storage.uploads.delete(uploadId) ? new Response(null, { status: 204 }) : s3Error('NoSuchUpload', 404);
  if (request.method === 'HEAD') {
    const object = storage.objects.get(key);
    return object ? new Response(null, { status: 200, headers: { 'content-length': String(object.size), etag: '"stored"' } }) : new Response(null, { status: 404 });
  }
  if (request.method === 'DELETE') { storage.objects.delete(key); return new Response(null, { status: 204 }); }
  return s3Error('MethodNotAllowed', 405);
}

// ── Callers ──────────────────────────────────────────────────────────────────

const SCRIPT_SCOPES: ExtensionScope[] = ['originals:write'];
function manifest(id: string, scopes: ExtensionScope[]): ExtensionManifest {
  return {
    schema_version: 3, id, name: id, version: '1.0.0', runtime_compatibility: '>=0.38.0 <1.0.0', distribution: 'private',
    developer: { name: 'Vendor AB', support_url: 'https://vendor.example/support', privacy_url: 'https://vendor.example/privacy' },
    permissions: scopes.map(scope => ({ scope, reason: `Needs ${scope}.` })),
    api: { base_url: 'https://93.184.216.34/typeroll', authentication: 'signed_installation', routes: [{ path: '/leads', methods: ['POST'] }] },
  };
}

/** Install an app on the site and return the headers its installation credential sends. */
async function installed(id: string, scopes: ExtensionScope[] = SCRIPT_SCOPES, siteId = SITE) {
  const created = await createExtension({ developerOrgId: DEV_ORG, actorId: 'developer-user', id, name: id,
    trustedOrigins: ['https://vendor.example', 'https://93.184.216.34'], allowedSiteIds: [`${ORG}/${siteId}`] });
  await saveExtensionVersion({ developerOrgId: DEV_ORG, extensionId: created.extension.id, actorId: 'developer-user', manifest: manifest(id, scopes) });
  await publishExtensionVersion({ developerOrgId: DEV_ORG, extensionId: created.extension.id, version: '1.0.0', verifyAssets: async () => {} });
  const installation = await installExtension({ developerOrgId: DEV_ORG, ownerOrgId: ORG, siteId, actorId: 'customer-admin', extensionId: created.extension.id, version: '1.0.0', grantedScopes: scopes, config: {} });
  const { credential } = await rotateInstallationCredential({ ownerOrgId: ORG, siteId, installationId: installation.id, actorId: 'admin' });
  return { id: installation.id, headers: { Authorization: `Bearer ${credential}`, 'X-Typeroll-Organization-Id': ORG, 'X-Typeroll-Installation-Id': installation.id, 'Content-Type': 'application/json' } };
}

async function adminKey(siteId: string | null = SITE, orgId = ORG) {
  const { token } = await createApiKey({ orgId, siteId, name: 'admin', createdBy: 'test' } as Parameters<typeof createApiKey>[0]);
  return { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
}

const routes = {
  index: () => import('../../pages/api/v1/sites/[siteId]/app-originals/index'),
  one: () => import('../../pages/api/v1/sites/[siteId]/app-originals/[originalId]'),
  parts: () => import('../../pages/api/v1/sites/[siteId]/app-originals/[originalId]/parts'),
  complete: () => import('../../pages/api/v1/sites/[siteId]/app-originals/[originalId]/complete'),
  content: () => import('../../pages/api/v1/sites/[siteId]/app-originals/[originalId]/content'),
};

async function call(route: keyof typeof routes, method: string, path: string, headers: Record<string, string>, body?: unknown, siteId = SITE): Promise<{ status: number; json: any; response: Response }> {
  const handler = ((await routes[route]()) as Record<string, unknown>)[method] as APIRoute;
  const originalId = /app-originals\/([^/?]+)/.exec(path)?.[1];
  const response = await handler({
    request: new Request(`https://portal.example${path}`, { method, headers, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) }),
    params: { siteId, ...(originalId ? { originalId } : {}) }, cookies: { get: () => undefined }, locals: {},
  } as never) as Response;
  return { status: response.status, json: await response.clone().json().catch(() => null), response };
}

const start = (headers: Record<string, string>, body: Record<string, unknown>) => call('index', 'POST', BASE, headers, body);

/** Send every part of `bytes` to its presigned address and complete the upload. */
async function upload(headers: Record<string, string>, bytes: Uint8Array, body: Record<string, unknown> = {}) {
  const started = await start(headers, { filename: 'clip.mov', content_type: 'video/quicktime', size: bytes.byteLength, ...body });
  expect(started.status, JSON.stringify(started.json)).toBe(201);
  const { original } = started.json, { part_size: partSize, part_count: partCount } = original.upload;
  const granted = await call('parts', 'POST', `${BASE}/${original.id}/parts`, headers, { part_numbers: Array.from({ length: partCount }, (_, index) => index + 1) });
  expect(granted.status, JSON.stringify(granted.json)).toBe(200);
  const sent: Array<{ part_number: number; etag: string }> = [];
  for (const part of granted.json.parts) {
    const slice = bytes.subarray((part.part_number - 1) * partSize, (part.part_number - 1) * partSize + part.size);
    const put = await fetch(part.upload_url, { method: 'PUT', body: slice as BodyInit });
    expect(put.status).toBe(200);
    sent.push({ part_number: part.part_number, etag: put.headers.get('etag')! });
  }
  const completed = await call('complete', 'POST', `${BASE}/${original.id}/complete`, headers, { parts: sent });
  return { started, completed, sent, id: original.id as string };
}

const records = () => getStore().listDocs<AppOriginal>(appOriginalsPath(ORG, SITE));

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'integration-secret-key-longer-than-thirty-two-characters');
  vi.stubEnv('PORTAL_PUBLIC_URL', 'https://admin.customer.example');
  vi.stubEnv('FORMS_HMAC_SECRET', 'forms-secret-key-longer-than-thirty-two-characters');
  delete process.env.EXTENSION_SIGNING_PRIVATE_JWK;
  delete process.env.EXTENSION_SIGNING_PREVIOUS_PUBLIC_JWKS;
  storage.uploads.clear(); storage.objects.clear(); storage.requests.length = 0; storage.completeWith = null;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => storageAnswer(new Request(input, init))));
  const store = getStore();
  await store.setDoc(paths.site(ORG, SITE), { name: SITE, hosting_adapter: 'cloudflare', media_id: 'abcdefghij', created_at: new Date().toISOString() });
  await store.setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false });
  await store.setDoc(connectionPath(ORG, 'cloudflare'), {
    revision: 'connected', status: 'connected', media_ready: true,
    cloudflare: { account_id: ACCOUNT, bucket: BUCKET, public_bucket: 'customer-public' },
    encrypted_credentials: sealCredentials(ORG, 'cloudflare', { access_key_id: 'synthetic-customer-key', secret_access_key: 'synthetic-customer-secret' }),
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); });

describe('storing an original', () => {
  it('goes to the Organization\'s bucket in parts and is readable once complete', async () => {
    const app = await installed('se.vendor.video');
    const bytes = crypto.randomBytes(1500);
    const { started, completed, id } = await upload(app.headers, bytes, { sha256: 'AB'.repeat(32), reference: 'upload:1' });

    expect(started.json).toMatchObject({ existing: false, parts_url: `${BASE}/${id}/parts`, complete_url: `${BASE}/${id}/complete`,
      original: { id, installation_id: app.id, filename: 'clip.mov', content_type: 'video/quicktime', size_bytes: 1500, state: 'uploading', reference: 'upload:1', declared_sha256: 'ab'.repeat(32),
        upload: { part_size: ORIGINAL_PART_BYTES, part_count: 1 } } });
    // What the caller is told never names where the file is.
    expect(JSON.stringify(started.json)).not.toMatch(/customer-private|private\/media|upload-1|account_id/);

    expect(completed.status, JSON.stringify(completed.json)).toBe(200);
    expect(completed.json.original).toMatchObject({ id, state: 'ready', size_bytes: 1500, etag: '"joined-1"' });
    expect(completed.json.original.upload).toBeUndefined();
    const [record] = await records();
    expect(record).toMatchObject({ state: 'ready', upload: null, storage: { provider: 'organization_r2', account_id: ACCOUNT, bucket: BUCKET } });
    expect(record!.storage.key).toBe(`private/media/abcdefghij/app-originals/${app.id}/${id}/clip.mov`);
    expect(storage.objects.get(record!.storage.key)).toMatchObject({ size: 1500 });
    // The upload was opened private, with the declared type.
    const opened = storage.requests.find(request => request.method === 'POST' && request.url.searchParams.has('uploads'))!;
    expect(opened.url.pathname).toBe(`/${BUCKET}/${record!.storage.key}`);

    const read = await call('content', 'GET', `${BASE}/${id}/content`, app.headers);
    expect(read.status).toBe(200);
    expect(read.response.headers.get('cache-control')).toBe('no-store');
    const url = new URL(read.json.read_url);
    expect(read.json.expires_in).toBe(300);
    expect(url.pathname).toBe(`/${BUCKET}/${record!.storage.key}`);
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(url.searchParams.get('response-content-disposition')).toBe('attachment; filename="clip.mov"');
    expect(url.searchParams.get('response-content-type')).toBe('video/quicktime');
    expect((await call('content', 'GET', `${BASE}/${id}/content?expires_in=3600`, app.headers)).json.expires_in).toBe(3600);
    for (const asked of ['0', '3601', 'soon', '1.5']) expect((await call('content', 'GET', `${BASE}/${id}/content?expires_in=${asked}`, app.headers)).json, asked).toMatchObject({ code: 'original_expiry_invalid' });

    // Completing again answers with the same original and asks storage nothing more.
    const before = storage.requests.length;
    expect((await call('complete', 'POST', `${BASE}/${id}/complete`, app.headers, { parts: [] })).json.original).toMatchObject({ id, state: 'ready' });
    expect(storage.requests.length).toBe(before);
  });

  it('signs each part for exactly its own length', async () => {
    const app = await installed('se.vendor.video');
    const size = ORIGINAL_PART_BYTES * 2 + 5;
    const started = await start(app.headers, { filename: 'long.mkv', content_type: 'video/x-matroska', size });
    expect(started.json.original.upload).toMatchObject({ part_size: ORIGINAL_PART_BYTES, part_count: 3 });
    const id = started.json.original.id;
    const granted = await call('parts', 'POST', `${BASE}/${id}/parts`, app.headers, { part_numbers: [3, 1] });
    expect(granted.json).toMatchObject({ method: 'PUT', expires_in: ORIGINAL_PART_URL_SECONDS });
    expect(granted.json.parts.map((part: { part_number: number; size: number }) => [part.part_number, part.size])).toEqual([[3, 5], [1, ORIGINAL_PART_BYTES]]);
    for (const part of granted.json.parts) {
      const url = new URL(part.upload_url);
      expect(url.searchParams.get('partNumber')).toBe(String(part.part_number));
      expect(url.searchParams.get('uploadId')).toBe('upload-1');
      expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;host');
    }
    expect(originalPartBytes({ size_bytes: ORIGINAL_PART_BYTES, upload: { id: 'u', part_size: ORIGINAL_PART_BYTES, part_count: 1, expires_at: '' } }, 1)).toBe(ORIGINAL_PART_BYTES);

    for (const numbers of [[], [0], [4], [1, 1], [1.5], ['1'], 'all', Array.from({ length: 101 }, (_, index) => index + 1)]) {
      const refused = await call('parts', 'POST', `${BASE}/${id}/parts`, app.headers, { part_numbers: numbers });
      expect(refused.status, JSON.stringify(numbers)).toBe(400);
      expect(refused.json.code).toBe('original_parts_invalid');
    }
  });

  it('takes the largest original and nothing larger, and only what an original may be', async () => {
    const app = await installed('se.vendor.video');
    const largest = await start(app.headers, { filename: 'feature.mp4', content_type: 'video/mp4', size: ORIGINAL_MAX_BYTES });
    expect(largest.status).toBe(201);
    expect(largest.json.original.upload.part_count).toBe(80);
    expect(await start(app.headers, { filename: 'feature.mp4', content_type: 'video/mp4', size: ORIGINAL_MAX_BYTES + 1 })).toMatchObject({ status: 413, json: { code: 'original_too_large' } });
    for (const size of [undefined, 0, -1, 1.5, '12', Number.MAX_SAFE_INTEGER + 2]) {
      expect((await start(app.headers, { filename: 'a.mp4', content_type: 'video/mp4', size })).status, String(size)).toBeGreaterThanOrEqual(400);
    }
    for (const type of ['video/quicktime', 'video/x-matroska', 'video/3gpp', 'video/x-m4v', 'video/webm', 'image/tiff', 'image/heic', 'audio/wav', 'application/pdf', 'Video/MP4; codecs=avc1']) {
      expect((await start(app.headers, { filename: 'a.bin', content_type: type, size: 10 })).status, type).toBe(201);
    }
    for (const type of ['image/svg+xml', 'text/html', 'application/zip', 'application/octet-stream', 'application/javascript', '', undefined, 'video/', 'video/mp4/../x']) {
      expect(await start(app.headers, { filename: 'a.bin', content_type: type, size: 10 }), String(type)).toMatchObject({ status: 415, json: { code: 'original_type_unsupported' } });
    }
    expect(await start(app.headers, { content_type: 'video/mp4', size: 10 })).toMatchObject({ status: 400, json: { code: 'original_filename_required' } });
    expect(await start(app.headers, { filename: 'a.mp4', content_type: 'video/mp4', size: 10, sha256: 'abc' })).toMatchObject({ status: 400, json: { code: 'original_sha256_invalid' } });
    expect(await start(app.headers, { filename: 'a.mp4', content_type: 'video/mp4', size: 10, reference: 'has space' })).toMatchObject({ status: 400, json: { code: 'original_reference_invalid' } });
    // A path in the name never reaches the key.
    const named = await start(app.headers, { filename: '../../etc/pass wd.mp4', content_type: 'video/mp4', size: 10 });
    expect(named.json.original.filename).toBe('pass wd.mp4');
    expect((await records()).find(record => record.id === named.json.original.id)!.storage.key).toMatch(/\/pass_wd\.mp4$/);
  });

  it('answers a repeated start with the original the reference already names', async () => {
    const app = await installed('se.vendor.video');
    const first = await start(app.headers, { filename: 'a.mp4', content_type: 'video/mp4', size: 10, reference: 'job-7' });
    const again = await start(app.headers, { filename: 'a.mp4', content_type: 'video/mp4', size: 10, reference: 'job-7' });
    expect(again).toMatchObject({ status: 200, json: { existing: true, original: { id: first.json.original.id } } });
    expect(storage.uploads.size).toBe(1);
    expect(await start(app.headers, { filename: 'a.mp4', content_type: 'video/mp4', size: 11, reference: 'job-7' })).toMatchObject({ status: 409, json: { code: 'original_reference_conflict' } });
    // Another installation's reference is its own.
    const other = await installed('se.vendor.other');
    expect((await start(other.headers, { filename: 'a.mp4', content_type: 'video/mp4', size: 10, reference: 'job-7' })).json).toMatchObject({ existing: false });
  });

  it('is refused without storage of the Organization\'s own, and stores nothing in platform storage', async () => {
    const app = await installed('se.vendor.video');
    vi.stubEnv('R2_ACCOUNT_ID', 'b'.repeat(32)); vi.stubEnv('R2_PRIVATE_BUCKET', 'private-drafts'); vi.stubEnv('R2_BUCKET', 'platform'); vi.stubEnv('R2_ACCESS_KEY_ID', 'k'); vi.stubEnv('R2_SECRET_ACCESS_KEY', 's');
    for (const connection of [{ status: 'disconnected', revision: 'none' }, { status: 'connected', revision: 'half', media_ready: false, cloudflare: { account_id: ACCOUNT, bucket: BUCKET, public_bucket: 'customer-public' }, encrypted_credentials: sealCredentials(ORG, 'cloudflare', { access_key_id: 'k', secret_access_key: 's' }) }]) {
      await getStore().setDoc(connectionPath(ORG, 'cloudflare'), connection);
      expect(await start(app.headers, { filename: 'a.mp4', content_type: 'video/mp4', size: 10 })).toMatchObject({ status: 409, json: { code: 'organization_storage_required' } });
    }
    expect(storage.requests).toHaveLength(0);
    expect(await records()).toHaveLength(0);
  });

  it('removes a file that is not the declared size', async () => {
    const app = await installed('se.vendor.video');
    const started = await start(app.headers, { filename: 'a.mp4', content_type: 'video/mp4', size: 100 });
    const id = started.json.original.id;
    // Storage joined something else than was declared (it cannot, with signed lengths; the check does not rely on that).
    storage.completeWith = upload => { storage.objects.set(upload.key, { size: 90, type: null }); return xml('<CompleteMultipartUploadResult><ETag>&quot;x&quot;</ETag></CompleteMultipartUploadResult>'); };
    const completed = await call('complete', 'POST', `${BASE}/${id}/complete`, app.headers, { parts: [{ part_number: 1, etag: '"abc"' }] });
    expect(completed).toMatchObject({ status: 422, json: { code: 'original_integrity_failed' } });
    expect(storage.objects.size).toBe(0);
    expect(await records()).toHaveLength(0);
  });

  it('says which parts storage did not accept, and stays open for them', async () => {
    const app = await installed('se.vendor.video');
    const started = await start(app.headers, { filename: 'a.mp4', content_type: 'video/mp4', size: 100 });
    const id = started.json.original.id;
    for (const parts of [undefined, [], [{ part_number: 2, etag: '"a"' }], [{ part_number: 1 }], [{ part_number: 1, etag: '<x>' }], [{ part_number: 1, etag: '"a"' }, { part_number: 1, etag: '"a"' }]]) {
      expect(await call('complete', 'POST', `${BASE}/${id}/complete`, app.headers, { parts }), JSON.stringify(parts)).toMatchObject({ status: 400, json: { code: 'original_parts_invalid' } });
    }
    expect(await call('complete', 'POST', `${BASE}/${id}/complete`, app.headers, { parts: [{ part_number: 1, etag: '"never-sent"' }] })).toMatchObject({ status: 422, json: { code: 'original_parts_rejected', details: { reason: 'InvalidPart' } } });
    expect((await records())[0]).toMatchObject({ state: 'uploading' });
    expect(await call('content', 'GET', `${BASE}/${id}/content`, app.headers)).toMatchObject({ status: 409, json: { code: 'original_not_ready' } });
    // A storage failure that says nothing about the parts is not blamed on them.
    storage.completeWith = () => xml('<Error><Code>InternalError</Code><Message>We encountered an internal error</Message></Error>');
    expect((await call('complete', 'POST', `${BASE}/${id}/complete`, app.headers, { parts: [{ part_number: 1, etag: '"a"' }] })).status).toBeGreaterThanOrEqual(500);
  });

  it('finds the file when an earlier completion joined it and its answer was lost', async () => {
    const app = await installed('se.vendor.video');
    const started = await start(app.headers, { filename: 'a.mp4', content_type: 'video/mp4', size: 4 });
    const id = started.json.original.id, [record] = await records();
    storage.uploads.clear();
    storage.objects.set(record!.storage.key, { size: 4, type: null });
    expect(await call('complete', 'POST', `${BASE}/${id}/complete`, app.headers, { parts: [{ part_number: 1, etag: '"a"' }] })).toMatchObject({ status: 200, json: { original: { state: 'ready', etag: '"stored"' } } });
    // Neither the upload nor a file: nothing to complete.
    const gone = await start(app.headers, { filename: 'b.mp4', content_type: 'video/mp4', size: 4 });
    storage.uploads.clear();
    expect(await call('complete', 'POST', `${BASE}/${gone.json.original.id}/complete`, app.headers, { parts: [{ part_number: 1, etag: '"a"' }] })).toMatchObject({ status: 410, json: { code: 'original_upload_expired' } });
  });

  it('bounds the request body', async () => {
    const app = await installed('se.vendor.video');
    const large = JSON.stringify({ filename: 'a.mp4', content_type: 'video/mp4', size: 10, padding: 'x'.repeat(ORIGINALS_BODY_BYTES) });
    expect(await call('index', 'POST', BASE, app.headers, large)).toMatchObject({ status: 413, json: { code: 'request_too_large' } });
    expect(await call('index', 'POST', BASE, app.headers, '{not json')).toMatchObject({ status: 400, json: { code: 'invalid_json' } });
    expect(await call('index', 'POST', BASE, app.headers, '[1]')).toMatchObject({ status: 400, json: { code: 'invalid_json' } });
    expect(await records()).toHaveLength(0);
  });
});

describe('who reaches an original', () => {
  it('is the installation that stored it, and a site administrator of the owning Organization', async () => {
    const app = await installed('se.vendor.video'), other = await installed('se.vendor.other');
    const mine = await upload(app.headers, crypto.randomBytes(10), { reference: 'mine' });
    const theirs = await upload(other.headers, crypto.randomBytes(20));

    const listed = await call('index', 'GET', BASE, app.headers);
    expect(listed.json.originals.map((original: { id: string }) => original.id)).toEqual([mine.id]);
    expect(listed.json.usage).toEqual({ files: 1, bytes: 10, limit_files: ORIGINAL_LIMITS.installation.files, limit_bytes: ORIGINAL_LIMITS.installation.bytes });
    // Asking for another installation's by name changes nothing.
    expect((await call('index', 'GET', `${BASE}?installation_id=${other.id}`, app.headers)).json.originals.map((original: { id: string }) => original.id)).toEqual([mine.id]);
    expect((await call('index', 'GET', `${BASE}?reference=mine`, app.headers)).json.originals).toHaveLength(1);
    expect((await call('index', 'GET', `${BASE}?reference=none`, app.headers)).json.originals).toHaveLength(0);

    // Another installation's original reads as one that does not exist, on every route.
    for (const [route, method, path, body] of [['one', 'GET', `${BASE}/${theirs.id}`], ['one', 'DELETE', `${BASE}/${theirs.id}`], ['content', 'GET', `${BASE}/${theirs.id}/content`],
      ['parts', 'POST', `${BASE}/${theirs.id}/parts`, { part_numbers: [1] }], ['complete', 'POST', `${BASE}/${theirs.id}/complete`, { parts: [] }]] as const) {
      expect(await call(route, method, path, app.headers, body), `${method} ${path}`).toMatchObject({ status: 404, json: { code: 'original_not_found' } });
    }
    expect((await call('one', 'GET', `${BASE}/not-an-id`, app.headers)).status).toBe(404);
    expect(storage.objects.size).toBe(2);

    const admin = await adminKey();
    const all = await call('index', 'GET', BASE, admin);
    expect(all.json.originals.map((original: { id: string }) => original.id).sort()).toEqual([mine.id, theirs.id].sort());
    expect(all.json.usage).toMatchObject({ files: 2, bytes: 30, limit_files: ORIGINAL_LIMITS.site.files });
    expect((await call('index', 'GET', `${BASE}?installation_id=${other.id}`, admin)).json.originals.map((original: { id: string }) => original.id)).toEqual([theirs.id]);
    expect((await call('content', 'GET', `${BASE}/${theirs.id}/content`, admin)).status).toBe(200);
    // A person or key stores nothing: an original belongs to an installation.
    expect(await start(admin, { filename: 'a.mp4', content_type: 'video/mp4', size: 10 })).toMatchObject({ status: 403, json: { code: 'installation_required' } });
    expect(await call('parts', 'POST', `${BASE}/${mine.id}/parts`, admin, { part_numbers: [1] })).toMatchObject({ status: 403, json: { code: 'installation_required' } });

    expect(await call('one', 'DELETE', `${BASE}/${theirs.id}`, admin)).toMatchObject({ status: 200, json: { deleted: true, original: { id: theirs.id } } });
    expect(storage.objects.size).toBe(1);
    expect((await records()).map(record => record.id)).toEqual([mine.id]);
  });

  it('is nobody without the scope, another Organization\'s key, or a share', async () => {
    const without = await installed('se.vendor.media', ['media:write', 'media:read', 'content:write']);
    for (const [route, method, path] of [['index', 'GET', BASE], ['index', 'POST', BASE]] as const) {
      expect((await call(route, method, path, without.headers, method === 'POST' ? { filename: 'a.mp4', content_type: 'video/mp4', size: 10 } : undefined)).status).toBe(403);
    }
    expect(extensionScopeForApiRequest(`/api/v1/sites/${SITE}/app-originals`, 'GET')).toBe('originals:write');
    expect(extensionScopeForApiRequest(`/api/v1/sites/${SITE}/app-originals/x/content`, 'GET')).toBe('originals:write');
    expect(extensionScopeForApiRequest(`/api/v1/sites/${SITE}/app-originals/x`, 'DELETE')).toBe('originals:write');
    expect(extensionScopeForApiRequest(`/api/v1/sites/${SITE}/app-originals-other`, 'GET')).not.toBe('originals:write');

    await getStore().setDoc(paths.site('stranger', 'their-site'), { name: 'Theirs', created_at: new Date().toISOString() });
    const stranger = await adminKey(null, 'stranger');
    expect((await call('index', 'GET', BASE, stranger)).status).toBeGreaterThanOrEqual(401);
    expect((await call('index', 'GET', BASE, {})).status).toBe(401);
  });

  it('deletes an unfinished upload by aborting it', async () => {
    const app = await installed('se.vendor.video');
    const started = await start(app.headers, { filename: 'a.mp4', content_type: 'video/mp4', size: 10 });
    expect(storage.uploads.size).toBe(1);
    expect((await call('one', 'DELETE', `${BASE}/${started.json.original.id}`, app.headers)).status).toBe(200);
    expect(storage.uploads.size).toBe(0);
    expect(await records()).toHaveLength(0);
    expect((await call('one', 'DELETE', `${BASE}/${started.json.original.id}`, app.headers)).status).toBe(404);
  });

  it('records what an installation stored and deleted in the site\'s API audit, never a signed address', async () => {
    const app = await installed('se.vendor.video');
    const { id } = await upload(app.headers, crypto.randomBytes(10));
    await call('one', 'DELETE', `${BASE}/${id}`, app.headers);
    await vi.waitFor(async () => expect(await getStore().listDocs(paths.apiAudit(ORG, SITE))).toHaveLength(4));
    const audit = await getStore().listDocs<{ method: string; path: string; key_prefix: string; status: number; body_preview?: string }>(paths.apiAudit(ORG, SITE));
    expect(audit.map(entry => `${entry.method} ${entry.status}`).sort()).toEqual(['DELETE 200', 'POST 200', 'POST 200', 'POST 201']);
    expect(audit.every(entry => entry.key_prefix === `extension:${app.id}`)).toBe(true);
    expect(JSON.stringify(audit)).not.toMatch(/X-Amz-Signature|r2\.cloudflarestorage/);
  });
});

describe('limits and expiry', () => {
  it('holds an installation and a site to their allowance', async () => {
    const app = await installed('se.vendor.video'), other = await installed('se.vendor.other');
    const seed = (id: string, installation: string, size: number) => getStore().setDoc(`${appOriginalsPath(ORG, SITE)}/${id}`, {
      installation_id: installation, extension_id: null, filename: 'seed.mp4', content_type: 'video/mp4', size_bytes: size, state: 'ready',
      storage: { provider: 'organization_r2', account_id: ACCOUNT, bucket: BUCKET, key: `private/media/abcdefghij/app-originals/${installation}/${id}/seed.mp4` },
      upload: null, reference: null, declared_sha256: null, etag: null, created_at: new Date().toISOString(), created_by: 'seed', completed_at: new Date().toISOString(),
    });
    await seed('00000000-0000-4000-8000-000000000001', app.id, ORIGINAL_LIMITS.installation.bytes - 10);
    expect((await start(app.headers, { filename: 'a.mp4', content_type: 'video/mp4', size: 10 })).status).toBe(201);
    expect(await start(app.headers, { filename: 'a.mp4', content_type: 'video/mp4', size: 1 })).toMatchObject({ status: 409, json: { code: 'original_quota_reached', details: { scope: 'installation' } } });
    // The other app still has room of its own, up to what the site may hold.
    expect((await start(other.headers, { filename: 'a.mp4', content_type: 'video/mp4', size: 1 })).status).toBe(201);
    await seed('00000000-0000-4000-8000-000000000002', 'a-third-app', ORIGINAL_LIMITS.site.bytes - ORIGINAL_LIMITS.installation.bytes - 1);
    expect(await start(other.headers, { filename: 'a.mp4', content_type: 'video/mp4', size: 1 })).toMatchObject({ status: 409, json: { code: 'original_quota_reached', details: { scope: 'site' } } });
  });

  it('counts files as well as bytes', async () => {
    const app = await installed('se.vendor.video');
    await Promise.all(Array.from({ length: ORIGINAL_LIMITS.installation.files }, (_, index) => getStore().setDoc(`${appOriginalsPath(ORG, SITE)}/00000000-0000-4000-8000-${String(index).padStart(12, '0')}`, {
      installation_id: app.id, extension_id: null, filename: 'seed.mp4', content_type: 'video/mp4', size_bytes: 1, state: 'ready',
      storage: { provider: 'organization_r2', account_id: ACCOUNT, bucket: BUCKET, key: `private/media/abcdefghij/app-originals/${app.id}/${index}/seed.mp4` },
      upload: null, reference: null, declared_sha256: null, etag: null, created_at: new Date().toISOString(), created_by: 'seed', completed_at: new Date().toISOString(),
    })));
    expect(await start(app.headers, { filename: 'a.mp4', content_type: 'video/mp4', size: 1 })).toMatchObject({ status: 409, json: { code: 'original_quota_reached', details: { scope: 'installation', files: ORIGINAL_LIMITS.installation.files } } });
  });

  it('closes an upload that was not completed in time and aborts it at the next look', async () => {
    const app = await installed('se.vendor.video');
    const started = await start(app.headers, { filename: 'a.mp4', content_type: 'video/mp4', size: 10 });
    const id = started.json.original.id;
    expect(Date.parse(started.json.original.upload.expires_at) - Date.now()).toBeGreaterThan((ORIGINAL_UPLOAD_HOURS - 1) * 3_600_000);
    await getStore().updateDoc(`${appOriginalsPath(ORG, SITE)}/${id}`, { upload: { expires_at: new Date(Date.now() - 1000).toISOString() } });
    expect(await call('parts', 'POST', `${BASE}/${id}/parts`, app.headers, { part_numbers: [1] })).toMatchObject({ status: 410, json: { code: 'original_upload_expired' } });
    expect(await call('complete', 'POST', `${BASE}/${id}/complete`, app.headers, { parts: [{ part_number: 1, etag: '"a"' }] })).toMatchObject({ status: 410, json: { code: 'original_upload_expired' } });
    expect(storage.uploads.size).toBe(1);
    expect((await call('index', 'GET', BASE, app.headers)).json).toMatchObject({ originals: [], usage: { files: 0, bytes: 0 } });
    expect(storage.uploads.size).toBe(0);
    expect(await records()).toHaveLength(0);
  });

  it('keeps an expired upload it cannot abort, for the next look', async () => {
    const app = await installed('se.vendor.video');
    const started = await start(app.headers, { filename: 'a.mp4', content_type: 'video/mp4', size: 10 });
    await getStore().updateDoc(`${appOriginalsPath(ORG, SITE)}/${started.json.original.id}`, { upload: { expires_at: new Date(Date.now() - 1000).toISOString() } });
    await getStore().updateDoc(connectionPath(ORG, 'cloudflare'), { cloudflare: { bucket: 'another-bucket' } });
    expect((await call('index', 'GET', BASE, app.headers)).json.originals).toHaveLength(1);
    expect(await records()).toHaveLength(1);
    // Nor can anything of it be deleted through a connection that is not its bucket's.
    expect((await call('one', 'DELETE', `${BASE}/${started.json.original.id}`, app.headers)).status).toBe(409);
    expect(await records()).toHaveLength(1);
  });
});

describe('a site that is moving, archived or deleted', () => {
  it('takes no original while a transfer is open or running, and keeps reading and deleting until it runs', async () => {
    const app = await installed('se.vendor.video');
    const { id } = await upload(app.headers, crypto.randomBytes(10));
    const pending = await start(app.headers, { filename: 'b.mp4', content_type: 'video/mp4', size: 10 });
    await getStore().setDoc(siteTransferPaths.active(ORG, SITE), { transfer_id: 'tr_1' });
    await getStore().setDoc(siteTransferPaths.transfer('tr_1'), { status: 'pending', expires_at: new Date(Date.now() + 3_600_000).toISOString() });
    expect(await start(app.headers, { filename: 'c.mp4', content_type: 'video/mp4', size: 10 })).toMatchObject({ status: 409, json: { code: 'site_transfer_pending' } });
    expect(await call('parts', 'POST', `${BASE}/${pending.json.original.id}/parts`, app.headers, { part_numbers: [1] })).toMatchObject({ status: 409, json: { code: 'site_transfer_pending' } });
    expect((await call('content', 'GET', `${BASE}/${id}/content`, app.headers)).status).toBe(200);
    expect((await call('one', 'DELETE', `${BASE}/${pending.json.original.id}`, app.headers)).status).toBe(200);
    // An expired proposal holds nothing back.
    await getStore().updateDoc(siteTransferPaths.transfer('tr_1'), { expires_at: new Date(Date.now() - 1000).toISOString() });
    expect((await start(app.headers, { filename: 'c.mp4', content_type: 'video/mp4', size: 10 })).status).toBe(201);

    await getStore().updateDoc(paths.site(ORG, SITE), { transfer: { id: 'tr_1', status: 'executing' } });
    expect(await start(app.headers, { filename: 'd.mp4', content_type: 'video/mp4', size: 10 })).toMatchObject({ status: 409, json: { code: 'site_transfer_in_progress' } });
    expect((await call('one', 'DELETE', `${BASE}/${id}`, app.headers)).status).toBe(409);
    expect((await call('content', 'GET', `${BASE}/${id}/content`, app.headers)).status).toBe(200);
    // An administrator's key is held to the same.
    await expect(startAppOriginal({ orgId: ORG, siteId: SITE, installationId: app.id, extensionId: null, actor: 'test' }, { filename: 'e.mp4', content_type: 'video/mp4', size: 10 })).rejects.toMatchObject({ status: 409, code: 'site_transfer_in_progress' });
  });

  it('blocks a transfer while the site holds an original, finished or not', async () => {
    const { buildTransferInventory } = await import('../../lib/site-transfer/inventory');
    const { collectionHandling } = await import('../../lib/site-transfer/registry');
    expect(collectionHandling('app_originals/some-id', 'follow')).toBe('source');
    await getStore().setDoc(paths.org('target'), { name: 'Target' });
    const inventory = async () => {
      const site = (await getStore().getDoc<Record<string, unknown>>(paths.site(ORG, SITE)))!;
      return (await buildTransferInventory({ orgId: ORG, site: site as never, target: { id: 'target', name: 'Target' }, targetOrgId: 'target', submissions: 'follow' })).inventory;
    };
    expect((await inventory()).blockers.map(blocker => blocker.code)).not.toContain('app_originals_present');
    const app = await installed('se.vendor.video');
    const started = await start(app.headers, { filename: 'a.mp4', content_type: 'video/mp4', size: 10 });
    const blocked = await inventory();
    expect(blocked.status).toBe('blocked');
    expect(blocked.blockers.find(blocker => blocker.code === 'app_originals_present')).toMatchObject({ details: { count: 1 } });
    await call('one', 'DELETE', `${BASE}/${started.json.original.id}`, app.headers);
    expect((await inventory()).blockers.map(blocker => blocker.code)).not.toContain('app_originals_present');
  });

  it('does not let an upload that was never completed hold up a transfer', async () => {
    const { buildTransferInventory } = await import('../../lib/site-transfer/inventory');
    const { appOriginalsPath } = await import('../../lib/app-originals/service');
    await getStore().setDoc(paths.org('target'), { name: 'Target' });
    const app = await installed('se.vendor.video');
    const started = await start(app.headers, { filename: 'a.mp4', content_type: 'video/mp4', size: 10 });
    const path = `${appOriginalsPath(ORG, SITE)}/${started.json.original.id}`;
    const record = (await getStore().getDoc<{ upload: Record<string, unknown> }>(path))!;
    await getStore().setDoc(path, { ...record, upload: { ...record.upload, expires_at: new Date(Date.now() - 1000).toISOString() } });
    const site = (await getStore().getDoc<Record<string, unknown>>(paths.site(ORG, SITE)))!;
    const { inventory } = await buildTransferInventory({ orgId: ORG, site: site as never, target: { id: 'target', name: 'Target' }, targetOrgId: 'target', submissions: 'follow' });
    expect(inventory.blockers.map(blocker => blocker.code)).not.toContain('app_originals_present');
    expect(await getStore().getDoc(path)).toBeNull();
  });

  it('tells the owner of a deleted site what happens to its originals', async () => {
    const { siteDeletionInventory } = await import('../../lib/site-deletion');
    const app = await installed('se.vendor.video');
    await upload(app.headers, crypto.randomBytes(10));
    const site = { ...(await getStore().getDoc<Record<string, unknown>>(paths.site(ORG, SITE)))!, id: SITE };
    const inventory = await siteDeletionInventory(ORG, site as never, `/api/v1/sites/${SITE}`);
    expect(inventory.documents.collections.app_originals).toBe(1);
    const line = [...inventory.also_removed, ...inventory.untouched].find(resource => resource.kind === 'app_originals');
    expect(line?.message).toMatch(/^1 original that apps keep for this site/);
    // Beneath the prefix a deletion empties: no key of an original lies outside it.
    expect((await records())[0]!.storage.key.startsWith('private/media/abcdefghij/')).toBe(true);
  });
});
