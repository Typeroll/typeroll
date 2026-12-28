// One conversation run by Pi's durable harness (lib/chat/engine.ts), offline:
// Pi's faux provider answers for the model and the harness keeps its state in
// memory.

import { afterEach, describe, expect, it } from 'vitest';
import { createModels } from '@earendil-works/pi-ai/models';
import type { ModelUsageTotal } from '../../lib/ai/usage-ledger';
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall, type FauxResponseFactory, type FauxResponseStep } from '@earendil-works/pi-ai/providers/faux';
import { MemoryStorage } from '@earendil-works/pi-durable';
import {
  ChatEngine, MAX_MODEL_REQUESTS, MAX_TOOL_CALLS, MAX_TOOL_RESULT_CHARS, reviewMessage,
  type ChatEngineHost, type EngineToolResult, type TurnWrite,
} from '../../lib/chat/engine';

type Context = Parameters<FauxResponseFactory>[0];
interface Seen { role: string; content: unknown; [key: string]: unknown }

const TOOL = (name: string) => ({ name, description: `Runs ${name}.`, parameters: { type: 'object', properties: { page_id: { type: 'string' }, name: { type: 'string' }, arguments: { type: 'object' } } } });
const calls = (...tools: Array<[string, Record<string, unknown>?]>) => fauxAssistantMessage(tools.map(([name, args]) => fauxToolCall(name, (args ?? {}) as never)), { stopReason: 'toolUse' });
const message = (id: string, text = 'Add a heading') => ({ id, text, content: text, created_at: '2026-01-01T00:00:00.000Z' });
const textOf = (content: unknown): string => Array.isArray(content) ? content.map(part => (part as { text?: string }).text ?? '').join('') : String(content ?? '');

const open: ChatEngine[] = [];
afterEach(async () => { await Promise.all(open.splice(0).map(engine => engine.close().catch(() => {}))); });

async function start(responses: FauxResponseStep[], over: Partial<ChatEngineHost> = {}, provider: { tokensPerSecond?: number } = {}) {
  const faux = fauxProvider({ models: [{ id: 'm', input: ['text', 'image'] }], ...provider });
  const models = createModels();
  models.setProvider(faux.provider);
  /** What the provider was sent, request by request. */
  const requests: Seen[][] = [];
  faux.setResponses(responses.map(step => (typeof step === 'function'
    ? step
    : () => step)).map(step => (async (context: Context, ...rest: [never, never, never]) => {
    requests.push(structuredClone(context.messages) as unknown as Seen[]);
    return step(context, ...rest);
  }) as FauxResponseFactory));
  const reports: string[] = [];
  const invoked: Array<{ name: string; args: Record<string, unknown> }> = [];
  const changes: boolean[] = [];
  const host: ChatEngineHost = {
    models, model: () => ({ provider: faux.provider.id, modelId: 'm' }),
    catalog: [TOOL('read_page'), TOOL('update_block'), TOOL('call_tool')],
    allowed: () => ['read_page', 'update_block', 'call_tool'],
    systemPrompt: () => 'You are the assistant of the site Example.',
    invoke: async (name, args) => {
      invoked.push({ name, args });
      return { text: JSON.stringify({ ok: true }), isError: false, wrote: name !== 'read_page' };
    },
    changed: working => { changes.push(working); },
    report: (error, where) => { reports.push(`${where}: ${error instanceof Error ? error.message : String(error)}`); },
    ...over,
  };
  const storage = new MemoryStorage();
  const engine = await ChatEngine.open(storage, host);
  open.push(engine);
  return { engine, faux, host, storage, requests, reports, invoked, changes };
}

/** Resolves when the engine has no run and no waiting message; told by the engine, with a bound. */
function settled(engine: ChatEngine, ms = 4000): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => { clearTimeout(timer); unsubscribe(); resolve(); };
    const unsubscribe = engine.subscribe(() => { if (!engine.working) done(); });
    const timer = setTimeout(() => { unsubscribe(); reject(new Error('The run did not end.')); }, ms);
    if (!engine.working) done();
  });
}

async function run(engine: ChatEngine, id: string, text?: string) {
  expect(await engine.send(message(id, text))).toBe('accepted');
  expect(engine.working).toBe(true);
  await settled(engine);
}

/** A tool that waits until the test lets it go, so a run can be caught mid-flight. */
function gate() {
  let release!: () => void, entered!: () => void;
  const open = new Promise<void>(resolve => { release = resolve; });
  const reached = new Promise<void>(resolve => { entered = resolve; });
  return { release, reached, wait: async () => { entered(); await open; } };
}

describe('a message', () => {
  it('runs its tools, settles idle and leaves the person\'s message and one answer', async () => {
    const action = (page: string) => ({ type: 'update_block', description: 'Update block', target: page, href: `/app/sites/s/pages/${page}`, link_label: 'Edit page' });
    const { engine, invoked, reports, changes } = await start([
      calls(['read_page', { page_id: 'home' }]),
      fauxAssistantMessage([fauxText('Changing both.'), fauxToolCall('update_block', { page_id: 'home' }), fauxToolCall('update_block', { page_id: 'about' })], { stopReason: 'toolUse' }),
      calls(['update_block', { page_id: 'home' }]),
      fauxAssistantMessage('Both pages are updated.'),
    ], {
      invoke: async (name, args) => {
        invoked.push({ name, args });
        return name === 'read_page'
          ? { text: '{"title":"Home"}', isError: false, wrote: false }
          : { text: '{"ok":true}', isError: false, wrote: true, action: action(String(args.page_id)) };
      },
    });
    expect(engine.snapshot('conv')).toMatchObject({ id: 'conv', status: 'idle', messages: [] });
    await engine.send({ ...message('client-msg-1'), attachments: [{ cdn_url: 'https://cdn.test/a.png', filename: 'a.png' }] });
    expect(engine.snapshot('conv').status).toBe('working');
    await settled(engine);

    const snapshot = engine.snapshot('conv');
    expect(snapshot.status).toBe('idle');
    expect(snapshot.live).toBeUndefined();
    expect(snapshot.messages).toHaveLength(2);
    expect(snapshot.messages[0]).toEqual({
      id: 'client-msg-1', role: 'user', text: 'Add a heading', created_at: '2026-01-01T00:00:00.000Z',
      attachments: [{ cdn_url: 'https://cdn.test/a.png', filename: 'a.png' }],
    });
    const answer = snapshot.messages[1]!;
    expect(answer).toMatchObject({ role: 'assistant', text: 'Both pages are updated.' });
    expect(answer.id).toMatch(/^a-/);
    expect(answer.error).toBeUndefined();
    expect(answer.after_review).toBeUndefined();
    expect(Number.isNaN(Date.parse(answer.created_at))).toBe(false);
    expect(answer.tool_calls).toEqual([
      { name: 'read_page', ok: true }, { name: 'update_block', ok: true }, { name: 'update_block', ok: true }, { name: 'update_block', ok: true },
    ]);
    // One line per changed page; the page changed last comes last.
    expect(answer.actions).toEqual([action('about'), action('home')]);
    expect(invoked.map(call => call.name)).toEqual(['read_page', 'update_block', 'update_block', 'update_block']);
    expect(reports).toEqual([]);
    expect(changes.at(-1)).toBe(false);
    expect(changes).toContain(true);
  });

  it('reaches the model as text, after the prompt, with only the tools this person may use', async () => {
    const { engine, requests } = await start([fauxAssistantMessage('Hello.')], { allowed: () => ['read_page'] });
    await run(engine, 'client-msg-1', 'What is on the start page?');
    expect(requests).toHaveLength(1);
    const sent = requests[0]!;
    const user = sent.at(-1)!;
    expect(user.role).toBe('user');
    expect(user.content).toEqual([{ type: 'text', text: 'What is on the start page?' }]);
    const system = sent.find(entry => entry.role === 'system')!;
    expect(JSON.stringify(system)).toContain('You are the assistant of the site Example.');
    expect((system.toolsAdded as Array<{ name: string }>).map(tool => tool.name)).toEqual(['read_page']);
  });

  it('is given to the model as its content, while the snapshot keeps what the person wrote', async () => {
    const { engine, requests } = await start([fauxAssistantMessage('Done.')]);
    await engine.send({ id: 'client-msg-1', text: 'Make this bigger', content: '[The user is on the page "Home" (id: home, address: /).]\nMake this bigger', created_at: '2026-01-01T00:00:00.000Z' });
    await settled(engine);
    expect(textOf(requests[0]!.at(-1)!.content)).toBe('[The user is on the page "Home" (id: home, address: /).]\nMake this bigger');
    expect(engine.snapshot('c').messages[0]!.text).toBe('Make this bigger');
  });

  it('sent again with the same id adds nothing, while it runs and after', async () => {
    const hold = gate();
    const { engine, faux, invoked } = await start([calls(['update_block']), fauxAssistantMessage('Done.'), fauxAssistantMessage('Never asked for.')], {
      invoke: async (name, args) => { invoked.push({ name, args }); await hold.wait(); return { text: '{}', isError: false, wrote: false }; },
    });
    expect(await engine.send(message('client-msg-1'))).toBe('accepted');
    await hold.reached;
    expect(engine.has('client-msg-1')).toBe(true);
    expect(await engine.send(message('client-msg-1'))).toBe('accepted');
    hold.release();
    await settled(engine);
    expect(await engine.send(message('client-msg-1'))).toBe('accepted');
    await settled(engine);
    expect(engine.working).toBe(false);
    expect(engine.snapshot('c').messages.map(entry => [entry.role, entry.text])).toEqual([['user', 'Add a heading'], ['assistant', 'Done.']]);
    expect(faux.state.callCount).toBe(2);
    expect(invoked).toHaveLength(1);
    expect(engine.has('client-msg-2')).toBe(false);
  });

  it('is refused as busy while the previous one is being worked on, and accepted once that has ended', async () => {
    const hold = gate();
    const { engine } = await start([calls(['update_block']), fauxAssistantMessage('First done.'), fauxAssistantMessage('Second done.')], {
      invoke: async () => { await hold.wait(); return { text: '{}', isError: false, wrote: false }; },
    });
    await engine.send(message('client-msg-1', 'First'));
    await hold.reached;
    expect(await engine.send(message('client-msg-2', 'Second'))).toBe('busy');
    const working = engine.snapshot('c');
    expect(working.status).toBe('working');
    expect(working.live?.tool_calls).toEqual([{ name: 'update_block', ok: true, running: true }]);
    expect(working.messages.map(entry => entry.text)).toEqual(['First', '']);
    expect(working.messages[1]!.tool_calls).toEqual([{ name: 'update_block', ok: true, running: true }]);
    expect(engine.has('client-msg-2')).toBe(false);
    hold.release();
    await settled(engine);
    await run(engine, 'client-msg-2', 'Second');
    expect(engine.snapshot('c').messages.map(entry => entry.text)).toEqual(['First', 'First done.', 'Second', 'Second done.']);
  });

  it('survives the engine: a new one on the same storage shows the same conversation', async () => {
    const { engine, storage, host } = await start([fauxAssistantMessage('Done.')]);
    await run(engine, 'client-msg-1');
    const before = engine.snapshot('c');
    const again = await ChatEngine.open(storage, host);
    open.push(again);
    const after = again.snapshot('c');
    expect(after.messages).toEqual(before.messages);
    expect(after.status).toBe('idle');
    expect(again.has('client-msg-1')).toBe(true);
  });
});

describe('what readers are told', () => {
  it('a growing revision for every change, and the status at each end of a run', async () => {
    const { engine, changes } = await start([calls(['read_page']), fauxAssistantMessage('Done.')]);
    const revisions: number[] = [];
    const unsubscribe = engine.subscribe(revision => revisions.push(revision));
    const first = engine.snapshot('c').revision;
    await run(engine, 'client-msg-1');
    expect(revisions.length).toBeGreaterThan(1);
    expect(revisions[0]).toBeGreaterThan(first);
    expect(revisions).toEqual([...revisions].sort((a, b) => a - b));
    expect(new Set(revisions).size).toBe(revisions.length);
    expect(engine.snapshot('c').revision).toBe(revisions.at(-1));
    expect(changes[0]).toBe(true);
    expect(changes.at(-1)).toBe(false);
    expect(changes.filter(working => !working)).toHaveLength(1);
    unsubscribe();
    const seen = revisions.length;
    await run(engine, 'client-msg-2');
    expect(revisions).toHaveLength(seen);
  });

  it('a listener that throws is reported and does not stop the run or the other listeners', async () => {
    const { engine, reports } = await start([fauxAssistantMessage('Done.')]);
    let told = 0;
    engine.subscribe(() => { throw new Error('reader went away'); });
    engine.subscribe(() => { told += 1; });
    await run(engine, 'client-msg-1');
    expect(engine.snapshot('c').messages.at(-1)!.text).toBe('Done.');
    expect(told).toBeGreaterThan(0);
    expect(reports.some(line => line.startsWith('chat/listener: reader went away'))).toBe(true);
  });

  it('the tool that call_tool ran, by its own name', async () => {
    const { engine } = await start([calls(['call_tool', { name: 'create_redirect', arguments: { from_path: '/a', to_path: '/b' } }]), fauxAssistantMessage('Done.')]);
    await run(engine, 'client-msg-1');
    expect(engine.snapshot('c').messages[1]!.tool_calls).toEqual([{ name: 'create_redirect', ok: true }]);
  });

  it('tools asked for in one step run one after the other, in the order the model named them', async () => {
    const order: string[] = [];
    const { engine } = await start([calls(['update_block', { page_id: 'home' }], ['call_tool', { name: 'commit_working_copy' }]), fauxAssistantMessage('Saved.')], {
      // The change takes longer than the save: run together, the save would end first and find nothing to save.
      invoke: async name => {
        order.push(`${name} starts`);
        await new Promise(resolve => setTimeout(resolve, name === 'update_block' ? 40 : 0));
        order.push(`${name} ends`);
        return { text: '{}', isError: false, wrote: true };
      },
    });
    await run(engine, 'client-msg-1');
    expect(order).toEqual(['update_block starts', 'update_block ends', 'call_tool starts', 'call_tool ends']);
  });

  it('a failed tool call as not ok, without a line for a change that was not made', async () => {
    const { engine } = await start([calls(['update_block', { page_id: 'home' }]), fauxAssistantMessage('That did not work.')], {
      invoke: async () => ({ text: 'Error: 403', isError: true, wrote: true, action: { type: 'update_block', description: 'Update block', href: '/app/sites/s/pages/home' } }),
    });
    await run(engine, 'client-msg-1');
    const answer = engine.snapshot('c').messages[1]!;
    expect(answer.tool_calls).toEqual([{ name: 'update_block', ok: false, error: 'Error: 403' }]);
    expect(answer.actions).toBeUndefined();
    expect(answer.text).toBe('That did not work.');
  });

  it('a model error as the reason on the answer, with no text', async () => {
    const { engine } = await start([fauxAssistantMessage('Half an ans', { stopReason: 'error', errorMessage: 'The model is overloaded.' })]);
    await run(engine, 'client-msg-1');
    const snapshot = engine.snapshot('c');
    expect(snapshot.status).toBe('idle');
    expect(snapshot.messages).toHaveLength(2);
    expect(snapshot.messages[1]).toMatchObject({ role: 'assistant', text: '', error: 'The model is overloaded.' });
    // A provider's own text has no code: no client replaces it with general words.
    expect(snapshot.messages[1]!.error_code).toBeUndefined();
  });

  it('a model error without a message in general words, and the next message is answered', async () => {
    const { engine } = await start([fauxAssistantMessage('', { stopReason: 'error' }), fauxAssistantMessage('Here now.')]);
    await run(engine, 'client-msg-1');
    expect(engine.snapshot('c').messages[1]!.error).toBeTruthy();
    expect(engine.snapshot('c').messages[1]!.error_code).toBe('no_answer');
    expect(engine.snapshot('c').messages[1]!.text).toBe('');
    await run(engine, 'client-msg-2', 'Again');
    const messages = engine.snapshot('c').messages;
    expect(messages.at(-1)).toMatchObject({ role: 'assistant', text: 'Here now.' });
    expect(messages.at(-1)!.error).toBeUndefined();
  });
});

describe('why a call failed', () => {
  it('is plain text: the harness\'s own markup is never shown to a reader', async () => {
    const { toolFailureReason } = await import('../../lib/chat/engine');
    expect(toolFailureReason('<harness> [error] Tool list_styles is not available </harness>')).toBe('Tool list_styles is not available');
    expect(toolFailureReason('  Block not found.\n')).toBe('Block not found.');
  });
});

describe('stopping', () => {
  it('ends a run whose tool is in flight; the answer says it was stopped and the conversation goes on', async () => {
    const hold = gate();
    const { engine, faux } = await start([
      fauxAssistantMessage([fauxText('Working on it.'), fauxToolCall('update_block', {})], { stopReason: 'toolUse' }),
      fauxAssistantMessage('After the stop.'),
    ], { invoke: async () => { await hold.wait(); return { text: '{}', isError: false, wrote: true }; } });
    await engine.send(message('client-msg-1'));
    await hold.reached;
    const stopping = engine.stop();
    hold.release();
    await stopping;
    await settled(engine);
    const snapshot = engine.snapshot('c');
    expect(snapshot.status).toBe('idle');
    expect(snapshot.live).toBeUndefined();
    expect(snapshot.messages).toHaveLength(2);
    expect(snapshot.messages[1]).toMatchObject({ role: 'assistant', text: 'Working on it.', error: 'Stopped.', error_code: 'stopped', tool_calls: [{ name: 'update_block', ok: false }] });
    // The model was not asked again for the stopped message.
    expect(faux.state.callCount).toBe(1);
    await run(engine, 'client-msg-2', 'Go on');
    expect(engine.snapshot('c').messages.at(-1)).toMatchObject({ role: 'assistant', text: 'After the stop.' });
    expect(engine.snapshot('c').messages).toHaveLength(4);
  });

  it('ends an answer being written and keeps what was written, marked as stopped', async () => {
    const { engine } = await start([fauxAssistantMessage('word '.repeat(400))], {}, { tokensPerSecond: 40 });
    await engine.send(message('client-msg-1'));
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Nothing was written.')), 4000);
      const unsubscribe = engine.subscribe(() => { if (engine.snapshot('c').live?.text) { clearTimeout(timer); unsubscribe(); resolve(); } });
    });
    await engine.stop();
    await settled(engine);
    const answer = engine.snapshot('c').messages[1]!;
    expect(answer.error).toBe('Stopped.');
    expect(answer.error_code).toBe('stopped');
    expect(answer.text.startsWith('word')).toBe(true);
    expect(answer.text.length).toBeLessThan(2000);
  });

  it('does nothing to a conversation that is not working', async () => {
    const { engine } = await start([fauxAssistantMessage('Done.')]);
    await engine.stop();
    await run(engine, 'client-msg-1');
    await engine.stop();
    expect(engine.snapshot('c').messages.map(entry => [entry.text, entry.error])).toEqual([['Add a heading', undefined], ['Done.', undefined]]);
  });
});

describe('the limits of one message', () => {
  const limitNote = (seen: Seen[]) => seen.filter(entry => entry.role === 'toolResult' && textOf(entry.content).includes('The limit of work for one message is reached')).length;

  it('refuses tool calls past the limit with a message that tells the model to answer, and the run ends with that answer', async () => {
    const perRequest = 16;
    const { engine, invoked, requests } = await start(Array.from({ length: 12 }, (): FauxResponseFactory => context => (
      limitNote(context.messages as unknown as Seen[])
        ? fauxAssistantMessage('I updated the first pages. Ask me to continue with the rest.')
        : calls(...Array.from({ length: perRequest }, (): [string] => ['update_block']))
    )));
    await run(engine, 'client-msg-1');
    expect(invoked).toHaveLength(MAX_TOOL_CALLS);
    const asked = Math.ceil((MAX_TOOL_CALLS + 1) / perRequest);
    expect(requests).toHaveLength(asked + 1);
    expect(limitNote(requests.at(-1)!)).toBe(asked * perRequest - MAX_TOOL_CALLS);
    const answer = engine.snapshot('c').messages[1]!;
    expect(answer.text).toBe('I updated the first pages. Ask me to continue with the rest.');
    expect(answer.error).toBeUndefined();
    expect(answer.tool_calls).toHaveLength(asked * perRequest);
    expect(answer.tool_calls!.filter(call => call.ok)).toHaveLength(MAX_TOOL_CALLS);
    expect(answer.tool_calls!.some(call => call.running)).toBe(false);
  });

  it('refuses tool calls once the model has been asked as often as one message allows', async () => {
    const { engine, invoked, requests } = await start(Array.from({ length: MAX_MODEL_REQUESTS + 5 }, (): FauxResponseFactory => context => (
      limitNote(context.messages as unknown as Seen[]) ? fauxAssistantMessage('This is as far as I got.') : calls(['read_page'])
    )));
    await run(engine, 'client-msg-1');
    expect(invoked).toHaveLength(MAX_MODEL_REQUESTS - 1);
    expect(requests).toHaveLength(MAX_MODEL_REQUESTS + 1);
    expect(engine.snapshot('c').messages[1]!.text).toBe('This is as far as I got.');
  });

  it('ends a run whose model goes on calling tools after it was told to answer, and says why', async () => {
    const { engine, invoked, faux } = await start(Array.from({ length: 200 }, () => calls(['update_block'])));
    await run(engine, 'client-msg-1');
    expect(invoked).toHaveLength(MAX_MODEL_REQUESTS - 1);
    expect(faux.state.callCount).toBeGreaterThan(MAX_MODEL_REQUESTS);
    expect(faux.state.callCount).toBeLessThanOrEqual(MAX_MODEL_REQUESTS + 5);
    const snapshot = engine.snapshot('c');
    expect(snapshot.status).toBe('idle');
    expect(snapshot.messages).toHaveLength(2);
    expect(snapshot.messages[1]!.text).toBe('');
    expect(snapshot.messages[1]!.error).toContain('limit of work for one message');
    expect(snapshot.messages[1]!.error_code).toBe('run_limit');
  });

  it('start again with the next message', async () => {
    const perRequest = 16, rounds = Math.ceil((MAX_TOOL_CALLS + 1) / perRequest);
    const { engine, invoked } = await start([
      ...Array.from({ length: rounds }, () => calls(...Array.from({ length: perRequest }, (): [string] => ['update_block']))),
      fauxAssistantMessage('Stopped at the limit.'),
      calls(['update_block']),
      fauxAssistantMessage('Continued.'),
    ]);
    await run(engine, 'client-msg-1');
    expect(invoked).toHaveLength(MAX_TOOL_CALLS);
    await run(engine, 'client-msg-2', 'Continue');
    expect(invoked).toHaveLength(MAX_TOOL_CALLS + 1);
    expect(engine.snapshot('c').messages.at(-1)).toMatchObject({ text: 'Continued.', tool_calls: [{ name: 'update_block', ok: true }] });
  });

  it('cut a tool answer that is longer than the model is given, with a note', async () => {
    const long = 'x'.repeat(MAX_TOOL_RESULT_CHARS + 500), short = 'y'.repeat(MAX_TOOL_RESULT_CHARS);
    const { engine, requests } = await start([calls(['read_page', { page_id: 'long' }], ['read_page', { page_id: 'short' }]), fauxAssistantMessage('Read.')], {
      invoke: async (_name, args) => ({ text: args.page_id === 'long' ? long : short, isError: false, wrote: false }),
    });
    await run(engine, 'client-msg-1');
    const [first, second] = requests[1]!.filter(entry => entry.role === 'toolResult').map(entry => textOf(entry.content));
    expect(first!.startsWith('x'.repeat(MAX_TOOL_RESULT_CHARS))).toBe(true);
    expect(first).not.toContain('x'.repeat(MAX_TOOL_RESULT_CHARS + 1));
    expect(first).toContain(`[The answer is longer than fits here (${long.length} characters). Ask for less`);
    expect(second).toBe(short);
  });

  it('give the model a long answer of many lines whole, up to that length', async () => {
    // Tool answers are indented JSON: thousands of short lines well inside the limit.
    const lines = Array.from({ length: 4000 }, (_, index) => `  "k${index}": 1,`).join('\n');
    expect(lines.length).toBeLessThan(MAX_TOOL_RESULT_CHARS);
    const wide = 'å'.repeat(MAX_TOOL_RESULT_CHARS);
    const { engine, requests } = await start([calls(['read_page', { page_id: 'lines' }], ['read_page', { page_id: 'wide' }]), fauxAssistantMessage('Read.')], {
      invoke: async (_name, args) => ({ text: args.page_id === 'lines' ? lines : wide, isError: false, wrote: false }),
    });
    await run(engine, 'client-msg-1');
    expect(requests[1]!.filter(entry => entry.role === 'toolResult').map(entry => textOf(entry.content))).toEqual([lines, wide]);
  });
});

describe('the second reader', () => {
  function reviewer(remarks: (writes: readonly TurnWrite[], answer: string) => string[] | Promise<string[]>) {
    const asked: Array<{ writes: TurnWrite[]; answer: string }> = [];
    return { asked, review: async (writes: readonly TurnWrite[], answer: string) => { asked.push({ writes: structuredClone([...writes]), answer }); return remarks(writes, answer); } };
  }
  const wrote = async (name: string): Promise<EngineToolResult> => ({ text: '{"ok":true}', isError: false, wrote: name !== 'read_page' });

  it('is not asked about a message that changed nothing', async () => {
    const second = reviewer(() => ['Never shown.']);
    const { engine } = await start([calls(['read_page', { page_id: 'home' }]), fauxAssistantMessage('It says Welcome.')], { review: second.review, invoke: wrote });
    await run(engine, 'client-msg-1');
    expect(second.asked).toEqual([]);
    expect(engine.snapshot('c').messages).toHaveLength(2);
  });

  it('is not asked about a write that failed', async () => {
    const second = reviewer(() => ['Never shown.']);
    const { engine } = await start([calls(['update_block']), fauxAssistantMessage('It failed.')], { review: second.review, invoke: async () => ({ text: 'Error', isError: true, wrote: true }) });
    await run(engine, 'client-msg-1');
    expect(second.asked).toEqual([]);
  });

  it('is asked once, with the changes and the answer; its remarks go back and the corrected answer follows', async () => {
    const second = reviewer(() => ['The heading on Home is raw HTML: use core/heading.']);
    const { engine, requests, invoked } = await start([
      calls(['update_block', { page_id: 'home' }]),
      fauxAssistantMessage('The heading is in place.'),
      calls(['update_block', { page_id: 'home' }]),
      fauxAssistantMessage('I rebuilt the heading with the heading block.'),
    ], { review: second.review, invoke: async (name, args) => { invoked.push({ name, args }); return wrote(name); } });
    await run(engine, 'client-msg-1');

    expect(second.asked).toHaveLength(1);
    expect(second.asked[0]!.answer).toBe('The heading is in place.');
    expect(second.asked[0]!.writes).toEqual([{ name: 'update_block', arguments: { page_id: 'home' }, result: '{"ok":true}' }]);
    // The remarks reach the model as the message after its first answer.
    const remarks = requests[2]!.at(-1)!;
    expect(remarks.role).toBe('user');
    expect(textOf(remarks.content)).toBe(reviewMessage(['The heading on Home is raw HTML: use core/heading.']));
    expect(invoked).toHaveLength(2);

    const messages = engine.snapshot('c').messages;
    expect(messages.map(entry => [entry.role, entry.text, entry.after_review])).toEqual([
      ['user', 'Add a heading', undefined],
      ['assistant', 'The heading is in place.', undefined],
      ['assistant', 'I rebuilt the heading with the heading block.', true],
    ]);
    expect(messages[2]!.tool_calls).toEqual([{ name: 'update_block', ok: true }]);
    expect(messages[2]!.review_remarks).toEqual(['The heading on Home is raw HTML: use core/heading.']);
    // The instruction around the remarks are not a message of the conversation.
    expect(JSON.stringify(messages)).not.toContain('A second reader');
  });

  it('is asked again for the next message, with that message\'s changes only', async () => {
    const second = reviewer(() => []);
    const { engine } = await start([
      calls(['update_block', { page_id: 'home' }]), fauxAssistantMessage('One.'),
      calls(['update_block', { page_id: 'about' }]), fauxAssistantMessage('Two.'),
    ], { review: second.review, invoke: wrote });
    await run(engine, 'client-msg-1');
    await run(engine, 'client-msg-2', 'And the next');
    expect(second.asked.map(ask => ask.writes.map(write => write.arguments.page_id))).toEqual([['home'], ['about']]);
    // No remarks: nothing follows the answers.
    expect(engine.snapshot('c').messages.map(entry => entry.text)).toEqual(['Add a heading', 'One.', 'And the next', 'Two.']);
    expect(engine.snapshot('c').messages.some(entry => entry.after_review)).toBe(false);
  });

  it('that throws does not lose the answer', async () => {
    const second = reviewer(() => { throw new Error('reviewer unavailable'); });
    const { engine, reports, faux } = await start([calls(['update_block']), fauxAssistantMessage('The heading is in place.'), fauxAssistantMessage('Never asked for.')], { review: second.review, invoke: wrote });
    await run(engine, 'client-msg-1');
    expect(second.asked).toHaveLength(1);
    expect(reports).toEqual(['chat/review: reviewer unavailable']);
    expect(faux.state.callCount).toBe(2);
    const messages = engine.snapshot('c').messages;
    expect(messages).toHaveLength(2);
    expect(messages[1]).toMatchObject({ role: 'assistant', text: 'The heading is in place.' });
    expect(messages[1]!.error).toBeUndefined();
  });

  it('gives at most eight remarks, without empty ones', async () => {
    const second = reviewer(() => ['', ...Array.from({ length: 12 }, (_, index) => `Remark ${index + 1}`)]);
    const { engine, requests } = await start([calls(['update_block']), fauxAssistantMessage('Done.'), fauxAssistantMessage('Corrected.')], { review: second.review, invoke: wrote });
    await run(engine, 'client-msg-1');
    const told = textOf(requests[2]!.at(-1)!.content);
    expect(told.split('\n').filter(line => line.startsWith('- '))).toEqual(Array.from({ length: 8 }, (_, index) => `- Remark ${index + 1}`));
  });
});

describe('pictures', () => {
  it('are put into every request by hydrate, and what it returns is what the provider is sent', async () => {
    const given: Seen[][] = [];
    const picture = { type: 'image', data: 'AAAA', mimeType: 'image/png' };
    const { engine, requests } = await start([calls(['read_page']), fauxAssistantMessage('It shows a bakery.')], {
      hydrate: async messages => {
        given.push(structuredClone(messages) as Seen[]);
        const at = messages.findLastIndex(entry => entry.role === 'user');
        return messages.map((entry, index) => index === at ? { ...entry, content: [...(entry.content as unknown[]), picture] } : entry);
      },
    });
    await run(engine, 'client-msg-1', 'What does this show?');
    expect(given).toHaveLength(2);
    expect(requests).toHaveLength(2);
    for (const [index, sent] of requests.entries()) {
      const user = sent.findLast(entry => entry.role === 'user')!;
      expect(user.content).toEqual([{ type: 'text', text: 'What does this show?' }, picture]);
      // What hydrate was given is the transcript: the message as text only.
      expect(given[index]!.findLast(entry => entry.role === 'user')!.content).toEqual([{ type: 'text', text: 'What does this show?' }]);
    }
    // The picture is not kept in the conversation.
    expect(JSON.stringify(engine.snapshot('c'))).not.toContain('AAAA');
  });
  it('a tool shows are on the answer, each once, and not when the tool failed', async () => {
    const item = (id: string, more: Record<string, unknown> = {}) => ({ id, url: `/media/${id}`, filename: `${id}.jpg`, ...more });
    const shown: Record<string, EngineToolResult> = {
      read_page: { text: '{}', isError: false, wrote: false, media: [item('a'), item('b')] },
      update_block: { text: '{}', isError: false, wrote: false, media: [item('a', { proposed: true })] },
      call_tool: { text: 'Could not read it.', isError: true, wrote: false, media: [item('z')] },
    };
    const { engine } = await start([calls(['read_page']), calls(['update_block'], ['call_tool']), fauxAssistantMessage('Here they are.')], {
      invoke: async name => shown[name]!,
    });
    await run(engine, 'client-msg-1', 'What pictures do we have of the arena?');
    const answer = engine.snapshot('c').messages.at(-1)!;
    expect(answer.text).toBe('Here they are.');
    expect(answer.media).toEqual([item('b'), item('a', { proposed: true })]);
  });
});

describe('what the models have used', () => {
  it('is told to the host when the conversation opens and as it grows, by model, matching the conversation\'s own usage', async () => {
    const spent: ModelUsageTotal[][] = [];
    const { engine, storage, host, faux } = await start([calls(['read_page']), fauxAssistantMessage('Done.'), fauxAssistantMessage('Again.')], { spent: totals => { spent.push(totals); } });
    // A new conversation has used nothing: the host learns that before anything is added.
    expect(spent).toEqual([[]]);
    await run(engine, 'client-msg-1');
    const usage = engine.snapshot('c').usage!.assistant;
    expect(usage.requests).toBe(2);
    const last = spent.at(-1)!;
    expect(last).toHaveLength(1);
    expect(last[0]).toMatchObject({ provider: faux.provider.id, model: 'm', requests: 2, input_tokens: usage.input_tokens, output_tokens: usage.output_tokens });
    // The totals only grow, so the host can record the difference.
    const requests = spent.map(totals => totals[0]?.requests ?? 0);
    expect(requests).toEqual([...requests].sort((a, b) => a - b));

    // An engine opened on the same storage starts by telling what the transcript already holds.
    const reopened: ModelUsageTotal[][] = [];
    const again = await ChatEngine.open(storage, { ...host, spent: totals => { reopened.push(totals); } });
    open.push(again);
    expect(reopened).toEqual([last]);
    await run(again, 'client-msg-2');
    expect(reopened.at(-1)![0]).toMatchObject({ requests: 3 });
  });

  it('a host that fails to count is reported and the answer is still given', async () => {
    const { engine, reports } = await start([fauxAssistantMessage('Done.')], { spent: totals => { if (totals.length) throw new Error('ledger down'); } });
    await run(engine, 'client-msg-1');
    expect(engine.snapshot('c').messages.at(-1)!.text).toBe('Done.');
    expect(reports.some(report => report.startsWith('chat/usage: ledger down'))).toBe(true);
  });
});
