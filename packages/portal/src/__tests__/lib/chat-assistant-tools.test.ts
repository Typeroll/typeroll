import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateImage, newestImageModel, showMedia } from '../../lib/chat/assistant-tools';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function client(records: Record<string, unknown> = {}) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  return {
    calls,
    get: vi.fn(async (_site: string, path: string) => {
      calls.push({ method: 'GET', path });
      const record = records[path.replace('media/', '')];
      if (!record) throw new Error('Not found');
      return { media: record };
    }),
    post: vi.fn(async (_site: string, path: string, body: unknown) => {
      calls.push({ method: 'POST', path, body });
      return path === 'media/upload-url' ? { upload_url: 'https://upload.test/put', cdn_url: '/api/sites/s1/media/m9/content', media_id: 'm9', filename: 'arena-evening.jpg' } : {};
    }),
    del: vi.fn(async (_site: string, path: string) => { calls.push({ method: 'DELETE', path }); return {}; }),
  };
}

afterEach(() => { vi.unstubAllEnvs(); });

describe('show_media', () => {
  it('shows the asked files in the asked order and names the ones it could not read', async () => {
    const api = client({
      a: { id: 'a', cdn_url: '/a.jpg', filename: 'a.jpg', alt_text: 'The arena at dusk', mime_type: 'image/jpeg', width: 1600, height: 900 },
      b: { id: 'b', cdn_url: '/b.jpg', filename: 'b.jpg' },
    });
    const result = await showMedia(api as never, 's1', { media_ids: ['b', 'gone', 'a', 'b'] });
    expect(result.isError).toBe(false);
    expect(result.wrote).toBe(false);
    expect(result.media?.map(item => item.id)).toEqual(['b', 'a']);
    expect(result.media?.[1]).toMatchObject({ url: '/a.jpg', alt_text: 'The arena at dusk', width: 1600, height: 900 });
    expect(JSON.parse(result.text).not_found).toEqual(['gone']);
  });

  it('fails when nothing could be read', async () => {
    const result = await showMedia(client() as never, 's1', { media_ids: ['x'] });
    expect(result.isError).toBe(true);
    expect(result.media).toBeUndefined();
  });
});

describe('the image model', () => {
  it('is the newest undated generation the key is offered, the everyday family first', async () => {
    const fetchImpl = vi.fn(async () => json({ data: [
      { id: 'gpt-image-2' }, { id: 'gpt-image-2.5-flare' }, { id: 'gpt-image-2.6-sunburst' }, { id: 'gpt-image-2.6-flare' },
      { id: 'gpt-image-2.6-flare-2026-11-02' }, { id: 'gpt-image-3-preview-tools' }, { id: 'gpt-sol-6' },
    ] }));
    expect(await newestImageModel('k', fetchImpl as never)).toBe('gpt-image-2.6-flare');
  });

  it('is none when the provider lists no image model', async () => {
    expect(await newestImageModel('k', (async () => json({ data: [{ id: 'gpt-sol-6' }] })) as never)).toBeNull();
  });
});

describe('generate_image', () => {
  const picture = Buffer.from('not really a jpeg').toString('base64');
  const provider = (answer: Response) => vi.fn(async (url: string | URL, init?: RequestInit) => {
    const address = String(url);
    if (address.endsWith('/models')) return json({ data: [{ id: 'gpt-image-2.6-flare' }] });
    if (address.endsWith('/images/generations')) return answer;
    if (address === 'https://upload.test/put') return new Response(null, { status: init?.method === 'PUT' ? 200 : 405 });
    throw new Error(`Unexpected ${address}`);
  });

  it('stores the picture in the Media library and shows it as a proposal', async () => {
    const api = client();
    const fetchImpl = provider(json({ data: [{ b64_json: picture }], usage: { input_tokens: 40, output_tokens: 800 } }));
    const used = vi.fn();
    const result = await generateImage(api as never, 's1', { prompt: 'An empty football arena at dusk, wide shot', alt_text: 'Arenan i skymning', filename: 'Arena Evening', shape: 'portrait', quality: 'draft' }, { key: async () => 'k', used, fetch: fetchImpl as never });

    expect(result.isError).toBe(false);
    expect(result.wrote).toBe(false);
    expect(result.media).toEqual([expect.objectContaining({ id: 'm9', proposed: true, alt_text: 'Arenan i skymning', width: 1024, height: 1536 })]);
    const asked = JSON.parse(String(fetchImpl.mock.calls.find(call => String(call[0]).endsWith('/images/generations'))![1]!.body));
    expect(asked).toMatchObject({ model: 'gpt-image-2.6-flare', size: '1024x1536', quality: 'low', output_format: 'jpeg' });
    expect(api.calls.map(call => `${call.method} ${call.path}`)).toEqual(['POST media/upload-url', 'POST media/m9/finalize']);
    expect(api.calls[0].body).toMatchObject({ filename: 'arena-evening.jpg', content_type: 'image/jpeg', alt_text: 'Arenan i skymning' });
    expect((api.calls[1].body as { expected_sha256: string }).expected_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(used).toHaveBeenCalledWith({ model: 'gpt-image-2.6-flare', input_tokens: 40, output_tokens: 800 });
    // The key never reaches the model.
    expect(result.text).not.toContain('"k"');
  });

  it('says what is needed when the Organization has no key for it', async () => {
    const api = client();
    const result = await generateImage(api as never, 's1', { prompt: 'An empty arena at dusk', alt_text: 'Arena' }, { key: async () => null, fetch: (async () => { throw new Error('not called'); }) as never });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('OpenAI API key');
    expect(api.calls).toEqual([]);
  });

  it('stores nothing when the provider refuses', async () => {
    const api = client();
    const result = await generateImage(api as never, 's1', { prompt: 'An empty arena at dusk', alt_text: 'Arena' }, { key: async () => 'k', fetch: provider(json({ error: { message: 'Rejected by the safety system.' } }, 400)) as never });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('Rejected by the safety system.');
    expect(api.calls).toEqual([]);
  });

  it('removes the library item again when the file could not be stored', async () => {
    const api = client();
    const fetchImpl = vi.fn(async (url: string | URL) => {
      const address = String(url);
      if (address.endsWith('/models')) return json({ data: [{ id: 'gpt-image-2.6-flare' }] });
      if (address.endsWith('/images/generations')) return json({ data: [{ b64_json: picture }] });
      return new Response(null, { status: 500 });
    });
    const result = await generateImage(api as never, 's1', { prompt: 'An empty arena at dusk', alt_text: 'Arena' }, { key: async () => 'k', fetch: fetchImpl as never });
    expect(result.isError).toBe(true);
    expect(api.calls.map(call => `${call.method} ${call.path}`)).toEqual(['POST media/upload-url', 'DELETE media/m9']);
  });
});
