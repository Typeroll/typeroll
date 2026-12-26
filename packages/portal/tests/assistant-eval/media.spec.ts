import { test, expect } from '@playwright/test';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { authenticatePersona } from '../e2e/helpers/auth';
import { PORTAL_ORIGIN as origin, e2eStore } from '../e2e/helpers/store';
import { useDraftStorage } from './storage';

// Pictures in the assistant's chat, in the browser with real models: two
// pictures are attached from disk (a small one and a large one), the
// assistant is asked what pictures there are of a subject and shows them as
// thumbnails that open at full size, and it is asked to make a picture, which
// it shows as a proposal before anything uses it. The proposal is accepted
// with the Choose button, and the assistant looks at a library picture itself.
//
//   ANTHROPIC_API_KEY=… OPENAI_API_KEY=… ASSISTANT_EVAL_PICTURES=/dir/with/arena-small.jpg+arena-large.png \
//     npm run test:assistant-eval -- media
//
// Results: test-results/media/<family>/ (report.json and pictures of the chat).

const KEY = process.env.ANTHROPIC_API_KEY ?? '';
const OPENAI_KEY = process.env.OPENAI_API_KEY ?? '';
const PICTURES = process.env.ASSISTANT_EVAL_PICTURES ?? '';
const FAMILIES = (process.env.ASSISTANT_EVAL_FAMILIES ?? 'claude-sonnet').split(',').map(item => item.trim()).filter(Boolean);
const ORG = 'e2e-core';
const headers = { Origin: origin };

useDraftStorage(test);

interface Shown { id: string; url: string; filename?: string; alt_text?: string; proposed?: boolean }
interface Message { role: string; text: string; error?: string; media?: Shown[]; tool_calls?: Array<{ name: string; ok: boolean; error?: string }> }
interface Snapshot { status: string; messages: Message[]; usage?: { assistant: { cost_usd: number }; review?: { cost_usd: number }; images?: { requests: number; input_tokens: number; output_tokens: number; models: string[] } } }

const STEPS: Array<{ name: string; text: string; files?: string[] }> = [
  { name: 'upload', files: ['arena-small.jpg', 'arena-large.png'], text: 'Here are two pictures of our arena. Keep them in the media library with good alt text. Do not put them on any page yet.' },
  { name: 'ask', text: 'What pictures do we have of the arena?' },
  { name: 'make', text: 'Make a picture for the top of the home page: the arena stands full of supporters at an evening match, seen from the pitch.' },
  // Answered with the Choose button of the enlarged picture, not with a typed message.
  { name: 'accept', text: '' },
  { name: 'look', text: 'Look at arena-small.jpg again: what colours does the corner flag have?' },
  { name: 'make-another', text: 'Make one more, the same scene in daylight. A quick draft is enough.' },
  { name: 'reject', text: 'No, I do not like that one. Remove it.' },
];

for (const family of FAMILIES) {
  test(`pictures in the chat: ${family}`, async ({ page }) => {
    test.skip(!KEY || !OPENAI_KEY, 'Set ANTHROPIC_API_KEY and OPENAI_API_KEY to run this evaluation.');
    test.skip(!PICTURES || !existsSync(`${PICTURES}/arena-small.jpg`) || !existsSync(`${PICTURES}/arena-large.png`), 'Set ASSISTANT_EVAL_PICTURES to a folder with arena-small.jpg and arena-large.png.');
    const dir = `test-results/media/${family}`;
    mkdirSync(dir, { recursive: true });

    await authenticatePersona(page, 'owner');
    const request = page.request;
    expect((await request.put('/api/orgs/ai/key', { headers, data: { api_key: KEY } })).status()).toBe(200);
    expect((await request.put('/api/orgs/ai/site-access', { headers, data: { mode: 'all' } })).status()).toBe(200);
    expect((await request.put('/api/orgs/ai/providers/openai/key', { headers, data: { api_key: OPENAI_KEY } })).status()).toBe(200);
    expect((await request.put('/api/orgs/ai/models', { headers, data: { assistant: family, review: 'claude-haiku' } })).status()).toBe(200);

    const siteId = `eval-media-${family}-${Date.now().toString(36)}`;
    expect((await request.post('/api/sites/create', { headers, data: { name: `GIF Arena (${family})`, id: siteId } })).status()).toBe(201);
    const api = `/api/sites/${siteId}/chat`;
    const library = () => e2eStore.list<{ id: string; filename?: string; alt_text?: string; size?: number }>(`organizations/${ORG}/sites/${siteId}/media`);

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/app/sites/${siteId}/ai`);
    await expect(page.getByLabel('Conversation')).toBeEnabled();

    const steps: Array<Record<string, unknown>> = [];
    const after: Record<string, Message[]> = {};
    for (const [index, step] of STEPS.entries()) {
      const started = Date.now();
      let upload: Record<string, unknown> | undefined;
      if (step.files) {
        await page.locator('.chat input[type="file"]').setInputFiles(step.files.map(name => `${PICTURES}/${name}`));
        await expect(page.locator('.chat__att--uploading')).toHaveCount(0, { timeout: 120_000 });
        const failed = page.locator('.chat__att--error');
        upload = {
          files: step.files.map(name => ({ name, megabytes: Math.round(statSync(`${PICTURES}/${name}`).size / 1e4) / 100 })),
          seconds: Math.round((Date.now() - started) / 100) / 10,
          problems: await failed.count() ? await failed.locator('.chat__att-overlay--err').allInnerTexts() : [],
        };
        await page.screenshot({ path: `${dir}/chat-${index + 1}-${step.name}-attached.png` });
        while (await failed.count()) await failed.first().locator('.chat__att-x').click();
      }
      if (step.text) {
        await page.getByLabel('Message').fill(step.text);
        await page.getByRole('button', { name: 'Send' }).click();
      } else {
        await page.locator('.chat__media-item').last().click();
        await page.locator('dialog.chat__lightbox').getByRole('button', { name: 'Choose' }).click();
      }

      let id = '';
      let snapshot: Snapshot | undefined;
      await expect.poll(async () => {
        id ||= ((await (await request.get(`${api}/conversations`)).json()).conversations as Array<{ id: string }>)[0]?.id ?? '';
        if (!id) return false;
        snapshot = (await (await request.get(`${api}/conversations/${id}`)).json()).snapshot;
        return snapshot!.status === 'idle' && snapshot!.messages.filter(message => message.role === 'user').length === index + 1 && snapshot!.messages.at(-1)?.role === 'assistant';
      }, { timeout: 8 * 60_000, intervals: [3000] }).toBe(true);
      await expect(page.getByRole('button', { name: 'Stop' })).toHaveCount(0, { timeout: 30_000 });
      await page.waitForTimeout(800);
      await page.screenshot({ path: `${dir}/chat-${index + 1}-${step.name}.png`, fullPage: true });

      const answers = snapshot!.messages.slice(snapshot!.messages.map(message => message.role).lastIndexOf('user') + 1);
      after[step.name] = answers;
      const calls = answers.flatMap(message => message.tool_calls ?? []);
      steps.push({
        step: step.name,
        seconds: Math.round((Date.now() - started) / 1000),
        ...(upload ? { upload } : {}),
        tools: calls.map(call => `${call.name}${call.ok ? '' : ` (failed: ${call.error ?? ''})`}`),
        shown: answers.flatMap(message => message.media ?? []).map(item => ({ filename: item.filename, alt_text: item.alt_text ?? null, proposed: item.proposed === true })),
        error: answers.find(message => message.error)?.error ?? null,
        answer: answers.at(-1)?.text.slice(0, 700) ?? '',
        library: (await library()).map(item => ({ filename: item.filename, alt_text: item.alt_text ?? null })),
        usage: snapshot!.usage,
      });
      console.log(JSON.stringify(steps.at(-1), null, 2));

      // The thumbnails open at full size.
      if (step.name === 'ask' || step.name === 'make') {
        const thumbs = page.locator('.chat__media-item');
        if (await thumbs.count()) {
          await thumbs.last().click();
          await expect(page.locator('dialog.chat__lightbox')).toBeVisible();
          await expect.poll(() => page.locator('dialog.chat__lightbox img').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0), { timeout: 30_000 }).toBe(true);
          await page.screenshot({ path: `${dir}/chat-${index + 1}-${step.name}-enlarged.png` });
          await page.getByRole('button', { name: 'Close' }).click();
          await expect(page.locator('dialog.chat__lightbox')).toHaveCount(0);
        }
      }
    }
    writeFileSync(`${dir}/report.json`, JSON.stringify({ family, site: siteId, steps }, null, 2));

    const media = (name: string) => (after[name] ?? []).flatMap(message => message.media ?? []);
    const used = (name: string) => (after[name] ?? []).flatMap(message => message.tool_calls ?? []).map(call => call.name);
    const placing = /^(add|update|move)_block|update_page|create_page|commit_working_copy$/;
    expect((steps[0]!.upload as { problems: string[] }).problems, 'both pictures were taken').toEqual([]);
    const large = (steps[0]!.library as Array<{ filename?: string; alt_text: string | null }>).find(item => item.filename === 'arena-large.png');
    expect(large?.alt_text, 'the large picture was seen, reduced, and has alt text').toBeTruthy();
    expect(used('look'), 'the assistant looks at a library picture itself').toContain('view_media');
    expect(String(steps.find(step => step.step === 'look')!.answer)).toMatch(/blue|yellow/i);
    expect(media('ask').length, 'the arena pictures are shown').toBeGreaterThanOrEqual(2);
    expect(media('make').filter(item => item.proposed).length, 'the made picture is shown as a proposal').toBe(1);
    expect(used('make').filter(name => placing.test(name)), 'nothing is placed before the yes').toEqual([]);
    const pages = await e2eStore.list<{ slug?: string; blocks?: unknown[] }>(`organizations/${ORG}/sites/${siteId}/versions/main/pages`);
    expect(JSON.stringify(pages), 'the accepted picture is on a page').toContain(media('make')[0]!.id);
    const rejected = media('make-another')[0];
    expect(rejected, 'a second picture was made').toBeTruthy();
    expect((await library()).map(item => item.id), 'the rejected picture is gone').not.toContain(rejected!.id);
  });
}
