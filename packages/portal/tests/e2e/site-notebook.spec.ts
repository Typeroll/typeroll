/**
 * The Site notebook in the portal: the owner arranges a notebook through the
 * session routes; the editor finds Notebook in the Website group, edits a
 * section of the brief, adds and supersedes a rule, and answers a Page's open
 * question beside the Page in the block editor; the viewer reads the
 * notebook and is offered nothing that changes it, and the server refuses
 * the viewer's write. Screenshots at 1440 and 390 pixels wide.
 */
import { test, expect, type Page } from '@playwright/test';
import { authenticatePersona } from './helpers/auth';
import { gotoReady } from './helpers/ready';
import { CORE_MAIN, CORE_SITE, PORTAL_ORIGIN, e2eStore } from './helpers/store';

const SITE = 'e2e-core-site';
const PAGE = 'e2e-notebook-page';
const headers = { Origin: PORTAL_ORIGIN };
const api = (path: string) => `/api/sites/${SITE}/records/notebook/${path}`;
const notebook = (kind: string) => `/app/sites/${SITE}/notebook?kind=${kind}`;

test.use({ deviceScaleFactor: 2 });

async function post(page: Page, path: string, data: Record<string, unknown>) {
  const response = await page.request.post(api(path), { headers, data });
  expect(response.status(), `${path}: ${await response.text()}`).toBe(201);
  return (await response.json()).record as { id: string; updated_at: string };
}

test('editors keep the notebook, viewers read it, and a Page shows its notes beside it', async ({ page }, info) => {
  await e2eStore.set(`${CORE_MAIN}/pages/${PAGE}`, {
    id: PAGE, title: 'Lunch menu', slug: PAGE, status: 'draft', content_type: 'page', content_mode: 'blocks',
    blocks: [{ id: 'intro', name: 'Intro', type: 'core/text', data: { text: 'Lunch is served from eleven.' } }],
  });
  try {
    // The owner arranges a notebook.
    await authenticatePersona(page, 'owner');
    const old = await post(page, 'rule', { data: { text: 'Prices always include VAT.', area: 'writing', approved_by: 'Maria Holm' } });
    await post(page, 'rule', { data: { text: 'Photos show real dishes, never stock images.', area: 'design', approved_by: 'Maria Holm' } });
    await post(page, 'decision', { data: { decision: 'One menu page per meal instead of a PDF.', reason: 'Readable on phones and findable in search.', scope: 'Menus' } });
    await post(page, 'question', { data: { text: 'Is the lunch menu the same on Sundays?', asked_of: 'Maria Holm' }, page_id: PAGE });
    await post(page, 'question', { data: { text: 'Which logo should the footer use?', asked_of: 'Maria Holm' } });
    await post(page, 'page_note', { data: { purpose: 'Show this week\'s lunch with prices; people check it on their phones before noon.', sources: ['https://bistro.example/lunch.pdf'], log: [{ date: '2026-12-14', text: 'Moved the prices next to each dish.' }] }, page_id: PAGE });
    await post(page, 'source', { data: { title: 'Price list 2026', url: 'https://bistro.example/prices', authority: 'primary', used_for: 'Every price on the Site' } });
    await post(page, 'log', { data: { summary: 'Imported the brief from the kickoff notes.' } });
    const voice = await page.request.patch(api('voice/default'), { headers, data: { section: 'Voice and tone', content: 'Warm, short and concrete. We talk to neighbours, not to customers.' } });
    expect(voice.status()).toBe(200);

    // The editor: Notebook sits in the Website group, documents are edited by section.
    await page.context().clearCookies();
    await authenticatePersona(page, 'editor');
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoReady(page, `/app/sites/${SITE}/notebook`);
    const website = page.getByRole('navigation', { name: 'Main navigation' }).getByRole('group', { name: 'Website', exact: true });
    await expect(website.getByRole('link', { name: 'Notebook', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('heading', { level: 2, name: 'Brief' })).toBeVisible();
    await page.getByRole('button', { name: 'Edit Purpose and audience' }).click();
    await page.getByRole('textbox', { name: 'Purpose and audience' }).fill('Neighbours and office workers nearby who want to know what is for lunch today.');
    await page.getByRole('button', { name: 'Save section' }).click();
    await expect(page.locator('[data-document-section="Purpose and audience"]')).toContainText('office workers nearby');
    await expect(page.getByRole('status').filter({ hasText: 'Purpose and audience saved.' })).toBeVisible();

    // Rules: the approver is required; a changed rule is superseded and kept.
    await gotoReady(page, notebook('rule'));
    await page.getByRole('button', { name: 'Add rule' }).click();
    const form = page.locator('[data-record-form="rule"]');
    await form.getByLabel('Text', { exact: true }).fill('Opening hours are written as 11–14, never 11am–2pm.');
    await form.getByLabel('Area', { exact: true }).selectOption('writing');
    await form.getByRole('button', { name: 'Add rule' }).click();
    await expect(form.getByLabel('Approved by', { exact: true })).toHaveAttribute('aria-invalid', 'true');
    await form.getByLabel('Approved by', { exact: true }).fill('Maria Holm');
    await form.getByRole('button', { name: 'Add rule' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Rule added.' })).toBeVisible();
    const oldRule = page.locator(`[data-record-id="${old.id}"]`);
    await oldRule.getByRole('button', { name: 'Supersede' }).click();
    const supersede = page.locator('[data-record-form="rule"]');
    await expect(supersede.getByLabel('Text', { exact: true })).toHaveValue('Prices always include VAT.');
    await supersede.getByLabel('Text', { exact: true }).fill('Prices always include VAT and are written with a comma: 125,00 kr.');
    await supersede.getByRole('button', { name: 'Supersede rule' }).click();
    await expect(oldRule).toHaveCount(0);
    await page.getByLabel('Show superseded').check();
    await expect(page.locator(`[data-record-id="${old.id}"]`)).toContainText('Superseded');
    await page.getByLabel('Show superseded').uncheck();
    await expect(page.locator('[data-record-list="rule"] [data-record-id]')).toHaveCount(3);
    await page.screenshot({ path: info.outputPath('notebook-rules-1440.png') });

    // Beside the Page in the editor: its note and open question; answering takes it off the list.
    await gotoReady(page, `/app/sites/${SITE}/pages/${PAGE}`);
    const panel = page.locator(`[data-page-notes="${PAGE}"]`);
    await expect(panel).toContainText('Show this week\'s lunch with prices');
    await expect(panel).toContainText('Is the lunch menu the same on Sundays?');
    await expect(panel).not.toContainText('Which logo should the footer use?');
    await page.locator('#block-editor-fields').screenshot({ path: info.outputPath('page-notes-panel-1440.png') });
    await panel.getByRole('button', { name: 'Answer' }).click();
    await panel.getByLabel('Answer', { exact: true }).fill('Yes, the same menu all week.');
    await panel.getByRole('button', { name: 'Save answer' }).click();
    await expect(panel).toContainText('No open questions on this Page.');
    await page.screenshot({ path: info.outputPath('page-editor-1440.png') });

    // The phone: the Page's settings pane holds the same panel.
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoReady(page, `/app/sites/${SITE}/pages/${PAGE}`);
    await page.getByRole('navigation', { name: 'Editor panels' }).getByRole('button', { name: 'Settings' }).click();
    await expect(page.locator(`[data-page-notes="${PAGE}"]`)).toBeVisible();
    await page.screenshot({ path: info.outputPath('page-notes-390.png') });

    // The viewer reads everything and is offered nothing that changes it.
    await page.context().clearCookies();
    await authenticatePersona(page, 'viewer');
    await gotoReady(page, notebook('voice'));
    await expect(page.locator('[data-document-section="Voice and tone"]')).toContainText('We talk to neighbours');
    await expect(page.locator('[data-notebook-read-only]')).toBeVisible();
    await expect(page.locator('[data-document-section] button')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('notebook-voice-390.png'), fullPage: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoReady(page, notebook('question'));
    await expect(page.locator('[data-record-list="question"]')).toContainText('Which logo should the footer use?');
    await expect(page.getByRole('button', { name: 'Add question' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Answer' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Edit' })).toHaveCount(0);
    const refused = await page.request.post(api('question'), { headers, data: { data: { text: 'Viewer question' } } });
    expect(refused.status()).toBe(403);
  } finally {
    await e2eStore.deleteTree(`${CORE_SITE}/records/notebook`);
    await e2eStore.deleteTree(`${CORE_MAIN}/pages/${PAGE}`);
  }
});
