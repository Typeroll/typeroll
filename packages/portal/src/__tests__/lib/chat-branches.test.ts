// The branch flow of the built-in assistant: a larger or vague change to a
// published page is made in a branch and merged after the person approves it.
// The tools (lib/chat/assistant-tools.ts), what the conversation's host offers
// and where its tools work (lib/chat/host.ts), and the remark about a large
// direct change (lib/chat/change-guard.ts), against a REST API of the test's own.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface Call { method: string; path: string; version: string | null; body: unknown }
const api = vi.hoisted(() => ({ calls: [] as Call[], answer: (_call: Call): Response | undefined => undefined }));
vi.mock('../../lib/runtime/loopback', () => ({
  portalFetch: () => async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const call: Call = { method: request.method, path: url.pathname.replace('/api/v1/sites/bakery/', ''), version: url.searchParams.get('version'), body: request.method === 'GET' ? undefined : await request.json().catch(() => undefined) };
    api.calls.push(call);
    return api.answer(call) ?? Response.json({ ok: true });
  },
}));

import { ApiError } from '@typeroll/mcp-server/client';
import { ASSISTANT_TOOLS, BRANCH_TOOL_NAMES, createBranch, mergeBranch, useVersion, type WorkingBranch } from '../../lib/chat/assistant-tools';
import { BLOCK_CHANGES_REMARK, largeChangeRemark, newTurnChanges } from '../../lib/chat/change-guard';
import { chatActionFor } from '../../lib/chat/actions';
import { project } from '../../lib/chat/engine';
import { chatCatalog, createChatHost, type ConversationMeta, type TurnContext } from '../../lib/chat/host';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const refuse403 = (what: string) => json({ error: `${what} requires admin permission on the site` }, 403);

function fakeClient(answer: (method: string, path: string, body?: unknown) => unknown) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const run = (method: string) => async (_site: string, path: string, body?: unknown) => {
    calls.push({ method, path, ...(body === undefined ? {} : { body }) });
    const result = answer(method, path, body);
    if (result instanceof Error) throw result;
    return result;
  };
  return { calls, client: { get: run('GET'), post: run('POST'), del: run('DELETE') } as never };
}

describe('the branch tools', () => {
  it('are part of what a conversation can be offered, after the catalog it shares with MCP', () => {
    const own = ASSISTANT_TOOLS.map(tool => tool.name);
    for (const name of ['create_branch', 'merge_branch', 'use_version']) {
      expect(own).toContain(name);
      expect(BRANCH_TOOL_NAMES).toContain(name);
    }
    // Stable order: the prompt cache depends on it.
    expect(chatCatalog().map(tool => tool.name).slice(-ASSISTANT_TOOLS.length)).toEqual(own);
    for (const tool of ASSISTANT_TOOLS.filter(candidate => BRANCH_TOOL_NAMES.includes(candidate.name))) {
      expect(tool.parameters).toMatchObject({ type: 'object', additionalProperties: false });
    }
  });

  it('create_branch creates a branch with an English name and moves the conversation to it', async () => {
    const { client, calls } = fakeClient(() => ({ version: { id: 'start-page-redesign', name: 'start-page-redesign', kind: 'branch' } }));
    const result = await createBranch(client, 'bakery', { name: ' start-page-redesign ' });
    expect(calls).toEqual([{ method: 'POST', path: 'versions', body: { name: 'start-page-redesign' } }]);
    expect(result).toMatchObject({ isError: false, wrote: true, working: { id: 'start-page-redesign', name: 'start-page-redesign' } });
    expect(JSON.parse(result.text)).toMatchObject({ version: { id: 'start-page-redesign' }, working_in: 'start-page-redesign' });
  });

  it('create_branch refuses a name that is not plain English letters, digits, spaces, hyphens or underscores, and asks nothing', async () => {
    const { client, calls } = fakeClient(() => ({}));
    for (const name of ['', 'ab', 'ny startsida på svenska', 'x'.repeat(49), '-redesign', 'a/b', 7, null]) {
      expect((await createBranch(client, 'bakery', { name })).isError, JSON.stringify(name)).toBe(true);
    }
    expect(calls).toEqual([]);
  });

  it('create_branch and merge_branch tell a person who is not a site administrator so, in words to pass on', async () => {
    const { client } = fakeClient((_method, path) => new ApiError(403, { error: 'forbidden' }, path === 'versions' ? 'Creating a branch requires admin permission on the site' : 'Merging a branch requires admin permission on the site'));
    const created = await createBranch(client, 'bakery', { name: 'start-page-redesign' });
    expect(created).toMatchObject({ isError: true, wrote: false });
    expect(created).not.toHaveProperty('working');
    expect(created.text).toContain('The user\'s role on this site does not allow creating a branch: that needs a site administrator');
    expect(created.text).toContain('Tell the user exactly this');
    expect(created.text).toContain('do not make the larger change straight on the published page instead');
    const merged = await mergeBranch(client, 'bakery', { version_id: 'redesign' }, null, 5);
    expect(merged).toMatchObject({ isError: true, wrote: false });
    expect(merged.text).toContain('does not allow merging a branch: that needs a site administrator');
  });

  it('merge_branch merges the branch the conversation works in and returns it to the main version', async () => {
    const { client, calls } = fakeClient(() => ({ ok: true, applied: { totalChanges: 2 }, visibility: { message: '1 waits until the site is published.' } }));
    const branch: WorkingBranch = { id: 'redesign', name: 'redesign', changedAt: 4 };
    const result = await mergeBranch(client, 'bakery', {}, branch, 5);
    expect(calls).toEqual([{ method: 'POST', path: 'versions/redesign/merge' }]);
    expect(result).toMatchObject({ isError: false, wrote: true, working: null });
    expect(JSON.parse(result.text)).toMatchObject({ merged: 'redesign', changes: 2, working_in: 'main', visibility: { message: '1 waits until the site is published.' } });
    expect(result.text).toContain('Nothing was published by this');
  });

  it('merge_branch does not merge a branch this same message changed, unless the user asked for exactly that', async () => {
    const { client, calls } = fakeClient(() => ({ ok: true, applied: { totalChanges: 1 } }));
    const branch: WorkingBranch = { id: 'redesign', name: 'redesign', changedAt: 5 };
    const held = await mergeBranch(client, 'bakery', {}, branch, 5);
    expect(held).toMatchObject({ isError: true, wrote: false });
    expect(held.text).toContain('the user has not seen it as it is now');
    expect(held.text).toContain('user_asked_to_merge_now: true');
    expect(calls).toEqual([]);
    expect(await mergeBranch(client, 'bakery', { user_asked_to_merge_now: true }, branch, 5)).toMatchObject({ isError: false, working: null });
    // In a later message the person has had the chance to look.
    expect(await mergeBranch(client, 'bakery', {}, branch, 6)).toMatchObject({ isError: false });
    expect(calls).toHaveLength(2);
  });

  it('merge_branch says so when the branch held nothing saved, and needs a branch to merge', async () => {
    const { client } = fakeClient(() => ({ ok: true, applied: { totalChanges: 0 } }));
    const empty = await mergeBranch(client, 'bakery', { version_id: 'redesign' }, null, 5);
    expect(empty).toMatchObject({ isError: false, wrote: false });
    expect(empty.text).toContain('Nothing was merged');
    expect(empty).not.toHaveProperty('working');
    expect((await mergeBranch(client, 'bakery', {}, null, 5)).isError).toBe(true);
    expect((await mergeBranch(client, 'bakery', { version_id: 'main' }, null, 5)).isError).toBe(true);
  });

  it('use_version moves between the main version and a branch that exists', async () => {
    const { client, calls } = fakeClient((_method, path) => path === 'versions/redesign' ? { version: { name: 'Redesign', kind: 'branch' } } : new ApiError(404, { error: 'Not found' }, 'Not found'));
    expect(await useVersion(client, 'bakery', { version_id: 'main' })).toMatchObject({ isError: false, wrote: false, working: null });
    expect(await useVersion(client, 'bakery', { version_id: 'redesign' })).toMatchObject({ isError: false, wrote: false, working: { id: 'redesign', name: 'Redesign' } });
    const missing = await useVersion(client, 'bakery', { version_id: 'gone' });
    expect(missing.isError).toBe(true);
    expect(missing).not.toHaveProperty('working');
    expect(calls.map(call => call.path)).toEqual(['versions/redesign', 'versions/gone']);
  });
});

describe('a conversation and its branch', () => {
  const meta = (versionId = 'main'): ConversationMeta => ({ orgId: 'org-one', siteId: 'bakery', versionId, conversationId: 'conversation-1', userId: 'anna' });
  const turn = (startedAt: number, permission: TurnContext['permission'] = 'admin'): TurnContext => ({
    startedAt, permission, design: permission === 'admin', portalOrigin: 'https://portal.test', prompt: '', guidance: '', htmlBlockAllowed: true, review: false, content: 'Hello', attachments: [],
  });

  function conversation(options: { versionId?: string; permission?: TurnContext['permission'] } = {}) {
    const state = { branch: null as WorkingBranch | null, turn: turn(Date.now(), options.permission) };
    const host = createChatHost({
      meta: () => meta(options.versionId), turn: () => state.turn,
      branch: () => state.branch, setBranch: branch => { state.branch = branch; },
    });
    const next = (permission = options.permission) => { state.turn = turn(state.turn.startedAt + 1000, permission); };
    return { host, state, next };
  }

  beforeEach(() => {
    vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-secret-key-used-only-for-tests');
    api.calls = [];
    api.answer = call => {
      if (call.method === 'POST' && call.path === 'versions') return json({ version: { id: 'start-page-redesign', name: (call.body as { name: string }).name, kind: 'branch' } }, 201);
      if (call.method === 'POST' && call.path === 'versions/start-page-redesign/merge') return json({ ok: true, applied: { totalChanges: 1 } });
      if (call.method === 'GET' && call.path === 'versions/start-page-redesign') return json({ version: { name: 'start-page-redesign', kind: 'branch' } });
      return undefined;
    };
  });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('is offered the branch tools on the main version, to an editor as to an administrator', () => {
    for (const permission of ['write', 'admin'] as const) {
      const allowed = conversation({ permission }).host.allowed();
      for (const name of BRANCH_TOOL_NAMES) expect(allowed, `${permission} ${name}`).toContain(name);
    }
  });

  it('is not offered them in a conversation that was opened in a branch, and a call is refused', async () => {
    const { host } = conversation({ versionId: 'spring' });
    for (const name of BRANCH_TOOL_NAMES) expect(host.allowed()).not.toContain(name);
    const refused = await host.invoke('create_branch', { name: 'start-page-redesign' });
    expect(refused).toMatchObject({ isError: true, wrote: false });
    expect(api.calls).toEqual([]);
  });

  it('works in the branch after create_branch, records both as actions, and returns to main after the merge', async () => {
    const { host, state, next } = conversation();
    await host.invoke('read_page', { page_id: 'home' });
    expect(api.calls.at(-1)).toMatchObject({ path: 'pages/home', version: 'main' });

    const created = await host.invoke('create_branch', { name: 'start-page-redesign' });
    expect(created).toMatchObject({ isError: false, wrote: true, action: { type: 'create_branch', description: 'Create branch', target: 'start-page-redesign', item: { type: 'branch', id: 'start-page-redesign' } } });
    expect(created).not.toHaveProperty('working');
    expect(state.branch).toMatchObject({ id: 'start-page-redesign', name: 'start-page-redesign' });

    // Every tool now reads and writes the branch, and its changes say so.
    const changed = await host.invoke('update_page', { page_id: 'home', patch: { title: 'Welcome' }, save: true });
    expect(api.calls.at(-1)).toMatchObject({ method: 'PATCH', path: 'pages/home', version: 'start-page-redesign' });
    expect(changed.action).toMatchObject({ type: 'update_page', version: 'start-page-redesign', item: { type: 'page', id: 'home' } });
    expect(changed.text).not.toContain('large_direct_change');

    // The same message cannot merge what the person has not seen.
    const early = await host.invoke('merge_branch', {});
    expect(early).toMatchObject({ isError: true });
    expect(early).not.toHaveProperty('action');
    expect(api.calls.some(call => call.path.endsWith('/merge'))).toBe(false);
    expect(state.branch?.id).toBe('start-page-redesign');

    // The person's next message approves it: the conversation is still in the branch, and merges it.
    next();
    await host.invoke('read_page', { page_id: 'home' });
    expect(api.calls.at(-1)).toMatchObject({ version: 'start-page-redesign' });
    const merged = await host.invoke('merge_branch', {});
    expect(merged).toMatchObject({ isError: false, wrote: true, action: { type: 'merge_branch', description: 'Merge branch', target: 'start-page-redesign', item: { type: 'branch', id: 'start-page-redesign' } } });
    expect(api.calls.at(-1)).toMatchObject({ method: 'POST', path: 'versions/start-page-redesign/merge', version: 'main' });
    expect(state.branch).toBeNull();
    await host.invoke('read_page', { page_id: 'home' });
    expect(api.calls.at(-1)).toMatchObject({ version: 'main' });
  });

  it('goes to the main version for a small change with use_version, and back, without losing what the person has seen', async () => {
    const { host, state, next } = conversation();
    await host.invoke('create_branch', { name: 'start-page-redesign' });
    await host.invoke('update_page', { page_id: 'home', patch: { title: 'Welcome' }, save: true });
    next();
    expect(await host.invoke('use_version', { version_id: 'main' })).toMatchObject({ isError: false, wrote: false });
    expect(state.branch).toBeNull();
    const direct = await host.invoke('update_page', { page_id: 'contact', patch: { fields: { phone: '08-123 45' } }, save: true });
    expect(api.calls.at(-1)).toMatchObject({ path: 'pages/contact', version: 'main' });
    expect(direct.action).not.toHaveProperty('version');
    await host.invoke('use_version', { version_id: 'start-page-redesign' });
    expect(state.branch).toMatchObject({ id: 'start-page-redesign', changedAt: 0 });
    // Nothing changed in the branch in this message: it is as the person last saw it.
    expect(await host.invoke('merge_branch', {})).toMatchObject({ isError: false });
  });

  it('gives a person who is not a site administrator a clear answer, and leaves the conversation where it was', async () => {
    api.answer = call => call.path === 'versions' ? refuse403('Creating a branch') : call.path.endsWith('/merge') ? refuse403('Merging a branch') : undefined;
    const { host, state } = conversation({ permission: 'write' });
    const created = await host.invoke('create_branch', { name: 'start-page-redesign' });
    expect(created).toMatchObject({ isError: true, wrote: false });
    expect(created.text).toContain('does not allow creating a branch: that needs a site administrator');
    expect(created).not.toHaveProperty('action');
    expect(state.branch).toBeNull();
    const merged = await host.invoke('merge_branch', { version_id: 'someone-elses' });
    expect(merged.text).toContain('does not allow merging a branch: that needs a site administrator');
    // The person's own token asked: the REST API decided, not the tool.
    expect(api.calls.map(call => `${call.method} ${call.path}`)).toEqual(['POST versions', 'POST versions/someone-elses/merge']);
    await host.invoke('read_page', { page_id: 'home' });
    expect(api.calls.at(-1)).toMatchObject({ version: 'main' });
  });

  it('says how to go on when the branch it works in was deleted', async () => {
    const { host, state } = conversation();
    await host.invoke('create_branch', { name: 'start-page-redesign' });
    api.answer = () => json({ error: 'Unknown version "start-page-redesign"' }, 404);
    const read = await host.invoke('read_page', { page_id: 'home' });
    expect(read.isError).toBe(true);
    expect(read.text).toContain('Call use_version with "main"');
    expect(state.branch?.id).toBe('start-page-redesign');
  });

  it('remarks on a large change made directly on the main version, and not on a small one or one in a branch', async () => {
    const { host } = conversation();
    const first = await host.invoke('remove_block', { page_id: 'home', block_id: 'b1' });
    expect(first).toMatchObject({ isError: false, wrote: true });
    expect(first.text).not.toContain('large_direct_change');
    const second = await host.invoke('remove_block', { page_id: 'home', block_id: 'b2' });
    expect(second.text).toContain('[Typeroll check, large_direct_change: this message has removed 2 blocks from "home" directly in the site\'s main version.');
    expect(second.text).toContain('create_branch');
    expect(second).toMatchObject({ isError: false, wrote: true, action: { type: 'remove_block' } });
    // The answer itself is still first, as the tool gave it.
    expect(JSON.parse(second.text.split('\n\n[Typeroll check')[0]!)).toEqual({ ok: true });

    const other = conversation();
    await other.host.invoke('create_branch', { name: 'start-page-redesign' });
    await other.host.invoke('remove_block', { page_id: 'home', block_id: 'b1' });
    expect((await other.host.invoke('remove_block', { page_id: 'home', block_id: 'b2' })).text).not.toContain('large_direct_change');
  });
});

describe('the remark about a large direct change', () => {
  const answer = (body: unknown = { ok: true }) => JSON.stringify(body);
  const published = { visibility: { state: 'waiting', record: { status: 'published' }, site: { published_at: '2026-12-01T00:00:00.000Z' } } };

  it('is not made for small, precise changes', () => {
    const changes = newTurnChanges();
    expect(largeChangeRemark(changes, 'update_block', { page_id: 'contact', block_id: 'phone', data: { text: '08-123 45' } }, answer())).toBeNull();
    expect(largeChangeRemark(changes, 'update_page', { page_id: 'contact', patch: { title: 'Contact us' }, save: true }, answer(published))).toBeNull();
    expect(largeChangeRemark(changes, 'remove_block', { page_id: 'contact', block_id: 'old' }, answer())).toBeNull();
    expect(largeChangeRemark(changes, 'update_site_fields', { values: { phone: '08-123 45' } }, answer())).toBeNull();
    expect(largeChangeRemark(changes, 'commit_working_copy', { target: { kind: 'page', id: 'contact' } }, answer(published))).toBeNull();
    expect(largeChangeRemark(changes, 'batch_update_pages', { updates: [{ page_id: 'a' }, { page_id: 'b' }] }, answer())).toBeNull();
  });

  it('is made once when a message replaces the whole body of a page', () => {
    const changes = newTurnChanges();
    const remark = largeChangeRemark(changes, 'update_page', { page_id: 'home', patch: { blocks: [] }, save: true }, answer(published));
    expect(remark).toContain('replaced the whole body of "home"');
    expect(remark).toContain('restore_page_revision');
    expect(largeChangeRemark(changes, 'update_page', { page_id: 'home', patch: { body_html: '<p>New</p>' } }, answer(published))).toBeNull();
    expect(largeChangeRemark(changes, 'replace_page', { page_id: 'about', page: { title: 'About' } }, answer(published))).toContain('"about"');
  });

  it('is made when a message has made many block changes to one page, counted per page', () => {
    const changes = newTurnChanges();
    const remarks = Array.from({ length: BLOCK_CHANGES_REMARK + 2 }, (_, index) => largeChangeRemark(changes, index % 2 ? 'add_block' : 'update_block', { page_id: 'home', block_id: `b${index}` }, answer()));
    expect(remarks.map(Boolean)).toEqual([...Array(BLOCK_CHANGES_REMARK - 1).fill(false), true, false, false]);
    expect(remarks[BLOCK_CHANGES_REMARK - 1]).toContain(`made ${BLOCK_CHANGES_REMARK} block changes to "home"`);
    expect(largeChangeRemark(changes, 'update_block', { page_id: 'about', block_id: 'b1' }, answer())).toBeNull();
    // A header is counted under its own name.
    expect(largeChangeRemark(changes, 'remove_block', { target: { kind: 'partial', id: 'header' }, block_id: 'a' }, answer())).toBeNull();
    expect(largeChangeRemark(changes, 'remove_block', { target: { kind: 'partial', id: 'header' }, block_id: 'b' }, answer())).toContain('removed 2 blocks from "partial:header"');
  });

  it('is made for a change across pages, except a dry run', () => {
    const changes = newTurnChanges();
    expect(largeChangeRemark(changes, 'bulk_replace_text', { pattern: 'a', replacement: 'b', dry_run: true }, answer())).toBeNull();
    expect(largeChangeRemark(changes, 'batch_update_pages', { updates: [{}, {}, {}] }, answer())).toContain('changed 3 pages in one call');
    expect(largeChangeRemark(newTurnChanges(), 'bulk_replace_text', { pattern: 'a', replacement: 'b' }, answer())).toContain('replaced text across pages');
  });

  it('is not made for a page the message created, a draft, or a site that was never published', () => {
    const changes = newTurnChanges();
    expect(largeChangeRemark(changes, 'create_page', { title: 'Catering' }, answer({ page: { id: 'catering' } }))).toBeNull();
    for (let index = 0; index < 10; index++) expect(largeChangeRemark(changes, 'add_block', { page_id: 'catering', block: {} }, answer())).toBeNull();
    expect(largeChangeRemark(changes, 'update_page', { page_id: 'catering', patch: { blocks: [] } }, answer())).toBeNull();
    expect(largeChangeRemark(changes, 'update_page', { page_id: 'ideas', patch: { blocks: [] } }, answer({ visibility: { state: 'draft', record: { status: 'draft' }, site: { published_at: '2026-12-01T00:00:00.000Z' } } }))).toBeNull();
    expect(largeChangeRemark(changes, 'update_page', { page_id: 'home', patch: { blocks: [] } }, answer({ visibility: { state: 'waiting', record: { status: 'published' }, site: { published_at: null } } }))).toBeNull();
  });
});

describe('the actions of an answer', () => {
  it('keep a change in a branch and a change of the same page in the main version as two lines', () => {
    const call = (id: string, name: string) => ({ type: 'toolCall', id, name, arguments: { page_id: 'home' } });
    const result = (id: string, version?: string) => ({ role: 'toolResult', toolCallId: id, toolName: 'update_page', content: [{ type: 'text', text: '{}' }],
      details: { name: 'update_page', wrote: true, action: chatActionFor('bakery', 'update_page', { page_id: 'home' }, '{}', version ? { version } : {}) } });
    const view = { docs: {}, entries: [{ id: 'e1', kind: 'pi.assistant', model: [
      { role: 'assistant', timestamp: 0, content: [call('c1', 'update_page'), call('c2', 'update_page'), call('c3', 'update_page')] },
      result('c1'), result('c2', 'redesign'), result('c3', 'redesign'),
    ] }] };
    const [answer] = project(view as never);
    expect(answer!.actions).toHaveLength(2);
    expect(answer!.actions!.map(action => action.version)).toEqual([undefined, 'redesign']);
    expect(answer!.actions![1]).toMatchObject({ item: { type: 'page', id: 'home' }, target: 'home', version: 'redesign' });
  });
});
