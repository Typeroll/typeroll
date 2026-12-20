import { test, expect, type Locator } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, e2eStore, PORTAL_ORIGIN } from './helpers/store';

const paste = (editor: Locator, data: { html?: string; text?: string }) => editor.evaluate((element, { html, text }) => {
  const transfer = new DataTransfer();
  if (html) transfer.setData('text/html', html);
  if (text) transfer.setData('text/plain', text);
  const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer });
  // Firefox ignores the given data for an event a script makes.
  if (event.clipboardData !== transfer) Object.defineProperty(event, 'clipboardData', { value: transfer });
  element.dispatchEvent(event);
}, data);

// What is inserted passes through the browser's own editing, which differs
// between engines and can write the look of the place into the text.
test('pasted text keeps its structure and takes the look of the Site', async ({ page }, info) => {
  const id = `rich-text-paste-${info.project.name}`, doc = `${DEFAULT_MAIN}/pages/${id}`, wc = `/api/sites/default/working-copy/page/${id}`;
  await e2eStore.set(doc, { id, title: 'Paste', slug: id, path: `/${id}/`, status: 'draft', content_mode: 'blocks', blocks: [
    { id: 'empty', type: 'core/prose', name: 'Empty', data: { html: '' } },
    { id: 'words', type: 'core/prose', name: 'Words', data: { html: '<p>Before after.</p><blockquote><p>Said.</p></blockquote>' } },
  ] });
  const html = async (index: number) => (((await (await page.request.get(wc)).json()) as { working_copy?: { fields?: { blocks?: Array<{ data: { html: string } }> } } }).working_copy?.fields?.blocks?.[index]?.data.html ?? '').replaceAll('&nbsp;', ' ');
  const look = 'style="color: rgb(58, 71, 98); background-color: rgb(255, 255, 255); font-family: Arial; font-size: 19px;"';
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoReady(page, `/app/sites/default/pages/${id}`);
    await page.getByRole('button', { name: 'Structure', exact: true }).click();
    await page.getByRole('button', { name: 'Edit Empty', exact: true }).click();
    const editor = page.getByRole('textbox', { name: 'Content', exact: true });
    await editor.click();
    await paste(editor, { html: `<div ${look}><h2 ${look}>Title</h2><p ${look}><strong ${look}>Intro</strong> and <a href="https://example.com/" ${look}>a link</a>.</p><br ${look}><span ${look}>Second.</span><br><br><ul ${look}><li ${look}>One</li><li>Two</li></ul><blockquote ${look}><p ${look}>Quoted</p></blockquote><p>Last.</p></div>` });
    await expect.poll(() => html(0)).toBe('<h2>Title</h2><p><strong>Intro</strong> and <a href="https://example.com/">a link</a>.</p><p>Second.</p><ul><li>One</li><li>Two</li></ul><blockquote><p>Quoted</p></blockquote><p>Last.</p>');
    // Typing goes on after what was pasted.
    await page.keyboard.type(' More.');
    await expect.poll(() => html(0)).toContain('<p>Last. More.</p>');

    await page.getByRole('button', { name: 'Edit Words', exact: true }).click();
    const first = editor.getByText('Before after.');
    await first.evaluate(element => getSelection()!.collapse(element.firstChild, 'Before '.length));
    await paste(editor, { html: `<span ${look}><b>bold</b> words </span>` });
    await expect.poll(() => html(1)).toBe('<p>Before <strong>bold</strong> words after.</p><blockquote><p>Said.</p></blockquote>');
    await editor.getByText('Said.').evaluate(element => getSelection()!.collapse(element.firstChild, 'Said.'.length));
    await paste(editor, { html: `<span ${look}> And more.</span>` });
    await expect.poll(() => html(1)).toContain('<blockquote><p>Said. And more.</p></blockquote>');
  } finally {
    await page.goto('about:blank');
    await page.request.delete(wc, { headers: { Origin: PORTAL_ORIGIN } });
    await e2eStore.deleteTree(doc);
  }
});
