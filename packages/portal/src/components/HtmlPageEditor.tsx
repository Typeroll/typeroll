import { usePreviewRefresh } from './hooks/usePreviewRefresh';
import { announceSaved } from './saved-notice';
import { useLastDeployedAt } from './useLastDeployedAt';
import { changesVisualPreview, changedEditorFields } from '../lib/editor-preview-refresh';
import PageDraftRecovery from './PageDraftRecovery';
import CustomCssEditor from './CustomCssEditor';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Page, SharePermission, WorkingCopy } from '@typeroll/shared';
import { Monitor, Tablet, Smartphone, ExternalLink, Copy, Check, Save } from 'lucide-react';
import CodeMirror from '@uiw/react-codemirror';
import { html as htmlLang } from '@codemirror/lang-html';
import { EditorView } from '@codemirror/view';
import HistoryPanel from './HistoryPanel';
import PageNotesPanel from './PageNotesPanel';
import SerpPreview from './SerpPreview';
import OgPreview from './OgPreview';
import SharingImageField from './SharingImageField';
import { DocStatus } from './EditorStatus';
import { useUnsavedGuard } from './use-unsaved-guard';
import PublishMenu, { PAGE_STATUS_OPTIONS } from './PublishMenu';
import { useVisibility } from './useVisibility';
import { saveLabel, type Visibility } from '../lib/visibility';
import ChatInterface from './ChatInterface';
import type { ChatLabels } from '../i18n/chat';
import ContentModeSwitcher from './ContentModeSwitcher';
import { savedLinkWarnings } from '../lib/saved-link-warnings';
import TemplatePicker from './TemplatePicker';
import { PageSettingsActions } from './PageActions';
import { editorCanvasSandbox, isEditorCanvasMessage, useEditorCanvasId } from '../lib/editor-canvas-frame';
import { useContentLanguage, useContentT, withContentLabels } from './content-i18n';
import { usePublishWords } from './publish-words';
import { slotted } from './field-text';

// Inline parser — keeps this file client-bundleable (the server-side
// partials-usage module imports vstore, which can't run in the browser).
function listBlocksUsedInHtml(html: string): string[] {
  if (!html || !html.includes('<x-include')) return [];
  const re = /<x-include\s+name=(?:"([^"]+)"|'([^']+)')\s*(?:\/>|>\s*<\/x-include>)/gi;
  const ids = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const id = (m[1] ?? m[2] ?? '').trim();
    if (id) ids.add(id);
  }
  return Array.from(ids);
}

interface Props {
  siteId: string;
  page: Page;
  /** Unsaved edits, offered for recovery before the editor mounts. */
  workingCopy?: WorkingCopy | null;
  previewUrl: string;
  previewOrigin?: string | null;
  /** Permalink on the deployed site (null when the site has no live base). */
  liveUrl?: string | null;
  /** ISO timestamp of this version's last successful deploy (null if never). */
  lastDeployedAt: string | null;
  /** What visitors see of the saved page (lib/page-visibility.ts). */
  visibility?: Visibility | null;
  /** The site owner's organization allows the AI assistant here and the person may edit. */
  aiChatEnabled?: boolean;
  /** The chat's own words in the person's interface language; English when left out. */
  chatLabels?: ChatLabels;
  /** The Page's content type defines its own `excerpt` field, which then holds the excerpt. */
  contentTypeHasExcerpt?: boolean;
  /** Records of this content type may have a page of their own. */
  ownPageOptional?: boolean;
  /** The site's handover locks its structure: the page keeps its address and cannot be duplicated or deleted. */
  structureLocked?: boolean;
  /** Write access: a reader sees no page actions. */
  canWrite?: boolean;
  /** The person's permission on the Site, for the Page notes (administrators restore their history). */
  permission?: SharePermission;
}

type Status = 'idle' | 'saving' | 'saved' | 'error';
type Device = 'desktop' | 'tablet' | 'mobile';

function HtmlPageEditor(props: Props) {
  return <PageDraftRecovery siteId={props.siteId} pageId={props.page.id} workingCopy={props.workingCopy}>
    {copy => <HtmlPageEditorSession {...props} workingCopy={copy} />}
  </PageDraftRecovery>;
}

/** Mounted by the page editor's page, which hands it the content words as `labels`. */
export default withContentLabels(HtmlPageEditor);

/** The statuses the Settings tab names; another value reads as stored. */
const STATUS_KEYS = { draft: 'content.html_editor.status_draft', published: 'content.html_editor.status_published', scheduled: 'content.html_editor.status_scheduled' } as const;

function HtmlPageEditorSession({ siteId, page, workingCopy, previewUrl, previewOrigin, liveUrl, lastDeployedAt: initialDeployedAt, visibility: initialVisibility = null, aiChatEnabled = false, chatLabels, contentTypeHasExcerpt = false, ownPageOptional = false, structureLocked = false, canWrite = true, permission }: Props) {
  const t = useContentT();
  const language = useContentLanguage();
  const words = usePublishWords();
  const lastDeployedAt = useLastDeployedAt(initialDeployedAt);
  const { visibility, setVisibility, retry: retryVisibility, retrying } = useVisibility(siteId, page.id, initialVisibility);
  // Edits autosave to a server-side working copy; the canonical page only
  // changes on the deliberate Save (or a status change) in the Publish menu.
  const [draft, setDraft] = useState<Page>({ ...page, ...(workingCopy?.fields ?? {}) } as Page);
  const [hasWc, setHasWc] = useState<boolean>(!!workingCopy);
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'content' | 'ai' | 'blocks' | 'seo' | 'settings' | 'notes' | 'history'>('content');
  const [device, setDevice] = useState<Device>('desktop');
  const [mobilePane, setMobilePane] = useState<'edit' | 'preview'>('edit');
  useEffect(() => {
    if (window.matchMedia('(max-width: 1000px)').matches) setDevice('mobile');
  }, []);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const canvasId = useEditorCanvasId('html');
  const canvasScrollRef = useRef(0);
  const [canvasRevision, setCanvasRevision] = useState(0);
  const restoreCanvasScrollRef = useRef<number | null>(null);
  const postCanvas = (command: Record<string, unknown>): void => {
    if (!canvasId) return;
    iframeRef.current?.contentWindow?.postMessage({
      channel: 'typeroll.editor-canvas', version: 1, canvas_id: canvasId, ...command,
    }, previewOrigin || '*');
  };
  const previewRefresh = usePreviewRefresh(refreshCanvas);
  function reloadPreview(): void { previewRefresh.request(); }
  function refreshCanvas(): void {
    const ifr = iframeRef.current;
    if (!ifr) return;
    restoreCanvasScrollRef.current = canvasScrollRef.current;
    // Parent-initiated navigation preserves SameSite authentication without
    // adding a browser-history entry for every autosave.
    setCanvasRevision((value) => value + 1);
  }
  const [copied, setCopied] = useState(false);
  const [layoutWarnings, setLayoutWarnings] = useState<string[]>([]);
  const [seoWarnings, setSeoWarnings] = useState<string[]>([]);

  // The previewUrl passed in is a portal-relative path. For sharing, give
  // the user the absolute URL using the portal's own origin — resolved after
  // mount, since it's rendered as text and reading it during the first render
  // would make the server and client markup disagree.
  const [origin, setOrigin] = useState('');
  useEffect(() => setOrigin(window.location.origin), []);
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (!isEditorCanvasMessage(event, iframeRef.current, canvasId, previewOrigin)) return;
      const data = event.data;
      if (data.type === 'scroll' && typeof data.scroll_y === 'number' && Number.isFinite(data.scroll_y)) canvasScrollRef.current = data.scroll_y;
      if (data.type === 'ready' && restoreCanvasScrollRef.current !== null) {
        postCanvas({ action: 'scroll', scroll_y: restoreCanvasScrollRef.current });
        restoreCanvasScrollRef.current = null;
      }
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [canvasId, previewOrigin]);
  const absolutePreviewUrl =
    origin && previewUrl.startsWith('/') ? `${origin}${previewUrl}` : previewUrl;

  function copyPreviewUrl() {
    navigator.clipboard?.writeText(absolutePreviewUrl);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  }

  const saveTimer = useRef<number | null>(null);
  const draftWrites = useRef<Promise<unknown>>(Promise.resolve());
  const discarding = useRef(false);
  function enqueueWrite<T>(operation: () => Promise<T>): Promise<T> {
    const next = draftWrites.current.catch(() => {}).then(operation);
    draftWrites.current = next;
    return next;
  }
  const initialMount = useRef(true);
  // What we last persisted. Compared to `draft` for the dirty check so the
  // indicator clears properly after a save instead of flipping straight
  // back to "Unsaved".
  const lastSaved = useRef<string>(JSON.stringify({ ...page, ...(workingCopy?.fields ?? {}) }));

  const dirty = useMemo(() => JSON.stringify(draft) !== lastSaved.current, [draft, status]);
  const unsaved = dirty || hasWc;
  /** A deliberate Save is committing the working copy (autosaves do not count). */
  const [committing, setCommitting] = useState(false);
  // ⌘S / Ctrl+S saves from anywhere in the editor, the code editor included,
  // instead of opening the browser's save-page dialog.
  const saveShortcut = useRef<() => void>(() => {});
  saveShortcut.current = () => { if (unsaved) void saveAll(); };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.shiftKey || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 's') return;
      event.preventDefault();
      const target = event.target as HTMLElement | null;
      if (document.querySelector('dialog[open]') || target?.closest?.('dialog,[role="dialog"],[aria-modal="true"]')) return;
      saveShortcut.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (initialMount.current) {
      initialMount.current = false;
      return;
    }
    if (!dirty) return;
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      void save();
    }, 800);
    return () => {
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
    };
  }, [draft]);

  // Saved as you type: only what is on its way, or was refused, would be lost.
  useUnsavedGuard(() => status === 'saving' || status === 'error' || JSON.stringify(draft) !== lastSaved.current);

  /** Strip fields that must never ride along with a content write: status
   *  has its own deliberate action, timestamps are server-stamped. */
  function contentFields(d: Page): Record<string, unknown> {
    const { id: _id, status: _st, date_published: _dp, date_updated: _du, ...rest } =
      d as Page & Record<string, unknown>;
    return rest;
  }

  // Autosave — writes the working copy, never the canonical page.
  async function save() {
    if (discarding.current) return;
    return enqueueWrite(async () => {
      setStatus('saving');
      setError(null);
      try {
        const fields = changedEditorFields(contentFields(draft), contentFields(JSON.parse(lastSaved.current)));
        if (!Object.keys(fields).length) { setStatus('saved'); return; }
        const res = await fetch(`/api/sites/${siteId}/working-copy/page/${page.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fields }),
        });
        const responseData = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(responseData.error ?? t('content.html_editor.autosave_failed_status', { status: res.status }));
        }
        lastSaved.current = JSON.stringify(draft);
        setHasWc(true);
        setStatus('saved');
        if (changesVisualPreview(fields)) reloadPreview();
        window.setTimeout(() => setStatus('idle'), 1500);
      } catch (e) {
        setStatus('error');
        setError(e instanceof Error ? e.message : t('content.html_editor.autosave_failed'));
      }
    });
  }

  // Deliberate Save — flush the latest draft into the working copy, then
  // COMMIT it server-side (revision snapshot, SEO transform, redirect
  // hygiene — the same path agents use via the v1 API).
  /** Saves the working copy; `announce: false` leaves the notice to a caller that saves more. Resolves with success. */
  async function saveAll({ announce = true }: { announce?: boolean } = {}): Promise<boolean> {
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    setCommitting(true);
    try { return await commit(announce); } finally { setCommitting(false); }
  }

  function commit(announce: boolean): Promise<boolean> {
    // What this save sends; text typed while it runs stays unsaved and autosaves after.
    const sent = draft;
    return enqueueWrite(async () => {
      previewRefresh.hold();
      setStatus('saving');
      setError(null);
      try {
        const wcUrl = `/api/sites/${siteId}/working-copy/page/${page.id}`;
        const fields = changedEditorFields(contentFields(sent), contentFields(JSON.parse(lastSaved.current)));
        const flush = Object.keys(fields).length ? await fetch(wcUrl, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fields }),
        }) : null;
        if (flush && !flush.ok) {
          const j = await flush.json().catch(() => ({})) as { error?: string };
          throw new Error(j.error ?? t('content.html_editor.save_failed_status', { status: flush.status }));
        }
        const res = await fetch(wcUrl, { method: 'POST' });
        const responseData = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(responseData.error ?? t('content.html_editor.save_failed_status', { status: res.status }));
        }
        setHasWc(false);
        // Stamp date_updated AND move the dirty baseline in the same update,
        // otherwise the stamp re-dirties the draft and the autosave loop
        // immediately recreates the working copy we just promoted.
        // Move the baseline before the stamp lands, so the stamp itself is
        // not an edit; a queued autosave then compares against what was saved.
        const stamp = new Date().toISOString();
        lastSaved.current = JSON.stringify({ ...sent, date_updated: stamp });
        setDraft((d) => ({ ...d, date_updated: stamp }));
        setVisibility(responseData.visibility);
        if (announce) announceSaved({ status: sent.status, page_id: page.id, visibility: responseData.visibility });
        setLayoutWarnings([...(responseData.field_notices ?? []), ...(responseData.layout_warnings ?? []).map((warning: { message: string }) => warning.message), ...savedLinkWarnings(responseData.validation_issues, words.core)]);
        setSeoWarnings(Array.isArray(responseData.seo_warnings) ? responseData.seo_warnings : []);
        setStatus('saved');
        reloadPreview();
        window.setTimeout(() => setStatus('idle'), 1500);
        return true;
      } catch (e) {
        setStatus('error');
        setError(e instanceof Error ? e.message : t('content.common.save_failed'));
        return false;
      } finally { previewRefresh.release(); }
    });
  }

  async function discardWc() {
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    discarding.current = true;
    await enqueueWrite(async () => {
      try {
        const res = await fetch(`/api/sites/${siteId}/working-copy/page/${page.id}`, { method: 'DELETE' });
        if (!res.ok) throw new Error(t('content.html_editor.discard_failed'));
        window.location.reload();
      } catch (e) {
        discarding.current = false;
        setStatus('error');
        setError((e as Error).message);
      }
    });
  }

  async function changeStatus(next: string) {
    // A status applies to the saved page: save unsaved edits with it, so the
    // notice never says "Saved" while they are still only in the draft.
    if ((dirty || hasWc) && !(await saveAll({ announce: false }))) return;
    setStatus('saving');
    setError(null);
    try {
      const res = await fetch(`/api/sites/${siteId}/pages/${page.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: next }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(j.error ?? t('content.html_editor.status_failed_status', { status: res.status }));
      }
      setDraft((d) => {
        const updated = { ...d, status: next as Page['status'], date_updated: new Date().toISOString() };
        lastSaved.current = JSON.stringify(updated);
        return updated;
      });
      const { visibility: seen } = await res.json().catch(() => ({})) as { visibility?: Visibility };
      setVisibility(seen);
      announceSaved({ status: next, was: draft.status, page_id: page.id, visibility: seen });
      setStatus('saved');
      reloadPreview();
      window.setTimeout(() => setStatus('idle'), 1500);
    } catch (e) {
      setStatus('error');
      setError(e instanceof Error ? e.message : t('content.html_editor.status_failed'));
    }
  }

  function update<K extends keyof Page>(key: K, value: Page[K]) {
    setDraft((d) => ({ ...d, [key]: value }));
  }

  // After the AI chat edits this page, refetch and adopt the server's copy as
  // the new baseline. Otherwise the local draft (unchanged) would silently
  // overwrite the AI's changes on the next autosave.
  async function reloadFromServer() {
    try {
      const res = await fetch(`/api/sites/${siteId}/pages/${page.id}`);
      if (!res.ok) return;
      const fresh = (await res.json()) as Page;
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
      lastSaved.current = JSON.stringify(fresh);
      setDraft(fresh);
      reloadPreview();
    } catch {
      // Soft-fail: the chat already showed an "Edit page ↗" link the user can
      // click to land on a clean editor instance.
    }
  }

  const saveText = saveLabel({ status: draft.status, live: false }, words.visibility);
  const deviceWidths: Record<Device, string> = {
    desktop: '100%',
    tablet: '768px',
    mobile: '375px',
  };

  return (
    <div className="editor editor--html" data-mobile-pane={mobilePane}>
      <header className="editor__topbar">
        <div className="editor__title-row">
          <a href={`/app/sites/${siteId}/pages`} className="editor__back" title={t('content.html_editor.exit_title')}>{t('content.html_editor.exit')}</a>
          <input
            className="editor__title-input"
            aria-label={t('content.html_editor.title_aria')}
            value={draft.title}
            placeholder={t('content.html_editor.untitled')}
            onChange={(e) => update('title', e.target.value)}
          />
          <span className="editor__slug">/{draft.slug}</span>
        </div>
        <div className="editor__actions">
          <DocStatus
            save={status}
            dirty={dirty || hasWc}
            error={error}
            pubStatus={draft.status}
            visibility={visibility}
            onRetry={canWrite ? () => { void retryVisibility(); } : undefined}
            retrying={retrying}
            docUpdatedAt={draft.date_updated}
            lastDeployedAt={lastDeployedAt}
          />
          {/* Save commits the working copy to the page; publishing the site stays in Publish (F011). */}
          <button type="button" className="editor__save" data-unsaved={unsaved ? '' : undefined} disabled={!unsaved || committing}
            onClick={() => { void saveAll(); }} aria-keyshortcuts="Meta+S Control+S"
            title={unsaved ? `${saveText.full} (⌘S)` : t('content.html_editor.all_saved')}>
            {unsaved || committing ? <Save size={14} aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}
            <span>{committing ? t('content.common.saving') : unsaved ? saveText.full : t('content.common.saved')}</span>
          </button>
          <PublishMenu
            saveInToolbar
            siteId={siteId}
            pubStatus={draft.status}
            statusOptions={PAGE_STATUS_OPTIONS}
            visibility={visibility}
            saveText={saveText.full}
            hasUnsaved={dirty || hasWc}
            saving={status === 'saving'}
            onSave={saveAll}
            onDiscard={discardWc}
            onStatusChange={changeStatus}
            problem={error}
            docUpdatedAt={draft.date_updated ?? null}
            lastDeployedAt={lastDeployedAt}
            previewUrl={previewUrl}
            liveUrl={liveUrl}
          />
        </div>
      </header>

      <nav className="editor__mobile-nav" aria-label={t('content.html_editor.panels_aria')}>
        <button type="button" aria-pressed={mobilePane === 'edit'} aria-controls="html-editor-edit" onClick={() => setMobilePane('edit')}>{t('content.common.edit')}</button>
        <button type="button" aria-pressed={mobilePane === 'preview'} aria-controls="html-editor-preview" onClick={() => setMobilePane('preview')}>{t('content.common.preview')}</button>
      </nav>
      <div className="editor__body">
        <aside id="html-editor-edit" className="editor__sidebar">
          <nav className="editor__tabs" aria-label={t('content.html_editor.page_panels_aria')}>
            <button className={activeTab === 'content' ? 'is-active' : ''} onClick={() => setActiveTab('content')}>{t('content.html_editor.tab_content')}</button>
            {aiChatEnabled && <button className={activeTab === 'ai' ? 'is-active' : ''} onClick={() => setActiveTab('ai')}>{t('content.html_editor.tab_ai')}</button>}
            <button className={activeTab === 'blocks' ? 'is-active' : ''} onClick={() => setActiveTab('blocks')}>{t('content.html_editor.tab_blocks')}</button>
            <button className={activeTab === 'seo' ? 'is-active' : ''} onClick={() => setActiveTab('seo')}>SEO</button>
            <button className={activeTab === 'settings' ? 'is-active' : ''} onClick={() => setActiveTab('settings')}>{t('content.common.settings')}</button>
            <button className={activeTab === 'notes' ? 'is-active' : ''} onClick={() => setActiveTab('notes')}>{t('content.html_editor.tab_notes')}</button>
            <button className={activeTab === 'history' ? 'is-active' : ''} onClick={() => setActiveTab('history')}>{t('content.html_editor.tab_history')}</button>
          </nav>

          {activeTab === 'content' && (
            <div className="stack">
              {layoutWarnings.length > 0 && <div role="status">{layoutWarnings.map((message, i) => <p key={i}>{message}</p>)}</div>}
              {seoWarnings.length > 0 && (
                <div className="editor__seo-warn">
                  <strong>{t('content.html_editor.seo_heads_up')}</strong>
                  <ul>
                    {seoWarnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="muted text-sm">
                {t('content.html_editor.mode_note')}
              </div>
              <div className="field">
                <span id="html-page-body-label" className="editor__label">{t('content.html_editor.page_html')}</span>
                <div className="editor__cm">
                  <CodeMirror
                    value={draft.html_content ?? ''}
                    onChange={(value) => update('html_content', value)}
                    theme="dark"
                    extensions={[htmlLang({ autoCloseTags: true }), EditorView.lineWrapping, EditorView.contentAttributes.of({ 'aria-labelledby': 'html-page-body-label' })]}
                    basicSetup={{
                      lineNumbers: true,
                      foldGutter: true,
                      highlightActiveLine: true,
                      bracketMatching: true,
                      closeBrackets: true,
                      autocompletion: true,
                      indentOnInput: true,
                    }}
                    placeholder="<h1>Hello</h1>"
                    minHeight="360px"
                    style={{ fontSize: '0.85rem' }}
                  />
                </div>
              </div>
              {aiChatEnabled && (
                <p className="muted text-sm">
                  {t('content.html_editor.ai_tip')}
                </p>
              )}
            </div>
          )}

          {aiChatEnabled && activeTab === 'ai' && (
            <div className="editor__ai">
              <ChatInterface
                siteId={siteId}
                pages={[{ id: page.id, title: draft.title, slug: draft.slug, status: draft.status }]}
                activePage={{ id: page.id, title: draft.title, slug: draft.slug }}
                onActivePageMutated={reloadFromServer}
                labels={chatLabels}
              />
            </div>
          )}

          {activeTab === 'blocks' && (
            <BlocksTab siteId={siteId} html={draft.html_content ?? ''} />
          )}

          {activeTab === 'seo' && (
            <div className="stack">
              <SerpPreview
                title={draft.seo_title || draft.title}
                description={draft.seo_description ?? ''}
                url={absolutePreviewUrl}
              />
              <OgPreview
                title={draft.seo_title || draft.title}
                description={draft.seo_description ?? ''}
                image={draft.og_image || undefined}
                imageAlt={draft.seo_image_alt || undefined}
                host={(() => {
                  try { return new URL(absolutePreviewUrl).hostname; } catch { return 'example.com'; }
                })()}
              />
              <div className="field">
                <label htmlFor="html-page-kind">{t('content.html_editor.seo.page_kind')}</label>
                <select
                  id="html-page-kind"
                  value={draft.kind ?? 'page'}
                  onChange={(e) => update('kind', e.target.value as 'page' | 'article')}
                >
                  <option value="page">{t('content.html_editor.seo.kind_page')}</option>
                  <option value="article">{t('content.html_editor.seo.kind_article')}</option>
                </select>
                <p className="muted text-sm">{t('content.html_editor.seo.kind_help')}</p>
              </div>
              {draft.kind === 'article' && (
                <div className="field">
                  <label htmlFor="html-page-author">{t('content.html_editor.seo.author')}</label>
                  <input id="html-page-author" value={draft.author ?? ''} onChange={(e) => update('author', e.target.value)} placeholder="Jane Doe" />
                </div>
              )}
              <div className="field">
                <label htmlFor="html-page-breadcrumb">{t('content.html_editor.seo.breadcrumb')}</label>
                <input id="html-page-breadcrumb" maxLength={200} value={draft.breadcrumb_label ?? ''} onChange={(e) => update('breadcrumb_label', e.target.value)} placeholder={draft.title} />
              </div>
              {!contentTypeHasExcerpt && (
                <div className="field">
                  <label htmlFor="html-page-excerpt">{t('content.html_editor.seo.excerpt')}</label>
                  <textarea id="html-page-excerpt" rows={3} maxLength={1000} value={draft.excerpt ?? ''} onChange={(e) => update('excerpt', e.target.value)} placeholder={t('content.html_editor.seo.excerpt_placeholder')} />
                </div>
              )}
              <div className="field">
                <label htmlFor="html-page-seo-title">{t('content.html_editor.seo.seo_title')}</label>
                <input id="html-page-seo-title" value={draft.seo_title ?? ''} onChange={(e) => update('seo_title', e.target.value)} placeholder={draft.title} />
              </div>
              <label className="row text-sm">
                <input type="checkbox" checked={draft.append_seo_suffix !== false} onChange={(e) => update('append_seo_suffix', e.target.checked)} />
                {t('content.html_editor.seo.append_suffix')}
              </label>
              <div className="field">
                <label htmlFor="html-page-meta-description">{t('content.html_editor.seo.meta_description')}</label>
                <textarea
                  id="html-page-meta-description"
                  value={draft.seo_description ?? ''}
                  onChange={(e) => update('seo_description', e.target.value)}
                  rows={3}
                />
              </div>
              <div className="field">
                <label htmlFor="html-og-title">{t('content.html_editor.seo.sharing_title')}</label>
                <input id="html-og-title" value={draft.og_title ?? ''} onChange={(e) => update('og_title', e.target.value)} placeholder={t('content.html_editor.seo.sharing_title_placeholder')} />
              </div>
              <div className="field">
                <label htmlFor="html-og-description">{t('content.html_editor.seo.sharing_description')}</label>
                <textarea id="html-og-description" value={draft.og_description ?? ''} onChange={(e) => update('og_description', e.target.value)} placeholder={t('content.html_editor.seo.sharing_description_placeholder')} rows={3} />
              </div>
              <SharingImageField id="html-og-image" siteId={siteId} theme="light"
                value={draft.og_image} onChange={(value) => update('og_image', value)} />
              <div className="field">
                <label htmlFor="html-og-alt">{t('content.html_editor.seo.sharing_alt')}</label>
                <input id="html-og-alt"
                  value={draft.seo_image_alt ?? ''}
                  onChange={(e) => update('seo_image_alt', e.target.value)}
                  placeholder={t('content.html_editor.seo.sharing_alt_placeholder')}
                />
              </div>
              <div className="field">
                <label htmlFor="html-page-schema-type">{t('content.html_editor.seo.schema_type')}</label>
                <input
                  id="html-page-schema-type"
                  value={draft.schema_type ?? ''}
                  onChange={(e) => update('schema_type', e.target.value)}
                  placeholder={t('content.html_editor.seo.schema_placeholder')}
                />
                <p className="muted text-sm">{t('content.html_editor.seo.schema_help')}</p>
              </div>
              {draft.schema_type === 'Service' && (
                <div className="field">
                  <label>{t('content.html_editor.seo.service_offer')}</label>
                  <div className="row" style={{ gap: '0.5rem', flexWrap: 'wrap' }}>
                    <input
                      style={{ flex: '1 1 8rem' }}
                      placeholder={t('content.html_editor.seo.price')}
                      value={String((draft.service?.price ?? ''))}
                      onChange={(e) => update('service', { ...(draft.service ?? {}), price: e.target.value })}
                    />
                    <input
                      style={{ flex: '0 0 6rem' }}
                      placeholder={t('content.html_editor.seo.currency')}
                      value={draft.service?.price_currency ?? ''}
                      onChange={(e) => update('service', { ...(draft.service ?? {}), price_currency: e.target.value })}
                    />
                    <input
                      style={{ flex: '1 1 10rem' }}
                      placeholder={t('content.html_editor.seo.duration')}
                      value={draft.service?.duration ?? ''}
                      onChange={(e) => update('service', { ...(draft.service ?? {}), duration: e.target.value })}
                    />
                  </div>
                  <input
                    style={{ marginTop: '0.5rem' }}
                    placeholder={t('content.html_editor.seo.service_description')}
                    value={draft.service?.description ?? ''}
                    onChange={(e) => update('service', { ...(draft.service ?? {}), description: e.target.value })}
                  />
                </div>
              )}
              <div className="field">
                <label htmlFor="html-page-canonical">{t('content.html_editor.seo.canonical')}</label>
                <input id="html-page-canonical" value={draft.canonical_url ?? ''} onChange={(e) => update('canonical_url', e.target.value)} />
              </div>
              <label className="row text-sm">
                <input type="checkbox" checked={draft.noindex ?? false} onChange={(e) => update('noindex', e.target.checked)} />
                {t('content.html_editor.seo.noindex')}
              </label>
              <label className="row text-sm">
                <input type="checkbox" checked={draft.nofollow ?? false} onChange={(e) => update('nofollow', e.target.checked)} />
                {t('content.html_editor.seo.nofollow')}
              </label>
              <div className="field">
                <label htmlFor="html-page-json-ld">{t('content.html_editor.seo.json_ld')}</label>
                <textarea
                  id="html-page-json-ld"
                  value={draft.json_ld ?? ''}
                  onChange={(e) => update('json_ld', e.target.value)}
                  rows={4}
                  spellCheck={false}
                  className="editor__code"
                />
              </div>
            </div>
          )}

          {activeTab === 'settings' && (
            <div className="stack">
              <div className="field">
                <label htmlFor="html-page-slug">{t('content.html_editor.settings.slug')}</label>
                <input id="html-page-slug" value={draft.slug} aria-describedby="html-page-slug-help" onChange={(e) => update('slug', e.target.value)} />
                <p id="html-page-slug-help" className="muted text-sm">{t('content.html_editor.settings.slug_help')}</p>
              </div>
              <CustomCssEditor
                theme="dark"
                label={t('content.html_editor.settings.page_css')}
                value={draft.custom_css ?? ''}
                onValid={css => update('custom_css', css)}
                help={<>{t('content.html_editor.settings.page_css_help')}</>}
              />
              <div className="field">
                <label htmlFor="html-page-order">{t('content.html_editor.settings.page_order')}</label>
                <input id="html-page-order" type="number" step="any" inputMode="decimal" aria-describedby="html-page-order-help" value={draft.sort_order ?? ''} onChange={e => update('sort_order', e.target.value === '' ? null : Number(e.target.value))} />
                <p id="html-page-order-help" className="muted text-sm">{t('content.html_editor.settings.page_order_help')}</p>
              </div>
              <label className="editor__check"><input type="checkbox" checked={draft.footer_spacing === 'none'} onChange={e => update('footer_spacing', e.target.checked ? 'none' : 'auto')} /> {t('content.html_editor.settings.footer_edge')}</label>
              <TemplatePicker
                siteId={siteId}
                pageId={page.id}
                currentTemplate={draft.template}
                onChange={value => update('template', value)}
                contentType={page.content_type}
              />
              {ownPageOptional && <div className="field">
                <label className="row text-sm"><input type="checkbox" checked={draft.own_page !== false} onChange={e => update('own_page', e.target.checked)} /> {t('content.html_editor.settings.own_page')}</label>
                <p className="muted text-sm">{t('content.html_editor.settings.own_page_help')}</p>
              </div>}
              <p className="muted text-sm">
                {t('content.html_editor.settings.status_label')} <strong>{draft.status in STATUS_KEYS ? t(STATUS_KEYS[draft.status as keyof typeof STATUS_KEYS]) : draft.status}</strong>
                {draft.date_published && <> · {t('content.html_editor.settings.published_on', { date: new Date(draft.date_published).toLocaleDateString(language === 'en' ? undefined : language) })}</>}
              </p>
              <ContentModeSwitcher siteId={siteId} pageId={page.id} hasHtml={!!(draft.html_content ?? '').trim()} hasUnsaved={dirty || hasWc}
                beforeSwitch={() => (dirty || hasWc ? saveAll({ announce: false }) : Promise.resolve(true))} />
              {canWrite && <PageSettingsActions siteId={siteId} page={{ ...page, title: draft.title, status: draft.status, date_published: draft.date_published }} hasUnsaved={dirty || hasWc} locked={structureLocked}
                beforeLeave={async () => { if (saveTimer.current) window.clearTimeout(saveTimer.current); await save(); }} />}
            </div>
          )}

          {activeTab === 'notes' && <PageNotesPanel siteId={siteId} pageId={page.id} permission={permission ?? (canWrite ? 'write' : 'read')} dark />}

          {activeTab === 'history' && (
            <HistoryPanel
              endpoint={`/api/sites/${siteId}/pages/${page.id}/revisions`}
              previewUrlFor={(revId) =>
                `/api/sites/${siteId}/pages/${page.id}/revisions/${revId}/preview`
              }
            />
          )}
        </aside>

        <section id="html-editor-preview" className="editor__preview-pane">
          <div className="editor__device-bar">
            <button onClick={() => setDevice('desktop')} className={device === 'desktop' ? 'is-active' : ''}>
              <Monitor size={15} /> {t('content.html_editor.device_desktop')}
            </button>
            <button onClick={() => setDevice('tablet')} className={device === 'tablet' ? 'is-active' : ''}>
              <Tablet size={15} /> {t('content.html_editor.device_tablet')}
            </button>
            <button onClick={() => setDevice('mobile')} className={device === 'mobile' ? 'is-active' : ''}>
              <Smartphone size={15} /> {t('content.html_editor.device_mobile')}
            </button>
            <div className="editor__preview-url" title={absolutePreviewUrl}>
              <code>{absolutePreviewUrl}</code>
              <button
                type="button"
                onClick={copyPreviewUrl}
                title={copied ? t('content.common.copied') : t('content.html_editor.copy_preview_url')}
                className="editor__preview-url-copy"
              >
                {copied ? <Check size={13} /> : <Copy size={13} />}
              </button>
            </div>
            <a href={previewUrl} target="_blank" rel="noopener" className="editor__open-preview">
              {t('content.common.open')} <ExternalLink size={13} />
            </a>
          </div>
          <div className="editor__preview-frame">
            {canvasId && <iframe
                key={canvasRevision}
              ref={iframeRef}
              src={previewUrl + (previewUrl.includes('?') ? '&' : '?') + `embed=1&canvas=${encodeURIComponent(canvasId)}`}
              sandbox={editorCanvasSandbox(previewOrigin)}
              style={{ width: deviceWidths[device] }}
              title={t('content.html_editor.preview_title')}
            />}
          </div>
        </section>
      </div>

      {/* This constant contains only application CSS; style raw text must not be HTML-escaped. */}
      <style dangerouslySetInnerHTML={{ __html: styles }} />
    </div>
  );
}


interface BlocksTabProps {
  siteId: string;
  html: string;
}

/**
 * Lists the global blocks this page currently embeds via <x-include>.
 * Parsed live from the editor's draft HTML so adding or removing a block
 * reflects in this tab without a save round-trip. Each entry links to the
 * block's own editor so the user can jump to "the source of truth" for
 * shared content.
 */
function BlocksTab({ siteId, html }: BlocksTabProps) {
  const t = useContentT();
  const used = useMemo(() => listBlocksUsedInHtml(html), [html]);
  const [meta, setMeta] = useState<Record<string, { name?: string; kind?: string; status?: string; exists: boolean }>>({});

  useEffect(() => {
    let cancelled = false;
    if (used.length === 0) {
      setMeta({});
      return;
    }
    (async () => {
      const entries = await Promise.all(
        used.map(async (id) => {
          try {
            const res = await fetch(`/api/sites/${siteId}/partials/${id}`);
            if (!res.ok) return [id, { exists: false }] as const;
            const j = (await res.json()) as { name?: string; kind?: string; status?: string };
            return [id, { name: j.name, kind: j.kind, status: j.status, exists: true }] as const;
          } catch {
            return [id, { exists: false }] as const;
          }
        }),
      );
      if (!cancelled) setMeta(Object.fromEntries(entries));
    })();
    return () => {
      cancelled = true;
    };
  }, [siteId, used.join('|')]);

  return (
    <div className="stack">
      <div className="muted text-sm">
        {slotted(t('content.html_editor.blocks.intro'), { tag: <code>&lt;x-include&gt;</code> })}
      </div>
      {used.length === 0 ? (
        <div className="muted text-sm" style={{ padding: '0.5rem 0' }}>
          {slotted(t('content.html_editor.blocks.empty'), { link: <a href={`/app/sites/${siteId}/partials`}>{t('content.html_editor.blocks.global_blocks')}</a>, code: <code>&lt;x-include name="block-id" /&gt;</code> })}
        </div>
      ) : (
        <ul className="blocks-tab">
          {used.map((id) => {
            const m = meta[id];
            const missing = m?.exists === false;
            return (
              <li key={id} className={`blocks-tab__item ${missing ? 'blocks-tab__item--missing' : ''}`}>
                <div className="blocks-tab__row">
                  <code className="blocks-tab__id">{id}</code>
                  {m?.name && m.name !== id && <span className="blocks-tab__name">{m.name}</span>}
                  {m?.kind && <span className="blocks-tab__kind">{m.kind === 'free' || m.kind === 'header' || m.kind === 'footer' ? t(`content.html_editor.blocks.kind.${m.kind}`) : m.kind}</span>}
                  {m?.status === 'draft' && <span className="blocks-tab__status">{t('content.html_editor.status_draft')}</span>}
                </div>
                {missing ? (
                  <div className="blocks-tab__warn">
                    {slotted(t('content.html_editor.blocks.missing'), { link: <a href={`/app/sites/${siteId}/partials`}>{t('content.html_editor.blocks.create_it')}</a> })}
                  </div>
                ) : (
                  <a
                    className="blocks-tab__edit"
                    href={`/app/sites/${siteId}/partials/${id}`}
                    target="_blank"
                    rel="noopener"
                  >
                    {t('content.html_editor.blocks.edit')}
                  </a>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

const styles = `
.editor { display: flex; flex-direction: column; height: calc(100vh - 4.5rem); margin: -2.25rem -2.5rem; }
/* The block editor's dark panels (BlockPageEditor.css): the portal's colour
   variables are redefined here, so every panel, field and list below follows. */
.editor--html {
  color-scheme: dark; background: #0f0f12; color: #e4e4e7;
  --color-bg: #18181b; --color-surface: #0f0f12; --color-border: #2a2a30;
  --color-text: #e4e4e7; --color-text-muted: #a1a1aa;
  --color-primary: #6366f1; --color-primary-hover: #4f46e5; --color-accent: #818cf8;
  --color-danger: #f87171; --color-success: #4ade80;
}
.editor--html .editor__sidebar :is(input:not([type="checkbox"], [type="radio"], [type="range"], [type="color"]), textarea, select) {
  background-color: #1f1f23; color: #fafafa; border: 1px solid #3a3a42;
}
.editor--html .editor__sidebar :is(input, textarea, select)::placeholder { color: #71717a; }
.editor--html .editor__sidebar .media-picker--light .media-picker__btn { background: #27272a; color: #f4f4f5; border-color: #52525b; }
/* A search result and a shared post look the same in either theme. */
.editor--html .serp__card { background: #fff; border-color: #3a3a42; }
.editor--html .btn--ghost:hover { background: rgba(255,255,255,.06); }
.editor__label { font-size: 0.875rem; font-weight: 500; color: var(--color-text); }
.editor__check { display: flex; align-items: center; gap: .6rem; min-height: 44px; font-size: .875rem; cursor: pointer; }
.editor__check input { width: 20px; height: 20px; flex: none; margin: 0; accent-color: var(--color-primary); }
.editor--html .editor__sidebar input[type="checkbox"] { width: 18px; height: 18px; accent-color: var(--color-primary); }
.editor__topbar {
  display: flex; align-items: center; justify-content: space-between;
  padding: 0.75rem 1.5rem; background: var(--color-surface);
  border-bottom: 1px solid var(--color-border);
}
.editor__title-row { display: flex; align-items: center; gap: 0.75rem; flex: 1; min-width: 0; }
.editor__back { font-size: 1.25rem; color: var(--color-text-muted); }
.editor__title-input {
  font-size: 1.125rem; font-weight: 600;
  border: 0; background: transparent; outline: none; flex: 1; min-width: 0; max-width: 500px;
}
.editor__title-input:focus { background: var(--color-bg); }
.editor__slug { color: var(--color-text-muted); font-size: 0.875rem; }
.editor__actions { display: flex; align-items: center; gap: 0.75rem; }
/* Save (F011), as in the block editor: highlighted while there is something to save. */
.editor__save { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; padding: .35rem .75rem; border: 1px solid #3f3f46; border-radius: 6px; background: #18181b; color: #a1a1aa; font: inherit; font-size: .85rem; font-weight: 600; white-space: nowrap; cursor: pointer; }
.editor__save[data-unsaved] { border-color: #4f46e5; background: #4f46e5; color: #fff; }
.editor__save[data-unsaved]:not(:disabled):hover { background: #4338ca; }
.editor__save:disabled { cursor: default; }
.editor__save[data-unsaved]:disabled { opacity: .7; }
.editor__save:focus-visible { outline: 2px solid #a5b4fc; outline-offset: 2px; }
.editor__status-select {
  padding: 0.375rem 0.625rem; border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface);
}
.editor__body { display: grid; grid-template-columns: 380px minmax(0, 1fr); flex: 1; min-height: 0; overflow: hidden; }
.editor__sidebar { padding: 1.25rem; overflow-y: auto; border-right: 1px solid var(--color-border); background: var(--color-surface); min-width: 0; }
/* Tabs wrap to a second row when they do not fit the 380px panel, so every tab stays whole and reachable. */
.editor__tabs { display: flex; flex-wrap: wrap; gap: 0; margin-bottom: 1.25rem; border-bottom: 1px solid var(--color-border); }
.editor__tabs button {
  flex: 1 0 auto; min-height: 40px; padding: 0.5rem 0.55rem; background: none; border: 0; cursor: pointer; white-space: nowrap;
  font-size: 0.875rem; color: var(--color-text-muted); font-weight: 500; border-bottom: 2px solid transparent;
}
.editor__tabs button.is-active { color: var(--color-text); border-bottom-color: var(--color-primary); }
.editor__html, .editor__code {
  font-family: var(--font-mono); font-size: 0.85rem; min-height: 360px;
  padding: 0.75rem; border: 1px solid var(--color-border); border-radius: var(--radius-md);
  background: var(--color-bg); resize: vertical; width: 100%;
}
/* CodeMirror takes over for the HTML body — same chrome as the textareas
   it replaces, but with syntax highlighting + indents + bracket matching. */
.editor__cm {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  overflow: hidden;
}
.editor__cm .cm-editor {
  font-family: var(--font-mono);
  font-size: 0.85rem;
}
.editor__cm .cm-editor.cm-focused { outline: none; }
.editor__cm .cm-editor.cm-focused .cm-cursor { border-left-color: var(--color-primary); }
.editor__cm .cm-gutters {
  background: var(--color-bg);
  border-right: 1px solid var(--color-border);
  color: var(--color-text-muted);
}
.editor__cm .cm-content { padding: 0.5rem 0; }
.editor__cm .cm-activeLine { background: rgba(255,255,255,0.03); }
.editor__cm .cm-activeLineGutter { background: rgba(255,255,255,0.05); color: var(--color-text); }
.editor__cm .cm-editor, .editor__cm .cm-scroller { background: #1f1f23; }
.editor__preview-pane { display: flex; flex-direction: column; background: #0a0a0d; overflow: hidden; }
.editor__device-bar {
  display: flex; align-items: center; gap: 0.5rem;
  padding: 0.5rem 1rem; border-bottom: 1px solid var(--color-border); background: var(--color-surface);
}
.editor__device-bar button {
  padding: 0.25rem 0.625rem; background: none; border: 0; cursor: pointer;
  font-size: 0.875rem; color: var(--color-text-muted); border-radius: var(--radius-sm);
  display: inline-flex; align-items: center; gap: 0.4rem;
}
.editor__device-bar a { display: inline-flex; align-items: center; gap: 0.35rem; }
.editor__device-bar button.is-active { background: var(--color-bg); color: var(--color-text); }
.editor__preview-url {
  margin-left: auto;
  display: inline-flex; align-items: center; gap: 0.25rem;
  max-width: 360px;
  background: var(--color-bg); border: 1px solid var(--color-border); border-radius: var(--radius-sm);
  padding: 0.2rem 0.4rem 0.2rem 0.6rem;
  font-size: 0.78rem;
}
.editor__preview-url code {
  flex: 1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
  font-family: var(--font-mono); color: var(--color-text-muted);
}
.editor__preview-url-copy {
  background: none; border: 0; cursor: pointer;
  color: var(--color-text-muted); padding: 0.15rem;
  display: inline-flex; border-radius: var(--radius-sm);
}
.editor__preview-url-copy:hover { color: var(--color-text); background: var(--color-surface); }
.editor__open-preview { font-size: 0.875rem; }
/* Embedded chat — make it fit the sidebar instead of using the full-page
   default height. The chat itself sets height: calc(100vh - 220px), which
   would overflow the editor sidebar; override locally. */
.editor__ai { margin: -0.25rem 0; }
.editor__ai .chat { height: calc(100vh - 12rem); max-width: none; }
.editor__ai .chat__thread { padding: 0.5rem 0; }
.editor__ai .chat__bubble { max-width: 100%; font-size: 0.875rem; }
.blocks-tab { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.5rem; }
.blocks-tab__item {
  border: 1px solid var(--color-border); border-radius: var(--radius-md);
  padding: 0.6rem 0.75rem; background: var(--color-surface);
  display: flex; flex-direction: column; gap: 0.35rem;
}
.blocks-tab__item--missing { border-color: color-mix(in srgb, var(--color-danger) 30%, var(--color-border)); }
.blocks-tab__row { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; }
.blocks-tab__id {
  font-family: var(--font-mono); font-size: 0.8rem;
  background: var(--color-bg); padding: 0.1rem 0.4rem; border-radius: var(--radius-sm);
}
.blocks-tab__name { font-size: 0.85rem; color: var(--color-text); }
.blocks-tab__kind, .blocks-tab__status {
  font-size: 0.7rem; padding: 0 0.35rem; border-radius: 4px;
  background: var(--color-bg); color: var(--color-text-muted);
  text-transform: uppercase; letter-spacing: 0.04em;
}
.blocks-tab__edit { font-size: 0.8rem; }
.blocks-tab__warn { font-size: 0.8rem; color: var(--color-danger); }
.editor__seo-warn {
  background: color-mix(in srgb, #f6c177 12%, var(--color-surface));
  border: 1px solid color-mix(in srgb, #f6c177 40%, var(--color-border));
  border-radius: var(--radius-md);
  padding: 0.6rem 0.85rem;
  font-size: 0.85rem;
}
.editor__seo-warn strong { display: block; margin-bottom: 0.25rem; }
.editor__seo-warn ul { margin: 0; padding-left: 1.1rem; }
@media (max-width: 900px) {
  .editor__preview-url { display: none; }
  .editor__open-preview { margin-left: auto; }
}
.editor__preview-frame {
  flex: 1; display: flex; justify-content: center; align-items: stretch;
  padding: 1rem; overflow: auto;
}
.editor__preview-frame iframe {
  height: 100%; border: 1px solid var(--color-border); border-radius: var(--radius-md);
  background: white; box-shadow: var(--shadow-md); max-width: 100%;
}

.editor__mobile-nav { display: none; }
@media (max-width: 1000px) {
  .editor__topbar { flex-direction: column; align-items: stretch; gap: 6px; padding: 8px 12px; flex-shrink: 0; }
  .editor__title-row { gap: 8px; }
  .editor__back { font-size: .85rem; min-height: 44px; display: flex; align-items: center; white-space: nowrap; }
  .editor__title-input { font-size: 16px; min-height: 44px; width: 0; }
  .editor__slug { display: none; }
  .editor__actions { justify-content: space-between; gap: 8px; min-width: 0; }
  .editor__actions > span { min-width: 0; overflow-wrap: anywhere; line-height: 1.3; }
  .editor__actions .pmenu { flex-shrink: 0; }
  .editor__actions > span { flex: 1; }
  .editor__save { min-height: 44px; }
  .editor__mobile-nav { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); flex-shrink: 0; border-bottom: 1px solid var(--color-border); }
  .editor__mobile-nav button { min-height: 44px; border: 0; border-bottom: 2px solid transparent; background: var(--color-surface); cursor: pointer; }
  .editor__mobile-nav button[aria-pressed="true"] { border-bottom-color: var(--color-primary); font-weight: 600; }
  .editor__body { display: flex; flex-direction: column; min-height: 0; }
  .editor__body > * { display: none; flex: 1; min-height: 0; }
  .editor[data-mobile-pane="edit"] .editor__sidebar { display: block; padding: 12px; padding-bottom: max(16px, env(safe-area-inset-bottom)); border: 0; }
  .editor[data-mobile-pane="preview"] .editor__preview-pane { display: flex; }
  .editor__tabs button { min-height: 44px; padding: 6px 8px; }
  .editor__sidebar input:not([type="checkbox"]), .editor__sidebar select, .editor__sidebar textarea { font-size: 16px; min-height: 44px; max-width: 100%; }
  .editor__device-bar { flex-wrap: wrap; gap: 4px; padding: 4px 8px; flex-shrink: 0; }
  .editor__device-bar button, .editor__open-preview { min-height: 44px; }
  .editor__preview-url { display: none; }
  .editor__preview-frame { min-height: 0; padding: 8px; }
  .editor__ai .chat { height: max(320px, calc(100dvh - 260px)); }
}
`;
