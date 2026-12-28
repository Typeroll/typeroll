// The conversations API of the built-in assistant.
//
// The portal (session cookie) and the mobile app (a personal API token) use
// the same operations through two sets of routes; both end here with the same
// caller: a person, the site and what they may do on it. A conversation
// belongs to the person who started it, on the site and version it was
// started in. Its record is a document of the site; its transcript lives in
// the conversation object (conversation-object.ts).
//
// Sending a message returns as soon as the message is admitted. The answer is
// read from the conversation's snapshot; the event stream tells a reader when
// the snapshot has changed.

import { assistantFamily, familyModel, reviewFamily } from '../ai/models';
import { MAIN_VERSION_ID, paths, type InterfaceLanguage, type OrganizationAiSettings, type SharePermission, type Site } from '@typeroll/shared';
import { getStore, generateDocId } from '../datastore';
import { AI_NOT_ENABLED_CODE, AI_NOT_ENABLED_MESSAGE, readAiSettings, settingsAllowSite, settingsHaveProvider } from '../ai/organization-ai';
import { MAX_PREVIEW_CHARS } from '../ai/chat-attachments';
import { rateLimit } from '../rate-limit';
import { logError } from '../runtime/error-log';
import { vstore } from '../version-store';
import { FilmUploadError, filmApp, openFilmUpload, parseFilmUpload } from './film';
import type { ConversationMeta, TurnContext } from './host';
import { chatWord, localizeBody } from './localize';
import { activePageLine, buildChatSystemPrompt, readSiteGuidance, siteGuidanceSection } from './prompt';
import { chatRuntime, type ChatConversationRpc } from './runtime';
import {
  CHAT_CLIENTS, CHAT_MAX_ATTACHMENTS, CHAT_MAX_TEXT,
  type ChatAttachmentRef, type ChatClient, type ChatConversationRecord, type ChatConversationSummary, type ChatSendInput, type ChatSnapshot,
} from './types';

export interface ChatCaller {
  userId: string;
  /** The Organization that owns the site. */
  orgId: string;
  site: Site & { id: string };
  versionId: string;
  permission: SharePermission;
  design: boolean;
  /** A site member reaches one site only and does not use the Organization's AI key. */
  siteMember: boolean;
  portalOrigin: string;
  /**
   * The person's interface language, when the request named one. The API's own texts (a refusal's `error`, an
   * action's line, what visitors see) are then given in it, and the assistant is told to use it when the person's
   * own words do not show a language. Absent: English, as the API writes it.
   */
  language?: InterfaceLanguage;
}

export interface ChatAnswer { status: number; body: unknown }

const answer = (status: number, body: unknown): ChatAnswer => ({ status, body });
/** An operation whose answer is given in the caller's language (localize.ts). The operations below write English. */
const inLanguage = <Rest extends unknown[], Result extends ChatAnswer | Response>(operation: (caller: ChatCaller, ...rest: Rest) => Promise<Result>) =>
  async (caller: ChatCaller, ...rest: Rest): Promise<Result> => {
    const result = await operation(caller, ...rest);
    return result instanceof Response ? result : { ...result, body: localizeBody(result.body, caller.language) };
  };
const refuse = (status: number, error: string, code: string): ChatAnswer => ({ status, body: { error, code } });
const NOT_FOUND = refuse(404, 'No such conversation.', 'conversation_not_found');
const ID = /^[A-Za-z0-9_-]{8,64}$/;
const TITLE_CHARS = 80;

const INVALID_CLIENT = refuse(400, `client must be one of: ${CHAT_CLIENTS.join(', ')}. Leave it out for the portal.`, 'invalid_client');

/** The `client` of a request body: the value, undefined when it names none, or null for a value that is not a client. */
export function parseClient(input: unknown): ChatClient | undefined | null {
  const value = input && typeof input === 'object' ? (input as Record<string, unknown>).client : undefined;
  if (value === undefined) return undefined;
  return typeof value === 'string' && (CHAT_CLIENTS as readonly string[]).includes(value) ? value as ChatClient : null;
}

/**
 * Why this person cannot use the assistant on this site, given the owning Organization's AI settings; null when
 * they can. chatRefusal reads the settings; the Site list (lib/site-actions.ts) reads them once per Organization.
 */
export function chatRefusalWith(caller: Pick<ChatCaller, 'permission' | 'siteMember' | 'site'>, settings: () => OrganizationAiSettings | null, available: () => boolean = () => !!chatRuntime()): ChatAnswer | null {
  if (caller.permission === 'read') return refuse(403, 'The assistant changes the site, which your role here does not allow.', 'insufficient_permission');
  if (caller.siteMember) return refuse(403, AI_NOT_ENABLED_MESSAGE, AI_NOT_ENABLED_CODE);
  if (!settingsAllowSite(settings(), caller.site.id)) return refuse(403, AI_NOT_ENABLED_MESSAGE, AI_NOT_ENABLED_CODE);
  if (!available()) return refuse(503, 'The assistant is not available on this server.', 'assistant_unavailable');
  return null;
}

/** Why this person cannot use the assistant on this site now; null when they can. */
export async function chatRefusal(caller: ChatCaller): Promise<ChatAnswer | null> {
  // The settings are read only when the role allows the assistant at all.
  const early = chatRefusalWith(caller, () => null);
  if (early && (caller.permission === 'read' || caller.siteMember)) return early;
  const settings = await readAiSettings(caller.orgId);
  return chatRefusalWith(caller, () => settings);
}

const collection = (caller: ChatCaller) => paths.chatConversations(caller.orgId, caller.site.id, caller.versionId);

function summary(record: ChatConversationRecord): ChatConversationSummary {
  const { id, title, status, created_at, updated_at, page_id, client } = record;
  return { id, title, status, created_at, updated_at, ...(page_id ? { page_id } : {}), ...(client ? { client } : {}) };
}

async function own(caller: ChatCaller, id: string | undefined): Promise<ChatConversationRecord | null> {
  if (!id || !ID.test(id)) return null;
  const record = await getStore().getDoc<ChatConversationRecord>(`${collection(caller)}/${id}`);
  // Another person's conversation does not exist for this one.
  return record && record.user_id === caller.userId ? record : null;
}

function object(caller: ChatCaller, id: string): ChatConversationRpc {
  return chatRuntime()!.conversation({ orgId: caller.orgId, siteId: caller.site.id, versionId: caller.versionId, conversationId: id });
}

export const listConversations = inLanguage(async (caller: ChatCaller): Promise<ChatAnswer> => {
  const refusal = await chatRefusal(caller);
  if (refusal) return refusal;
  const records = await getStore().listDocs<ChatConversationRecord>(collection(caller), { filters: [{ field: 'user_id', op: '==', value: caller.userId }] });
  records.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  return answer(200, { conversations: records.map(summary), film: Boolean(await filmApp(caller.orgId, caller.site.id, caller.permission)) });
});

export const createConversation = inLanguage(async (caller: ChatCaller, input: unknown): Promise<ChatAnswer> => {
  const refusal = await chatRefusal(caller);
  if (refusal) return refusal;
  const body = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  const client = parseClient(body);
  if (client === null) return INVALID_CLIENT;
  const now = new Date().toISOString();
  const pageId = typeof body.page_id === 'string' && body.page_id.trim() ? body.page_id.trim().slice(0, 200) : undefined;
  const record: ChatConversationRecord = {
    id: generateDocId(), user_id: caller.userId, status: 'idle', created_at: now, updated_at: now,
    title: typeof body.title === 'string' ? body.title.trim().slice(0, TITLE_CHARS) : '',
    ...(pageId ? { page_id: pageId } : {}),
    ...(client ? { client } : {}),
  };
  await getStore().setDoc(`${collection(caller)}/${record.id}`, record);
  return answer(201, { conversation: summary(record) });
});

function emptySnapshot(id: string): ChatSnapshot {
  return { id, status: 'idle', revision: 0, messages: [] };
}

export const readConversation = inLanguage(async (caller: ChatCaller, id: string | undefined): Promise<ChatAnswer> => {
  const refusal = await chatRefusal(caller);
  if (refusal) return refusal;
  const record = await own(caller, id);
  if (!record) return NOT_FOUND;
  const snapshot = await object(caller, record.id).snapshot(caller.userId) ?? emptySnapshot(record.id);
  // The object knows whether a run is in flight; the record only remembers the last it was told.
  return answer(200, { conversation: summary({ ...record, status: snapshot.status }), snapshot });
});

/** All small copies of one message: they are kept with the running message in the conversation object. */
const MAX_PREVIEWS_CHARS = 1_400_000;

function parseAttachments(input: unknown): ChatAttachmentRef[] | null {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > CHAT_MAX_ATTACHMENTS) return null;
  const attachments: ChatAttachmentRef[] = [];
  for (const item of input) {
    const value = item && typeof item === 'object' ? item as Record<string, unknown> : null;
    const address = typeof value?.cdn_url === 'string' ? value.cdn_url.trim() : '';
    const upload = typeof value?.upload_id === 'string' ? value.upload_id.trim() : '';
    if (!value || (!address && !upload) || address.length > 2000 || !/^[A-Za-z0-9_-]{0,100}$/.test(upload)) return null;
    attachments.push({
      cdn_url: address,
      ...(typeof value.filename === 'string' ? { filename: value.filename.replace(/[\r\n\]]/g, ' ').slice(0, 200) } : {}),
      ...(typeof value.mime_type === 'string' ? { mime_type: value.mime_type.slice(0, 100) } : {}),
      ...(upload ? { upload_id: upload } : {}),
    });
  }
  return attachments;
}

export function parseSend(input: unknown): ChatSendInput | null {
  const body = input && typeof input === 'object' ? input as Record<string, unknown> : {};
  const id = typeof body.id === 'string' ? body.id : '';
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  const attachments = parseAttachments(body.attachments);
  if (!ID.test(id) || text.length > CHAT_MAX_TEXT || !attachments || (!text && !attachments.length)) return null;
  // A small copy the sender made of a picture, sent beside its attachment as `preview` (a JPEG as base64 or a data address).
  const previews: Record<string, string> = {};
  let held = 0;
  for (const item of Array.isArray(body.attachments) ? body.attachments as Array<Record<string, unknown>> : []) {
    const address = typeof item?.cdn_url === 'string' ? item.cdn_url.trim() : '';
    const encoded = typeof item?.preview === 'string' ? item.preview.replace(/^data:image\/jpeg;base64,/, '') : '';
    if (!address || !encoded || encoded.length > MAX_PREVIEW_CHARS || held + encoded.length > MAX_PREVIEWS_CHARS || !/^[A-Za-z0-9+/]+=*$/.test(encoded)) continue;
    previews[address] = encoded;
    held += encoded.length;
  }
  const client = parseClient(body);
  if (client === null) return null;
  return { id, text, attachments, ...(typeof body.active_page_id === 'string' && body.active_page_id.trim() ? { active_page_id: body.active_page_id.trim() } : {}), ...(client ? { client } : {}), ...(held ? { previews } : {}) };
}

/** The message as the model reads it: the page the person is on, their text, and what they attached. */
export function modelContent(text: string, attachments: readonly ChatAttachmentRef[], pageLine: string, film: { installationId: string; pageId: string } | null): string {
  const lines = attachments.map(attachment => {
    const name = attachment.filename ? ` (filename: ${attachment.filename})` : '';
    return attachment.upload_id
      ? `[Attached film${name}: uploaded to the Advanced Design app, upload_id: ${attachment.upload_id}${film ? `, installation_id: ${film.installationId}, page_id: ${film.pageId}` : ''}]`
      : `[Attached image: ${attachment.cdn_url}${name}]`;
  });
  return [pageLine, text || 'See what I attached.', ...(lines.length ? ['', ...lines] : [])].filter((line, index) => line || index > 0).join('\n');
}

export const sendMessage = inLanguage(async (caller: ChatCaller, id: string | undefined, input: unknown): Promise<ChatAnswer> => {
  const refusal = await chatRefusal(caller);
  if (refusal) return refusal;
  const record = await own(caller, id);
  if (!record) return NOT_FOUND;
  // A client this server does not know is refused, never taken for the portal: the assistant would describe the wrong place.
  const named = parseClient(input);
  if (named === null) return INVALID_CLIENT;
  const message = parseSend(input);
  if (!message) return refuse(400, `Send an id of 8 to 64 letters, digits, - or _, and a text of at most ${CHAT_MAX_TEXT} characters or up to ${CHAT_MAX_ATTACHMENTS} attachments.`, 'invalid_message');
  const limited = await rateLimit(`chat:${caller.userId}`, 30, 60_000);
  if (!limited.allowed) return refuse(429, 'Too many messages. Try again in a moment.', 'rate_limited');

  const { orgId, site, versionId } = caller;
  const film = await filmApp(orgId, site.id, caller.permission);
  const attachments = message.attachments ?? [];
  if (attachments.some(attachment => attachment.upload_id) && !film) return refuse(400, 'This site does not take film in a conversation.', 'film_not_available');

  // Read on the server, so the prompt cannot be given a page that is not there.
  const page = message.active_page_id ? await vstore.page(orgId, site.id, versionId, message.active_page_id) : null;
  const settings = await vstore.settings(orgId, site.id, versionId);
  const guidance = await readSiteGuidance({ orgId, siteId: site.id, permission: caller.permission }, settings);
  const ai = await readAiSettings(orgId);
  // A family whose provider key was removed goes back to the default.
  const usable = (provider: string) => settingsHaveProvider(ai, provider);
  const turn: TurnContext = {
    startedAt: Date.now(),
    permission: caller.permission,
    design: caller.design,
    portalOrigin: caller.portalOrigin,
    prompt: buildChatSystemPrompt(site.name, settings, guidance, {
      film: Boolean(film), images: usable('openai'), client: message.client ?? record.client ?? 'portal',
      ...(caller.language ? { language: caller.language } : {}),
      ...(versionId === MAIN_VERSION_ID ? {} : { branch: versionId }),
    }),
    guidance: siteGuidanceSection(guidance),
    htmlBlockAllowed: settings?.allow_html_block !== false,
    review: ai?.review_changes !== false,
    model: familyModel(assistantFamily(ai, usable)).id,
    reviewModel: familyModel(reviewFamily(ai, usable)).id,
    content: modelContent(message.text, attachments, activePageLine(page ? { id: page.id, title: page.title, slug: page.slug } : null),
      film ? { installationId: film.installation.id, pageId: film.pageId } : null),
    attachments,
    ...(message.text ? { text: message.text } : {}),
    ...(caller.language ? { language: caller.language } : {}),
    ...(message.previews ? { previews: message.previews } : {}),
    images: usable('openai'),
  };
  const meta: ConversationMeta = { orgId, siteId: site.id, versionId, conversationId: record.id, userId: caller.userId };
  const now = new Date().toISOString();
  let outcome: Awaited<ReturnType<ChatConversationRpc['send']>>;
  try {
    outcome = await object(caller, record.id).send(meta, turn, { id: message.id, text: message.text, created_at: now, ...(attachments.length ? { attachments } : {}) });
  } catch (error) {
    logError('chat_send_failed', error, { site_id: site.id });
    return refuse(502, 'The message could not be sent. Try again.', 'send_failed');
  }
  if (outcome === 'not_yours') return NOT_FOUND;
  if (outcome === 'busy') return refuse(409, 'The assistant is still working on the previous message. Wait for it or stop it.', 'conversation_busy');
  await getStore().updateDoc(`${collection(caller)}/${record.id}`, {
    status: 'working', updated_at: now,
    ...(record.title ? {} : { title: (message.text || attachments[0]?.filename || chatWord(caller.language, 'chat.conversation.attachment_title')).replace(/\s+/g, ' ').slice(0, TITLE_CHARS) }),
  });
  return answer(202, { id: message.id, status: 'accepted' });
});

export const stopConversation = inLanguage(async (caller: ChatCaller, id: string | undefined): Promise<ChatAnswer> => {
  const record = await own(caller, id);
  if (!record || !chatRuntime()) return NOT_FOUND;
  await object(caller, record.id).stop(caller.userId);
  return answer(200, { status: 'idle' });
});

export const deleteConversation = inLanguage(async (caller: ChatCaller, id: string | undefined): Promise<ChatAnswer> => {
  const record = await own(caller, id);
  if (!record) return NOT_FOUND;
  // The object restarts itself once it is empty, which can end this call with an error after the erase.
  if (chatRuntime()) await object(caller, record.id).destroy(caller.userId).catch(error => logError('chat_destroy_failed', error, { site_id: caller.site.id }));
  await getStore().deleteDoc(`${collection(caller)}/${record.id}`);
  return answer(200, { deleted: true });
});

/** The event stream of a conversation, or the refusal. */
export const conversationEvents = inLanguage(async (caller: ChatCaller, id: string | undefined): Promise<Response | ChatAnswer> => {
  const refusal = await chatRefusal(caller);
  if (refusal) return refusal;
  const record = await own(caller, id);
  if (!record) return NOT_FOUND;
  const stream = await object(caller, record.id).events(caller.userId);
  if (stream) return stream;
  // No message yet: nothing will change until one is sent, and the stream of the reader's next connection tells it.
  return new Response('event: change\ndata: {"revision":0,"status":"idle"}\n\n', { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' } });
});

export const startFilmUpload = inLanguage(async (caller: ChatCaller, input: unknown): Promise<ChatAnswer> => {
  const refusal = await chatRefusal(caller);
  if (refusal) return refusal;
  const app = await filmApp(caller.orgId, caller.site.id, caller.permission);
  if (!app) return refuse(404, 'This site does not take film in a conversation. It needs the Advanced Design app, and a site administrator to attach the film.', 'film_not_available');
  try {
    const opened = await openFilmUpload(app, { userId: caller.userId, orgId: caller.orgId, siteId: caller.site.id, permission: caller.permission }, parseFilmUpload(input));
    return answer(201, opened);
  } catch (error) {
    if (error instanceof FilmUploadError) return refuse(error.status, error.message, error.code);
    logError('chat_film_upload_failed', error, { site_id: caller.site.id });
    return refuse(502, 'The app could not take the film now. Try again.', 'film_upload_failed');
  }
});

/** As many conversations as one call erases; a version with more keeps the rest's transcripts until their objects are next asked. */
const ERASE_LIMIT = 300;

/**
 * Erase the transcripts of a version's conversations, before the version's documents are deleted: a transcript
 * lives in its conversation object, which no document delete reaches. Best effort; never fails the deletion.
 */
export async function eraseVersionConversations(orgId: string, siteId: string, versionId: string): Promise<number> {
  const runtime = chatRuntime();
  if (!runtime) return 0;
  let erased = 0;
  try {
    const records = (await getStore().listDocs<ChatConversationRecord>(paths.chatConversations(orgId, siteId, versionId))).slice(0, ERASE_LIMIT);
    for (let at = 0; at < records.length; at += 20) {
      const done = await Promise.all(records.slice(at, at + 20).map(record =>
        runtime.conversation({ orgId, siteId, versionId, conversationId: record.id }).destroy(record.user_id).then(() => 1, () => 0)));
      erased += done.reduce<number>((sum, one) => sum + one, 0);
    }
  } catch (error) {
    logError('chat_erase_failed', error, { site_id: siteId });
  }
  return erased;
}
