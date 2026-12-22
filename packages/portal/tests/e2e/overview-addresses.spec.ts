import { test, expect } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, e2eStore } from './helpers/store';

// UX audit F033/P032/I033: Recent pages listed records at /slug, not at their content-type address.
test('Overview lists recently edited records at their content-type address', async ({ page }, info) => {
  const typeId = `overview-news-${info.project.name}`;
  const id = `overview-record-${info.project.name}`;
  const typeFile = `${DEFAULT_MAIN}/content_types/${typeId}`;
  const pageFile = `${DEFAULT_MAIN}/pages/${id}`;
  await e2eStore.set(typeFile, { id: typeId, name: typeId, label_singular: 'News post', label_plural: 'News', route_template: '/overview-news/{slug}', fields: [] });
  // Edited last, so it is among the recent pages.
  await e2eStore.set(pageFile, { id, title: 'Overview record', slug: id, status: 'published', content_type: typeId, date_updated: '2099-01-01T00:00:00.000Z',
    content_mode: 'blocks', blocks: [] });
  try {
    await gotoReady(page, '/app/sites/default');
    const row = page.locator('li').filter({ has: page.getByRole('link', { name: 'Overview record', exact: true }) });
    await expect(row.locator('[data-page-address]')).toHaveText(`/overview-news/${id} · Not visible yet`);
    await gotoReady(page, '/app');
    await expect(page.locator('[data-site-address]').first()).not.toHaveText('No domain set');
  } finally {
    await e2eStore.delete(pageFile);
    await e2eStore.delete(typeFile);
  }
});
