import { describe, expect, it, vi } from 'vitest';
import { ancestorsAllow, checkEmbed, checkPublicationEmbeds, collectEmbeds, frameAncestors, MAX_EMBED_CHECKS } from '../../lib/publishing/embed-checks';

const embed = (html: string, id = 'e') => ({ id, type: 'core/embed', data: { html } });
const respond = (headers: Record<string, string>, status = 200) => vi.fn(async () => new Response('<html></html>', { status, headers })) as unknown as typeof fetch;

describe('collectEmbeds', () => {
  it('finds iframes in published pages, shared parts and nested blocks, once per address', () => {
    const found = collectEmbeds({
      partials: [{ id: 'header', kind: 'header', status: 'published', blocks: [embed('<iframe height="40" src="https://bar.example.org/top?x=1&amp;y=2"></iframe>')] }],
      pages: [
        { id: 'home', path: '/', status: 'published', blocks: [{ id: 'c', type: 'core/container', children: [embed("<iframe src='https://bar.example.org/top?x=1&y=2'></iframe>")] }] },
        { id: 'draft', path: '/draft/', status: 'draft', blocks: [embed('<iframe src="https://draft.example.org/"></iframe>')] },
        { id: 'news', path: '/news/', status: 'published', blocks: [embed('<iframe src="javascript:alert(1)"></iframe><iframe src="//maps.example.org/m"></iframe>')] },
      ],
    });
    expect(found.map(entry => [entry.url, [...entry.pages]])).toEqual([
      ['https://bar.example.org/top?x=1&y=2', ['header', '/']],
      ['https://maps.example.org/m', ['/news/']],
    ]);
  });
});

describe('frame policy', () => {
  it('reads frame-ancestors and matches hosts, wildcards and keywords', () => {
    expect(frameAncestors("default-src 'self'; frame-ancestors 'self' https://*.club.example")).toBe("'self' https://*.club.example");
    expect(frameAncestors('default-src *')).toBeNull();
    const target = new URL('https://bar.example.org/top');
    expect(ancestorsAllow('https://*.club.example', 'www.club.example', target)).toBe(true);
    expect(ancestorsAllow('https://*.club.example', 'site.sites.agency.example', target)).toBe(false);
    expect(ancestorsAllow("'none'", 'www.club.example', target)).toBe(false);
    expect(ancestorsAllow('*', 'anything.example', target)).toBe(true);
    expect(ancestorsAllow('http://www.club.example', 'www.club.example', target)).toBe(false);
  });

  it('says why an iframe stays empty on this host', async () => {
    expect(await checkEmbed('https://unknown.example/x', 'www.example.com', [])).toMatchObject({ verdict: 'host_not_allowed' });
    const allowed = ['bar.example.org'];
    expect(await checkEmbed('https://bar.example.org/top', 'site.sites.example.net', allowed, respond({ 'content-security-policy': 'frame-ancestors https://www.club.example' })))
      .toMatchObject({ verdict: 'frame_ancestors', frame_ancestors: 'https://www.club.example', message: expect.stringContaining('test there') });
    expect(await checkEmbed('https://bar.example.org/top', 'www.club.example', allowed, respond({ 'content-security-policy': 'frame-ancestors https://www.club.example', 'x-frame-options': 'DENY' })))
      .toMatchObject({ verdict: 'ok' });
    expect(await checkEmbed('https://bar.example.org/top', 'www.club.example', allowed, respond({ 'x-frame-options': 'SAMEORIGIN' }))).toMatchObject({ verdict: 'x_frame_options' });
    expect(await checkEmbed('https://bar.example.org/top', 'www.club.example', allowed, respond({}, 404))).toMatchObject({ verdict: 'http_status', http_status: 404 });
    expect(await checkEmbed('https://bar.example.org/top', 'www.club.example', allowed, vi.fn(async () => { throw new Error('offline'); }) as unknown as typeof fetch))
      .toMatchObject({ verdict: 'unreachable' });
    expect(await checkEmbed('https://bar.example.org/top', 'www.club.example', allowed, respond({}))).toMatchObject({ verdict: 'ok', x_frame_options: null, frame_ancestors: null });
  });
});

describe('checkPublicationEmbeds', () => {
  it('reads each address once, bounded, and reports nothing for a publication without iframes', async () => {
    expect(await checkPublicationEmbeds({ pages: [] }, 'www.example.com')).toBeNull();
    const pages = Array.from({ length: MAX_EMBED_CHECKS + 2 }, (_, i) => ({ id: `p${i}`, path: `/p${i}/`, status: 'published', blocks: [embed(`<iframe src="https://www.youtube.com/embed/${i}"></iframe>`)] }));
    const fetchImpl = respond({});
    const report = await checkPublicationEmbeds({ pages, settings: { iframe_allowed_hosts: [] } }, 'www.example.com', { fetchImpl, now: () => new Date('2026-12-15T00:00:00Z') });
    expect(report).toMatchObject({ checked_at: '2026-12-15T00:00:00.000Z', host: 'www.example.com', omitted: 2 });
    expect(report!.embeds).toHaveLength(MAX_EMBED_CHECKS);
    expect(fetchImpl).toHaveBeenCalledTimes(MAX_EMBED_CHECKS);
  });
});
