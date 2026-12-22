import { beforeEach, describe, expect, it, vi } from 'vitest';

const settings = vi.fn();
const fonts = vi.fn();
vi.mock('../../lib/version-store', () => ({ vstore: { settings: (...args: unknown[]) => settings(...args), blockTypes: async () => [] } }));
vi.mock('../../lib/fonts/font-library', () => ({ listSiteFonts: (...args: unknown[]) => fonts(...args) }));

import { buildCoreBlockRegistry } from '@typeroll/shared';
import { singleBlockWriteWarnings, treeWriteWarnings } from '../../lib/block-write-warnings';

const ctx = { orgId: 'org', siteId: 'site', versionId: 'main' };
const registry = buildCoreBlockRegistry();
const tree = (data: Record<string, unknown>) => [{ id: 'header', type: 'core/container', data: {}, children: [{ id: 'links', type: 'core/navigation_links', data }] }];
const codes = (warnings: Array<{ code: string }>) => warnings.filter(warning => warning.code === 'navigation_heading_font_small');

beforeEach(() => { settings.mockReset().mockResolvedValue({ fonts: { heading: 'Oswald', body: 'Inter' } }); fonts.mockReset().mockResolvedValue([]); });

describe('menu links in a narrow heading font', () => {
  it('warns on a tree write', async () => {
    expect(codes(await treeWriteWarnings(ctx, tree({ font: 'heading', font_size_px: 16 }), registry))).toEqual([expect.objectContaining({
      block_id: 'links', path: 'blocks[0].children[0].data.font', message: expect.stringContaining('"Oswald", a narrow face, at 16px'),
    })]);
  });

  it('uses the width class of an uploaded family', async () => {
    settings.mockResolvedValue({ fonts: { heading: 'Brand Sans', body: 'Inter' } });
    expect(codes(await treeWriteWarnings(ctx, tree({ font: 'heading' }), registry))).toEqual([]);
    fonts.mockResolvedValue([{ family: 'Brand Sans', weight: 400, width_class: 3 }]);
    expect(codes(await treeWriteWarnings(ctx, tree({ font: 'heading' }), registry))).toHaveLength(1);
  });

  it('reads no fonts for a tree without such links, and never warns when they cannot be read', async () => {
    await treeWriteWarnings(ctx, tree({ font: 'body' }), registry);
    expect(fonts).not.toHaveBeenCalled();
    fonts.mockRejectedValue(new Error('unavailable'));
    expect(codes(await treeWriteWarnings(ctx, tree({ font: 'heading' }), registry))).toEqual([]);
  });

  it('warns on a single-block write that chooses the font or the size, not on unrelated edits', async () => {
    const write = (stored: Record<string, unknown>, data: Record<string, unknown>) =>
      singleBlockWriteWarnings(ctx, [{ id: 'links', type: 'core/navigation_links', data: stored }], 'links', { data }, registry);
    expect(codes(await write({}, { font: 'heading' }))).toEqual([expect.objectContaining({ path: 'links.data.font' })]);
    expect(codes(await write({ font: 'heading', font_size_px: 28 }, { font_size_px: 15 }))).toHaveLength(1);
    expect(codes(await write({ font: 'heading' }, { direction: 'row' }))).toEqual([]);
  });
});
