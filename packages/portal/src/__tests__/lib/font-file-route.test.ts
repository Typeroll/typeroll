// GET /api/sites/{siteId}/fonts/{fontId}/file: the served WOFF2 for portal
// previews, and what it answers when the stored file is gone or damaged.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  font: null as null | { id: string; file: { sha256: string } },
  bytes: vi.fn(async (): Promise<Uint8Array> => new Uint8Array([1, 2, 3])),
  skipped: vi.fn(),
}));
vi.mock('../../lib/access', () => ({
  requireSiteAccess: async () => ({ ok: true, value: { site: { id: 'site' }, owner_org_id: 'org' } }),
  json: (data: unknown, status = 200) => Response.json(data, { status }),
}));
vi.mock('../../lib/fonts/font-library', () => ({ readSiteFont: async () => mocks.font, readSiteFontBytes: mocks.bytes }));
vi.mock('../../lib/runtime/error-log', () => ({ logSkipped: mocks.skipped }));

import { GET } from '../../pages/api/sites/[siteId]/fonts/[fontId]/file';

const get = (headers: Record<string, string> = {}) =>
  GET({ request: new Request('https://portal.test/api/sites/site/fonts/font-1/file', { headers }), params: { siteId: 'site', fontId: 'font-1' }, cookies: {}, locals: {} } as never) as Promise<Response>;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.font = { id: 'font-1', file: { sha256: 'abc' } };
  mocks.bytes.mockResolvedValue(new Uint8Array([1, 2, 3]));
});

describe('the font file route', () => {
  it('serves the file privately with its sha256 as ETag', async () => {
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('font/woff2');
    expect(response.headers.get('etag')).toBe('"abc"');
    expect(response.headers.get('cache-control')).toBe('private, max-age=3600');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect((await get({ 'If-None-Match': '"abc"' })).status).toBe(304);
  });

  it('answers 404 font_not_found for a font the library does not have', async () => {
    mocks.font = null;
    const response = await get();
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: 'font_not_found' });
  });

  it('answers 404 font_file_missing, and logs the skipped read, when the stored file is missing, incomplete or fails integrity', async () => {
    const noSuchKey = Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey' });
    for (const error of [
      new Error('Font file fonts/font-1/abc.woff2 is missing or incomplete'), new Error('Font file fonts/font-1/abc.woff2 is missing'),
      new Error('Font font-1 (file) failed integrity verification'), new Error('Font font-1 is no longer in the site\'s Fonts library'),
      new Error('Font font-1 has no file file'), noSuchKey,
    ]) {
      mocks.bytes.mockRejectedValueOnce(error);
      const response = await get();
      expect(response.status, error.message).toBe(404);
      expect(response.headers.get('content-type')).toContain('application/json');
      expect(await response.json()).toEqual({ error: 'The font\'s file is missing. Upload the font again.', code: 'font_file_missing' });
      expect(mocks.skipped).toHaveBeenLastCalledWith('fonts/file/readSiteFontBytes', error);
    }
  });

  it('leaves a storage failure an error', async () => {
    mocks.bytes.mockRejectedValueOnce(new Error('connect ETIMEDOUT'));
    await expect(get()).rejects.toThrow('connect ETIMEDOUT');
    expect(mocks.skipped).not.toHaveBeenCalled();
  });
});
