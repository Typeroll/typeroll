import { describe, expect, it, vi } from 'vitest';
import { effectFor } from '../src/server.js';
import { contentSourceTools } from '../src/tools/content-sources.js';

const tool = (name: string) => contentSourceTools.find(entry => entry.name === name)!;
async function call(name: string, args: Record<string, unknown>) {
  const get = vi.fn().mockResolvedValue({}), post = vi.fn().mockResolvedValue({});
  await tool(name).handler(args, { client: { get, post } as never, siteId: 'site-a' });
  return [...get.mock.calls.map(entry => ['GET', ...entry]), ...post.mock.calls.map(entry => ['POST', ...entry])];
}

describe('content source and app file tools', () => {
  it('call the routes of the public API with ids encoded', async () => {
    expect(await call('list_content_sources', {})).toEqual([['GET', 'site-a', 'content-sources']]);
    expect(await call('read_content_source', { source_id: 'inst/a' })).toEqual([['GET', 'site-a', 'content-sources/inst%2Fa']]);
    expect(await call('fetch_content_source', { source_id: 'inst' })).toEqual([['POST', 'site-a', 'content-sources/inst/fetch', {}]]);
    expect(await call('accept_content_proposals', { source_id: 'inst', use: ['p1'], decline: ['p2'] })).toEqual([['POST', 'site-a', 'content-sources/inst/accept', { use: ['p1'], decline: ['p2'] }]]);
    expect(await call('show_content_records', { source_id: 'inst', record_ids: ['r1'] })).toEqual([['POST', 'site-a', 'content-sources/inst/show', { record_ids: ['r1'] }]]);
    expect(await call('read_app_files', { installation_id: 'inst' })).toEqual([['GET', 'site-a', 'extensions/inst/live-files']]);
    expect(await call('rewrite_app_files', { installation_id: 'inst' })).toEqual([['POST', 'site-a', 'extensions/inst/live-files', {}]]);
  });

  it('need no more than an editor has, except asking an app to write again', () => {
    expect(Object.fromEntries(contentSourceTools.map(({ name }) => [name, effectFor(name)]))).toEqual({ list_content_sources: 'read', read_content_source: 'read', fetch_content_source: 'write', accept_content_proposals: 'write', show_content_records: 'write', read_app_files: 'read', rewrite_app_files: 'admin' });
  });
});
