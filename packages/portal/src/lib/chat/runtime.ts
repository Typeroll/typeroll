// How the portal reaches a conversation object. The Worker entry registers
// the Durable Object namespace; tests register an object of their own.

import type { ChatSnapshot } from './types';
import type { ConversationMeta, TurnContext } from './host';
import type { EngineMessage } from './engine';

export type ChatSendResult = 'accepted' | 'busy' | 'not_yours';

/** The RPC surface of a conversation object. Every call names the person; the object answers only its own. */
export interface ChatConversationRpc {
  send(meta: ConversationMeta, turn: TurnContext, message: Omit<EngineMessage, 'content'>): Promise<ChatSendResult>;
  snapshot(userId: string): Promise<ChatSnapshot | null>;
  stop(userId: string): Promise<boolean>;
  /** A server-sent event stream that announces every change; null for a conversation that is not this person's. */
  events(userId: string): Promise<Response | null>;
  /** Stop the conversation and erase everything the object holds. */
  destroy(userId: string): Promise<boolean>;
}

export interface ChatRuntime {
  conversation(key: Pick<ConversationMeta, 'orgId' | 'siteId' | 'versionId' | 'conversationId'>): ChatConversationRpc;
}

let runtime: (() => ChatRuntime | null) | null = null;

/** Called once by the Worker entry. */
export function setChatRuntime(factory: (() => ChatRuntime | null) | null): void {
  runtime = factory;
}

/** The conversation runtime, or null on a deployment that has none (the assistant is then unavailable). */
export function chatRuntime(): ChatRuntime | null {
  return runtime?.() ?? null;
}

/** The name of the object that holds one conversation. */
export function conversationObjectName(key: Pick<ConversationMeta, 'orgId' | 'siteId' | 'versionId' | 'conversationId'>): string {
  return JSON.stringify(['chat', key.orgId, key.siteId, key.versionId, key.conversationId]);
}
