import { beforeEach, describe, expect, it, vi } from 'vitest';

const settings = vi.fn();
vi.mock('../../lib/version-store', () => ({ vstore: { settings: (...args: unknown[]) => settings(...args), blockTypes: async () => [] } }));

import { blockedIframeSources, buildCoreBlockRegistry, embedIframeHostMessage } from '@typeroll/shared';
import { singleBlockWriteWarnings, treeWriteWarnings } from '../../lib/block-write-warnings';

// F038: an Embed with an OpenStreetMap iframe showed an empty 320px box on the
// published site, also after "Accept all". The consent runtime worked; the
// sanitizer dropped the src because www.openstreetmap.org is not an allowed
// iframe host. Writes now say so.
const ctx = { orgId: 'org', siteId: 'site', versionId: 'main' };
const registry = buildCoreBlockRegistry();
const osm = '<iframe title="Karta" width="100%" height="320" src="https://www.openstreetmap.org/export/embed.html?bbox=18.06%2C59.31&amp;layer=mapnik"></iframe>';
const google = '<iframe src="https://www.google.com/maps/embed?pb=x" title="Map"></iframe>';

beforeEach(() => settings.mockReset());

describe('blockedIframeSources', () => {
  it('names iframes on hosts the sanitizer does not allow', () => {
    expect(blockedIframeSources(osm)).toEqual([{ src: 'https://www.openstreetmap.org/export/embed.html?bbox=18.06%2C59.31&layer=mapnik', host: 'www.openstreetmap.org' }]);
    expect(blockedIframeSources(google)).toEqual([]);
    expect(blockedIframeSources('<iframe src="//player.vimeo.com/video/1"></iframe>')).toEqual([]);
  });

  it('allows the site\'s own hosts and reports relative addresses', () => {
    expect(blockedIframeSources(osm, ['www.openstreetmap.org'])).toEqual([]);
    expect(blockedIframeSources('<iframe src="/map.html"></iframe>')).toEqual([{ src: '/map.html', host: null }]);
    expect(blockedIframeSources('<iframe></iframe><p>no iframe src</p>')).toEqual([]);
    expect(blockedIframeSources(undefined)).toEqual([]);
  });
});

describe('embed iframe host write warnings', () => {
  it('warns on a tree write with a blocked host, once per host', async () => {
    settings.mockResolvedValue({ cookie_consent: { enabled: true } });
    const tree = [{ id: 'sec', type: 'core/section', data: {}, children: [{ id: 'map', type: 'core/embed', data: { html: osm + osm, consent: 'optional' } }] }];
    const warnings = (await treeWriteWarnings(ctx, tree, registry)).filter(w => w.code === 'embed_iframe_host_blocked');
    expect(warnings).toEqual([{
      code: 'embed_iframe_host_blocked', block_id: 'map', block_type: 'core/embed', key: 'html',
      path: 'blocks[0].children[0].data.html', message: embedIframeHostMessage('www.openstreetmap.org'),
    }]);
    expect(warnings[0]!.message).toMatch(/Site settings → Advanced → Additional iframe hosts/);
  });

  it('stays quiet for an allowed or site-added host', async () => {
    settings.mockResolvedValue({ iframe_allowed_hosts: ['www.openstreetmap.org'] });
    const tree = [{ id: 'a', type: 'core/embed', data: { html: osm } }, { id: 'b', type: 'core/embed', data: { html: google } }];
    expect((await treeWriteWarnings(ctx, tree, registry)).some(w => w.code === 'embed_iframe_host_blocked')).toBe(false);
  });

  it('warns when a single-block write sets the html, not on unrelated writes', async () => {
    settings.mockResolvedValue({});
    const blocks = [{ id: 'map', type: 'core/embed', data: { html: osm } }];
    const warnings = await singleBlockWriteWarnings(ctx, blocks, 'map', { data: { html: osm } }, registry);
    expect(warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'embed_iframe_host_blocked', path: 'map.data.html' })]));
    const later = await singleBlockWriteWarnings(ctx, blocks, 'map', { data: { consent_placeholder: 'Karta' } }, registry);
    expect(later.some(w => w.code === 'embed_iframe_host_blocked')).toBe(false);
  });
});
