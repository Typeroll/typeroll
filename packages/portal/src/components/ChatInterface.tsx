import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Paperclip, X, Image as ImageIcon, Film } from 'lucide-react';
import { chatActionEditLink } from '../lib/chat-action-links';
import { finalizeUpload } from '../lib/media/client-upload';
import { confirmInPage, dangerConfirmation } from '../lib/confirm-dialog';
import { CHAT_MAX_ATTACHMENTS } from '../lib/chat/types';
import { pageSuggestions, siteSuggestions } from '../lib/chat/suggestions';
import { chatTranslator, editLinkLabel, toolLabel, type ChatLabels, type ChatTranslator } from '../i18n/chat';
import type { ChatAttachmentRef, ChatConversationSummary, ChatMediaItem, ChatSnapshot } from '../lib/chat/types';
import {
  CHAT_FILM_MAX_BYTES, CHAT_FILM_TYPES, answerParts, coalesce, httpUrl, initialConversation, isChatFilmType, isFilmAttachment,
  newMessageId, newMessagesChangingPage, reconcileMessages, uploadFilmParts,
  type FilmUploadTarget, type OptimisticMessage, type ThreadMessage,
} from '../lib/chat/client';

interface PageSummary {
  id: string;
  title: string;
  slug: string;
  status: string;
}

/**
 * Render plain text with auto-linked URLs. Markdown links `[label](url)` and
 * bare http(s)://… both work. Output is React fragments — no innerHTML, so
 * label text from the model can never end up being treated as markup.
 */
function renderBubbleContent(text: string): React.ReactNode {
  if (!text) return null;
  // Match markdown links first, then plain URLs. The two alternations don't
  // overlap (the URL alt requires a leading boundary), so split on either.
  const pattern = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(?<![[(])(https?:\/\/[^\s)]+)/g;
  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  /** Plain text, with what a model marks as **bold** shown bold. */
  const plain = (part: string) => {
    part.split(/\*\*([^*\n]+)\*\*/g).forEach((piece, index) => {
      if (piece) nodes.push(index % 2 ? <strong key={`b-${key++}`}>{piece}</strong> : piece);
    });
  };
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) plain(text.slice(lastIndex, match.index));
    const href = match[2] ?? match[3];
    const label = match[1] ?? match[3]!;
    nodes.push(
      <a key={`l-${key++}`} href={href} target="_blank" rel="noopener noreferrer">
        {label}
      </a>,
    );
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) plain(text.slice(lastIndex));
  return nodes;
}

/**
 * An answer of the assistant: its text, and the tables it wrote as Markdown shown as tables. Every cell goes
 * through the same text rendering, so a table can hold links and bold but never markup.
 */
export function AnswerText({ text }: { text: string }) {
  return (
    <>
      {answerParts(text).map((part, index) => part.kind === 'text' ? (
        <div key={index} style={{ whiteSpace: 'pre-wrap' }}>{renderBubbleContent(part.text)}</div>
      ) : (
        <div key={index} className="chat__table-wrap">
          <table className="chat__table">
            <thead><tr>{part.header.map((cell, column) => <th key={column} scope="col">{renderBubbleContent(cell)}</th>)}</tr></thead>
            <tbody>
              {part.rows.map((row, line) => <tr key={line}>{row.map((cell, column) => <td key={column}>{renderBubbleContent(cell)}</td>)}</tr>)}
            </tbody>
          </table>
        </div>
      ))}
    </>
  );
}

/** The size above which the assistant is not shown a file itself (MAX_VIEWED_IMAGE_BYTES on the server). */
const SHOWN_AS_IS_BYTES = 3_500_000;

/** A small JPEG copy of a large picture, as base64, for the assistant to look at. Null when the browser cannot draw the file. */
async function smallCopy(file: File): Promise<string | null> {
  if (file.size <= SHOWN_AS_IS_BYTES || !/^image\/(png|jpeg|webp|avif)$/.test(file.type)) return null;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    for (const quality of [0.8, 0.6, 0.4]) {
      const encoded = canvas.toDataURL('image/jpeg', quality).replace(/^data:image\/jpeg;base64,/, '');
      // MAX_PREVIEW_CHARS on the server.
      if (encoded.length <= 400_000) return encoded;
    }
  } catch { /* the picture is still uploaded; the assistant is told it has not seen it */ }
  return null;
}

interface PendingAttachment {
  id: string;
  file: File;
  kind: 'image' | 'film';
  /** Object URL of an image; a film has none. */
  preview?: string;
  status: 'uploading' | 'ready' | 'error';
  /** Share of a film sent so far. */
  percent?: number;
  cdn_url?: string;
  upload_id?: string;
  error?: string;
}

interface ActivePage {
  id: string;
  title: string;
  slug: string;
}

interface Props {
  siteId: string;
  pages: PageSummary[];
  /** When set, the chat is scoped to a single page (e.g. inside the page editor).
   *  The server pins "this page" to it so edits go there without re-asking. */
  activePage?: ActivePage;
  /** Fired when an assistant turn returns at least one action targeting the
   *  active page. The host (e.g. HtmlPageEditor) can use this to reload the
   *  page so the user's local draft doesn't overwrite the AI's edits. */
  onActivePageMutated?: () => void;
  /** The chat's own words in the person's interface language (chatLabels() in i18n); English when left out. */
  labels?: ChatLabels;
}

const ACCEPTED_MIME = /^image\/(png|jpe?g|gif|webp|avif|svg\+xml)$/;

class ChatApiError extends Error {
  constructor(message: string, public status: number, public code?: string) { super(message); }
}

/** Same-origin call of the chat API; a refusal throws its `error` text, which the API gives in the person's language. */
async function chatApi<T>(url: string, method: 'GET' | 'POST' | 'DELETE' = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(url, method === 'GET' ? undefined : {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  const data = await res.json().catch(() => null) as ({ error?: string; code?: string } & T) | null;
  if (!res.ok || !data) throw new ChatApiError(data?.error ?? '', res.status, data?.code);
  return data;
}

export default function ChatInterface({ siteId, pages, activePage, onActivePageMutated, labels }: Props) {
  const t = useMemo(() => chatTranslator(labels), [labels]);
  /** What the API said, else the chat's own words: a browser's own error text is in no particular language. */
  const errorText = useCallback((error: unknown): string => (
    error instanceof ChatApiError ? error.message || t('chat.failed.request') : t('chat.failed.generic')
  ), [t]);
  const untitled = t('chat.conversation.new');
  const welcome = activePage ? t('chat.welcome.page', { title: activePage.title }) : t('chat.welcome.site', { count: pages.length });
  const suggestions = useMemo(() => activePage ? pageSuggestions(t) : siteSuggestions(pages, t), [activePage, pages, t]);
  const base = `/api/sites/${encodeURIComponent(siteId)}/chat`;
  const activePageId = activePage?.id;

  const [conversations, setConversations] = useState<ChatConversationSummary[]>([]);
  const [filmAllowed, setFilmAllowed] = useState(false);
  const [listLoaded, setListLoaded] = useState(false);
  const [conversationId, setConversationId] = useState<string | null>(null);
  /** The snapshot last read, with the conversation it belongs to. */
  const [loaded, setLoaded] = useState<{ conversationId: string; snapshot: ChatSnapshot } | null>(null);
  const [optimistic, setOptimistic] = useState<OptimisticMessage[]>([]);
  const [notice, setNotice] = useState('');
  /** Why the open conversation could not be read; cleared by the next read that works. */
  const [loadError, setLoadError] = useState('');
  const [input, setInput] = useState('');
  const [pending, setPending] = useState<PendingAttachment[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [stopping, setStopping] = useState(false);

  const threadRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const conversationRef = useRef<string | null>(null);
  const refreshRef = useRef<() => void>(() => undefined);
  const uploadsRef = useRef(new Map<string, AbortController>());
  const pendingRef = useRef<PendingAttachment[]>([]);
  /** Messages already accounted for, so a page change is reported once. */
  const seenRef = useRef<{ conversationId: string; ids: Set<string> } | null>(null);
  const statusRef = useRef<{ conversationId: string; status: ChatSnapshot['status'] } | null>(null);
  const mutatedRef = useRef(onActivePageMutated);
  mutatedRef.current = onActivePageMutated;
  pendingRef.current = pending;

  const snapshot = loaded && loaded.conversationId === conversationId ? loaded.snapshot : null;
  const { messages, remaining } = useMemo(() => reconcileMessages(snapshot?.messages ?? [], optimistic), [snapshot, optimistic]);
  const working = snapshot?.status === 'working';
  const sending = remaining.some((message) => message.state === 'sending');
  const awaiting = remaining.some((message) => message.state === 'sent');
  const busy = working || sending || awaiting;
  const listening = Boolean(conversationId) && (working || awaiting);
  const shownNotice = notice || loadError;
  const loadingThread = !listLoaded || (Boolean(conversationId) && !snapshot && !shownNotice);

  const openConversation = useCallback((id: string | null) => {
    conversationRef.current = id;
    setConversationId(id);
    setOptimistic([]);
    setNotice('');
    setLoadError('');
  }, []);

  const loadConversations = useCallback(async () => {
    const data = await chatApi<{ conversations: ChatConversationSummary[]; film: boolean }>(`${base}/conversations`);
    setConversations(Array.isArray(data.conversations) ? data.conversations : []);
    setFilmAllowed(data.film === true);
    return data;
  }, [base]);

  // On mount: the person's conversations, and the one to continue.
  useEffect(() => {
    let closed = false;
    loadConversations()
      .then((data) => {
        if (closed || conversationRef.current) return;
        const first = initialConversation(data.conversations ?? [], activePageId);
        if (first) openConversation(first.id);
      })
      .catch((error) => { if (!closed) setNotice(errorText(error)); })
      .finally(() => { if (!closed) setListLoaded(true); });
    return () => { closed = true; };
    // The page of an open editor does not change: the list is read once.
  }, [loadConversations]);

  // The open conversation is read from its snapshot. Reads are coalesced:
  // one in flight, and one more when something asked meanwhile.
  useEffect(() => {
    if (!conversationId) { refreshRef.current = () => undefined; return; }
    let closed = false;
    const refresh = coalesce(async () => {
      try {
        const data = await chatApi<{ snapshot: ChatSnapshot }>(`${base}/conversations/${encodeURIComponent(conversationId)}`);
        if (closed) return;
        setLoaded((previous) => (
          previous && previous.conversationId === conversationId && previous.snapshot.revision > data.snapshot.revision
            ? previous
            : { conversationId, snapshot: data.snapshot }
        ));
        setLoadError('');
      } catch (error) {
        if (!closed) setLoadError(errorText(error));
      }
    });
    refreshRef.current = refresh;
    refresh();
    return () => { closed = true; refreshRef.current = () => undefined; };
  }, [base, conversationId]);

  // While the assistant works, the event stream announces every change and
  // the snapshot is read again. EventSource reconnects by itself.
  useEffect(() => {
    if (!conversationId || !listening || typeof EventSource === 'undefined') return;
    const source = new EventSource(`${base}/conversations/${encodeURIComponent(conversationId)}/events`);
    const onChange = () => refreshRef.current();
    source.addEventListener('change', onChange);
    source.addEventListener('open', onChange);
    return () => {
      source.removeEventListener('change', onChange);
      source.removeEventListener('open', onChange);
      source.close();
    };
  }, [base, conversationId, listening]);

  // Local messages the snapshot now has are dropped.
  useEffect(() => {
    if (remaining.length !== optimistic.length) setOptimistic(remaining);
  }, [remaining, optimistic.length]);

  // After a run ends: read the final state once more, refresh the titles,
  // and tell the host when the answer changed its page.
  useEffect(() => {
    if (!snapshot || !conversationId) return;
    const previous = statusRef.current;
    statusRef.current = { conversationId, status: snapshot.status };
    if (previous?.conversationId === conversationId && previous.status === 'working' && snapshot.status === 'idle') {
      refreshRef.current();
      void loadConversations().catch(() => undefined);
    }

    const seen = seenRef.current;
    if (!seen || seen.conversationId !== conversationId) {
      seenRef.current = { conversationId, ids: new Set(snapshot.messages.map((message) => message.id)) };
      return;
    }
    const changed = activePageId ? newMessagesChangingPage(snapshot.messages, seen.ids, activePageId) : [];
    for (const message of snapshot.messages) seen.ids.add(message.id);
    if (changed.length > 0) mutatedRef.current?.();
  }, [snapshot, conversationId, activePageId, loadConversations]);

  useEffect(() => {
    threadRef.current?.scrollTo({ top: threadRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, snapshot?.live?.text, busy]);

  // Leaving the chat ends uploads in progress and frees the previews.
  useEffect(() => {
    const uploads = uploadsRef.current;
    return () => {
      for (const controller of uploads.values()) controller.abort();
      uploads.clear();
      for (const item of pendingRef.current) if (item.preview) URL.revokeObjectURL(item.preview);
    };
  }, []);

  /** Small copies of large pictures, by address, sent with the message that attaches them. */
  const smallCopies = useRef(new Map<string, string>());

  const uploadsPending = pending.some((p) => p.status === 'uploading');
  const readyAttachments = pending.filter((p) => p.status === 'ready' && (p.kind === 'film' ? !!p.upload_id : !!p.cdn_url));

  const patchPending = (id: string, patch: Partial<PendingAttachment>) =>
    setPending((p) => p.map((it) => (it.id === id ? { ...it, ...patch } : it)));

  async function uploadOne(file: File) {
    const id = `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const preview = URL.createObjectURL(file);
    setPending((p) => [...p, { id, file, kind: 'image', preview, status: 'uploading' }]);
    // What the server said about the file; anything else reads as a failed upload.
    let reason = '';

    try {
      const presign = await fetch(`/api/sites/${siteId}/media/upload-url`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: file.name,
          contentType: file.type,
          size: file.size,
        }),
      });
      const presignData = await presign.json();
      if (!presign.ok) {
        reason = typeof presignData?.error === 'string' ? presignData.error : '';
        throw new Error('upload_url');
      }

      const put = await fetch(presignData.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': file.type },
        body: file,
      });
      if (!put.ok) throw new Error(`R2 upload failed (${put.status})`);

      // Finalize verifies the file (and sanitizes SVG). A refused file is
      // removed again and the attachment shows the reason.
      try { await finalizeUpload(siteId, presignData); } catch (e) { reason = e instanceof Error ? e.message : ''; throw e; }

      const small = await smallCopy(file);
      if (small) smallCopies.current.set(presignData.cdnUrl, small);
      patchPending(id, { status: 'ready', cdn_url: presignData.cdnUrl });
    } catch {
      patchPending(id, { status: 'error', error: reason || t('chat.attach.upload_failed') });
    }
  }

  /** A film goes straight to the app that keeps it, in parts. */
  async function uploadFilm(file: File) {
    const id = `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const controller = new AbortController();
    uploadsRef.current.set(id, controller);
    setPending((p) => [...p, { id, file, kind: 'film', status: 'uploading', percent: 0 }]);

    try {
      const started = await chatApi<{ upload: FilmUploadTarget }>(`${base}/film-uploads`, 'POST', {
        filename: file.name,
        content_type: file.type,
        size: file.size,
      });
      const result = await uploadFilmParts(file, started.upload, {
        signal: controller.signal,
        onProgress: (percent) => patchPending(id, { percent }),
      });
      patchPending(id, { status: 'ready', percent: 100, upload_id: result.upload_id });
    } catch (e) {
      patchPending(id, { status: 'error', error: e instanceof ChatApiError && e.message ? e.message : t('chat.attach.upload_failed') });
    } finally {
      uploadsRef.current.delete(id);
    }
  }

  function addFiles(files: FileList | File[]) {
    let room = CHAT_MAX_ATTACHMENTS - pendingRef.current.length;
    let refused = '';
    for (const file of Array.from(files)) {
      const film = filmAllowed && isChatFilmType(file.type);
      if (!film && !ACCEPTED_MIME.test(file.type)) continue;
      if (room <= 0) { refused = t('chat.attach.limit', { max: CHAT_MAX_ATTACHMENTS }); break; }
      if (film && file.size > CHAT_FILM_MAX_BYTES) { refused = t('chat.attach.film_too_large'); continue; }
      room--;
      void (film ? uploadFilm(file) : uploadOne(file));
    }
    if (refused) setNotice(refused);
  }

  function removePending(id: string) {
    uploadsRef.current.get(id)?.abort();
    uploadsRef.current.delete(id);
    setPending((p) => {
      const it = p.find((x) => x.id === id);
      if (it?.preview) URL.revokeObjectURL(it.preview);
      return p.filter((x) => x.id !== id);
    });
  }

  function onPaste(e: React.ClipboardEvent<HTMLInputElement>) {
    const files: File[] = [];
    for (const item of Array.from(e.clipboardData.items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      addFiles(files);
    }
  }

  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files);
  }

  const markOptimistic = (id: string, patch: Partial<OptimisticMessage>) =>
    setOptimistic((list) => list.map((message) => (message.id === id ? { ...message, ...patch } : message)));

  /** Send a message, creating the conversation first when there is none. A retry sends the same id. */
  async function deliver(message: OptimisticMessage) {
    markOptimistic(message.id, { state: 'sending', error: undefined });
    try {
      let target = conversationRef.current;
      if (!target) {
        const created = await chatApi<{ conversation: ChatConversationSummary }>(
          `${base}/conversations`, 'POST', activePageId ? { page_id: activePageId } : {},
        );
        target = created.conversation.id;
        // Nothing of a new conversation is history: its first answer may change the page.
        seenRef.current = { conversationId: target, ids: new Set() };
        setConversations((list) => [created.conversation, ...list.filter((item) => item.id !== created.conversation.id)]);
        conversationRef.current = target;
        setConversationId(target);
      }
      await chatApi(`${base}/conversations/${encodeURIComponent(target)}/messages`, 'POST', {
        id: message.id,
        text: message.text,
        attachments: message.attachments?.length
          ? message.attachments.map((item) => (smallCopies.current.has(item.cdn_url) ? { ...item, preview: smallCopies.current.get(item.cdn_url) } : item))
          : undefined,
        active_page_id: activePageId,
        // The assistant describes where things are done in the client the person is in.
        client: 'portal',
      });
      markOptimistic(message.id, { state: 'sent' });
      refreshRef.current();
    } catch (e) {
      markOptimistic(message.id, { state: 'failed', error: errorText(e) });
    }
  }

  function send(text: string) {
    const trimmed = text.trim();
    if ((!trimmed && readyAttachments.length === 0) || busy || uploadsPending) return;

    const attachments: ChatAttachmentRef[] = readyAttachments.map((a) => (
      a.kind === 'film'
        ? { cdn_url: '', upload_id: a.upload_id, filename: a.file.name, mime_type: a.file.type }
        : { cdn_url: a.cdn_url ?? '', filename: a.file.name, mime_type: a.file.type }
    ));
    const message: OptimisticMessage = {
      id: newMessageId(),
      text: trimmed,
      attachments: attachments.length > 0 ? attachments : undefined,
      state: 'sending',
      created_at: new Date().toISOString(),
    };
    setOptimistic((list) => [...list, message]);
    setInput('');
    setNotice('');

    // Clear the attachment strip immediately; thumbnails in the thread load
    // from cdn_url.
    pending.forEach((p) => { if (p.preview) URL.revokeObjectURL(p.preview); });
    setPending([]);
    void deliver(message);
  }

  /** The person chooses a picture the assistant showed: said to the assistant as a message with the picture. */
  function choose(item: ChatMediaItem) {
    if (busy || uploadsPending) return;
    const message: OptimisticMessage = {
      id: newMessageId(),
      text: item.filename ? t('chat.media.chosen_named', { name: item.filename }) : t('chat.media.chosen'),
      attachments: [{ cdn_url: item.url, ...(item.filename ? { filename: item.filename } : {}), ...(item.mime_type ? { mime_type: item.mime_type } : {}) }],
      state: 'sending',
      created_at: new Date().toISOString(),
    };
    setOptimistic((list) => [...list, message]);
    setNotice('');
    void deliver(message);
  }

  async function stop() {
    const target = conversationRef.current;
    if (!target || stopping) return;
    setStopping(true);
    try {
      await chatApi(`${base}/conversations/${encodeURIComponent(target)}/stop`, 'POST');
      refreshRef.current();
    } catch (e) {
      setNotice(errorText(e));
    } finally {
      setStopping(false);
    }
  }

  async function deleteConversation(control: HTMLElement) {
    const target = conversationRef.current;
    if (!target) return;
    const confirmed = await confirmInPage(
      { ...dangerConfirmation(t('chat.conversation.delete_title'), t('chat.conversation.delete_body'), t('chat.conversation.delete')), cancelLabel: t('chat.cancel') },
      control,
    );
    if (!confirmed) return;
    try {
      await chatApi(`${base}/conversations/${encodeURIComponent(target)}`, 'DELETE');
      setConversations((list) => list.filter((item) => item.id !== target));
      if (conversationRef.current === target) openConversation(null);
    } catch (e) {
      setNotice(errorText(e));
    }
  }

  const liveText = working ? snapshot?.live?.text ?? '' : '';
  const runningTools = working ? (snapshot?.live?.tool_calls ?? []).filter((call) => call.running) : [];
  const activity = runningTools.map((call) => toolLabel(t, call.name)).join(', ');
  const empty = messages.length === 0;
  const listed = conversationId ? conversations.some((item) => item.id === conversationId) : true;
  const fileAccept = filmAllowed ? `image/*,${CHAT_FILM_TYPES.join(',')}` : 'image/*';
  const attachLabel = t(filmAllowed ? 'chat.attach.image_or_film' : 'chat.attach.image');

  return (
    <div
      className={`chat ${dragOver ? 'chat--dragover' : ''}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types?.includes('Files')) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        // Only flip off when leaving the chat container, not when crossing children
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={onDrop}
    >
      <div className="chat__bar">
        <select
          className="chat__select"
          aria-label={t('chat.conversation.label')}
          value={conversationId ?? ''}
          disabled={sending || !listLoaded}
          onChange={(e) => openConversation(e.target.value || null)}
        >
          {!conversationId && <option value="">{untitled}</option>}
          {conversationId && !listed && <option value={conversationId}>{untitled}</option>}
          {conversations.map((item) => (
            <option key={item.id} value={item.id}>{item.title || untitled}</option>
          ))}
        </select>
        <button
          type="button"
          className="btn btn--secondary btn--sm"
          disabled={!conversationId || sending}
          onClick={() => { openConversation(null); inputRef.current?.focus(); }}
        >
          {untitled}
        </button>
        {conversationId && (
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            disabled={sending}
            onClick={(e) => void deleteConversation(e.currentTarget)}
          >
            {t('chat.conversation.delete')}
          </button>
        )}
      </div>

      <div className="chat__thread" ref={threadRef}>
        {empty && !loadingThread && (
          <div className="chat__msg chat__msg--assistant">
            <div className="chat__bubble">
              <div style={{ whiteSpace: 'pre-wrap' }}>{welcome}</div>
            </div>
          </div>
        )}
        {empty && loadingThread && <p className="muted text-sm">{t('chat.loading')}</p>}
        {messages.map((msg) => (
          <Message key={msg.id} msg={msg} siteId={siteId} t={t} onRetry={(id) => {
            const failed = optimistic.find((message) => message.id === id);
            if (failed && !busy) void deliver(failed);
          }} retryDisabled={busy} onChoose={busy || uploadsPending ? undefined : choose} />
        ))}
        <div className="chat__live" aria-live="polite">
          {busy && (
            <div className="chat__msg chat__msg--assistant">
              <div className="chat__bubble">
                {liveText && <AnswerText text={liveText} />}
                {activity
                  ? <div className="chat__activity">{activity}…</div>
                  : !liveText && (
                    <div className="chat__typing" role="img" aria-label={t('chat.working')}>
                      <span></span><span></span><span></span>
                    </div>
                  )}
              </div>
            </div>
          )}
        </div>
        {shownNotice && (
          <div className="chat__msg chat__msg--assistant chat__msg--error" role="alert">
            <div className="chat__bubble">{shownNotice}</div>
          </div>
        )}
      </div>

      {empty && !loadingThread && !busy && (
        <div className="chat__suggestions">
          {suggestions.map((s) => (
            <button key={s} type="button" onClick={() => send(s)} className="chat__suggestion">{s}</button>
          ))}
        </div>
      )}

      {pending.length > 0 && (
        <div className="chat__atts">
          {pending.map((p) => (
            <div key={p.id} className={`chat__att chat__att--${p.kind} chat__att--${p.status}`}>
              {p.kind === 'film' ? (
                <div className="chat__att-film">
                  <Film size={14} aria-hidden="true" />
                  <span className="chat__att-name">{p.file.name}</span>
                  <span className="chat__att-state">
                    {p.status === 'uploading' ? `${p.percent ?? 0}%` : p.status === 'error' ? (p.error ?? t('chat.attach.error')) : t('chat.attach.ready')}
                  </span>
                </div>
              ) : (
                <>
                  <img src={p.preview} alt={p.file.name} />
                  {p.status === 'uploading' && <div className="chat__att-overlay">{t('chat.uploading')}</div>}
                  {p.status === 'error' && <div className="chat__att-overlay chat__att-overlay--err">{p.error ?? t('chat.attach.error')}</div>}
                </>
              )}
              <button type="button" className="chat__att-x" onClick={() => removePending(p.id)} aria-label={t('chat.attach.remove', { name: p.file.name })}>
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      )}

      <form
        className="chat__input-row"
        onSubmit={(e) => {
          e.preventDefault();
          send(input);
        }}
      >
        <button
          type="button"
          className="chat__attach-btn"
          onClick={() => fileInputRef.current?.click()}
          title={attachLabel}
          aria-label={attachLabel}
        >
          <Paperclip size={16} />
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept={fileAccept}
          multiple
          style={{ display: 'none' }}
          onChange={(e) => {
            if (e.target.files) addFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onPaste={onPaste}
          placeholder={t(pending.length > 0 ? 'chat.input.placeholder_attachment' : 'chat.input.placeholder')}
          aria-label={t('chat.input.label')}
          className="chat__input"
          autoFocus
        />
        {working && (
          <button type="button" className="btn btn--secondary" onClick={() => void stop()} disabled={stopping}>
            {t('chat.stop')}
          </button>
        )}
        <button
          type="submit"
          className="btn"
          disabled={busy || uploadsPending || (!input.trim() && readyAttachments.length === 0)}
        >
          {t(uploadsPending ? 'chat.uploading' : 'chat.send')}
        </button>
      </form>

      {dragOver && (
        <div className="chat__drop">
          <ImageIcon size={36} />
          <div>{t(filmAllowed ? 'chat.attach.drop_image_or_film' : 'chat.attach.drop_image')}</div>
        </div>
      )}

      {/* As markup: a text child would be escaped on the server, where a style element reads no entities. */}
      <style dangerouslySetInnerHTML={{ __html: styles }} />
    </div>
  );
}

/** Pictures of an answer: thumbnails that open at full size. */
function MediaGrid({ items, siteId, t, onChoose }: { items: ChatMediaItem[]; siteId: string; t: ChatTranslator; onChoose?: (item: ChatMediaItem) => void }) {
  const [open, setOpen] = useState<ChatMediaItem | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
  }, [open]);
  const name = (item: ChatMediaItem) => item.alt_text || item.filename || t('chat.media.picture');
  const isImage = (item: ChatMediaItem) => !item.mime_type || item.mime_type.startsWith('image/');
  return (
    <>
      <ul className="chat__media">
        {items.map((item) => (
          <li key={item.id}>
            {isImage(item) ? (
              <button type="button" className="chat__media-item" onClick={() => setOpen(item)} aria-label={t('chat.media.enlarge', { name: name(item) })}>
                <img
                  src={`/api/sites/${encodeURIComponent(siteId)}/media/${encodeURIComponent(item.id)}/content?variant=w320.webp`}
                  alt={item.alt_text ?? ''}
                  loading="lazy"
                  onError={(event) => {
                    // No prepared small version yet: the file itself.
                    const img = event.currentTarget;
                    if (img.dataset.full) return;
                    img.dataset.full = '1';
                    img.src = item.url;
                  }}
                />
                {item.proposed && <span className="chat__media-badge">{t('chat.media.proposal')}</span>}
              </button>
            ) : (
              <a className="chat__media-file" href={item.url} target="_blank" rel="noopener">{item.filename || t('chat.media.file')}</a>
            )}
            <span className="chat__media-name" title={item.filename}>{item.filename || item.alt_text || ''}</span>
          </li>
        ))}
      </ul>
      {open && (
        <dialog
          ref={dialog}
          className="chat__lightbox"
          aria-label={name(open)}
          onClose={() => setOpen(null)}
          onClick={(event) => { if (event.target === event.currentTarget) dialog.current?.close(); }}
        >
          <img src={open.url} alt={open.alt_text ?? ''} />
          <div className="chat__lightbox-bar">
            <span>
              {open.filename}
              {open.width && open.height ? ` · ${open.width} × ${open.height}` : ''}
              {open.proposed ? ` · ${t('chat.media.proposal_note')}` : ''}
            </span>
            <span className="chat__lightbox-buttons">
              <button type="button" className="btn btn--secondary btn--sm" onClick={() => dialog.current?.close()}>{t('chat.media.close')}</button>
              <button
                type="button"
                className="btn btn--primary btn--sm"
                disabled={!onChoose}
                title={onChoose ? undefined : t('chat.media.choose_wait')}
                onClick={() => { const chosen = open; dialog.current?.close(); onChoose?.(chosen); }}
              >
                {t('chat.media.choose')}
              </button>
            </span>
          </div>
          {open.alt_text && <p className="chat__lightbox-alt">{open.alt_text}</p>}
        </dialog>
      )}
    </>
  );
}

export function Message({ msg, siteId, t, onRetry, retryDisabled, onChoose }: {
  msg: ThreadMessage;
  siteId: string;
  t: ChatTranslator;
  /** Absent while the assistant works or a file uploads. */
  onChoose?: (item: ChatMediaItem) => void;
  onRetry: (id: string) => void;
  retryDisabled: boolean;
}) {
  const steps = msg.tool_calls ?? [];
  const state = msg.error ? 'chat__msg--error' : msg.local === 'sending' ? 'chat__msg--sending' : '';
  return (
    <div className={`chat__msg chat__msg--${msg.role} ${state}`}>
      <div className="chat__stack">
        <div className="chat__bubble">
          {msg.after_review && (msg.review_remarks?.length ? (
            <details className="chat__review">
              <summary className="chat__label">{t('chat.review.label')}</summary>
              <ul>{msg.review_remarks.map((remark, i) => <li key={i}>{remark}</li>)}</ul>
            </details>
          ) : <div className="chat__label">{t('chat.review.label')}</div>)}
          {msg.attachments && msg.attachments.length > 0 && (
            <div className="chat__bubble-atts">
              {msg.attachments.map((a, i) => (
                isFilmAttachment(a) ? (
                  <span key={i} className="chat__bubble-film">
                    <Film size={14} aria-hidden="true" />
                    {a.filename || t('chat.attach.film')}
                  </span>
                ) : (
                  <a key={i} href={a.cdn_url} target="_blank" rel="noopener" className="chat__bubble-att">
                    <img src={a.cdn_url} alt={a.filename ?? ''} />
                  </a>
                )
              ))}
            </div>
          )}
          {msg.text && (msg.role === 'assistant'
            ? <AnswerText text={msg.text} />
            : <div style={{ whiteSpace: 'pre-wrap' }}>{renderBubbleContent(msg.text)}</div>)}
          {msg.media && msg.media.length > 0 && <MediaGrid items={msg.media} siteId={siteId} t={t} onChoose={onChoose} />}
          {msg.error && <div>{msg.error}</div>}
          {steps.length > 0 && (
            <details className="chat__steps">
              <summary>{t('chat.steps', { count: steps.length })}</summary>
              <ul>
                {steps.map((step, i) => (
                  <li key={i} className={step.ok || step.running ? '' : 'chat__step--failed'}>
                    <span>{toolLabel(t, step.name)}</span>
                    {/* The reason a call failed is the tool's own text for the assistant: the row says only that it failed. */}
                    <span className="chat__step-state">{t(step.running ? 'chat.step.running' : step.ok ? 'chat.step.ok' : 'chat.step.failed')}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {msg.actions && msg.actions.length > 0 && (
            <div className="chat__actions">
              {msg.actions.map((a, i) => {
                // A change in a branch is not on the page this link would open, which is the main version's.
                const edit = a.version ? null : chatActionEditLink(a, siteId);
                const preview = httpUrl(a.preview_url);
                // By the tool's name; a tool the chat has no words for keeps the server's text.
                const description = toolLabel(t, a.type, a.description);
                return (
                  <div key={i} className="chat__action">
                    <span className="chat__action-icon" aria-hidden="true">✓</span>
                    <span className="chat__action-desc">{a.version ? t('chat.action.in_branch', { description, name: a.version }) : description}</span>
                    {(preview || edit) && (
                      <span className="chat__action-links">
                        {preview && (
                          <a
                            href={preview}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="chat__action-link"
                          >
                            {t('chat.action.preview')} ↗
                          </a>
                        )}
                        {edit && (
                          <a
                            href={edit.href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="chat__action-link"
                          >
                            {editLinkLabel(t, a.item?.type ?? (a.href ? undefined : 'page'), edit.link_label)} ↗
                          </a>
                        )}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
        {msg.local === 'failed' && (
          <div className="chat__failed" role="alert">
            <span>{msg.send_error ?? t('chat.not_sent')}</span>
            <button type="button" className="btn btn--secondary btn--sm" disabled={retryDisabled} onClick={() => onRetry(msg.id)}>
              {t('chat.retry')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

const styles = `
.chat { display: flex; flex-direction: column; height: calc(100vh - 220px); max-width: 900px; position: relative; }
.chat__bar {
  display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem;
  padding-bottom: 0.5rem; border-bottom: 1px solid var(--color-border);
}
.chat__select {
  flex: 1; min-width: 10rem; max-width: 24rem; padding: 0.375rem 0.5rem;
  border: 1px solid var(--color-border); border-radius: var(--radius-md);
  background: var(--color-surface); font: inherit; font-size: 0.875rem;
}
.chat__thread {
  flex: 1; overflow-y: auto; padding: 1rem 0;
  display: flex; flex-direction: column; gap: 0.75rem;
}
.chat__msg { display: flex; }
.chat__msg--user { justify-content: flex-end; }
.chat__msg--assistant { justify-content: flex-start; }
.chat__bubble {
  max-width: 75%; padding: 0.75rem 1rem;
  border-radius: var(--radius-lg); line-height: 1.45;
  background: var(--color-surface); border: 1px solid var(--color-border);
}
.chat__msg--user .chat__bubble {
  background: var(--color-primary); color: white; border-color: transparent;
}
.chat__msg--sending .chat__bubble { opacity: 0.7; }
.chat__stack {
  display: flex; flex-direction: column; gap: 0.25rem;
  max-width: 75%; min-width: 0; align-items: flex-start;
}
.chat__msg--user .chat__stack { align-items: flex-end; }
.chat__stack > .chat__bubble { max-width: 100%; }
.editor__ai .chat__stack { max-width: 100%; }
.chat__failed {
  display: flex; align-items: center; gap: 0.5rem;
  font-size: 0.8125rem; color: var(--color-danger);
}
.chat__label {
  font-size: 0.75rem; color: var(--color-text-muted); margin-bottom: 0.25rem;
}
.chat__live:empty { margin-top: -0.75rem; }
.chat__activity { font-size: 0.8125rem; color: var(--color-text-muted); }
.chat__bubble > .chat__activity:not(:first-child) { margin-top: 0.5rem; }
.chat__steps { margin-top: 0.5rem; font-size: 0.8125rem; color: var(--color-text-muted); }
.chat__steps summary { cursor: pointer; }
.chat__steps ul { list-style: none; margin: 0.375rem 0 0; padding: 0; display: flex; flex-direction: column; gap: 0.125rem; }
.chat__steps li { display: flex; justify-content: space-between; gap: 1rem; }
.chat__step--failed .chat__step-state { color: var(--color-danger); }
.chat__review summary { cursor: pointer; }
.chat__review ul { margin: 0.25rem 0 0.5rem; padding-left: 1.1rem; color: var(--color-text-muted); font-size: 0.8125rem; }
.chat__table-wrap { max-width: 100%; overflow-x: auto; margin: 0.5rem 0; }
.chat__table { border-collapse: collapse; font-size: 0.875rem; }
.chat__table th, .chat__table td { padding: 0.3rem 0.6rem; border: 1px solid var(--color-border); text-align: left; vertical-align: top; }
.chat__table th { font-weight: 600; background: var(--color-bg); }
.chat__bubble-film {
  display: inline-flex; align-items: center; gap: 0.375rem;
  padding: 0.25rem 0.5rem; border-radius: var(--radius-sm);
  border: 1px solid currentColor; font-size: 0.8125rem; overflow-wrap: anywhere;
}
.chat__msg--error .chat__bubble {
  background: rgba(220,38,38,0.08);
  color: var(--color-danger);
  border-color: rgba(220,38,38,0.2);
}
.chat__bubble-atts {
  display: flex; flex-wrap: wrap; gap: 0.4rem;
  margin-bottom: 0.5rem;
}
.chat__bubble-att img {
  max-width: 140px; max-height: 140px;
  border-radius: var(--radius-sm); display: block;
}
.chat__media {
  list-style: none; margin: 0.6rem 0 0; padding: 0;
  display: grid; grid-template-columns: repeat(auto-fill, minmax(132px, 1fr)); gap: 0.5rem;
}
.chat__media li { min-width: 0; }
.chat__media-item {
  position: relative; display: block; width: 100%; aspect-ratio: 1; padding: 0;
  border: 1px solid var(--color-border); border-radius: var(--radius-sm);
  background: var(--color-surface-alt, transparent); overflow: hidden; cursor: zoom-in;
}
.chat__media-item:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
.chat__media-item img { width: 100%; height: 100%; object-fit: cover; display: block; }
.chat__media-badge {
  position: absolute; left: 0.3rem; top: 0.3rem; padding: 0.1rem 0.4rem;
  border-radius: 999px; background: rgba(0,0,0,0.72); color: #fff; font-size: 0.6875rem;
}
.chat__media-name {
  display: block; margin-top: 0.2rem; font-size: 0.6875rem; color: var(--color-text-muted);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.chat__media-file { font-size: 0.8125rem; overflow-wrap: anywhere; }
.chat__lightbox {
  max-width: min(96vw, 1400px); max-height: 96vh; padding: 0.75rem;
  border: 1px solid var(--color-border); border-radius: var(--radius-md, 8px);
  background: var(--color-surface, #fff); color: var(--color-text);
}
.chat__lightbox::backdrop { background: rgba(0,0,0,0.7); }
.chat__lightbox img { display: block; max-width: 100%; max-height: calc(96vh - 7rem); margin: 0 auto; object-fit: contain; }
.chat__lightbox-bar {
  display: flex; align-items: center; justify-content: space-between; gap: 0.75rem;
  margin-top: 0.6rem; font-size: 0.8125rem; overflow-wrap: anywhere;
}
.chat__lightbox-buttons { display: inline-flex; gap: 0.5rem; flex-shrink: 0; }
.chat__lightbox-alt { margin: 0.35rem 0 0; font-size: 0.8125rem; color: var(--color-text-muted); }
.chat__actions {
  margin-top: 0.75rem; padding-top: 0.75rem;
  border-top: 1px solid var(--color-border);
  display: flex; flex-direction: column; gap: 0.5rem;
}
.chat__action {
  display: flex; align-items: center; gap: 0.5rem;
  font-size: 0.875rem;
}
.chat__action-icon { color: var(--color-success); }
.chat__action-desc { flex: 1; min-width: 0; }
.chat__action-links { display: inline-flex; gap: 0.5rem; flex-shrink: 0; }
.chat__action-link { font-size: 0.75rem; white-space: nowrap; }
.chat__suggestions {
  display: flex; flex-wrap: wrap; gap: 0.5rem;
  padding: 0.75rem 0;
}
.chat__suggestion {
  padding: 0.375rem 0.75rem;
  border: 1px solid var(--color-border); background: var(--color-surface);
  border-radius: 999px; cursor: pointer; font-size: 0.875rem;
}
.chat__suggestion:hover { background: var(--color-bg); }
.chat__atts {
  display: flex; flex-wrap: wrap; gap: 0.5rem;
  padding: 0.5rem 0;
}
.chat__att {
  position: relative; width: 64px; height: 64px;
  border-radius: var(--radius-sm); overflow: hidden;
  border: 1px solid var(--color-border);
}
.chat__att img { width: 100%; height: 100%; object-fit: cover; display: block; }
.chat__att--uploading img { opacity: 0.5; }
.chat__att--error { border-color: var(--color-danger); }
.chat__att--film { width: auto; max-width: 16rem; height: 64px; background: var(--color-surface); }
.chat__att-film {
  height: 100%; display: flex; flex-direction: column; justify-content: center; gap: 0.125rem;
  padding: 0.375rem 1.75rem 0.375rem 0.625rem; font-size: 0.75rem;
}
.chat__att-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chat__att-state { color: var(--color-text-muted); }
.chat__att--error .chat__att-state { color: var(--color-danger); }
.chat__att-overlay {
  position: absolute; inset: 0;
  display: flex; align-items: center; justify-content: center;
  font-size: 0.65rem; color: white; text-align: center;
  background: rgba(0,0,0,0.45);
  padding: 0.25rem;
}
.chat__att-overlay--err { background: rgba(220,38,38,0.75); }
.chat__att-x {
  position: absolute; top: 2px; right: 2px;
  background: rgba(0,0,0,0.55); color: white;
  border: 0; border-radius: 999px;
  width: 18px; height: 18px;
  display: flex; align-items: center; justify-content: center;
  cursor: pointer; padding: 0;
}
.chat__input-row {
  display: flex; gap: 0.5rem;
  min-width: 0;
  padding: 0.75rem 0; border-top: 1px solid var(--color-border);
}
.chat__attach-btn {
  width: 40px;
  display: inline-flex; align-items: center; justify-content: center;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  color: var(--color-text-muted);
  cursor: pointer;
}
.chat__attach-btn:hover:not(:disabled) { color: var(--color-text); }
.chat__attach-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.chat__input {
  flex: 1; min-width: 0; padding: 0.625rem 0.875rem;
  border: 1px solid var(--color-border); border-radius: var(--radius-md);
  outline: none; background: var(--color-surface);
}
.chat__input:focus {
  border-color: var(--color-primary);
  box-shadow: 0 0 0 3px rgba(15,23,42,0.08);
}
.chat__typing { display: inline-flex; gap: 4px; padding: 0.25rem 0; }
.chat__typing span {
  width: 8px; height: 8px; border-radius: 50%; background: var(--color-text-muted);
  animation: chat-typing 1.2s infinite ease-in-out;
}
.chat__typing span:nth-child(2) { animation-delay: 0.2s; }
.chat__typing span:nth-child(3) { animation-delay: 0.4s; }
@keyframes chat-typing {
  0%,80%,100% { transform: scale(0.7); opacity: 0.5; }
  40% { transform: scale(1); opacity: 1; }
}
@media (max-width: 480px) {
  .chat { height: calc(100dvh - 190px); min-height: 28rem; }
  .chat__bubble { max-width: 88%; }
  .chat__stack { max-width: 88%; }
  .chat__stack > .chat__bubble { max-width: 100%; }
  .chat__input-row { gap: 0.375rem; }
  .chat__input { padding-inline: 0.625rem; }
  .chat__input-row > .btn { padding-inline: 0.75rem; }
}
.chat--dragover .chat__drop {
  position: absolute; inset: 0;
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 0.75rem;
  background: rgba(15,23,42,0.04);
  border: 2px dashed var(--color-primary);
  border-radius: var(--radius-lg);
  color: var(--color-primary);
  font-weight: 500;
  pointer-events: none;
}
`;
