// What the portal and the mobile app read of a conversation with the built-in
// assistant. The shapes are the API's (docs: api/chat): they say nothing
// about the model provider or the engine that runs the conversation.

export interface ChatAttachmentRef {
  /** Address of the file in the site's Media library. */
  cdn_url: string;
  filename?: string;
  mime_type?: string;
  /** A film handed to Advanced Design: the id of its upload there. */
  upload_id?: string;
}

/** A change the assistant made, with the portal page where a person continues. */
export interface ChatActionSummary {
  /** The tool that made the change, e.g. `update_block`. */
  type: string;
  description: string;
  target?: string;
  preview_url?: string;
  /** Portal-relative editor address; absent for removed items. */
  href?: string;
  link_label?: string;
}

export interface ChatToolCallSummary {
  name: string;
  ok: boolean;
  /** True while the call runs. */
  running?: boolean;
  /** Why a failed call failed, as the assistant was told. */
  error?: string;
}

export interface ChatSnapshotMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  attachments?: ChatAttachmentRef[];
  tool_calls?: ChatToolCallSummary[];
  actions?: ChatActionSummary[];
  /** Why an answer could not be given; `text` is then empty. */
  error?: string;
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

export type ChatConversationStatus = 'idle' | 'working';

export interface ChatSnapshot {
  id: string;
  status: ChatConversationStatus;
  /** Grows with every change; the event stream announces the newest. */
  revision: number;
  messages: ChatSnapshotMessage[];
  /** The assistant's own requests, and those of the second check when it has run. */
  usage?: { assistant: ChatUsage; review?: ChatUsage };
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
}

export const CHAT_MAX_TEXT = 20_000;
export const CHAT_MAX_ATTACHMENTS = 8;
