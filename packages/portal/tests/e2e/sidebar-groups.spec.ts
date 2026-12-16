import { test, expect, type Page } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { DEFAULT_SITE, e2eStore } from './helpers/store';

const site = '/app/sites/default';
const nav = (page: Page) => page.getByRole('navigation', { name: 'Main navigation' });
const group = (page: Page, name: string) => nav(page).getByRole('group', { name, exact: true });
const linkNames = (page: Page, name: string) => group(page, name).getByRole('link').allInnerTexts();
const ORANGE = 'rgb(245, 158, 11)';
// Light pages use a darker amber so the ring keeps 3:1 contrast.
const DARK_AMBER = 'rgb(180, 83, 9)';

test('a site\'s navigation has Content, Design and Website groups, keeps every link and fades where it goes on', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoReady(page, `${site}/pages`);
  expect(await linkNames(page, 'Content')).toEqual(['Pages', 'Media', 'Forms', 'Menus', 'Categories and tags', 'Site fields', 'Snippets', 'Workflows']);
  expect((await linkNames(page, 'Design')).slice(0, 6)).toEqual(['Page templates', 'Global blocks', 'Block types', 'Fonts', 'Styles', 'Packages']);
  expect((await linkNames(page, 'Website')).slice(0, 5)).toEqual(['Site settings', 'Publishing', 'Notebook', 'Redirects', 'Migration']);
  await expect(nav(page).getByRole('link', { name: 'Overview', exact: true })).toHaveAttribute('href', site);
  await expect(group(page, 'Website').getByRole('link', { name: 'Publishing', exact: true })).toHaveAttribute('href', `${site}/settings?section=publishing`);
  // Media, one of the most used places, is on screen without scrolling.
  await expect(group(page, 'Content').getByRole('link', { name: 'Media', exact: true })).toBeInViewport();
  await expect(group(page, 'Content').getByRole('link', { name: 'Pages', exact: true })).toHaveAttribute('aria-current', 'page');

  // Every link of the former flat list is still there.
  const hrefs = await nav(page).getByRole('link').evaluateAll(links => links.map(link => link.getAttribute('href')));
  for (const path of ['', '/pages', '/forms', '/partials', '/menus', '/taxonomies', '/site-fields', '/snippets', '/fonts', '/styles', '/blocks', '/templates', '/packages', '/media', '/notebook', '/redirects', '/migration', '/workflows', '/settings', '/settings/extensions']) {
    expect(hrefs, path).toContain(`${site}${path}`);
  }
  for (const href of ['/app/settings', '/app/settings/members', '/app/settings/ai-connections', '/app/settings/api-keys', '/app/developer']) expect(hrefs).toContain(href);

  // Every Account link has its icon, AI connections included, so the labels line up.
  for (const link of await group(page, 'Account').getByRole('link').all()) await expect(link.locator('.app-sidebar__link-icon svg')).toHaveCount(1);
  const accountIcons = await group(page, 'Account').locator('.app-sidebar__link-icon').evaluateAll(icons => icons.map(icon => Math.round(icon.getBoundingClientRect().left)));
  expect(new Set(accountIcons).size).toBe(1);

  // The list is longer than the window: a fade at the bottom, none at the top until scrolled.
  const list = nav(page);
  await expect(list).toHaveAttribute('data-fade-bottom', '');
  await expect(list).not.toHaveAttribute('data-fade-top', '');
  await page.screenshot({ path: info.outputPath('sidebar-1440.png') });
  await list.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(list).toHaveAttribute('data-fade-top', '');
  await expect(list).not.toHaveAttribute('data-fade-bottom', '');
});

test('the Website group marks Site settings or its Publishing section, also when the section changes in the page', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoReady(page, `${site}/settings?section=publishing`);
  const website = group(page, 'Website');
  const settings = website.getByRole('link', { name: 'Site settings', exact: true });
  const publishing = website.getByRole('link', { name: 'Publishing', exact: true });
  await expect(publishing).toHaveAttribute('aria-current', 'page');
  await expect(settings).not.toHaveAttribute('aria-current', 'page');
  // The current page's link starts in view, even far down the list.
  await expect(publishing).toBeInViewport();

  await page.getByRole('navigation', { name: 'Site settings sections' }).getByRole('link', { name: 'General', exact: true }).click();
  await expect(settings).toHaveAttribute('aria-current', 'page');
  await expect(publishing).not.toHaveAttribute('aria-current', 'page');
  await publishing.click();
  await expect(page).toHaveURL(/section=publishing$/);
  await expect(publishing).toHaveAttribute('aria-current', 'page');
});

test('keyboard focus has one amber ring: bright on the dark sidebar and menu, darker on the light page', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoReady(page, `${site}/templates`);
  const pages = nav(page).getByRole('link', { name: 'Pages', exact: true });
  await pages.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(pages).toBeFocused();
  expect(await pages.evaluate(element => getComputedStyle(element).outlineColor)).toBe(ORANGE);

  const switcher = page.getByRole('button', { name: /^Organization\b/ });
  await switcher.focus();
  await page.keyboard.press('Enter');
  const current = page.getByRole('listbox', { name: 'Organizations', exact: true }).getByRole('option', { selected: true });
  await expect(current).toBeFocused();
  expect(await current.evaluate(element => getComputedStyle(element).outlineColor)).toBe(ORANGE);
  await page.keyboard.press('Escape');
  await expect(switcher).toBeFocused();
  expect(await switcher.evaluate(element => getComputedStyle(element).outlineColor)).toBe(ORANGE);

  const onPage = page.locator('main').locator('a[href], button').first();
  await onPage.focus();
  expect(await onPage.evaluate(element => getComputedStyle(element).outlineColor)).toBe(DARK_AMBER);
});

test('the phone drawer shows the groups, fades at its bottom edge and keeps Close and Sign out', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoReady(page, `${site}/media`);
  await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
  const close = page.getByRole('button', { name: 'Close navigation', exact: true });
  await expect(close).toBeFocused();
  await expect.poll(() => page.locator('.app-sidebar').evaluate(element => element.getBoundingClientRect().left)).toBe(0);
  await expect(group(page, 'Content').getByRole('link', { name: 'Media', exact: true })).toHaveAttribute('aria-current', 'page');
  const drawer = page.locator('.app-sidebar__scroll');
  await expect(drawer).toHaveAttribute('data-fade-bottom', '');
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeInViewport();
  await page.screenshot({ path: info.outputPath('drawer-390.png') });
  await drawer.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(drawer).not.toHaveAttribute('data-fade-bottom', '');
  await expect(group(page, 'Account').getByRole('link', { name: 'Developer', exact: true })).toBeInViewport();
  await close.click();
  await expect(page.getByRole('button', { name: 'Open navigation', exact: true })).toHaveAttribute('aria-expanded', 'false');
});

test('Site settings sections have one Save changes button (Publishing keeps a named domain button), and Access & AI saves AI block scripts with it', async ({ page }) => {
  const siteDoc = DEFAULT_SITE;
  const original = await e2eStore.read(siteDoc);
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await gotoReady(page, `${site}/settings?section=general`);
    const saveButtons = page.getByRole('button', { name: /^Save/ });
    await expect(saveButtons).toHaveText(['Save changes']);
    for (const section of ['Design', 'SEO', 'Integrations', 'Advanced']) {
      await page.getByRole('navigation', { name: 'Site settings sections' }).getByRole('link', { name: section, exact: true }).click();
      await expect(saveButtons).toHaveText(['Save changes']);
    }
    // Publishing saves its Preview address with Save changes; its domains, when shown, have their own named button.
    await page.getByRole('navigation', { name: 'Site settings sections' }).getByRole('link', { name: 'Publishing', exact: true }).click();
    await expect(page.locator('#settings-save-bar')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toHaveCount(1);

    await page.getByRole('navigation', { name: 'Site settings sections' }).getByRole('link', { name: 'Access & AI', exact: true }).click();
    await expect(saveButtons).toHaveText(['Save changes']);
    const flag = page.getByRole('checkbox', { name: 'Allow AI to write block scripts', exact: true });
    const before = await flag.isChecked();
    await flag.setChecked(!before);
    await expect(page.locator('#settings-save-status')).toContainText('Unsaved changes');
    await saveButtons.click();
    await expect(page.locator('#settings-save-status')).toHaveText(/^Saved\./);
    await expect.poll(async () => (await e2eStore.read(siteDoc)).ai_scripts_enabled === true).toBe(!before);
    await page.reload();
    await expect(flag).toBeChecked({ checked: !before });
  } finally {
    await e2eStore.set(siteDoc, original);
  }
});
