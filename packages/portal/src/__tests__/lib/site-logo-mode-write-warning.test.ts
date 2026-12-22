import { beforeEach, describe, expect, it, vi } from 'vitest';

const settings = vi.fn();
vi.mock('../../lib/version-store', () => ({ vstore: { settings: (...args: unknown[]) => settings(...args), blockTypes: async () => [] } }));

import { buildCoreBlockRegistry } from '@typeroll/shared';
import { singleBlockWriteWarnings, treeWriteWarnings } from '../../lib/block-write-warnings';

const ctx = { orgId: 'org', siteId: 'site', versionId: 'main' };
const registry = buildCoreBlockRegistry();
const header = [{ id: 'header', type: 'core/container', data: {}, children: [{ id: 'logo', type: 'template/site_logo', data: { mode: 'image_and_text', text: 'Northfield FC' } }] }];

beforeEach(() => settings.mockReset());

describe('Site logo image and text write warnings', () => {
  it('warns on a tree write for a site below render version 37', async () => {
    settings.mockResolvedValue({ render_version: 36 });
    const warnings = await treeWriteWarnings(ctx, header, registry);
    expect(warnings).toEqual(expect.arrayContaining([expect.objectContaining({
      code: 'site_logo_mode_unavailable', block_id: 'logo', path: 'blocks[0].children[0].data.mode',
    })]));
  });

  it('stays quiet from render version 37', async () => {
    settings.mockResolvedValue({ render_version: 37 });
    const warnings = await treeWriteWarnings(ctx, header, registry);
    expect(warnings.some(w => w.code === 'site_logo_mode_unavailable')).toBe(false);
  });

  it('warns when a single-block write chooses the mode on an older site, and not on unrelated edits', async () => {
    settings.mockResolvedValue({ render_version: 20 });
    const blocks = [{ id: 'logo', type: 'template/site_logo', data: { mode: 'image' } }];
    const warnings = await singleBlockWriteWarnings(ctx, blocks, 'logo', { data: { mode: 'image_and_text' } }, registry);
    expect(warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'site_logo_mode_unavailable', path: 'logo.data.mode' })]));
    const later = await singleBlockWriteWarnings(ctx, [{ id: 'logo', type: 'template/site_logo', data: { mode: 'image_and_text' } }], 'logo', { data: { text: 'GIF' } }, registry);
    expect(later.some(w => w.code === 'site_logo_mode_unavailable')).toBe(false);
  });
});
