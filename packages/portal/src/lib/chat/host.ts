// What a conversation needs from the portal while it runs: the Organization's
// key, the tools as the person of the running turn may use them, the attached
// pictures, the reviewing model and the conversation's record.
//
// Everything here runs inside the conversation object, long after the request
// that sent the message has been answered. It therefore never trusts what
// that request knew about the person: every tool call goes through the site's
// REST API with a token that stands for the person (turn-token.ts), where
// their access is read again.

import { TyperollClient } from '@typeroll/mcp-server/client';
import { chatTools, chatToolWrites, type ChatTool } from '@typeroll/mcp-server/chat-tools';
import { MAIN_VERSION_ID, paths, type InterfaceLanguage, type SharePermission } from '@typeroll/shared';
import { ASSISTANT_MODEL, REVIEW_MODEL, modelProvider } from '../ai/models';
import { MAX_VIEWED_TOTAL_BYTES, viewedAttachments, viewedMedia } from '../ai/chat-attachments';
import { resolveProviderKey } from '../ai/organization-ai';
import { organizationModels } from '../ai/provider-models';
import type { ModelUsageTotal } from '../ai/usage-ledger';
import { getStore } from '../datastore';
import { logError, logSkipped } from '../runtime/error-log';
import { portalFetch } from '../runtime/loopback';
import { asInvocation } from '../runtime/request-owned';
import { chatActionFor } from './actions';
import {
  ASSISTANT_TOOLS, BRANCH_TOOL_NAMES, CREATE_BRANCH, GENERATE_IMAGE, IMAGE_PROVIDER, MAX_GENERATED_IMAGES, MAX_VIEWED_PER_CALL, MAX_VIEWED_PER_MESSAGE, MERGE_BRANCH, SHOW_MEDIA, VIEW_MEDIA,
  createBranch, generateImage, mergeBranch, showMedia, useVersion, type BranchToolResult, type ImageUsage, type WorkingBranch,
} from './assistant-tools';
import { largeChangeRemark, newTurnChanges, type TurnChanges } from './change-guard';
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
  /** What the person wrote, and their interface language when the request named one: the second check writes its remarks in that language. */
  text?: string;
  language?: InterfaceLanguage;
  attachments: ChatAttachmentRef[];
  /** The Organization has a key that makes pictures. */
  images?: boolean;
  /** Small copies of attached pictures made by the sender, by address. */
  previews?: Record<string, string>;
}

/** Every tool a conversation can be offered: the catalog for a site administrator who may design. */
let catalog: EngineTool[] | undefined;
export function chatCatalog(): EngineTool[] {
  catalog ??= chatTools({ client: null as never, siteId: '', permission: 'admin', design: true })
    .map(tool => ({ name: tool.name, description: tool.description, parameters: tool.parameters }))
    .concat(ASSISTANT_TOOLS);
  return catalog;
}

export interface ChatHostState {
  meta(): ConversationMeta | null;
  turn(): TurnContext | null;
  reviewed?(usage: ReviewUsage): void;
  imaged?(usage: ImageUsage): void;
  /** What each of the assistant's models has answered so far (engine.ts). */
  spent?(totals: ModelUsageTotal[]): void;
  /** The branch the conversation works in instead of its own version, kept from message to message. */
  branch?(): WorkingBranch | null;
  setBranch?(branch: WorkingBranch | null): void;
}

export function createChatHost(state: ChatHostState): ChatEngineHost {
  const scope = () => {
    const meta = state.meta();
    if (!meta) throw new Error('This conversation has not been started.');
    return meta;
  };
  const key = (provider: string) => asInvocation(() => resolveProviderKey({ orgId: scope().orgId, siteId: scope().siteId }, provider));
  const models = organizationModels(key);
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

  type PictureBlock = { type: 'image'; data: string; mimeType: string };
  /** What this message has made and looked at. The pictures looked at are kept here, not in the transcript. */
  let tools: { at: number; version: string; list: ChatTool[]; client: TyperollClient; made: number; looked: Map<string, PictureBlock>; lookedBytes: number; changes: TurnChanges } | undefined;
  /** The version the tools work in: a branch the conversation moved to, else its own. */
  const working = (): string => state.branch?.()?.id ?? scope().versionId;
  const clientFor = (turn: TurnContext, version: string): TyperollClient => {
    const meta = scope();
    // The token lasts as long as one run may, counted from when the person sent the message.
    const token = issueChatTurnToken({ userId: meta.userId, orgId: meta.orgId, siteId: meta.siteId }, turn.startedAt);
    return new TyperollClient({ baseUrl: turn.portalOrigin, apiKey: token, fetchImpl: portalFetch(turn.portalOrigin) }).forOrganization(meta.orgId, meta.siteId, version);
  };
  const turnTools = (): ChatTool[] => {
    const meta = scope(), turn = state.turn();
    if (!turn) return [];
    const version = working();
    if (tools?.at !== turn.startedAt || tools.version !== version) {
      const client = clientFor(turn, version);
      // What the message has made, looked at and changed is kept when it moves to another version.
      const kept = tools?.at === turn.startedAt ? tools : { made: 0, looked: new Map<string, PictureBlock>(), lookedBytes: 0, changes: newTurnChanges() };
      tools = { at: turn.startedAt, version, client, made: kept.made, looked: kept.looked, lookedBytes: kept.lookedBytes, changes: kept.changes,
        list: chatTools({ client, siteId: meta.siteId, permission: turn.permission, design: turn.design }) };
    }
    return tools.list;
  };

  /** Larger changes go to a branch of the main version; a conversation opened in a branch is already off the site. */
  const branching = (): boolean => Boolean(state.setBranch) && state.meta()?.versionId === MAIN_VERSION_ID;
  /** The assistant's own tools the person of this message has: pictures are made only with a key for it. */
  const ownTools = (): string[] => state.turn() ? [SHOW_MEDIA, VIEW_MEDIA, ...(state.turn()!.images ? [GENERATE_IMAGE] : []), ...(branching() ? BRANCH_TOOL_NAMES : [])] : [];

  /** The branch flow. Every call goes to the REST API as the person, which decides whether they may. */
  const invokeBranch = async (name: string, args: Record<string, unknown>): Promise<EngineToolResult> => {
    const meta = scope(), turn = state.turn()!;
    const client = clientFor(turn, meta.versionId);
    const current = state.branch?.() ?? null;
    const result: BranchToolResult = await asInvocation(() => name === CREATE_BRANCH ? createBranch(client, meta.siteId, args)
      : name === MERGE_BRANCH ? mergeBranch(client, meta.siteId, args, current, turn.startedAt) : useVersion(client, meta.siteId, args));
    const { working: moved, ...answer } = result;
    // A new branch holds nothing the person has not seen; one the conversation returns to is as they last saw it.
    if (moved !== undefined && !result.isError) state.setBranch?.(moved ? { ...moved, changedAt: moved.id === current?.id ? current.changedAt : 0 } : null);
    return answer.wrote && !answer.isError ? { ...answer, action: chatActionFor(meta.siteId, name, args, answer.text) } : answer;
  };

  const invokeOwn = async (name: string, args: Record<string, unknown>): Promise<EngineToolResult> => {
    turnTools();
    const { client } = tools!, meta = scope();
    if (name === SHOW_MEDIA) return asInvocation(() => showMedia(client, meta.siteId, args));
    if (name === VIEW_MEDIA) {
      const held = tools!;
      const ids = [...new Set(Array.isArray(args.media_ids) ? args.media_ids.filter((id): id is string => typeof id === 'string' && Boolean(id)) : [])].slice(0, MAX_VIEWED_PER_CALL);
      if (!ids.length) return { text: 'media_ids must name at least one media item.', isError: true, wrote: false };
      const fresh = ids.filter(id => !held.looked.has(id));
      if (held.looked.size + fresh.length > MAX_VIEWED_PER_MESSAGE) return { text: `This message has looked at ${held.looked.size} pictures; one message looks at ${MAX_VIEWED_PER_MESSAGE} at most. Work with what you have seen, or ask the user which pictures matter.`, isError: true, wrote: false };
      const seen = await asInvocation(() => viewedMedia(meta.orgId, meta.siteId, fresh, MAX_VIEWED_TOTAL_BYTES - held.lookedBytes));
      for (const item of seen) if (item.picture) { held.looked.set(item.id, { type: 'image', data: item.picture.data, mimeType: item.picture.mediaType }); held.lookedBytes += item.picture.bytes; }
      const pictures = ids.map(id => {
        const item = seen.find(candidate => candidate.id === id);
        return { media_id: id, ...(item?.filename ? { filename: item.filename } : {}), ...(item?.alt_text ? { alt_text: item.alt_text } : {}),
          shown: held.looked.has(id), ...(held.looked.has(id) ? {} : { reason: item?.missing ? 'No such media item on this site.' : 'Not a picture you can be shown: another format, too large with no smaller version prepared yet, or unreadable. Do not describe it.' }) };
      });
      return { text: JSON.stringify({ pictures, note: 'The pictures marked shown follow, in this order, for as long as this message is being answered. Write down what you need of them now.' }), isError: !pictures.some(item => item.shown), wrote: false };
    }
    if (tools!.made >= MAX_GENERATED_IMAGES) return { text: `This message has made ${MAX_GENERATED_IMAGES} pictures, which is the most one message makes. Show the user what there is and let them choose or ask for more.`, isError: true, wrote: false };
    tools!.made += 1;
    const result = await asInvocation(() => generateImage(client, meta.siteId, args, { key: () => key(IMAGE_PROVIDER), used: usage => state.imaged?.(usage) }));
    return result.isError ? result : { ...result, action: chatActionFor(meta.siteId, GENERATE_IMAGE, args, result.text) };
  };

  const invoke = async (name: string, args: Record<string, unknown>): Promise<EngineToolResult> => {
    if (BRANCH_TOOL_NAMES.includes(name)) {
      return branching() && state.turn() ? invokeBranch(name, args)
        : { text: 'This conversation works in a branch already: what you change here does not reach the site\'s main version until a person merges it.', isError: true, wrote: false };
    }
    if (ownTools().includes(name)) return invokeOwn(name, args);
    const tool = turnTools().find(candidate => candidate.name === name);
    if (!tool) return { text: 'Your role on this site does not include this tool.', isError: true, wrote: false };
    const result = await asInvocation(() => tool.invoke(args));
    const text = result.content.map(part => part.text).join('\n');
    const isError = result.isError === true;
    const wrote = chatToolWrites(name, args);
    const called = name === 'call_tool' && typeof args.name === 'string' ? { name: args.name, args: (args.arguments ?? {}) as Record<string, unknown> } : { name, args };
    const meta = scope(), turn = state.turn(), branch = state.branch?.() ?? null;
    // A branch another person deleted answers every call with this; the way out is one call away.
    if (isError && branch && /Unknown version/.test(text)) return { text: `${text}\n\nThe branch "${branch.id}" no longer exists. Call use_version with "main" and tell the user.`, isError, wrote };
    if (!wrote || isError) return { text, isError, wrote };
    const action = chatActionFor(meta.siteId, called.name, called.args, text, branch ? { version: branch.id } : {});
    if (branch) {
      // The person has not seen the branch as this message leaves it (merge_branch reads this).
      if (turn && branch.changedAt !== turn.startedAt) state.setBranch?.({ ...branch, changedAt: turn.startedAt });
      return { text, isError, wrote, action };
    }
    // Directly on the main version: a remark once a message has changed a lot of one page (change-guard.ts).
    const remark = branching() && tools ? largeChangeRemark(tools.changes, called.name, called.args, text) : null;
    return { text: remark ? `${text}\n\n${remark}` : text, isError, wrote, action };
  };

  let pictures: { at: number; blocks: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }> } | undefined;

  return {
    models,
    model: () => modelOf(state.turn()?.model ?? ASSISTANT_MODEL),
    thinkingLevel: 'medium',
    catalog: chatCatalog(),
    allowed: () => [...turnTools().map(tool => tool.name), ...ownTools()],
    systemPrompt: () => state.turn()?.prompt,
    invoke,

    // The transcript keeps a picture as its address; the model is shown the
    // picture itself with the message it was attached to, while that message
    // is the newest.
    async hydrate(messages) {
      const turn = state.turn();
      if (!turn) return messages;
      // What `view_media` looked at follows its result, while the message that asked is being answered.
      const looked = tools?.at === turn.startedAt ? tools.looked : undefined;
      if (looked?.size) {
        messages = messages.map(message => {
          if (message.role !== 'toolResult' || message.toolName !== VIEW_MEDIA || !Array.isArray(message.content)) return message;
          let ids: string[] = [];
          try { ids = (JSON.parse(String((message.content[0] as { text?: unknown })?.text ?? '')).pictures as Array<{ media_id: string; shown?: boolean }>).filter(item => item.shown).map(item => item.media_id); } catch { /* a result that was cut names no pictures */ }
          const blocks = ids.flatMap(id => looked.has(id) ? [looked.get(id)!] : []);
          return blocks.length ? { ...message, content: [...message.content, ...blocks] } : message;
        });
      }
      const images = turn.attachments.filter(attachment => !attachment.upload_id);
      if (!images.length) return messages;
      const at = messages.findLastIndex(message => message.role === 'user' && Array.isArray(message.content) && message.content.length === 1
        && (message.content[0] as { text?: unknown }).text === turn.content);
      if (at < 0) return messages;
      if (pictures?.at !== turn.startedAt) {
        const meta = scope();
        const viewed = await asInvocation(() => viewedAttachments(meta.orgId, meta.siteId, images, undefined, turn.previews));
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
        ...(turn.text ? { userText: turn.text } : {}),
        ...(turn.language ? { language: turn.language } : {}),
      }, { ...(turn.reviewModel ? { model: turn.reviewModel } : {}), used: usage => state.reviewed?.(usage) });
    },

    // A transcript written before answers named their provider is counted under the model's own.
    ...(state.spent ? { spent: (totals: ModelUsageTotal[]) => state.spent!(totals.map(total => total.provider ? total : { ...total, provider: modelProvider(total.model) })) } : {}),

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
