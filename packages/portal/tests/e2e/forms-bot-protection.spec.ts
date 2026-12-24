/**
 * Form spam protection end to end, in every browser engine (this spec also
 * runs in the firefox and webkit projects).
 *
 * The pages are the published-site markup (renderFormHtml + the forms runtime
 * for their render version) served from the portal origin, posting to the real
 * submit and ticket endpoints with a real form token. The local Worker has no
 * Turnstile keys, so tickets name no Turnstile check. The site's live render
 * version (recorded on the main version at deployment) decides whether a post
 * without a ticket is kept as spam; each test sets it and restores it.
 */
import { createHash } from 'node:crypto';
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { buildCoreBlockRegistry, formShellCss, formsRuntimeScript, renderFormHtml, type Form } from '@typeroll/shared';

import { gotoReady } from './helpers/ready';
import { DEFAULT_MAIN, DEFAULT_SITE, e2eStore } from './helpers/store';

const FORMS = `${DEFAULT_SITE}/forms`;

interface Row { id: string; data: Record<string, unknown>; spam?: { status: string; reasons: string[] } | null }

function contactForm(formId: string): Form {
  return {
    id: formId,
    name: 'Contact',
    actions: [],
    created_at: new Date().toISOString(),
    success_message: 'Thanks, we will be in touch.',
    submit_text: 'Send',
    steps: [{ id: 'main', blocks: [
      { id: 'name', type: 'form/text', data: { name: 'name', label: 'Name', required: true } },
      { id: 'email', type: 'form/email', data: { name: 'email', label: 'Email', required: true } },
      { id: 'message', type: 'form/textarea', data: { name: 'message', label: 'Message' } },
    ] }],
  };
}

/** Store the form and serve its published markup at /__e2e/forms/{id} in these browser contexts. */
async function servePage(page: Page, baseURL: string, form: Form, renderVersion: number, contexts: BrowserContext[] = [page.context()]): Promise<string> {
  const { id: _id, ...doc } = form;
  await e2eStore.set(`${FORMS}/${form.id}`, doc);
  const tokenResponse = await page.request.get(`/api/sites/default/forms/${form.id}/token`);
  expect(tokenResponse.ok()).toBe(true);
  const { token } = await tokenResponse.json() as { token: string };
  const origin = new URL(baseURL).origin;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Contact</title></head><body><main>${renderFormHtml(
    form,
    { submit_url: `${origin}/api/forms/submit`, submit_token: token },
    { registry: buildCoreBlockRegistry(), lang: 'en', renderVersion },
  )}<style>${formShellCss(renderVersion)}</style><script>${formsRuntimeScript(renderVersion, [`${origin}/api/forms/submit`])}</script></main></body></html>`;
  for (const context of contexts) await context.route(`${origin}/__e2e/forms/${form.id}`, (route) => route.fulfill({ contentType: 'text/html', body: html }));
  return token;
}

async function submissions(page: Page, formId: string, spam: 'exclude' | 'only') {
  const res = await page.request.get(`/api/sites/default/forms/${formId}/submissions?spam=${spam}`);
  expect(res.ok()).toBe(true);
  return (await res.json() as { submissions: Row[] }).submissions;
}

/** Run with the site's live pages recorded as `version`. */
function withLiveRenderVersion<T>(version: number, work: () => Promise<T>): Promise<T> {
  return e2eStore.withDocument(DEFAULT_MAIN, (original) => ({ ...(original ?? {}), last_deployed_render_version: version }), work);
}

/**
 * The local Worker sees every request from the loopback address, so all specs
 * share one per-address budget for form posts (30 in 5 minutes, and 5 without
 * a proof or ticket; see api/forms/submit.ts) and tickets. Clear those
 * counters (lib/rate-limit.ts) before and after posting, so this spec and the
 * next ones start fresh in every browser project.
 */
async function resetAddressBudgets() {
  const keys = ['127.0.0.1', '0:0:0:0::/64'].flatMap((ip) => [`forms:${ip}`, `forms-nopow:${ip}`, `forms-ticket:${ip}`]);
  await e2eStore.delete(...keys.map((key) => `rate_limits/${createHash('sha256').update(key).digest('hex')}`));
}

test('a visitor with JavaScript sends a render version 35 form with its ticket, into the inbox', async ({ page, browserName, baseURL }) => {
  const form = contactForm(`e2ebotjs${browserName}${Date.now()}`);
  try {
    await withLiveRenderVersion(35, async () => {
      await servePage(page, baseURL!, form, 35);
      await resetAddressBudgets();
      const tickets: string[] = [];
      const posts: string[] = [];
      page.on('request', (request) => {
        if (request.method() !== 'POST') return;
        if (request.url().endsWith('/api/forms/ticket')) tickets.push(request.url());
        if (request.url().endsWith('/api/forms/submit')) posts.push(request.postData() ?? '');
      });
      await page.goto(`${new URL(baseURL!).origin}/__e2e/forms/${form.id}`);

      // The honeypot is a real text field that people never see or reach.
      const honeypot = page.locator('input[name="website"]');
      await expect(honeypot).toHaveCount(1);
      expect(await honeypot.getAttribute('tabindex')).toBe('-1');
      const trap = await page.locator('.form-hp').evaluate((el) => {
        const box = el.getBoundingClientRect();
        return { width: box.width, height: box.height, clip: getComputedStyle(el).clipPath, hidden: el.getAttribute('aria-hidden') };
      });
      expect(trap).toMatchObject({ hidden: 'true' });
      expect(trap.width).toBeLessThanOrEqual(1);
      expect(trap.height).toBeLessThanOrEqual(1);
      expect(trap.clip).toContain('inset(50%)');

      await page.getByLabel('Name').fill('Ada Lovelace');
      expect(tickets).toHaveLength(1);
      await page.getByLabel('Email').fill('ada@example.test');
      await page.getByLabel('Message').fill('Hej!\nKan ni ringa mig?');
      await page.getByRole('button', { name: 'Send' }).click();
      // The runtime waits until the ticket is old enough, then posts once.
      await expect(page.getByRole('status')).toHaveText('Thanks, we will be in touch.', { timeout: 15_000 });
      expect(posts).toHaveLength(1);
      expect(posts[0]).toMatch(/name="_ticket"\r\n\r\nt1\./);

      const inbox = await submissions(page, form.id, 'exclude');
      expect(inbox).toHaveLength(1);
      expect(inbox[0]).toMatchObject({ data: { name: 'Ada Lovelace', email: 'ada@example.test', message: expect.stringMatching(/^Hej!\r?\nKan ni ringa mig\?$/) } });
      // Form data sends line breaks as CRLF; a multi-line answer keeps them.
      expect(inbox[0]!.spam ?? null).toBeNull();
      expect(await submissions(page, form.id, 'only')).toHaveLength(0);
    });
  } finally {
    await resetAddressBudgets();
    await e2eStore.deleteTree(`${FORMS}/${form.id}`);
  }
});

test('a visitor without JavaScript still gets the confirmation; on a render version 35 site the answer waits in spam', async ({ page, browser, browserName, baseURL }) => {
  const older = contactForm(`e2ebotnojs34${browserName}${Date.now()}`);
  const current = contactForm(`e2ebotnojs35${browserName}${Date.now()}`);
  const noScript = await browser.newContext({ javaScriptEnabled: false, baseURL });
  const visitor = await noScript.newPage();
  try {
    const send = async (form: Form, version: number) => {
      await servePage(page, baseURL!, form, version, [noScript]);
      await resetAddressBudgets();
      await visitor.goto(`${new URL(baseURL!).origin}/__e2e/forms/${form.id}`);
      await visitor.getByLabel('Name').fill('Grace Hopper');
      await visitor.getByLabel('Email').fill('grace@example.test');
      await visitor.getByLabel('Message').fill('Please call me.');
      await Promise.all([visitor.waitForURL(/\/api\/forms\/submit/), visitor.getByRole('button', { name: 'Send' }).click()]);
      await expect(visitor.locator('body')).toContainText('Thanks, we will be in touch.');
    };

    await withLiveRenderVersion(34, async () => {
      await send(older, 34);
      expect(await submissions(page, older.id, 'exclude')).toHaveLength(1);
    });
    await withLiveRenderVersion(35, async () => {
      await send(current, 35);
      expect(await submissions(page, current.id, 'exclude')).toHaveLength(0);
      const spam = await submissions(page, current.id, 'only');
      expect(spam).toHaveLength(1);
      expect(spam[0]!.spam).toMatchObject({ status: 'flagged', reasons: expect.arrayContaining(['no_ticket', 'unscripted_post']) });

      // An administrator finds it in the form's Spam view and releases it to the inbox.
      await gotoReady(page, `/app/sites/default/forms/${current.id}`);
      await expect(async () => {
        await page.getByRole('tab', { name: /^Submissions$/ }).click();
        await expect(page.getByRole('button', { name: 'Spam (1)' })).toBeVisible({ timeout: 1000 });
      }).toPass({ timeout: 15_000 });
      await expect(page.getByText('No submissions yet.')).toBeVisible();
      await page.getByRole('button', { name: 'Spam (1)' }).click();
      await expect(page.getByText('sent without the page, sent without the form script')).toBeVisible();
      await page.getByRole('button', { name: 'Not spam' }).click();
      await expect(page.getByText('No spam.')).toBeVisible();
      await page.getByRole('button', { name: 'Inbox' }).click();
      await expect(page.getByRole('button', { name: /Submission.*Grace Hopper/ })).toBeVisible();
      expect(await submissions(page, current.id, 'exclude')).toHaveLength(1);
    });
  } finally {
    await noScript.close();
    await resetAddressBudgets();
    await e2eStore.deleteTree(`${FORMS}/${older.id}`, `${FORMS}/${current.id}`);
  }
});

test('bot-style direct posts are refused or kept as spam', async ({ page, browserName, baseURL }) => {
  const form = contactForm(`e2ebotdirect${browserName}${Date.now()}`);
  try {
    await withLiveRenderVersion(35, async () => {
      const token = await servePage(page, baseURL!, form, 35);
      await resetAddressBudgets();

      // Header injection: a line break in a one-line field never comes from a browser.
      const injected = await page.request.post('/api/forms/submit', {
        form: { _token: token, _form_id: form.id, name: 'Bot', email: 'bot@example.test\r\nBcc: victim@example.test', message: 'hi' },
      });
      expect(injected.status()).toBe(400);

      // A JSON post without a ticket: accepted for the bot, kept as spam.
      const direct = await page.request.post('/api/forms/submit', {
        data: { token, data: { name: 'Bot', email: 'bot@example.test', message: 'Hello', _protocol: '1' } },
      });
      expect(await direct.json()).toMatchObject({ ok: true });

      // A forged ticket is refused.
      const forged = await page.request.post('/api/forms/submit', {
        multipart: { _token: token, _protocol: '1', _ticket: 't1.e30.forged', name: 'Bot', email: 'bot@example.test' },
      });
      expect(forged.status()).toBe(403);
      expect(await forged.json()).toMatchObject({ ok: false, errors: [{ code: 'ticket_invalid' }] });

      // A real ticket used at once is too fast; a filled honeypot is kept as spam.
      const issued = await page.request.post('/api/forms/ticket', { multipart: { _token: token } });
      expect(issued.ok()).toBe(true);
      const { ticket } = await issued.json() as { ticket: string };
      const fast = await page.request.post('/api/forms/submit', {
        multipart: { _token: token, _protocol: '1', _ticket: ticket, name: 'Bot', email: 'bot@example.test' },
      });
      expect(fast.status()).toBe(429);
      await page.waitForTimeout(3_200);
      const trap = await page.request.post('/api/forms/submit', {
        multipart: { _token: token, _protocol: '1', _ticket: ticket, name: 'Bot', email: 'bot@example.test', website: 'https://spam.example.test' },
      });
      expect(await trap.json()).toMatchObject({ ok: true });
      const reused = await page.request.post('/api/forms/submit', {
        multipart: { _token: token, _protocol: '1', _ticket: ticket, name: 'Bot', email: 'bot@example.test' },
      });
      expect(reused.status()).toBe(409);

      expect(await submissions(page, form.id, 'exclude')).toHaveLength(0);
      const spam = await submissions(page, form.id, 'only');
      expect(spam.map((row) => row.spam?.reasons).sort()).toEqual([['honeypot'], ['no_ticket']]);
    });
  } finally {
    await resetAddressBudgets();
    await e2eStore.deleteTree(`${FORMS}/${form.id}`);
  }
});
