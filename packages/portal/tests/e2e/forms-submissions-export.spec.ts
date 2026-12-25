/**
 * A form's Submissions tab exports the view it shows as CSV or JSON. The CSV
 * neutralises a value a spreadsheet would run as a formula; an answer with
 * script markup is kept as spam, named in words, and left out of the inbox
 * export.
 */
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { gotoReady } from './helpers/ready';
import { DEFAULT_SITE, e2eStore } from './helpers/store';

test('the Submissions tab exports the inbox as CSV and JSON, and spam separately', async ({ page }) => {
  const id = `e2eexport${Date.now()}`;
  const formDoc = `${DEFAULT_SITE}/forms/${id}`;
  await e2eStore.set(formDoc, {
    name: 'Kontakt oss', actions: [], created_at: new Date().toISOString(),
    steps: [{ id: 'main', blocks: [
      { id: 'n', type: 'form/text', data: { name: 'namn', label: 'Namn', required: true } },
      { id: 'm', type: 'form/textarea', data: { name: 'meddelande', label: 'Meddelande' } },
    ] }],
  });
  try {
    const tokenResponse = await page.request.get(`/api/sites/default/forms/${id}/token`);
    expect(tokenResponse.ok()).toBe(true);
    const { token } = await tokenResponse.json() as { token: string };
    for (const data of [
      { namn: 'Åsa Öberg', meddelande: '=HYPERLINK("https://example.invalid","Klicka")' },
      { namn: 'Mallory', meddelande: '<script>alert(1)</script>' },
    ]) {
      const submitted = await page.request.post('/api/forms/submit', { data: { token, data: { ...data, _protocol: '1', _hp: '' } } });
      await expect(submitted.json()).resolves.toMatchObject({ ok: true, done: true });
    }

    await gotoReady(page, `/app/sites/default/forms/${id}`);
    const group = page.getByRole('group', { name: 'Export submissions' });
    await expect(async () => {
      await page.getByRole('tab', { name: /^Submissions$/ }).click();
      await expect(group).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    await expect(group).toContainText('Export the inbox:');
    // The script-markup answer is not in the inbox.
    await expect(page.getByRole('button', { name: /Submission.*Mallory/ })).toHaveCount(0);

    const today = new Date().toISOString().slice(0, 10);
    const csvDownload = page.waitForEvent('download');
    await group.getByRole('button', { name: 'CSV' }).click();
    const csvFile = await csvDownload;
    expect(csvFile.suggestedFilename()).toBe(`kontakt-oss-submissions-${today}.csv`);
    const csv = await readFile(await csvFile.path());
    expect([...csv.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = csv.subarray(3).toString('utf8');
    const lines = text.split('\r\n');
    expect(lines[0]).toBe('submission_id,created_at,status,spam_status,spam_reasons,namn,meddelande');
    expect(lines).toHaveLength(3); // header, one row, the empty end after the last CRLF
    expect(lines[1]).toContain('Åsa Öberg,"\'=HYPERLINK(""https://example.invalid"",""Klicka"")"');
    expect(text).not.toContain('Mallory');
    await expect(group.getByRole('status')).toContainText('1 submission');

    const jsonDownload = page.waitForEvent('download');
    await group.getByRole('button', { name: 'JSON' }).click();
    const jsonFile = await jsonDownload;
    expect(jsonFile.suggestedFilename()).toBe(`kontakt-oss-submissions-${today}.json`);
    const rows = JSON.parse(await readFile(await jsonFile.path(), 'utf8')) as Array<{ data: Record<string, string>; spam_status: string | null }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'complete', spam_status: null, data: { namn: 'Åsa Öberg', meddelande: '=HYPERLINK("https://example.invalid","Klicka")' } });

    // Spam: the reason is named in words, and the export follows the view.
    await page.getByRole('group', { name: 'Submissions view' }).getByRole('button', { name: /^Spam/ }).click();
    await expect(page.getByRole('button', { name: /Submission.*Mallory/ })).toContainText('script markup in an answer');
    await expect(group).toContainText('Export spam:');
    const spamDownload = page.waitForEvent('download');
    await group.getByRole('button', { name: 'JSON' }).click();
    const spamRows = JSON.parse(await readFile(await (await spamDownload).path(), 'utf8')) as Array<{ data: Record<string, string>; spam_status: string; spam_reasons: string[] }>;
    expect(spamRows).toHaveLength(1);
    expect(spamRows[0]).toMatchObject({ spam_status: 'flagged', data: { namn: 'Mallory' } });
    expect(spamRows[0]!.spam_reasons).toContain('script_markup');
  } finally {
    const submissions = await e2eStore.list<{ form_id?: string }>(`${DEFAULT_SITE}/submissions`);
    await e2eStore.delete(...submissions.filter((doc) => doc.form_id === id).map((doc) => `${DEFAULT_SITE}/submissions/${doc.id}`));
    await e2eStore.deleteTree(formDoc);
  }
});
