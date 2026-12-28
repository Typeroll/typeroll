// One conversation with the built-in assistant, as a Durable Object.
//
// The object owns the conversation: its transcript, the answer being written
// and the tool calls in flight all live in the object's own SQLite storage,
// kept there by Pi's durable harness (engine.ts). A run goes on after the
// request that sent the message has been answered, so the portal and the app
// can leave and come back; an alarm starts it again if the object is evicted
// mid-run.
//
// The object does no access control of its own beyond one rule: it answers
// only the person the conversation belongs to. The routes establish who that
// is and what they may do on the site (lib/chat/conversations.ts).

import { modelPrice, modelProvider, tokenCost } from '../ai/models';
import { recordAiUsage, recordUsageGrowth, writeAiUsage, type AiUsageEvent, type ModelUsageTotal, type ModelUsageTotals } from '../ai/usage-ledger';
import { asInvocation } from '../runtime/request-owned';
import type { ReviewUsage } from './review';
import { IMAGE_PROVIDER, type ImageUsage, type WorkingBranch } from './assistant-tools';
import type { ChatImageUsage, ChatUsage } from './types';
import { DurableObject } from 'cloudflare:workers';
import type { Wake } from '@earendil-works/pi-durable';
import { openDurableObjectSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/cloudflare';
import { ChatEngine } from './engine';
import { createChatHost, type ConversationMeta, type TurnContext } from './host';
import type { ChatConversationRpc, ChatSendResult } from './runtime';
import type { ChatSnapshot } from './types';

/** The parts of a Durable Object's storage this class uses beside Pi's tables. */
interface ObjectStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  deleteAll(): Promise<void>;
  getAlarm(): Promise<number | null>;
  setAlarm(at: number): Promise<void>;
  deleteAlarm(): Promise<void>;
}

const HEARTBEAT_MS = 60_000;
/** Changes are announced at most this often; a reader fetches the snapshot when told. */
const ANNOUNCE_MS = 250;
const KEEPALIVE_MS = 20_000;

export class ChatConversation extends DurableObject implements ChatConversationRpc {
  #engine!: ChatEngine;
  #meta: ConversationMeta | null = null;
  #turn: TurnContext | null = null;
  /** The branch the conversation's tools work in, when the assistant moved a larger change off the main version. */
  #branch: WorkingBranch | null = null;
  readonly #storage: ObjectStorage;
  /** Ends each open event stream. */
  readonly #streams = new Set<() => void>();
  /** The assistant's usage is added to the Organization's ledger one change after the other. */
  #ledger: Promise<void> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    const own = this.#storage = ctx.storage as ObjectStorage;
    void ctx.blockConcurrencyWhile(async () => {
      // A fallback before anything can throw: an object whose open or recovery fails is started again.
      const fallback = Date.now() + HEARTBEAT_MS;
      const current = await own.getAlarm();
      if (current === null || current > fallback) await own.setAlarm(fallback);
      this.#meta = await own.get<ConversationMeta>('chat:meta') ?? null;
      this.#turn = await own.get<TurnContext>('chat:turn') ?? null;
      this.#branch = await own.get<WorkingBranch>('chat:branch') ?? null;
      await this.#open();
      // Armed before `resume()` runs anything, as for any call that can start work.
      await this.#arm(this.#engine.wake());
      this.#engine.resume();
    });
  }

  async #open(): Promise<void> {
    const storage = await openDurableObjectSqliteStorage(this.ctx.storage as never);
    this.#engine = await ChatEngine.open(storage as never, createChatHost({
      meta: () => this.#meta, turn: () => this.#turn, reviewed: usage => this.#reviewed(usage), imaged: usage => this.#imaged(usage),
      spent: totals => this.#spent(totals),
      branch: () => this.#branch,
      setBranch: branch => {
        this.#branch = branch;
        // Kept so the next message, and an object started again mid-run, go on in the same version.
        void this.#storage.put('chat:branch', branch).catch(() => { /* the run goes on in the version it holds in memory */ });
      },
    }), {
      // A failed alarm write resets the object; it arms again when it next starts.
      onWake: wake => void this.#arm(wake).catch(() => this.ctx.abort('Alarm write failed')),
    });
  }

  async alarm(): Promise<void> {
    await this.#arm({ ...this.#engine.wake(), active: true });
    this.#engine.resume();
  }

  async send(meta: ConversationMeta, turn: TurnContext, message: { id: string; text: string; attachments?: TurnContext['attachments']; created_at: string }): Promise<ChatSendResult> {
    if (this.#meta && this.#meta.userId !== meta.userId) return 'not_yours';
    // The same message again, from a client that did not see its first answer.
    if (this.#engine.has(message.id)) return 'accepted';
    if (this.#engine.working) return 'busy';
    if (!this.#meta) { this.#meta = meta; await this.#storage.put('chat:meta', meta); }
    const previous = this.#turn;
    this.#turn = turn;
    await this.#storage.put('chat:turn', turn);
    await this.#arm({ ...this.#engine.wake(), active: true });
    const outcome = await this.#engine.send({ ...message, content: turn.content });
    if (outcome === 'busy' && previous) { this.#turn = previous; await this.#storage.put('chat:turn', previous); }
    return outcome;
  }

  async snapshot(userId: string): Promise<ChatSnapshot | null> {
    if (!this.#mine(userId)) return null;
    const snapshot = this.#engine.snapshot(this.#meta!.conversationId);
    const review = await this.#storage.get<ChatUsage>('chat:review-usage');
    const images = await this.#storage.get<ChatImageUsage>('chat:image-usage');
    return (review || images) && snapshot.usage ? { ...snapshot, usage: { ...snapshot.usage, ...(review ? { review } : {}), ...(images ? { images } : {}) } } : snapshot;
  }

  async stop(userId: string): Promise<boolean> {
    if (!this.#mine(userId)) return false;
    await this.#arm({ ...this.#engine.wake(), active: true });
    await this.#engine.stop();
    return true;
  }

  async events(userId: string): Promise<Response | null> {
    if (!this.#mine(userId)) return null;
    const encoder = new TextEncoder();
    const engine = this.#engine;
    let release = () => {};
    const stream = new ReadableStream<Uint8Array>({
      start: controller => {
        let pending: ReturnType<typeof setTimeout> | undefined;
        let latest = 0;
        const write = (text: string) => { try { controller.enqueue(encoder.encode(text)); } catch { release(); } };
        const announce = () => { pending = undefined; write(`event: change\ndata: ${JSON.stringify({ revision: latest, status: engine.working ? 'working' : 'idle' })}\n\n`); };
        const unsubscribe = engine.subscribe(revision => { latest = revision; pending ??= setTimeout(announce, ANNOUNCE_MS); });
        const keepalive = setInterval(() => write(': keepalive\n\n'), KEEPALIVE_MS);
        const end = () => { release(); try { controller.close(); } catch { /* the reader already left */ } };
        release = () => { unsubscribe(); clearInterval(keepalive); if (pending) clearTimeout(pending); this.#streams.delete(end); };
        this.#streams.add(end);
        // The first event tells a reader where the conversation stands when it connects.
        latest = engine.snapshot('').revision;
        announce();
      },
      cancel: () => release(),
    });
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' } });
  }

  async destroy(userId: string): Promise<boolean> {
    if (this.#meta && this.#meta.userId !== userId) return false;
    for (const end of [...this.#streams]) end();
    try { await this.#engine.stop(); } catch { /* nothing was running */ }
    try { await this.#engine.close(); } catch { /* already closed */ }
    await this.#storage.deleteAlarm();
    await this.#storage.deleteAll();
    this.#meta = null; this.#turn = null; this.#branch = null;
    // The same instance may be asked again: it starts over from the emptied storage, or is reset when that fails.
    try { await this.#open(); } catch { setTimeout(() => this.ctx.abort('Conversation deleted'), 0); }
    return true;
  }

  /**
   * The assistant's own requests, added to the Organization's usage ledger as the transcript grows. What the
   * ledger already holds of this conversation is kept beside it, so a restart counts nothing twice; a
   * conversation that was here before the ledger starts from what it has used so far.
   */
  #spent(totals: ModelUsageTotal[]): void {
    this.#ledger = this.#ledger.then(async () => {
      const meta = this.#meta;
      const held = await this.#storage.get<ModelUsageTotals>('chat:ledger-usage');
      // Before its first message a conversation has used nothing, and nobody to count it for.
      if (!meta && totals.length) return;
      const next = await recordUsageGrowth(held, totals, growth => asInvocation(() => writeAiUsage({
        orgId: meta!.orgId, siteId: meta!.siteId, provider: growth.provider, model: growth.model, purpose: 'assistant',
        requests: growth.requests, input_tokens: growth.input_tokens, output_tokens: growth.output_tokens,
        cache_read_tokens: growth.cache_read_tokens, cache_write_tokens: growth.cache_write_tokens, cost_usd: growth.cost_usd,
      })));
      await this.#storage.put('chat:ledger-usage', next);
    }).catch(() => { /* a count that could not be written is not worth failing an answer for */ });
  }

  /** A use outside the transcript, added to the ledger for this conversation's Site. */
  #count(use: Pick<AiUsageEvent, 'provider' | 'model' | 'purpose' | 'input_tokens' | 'output_tokens'>): void {
    const meta = this.#meta;
    if (meta) void asInvocation(() => recordAiUsage({ orgId: meta.orgId, siteId: meta.siteId, ...use }));
  }

  /** The second check runs outside the transcript; what it used is counted here. */
  #reviewed(used: ReviewUsage): void {
    void (async () => {
      const total = await this.#storage.get<ChatUsage>('chat:review-usage') ?? { requests: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: 0, models: [] };
      const price = modelPrice(used.model);
      total.requests += 1;
      total.input_tokens += used.input_tokens;
      total.output_tokens += used.output_tokens;
      // Priced by the ledger as below: the review's input at the input price.
      this.#count({ provider: modelProvider(used.model), model: used.model, purpose: 'check', input_tokens: used.input_tokens, output_tokens: used.output_tokens });
      if (price) total.cost_usd = Math.round((total.cost_usd + tokenCost(price, { input: used.input_tokens, output: used.output_tokens })) * 1e6) / 1e6;
      if (!total.models.includes(used.model)) total.models.push(used.model);
      await this.#storage.put('chat:review-usage', total);
    })().catch(() => { /* a count that could not be written is not worth failing a review for */ });
  }

  /** Pictures are made outside the transcript too. */
  #imaged(used: ImageUsage): void {
    void (async () => {
      this.#count({ provider: IMAGE_PROVIDER, model: used.model, purpose: 'images', input_tokens: used.input_tokens, output_tokens: used.output_tokens });
      const total = await this.#storage.get<ChatImageUsage>('chat:image-usage') ?? { requests: 0, input_tokens: 0, output_tokens: 0, models: [] };
      total.requests += 1;
      total.input_tokens += used.input_tokens;
      total.output_tokens += used.output_tokens;
      if (!total.models.includes(used.model)) total.models.push(used.model);
      await this.#storage.put('chat:image-usage', total);
    })().catch(() => { /* as for the second check */ });
  }

  #mine(userId: string): boolean {
    return this.#meta !== null && this.#meta.userId === userId;
  }

  async #arm(wake: Wake): Promise<void> {
    // A recovery heartbeat while work runs, never later than the earliest sleep.
    const heartbeat = wake.active ? Date.now() + HEARTBEAT_MS : undefined;
    const at = heartbeat === undefined || wake.at === undefined ? (heartbeat ?? wake.at) : Math.min(heartbeat, wake.at);
    if (at === undefined) await this.#storage.deleteAlarm();
    else await this.#storage.setAlarm(at);
  }
}
