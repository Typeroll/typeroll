// What a conversation needs from the portal while it runs: the Organization's
// key, the tools as the person of the running turn may use them, the attached
// pictures, the reviewing model and the conversation's record.
//
// Everything here runs inside the conversation object, long after the request
// that sent the message has been answered. It therefore never trusts what
// that request knew about the person: every tool call goes through the site's
// REST API with a token that stands for the person (turn-token.ts), where
// their access is read again.

import { createModels } from '@earendil-works/pi-ai/models';
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic';
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai';
import { TyperollClient } from '@typeroll/mcp-server/client';
import { chatTools, chatToolWrites, type ChatTool } from '@typeroll/mcp-server/chat-tools';
import { paths, type SharePermission } from '@typeroll/shared';
import { ASSISTANT_MODEL, REVIEW_MODEL, modelProvider } from '../ai/models';
import { viewedAttachments } from '../ai/chat-attachments';
import { AI_NOT_ENABLED_MESSAGE, resolveProviderKey } from '../ai/organization-ai';
import { getStore } from '../datastore';
import { logError, logSkipped } from '../runtime/error-log';
import { portalFetch } from '../runtime/loopback';
import { asInvocation } from '../runtime/request-owned';
import { chatActionFor } from './actions';
import type { ChatEngineHost, EngineTool, EngineToolResult } from './engine';
import { reviewChanges, type ReviewAsk, type ReviewUsage } from './review';
import { issueChatTurnToken } from './turn-token';
import type { ChatAttachmentRef, ChatConversationRecord } from './types';

/** Which conversation an object is. Written once, by its first message. */
export interface ConversationMeta {
  orgId: string;
  siteId: string;
  versionId: string;
  conversationId: string;
  userId: string;
}

/** What the request that sent a message established about it. */
export interface TurnContext {
  startedAt: number;
  permission: SharePermission;
  design: boolean;
  portalOrigin: string;
  prompt: string;
  /** The site's own guidance section of the prompt, for the reviewing model. */
  guidance: string;
  htmlBlockAllowed: boolean;
  review: boolean;
  /** The models of this message: the newest of the families the Organization chose. */
  model?: string;
  reviewModel?: string;
  /** The message as the model is given it, and its pictures. */
  content: string;
  attachments: ChatAttachmentRef[];
}

/** Every tool a conversation can be offered: the catalog for a site administrator who may design. */
let catalog: EngineTool[] | undefined;
export function chatCatalog(): EngineTool[] {
  catalog ??= chatTools({ client: null as never, siteId: '', permission: 'admin', design: true })
    .map(tool => ({ name: tool.name, description: tool.description, parameters: tool.parameters }));
  return catalog;
}

/** The providers whose models a conversation may run on, each at another address when the server names one (tests, a proxy). */
const PROVIDERS = [
  { id: 'anthropic', create: anthropicProvider, baseUrl: () => process.env.ANTHROPIC_BASE_URL },
  { id: 'openai', create: openaiProvider, baseUrl: () => process.env.OPENAI_BASE_URL },
] as const;

function chatModels(key: (provider: string) => Promise<string | null>) {
  const models = createModels();
  for (const provider of PROVIDERS) {
    const base = provider.create();
    const baseUrl = provider.baseUrl()?.trim().replace(/\/+$/, '') || null;
    models.setProvider({
      ...base,
      // Without a list of every model type, the provider's chat models are read through getModels.
      ...(baseUrl ? { getModels: () => base.getModels().map(model => ({ ...model, baseUrl })), getAllModels: undefined } : {}),
      // Only the Organization's own key: never a sign-in or a key of the server's environment.
      auth: { apiKey: { ...base.auth.apiKey!, resolve: async () => {
        const apiKey = await key(provider.id);
        // The key was removed, or this site lost its access, after the message was sent.
        if (!apiKey) throw new Error(AI_NOT_ENABLED_MESSAGE);
        return { auth: { apiKey }, source: 'organization' };
      } } },
    } as never);
  }
  return models;
}

export function createChatHost(state: { meta(): ConversationMeta | null; turn(): TurnContext | null; reviewed?(usage: ReviewUsage): void }): ChatEngineHost {
  const scope = () => {
    const meta = state.meta();
    if (!meta) throw new Error('This conversation has not been started.');
    return meta;
  };
  const key = (provider: string) => asInvocation(() => resolveProviderKey({ orgId: scope().orgId, siteId: scope().siteId }, provider));
  const models = chatModels(key);
  const modelOf = (id: string) => ({ provider: modelProvider(id), modelId: id });

  /** The second reader, on whichever provider its model belongs to. */
  const ask: ReviewAsk = async request => {
    const { provider, modelId } = modelOf(request.model);
    const model = models.getModel(provider, modelId);
    if (!model) throw new Error(`Unknown model ${modelId}.`);
    const answer = await models.completeSimple(model, {
      systemPrompt: request.system,
      messages: [{ role: 'user', content: [{ type: 'text', text: request.user }], timestamp: Date.now() }],
    }, { maxTokens: request.maxTokens, signal: AbortSignal.timeout(request.timeoutMs), maxRetries: 0 } as never);
    if (answer.stopReason === 'error') throw new Error(answer.errorMessage || 'The reviewing model could not answer.');
    return {
      text: answer.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n'),
      finished: answer.stopReason === 'stop',
      input_tokens: (answer.usage?.input ?? 0) + (answer.usage?.cacheRead ?? 0) + (answer.usage?.cacheWrite ?? 0),
      output_tokens: answer.usage?.output ?? 0,
    };
  };

  let tools: { at: number; list: ChatTool[] } | undefined;
  const turnTools = (): ChatTool[] => {
    const meta = scope(), turn = state.turn();
    if (!turn) return [];
    if (tools?.at !== turn.startedAt) {
      // The token lasts as long as one run may, counted from when the person sent the message.
      const token = issueChatTurnToken({ userId: meta.userId, orgId: meta.orgId, siteId: meta.siteId }, turn.startedAt);
      const client = new TyperollClient({ baseUrl: turn.portalOrigin, apiKey: token, fetchImpl: portalFetch(turn.portalOrigin) })
        .forOrganization(meta.orgId, meta.siteId, meta.versionId);
      tools = { at: turn.startedAt, list: chatTools({ client, siteId: meta.siteId, permission: turn.permission, design: turn.design }) };
    }
    return tools.list;
  };

  const invoke = async (name: string, args: Record<string, unknown>): Promise<EngineToolResult> => {
    const tool = turnTools().find(candidate => candidate.name === name);
    if (!tool) return { text: 'Your role on this site does not include this tool.', isError: true, wrote: false };
    const result = await asInvocation(() => tool.invoke(args));
    const text = result.content.map(part => part.text).join('\n');
    const isError = result.isError === true;
    const wrote = chatToolWrites(name, args);
    const called = name === 'call_tool' && typeof args.name === 'string' ? { name: args.name, args: (args.arguments ?? {}) as Record<string, unknown> } : { name, args };
    return { text, isError, wrote, ...(wrote && !isError ? { action: chatActionFor(scope().siteId, called.name, called.args, text) } : {}) };
  };

  let pictures: { at: number; blocks: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }> } | undefined;

  return {
    models,
    model: () => modelOf(state.turn()?.model ?? ASSISTANT_MODEL),
    thinkingLevel: 'medium',
    catalog: chatCatalog(),
    allowed: () => turnTools().map(tool => tool.name),
    systemPrompt: () => state.turn()?.prompt,
    invoke,

    // The transcript keeps a picture as its address; the model is shown the
    // picture itself with the message it was attached to, while that message
    // is the newest.
    async hydrate(messages) {
      const turn = state.turn();
      const images = turn?.attachments.filter(attachment => !attachment.upload_id) ?? [];
      if (!turn || !images.length) return messages;
      const at = messages.findLastIndex(message => message.role === 'user' && Array.isArray(message.content) && message.content.length === 1
        && (message.content[0] as { text?: unknown }).text === turn.content);
      if (at < 0) return messages;
      if (pictures?.at !== turn.startedAt) {
        const meta = scope();
        const viewed = await asInvocation(() => viewedAttachments(meta.orgId, meta.siteId, images));
        pictures = { at: turn.startedAt, blocks: [
          ...viewed.blocks.map(block => block.type === 'text'
            ? { type: 'text' as const, text: block.text }
            : { type: 'image' as const, data: (block.source as { data: string }).data, mimeType: (block.source as { media_type: string }).media_type }),
          ...(viewed.unseen.length ? [{ type: 'text' as const, text: `Not shown to you, so do not describe them or guess what they show: ${viewed.unseen.join(', ')}` }] : []),
        ] };
      }
      return messages.map((message, index) => index === at ? { ...message, content: [{ type: 'text', text: turn.content }, ...pictures!.blocks] } : message);
    },

    async review(writes) {
      const turn = state.turn();
      if (!turn?.review) return [];
      if (!await key(modelProvider(turn.reviewModel ?? REVIEW_MODEL))) return [];
      const types = await invoke('list_block_types', {}).catch(() => null);
      return reviewChanges(ask, {
        writes,
        blockTypes: types && !types.isError ? types.text.slice(0, 12_000) : '',
        guidance: turn.guidance,
        htmlBlockAllowed: turn.htmlBlockAllowed,
      }, { ...(turn.reviewModel ? { model: turn.reviewModel } : {}), used: usage => state.reviewed?.(usage) });
    },

    changed(working) {
      const meta = state.meta();
      if (!meta) return;
      const path = `${paths.chatConversations(meta.orgId, meta.siteId, meta.versionId)}/${meta.conversationId}`;
      const update: Partial<ChatConversationRecord> = { status: working ? 'working' : 'idle', updated_at: new Date().toISOString() };
      void asInvocation(() => getStore().updateDoc(path, update)).catch(error => logSkipped('chat/host/changed', error));
    },

    report: (error, where) => logError('chat_conversation_error', error, { where }),
  };
}
