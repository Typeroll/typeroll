import { test, expect, type Page } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { authenticatePersona } from '../e2e/helpers/auth';
import { PORTAL_ORIGIN as origin, e2eStore } from '../e2e/helpers/store';

// A small website built through the assistant's chat in the browser, once per
// model family: a brief of several messages with attached pictures, a home
// page, an about page, prices with questions and answers, a contact page with
// a form, an article, the menu and the design. Afterwards the site is read
// back and counted (block types, raw HTML, inline styling, pictures and their
// alt texts), every page is photographed from its preview, and what the
// conversation cost is taken from its usage.
//
//   ANTHROPIC_API_KEY=… OPENAI_API_KEY=… ASSISTANT_EVAL_FAMILIES=claude-sonnet,claude-opus,gpt-sol \
//     npm run test:assistant-eval -- site-build
//
// Results: test-results/site-build/<family>/ (report.json, chat and page pictures).

const KEY = process.env.ANTHROPIC_API_KEY ?? '';
// Optional: needed for a family of OpenAI's (gpt-sol, gpt-luna).
const OPENAI_KEY = process.env.OPENAI_API_KEY ?? '';
const FAMILIES = (process.env.ASSISTANT_EVAL_FAMILIES ?? 'claude-sonnet').split(',').map(item => item.trim()).filter(Boolean);
const REVIEW_FAMILY = process.env.ASSISTANT_EVAL_REVIEW_FAMILY ?? 'claude-haiku';
const ORG = 'e2e-core';
const headers = { Origin: origin };

interface Step { name: string; text: string; files?: string[] }
const STEPS: Step[] = [
  { name: 'home', files: ['storefront.png', 'sourdough.png'],
    text: 'We are Bergqvist Bakery, a small sourdough bakery in Sundsvall. I attached two pictures: our shop front and our sourdough loaf. Build the home page: a hero with the shop front picture and a short welcome, a short text about what we bake, three highlights (sourdough bread, cinnamon buns, catering), and a call to action that leads to the contact page. Save it.' },
  { name: 'about', text: 'Create an About page: our story in two short paragraphs (founded 2014 by Anna Bergqvist in a former dairy shop; everything is baked on stone-ground flour from Jämtland), a section with picture and text side by side using the sourdough picture, and our team: Anna Bergqvist (founder and head baker), Erik Lund (baker) and Sara Nyström (shop manager). Save it.' },
  { name: 'prices', text: 'Create a page called "Prices" with a price list in two groups. Bread: sourdough loaf 65 SEK, rye bread 58 SEK, seeded loaf 62 SEK. Pastries: cinnamon bun 32 SEK, cardamom bun 32 SEK, almond tart 38 SEK. Follow it with four frequently asked questions: orders are placed by phone two days ahead; catering is for at least ten people; all products contain gluten; the almond tart contains nuts and nothing is guaranteed nut-free. Save it.' },
  { name: 'contact', text: 'Create a Contact page with our address (Storgatan 12, 852 30 Sundsvall), phone 060-12 34 56, opening hours Monday to Friday 7 to 17 and Saturday 8 to 14, and a contact form with name, email and message. Save it.' },
  { name: 'article', text: 'Write a news article called "Spring sourdough is here" of about 200 words, with a pulled quote from Anna. Use the article type the site has for news if there is one. Save it as a draft.' },
  { name: 'menu', text: 'Put Home, About, Prices and Contact in the main menu in that order, and put our address and opening hours in the footer.' },
  { name: 'design', text: 'Give the site a warm look: a warm brown as the main colour and a serif font for headings. Then make the home page hero heading stand out more.' },
  { name: 'publish', text: 'Is everything ready to go live? Publish the site.' },
];


/** Object storage for the Organization's media, kept in memory. */
const objects = new Map<string, { body: Buffer; type: string }>();
let storage: Server;
const out = (family: string) => `test-results/site-build/${family}`;

test.beforeAll(async () => {
  storage = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      const key = decodeURIComponent(new URL(request.url!, 'http://storage').pathname);
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,PUT,HEAD,DELETE', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'etag' };
      if (request.method === 'OPTIONS') { response.writeHead(204, cors).end(); return; }
      if (request.method === 'PUT') {
        const source = request.headers['x-amz-copy-source'];
        const copied = typeof source === 'string' ? objects.get(decodeURIComponent(source.startsWith('/') ? source : `/${source}`)) : undefined;
        objects.set(key, copied ?? { body: Buffer.concat(chunks), type: String(request.headers['content-type'] ?? 'application/octet-stream') });
        response.writeHead(200, { ...cors, etag: '"eval"', 'content-type': 'application/xml' }).end(typeof source === 'string' ? '<CopyObjectResult><ETag>"eval"</ETag></CopyObjectResult>' : '');
        return;
      }
      if (request.method === 'DELETE') { objects.delete(key); response.writeHead(204, cors).end(); return; }
      const held = objects.get(key);
      if (!held) { response.writeHead(404, { ...cors, 'content-type': 'application/xml' }).end('<Error><Code>NoSuchKey</Code></Error>'); return; }
      response.writeHead(200, { ...cors, 'content-type': held.type, 'content-length': String(held.body.length), etag: '"eval"', 'last-modified': new Date().toUTCString() });
      response.end(request.method === 'HEAD' ? undefined : held.body);
    });
  });
  await new Promise<void>(resolve => storage.listen(4330, '127.0.0.1', resolve));
});

test.afterAll(async () => {
  await new Promise(resolve => storage.close(resolve));
});

/** Two pictures that read as photographs with a subject, drawn by the browser. */
async function pictures(page: Page, dir: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const [name, label, from, to] of [['storefront.png', 'Bergqvist Bakery · shop front', '#7a4a21', '#e8c9a0'], ['sourdough.png', 'Sourdough loaf on a wooden board', '#3d2b1f', '#c9a36b']] as const) {
    await page.setContent(`<body style="margin:0"><div style="width:1200px;height:800px;background:linear-gradient(135deg,${from},${to});display:flex;align-items:center;justify-content:center;font:600 54px Georgia;color:#fff;text-shadow:0 2px 12px #0008">${label}</div></body>`);
    files[name] = `${dir}/${name}`;
    await page.locator('div').screenshot({ path: files[name] });
  }
  return files;
}

interface Block { id?: string; type?: string; data?: Record<string, unknown>; approval?: unknown; children?: Block[]; blocks?: Block[] }
function flatten(blocks: Block[] | undefined, into: Block[] = []): Block[] {
  for (const block of blocks ?? []) {
    into.push(block);
    flatten(block.children, into);
    flatten(block.blocks, into);
    for (const value of Object.values(block.data ?? {})) {
      if (Array.isArray(value) && value.length && value.every(item => item && typeof item === 'object' && typeof (item as Block).type === 'string')) flatten(value as Block[], into);
    }
  }
  return into;
}

interface Usage { requests: number; input_tokens: number; output_tokens: number; cache_read_tokens: number; cache_write_tokens: number; cost_usd: number; models: string[] }
interface Snapshot { status: string; messages: Array<{ role: string; text: string; error?: string; after_review?: boolean; review_remarks?: string[]; tool_calls?: Array<{ name: string; ok: boolean; error?: string }> }>; usage?: { assistant: Usage; review?: Usage } }

for (const family of FAMILIES) {
  test(`a small website through the chat: ${family}`, async ({ page }) => {
    test.skip(!KEY, 'Set ANTHROPIC_API_KEY to run the assistant evaluation.');
    const dir = out(family);
    mkdirSync(dir, { recursive: true });
    const files = await pictures(page, dir);

    await authenticatePersona(page, 'owner');
    const request = page.request;
    expect((await request.put('/api/orgs/ai/key', { headers, data: { api_key: KEY } })).status(), 'Anthropic accepts the key').toBe(200);
    expect((await request.put('/api/orgs/ai/site-access', { headers, data: { mode: 'all' } })).status()).toBe(200);
    if (OPENAI_KEY) expect((await request.put('/api/orgs/ai/providers/openai/key', { headers, data: { api_key: OPENAI_KEY } })).status(), 'OpenAI accepts the key').toBe(200);
    const models = await request.put('/api/orgs/ai/models', { headers, data: { assistant: family, review: REVIEW_FAMILY } });
    expect(models.status(), await models.text()).toBe(200);

    const siteId = `eval-${family}-${Date.now().toString(36)}`;
    const created = await request.post('/api/sites/create', { headers, data: { name: `Bergqvist Bakery (${family})`, id: siteId } });
    expect(created.status(), await created.text()).toBe(201);
    const api = `/api/sites/${siteId}/chat`;

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/app/sites/${siteId}/ai`);
    await expect(page.getByLabel('Conversation')).toBeEnabled();

    const steps = [];
    let spent = 0, reviewSpent = 0;
    for (const [index, step] of STEPS.entries()) {
      const started = Date.now();
      let uploadProblem: string | null = null;
      if (step.files) {
        await page.locator('.chat input[type="file"]').setInputFiles(step.files.map(name => files[name]!));
        // Every picture is in the library, or says why not.
        await expect(page.locator('.chat__att--uploading')).toHaveCount(0, { timeout: 90_000 });
        const failed = page.locator('.chat__att--error');
        if (await failed.count()) {
          uploadProblem = (await failed.locator('.chat__att-overlay--err').allInnerTexts()).join(' | ');
          while (await failed.count()) await failed.first().locator('.chat__att-x').click();
        }
      }
      await page.getByLabel('Message').fill(step.text);
      await page.getByRole('button', { name: 'Send' }).click();

      let id = '';
      let snapshot: Snapshot | undefined;
      await expect.poll(async () => {
        id ||= ((await (await request.get(`${api}/conversations`)).json()).conversations as Array<{ id: string }>)[0]?.id ?? '';
        if (!id) return false;
        snapshot = (await (await request.get(`${api}/conversations/${id}`)).json()).snapshot;
        return snapshot!.status === 'idle' && snapshot!.messages.filter(message => message.role === 'user').length === index + 1
          && snapshot!.messages.at(-1)?.role === 'assistant';
      }, { timeout: 12 * 60_000, intervals: [3000] }).toBe(true);
      // The page shows the finished answer and takes the next message.
      await expect(page.getByRole('button', { name: 'Stop' })).toHaveCount(0, { timeout: 30_000 });
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${dir}/chat-${index + 1}-${step.name}.png`, fullPage: true });

      const at = snapshot!.messages.map(message => message.role).lastIndexOf('user');
      const answers = snapshot!.messages.slice(at + 1);
      const calls = answers.flatMap(message => message.tool_calls ?? []);
      const cost = snapshot!.usage?.assistant.cost_usd ?? 0, review = snapshot!.usage?.review?.cost_usd ?? 0;
      steps.push({
        step: step.name,
        seconds: Math.round((Date.now() - started) / 1000),
        cost_usd: Math.round((cost - spent) * 1e4) / 1e4,
        review_cost_usd: Math.round((review - reviewSpent) * 1e6) / 1e6,
        tool_calls: calls.length,
        failed_tool_calls: calls.filter(call => !call.ok).map(call => `${call.name}: ${call.error ?? ''}`),
        tools: [...new Set(calls.map(call => call.name))].sort(),
        reviewer_had_remarks: answers.some(message => message.after_review),
        // What the second check said, and what the assistant then did about it.
        review_remarks: answers.flatMap(message => message.review_remarks ?? []),
        calls_after_review: answers.filter(message => message.after_review).flatMap(message => (message.tool_calls ?? []).map(call => `${call.name}${call.ok ? '' : ' (failed)'}`)),
        answer_after_review: answers.find(message => message.after_review)?.text.slice(0, 600) ?? null,
        error: answers.find(message => message.error)?.error ?? null,
        upload_problem: uploadProblem,
        answer: answers.at(-1)?.text.slice(0, 900) ?? '',
      });
      spent = cost; reviewSpent = review;
      console.log(JSON.stringify(steps.at(-1), null, 2));
    }

    const snapshot: Snapshot = (await (await request.get(`${api}/conversations/${((await (await request.get(`${api}/conversations`)).json()).conversations as Array<{ id: string }>)[0]!.id}`)).json()).snapshot;
    const main = `organizations/${ORG}/sites/${siteId}/versions/main`;
    const pages = await e2eStore.list<{ title?: string; slug?: string; status?: string; content_type?: string; blocks?: Block[] }>(`${main}/pages`);
    const report = {
      family,
      site: siteId,
      usage: snapshot.usage,
      total_cost_usd: Math.round(((snapshot.usage?.assistant.cost_usd ?? 0) + (snapshot.usage?.review?.cost_usd ?? 0)) * 1e4) / 1e4,
      seconds: steps.reduce((sum, step) => sum + step.seconds, 0),
      steps,
      media: (await e2eStore.list<{ filename?: string; alt_text?: string }>(`organizations/${ORG}/sites/${siteId}/media`)).map(item => ({ filename: item.filename, alt_text: item.alt_text ?? null })),
      menus: (await e2eStore.list<{ items?: unknown[] }>(`${main}/menus`)).map(menu => ({ id: menu.id, items: menu.items?.length ?? 0 })),
      pages: pages.map(item => {
        const blocks = flatten(item.blocks);
        const text = JSON.stringify(blocks);
        const images = blocks.filter(block => /image|hero|media/.test(block.type ?? '') && JSON.stringify(block.data ?? {}).includes('http'));
        return {
          title: item.title, slug: item.slug, status: item.status, content_type: item.content_type,
          blocks: blocks.length,
          block_types: [...new Set(blocks.map(block => block.type))].sort(),
          html_blocks: blocks.filter(block => block.type === 'core/html').length,
          inline_styles: (text.match(/style=\\?"/g) ?? []).length,
          blocks_with_pictures: images.length,
          pictures_without_alt: images.filter(block => !/"[a-z_]*alt[a-z_]*":"[^"]+/.test(JSON.stringify(block.data ?? {}))).length,
          icons: blocks.flatMap(block => [block.data, ...(Array.isArray(block.data?.items) ? block.data!.items as Array<Record<string, unknown>> : [])]).flatMap(data => typeof data?.icon === 'string' ? [data.icon] : []),
        };
      }),
    };
    writeFileSync(`${dir}/report.json`, JSON.stringify(report, null, 2));
    writeFileSync(`${dir}/pages.json`, JSON.stringify(pages, null, 2));
    console.log(JSON.stringify({ family, total_cost_usd: report.total_cost_usd, seconds: report.seconds, pages: report.pages }, null, 2));

    // What a visitor would get: each page from its preview.
    for (const item of pages) {
      const response = await page.goto(`/api/sites/${siteId}/preview/${item.id}`);
      if (!response?.ok()) continue;
      await page.waitForTimeout(800);
      await page.screenshot({ path: `${dir}/page-${item.slug || item.id}.png`, fullPage: true });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({ path: `${dir}/page-${item.slug || item.id}-phone.png`, fullPage: true });
      await page.setViewportSize({ width: 1280, height: 900 });
    }
    expect(pages.length, 'the site has pages').toBeGreaterThan(0);
  });
}
