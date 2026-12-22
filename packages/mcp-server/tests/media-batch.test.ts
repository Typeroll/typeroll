import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type TyperollClient } from '../src/client.js';
import { mediaTools } from '../src/tools/media.js';
afterEach(() => vi.unstubAllGlobals());

it('delegates URL imports to customer storage without downloading bytes in MCP', async () => {
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('MCP must not download imported files'); }));
  const post = vi.fn(async (_site: string, path: string, body: any) => {
    expect(path).toBe('media/import');
    if (body.source_url.includes('broken')) throw new Error('Source unavailable');
    if (body.source_url.includes('busy')) return { media_id: body.source_url, finalize: null, finalize_error: null, import: { state: 'pending', error_code: 'media_source_temporarily_unavailable', retry: { automatic: true } } };
    return { media_id: body.source_url, finalize_error: null, import: { state: 'complete' } };
  });
  const tool = mediaTools.find(item => item.name === 'upload_media_batch_from_urls')!;
  const items = ['first', 'broken', 'third', 'busy'].map(name => ({ source_url: `https://source.example.com/${name}.jpg` }));
  const result = await tool.handler({ items } as never, { client: { post } as unknown as TyperollClient, siteId: 'site' });
  const payload = JSON.parse(result.content[0]!.text);
  // A pending import has its record and is retried automatically: it is not a failure, but it is reported.
  expect(payload).toMatchObject({ succeeded: 2, failed: 1, pending: 1 });
  expect(payload.results[3]).toMatchObject({ ok: true, pending: true, import: { state: 'pending' } });
  expect(payload.results[0]).toMatchObject({ ok: true, pending: false });
  expect(payload.results.map((entry: any) => entry.source_url)).toEqual(items.map(item => item.source_url));
  expect(post).toHaveBeenCalledTimes(4);
  expect(fetch).not.toHaveBeenCalled();
});

it('reports missing organization storage without falling back to an upload URL', async () => {
  vi.stubGlobal('fetch', vi.fn());
  const post = vi.fn().mockRejectedValue(new Error('Connect and verify your organization’s own storage in Publishing → Media storage before starting an import.'));
  const tool = mediaTools.find(item => item.name === 'upload_media_from_url')!;
  const result = await tool.handler({ source_url: 'https://source.example.com/image.jpg' } as never, { client: { post } as unknown as TyperollClient, siteId: 'site' });
  expect(result.isError).toBe(true);
  expect(result.content[0]!.text).toContain('Publishing → Media storage');
  expect(post).toHaveBeenCalledExactlyOnceWith('site', 'media/import', { source_url: 'https://source.example.com/image.jpg' });
  expect(fetch).not.toHaveBeenCalled();
});

it('reports the stored filename when the server appends the type extension to an inline upload', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })));
  const post = vi.fn(async (_site: string, path: string) => path === 'media/upload-url'
    ? { upload_url: 'https://upload.example.com/put', cdn_url: 'https://cdn.example.com/logo.png', key: 'k', media_id: 'm1', filename: 'logo.png', expires_in: 300 }
    : { ok: true });
  const tool = mediaTools.find(item => item.name === 'upload_media_inline')!;
  const result = await tool.handler({ filename: 'logo', content_type: 'image/png', data_base64: Buffer.from('png').toString('base64') } as never,
    { client: { post } as unknown as TyperollClient, siteId: 'site' });
  expect(JSON.parse(result.content[0]!.text)).toMatchObject({ media_id: 'm1', filename: 'logo.png' });
});

describe('upload_media_inline', () => {
  const tool = mediaTools.find(item => item.name === 'upload_media_inline')!;
  const original = Buffer.from('the original file'), sha256 = createHash('sha256').update(original).digest('hex');
  const call = (args: Record<string, unknown>, client: Record<string, unknown>) => tool.handler({ filename: 'a.png', content_type: 'image/png', data_base64: original.toString('base64'), ...args } as never, { client: client as unknown as TyperollClient, siteId: 'site' });
  const minted = { upload_url: 'https://upload.example.com/put', cdn_url: 'https://cdn.example.com/a.png', key: 'k', media_id: 'm1', expires_in: 300 };

  it('uploads nothing when the data that arrived is not the original file', async () => {
    const post = vi.fn(), changed = Buffer.from('the originaI file').toString('base64');
    for (const args of [{ data_base64: changed, expected_sha256: sha256 }, { data_base64: changed.slice(0, -4), expected_bytes: original.length }, { data_base64: `${changed.slice(0, 6)}\u00e5${changed.slice(7)}` }, { data_base64: 'abcde' }]) {
      const result = await call(args, { post });
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain('Nothing was uploaded');
      expect(result.content[0]!.text).toContain('create_upload_url');
    }
    expect(post).not.toHaveBeenCalled();
    expect(tool.description).toContain('For ALL pictures you generated');
  });

  it('checks the stored file against what was sent, and leaves nothing behind when it is refused', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })));
    const del = vi.fn(async () => ({})), refusal = new ApiError(422, { code: 'media_damaged' }, 'a.png is damaged');
    const post = vi.fn(async (_site: string, path: string) => { if (path === 'media/upload-url') return minted; throw refusal; });
    const result = await call({ expected_sha256: sha256.toUpperCase() }, { post, del });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('a.png is damaged');
    expect(post).toHaveBeenLastCalledWith('site', 'media/m1/finalize', { expected_sha256: sha256 });
    expect(del).toHaveBeenCalledExactlyOnceWith('site', 'media/m1');
  });
});
