import { test, expect } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, e2eStore } from './helpers/store';

// A record of a content type with an address prefix (/articles/{slug}) has no
// stored path when it was imported. The editor canvas must open it at its
// content-type address, not at its bare slug.
test('the editor opens a record without a stored path at its content-type address', async ({ page }, info) => {
  const typeId = `prefixed-articles-${info.project.name}`;
  const id = `prefixed-record-${info.project.name}`;
  const typeFile = `${DEFAULT_MAIN}/content_types/${typeId}`;
  const pageFile = `${DEFAULT_MAIN}/pages/${id}`;
  await e2eStore.set(typeFile, { id: typeId, name: typeId, label_singular: 'Article', label_plural: 'Articles',
    route_template: '/prefixed-articles/{slug}', fields: [] });
  await e2eStore.set(pageFile, { id, title: 'Prefixed record', slug: id, status: 'published', content_type: typeId,
    content_mode: 'blocks', blocks: [{ id: 'heading', type: 'core/heading', data: { text: 'Record body heading', level: 'h2' } }] });
  try {
    await gotoReady(page, `/app/sites/default/pages/${id}`);
    const canvas = page.locator('iframe').first();
    await expect(canvas).toHaveAttribute('src', new RegExp(`/preview/browse/prefixed-articles/${id}(\\?|$)`));
    await expect(page.frameLocator('iframe').first().getByText('Record body heading')).toBeVisible();
    await expect(page.frameLocator('iframe').first().getByText(/No page at/)).toHaveCount(0);
  } finally {
    await e2eStore.delete(pageFile);
    await e2eStore.delete(typeFile);
  }
});
