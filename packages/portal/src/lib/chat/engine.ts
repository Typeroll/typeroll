// One conversation with the built-in assistant, run by Pi's durable harness.
//
// The harness keeps the transcript, the running answer and every tool call
// in the storage it is given, so a conversation survives the process that
// runs it: a reader that joins late, or after a restart, sees the same state.
// This module knows Pi and nothing about Cloudflare or the portal's data; the
// conversation object (conversation-object.ts) supplies both through `host`.
//
// A run is bounded: a number of model requests and tool calls per message.
// Past the limit the remaining tool calls are refused with a message that
// tells the model to answer, so a run ends with an explanation, not silence.

import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { Models } from '@earendil-works/pi-ai/models';
import {
  ConversationBusy, createRegistry, defineExtension, defineTool, GenerationTask, Harness, hook, section, ToolTask,
  type Conversation, type ConversationView, type Storage, type Wake,
} from '@earendil-works/pi-durable';
import type { ChatActionSummary, ChatAttachmentRef, ChatMediaItem, ChatSnapshot, ChatSnapshotMessage, ChatToolCallSummary, ChatUsage } from './types';
import type { ModelUsageTotal } from '../ai/usage-ledger';

export const MAX_MODEL_REQUESTS = 30;
export const MAX_TOOL_CALLS = 80;
/** Longest tool answer given to the model; a longer one is cut with a note. */
export const MAX_TOOL_RESULT_CHARS = 60_000;
/** Messages a snapshot holds; older ones stay in the conversation but are not sent. */
export const SNAPSHOT_MESSAGES = 200;

const context = BACKGROUND_CONTEXT;

export interface EngineTool {
  name: string;
  description: string;
  /** JSON Schema of the arguments. */
  parameters: Record<string, unknown>;
}

export interface EngineToolResult {
  text: string;
  isError: boolean;
  /** Whether the call changed the site. */
  wrote: boolean;
  action?: ChatActionSummary;
  /** Files to show with the answer. */
  media?: ChatMediaItem[];
}

/** A change of the turn, as the reviewing model is shown it. */
export interface TurnWrite { name: string; arguments: Record<string, unknown>; result: string }

interface ModelMessage { role: string; content?: unknown; [key: string]: unknown }

export interface ChatEngineHost {
  models: Models;
  /** The model a run uses. */
  model(): { provider: string; modelId: string };
  thinkingLevel?: 'off' | 'minimal' | 'low' | 'medium' | 'high';
  /** Every tool a conversation can be offered, in a stable order. */
  catalog: readonly EngineTool[];
  /** Names of the catalog's tools the person of the running turn may use. */
  allowed(): readonly string[];
  /** The system prompt of the running turn. */
  systemPrompt(): string | undefined;
  invoke(name: string, args: Record<string, unknown>): Promise<EngineToolResult>;
  /** Replace the attachment markers of the newest message with the pictures themselves. */
  hydrate?(messages: readonly ModelMessage[]): Promise<readonly ModelMessage[]>;
  /** Remarks of the reviewing model on the turn's changes; empty when it has none. */
  review?(writes: readonly TurnWrite[], answer: string): Promise<string[]>;
  /** Called with what each model has answered so far, when a run ends or the transcript grows, and once when the conversation opens. */
  spent?(totals: ModelUsageTotal[]): void;
  /** Called with every change readers should see. */
  changed?(working: boolean): void;
  report?(error: unknown, where: string): void;
}

export interface EngineMessage {
  id: string;
  text: string;
  attachments?: ChatAttachmentRef[];
  created_at: string;
  /** What the model is given: the text with the attachments' addresses. */
  content: string;
}

export type SendOutcome = 'accepted' | 'busy';

interface UserEntryData { id: string; text: string; attachments?: ChatAttachmentRef[]; created_at: string }
interface ToolDetails { name?: string; action?: ChatActionSummary; wrote?: boolean; media?: ChatMediaItem[] }
/** Files one answer shows. */
const MAX_ANSWER_MEDIA = 24;

const REVIEW_KIND = 'chat.review';
/** Requests a model gets to answer in once its tool calls are refused; a run that still goes on is ended. */
const REQUESTS_AFTER_LIMIT = 3;
const RUN_ENDED = 'The assistant reached the limit of work for one message and was stopped. Ask it to continue.';
const LIMIT_REACHED = 'The limit of work for one message is reached. Do not call more tools. Tell the user what is done and what remains, and that they can ask you to continue.';

export function reviewMessage(remarks: readonly string[]): string {
  return [
    'A second reader checked the changes you just made against this site\'s rules and found:',
    ...remarks.map(remark => `- ${remark}`),
    '',
    'For each remark: correct it now with your tools when it is right, and leave it when the user asked for exactly that. Then give the user your final answer, saying briefly what you corrected. Do not mention this message.',
  ].join('\n');
}

function cut(text: string): string {
  return text.length > MAX_TOOL_RESULT_CHARS
    ? `${text.slice(0, MAX_TOOL_RESULT_CHARS)}\n[The answer is longer than fits here (${text.length} characters). Ask for less: a narrower query, fewer fields or one item at a time.]`
    : text;
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text as string).join('\n').trim();
}

export class ChatEngine {
  readonly #harness: Harness;
  readonly #root: Conversation;
  readonly #host: ChatEngineHost;
  #view: ConversationView;
  #revision: number;
  #working = false;
  #turn = { requests: 0, calls: 0, writes: [] as TurnWrite[], reviewed: false, ended: false };
  #offered = '';
  /** Transcript entries when the host was last told what the models have used. */
  #counted = -1;
  readonly #listeners = new Set<(revision: number) => void>();

  private constructor(harness: Harness, root: Conversation, host: ChatEngineHost, view: ConversationView) {
    this.#harness = harness; this.#root = root; this.#host = host; this.#view = view;
    // Later than any revision an earlier instance of this conversation gave out.
    this.#revision = Date.now();
    this.#working = isWorking(view);
  }

  static async open(storage: Storage, host: ChatEngineHost, options: { onWake?: (wake: Wake) => void } = {}): Promise<ChatEngine> {
    let engine: ChatEngine | undefined;
    // A model may ask for several tools in one step. They run one after the other in the order it named them,
    // so a save asked for together with the change it saves does not run first and find nothing to save.
    let queue: Promise<unknown> = Promise.resolve();
    const inTurn = <T>(run: () => Promise<T>): Promise<T> => {
      const next = queue.then(run);
      queue = next.catch(() => {});
      return next;
    };
    const tools = host.catalog.map(tool => defineTool({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters as never,
      // The cut below decides what the model is given, with a note that says how to ask for less; the harness's own, lower
      // limits (50 KB, 2000 lines) would cut first and drop that note. Counted in bytes and lines, so set above any text of that length.
      outputLimits: { maxBytes: 4 * MAX_TOOL_RESULT_CHARS + 1024, maxLines: MAX_TOOL_RESULT_CHARS + 16 },
      execute: async (args: unknown) => {
        const result = await inTurn(() => host.invoke(tool.name, (args ?? {}) as Record<string, unknown>));
        if (result.wrote && !result.isError) engine?.wrote({ name: tool.name, arguments: (args ?? {}) as Record<string, unknown>, result: result.text.slice(0, 4000) });
        const details: ToolDetails = { name: tool.name, wrote: result.wrote, ...(result.action ? { action: result.action } : {}), ...(result.media?.length ? { media: result.media } : {}) };
        return { output: [{ type: 'text' as const, text: cut(result.text) }], isError: result.isError, details: details as never };
      },
    }));
    const registry = createRegistry();
    registry.install(defineExtension({
      name: 'typeroll',
      sections: [section('typeroll', () => host.systemPrompt(), { tag: false })],
      tools,
      hooks: [
        hook(GenerationTask, {
          beforeRequest: async request => {
            engine?.requested();
            const messages = host.hydrate ? await host.hydrate(request.messages as never) : request.messages;
            return { messages: messages as never };
          },
          onYield: async answer => {
            const remarks = await engine?.remarks(textOf((answer as { content?: unknown }).content));
            return remarks?.length ? { continue: reviewMessage(remarks) } : undefined;
          },
        }),
        hook(ToolTask, { beforeTool: () => (engine && !engine.mayCall() ? { block: LIMIT_REACHED } : undefined) }),
      ],
    }));
    const harness = await Harness.open(storage, {
      models: host.models,
      registry,
      ...(options.onWake ? { onWake: options.onWake } : {}),
      onReport: (error: unknown, info: { type: string }) => host.report?.(error, `pi/${info.type}`),
      // One attempt per request: a retry storm on the organization's own key helps nobody.
      settings: { retry: { enabled: false }, stream: { timeoutMs: 180_000 }, afterFailedRun: 'withdraw' },
    } as never, context);
    const root = await harness.root(context, { agent: { model: host.model(), thinkingLevel: host.thinkingLevel ?? 'medium' } } as never);
    const state = await root.viewState(context);
    engine = new ChatEngine(harness, root, host, state.value);
    const created = engine;
    // What the transcript already holds, before anything new is added to it.
    created.spent(state.value, true);
    state.subscribe((value: ConversationView) => created.advance(value));
    return engine;
  }

  wake(): Wake { return this.#harness.wake(); }
  resume(): void { this.#harness.resume(); }
  get working(): boolean { return this.#working; }

  /** Admit a message. The same id again is the same message: nothing is added. */
  async send(message: EngineMessage): Promise<SendOutcome> {
    if (this.has(message.id)) return 'accepted';
    const model = this.#host.model();
    const names = new Set(this.#host.allowed());
    const offered = `${model.provider}/${model.modelId}|${[...names].join(',')}`;
    if (offered !== this.#offered) {
      const all = (await this.#root.agent(context)).tools as ReadonlyArray<{ name: string }>;
      await this.#root.configure({ model, tools: all.filter(tool => names.has(tool.name)) } as never, context);
      this.#offered = offered;
    }
    const data: UserEntryData = { id: message.id, text: message.text, created_at: message.created_at, ...(message.attachments?.length ? { attachments: message.attachments } : {}) };
    try {
      if (!this.#working) this.#turn = { requests: 0, calls: 0, writes: [], reviewed: false, ended: false };
      await this.#root.submit({ type: 'input', content: [{ type: 'text', text: message.content }], requestId: message.id, whenBusy: 'reject', entry: { kind: 'chat.user', data: data as never } }, context);
      return 'accepted';
    } catch (error) {
      if (error instanceof ConversationBusy) return 'busy';
      throw error;
    }
  }

  async stop(): Promise<void> { await this.#root.abort(context); }

  async close(): Promise<void> {
    this.#listeners.clear();
    await this.#harness.close(context);
  }

  subscribe(listener: (revision: number) => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  snapshot(id: string): ChatSnapshot {
    const messages = project(this.#view);
    const live = this.#working ? liveOf(this.#view) : undefined;
    // A run this engine ended at the limit left no answer: say why.
    const last = messages.at(-1);
    if (!this.#working && this.#turn.ended && last?.role === 'assistant' && !last.text && !last.error) { last.error = RUN_ENDED; last.error_code = 'run_limit'; }
    return {
      id, status: this.#working ? 'working' : 'idle', revision: this.#revision,
      messages: messages.slice(-SNAPSHOT_MESSAGES),
      usage: { assistant: usageOf(this.#view) },
      ...(live ? { live } : {}),
    };
  }

  // ── Called by the harness's hooks and tools ───────────────────────────

  private advance(view: ConversationView): void {
    this.#view = view;
    this.#revision += 1;
    const working = isWorking(view);
    const ended = this.#working && !working;
    this.#working = working;
    for (const listener of this.#listeners) {
      try { listener(this.#revision); } catch (error) { this.#host.report?.(error, 'chat/listener'); }
    }
    if (ended || working) this.#host.changed?.(working);
    this.spent(view, ended);
  }

  /** Tell the host what the models have used, when the transcript has grown or a run has ended. */
  private spent(view: ConversationView, always: boolean): void {
    if (!this.#host.spent || (!always && view.entries.length === this.#counted)) return;
    this.#counted = view.entries.length;
    try { this.#host.spent(usageByModel(view)); } catch (error) { this.#host.report?.(error, 'chat/usage'); }
  }

  /** Count a model request, and end a run whose model goes on asking after the limit told it to answer. */
  private requested(): void {
    this.#turn.requests += 1;
    if (this.#turn.requests > MAX_MODEL_REQUESTS + REQUESTS_AFTER_LIMIT && !this.#turn.ended) {
      this.#turn.ended = true;
      // Not awaited: the abort waits for the request this hook belongs to.
      void this.stop().catch(error => this.#host.report?.(error, 'chat/limit'));
    }
  }
  private wrote(write: TurnWrite): void { this.#turn.writes.push(write); }
  private mayCall(): boolean {
    this.#turn.calls += 1;
    return this.#turn.calls <= MAX_TOOL_CALLS && this.#turn.requests < MAX_MODEL_REQUESTS;
  }

  /** The reviewing model's remarks, asked for once per message and only when it changed something. */
  private async remarks(answer: string): Promise<string[]> {
    if (!this.#host.review || this.#turn.reviewed || !this.#turn.writes.length) return [];
    this.#turn.reviewed = true;
    try { return (await this.#host.review(this.#turn.writes, answer)).filter(Boolean).slice(0, 8); }
    catch (error) {
      // A review that fails never holds the answer back.
      this.#host.report?.(error, 'chat/review');
      return [];
    }
  }

  /** Whether a message with this id was admitted before. */
  has(id: string): boolean {
    return this.#view.entries.some(entry => entry.kind === 'chat.user' && (entry.data as UserEntryData | undefined)?.id === id)
      || inboxItems(this.#view).some(item => item.id === id);
  }
}

// ── The view as a snapshot ─────────────────────────────────────────────

interface InboxItemLike { id?: string }
function inboxItems(view: ConversationView): InboxItemLike[] {
  const items = (view.docs['pi.inbox'] as { items?: Array<{ requestId?: string; entry?: { data?: UserEntryData } }> } | undefined)?.items ?? [];
  return items.map(item => ({ id: item.entry?.data?.id ?? item.requestId }));
}

function isWorking(view: ConversationView): boolean {
  const live = view.docs['pi.live'] as { run?: unknown } | undefined;
  return Boolean(live?.run) || inboxItems(view).length > 0;
}

function liveOf(view: ConversationView): ChatSnapshot['live'] {
  const live = view.docs['pi.live'] as { generation?: { message?: { content?: unknown } }; tools?: Array<{ name: string; status: string }> } | undefined;
  return {
    text: textOf(live?.generation?.message?.content),
    tool_calls: (live?.tools ?? []).map(tool => ({ name: tool.name, ok: true, ...(tool.status === 'done' ? {} : { running: true }) })),
  };
}

interface AssistantLike { content?: Array<{ type: string; text?: string; id?: string; name?: string; arguments?: Record<string, unknown> }>; stopReason?: string; errorMessage?: string; timestamp?: number }
interface ToolResultLike { content?: unknown; toolCallId?: string; toolName?: string; isError?: boolean; details?: ToolDetails }
interface Diagnostic { code?: string }

/**
 * Why a call failed, as plain text. The harness wraps its own refusals (a tool that is not offered by that name)
 * in `<harness> [error] … </harness>`, which is markup for the model and never for a reader.
 */
export function toolFailureReason(text: string): string {
  return text.replace(/<\/?harness>/gi, ' ').replace(/^\s*\[error\]\s*/i, '').trim();
}

/** The name a person reads for a call: the tool that `call_tool` ran, not `call_tool`. */
function shownName(name: string, args: Record<string, unknown> | undefined): string {
  return name === 'call_tool' && typeof args?.name === 'string' ? args.name : name;
}

interface AnsweredMessage { role?: string; provider?: string; model?: string; usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } } }

/** The model's answers in the transcript that report what they used. */
function* answered(view: ConversationView): Generator<AnsweredMessage & { usage: NonNullable<AnsweredMessage['usage']> }> {
  for (const entry of view.entries) {
    for (const message of ((entry as { model?: unknown[] }).model ?? []) as AnsweredMessage[]) {
      if (message.role === 'assistant' && message.usage) yield message as AnsweredMessage & { usage: NonNullable<AnsweredMessage['usage']> };
    }
  }
}

/** What the conversation's requests to the model have used, as the provider reported each. */
export function usageOf(view: ConversationView): ChatUsage {
  const usage: ChatUsage = { requests: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: 0, models: [] };
  for (const message of answered(view)) {
    usage.requests += 1;
    usage.input_tokens += message.usage.input ?? 0;
    usage.output_tokens += message.usage.output ?? 0;
    usage.cache_read_tokens += message.usage.cacheRead ?? 0;
    usage.cache_write_tokens += message.usage.cacheWrite ?? 0;
    usage.cost_usd += message.usage.cost?.total ?? 0;
    if (message.model && !usage.models.includes(message.model)) usage.models.push(message.model);
  }
  usage.cost_usd = Math.round(usage.cost_usd * 1e6) / 1e6;
  return usage;
}

/** The same, kept apart by the model that answered: what the usage ledger counts (lib/ai/usage-ledger.ts). */
export function usageByModel(view: ConversationView): ModelUsageTotal[] {
  const totals = new Map<string, ModelUsageTotal>();
  for (const message of answered(view)) {
    if (!message.model) continue;
    const key = `${message.provider ?? ''}|${message.model}`;
    let total = totals.get(key);
    if (!total) totals.set(key, total = { provider: message.provider ?? '', model: message.model, requests: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: 0 });
    total.requests += 1;
    total.input_tokens += message.usage.input ?? 0;
    total.output_tokens += message.usage.output ?? 0;
    total.cache_read_tokens += message.usage.cacheRead ?? 0;
    total.cache_write_tokens += message.usage.cacheWrite ?? 0;
    total.cost_usd += message.usage.cost?.total ?? 0;
  }
  return [...totals.values()];
}

export function project(view: ConversationView): ChatSnapshotMessage[] {
  const messages: ChatSnapshotMessage[] = [];
  let answer: ChatSnapshotMessage | null = null;
  let calls = new Map<string, ChatToolCallSummary>();
  let afterReview = false;
  let remarks: string[] = [];
  const open = (id: string, at: string): ChatSnapshotMessage => {
    if (!answer) {
      answer = { id: `a-${id}`, role: 'assistant', text: '', created_at: at, ...(afterReview ? { after_review: true, ...(remarks.length ? { review_remarks: remarks } : {}) } : {}) };
      calls = new Map();
      messages.push(answer);
    }
    return answer;
  };
  for (const entry of view.entries) {
    const id = String((entry as { id?: unknown }).id ?? messages.length);
    const model = ((entry as { model?: unknown[] }).model ?? []) as Array<Record<string, unknown>>;
    const at = new Date(typeof model[0]?.timestamp === 'number' ? model[0].timestamp : 0).toISOString();
    if (entry.kind === 'chat.user') {
      const data = (entry.data ?? {}) as unknown as UserEntryData;
      answer = null; afterReview = false; remarks = [];
      messages.push({ id: data.id ?? id, role: 'user', text: data.text ?? '', created_at: data.created_at ?? at, ...(data.attachments?.length ? { attachments: data.attachments } : {}) });
      continue;
    }
    if (entry.kind === 'pi.user' || entry.kind === REVIEW_KIND) {
      // The reviewing model's remarks: the next answer follows them.
      answer = null; afterReview = true;
      remarks = textOf(model[0]?.content).split('\n').filter(line => line.startsWith('- ')).map(line => line.slice(2));
      continue;
    }
    for (const message of model) {
      if (message.role === 'assistant') {
        const assistant = message as AssistantLike;
        const current = open(id, at);
        const text = textOf(assistant.content);
        if (text) current.text = text;
        for (const part of assistant.content ?? []) {
          if (part.type !== 'toolCall' || !part.id) continue;
          const call: ChatToolCallSummary = { name: shownName(part.name ?? '', part.arguments), ok: true, running: true };
          calls.set(part.id, call);
          (current.tool_calls ??= []).push(call);
        }
        if (assistant.stopReason === 'error') {
          // A provider's own text has no code: it is shown as it came.
          current.error = assistant.errorMessage || 'The assistant could not answer.'; current.text = '';
          if (assistant.errorMessage) delete current.error_code; else current.error_code = 'no_answer';
        } else if (assistant.stopReason === 'aborted') { current.error = 'Stopped.'; current.error_code = 'stopped'; }
      } else if (message.role === 'toolResult') {
        const result = message as ToolResultLike;
        const call = result.toolCallId ? calls.get(result.toolCallId) : undefined;
        if (call) {
          call.ok = !result.isError; delete call.running;
          const reason = result.isError ? toolFailureReason(textOf(result.content)).slice(0, 400) : '';
          if (reason) call.error = reason;
        }
        // A run stopped while a tool ran ends with that call aborted, and no answer after it.
        const stopped = ((entry.data as { diagnostics?: Diagnostic[] } | undefined)?.diagnostics ?? []).some(item => item?.code === 'aborted');
        if (stopped && answer) { (answer as ChatSnapshotMessage).error = 'Stopped.'; (answer as ChatSnapshotMessage).error_code = 'stopped'; }
        const media = result.details?.media;
        if (media?.length && !result.isError && answer) {
          const current: ChatSnapshotMessage = answer;
          // Shown once each, the newest showing of a file last.
          current.media = [...(current.media ?? []).filter(item => !media.some(shown => shown.id === item.id)), ...media].slice(-MAX_ANSWER_MEDIA);
        }
        const action = result.details?.action;
        if (action && !result.isError && answer) {
          const current: ChatSnapshotMessage = answer;
          // One line per changed item: the newest change of a page replaces the earlier ones.
          // The same page in a branch and in the main version are two changes.
          const key = (item: ChatActionSummary) => `${item.version ?? ''}|${item.href ?? `${item.type}:${item.target ?? ''}`}`;
          current.actions = [...(current.actions ?? []).filter(item => key(item) !== key(action)), action];
        }
      }
    }
  }
  return messages;
}
