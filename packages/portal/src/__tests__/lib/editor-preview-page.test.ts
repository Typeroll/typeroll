import { describe, it, expect, beforeEach } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import type { SiteVersion } from '@typeroll/shared';
import { pickPreviewCandidate } from '../../lib/editor-preview-page';

const ORG = 'testorg';
const SITE = 'mysite';
const ctx = { orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID };

async function setup(): Promise<void> {
  makeTmpFixtures();
  await resetDatastore();
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), {
    name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false,
  } satisfies Partial<SiteVersion>);
}

async function seedPage(id: string, fields: Record<string, unknown>): Promise<void> {
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(`${paths.pages(ORG, SITE, MAIN_VERSION_ID)}/${id}`, {
    title: id, slug: id, content_mode: 'blocks', status: 'published', blocks: [], ...fields,
  });
}

describe('pickPreviewCandidate', () => {
  it('prefers the home page, then published pages, by title', () => {
    const page = (id: string, status: 'draft' | 'published', path = `/${id}`) => ({ page: { id, title: id, status }, path });
    expect(pickPreviewCandidate([page('zeta', 'published'), page('alpha', 'draft'), page('beta', 'published')])?.page.id).toBe('beta');
    expect(pickPreviewCandidate([page('beta', 'published'), page('home', 'draft', '/')])?.page.id).toBe('home');
    expect(pickPreviewCandidate([])).toBeNull();
  });
});

describe('editor preview pages', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('previews a header or footer on the home page', async () => {
    await setup();
    await seedPage('about', {});
    await seedPage('home', { title: 'Home', slug: 'home', path: '/' });
    const { globalBlockPreviewPage } = await import('../../lib/editor-preview-page');
    expect(await globalBlockPreviewPage(ctx, { id: 'header', kind: 'header' }))
      .toEqual({ url: `/api/sites/${SITE}/preview/browse/`, title: 'Home', path: '/' });
  });

  it('previews a free global block on a page that places it, and nothing when none does', async () => {
    await setup();
    await seedPage('home', { path: '/' });
    await seedPage('pricing', { blocks: [{ id: 'ref', type: 'core/global_block', data: { global_block_id: 'cta' } }] });
    const { globalBlockPreviewPage } = await import('../../lib/editor-preview-page');
    expect(await globalBlockPreviewPage(ctx, { id: 'cta', kind: 'free' }))
      .toMatchObject({ url: `/api/sites/${SITE}/preview/browse/pricing`, path: '/pricing' });
    expect(await globalBlockPreviewPage(ctx, { id: 'unused', kind: 'free' })).toBeNull();
  });

  it('previews a template on a page that uses it', async () => {
    await setup();
    await seedPage('home', { path: '/' });
    await seedPage('story', { template: 'article' });
    const { templatePreviewPage } = await import('../../lib/editor-preview-page');
    expect(await templatePreviewPage(ctx, 'article')).toMatchObject({ path: '/story', title: 'story' });
    expect(await templatePreviewPage(ctx, 'landing')).toBeNull();
  });
});
