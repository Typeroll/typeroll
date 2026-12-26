import { test, expect, type APIRequestContext } from '@playwright/test';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { authenticatePersona } from './helpers/auth';
import { CORE_MAIN, PORTAL_ORIGIN as origin, e2eStore } from './helpers/store';

// A conversation with the built-in assistant, end to end in the local Worker:
// the conversation object, the assistant's tool calls through the site's own
// REST API, the reviewing model and the event stream. Anthropic is the stub
// below (playwright.config.ts points ANTHROPIC_BASE_URL at it): it plays a
// model that creates one page and then answers. No real key is used.

const orgDoc = 'organizations/e2e-core';
const SITE = 'e2e-core-site';
const KEY = 'sk-ant-e2e-synthetic-assistant-key-0000CHAT';
const TITLE = 'Assistant E2E page';
const api = `/api/sites/${SITE}/chat`;
const headers = { Origin: origin };

interface ModelRequest { key: string; stream: boolean; model: string; system: string; tools: string[]; last: string }
let anthropic: Server;
const requests: ModelRequest[] = [];
let made = 0;

function sse(response: ServerResponse, events: Array<Record<string, unknown>>): void {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const event of events) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  response.end();
}

function streamed(model: string, block: Record<string, unknown>, delta: Record<string, unknown>, stop: string): Array<Record<string, unknown>> {
  return [
    { type: 'message_start', message: { id: `msg_${requests.length}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: block },
    { type: 'content_block_delta', index: 0, delta },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 8 } },
    { type: 'message_stop' },
  ];
}

test.beforeAll(async () => {
  anthropic = createServer((request, response) => {
    const key = String(request.headers['x-api-key'] ?? '');
    if (key !== KEY) { response.writeHead(401, { 'content-type': 'application/json' }); response.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } })); return; }
    if (request.method === 'GET') { response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ data: [], has_more: false })); return; }
    let raw = '';
    request.on('data', chunk => { raw += chunk; });
    request.on('end', () => {
      const body = JSON.parse(raw) as { stream?: boolean; model: string; system?: unknown; tools?: Array<{ name: string }>; messages: Array<{ role: string; content: unknown }> };
      // The newest thing said to the model: the person's message, or the result of its tool call.
      const last = JSON.stringify(body.messages.filter(item => item.role === 'user').at(-1)?.content ?? '');
      requests.push({ key, stream: body.stream === true, model: body.model, system: JSON.stringify(body.system ?? ''), tools: (body.tools ?? []).map(tool => tool.name), last });
      // The reviewing model: one request without tools, and nothing to remark on.
      if (!body.tools?.length) { sse(response, streamed(body.model, { type: 'text', text: '' }, { type: 'text_delta', text: 'OK' }, 'end_turn')); return; }
      // The person chose a picture with the Choose button.
      if (last.includes('I choose this picture')) { sse(response, streamed(body.model, { type: 'text', text: '' }, { type: 'text_delta', text: 'Then I use that one.' }, 'end_turn')); return; }
      // Asked what pictures there are, the assistant shows one of the Media library.
      const shows = JSON.stringify(body.messages).includes(SHOW_ASK);
      if (shows && last.includes('tool_result')) { sse(response, streamed(body.model, { type: 'text', text: '' }, { type: 'text_delta', text: 'This is the picture of the arena.' }, 'end_turn')); return; }
      if (shows) { sse(response, streamed(body.model, { type: 'tool_use', id: `toolu_${requests.length}`, name: 'show_media', input: {} }, { type: 'input_json_delta', partial_json: JSON.stringify({ media_ids: [PICTURE] }) }, 'tool_use')); return; }
      if (last.includes('tool_result')) sse(response, streamed(body.model, { type: 'text', text: '' }, { type: 'text_delta', text: 'I created the page as a draft.' }, 'end_turn'));
      else sse(response, streamed(body.model, { type: 'tool_use', id: `toolu_${requests.length}`, name: 'create_page', input: {} }, { type: 'input_json_delta', partial_json: JSON.stringify({ title: `${TITLE} ${++made}`, body_html: '<p>Made in a conversation.</p>' }) }, 'tool_use'));
    });
  });
  await new Promise<void>(resolve => anthropic.listen(4329, '127.0.0.1', resolve));
});

test.afterAll(async () => {
  for (const { id } of await e2eStore.list(`${orgDoc}/ai_settings`)) await e2eStore.deleteTree(`${orgDoc}/ai_settings/${id}`);
  for (const page of await e2eStore.list<{ title?: string }>(`${CORE_MAIN}/pages`)) if (page.title?.startsWith(TITLE)) await e2eStore.deleteTree(`${CORE_MAIN}/pages/${page.id}`);
  for (const { id } of await e2eStore.list(`${CORE_MAIN}/chat_conversations`)) await e2eStore.deleteTree(`${CORE_MAIN}/chat_conversations/${id}`);
  await new Promise<void>(resolve => anthropic.close(() => resolve()));
});

const SHOW_ASK = 'What pictures do we have of the arena?';
const PICTURE = 'e2e-chat-arena';
// A 2 × 1 PNG.
const PIXELS = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAD0lEQVR4nGP4z8Dwn4EBAAj+Af9gGrpXAAAAAElFTkSuQmCC';

async function settled(request: APIRequestContext, id: string) {
  let body: { conversation: { status: string; title: string }; snapshot: { status: string; messages: Array<Record<string, any>> } } | undefined;
  await expect.poll(async () => {
    body = await (await request.get(`${api}/conversations/${id}`)).json();
    return body!.snapshot.status === 'idle' && body!.snapshot.messages.length >= 2;
  }, { timeout: 30_000 }).toBe(true);
  return body!;
}

test('a message runs in the conversation object: the assistant changes the site with its tools and the answer is read from the snapshot', async ({ page }) => {
  await authenticatePersona(page, 'owner');
  const request = page.request;
  expect((await request.put('/api/orgs/ai/key', { headers, data: { api_key: KEY } })).status()).toBe(200);
  expect((await request.put('/api/orgs/ai/site-access', { headers, data: { mode: 'selected', site_ids: [SITE] } })).status()).toBe(200);

  const created = await request.post(`${api}/conversations`, { headers, data: {} });
  expect(created.status()).toBe(201);
  const id = (await created.json()).conversation.id as string;

  // Nothing has been said yet.
  const empty = await (await request.get(`${api}/conversations/${id}`)).json();
  expect(empty.snapshot).toMatchObject({ status: 'idle', messages: [] });

  const message = { id: 'e2e-message-0001', text: 'Create a page about the assistant.' };
  const sent = await request.post(`${api}/conversations/${id}/messages`, { headers, data: message });
  expect(sent.status()).toBe(202);
  // The same message again adds nothing, whether the run is still going or done.
  expect((await request.post(`${api}/conversations/${id}/messages`, { headers, data: message })).status()).toBe(202);

  const { conversation, snapshot } = await settled(request, id);
  expect(conversation.title).toBe(message.text);
  expect(snapshot.messages.map(item => item.role)).toEqual(['user', 'assistant']);
  expect(snapshot.messages[0]).toMatchObject({ id: message.id, text: message.text });
  const answer = snapshot.messages[1]!;
  expect(answer.text).toBe('I created the page as a draft.');
  expect(answer.tool_calls).toEqual([{ name: 'create_page', ok: true }]);
  expect(answer.actions).toHaveLength(1);
  expect(answer.actions[0].href).toMatch(new RegExp(`^/app/sites/${SITE}/pages/`));

  // The tool call went through the site's REST API as this person: the page exists.
  const pages = (await e2eStore.list<{ title?: string; status?: string }>(`${CORE_MAIN}/pages`)).filter(item => item.title?.startsWith(TITLE));
  expect(pages).toHaveLength(1);
  expect(pages[0]!.status).toBe('draft');

  // What the model was given: the Organization's key, the site's prompt, the MCP tools.
  const runs = requests.filter(item => item.tools.length);
  expect(runs).toHaveLength(2);
  expect(runs[0]!.model).toBe('claude-sonnet-5-5');
  expect(runs[0]!.system).toContain('Typeroll E2E Core Site');
  expect(runs[0]!.tools).toEqual(expect.arrayContaining(['read_page', 'create_page', 'update_block', 'search_tools', 'describe_tool', 'call_tool']));
  expect(runs[0]!.tools).not.toContain('trigger_deploy');
  expect(runs[0]!.last).toContain(message.text);
  // The run changed a page, so the reviewing model read it once.
  const reviews = requests.filter(item => !item.tools.length);
  expect(reviews).toHaveLength(1);
  expect(reviews[0]!.model).toBe('claude-haiku-5-5');
  expect(reviews[0]!.last).toContain('create_page');

  // The event stream announces where the conversation stands.
  await page.goto(`/app/sites/${SITE}/ai`);
  const events = await page.evaluate(async url => {
    const response = await fetch(url, { credentials: 'same-origin' });
    const reader = response.body!.getReader();
    const { value } = await reader.read();
    await reader.cancel();
    return { type: response.headers.get('content-type'), first: new TextDecoder().decode(value) };
  }, `${api}/conversations/${id}/events`);
  expect(events.type).toContain('text/event-stream');
  expect(events.first).toContain('event: change');
  expect(events.first).toContain('"status":"idle"');

  // The conversation is in the person's list, and is theirs alone.
  const list = await (await request.get(`${api}/conversations`)).json();
  expect(list.conversations.map((item: { id: string }) => item.id)).toContain(id);
  await authenticatePersona(page, 'editor');
  expect((await page.request.get(`${api}/conversations/${id}`)).status()).toBe(404);
  expect((await page.request.post(`${api}/conversations/${id}/messages`, { headers, data: { id: 'e2e-message-0002', text: 'Mine now?' } })).status()).toBe(404);
  const others = await (await page.request.get(`${api}/conversations`)).json();
  expect(others.conversations.map((item: { id: string }) => item.id)).not.toContain(id);

  // Deleting erases the transcript.
  await authenticatePersona(page, 'owner');
  expect((await page.request.delete(`${api}/conversations/${id}`, { headers })).status()).toBe(200);
  expect((await page.request.get(`${api}/conversations/${id}`)).status()).toBe(404);
});

test('the assistant page sends a message, shows the answer with its link, and finds the conversation again after a reload', async ({ page }) => {
  await authenticatePersona(page, 'owner');
  expect((await page.request.put('/api/orgs/ai/key', { headers, data: { api_key: KEY } })).status()).toBe(200);
  expect((await page.request.put('/api/orgs/ai/site-access', { headers, data: { mode: 'selected', site_ids: [SITE] } })).status()).toBe(200);
  const before = (await (await page.request.get(`${api}/conversations`)).json()).conversations.length as number;

  await page.goto(`/app/sites/${SITE}/ai`);
  const text = 'Make a page from the assistant page.';
  // The list of conversations is loaded once the page is the person's to use.
  await expect(page.getByLabel('Conversation')).toBeEnabled();
  await page.getByLabel('Message').fill(text);
  await page.getByRole('button', { name: 'Send' }).click();

  const answer = page.locator('.chat__msg--assistant', { hasText: 'I created the page as a draft.' });
  await expect(answer).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.chat__msg--user', { hasText: text })).toHaveCount(1);
  await expect(answer.getByRole('link').first()).toHaveAttribute('href', new RegExp(`^/app/sites/${SITE}/pages/`));
  // The run is over: the message box takes the next message.
  await expect(page.getByRole('button', { name: 'Stop' })).toHaveCount(0);

  const list = (await (await page.request.get(`${api}/conversations`)).json()).conversations as Array<{ title: string }>;
  expect(list).toHaveLength(before + 1);
  expect(list.some(item => item.title === text)).toBe(true);

  await page.reload();
  await expect(page.locator('.chat__msg--assistant', { hasText: 'I created the page as a draft.' })).toBeVisible();
  await expect(page.getByLabel('Conversation')).toContainText(text);
});

test('asked what pictures there are, the assistant shows them as thumbnails that open at full size', async ({ page }) => {
  const mediaDoc = `${orgDoc}/sites/${SITE}/media/${PICTURE}`;
  await e2eStore.set(mediaDoc, { id: PICTURE, filename: 'arena-evening.png', mime_type: 'image/png', size_bytes: 80, width: 2, height: 1, alt_text: 'The arena in the evening', cdn_url: PIXELS, created_at: new Date().toISOString() });
  try {
    await authenticatePersona(page, 'owner');
    expect((await page.request.put('/api/orgs/ai/key', { headers, data: { api_key: KEY } })).status()).toBe(200);
    expect((await page.request.put('/api/orgs/ai/site-access', { headers, data: { mode: 'selected', site_ids: [SITE] } })).status()).toBe(200);

    await page.goto(`/app/sites/${SITE}/ai`);
    await expect(page.getByLabel('Conversation')).toBeEnabled();
    await page.getByLabel('Message').fill(SHOW_ASK);
    await page.getByRole('button', { name: 'Send' }).click();

    const answer = page.locator('.chat__msg--assistant', { hasText: 'This is the picture of the arena.' });
    await expect(answer).toBeVisible({ timeout: 30_000 });
    const thumbnail = answer.getByRole('button', { name: 'Enlarge: The arena in the evening' });
    await expect(thumbnail).toBeVisible();
    // No smaller version is prepared for this file, so the thumbnail is the file itself.
    await expect.poll(() => thumbnail.locator('img').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(2);

    await thumbnail.click();
    const enlarged = page.getByRole('dialog', { name: 'The arena in the evening' });
    await expect(enlarged).toBeVisible();
    await expect(enlarged).toContainText('arena-evening.png · 2 × 1');
    await expect(enlarged.locator('img')).toHaveAttribute('src', PIXELS);
    await enlarged.getByRole('button', { name: 'Close' }).click();
    await expect(enlarged).toHaveCount(0);

    // Choose tells the assistant, as a message of the person with the picture.
    await thumbnail.click();
    await enlarged.getByRole('button', { name: 'Choose' }).click();
    await expect(enlarged).toHaveCount(0);
    const chosen = page.locator('.chat__msg--user', { hasText: 'I choose this picture: arena-evening.png.' });
    await expect(chosen).toHaveCount(1);
    await expect(chosen.locator('img')).toHaveAttribute('src', PIXELS);
    await expect(page.locator('.chat__msg--assistant', { hasText: 'Then I use that one.' })).toBeVisible({ timeout: 30_000 });
    expect(requests.at(-1)!.last).toContain(`[Attached image: ${PIXELS} (filename: arena-evening.png)]`);

    // The snapshot carries the picture, for any client; a picture the assistant only showed is no proposal.
    const id = ((await (await page.request.get(`${api}/conversations`)).json()).conversations as Array<{ id: string }>)[0]!.id;
    // The page continues the person's newest conversation, the first of the list.
    const shown = (await settled(page.request, id)).snapshot.messages.findLast((message: Record<string, any>) => message.media)!.media;
    expect(shown).toEqual([{ id: PICTURE, url: PIXELS, filename: 'arena-evening.png', alt_text: 'The arena in the evening', mime_type: 'image/png', width: 2, height: 1 }]);
  } finally {
    await e2eStore.deleteTree(mediaDoc);
  }
});
