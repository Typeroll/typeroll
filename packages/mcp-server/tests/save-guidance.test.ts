// Incident 2026-12-21: an agent's edit stayed in an unsaved draft and an
// abandoned title-only page was left behind. The instructions and every
// draft-writing tool tell the agent to save what an editor asked for and to
// pass on what visitors see (`visibility`): some records are public once saved,
// so "saved but not published" is never assumed. The server's warnings are named.
import { describe, it, expect } from 'vitest';
import { TyperollClient } from '../src/client.js';
import { SERVER_INSTRUCTIONS } from '../src/server.js';
import { COMPACT_INSTRUCTIONS } from '../src/compact-tools.js';
import { pageTools } from '../src/tools/pages.js';
import { pageBlockTools } from '../src/tools/page-blocks.js';
import { partialTools } from '../src/tools/partials.js';
import { reusableBlockTools } from '../src/tools/reusable-blocks.js';
import { workingCopyTools } from '../src/tools/working-copy.js';
import { structuredDataTools } from '../src/tools/structured-data.js';
import { pageBuildingRules } from '../src/tools/settings.js';

const all = [...pageTools, ...pageBlockTools, ...partialTools, ...reusableBlockTools, ...workingCopyTools];
const tool = (name: string) => all.find(candidate => candidate.name === name)!;

describe('save what the editor asked for', () => {
  it('is in the full and compact instructions and the page building rules', () => {
    for (const text of [SERVER_INSTRUCTIONS, COMPACT_INSTRUCTIONS, pageBuildingRules(true)]) {
      expect(text).toContain('visibility.message');
      expect(text).not.toContain('tell them it is saved but not published');
      expect(text).toContain('working_copy_unsaved');
      expect(text).toContain('page_looks_empty');
      expect(text).toMatch(/delete_page/);
    }
  });

  it('is in every draft-writing tool, with save:true where it exists and commit_working_copy otherwise', () => {
    for (const name of ['update_page', 'replace_page', 'batch_update_pages', 'update_partial', 'replace_partial']) {
      expect(tool(name).description, name).toContain('`visibility.message`');
      expect(tool(name).description, name).toContain('working_copy_unsaved');
    }
    for (const name of ['add_block', 'update_block', 'move_block', 'remove_block', 'duplicate_block', 'make_block_global', 'detach_global_block', 'insert_block_template']) {
      expect(tool(name).description, name).toContain('commit_working_copy');
      expect(tool(name).description, name).toContain('`visibility.message`');
    }
    expect(tool('commit_working_copy').description).toContain('`visibility.message`');
    expect(tool('create_page').description).toContain('page_looks_empty');
    expect(tool('create_page').description).toContain('delete_page');
  });

  it('passes the write\'s working_copy_unsaved warning through a structured-data tool', async () => {
    const unsaved = { code: 'working_copy_unsaved', message: 'Not saved', target: { kind: 'page', id: 'home' } };
    const fetchImpl: typeof fetch = async (_input, init) => new Response(JSON.stringify(init?.method === 'PATCH' ? { warnings: [{ code: 'other' }, unsaved] } : { page: { json_ld: null } }), { status: 200, headers: { 'content-type': 'application/json' } });
    const client = new TyperollClient({ baseUrl: 'https://example.test', apiKey: 'typeroll_live_aaaa_bbbb', fetchImpl });
    const faq = structuredDataTools.find(candidate => candidate.name === 'add_faq_schema')!;
    const out = await faq.handler({ page_id: 'home', items: [{ question: 'Q?', answer: 'A.' }] } as never, { client, siteId: 'mysite' });
    const body = JSON.parse((out as { content: Array<{ text: string }> }).content[0]!.text);
    expect(body.write_warnings).toEqual([unsaved]);
    expect(body.next).toContain('visibility.message');
  });

  it('keeps what visitors see in the answers of the tools that rebuild them', async () => {
    const visibility = { state: 'visible', message: 'Visible on the site since now in Fixtures.' };
    const fetchImpl: typeof fetch = async (input, init) => new Response(JSON.stringify(String(input).includes('batch-read') ? { pages: [{ page_id: 'home', found: true, page: { id: 'home' }, visibility }] }
      : String(input).includes('/visibility') ? { page_id: 'home', visibility } : init?.method === 'PATCH' ? { visibility } : { page: { json_ld: null } }), { status: 200, headers: { 'content-type': 'application/json' } });
    const client = new TyperollClient({ baseUrl: 'https://example.test', apiKey: 'typeroll_live_aaaa_bbbb', fetchImpl });
    const call = async (candidate: (typeof all)[number], args: unknown) => JSON.parse((await candidate.handler(args as never, { client, siteId: 'mysite' }) as { content: Array<{ text: string }> }).content[0]!.text);
    const faq = await call(structuredDataTools.find(candidate => candidate.name === 'add_faq_schema')! as never, { page_id: 'home', items: [{ question: 'Q?', answer: 'A.' }], save: true });
    expect(faq.visibility).toEqual(visibility);
    expect(faq.next).toContain(visibility.message);
    expect((await call(tool('batch_read_pages'), { page_ids: ['home'] })).pages_by_id.home).toEqual({ id: 'home', visibility });
    for (const name of ['read_page_visibility', 'retry_page_visibility']) expect((await call(tool(name), { page_id: 'home' })).visibility).toEqual(visibility);
  });
});
