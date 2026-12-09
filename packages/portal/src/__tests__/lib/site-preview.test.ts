import { describe, expect, it, vi } from 'vitest';
import { SITE_PREVIEW_BRANCH } from '../../../../../scripts/lib/static-publication.mjs';
import { previewTargetId, publicationAddressLabel, pruneReplacedSitePreviews, SITE_PREVIEW_TARGET } from '../../lib/publishing/site-preview';

const root = '/accounts/account/pages/projects/project';
const currentId = '11111111-1111-4111-8111-111111111111';
const previousId = '22222222-2222-4222-8222-222222222222';
const deployment = {
  id: currentId, project_name: 'project', environment: 'preview', created_on: '2026-12-03T00:00:00Z',
  deployment_trigger: { metadata: { branch: SITE_PREVIEW_BRANCH } },
  latest_stage: { name: 'deploy', status: 'success' },
  aliases: ['https://version-typeroll--preview.project.pages.dev'],
};
const previous = { ...deployment, id: previousId, created_on: '2026-12-01T00:00:00Z', aliases: null };

describe('shared site previews', () => {
  it('uses the same address and publication lease across CMS versions', () => {
    expect(publicationAddressLabel('site-name', 'december')).toBe('preview-site-name');
    expect(publicationAddressLabel('site-name', 'redesign')).toBe('preview-site-name');
    expect(publicationAddressLabel('site-name', 'main')).toBe('site-name');
    expect(previewTargetId('december')).toBe(SITE_PREVIEW_TARGET);
    expect(previewTargetId('redesign', { branch: SITE_PREVIEW_BRANCH })).toBe(SITE_PREVIEW_TARGET);
    expect(previewTargetId('redesign', { branch: 'version-redesign' })).toBe('redesign');
    expect(previewTargetId('main')).toBe('main');
  });

  it('only removes older unaliased deployments on the same preview branch and project', async () => {
    const provider = vi.fn(async (_route: string, _options?: unknown) => undefined as unknown)
      .mockResolvedValueOnce(deployment)
      .mockResolvedValueOnce([
        deployment, previous,
        { ...previous, id: '33333333-3333-4333-8333-333333333333', environment: 'production' },
        { ...previous, id: '44444444-4444-4444-8444-444444444444', project_name: 'another-project' },
        { ...previous, id: '55555555-5555-4555-8555-555555555555', aliases: ['https://example.test'] },
        { ...previous, id: '66666666-6666-4666-8666-666666666666', created_on: '2026-12-04T00:00:00Z' },
        { ...previous, id: '77777777-7777-4777-8777-777777777777', deployment_trigger: { metadata: { branch: 'version-redesign' } } },
      ]);
    const lease = vi.fn(async () => {});
    await pruneReplacedSitePreviews(provider, root, 'project', currentId, lease);
    expect(provider.mock.calls.slice(2)).toEqual([[root + '/deployments/' + previousId, { method: 'DELETE', missing: true }]]);
    expect(lease).toHaveBeenCalledOnce();
  });

  it('keeps the previous deployment if the replacement has not taken the branch address', async () => {
    const provider = vi.fn().mockResolvedValueOnce({ ...deployment, aliases: [] });
    await pruneReplacedSitePreviews(provider, root, 'project', currentId, vi.fn());
    expect(provider).toHaveBeenCalledOnce();
  });

  it('keeps previous deployments if the publishing lease was lost', async () => {
    const provider = vi.fn().mockResolvedValueOnce(deployment).mockResolvedValueOnce([previous]);
    const assertLease = vi.fn().mockRejectedValueOnce(new Error('lease lost'));
    await expect(pruneReplacedSitePreviews(provider, root, 'project', currentId, assertLease)).rejects.toThrow('lease lost');
    expect(provider).toHaveBeenCalledTimes(2);
  });
});
