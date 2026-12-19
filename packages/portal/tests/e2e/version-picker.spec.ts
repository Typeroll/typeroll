import { test, expect } from '@playwright/test';
import { authenticatePersona } from './helpers/auth';
import { answerConfirmation, confirmation } from './helpers/confirm';
import { gotoReady } from './helpers/ready';
import { CORE_MAIN, CORE_SITE, e2eStore } from './helpers/store';

test('site navigation handles a published virtual Main alongside a branch', async ({ page }, testInfo) => {
  await authenticatePersona(page, 'owner');
  const branchDoc = `${CORE_SITE}/versions/a-version-picker-regression`;
  const originalMain = await e2eStore.get(CORE_MAIN);
  await e2eStore.setMany([
    [CORE_MAIN, { last_deployed_at: '2026-09-18T10:00:00.000Z', deploy_url: 'https://example.test' }],
    [branchDoc, { name: 'Version picker regression', kind: 'branch', base_version_id: 'main', robots_blocked: true, created_at: '2026-09-18T09:00:00.000Z' }],
  ]);
  try {
    for (const width of [375, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      const response = await gotoReady(page, '/app/sites/e2e-core-site');
      expect(response?.status()).toBe(200);
      await expect(page.getByRole('heading', { name: 'Typeroll E2E Core Site', exact: true })).toBeVisible();
      if (width < 768) await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
      await page.getByRole('button', { name: 'Version Main', exact: true }).click();
      await expect(page.getByRole('listbox', { name: 'Switch version' }).getByRole('option').first()).toContainText('Main');
      await expect(page.getByRole('listbox', { name: 'Switch version' }).getByRole('option').first()).toContainText('production');
      await expect(page.getByRole('option', { name: /Version picker regression/ })).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`published-main-navigation-${width}.png`), animations: 'disabled' });
    }
  } finally {
    if (originalMain) await e2eStore.set(CORE_MAIN, originalMain); else await e2eStore.delete(CORE_MAIN);
    await e2eStore.deleteTree(branchDoc);
  }
});

test('branch actions look like the rest of the menu', async ({ page, context }) => {
  await authenticatePersona(page, 'owner');
  const branchDoc = `${CORE_SITE}/versions/a-version-actions`;
  await e2eStore.set(branchDoc, { name: 'Version actions', kind: 'branch', base_version_id: 'main', robots_blocked: true, created_at: '2026-11-02T09:00:00.000Z' });
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    const response = await gotoReady(page, '/app/sites/e2e-core-site');
    expect(response?.status()).toBe(200);
    await context.addCookies([{ name: 'typeroll_version', value: 'a-version-actions', url: new URL(page.url()).origin }]);
    await gotoReady(page, '/app/sites/e2e-core-site');
    await page.getByRole('button', { name: /^Version Version actions/ }).click();
    const promote = page.getByRole('button', { name: 'Promote to main…' });
    const reset = page.getByRole('button', { name: 'Reset from main…' });
    const newBranch = page.getByRole('link', { name: 'New branch' });
    const look = (button: typeof promote) => button.evaluate(element => {
      const style = getComputedStyle(element);
      return { border: `${style.borderTopStyle} ${style.borderLeftStyle}`, background: style.backgroundColor, font: `${style.fontSize} ${style.fontWeight}`, width: (element as HTMLElement).offsetWidth, cursor: style.cursor };
    });
    const expected = { ...await look(newBranch) };
    for (const button of [promote, reset]) {
      await expect(button).toBeVisible();
      // The same menu row as "New branch": dashed top rule, no button chrome, full width.
      expect(await look(button)).toEqual(expected);
      expect(expected.border).toBe('dashed none');
      expect(await button.locator('.vp__action-icon').evaluate(icon => getComputedStyle(icon).borderTopStyle)).toBe('solid');
    }
  } finally {
    await e2eStore.deleteTree(branchDoc);
  }
});

test('a new branch is a page of its own, returns where the person was and is deleted after a confirmation', async ({ page, context }, testInfo) => {
  await authenticatePersona(page, 'owner');
  await page.setViewportSize({ width: 390, height: 844 });
  const menu = async () => {
    await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
    await page.getByRole('button', { name: /^Version / }).click();
  };
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  const created: string[] = [];
  try {
    await context.clearCookies({ name: 'typeroll_version' });
    await gotoReady(page, '/app/sites/e2e-core-site/pages?q=home');
    await menu();
    await page.getByRole('link', { name: 'New branch' }).click();
    await expect(page).toHaveURL(/\/branches\/new\?return=/);
    await expect(page.getByRole('heading', { name: 'New branch', level: 1 })).toBeVisible();
    await expect(page.locator('[data-branch-base]')).toHaveText('Main');
    await expect(page.getByLabel('Name')).toBeFocused();
    // The form fits above a phone's open keyboard.
    await page.setViewportSize({ width: 390, height: 430 });
    expect(await fits()).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('new-branch-keyboard.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    // Reloadable, and Back and Cancel return to the page the menu was open on.
    await page.reload();
    await page.getByRole('link', { name: 'Cancel' }).click();
    await expect(page).toHaveURL(/\/pages\?q=home$/);

    await menu();
    await page.getByRole('link', { name: 'New branch' }).click();
    await page.locator('astro-island:not([ssr]) form.form-page').waitFor();
    await page.getByRole('button', { name: 'Create branch' }).click();
    await expect(page.getByRole('alert')).toHaveText('Enter a name for the branch.');
    await page.getByLabel('Name').fill('E2E form branch');
    await page.getByRole('button', { name: 'Create branch' }).click();
    await expect(page).toHaveURL(/\/pages\?q=home$/);
    const version = (await context.cookies()).find(cookie => cookie.name === 'typeroll_version')!.value;
    expect(version).not.toBe('main');
    created.push(`${CORE_SITE}/versions/${version}`);
    await menu();
    await expect(page.getByRole('button', { name: /^Version E2E form branch/ })).toBeVisible();

    // Nothing differs yet, so there is nothing to ask about.
    await page.getByRole('button', { name: 'Promote to main…' }).click();
    await expect(page.locator('.vp__error')).toHaveText('This branch has no changes compared with Main.');

    await e2eStore.set(`${created[0]}/pages/e2e-branch-only`, { id: 'e2e-branch-only', title: 'Only on the branch', slug: 'e2e-branch-only', status: 'draft', content_mode: 'blocks', blocks: [] });
    await page.getByRole('button', { name: 'Reset from main…' }).click();
    await expect(confirmation(page)).toContainText('Pages: 1 added');
    // Escape answers no, and the menu is still there.
    await page.keyboard.press('Escape');
    await expect(confirmation(page)).toHaveCount(0);
    expect(await e2eStore.get(`${created[0]}/pages/e2e-branch-only`)).not.toBeNull();

    await page.getByRole('button', { name: 'Delete this branch…' }).click();
    await expect(confirmation(page).getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.screenshot({ path: testInfo.outputPath('delete-branch.png') });
    await answerConfirmation(page, 'Delete branch');
    await expect.poll(() => e2eStore.get(created[0]!)).toBeNull();
    await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Version Main', exact: true })).toBeVisible();
  } finally {
    await context.clearCookies({ name: 'typeroll_version' });
    if (created.length) await e2eStore.deleteTree(...created);
  }
});

test('people who may not manage branches switch versions but get no branch actions', async ({ page }) => {
  const branchDoc = `${CORE_SITE}/versions/a-version-reader`;
  await e2eStore.set(branchDoc, { name: 'Reader branch', kind: 'branch', base_version_id: 'main', robots_blocked: true, created_at: '2026-11-02T09:00:00.000Z' });
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await authenticatePersona(page, 'site_editor');
    await gotoReady(page, '/app/sites/e2e-core-site/pages');
    await page.getByRole('button', { name: 'Version Main', exact: true }).click();
    await expect(page.getByRole('option', { name: /Reader branch/ })).toBeVisible();
    await expect(page.getByRole('link', { name: 'New branch' })).toHaveCount(0);
    // The address answers like the API: back to the site.
    await page.goto('/app/sites/e2e-core-site/branches/new');
    await expect(page).not.toHaveURL(/branches/);
  } finally {
    await e2eStore.deleteTree(branchDoc);
  }
});
