import { expect, type Locator, type Page } from '@playwright/test';

/** The portal's open confirmation (src/lib/confirm-dialog.ts). */
export const confirmation = (page: Page): Locator => page.locator('dialog[data-confirmation]');

/** Answer the open confirmation with the button that names the action, or with Cancel, and wait until it is gone. */
export async function answerConfirmation(page: Page, action: string | RegExp): Promise<void> {
  const dialog = confirmation(page);
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', typeof action === 'string' ? { name: action, exact: true } : { name: action }).click();
  await expect(dialog).toHaveCount(0);
}
