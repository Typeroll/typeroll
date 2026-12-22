import { test, expect } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, e2eStore } from './helpers/store';

// A record without a page of its own has no preview. Its form links to the
// pages that show it, says why a list leaves it out, and says when none does.
test('a record without its own page shows where it appears', async ({ page }, info) => {
  const scope = info.project.name;
  const typeId = `matches-${scope}`, matchId = `home-game-${scope}`, fixturesId = `fixtures-${scope}`, archiveId = `opening-${scope}`;
  const docs: Array<[string, Record<string, unknown>]> = [
    [`${DEFAULT_MAIN}/content_types/${typeId}`, { id: typeId, name: typeId, label_singular: 'Match', label_plural: 'Matches', route_template: '', fields: [{ name: 'opponent', label: 'Opponent', type: 'text' }] }],
    [`${DEFAULT_MAIN}/pages/first-${matchId}`, { id: `first-${matchId}`, title: 'First game', slug: `first-${matchId}`, status: 'published', content_type: typeId, content_mode: 'blocks', blocks: [], fields: {}, sort_order: 1 }],
    [`${DEFAULT_MAIN}/pages/${matchId}`, { id: matchId, title: 'Home game', slug: matchId, status: 'published', content_type: typeId, content_mode: 'blocks', blocks: [], fields: { opponent: 'Rivals' }, sort_order: 2 }],
  ];
  const lists: typeof docs = [
    [`${DEFAULT_MAIN}/pages/${fixturesId}`, { id: fixturesId, title: 'Fixtures', slug: fixturesId, status: 'published', content_type: 'page', content_mode: 'blocks', blocks: [{ id: 'list', type: 'core/page_list', data: { content_type: typeId } }] }],
    [`${DEFAULT_MAIN}/pages/${archiveId}`, { id: archiveId, title: 'Season opening', slug: archiveId, status: 'published', content_type: 'page', content_mode: 'blocks', blocks: [{ id: 'list', type: 'core/page_list', data: { content_type: typeId, limit: 1, sort_by: 'sort_order', sort_order: 'asc' } }] }],
  ];
  for (const [path, doc] of docs) await e2eStore.set(path, doc);
  const panel = page.getByRole('region', { name: 'Where it is shown' });
  const screenshot = async (name: string) => {
    await panel.scrollIntoViewIfNeeded();
    if (process.env.TYPEROLL_E2E_SCREENSHOTS) await page.screenshot({ path: `${process.env.TYPEROLL_E2E_SCREENSHOTS}/record-${name}-${page.viewportSize()!.width}.png` });
  };
  try {
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await gotoReady(page, `/app/sites/default/pages/${matchId}`);
      await expect(panel).toContainText('No list on a page shows this match');
      await screenshot('empty');
    }
    for (const [path, doc] of lists) await e2eStore.set(path, doc);
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await gotoReady(page, `/app/sites/default/pages/${matchId}`);
      const places = panel.locator('[data-record-places] > li');
      await expect(places).toHaveCount(2);
      await expect(places.nth(0)).toContainText('Shown in a list.');
      await expect(places.nth(1)).toContainText('shows only the first ones in its order');
      await screenshot('places');
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    }
    const [preview] = await Promise.all([page.waitForEvent('popup'), panel.getByRole('link', { name: 'Fixtures' }).click()]);
    // The preview renders the site in a sandboxed frame.
    await expect(preview.frameLocator('iframe').first().getByText('Home game').first()).toBeVisible();
  } finally {
    for (const [path] of [...docs, ...lists]) await e2eStore.delete(path);
  }
});
