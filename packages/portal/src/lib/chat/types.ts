// What the portal and the mobile app read of a conversation with the built-in
// assistant. The shapes are the API's (docs: api/chat): they say nothing
// about the model provider or the engine that runs the conversation.

import type { VisibilityFacts } from '../visibility';

export interface ChatAttachmentRef {
  /** Address of the file in the site's Media library. */
  cdn_url: string;
  filename?: string;
  mime_type?: string;
  /** A film handed to Advanced Design: the id of its upload there. */
  upload_id?: string;
}

/** Where the person talking with the assistant is: it decides how the assistant describes where things are done. */
export const CHAT_CLIENTS = ['portal', 'mobile_app'] as const;
export type ChatClient = typeof CHAT_CLIENTS[number];

/**
 * What kind of thing an action changed. The ids are the ones the API uses
 * for that resource: a page id, a content type id (`name`), a media id, a
 * branch's version id. `site_fields` and `settings` are one per site and
 * have no id.
 */
export const CHAT_ACTION_ITEM_TYPES = [
  'page', 'partial', 'page_template', 'content_type', 'block_type', 'block_template', 'menu', 'snippet', 'site_fields',
  'media', 'redirect', 'style', 'form', 'taxonomy', 'settings', 'branch',
] as const;
export type ChatActionItemType = typeof CHAT_ACTION_ITEM_TYPES[number];

export interface ChatActionItem {
  type: ChatActionItemType;
  /** Absent for `site_fields` and `settings`. */
  id?: string;
}

/** What visitors see of a saved change, as the write's own answer said it (lib/visibility.ts). */
export interface ChatActionVisibility {
  /** The write's `visibility.state`, e.g. `waiting`, `visible`, `draft`. */
  state: string;
  /** The same in plain sentences. */
  message: string;
  /** True when the saved change waits for a publication: the next one includes it. */
  in_next_publication: boolean;
  /** True when part of the change is still an unsaved draft, which no publication includes. */
  unsaved_changes: boolean;
  /**
   * The write's whole answer without its sentences (everything lib/visibility.ts reads), kept so `message` can be
   * said in full in the reader's language. Absent on actions stored before it was kept, and when the write's
   * answer was incomplete or very large: those get the short form.
   */
  facts?: VisibilityFacts;
}

/** A change the assistant made, with the portal page where a person continues. */
export interface ChatActionSummary {
  /** The tool that made the change, e.g. `update_block`. */
  type: string;
  description: string;
  /** The id of the changed item. Kept for earlier clients: `item` says what kind of thing it is. */
  target?: string;
  /** What was changed, when the server knows. */
  item?: ChatActionItem;
  /** The branch the change was made in, when it was not made in the conversation's own version. */
  version?: string;
  /** What visitors see of the change and whether the next publication includes it, when the write said so. */
  visibility?: ChatActionVisibility;
  preview_url?: string;
  /** Portal-relative editor address; absent for removed items. */
  href?: string;
  link_label?: string;
}

/** A file of the Media library the assistant shows in an answer. */
export interface ChatMediaItem {
  /** The media item's id. */
  id: string;
  /** Its address (`cdn_url`), the file at full size. */
  url: string;
  filename?: string;
  alt_text?: string;
  mime_type?: string;
  width?: number;
  height?: number;
  /** A picture the assistant made in this answer: in the library, used nowhere until the person says yes. */
  proposed?: boolean;
}

export interface ChatToolCallSummary {
  name: string;
  ok: boolean;
  /** True while the call runs. */
  running?: boolean;
  /** Why a failed call failed, as the assistant was told. */
  error?: string;
}

/** Why an answer was not given: the person stopped it, the model gave none, or the run reached its limit of work. */
export type ChatAnswerErrorCode = 'stopped' | 'no_answer' | 'run_limit';

export interface ChatSnapshotMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  attachments?: ChatAttachmentRef[];
  tool_calls?: ChatToolCallSummary[];
  actions?: ChatActionSummary[];
  /** Files the assistant shows with the answer: what the person asked to see, or a picture it made. */
  media?: ChatMediaItem[];
  /** Why an answer could not be given; `text` is then empty. */
  error?: string;
  /** Which of the server's own reasons `error` is. Absent when `error` is a model provider's own text. */
  error_code?: ChatAnswerErrorCode;
  /** Set on an assistant message written after the reviewing model's remarks. */
  after_review?: boolean;
  /** What the reviewing model remarked on, one sentence each. */
  review_remarks?: string[];
  created_at: string;
}

/** What a conversation has used of the Organization's key. Cost is at list price, in US dollars. */
export interface ChatUsage {
  /** Requests to the model. */
  requests: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cost_usd: number;
  /** The models that answered, e.g. `claude-sonnet-5-5`. */
  models: string[];
}

/** What making pictures has used of the Organization's OpenAI key. The provider's catalog has no price for it, so no cost is given. */
export interface ChatImageUsage {
  /** Pictures made. */
  requests: number;
  input_tokens: number;
  output_tokens: number;
  models: string[];
}

export type ChatConversationStatus = 'idle' | 'working';

export interface ChatSnapshot {
  id: string;
  status: ChatConversationStatus;
  /** Grows with every change; the event stream announces the newest. */
  revision: number;
  messages: ChatSnapshotMessage[];
  /** The assistant's own requests, and those of the second check when it has run. */
  usage?: { assistant: ChatUsage; review?: ChatUsage; images?: ChatImageUsage };
  /** The answer being written and the tools running, while `status` is `working`. */
  live?: { text: string; tool_calls: ChatToolCallSummary[] };
}

export interface ChatConversationSummary {
  id: string;
  title: string;
  status: ChatConversationStatus;
  created_at: string;
  updated_at: string;
  /** The page the conversation was started from, when it was started in the page editor. */
  page_id?: string;
  /** Where the conversation was started; a message that names no client is taken to come from there. */
  client?: ChatClient;
}

/** The stored record of a conversation; the transcript itself is in its conversation object. */
export interface ChatConversationRecord extends ChatConversationSummary {
  user_id: string;
}

export interface ChatSendInput {
  /** The caller's id of this message. Sending it again never adds a second message. */
  id: string;
  text: string;
  attachments?: ChatAttachmentRef[];
  active_page_id?: string;
  /** Where the person is. Absent: where the conversation was started, else the portal. */
  client?: ChatClient;
  /** Small copies of attached pictures made by the sender, by address: base64 of a JPEG. Shown to the model for a picture too large to show; never stored with the conversation. */
  previews?: Record<string, string>;
}

export const CHAT_MAX_TEXT = 20_000;
export const CHAT_MAX_ATTACHMENTS = 8;
