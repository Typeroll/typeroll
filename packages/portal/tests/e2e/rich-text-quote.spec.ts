import { test, expect } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, e2eStore, PORTAL_ORIGIN } from './helpers/store';

// A quote is the same element whoever writes it, so an editor can change what
// an assistant wrote and the other way round.
test('Quote in the text editor makes and removes the same element that assistants write', async ({ page }, info) => {
  const id = `rich-text-quote-${info.project.name}`, doc = `${DEFAULT_MAIN}/pages/${id}`, wc = `/api/sites/default/working-copy/page/${id}`;
  const settingsDoc = `${DEFAULT_MAIN}/settings/default`;
  const original = await e2eStore.read(settingsDoc);
  await e2eStore.set(settingsDoc, { ...original, styles: [
    { id: 'quote', name: 'Quote', role: 'quote', targets: ['text'], base: { size: 'lg', italic: true } },
    { id: 'lead', name: 'Lead', role: 'lead', targets: ['text'], base: { size: 'lg' } },
  ] });
  await e2eStore.set(doc, { id, title: 'Quotes', slug: id, path: `/${id}/`, status: 'draft', content_mode: 'blocks', blocks: [
    { id: 'copy', type: 'core/prose', name: 'Copy', data: { html: '<p>First.</p><p class="s-quote">Second.</p><blockquote><p>Third.</p></blockquote>' } },
    { id: 'styled', type: 'core/prose', name: 'Styled', data: { style_id: 'quote', html: '<p>A whole block.</p>' } },
    { id: 'untouched', type: 'core/prose', name: 'Untouched', data: { html: '<p class="s-quote">Left alone.</p>' } },
  ] });
  const stored = async () => ((await (await page.request.get(wc)).json()) as { working_copy?: { fields?: { blocks?: Array<{ data: { html: string; style_id?: string | null } }> } } });
  const html = async () => JSON.stringify(await stored());
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoReady(page, `/app/sites/default/pages/${id}`);
    await page.getByRole('button', { name: 'Structure', exact: true }).click();
    await page.getByRole('button', { name: 'Edit Copy', exact: true }).click();
    const editor = page.getByRole('textbox', { name: 'Content', exact: true });
    const style = page.getByLabel('Paragraph style', { exact: true });

    // One Quote in the list; the site's Quote style is not a second one.
    await expect(style.locator('option', { hasText: 'Quote' })).toHaveCount(1);
    await editor.getByText('Third.').click();
    await expect(style).toHaveValue('quote');
    // Text saved in the older form is already the element when it is opened.
    await expect(editor.locator('blockquote > p', { hasText: 'Second.' })).toHaveCount(1);
    await expect(editor.locator('.s-quote')).toHaveCount(0);
    await editor.getByText('Second.').click();
    await expect(style).toHaveValue('quote');
    await editor.getByText('First.').click();
    await expect(style).toHaveValue('p');

    await style.selectOption('quote');
    await expect(editor.locator('blockquote > p', { hasText: 'First.' })).toHaveCount(1);
    await expect(style).toHaveValue('quote');
    await page.screenshot({ path: info.outputPath('quotes.png') });

    // Back to a paragraph; Return on an empty line also leaves a quote.
    await editor.getByText('Third.').click();
    await style.selectOption('p');
    await expect(editor.locator('blockquote', { hasText: 'Third.' })).toHaveCount(0);
    await editor.getByText('Second.').click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.type('After the quote.');
    await expect(editor.locator(':scope > p', { hasText: 'After the quote.' })).toHaveCount(1);
    await expect.poll(html).toContain('<blockquote><p>Second.</p></blockquote><p>After the quote.</p><p>Third.</p>');
    await expect(page.frameLocator('iframe[title="Preview"]').locator('blockquote', { hasText: 'First.' })).toBeVisible();

    // A Text block styled as a quote opens as the element, without Quote among its styles.
    await page.getByRole('button', { name: 'Edit Styled', exact: true }).click();
    const block = page.getByLabel('Style', { exact: true });
    await expect(block.locator('option', { hasText: 'Lead' })).toHaveCount(1);
    await expect(block.locator('option', { hasText: 'Quote' })).toHaveCount(0);
    await expect(editor.locator('blockquote > p', { hasText: 'A whole block.' })).toHaveCount(1);
    await editor.getByText('A whole block.').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Changed.');
    await expect.poll(html).toContain('<blockquote><p>A whole block. Changed.</p></blockquote>');
    const blocks = (await stored()).working_copy?.fields?.blocks ?? [];
    expect(blocks[1]?.data.style_id ?? null).toBeNull();
    // What nobody edits keeps its published look.
    expect(blocks[2]?.data.html).toBe('<p class="s-quote">Left alone.</p>');
  } finally {
    await page.goto('about:blank');
    await page.request.delete(wc, { headers: { Origin: PORTAL_ORIGIN } });
    await e2eStore.deleteTree(doc);
    await e2eStore.set(settingsDoc, original);
  }
});
