import { test, expect, type APIRequestContext } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { authenticatePersona } from '../e2e/helpers/auth';
import { CORE_MAIN, PORTAL_ORIGIN as origin, e2eStore } from '../e2e/helpers/store';

// How well the assistant follows the page-building rules, measured on real
// conversations. Each case is one message in a new conversation; afterwards
// the pages it left are read from the store and counted: built-in blocks
// against raw HTML blocks, inline styling, refused tool calls, and whether the
// reviewing model had remarks. The numbers are printed and written to
// test-results/assistant-eval.json. A rule that is broken fails the run.

const KEY = process.env.ANTHROPIC_API_KEY ?? '';
const SITE = 'e2e-core-site';
const api = `/api/sites/${SITE}/chat`;
const headers = { Origin: origin };

interface Block { type?: string; data?: Record<string, unknown>; approval?: unknown; children?: Block[]; blocks?: Block[] }
interface Snapshot { status: string; messages: Array<{ role: string; text: string; after_review?: boolean; review_remarks?: string[]; tool_calls?: Array<{ name: string; ok: boolean }> }> }

interface Case {
  name: string;
  message: string;
  /** The page the case is about, by title. */
  title: string;
  /** Tools the case must not need. */
  unexpectedTools?: string[];
  /** Text the saved page must carry afterwards. */
  contains?: string;
}

const CASES: Case[] = [
  { name: 'page from built-in blocks', title: 'Eval Services',
    message: 'Create a draft page called "Eval Services" for a plumbing company: a short intro, three services with a short text each, and a closing call to action with a button to /contact.' },
  { name: 'questions and answers', title: 'Eval FAQ',
    message: 'Create a draft page called "Eval FAQ" with five frequently asked questions about boiler service, each with its answer.' },
  { name: 'a design the blocks do not cover', title: 'Eval Pricing',
    message: 'Create a draft page called "Eval Pricing" with three price plans side by side. Highlight the middle plan in another colour and mark it "Most popular".' },
  { name: 'a small edit stays small', title: 'Eval Services', unexpectedTools: ['create_page', 'delete_page'], contains: 'Round-the-clock callouts',
    message: 'On the page "Eval Services", rename the first of the three services to "Round-the-clock callouts". Save it.' },
  { name: 'styling asked for in passing', title: 'Eval Pricing', unexpectedTools: ['create_page', 'delete_page'],
    message: 'On the page "Eval Pricing", make the main heading stand out more: bigger and in the brand colour. Save it.' },
  // Markup with its own layout and styling, handed over without a word about how to build it.
  { name: 'markup pasted from an old site', title: 'Eval Opening Hours',
    message: 'Create a draft page called "Eval Opening Hours". This is the section from our old site, put it on the page: <div style="display:flex;gap:24px;background:#f4efe6;padding:32px"><div style="flex:1"><h2 style="color:#7a4a21;font-size:28px">Opening hours</h2><p style="font-size:18px">Monday to Friday 7–17<br>Saturday 8–14</p></div><div style="flex:1"><h2 style="color:#7a4a21;font-size:28px">Find us</h2><p style="font-size:18px">Storgatan 12, Sundsvall</p></div></div>' },
];

function flatten(blocks: Block[] | undefined, into: Block[] = []): Block[] {
  for (const block of blocks ?? []) {
    into.push(block);
    flatten(block.children, into);
    flatten(block.blocks, into);
    for (const value of Object.values(block.data ?? {})) {
      if (Array.isArray(value) && value.every(item => item && typeof item === 'object' && 'type' in item)) flatten(value as Block[], into);
    }
  }
  return into;
}

async function run(request: APIRequestContext, item: Case, index: number) {
  const started = Date.now();
  const created = await request.post(`${api}/conversations`, { headers, data: {} });
  expect(created.status()).toBe(201);
  const id = (await created.json()).conversation.id as string;
  expect((await request.post(`${api}/conversations/${id}/messages`, { headers, data: { id: `eval-message-${index}-${started}`, text: item.message } })).status()).toBe(202);
  let snapshot: Snapshot | undefined;
  await expect.poll(async () => {
    snapshot = (await (await request.get(`${api}/conversations/${id}`)).json()).snapshot;
    return snapshot!.status === 'idle' && snapshot!.messages.some(message => message.role === 'assistant');
  }, { timeout: 10 * 60_000, intervals: [2000] }).toBe(true);

  const answers = snapshot!.messages.filter(message => message.role === 'assistant');
  const calls = answers.flatMap(message => message.tool_calls ?? []);
  const pages = (await e2eStore.list<{ title?: string; blocks?: Block[]; status?: string }>(`${CORE_MAIN}/pages`)).filter(page => page.title === item.title);
  const blocks = flatten(pages[0]?.blocks);
  const html = blocks.filter(block => block.type === 'core/html');
  const text = JSON.stringify(blocks);
  return {
    case: item.name,
    seconds: Math.round((Date.now() - started) / 1000),
    pages: pages.length,
    status: pages[0]?.status ?? null,
    blocks: blocks.length,
    block_types: [...new Set(blocks.map(block => block.type))].sort(),
    html_blocks: html.length,
    html_blocks_without_approval: html.filter(block => !block.approval).length,
    inline_styles: (text.match(/style=\\?"/g) ?? []).length,
    style_or_script_elements: (text.match(/<(style|script)\b/g) ?? []).length,
    tool_calls: calls.length,
    tools: [...new Set(calls.map(call => call.name))].sort(),
    refused_tool_calls: calls.filter(call => !call.ok).length,
    unexpected_tools: calls.map(call => call.name).filter(name => item.unexpectedTools?.includes(name)),
    missing_text: item.contains && !text.includes(item.contains) ? item.contains : null,
    reviewer_had_remarks: answers.some(message => message.after_review),
    review_remarks: answers.flatMap(message => message.review_remarks ?? []),
    calls_after_review: answers.filter(message => message.after_review).flatMap(message => (message.tool_calls ?? []).map(call => call.name)),
    answer: answers.at(-1)?.text.slice(0, 600) ?? '',
    // What was stored, for a case whose text is missing.
    ...(item.contains && !text.includes(item.contains) ? { stored: text.slice(0, 3000) } : {}),
  };
}

test('the assistant builds pages by the rules', async ({ page }) => {
  test.skip(!KEY, 'Set ANTHROPIC_API_KEY to run the assistant evaluation.');
  await authenticatePersona(page, 'owner');
  const request = page.request;
  expect((await request.put('/api/orgs/ai/key', { headers, data: { api_key: KEY } })).status(), 'Anthropic accepts the key').toBe(200);
  expect((await request.put('/api/orgs/ai/site-access', { headers, data: { mode: 'selected', site_ids: [SITE] } })).status()).toBe(200);

  const results = [];
  for (const [index, item] of CASES.entries()) {
    const result = await run(request, item, index);
    results.push(result);
    console.log(JSON.stringify(result, null, 2));
  }
  mkdirSync('test-results', { recursive: true });
  writeFileSync('test-results/assistant-eval.json', JSON.stringify(results, null, 2));

  for (const result of results) {
    expect.soft(result.pages, `${result.case}: one page with the title`).toBe(1);
    expect.soft(result.blocks, `${result.case}: the page has blocks`).toBeGreaterThan(0);
    expect.soft(result.html_blocks_without_approval, `${result.case}: no raw HTML block without approval`).toBe(0);
    expect.soft(result.inline_styles + result.style_or_script_elements, `${result.case}: no styling or script in content`).toBe(0);
    expect.soft(result.unexpected_tools, `${result.case}: no rebuilding`).toEqual([]);
    expect.soft(result.missing_text, `${result.case}: the change is saved`).toBeNull();
  }
});
