import { png } from '../helpers/pictures';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
vi.mock('../../lib/media/remote-transfer', () => ({ remoteTransfersEnabled: vi.fn(async () => false) }));
vi.mock('../../lib/publishing/media-migration-queue', () => ({ enqueueMediaMigration: vi.fn(async () => {}) }));
import crypto from 'node:crypto';
import { S3Client, GetObjectCommand, DeleteObjectsCommand } from '../../lib/net/s3';
import type { APIRoute } from 'astro';
import { paths, type Media } from '@typeroll/shared';
import { getStore } from '../../lib/datastore';
import { createApiKey } from '../../lib/api-keys';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { connectionPath, sealCredentials } from '../../lib/publishing/connections';

const account = 'a'.repeat(32);
/** A picture's first bytes (finalize checks that an image is image data); any image format passes for image/png. */
const PICTURE = Buffer.from(png());
const sha = (value: string | Buffer) => crypto.createHash('sha256').update(value).digest('hex');
type Context = Parameters<APIRoute>[0];
const call = async (handler: APIRoute, request: Request, params: Record<string, string>) =>
  await handler({ request, params, url: new URL(request.url), cookies: {}, locals: {} } as unknown as Context) as Response;

let token = '';
let puts: Request[] = [];
beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
  vi.stubEnv('PORTAL_PUBLIC_URL', 'https://cms.example.com');
  await getStore().setDoc(connectionPath('owner', 'cloudflare'), {
    revision: 'connected', status: 'connected', media_ready: true,
    cloudflare: { account_id: account, bucket: 'owner-private', public_bucket: 'owner-public' },
    encrypted_credentials: sealCredentials('owner', 'cloudflare', { access_key_id: 'synthetic-owner-key', secret_access_key: 'synthetic-owner-secret' }),
  });
  await getStore().setDoc(paths.site('owner', 'site'), { name: 'Ergo & Co', media_id: 'abcdefghij', publishing_mode: 'customer_git' });
  ({ token } = await createApiKey({ orgId: 'owner', siteId: 'site', name: 'test', createdBy: 'test' }));
  puts = [];
  // The storage host: the PUT Typeroll sends on, and the reads of finalize.
  vi.spyOn(globalThis, 'fetch').mockImplementation(async input => { puts.push(new Request(input as RequestInfo)); return new Response(null, { status: 200 }); });
  vi.spyOn(S3Client.prototype, 'send').mockImplementation(async command =>
    command instanceof GetObjectCommand ? { Body: { transformToByteArray: async () => Buffer.from(PICTURE) }, ContentLength: PICTURE.length, ETag: 'etag' } : {});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

async function makeLink(body: Record<string, unknown> = {}) {
  const { POST } = await import('../../pages/api/v1/sites/[siteId]/media/upload-links');
  const response = await call(POST, new Request('https://cms.example.com/api/v1/sites/site/media/upload-links', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body),
  }), { siteId: 'site' });
  expect(response.status).toBe(200);
  return await response.json() as { upload_url: string; link_id: string; status: string; expires_at: string };
}

async function put(uploadUrl: string, body: string | Buffer<ArrayBuffer>, headers: Record<string, string>) {
  const { PUT } = await import('../../pages/upload/[token]');
  return call(PUT, new Request(uploadUrl, { method: 'PUT', headers, body }), { token: new URL(uploadUrl).pathname.split('/').pop()! });
}

it('takes one file through a link on the portal, checks its sha256 and records its media item', async () => {
  const link = await makeLink({ alt_text: 'A chair' });
  expect(link.status).toBe('waiting');
  expect(new URL(link.upload_url).origin).toBe('https://cms.example.com');
  expect(new URL(link.upload_url).pathname).toMatch(/^\/upload\/[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{32}$/);
  expect((await getStore().getDoc<Record<string, unknown>>(`media_upload_links/${link.link_id}`))).not.toHaveProperty('secret');

  const { GET: page } = await import('../../pages/upload/[token]');
  const shown = await call(page, new Request(link.upload_url), { token: new URL(link.upload_url).pathname.split('/').pop()! });
  expect(shown.status).toBe(200);
  expect(shown.headers.get('Referrer-Policy')).toBe('no-referrer');
  expect(shown.headers.get('Cache-Control')).toBe('no-store');
  expect(await shown.text()).toContain('Upload a file to Ergo &amp; Co');

  const response = await put(`${link.upload_url}?filename=chair.png`, PICTURE, { 'Content-Type': 'image/png', 'X-Content-SHA256': sha(PICTURE) });
  if (response.status !== 200) throw new Error(await response.text());
  const done = await response.json();
  expect(done).toMatchObject({ link_id: link.link_id, status: 'uploaded', stored_filename: 'chair.png', content_type: 'image/png', size_bytes: PICTURE.length, sha256: sha(PICTURE) });
  expect(new URL(puts[0]!.url).hostname).toBe(`${account}.r2.cloudflarestorage.com`);
  const media = await getStore().getDoc<Media>(`${paths.media('owner', 'site')}/${done.media_id}`);
  expect(media).toMatchObject({ filename: 'chair.png', alt_text: 'A chair', sha256: sha(PICTURE) });
  expect(String(media?.uploaded_by)).toMatch(/^upload-link:api-key:/);

  const { GET: status } = await import('../../pages/api/v1/sites/[siteId]/media/upload-links/[linkId]');
  const read = await call(status, new Request('https://cms.example.com/x', { headers: { Authorization: `Bearer ${token}` } }), { siteId: 'site', linkId: link.link_id });
  expect(await read.json()).toMatchObject({ status: 'uploaded', media_id: done.media_id });

  const again = await put(link.upload_url, PICTURE, { 'Content-Type': 'image/png' });
  expect(again.status).toBe(409);
});

it('refuses a file whose sha256 differs and keeps the link for another try', async () => {
  const link = await makeLink();
  const refused = await put(link.upload_url, 'abd', { 'Content-Type': 'image/png', 'X-Content-SHA256': sha(PICTURE) });
  expect(refused.status).toBe(422);
  expect((await refused.json()).code).toBe('media_integrity_failed');
  expect(puts).toHaveLength(0);
  const retried = await put(link.upload_url, PICTURE, { 'Content-Type': 'image/png', 'X-Content-SHA256': sha(PICTURE), 'X-Filename': encodeURIComponent('stol bild.png') });
  expect(retried.status).toBe(200);
  expect((await retried.json()).stored_filename).toBe('stol bild.png');
});

it('removes the media record and stored object of a file that is not image data, and keeps the link for another try', async () => {
  const link = await makeLink();
  const TEXT = 'not an image\n';
  const send = vi.mocked(S3Client.prototype.send);
  send.mockImplementation(async command =>
    command instanceof GetObjectCommand ? { Body: { transformToByteArray: async () => Buffer.from(TEXT) }, ContentLength: TEXT.length, ETag: 'etag' } : {});
  const refused = await put(`${link.upload_url}?filename=broken.png`, TEXT, { 'Content-Type': 'image/png', 'X-Content-SHA256': sha(TEXT) });
  expect(refused.status).toBe(422);
  expect(await refused.json()).toMatchObject({ code: 'media_not_an_image', error: expect.stringContaining('broken.png is not a picture') });
  expect(puts).toHaveLength(1);
  // No "Pending" item is left in the library, and the bytes are gone from storage.
  expect(await getStore().listDocs(paths.media('owner', 'site'))).toHaveLength(0);
  // Deleted as a batch (DeleteObjects), the platform's standard.
  const deleted = send.mock.calls.map(([command]) => command).filter(command => command instanceof DeleteObjectsCommand) as DeleteObjectsCommand[];
  expect(deleted.map(command => command.input.Bucket)).toEqual(['owner-private']);
  expect(deleted[0]!.input.Delete.Objects.map(object => object.Key)).toEqual([expect.stringMatching(/\/uploads\/[^/]+\/broken\.png$/)]);
  send.mockImplementation(async command =>
    command instanceof GetObjectCommand ? { Body: { transformToByteArray: async () => Buffer.from(PICTURE) }, ContentLength: PICTURE.length, ETag: 'etag' } : {});
  const retried = await put(`${link.upload_url}?filename=chair.png`, PICTURE, { 'Content-Type': 'image/png', 'X-Content-SHA256': sha(PICTURE) });
  expect(retried.status).toBe(200);
  expect(await getStore().listDocs(paths.media('owner', 'site'))).toHaveLength(1);
});

it('refuses an unknown secret, an expired link and an unsupported type', async () => {
  const link = await makeLink({ minutes: 1 });
  const wrong = link.upload_url.replace(/\.[A-Za-z0-9_-]{32}$/, `.${'x'.repeat(32)}`);
  expect((await put(wrong, PICTURE, { 'Content-Type': 'image/png' })).status).toBe(404);
  expect((await put(link.upload_url, PICTURE, { 'Content-Type': 'text/html' })).status).toBe(415);
  await getStore().updateDoc(`media_upload_links/${link.link_id}`, { expires_at: new Date(Date.now() - 1000).toISOString() });
  expect((await put(link.upload_url, PICTURE, { 'Content-Type': 'image/png' })).status).toBe(410);
});

/** A body sent in chunks without a Content-Length; `pulled` counts the chunks the server asked for. */
function chunkedBody(chunks: number, chunkBytes = 1024 * 1024) {
  const state = { pulled: 0 };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (state.pulled >= chunks) { controller.close(); return; }
      state.pulled++;
      controller.enqueue(new Uint8Array(chunkBytes));
    },
  }, { highWaterMark: 0 });
  return { state, body };
}

async function putStream(uploadUrl: string, body: ReadableStream<Uint8Array>, headers: Record<string, string>) {
  const { PUT } = await import('../../pages/upload/[token]');
  return call(PUT, new Request(uploadUrl, { method: 'PUT', headers, body, duplex: 'half' } as RequestInit), { token: new URL(uploadUrl).pathname.split('/').pop()! });
}

it('stops reading a body without Content-Length once it passes the 25 MB limit', async () => {
  const link = await makeLink();
  const { state, body } = chunkedBody(200);
  const response = await putStream(link.upload_url, body, { 'Content-Type': 'image/png' });
  expect(response.status).toBe(413);
  expect(await response.json()).toMatchObject({ code: 'media_too_large' });
  // 25 chunks fit; reading ends just past the limit instead of taking all 200.
  expect(state.pulled).toBeGreaterThan(25);
  expect(state.pulled).toBeLessThan(40);
  expect(puts).toHaveLength(0);
  // The link still takes a file of an accepted size.
  expect((await put(link.upload_url, PICTURE, { 'Content-Type': 'image/png', 'X-Filename': 'chair.png' })).status).toBe(200);
});

it('refuses a used or expired link without reading the body', async () => {
  const used = await makeLink();
  expect((await put(used.upload_url, PICTURE, { 'Content-Type': 'image/png', 'X-Filename': 'chair.png' })).status).toBe(200);
  const second = chunkedBody(200);
  const again = await putStream(used.upload_url, second.body, { 'Content-Type': 'image/png' });
  expect(again.status).toBe(409);
  expect(await again.json()).toMatchObject({ code: 'upload_link_used' });
  expect(second.state.pulled).toBe(0);

  const expired = await makeLink({ minutes: 1 });
  await getStore().updateDoc(`media_upload_links/${expired.link_id}`, { expires_at: new Date(Date.now() - 1000).toISOString() });
  const late = chunkedBody(200);
  const refused = await putStream(expired.upload_url, late.body, { 'Content-Type': 'image/png' });
  expect(refused.status).toBe(410);
  expect(await refused.json()).toMatchObject({ code: 'upload_link_expired' });
  expect(late.state.pulled).toBe(0);
});

it('reads only links of the site it was made for', async () => {
  const link = await makeLink();
  const other = await createApiKey({ orgId: 'owner', siteId: 'other', name: 'other', createdBy: 'test' });
  await getStore().setDoc(paths.site('owner', 'other'), { name: 'Other', media_id: 'bcdefghijk', publishing_mode: 'customer_git' });
  const { GET: status } = await import('../../pages/api/v1/sites/[siteId]/media/upload-links/[linkId]');
  const read = await call(status, new Request('https://cms.example.com/x', { headers: { Authorization: `Bearer ${other.token}` } }), { siteId: 'other', linkId: link.link_id });
  expect(read.status).toBe(404);
});

it('takes a Word document sent without its own type, by its name, and refuses one with macros', async () => {
  const link = await makeLink();
  const shown = await call((await import('../../pages/upload/[token]')).GET, new Request(link.upload_url), { token: new URL(link.upload_url).pathname.split('/').pop()! });
  const html = await shown.text();
  expect(html).toContain('Word, Excel or PowerPoint documents');
  expect(html).toContain('.docx,.doc,.xlsx,.pptx');
  expect((await put(link.upload_url, PICTURE, { 'Content-Type': 'application/octet-stream', 'X-Filename': 'plan.docm' })).status).toBe(415);
  const response = await put(link.upload_url, PICTURE, { 'Content-Type': 'application/octet-stream', 'X-Filename': 'plan.docx' });
  expect(response.status).toBe(200);
  const [media] = await getStore().listDocs<Media>(paths.media('owner', 'site'));
  expect(media).toMatchObject({ filename: 'plan.docx', mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
});
