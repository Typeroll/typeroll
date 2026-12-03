// Moveria (Core 0.3.29): delete_media said "R2 object cleanup is a separate
// ops task", and nothing removed published copies of deleted photos. These pin
// the tool that removes them and its admin classification.
import { describe, expect, it } from 'vitest';
import { TyperollClient } from '../src/client.js';
import { mediaTools } from '../src/tools/media.js';
import { effectFor } from '../src/server.js';

function setup(status = 200, body: unknown = { ok: true }) {
  const calls: Array<{ method: string; url: string; body: string | null }> = [];
  const client = new TyperollClient({
    baseUrl: 'https://example.test', apiKey: 'typeroll_live_aaaa_bbbb',
    fetchImpl: async (input, init) => {
      calls.push({ method: init?.method ?? 'GET', url: String(input instanceof Request ? input.url : input), body: typeof init?.body === 'string' ? init.body : null });
      return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    },
  });
  return { client, siteId: 'mysite', calls };
}
const tool = (name: string) => mediaTools.find(candidate => candidate.name === name)!;

describe('private prepared image reads', () => {
  it('keeps original reads compatible and delegates an optional verified variant', async () => {
    const { client, siteId, calls } = setup();
    await tool('read_private_media_url').handler({ media_id: 'photo' } as never, { client, siteId });
    await tool('read_private_media_url').handler({ media_id: 'photo', variant: 'w320.webp' } as never, { client, siteId });
    expect(calls.map(call => call.url)).toEqual([
      'https://example.test/api/v1/sites/mysite/media/photo/content',
      'https://example.test/api/v1/sites/mysite/media/photo/content?variant=w320.webp',
    ]);
    expect(effectFor('read_private_media_url')).toBe('read');
  });
});

describe('published media copies', () => {
  it('requires admin for library replacement and defaults to dry run, including undo', async () => {
    expect(effectFor('replace_media')).toBe('admin');
    // Publishing a PDF is public like a deploy: Site admin, as the routes enforce.
    expect(effectFor('publish_media_file')).toBe('admin');
    const { client, siteId, calls } = setup();
    await tool('replace_media').handler({ media_id: 'old', replacement_media_id: 'new' } as never, { client, siteId });
    await tool('replace_media').handler({ media_id: 'old', replacement_media_id: null, dry_run: false } as never, { client, siteId });
    expect(calls.map(call => [call.method, call.url, JSON.parse(call.body!)])).toEqual([
      ['POST', 'https://example.test/api/v1/sites/mysite/media/old/replace', { replacement_media_id: 'new', dry_run: true }],
      ['POST', 'https://example.test/api/v1/sites/mysite/media/old/replace', { replacement_media_id: null, dry_run: false }],
    ]);
  });

  it('remove_published_media_copies posts ids, urls and dry_run to the site route', async () => {
    const { client, siteId, calls } = setup();
    const args = { media_ids: ['f9fb91f4-1ba8-48de-97ad-b0be86d76d7e'], urls: ['https://media.example.test/media/abc/0123456789abcdef-a.jpg'], dry_run: true };
    await tool('remove_published_media_copies').handler(args as never, { client, siteId });
    expect(calls).toEqual([{ method: 'POST', url: 'https://example.test/api/v1/sites/mysite/media/published-copies', body: JSON.stringify(args) }]);
  });

  it('treats a 207 (purge unavailable, something left) as a result the agent can act on', async () => {
    const { client, siteId } = setup(207, { public_copies: { removed: ['media/abc/x.jpg'], purge_unavailable: [{ host: 'media.example.test', code: 'cache_purge_permission_required' }] } });
    const result = await tool('remove_published_media_copies').handler({ urls: ['https://media.example.test/media/abc/x.jpg'] } as never, { client, siteId });
    expect(result.isError).toBeFalsy();
    expect(result.content[0]!.text).toContain('cache_purge_permission_required');
  });

  it('passes the publication cursor and prefix purge through', async () => {
    const { client, siteId, calls } = setup();
    const args = { media_ids: ['m1'], publications_after: '2026-10-02T00:00:00.000Z~' + 'a'.repeat(64), purge_prefixes: true };
    await tool('remove_published_media_copies').handler(args as never, { client, siteId });
    expect(JSON.parse(calls[0]!.body!)).toEqual(args);
  });

  it('purge_site_media continues after a record id when given one', async () => {
    const { client, siteId, calls } = setup(207, { remaining: 3, next: 'm20' });
    await tool('purge_site_media').handler({ after: 'm20' } as never, { client, siteId });
    await tool('purge_site_media').handler({} as never, { client, siteId });
    expect(calls.map(call => [call.method, call.url, call.body])).toEqual([
      ['POST', 'https://example.test/api/v1/sites/mysite/media/purge', JSON.stringify({ after: 'm20' })],
      ['POST', 'https://example.test/api/v1/sites/mysite/media/purge', null],
    ]);
  });

  it('describes completeness, unrecognized keys, batching and who may delete', () => {
    const removal = tool('remove_published_media_copies').description;
    for (const term of ['complete: true', 'incomplete_reasons', 'unrecognized', 'NEVER removed automatically', 'publications_after', 'url_absent', 'minted outside']) expect(removal).toContain(term);
    const deletion = tool('delete_media').description;
    for (const term of ['complete: true', 'unrecognized', 'Extension installation credentials cannot delete media']) expect(deletion).toContain(term);
    expect(tool('purge_site_media').description).toContain('remaining');
  });

  it('is an admin tool, and delete_media no longer calls copy cleanup a separate task', () => {
    expect(effectFor('remove_published_media_copies')).toBe('admin');
    expect(effectFor('delete_media')).toBe('write');
    expect(tool('delete_media').description).not.toContain('separate ops task');
    expect(tool('delete_media').description).toContain('purge_unavailable');
  });
});
