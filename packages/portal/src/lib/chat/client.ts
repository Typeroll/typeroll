// Browser helpers of the chat UI (components/ChatInterface.tsx). No server
// imports: this module is bundled for the client. Everything here is pure or
// takes its fetch and timer as arguments, so it is tested offline.
import type { ChatAttachmentRef, ChatConversationSummary, ChatSnapshotMessage } from './types';

/** Film a conversation takes; the same list and limit the API enforces (lib/chat/film.ts). */
export const CHAT_FILM_TYPES: readonly string[] = ['video/mp4', 'video/quicktime', 'video/webm'];
export const CHAT_FILM_MAX_BYTES = 4 * 1024 ** 3;

export const isChatFilmType = (mimeType: string): boolean => CHAT_FILM_TYPES.includes(mimeType);

/** A film attachment has no Media library address: it shows as a filename, not a picture. */
export function isFilmAttachment(attachment: ChatAttachmentRef): boolean {
  return Boolean(attachment.upload_id) || !attachment.cdn_url || (attachment.mime_type ?? '').startsWith('video/');
}

/** A piece of an answer: running text, or a table the assistant wrote as Markdown. */
export type AnswerPart = { kind: 'text'; text: string } | { kind: 'table'; header: string[]; rows: string[][] };

const isTableRow = (line: string): boolean => /^\s*\|.*\|\s*$/.test(line);
/** The cells of `| a | b |`; `\\|` is a bar inside a cell. */
const tableCells = (line: string): string[] => line.trim().slice(1, -1).split(/(?<!\\)\|/).map(cell => cell.trim().replace(/\\\|/g, '|'));
const isTableDivider = (line: string): boolean => isTableRow(line) && tableCells(line).every(cell => /^:?-+:?$/.test(cell));

/**
 * An answer split into text and Markdown tables (a header row, a row of dashes, then rows). The cells are
 * plain strings for the caller to render as text, so nothing in a table is ever markup. Anything that is
 * not a whole table stays text, as while a table is still being written.
 */
export function answerParts(text: string): AnswerPart[] {
  const lines = text.split('\n');
  const parts: AnswerPart[] = [];
  let held: string[] = [];
  const flush = () => {
    const kept = held.join('\n').replace(/^\n+|\n+$/g, '');
    if (kept) parts.push({ kind: 'text', text: kept });
    held = [];
  };
  for (let index = 0; index < lines.length; index++) {
    const header = isTableRow(lines[index]!) && index + 1 < lines.length && isTableDivider(lines[index + 1]!) ? tableCells(lines[index]!) : null;
    if (!header || header.length !== tableCells(lines[index + 1]!).length) { held.push(lines[index]!); continue; }
    flush();
    const rows: string[][] = [];
    index += 2;
    for (; index < lines.length && isTableRow(lines[index]!); index++) {
      const cells = tableCells(lines[index]!);
      rows.push(header.map((_, column) => cells[column] ?? ''));
    }
    index--;
    parts.push({ kind: 'table', header, rows });
  }
  flush();
  return parts;
}

/** The address when it is plain http(s), else null: never a `javascript:` or other scheme in a link. */
export function httpUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? value : null;
  } catch {
    return null;
  }
}

/** A client-made message id the API accepts: 8 to 64 of [A-Za-z0-9_-]. */
export function newMessageId(): string {
  return crypto.randomUUID();
}

/** A message shown before the conversation's snapshot has it. */
export interface OptimisticMessage {
  /** The id the message is sent with; a retry sends the same one. */
  id: string;
  text: string;
  attachments?: ChatAttachmentRef[];
  state: 'sending' | 'sent' | 'failed';
  /** Why the send failed. */
  error?: string;
  created_at: string;
}

export interface ThreadMessage extends ChatSnapshotMessage {
  /** Set while the message is known only locally. */
  local?: 'sending' | 'sent' | 'failed';
  /** Why the send failed; unlike `error`, the message itself is shown. */
  send_error?: string;
}

/**
 * The thread to show: the snapshot's messages, then the local messages the
 * snapshot does not have yet. A local message whose id the snapshot has is
 * dropped, so a message is never shown twice. `remaining` is the local list
 * to keep.
 */
export function reconcileMessages(
  snapshotMessages: readonly ChatSnapshotMessage[],
  optimistic: readonly OptimisticMessage[],
): { messages: ThreadMessage[]; remaining: OptimisticMessage[] } {
  const known = new Set(snapshotMessages.map(message => message.id));
  const remaining = optimistic.filter(message => !known.has(message.id));
  const messages: ThreadMessage[] = [
    ...snapshotMessages,
    ...remaining.map((message): ThreadMessage => ({
      id: message.id,
      role: 'user',
      text: message.text,
      ...(message.attachments?.length ? { attachments: message.attachments } : {}),
      created_at: message.created_at,
      local: message.state,
      ...(message.error ? { send_error: message.error } : {}),
    })),
  ];
  return { messages, remaining };
}

/**
 * The conversation to open first. The list is newest first. In the page
 * editor only a conversation started from that page is opened; elsewhere the
 * most recent one.
 */
export function initialConversation(
  conversations: readonly ChatConversationSummary[],
  activePageId?: string,
): ChatConversationSummary | null {
  if (activePageId) return conversations.find(conversation => conversation.page_id === activePageId) ?? null;
  return conversations[0] ?? null;
}

/** Ids of assistant messages not seen before that changed the page. */
export function newMessagesChangingPage(
  messages: readonly ChatSnapshotMessage[],
  seen: ReadonlySet<string>,
  pageId: string,
): string[] {
  return messages
    .filter(message => message.role === 'assistant' && !seen.has(message.id) && (message.actions ?? []).some(action => action.target === pageId))
    .map(message => message.id);
}

export interface FilePart {
  /** 1-based, as the upload addresses count. */
  part_number: number;
  start: number;
  /** Exclusive. */
  end: number;
}

/** The byte ranges of a file sent in `parts` parts of `partSize` bytes; the last one may be shorter. */
export function fileParts(size: number, partSize: number, parts: number): FilePart[] {
  if (!Number.isInteger(parts) || parts < 1 || !(partSize > 0) || !(size > 0)) return [];
  const ranges: FilePart[] = [];
  for (let n = 1; n <= parts; n++) {
    const start = (n - 1) * partSize;
    if (start >= size) break;
    ranges.push({ part_number: n, start, end: Math.min(size, n * partSize) });
  }
  return ranges;
}

/** Where the browser sends a film, as `POST …/chat/film-uploads` answers. */
export interface FilmUploadTarget {
  upload_id: string;
  part_size: number;
  parts: number;
  /** Contains `{n}` for the part number. */
  part_url: string;
  complete_url: string;
}

export interface FilmUploadOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Whole percent of the parts sent, 0 to 100. */
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

export const FILM_PART_ATTEMPTS = 4;
const PART_RETRY_DELAYS_MS = [500, 1500, 4000];

const aborted = (signal?: AbortSignal) => Boolean(signal?.aborted);

/**
 * Send a film straight to the app that keeps it: each part in turn, then the
 * list of parts. The addresses are another origin and carry their own
 * authority, so no cookies are sent. A part is tried up to four times.
 */
export async function uploadFilmParts(file: Blob, target: FilmUploadTarget, options: FilmUploadOptions = {}): Promise<{ upload_id: string; size: number }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const ranges = fileParts(file.size, target.part_size, target.parts);
  if (ranges.length === 0 || ranges[ranges.length - 1].end !== file.size) throw new Error('The film could not be split for upload.');
  const sent: { part_number: number; etag: string }[] = [];
  options.onProgress?.(0);

  for (const range of ranges) {
    let done: { part_number: number; etag: string } | null = null;
    for (let attempt = 1; !done; attempt++) {
      if (aborted(options.signal)) throw new Error('Upload cancelled.');
      try {
        const response = await fetchImpl(target.part_url.replace('{n}', String(range.part_number)), {
          method: 'PUT',
          body: file.slice(range.start, range.end),
          credentials: 'omit',
          signal: options.signal,
        });
        if (!response.ok) throw new Error(`Upload failed (${response.status}).`);
        const body = await response.json() as { part_number?: unknown; etag?: unknown } | null;
        if (!body || typeof body.etag !== 'string' || !body.etag) throw new Error('Upload failed.');
        done = { part_number: typeof body.part_number === 'number' ? body.part_number : range.part_number, etag: body.etag };
      } catch (error) {
        if (aborted(options.signal)) throw new Error('Upload cancelled.');
        if (attempt >= FILM_PART_ATTEMPTS) throw error instanceof Error ? error : new Error('Upload failed.');
        await sleep(PART_RETRY_DELAYS_MS[attempt - 1] ?? PART_RETRY_DELAYS_MS[PART_RETRY_DELAYS_MS.length - 1]);
      }
    }
    sent.push(done);
    options.onProgress?.(Math.floor((sent.length / ranges.length) * 100));
  }

  const complete = await fetchImpl(target.complete_url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ parts: sent }),
    credentials: 'omit',
    signal: options.signal,
  });
  if (!complete.ok) throw new Error(`Upload could not be completed (${complete.status}).`);
  const result = await complete.json().catch(() => null) as { upload_id?: unknown; size?: unknown } | null;
  return {
    upload_id: typeof result?.upload_id === 'string' && result.upload_id ? result.upload_id : target.upload_id,
    size: typeof result?.size === 'number' ? result.size : file.size,
  };
}

/**
 * Run `task` with never more than one run in flight. A call during a run
 * asks for exactly one more run after it, however many calls arrive.
 */
export function coalesce(task: () => Promise<void>): () => void {
  let running = false;
  let again = false;
  const run = (): void => {
    if (running) { again = true; return; }
    running = true;
    void task().catch(() => undefined).finally(() => {
      running = false;
      if (again) { again = false; run(); }
    });
  };
  return run;
}
