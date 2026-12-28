import { useCallback, useEffect, useRef, useState } from 'react';
import type { Media } from '@typeroll/shared';
import { mediaReadiness } from '../lib/media/readiness';
import { filterMedia, mediaKind, MediaKindFilter, MediaThumb, mediaThumbStyles, type MediaFilter } from './MediaThumb';
import { publicMediaUrl } from '../lib/media/presentation';
import { MediaFinalizeError, type UploadInfo } from '../lib/media/client-upload';
import { LIBRARY_ACCEPT_ALL, sendToLibrary, verifyLibraryUpload } from '../lib/media/library-upload';
import { filmJobMedia, filmJobPercent, filmsInProgress, followFilmJob, libraryStorageMissing, libraryUploadRoute, sendLibraryFilm, siteFilmAvailability, type FilmJob } from '../lib/media/library-film-upload';
import { openMediaPicker, openMediaUpload } from '../lib/media/media-picker-dialog';
import { openMediaDetail } from '../lib/media/media-detail-dialog';
import { openDeletedFiles } from '../lib/media/deleted-files-dialog';
import { heicWarning } from '../lib/media/image-content';
import { prepareImageUpload } from '../lib/media/heic-conversion';
import { libraryFiles, mediaCountLabel, mediaCounts, preparationSummary, withCounted, type MediaCounts, type PreparationStatus } from '../lib/media/library-status';
import { knownText, mediaT } from '../lib/media/media-words';
import { useMediaWords } from './use-media-words';
import type { Labels } from '../i18n/client';

interface UploadState {
  id: string;
  filename: string;
  progress: number;      // 0-100 transferred; verification is a separate phase.
  /** `processing`: a film is sent and the film app is preparing it for the library. */
  phase: 'queued' | 'uploading' | 'verifying' | 'processing' | 'complete' | 'error';
  finalize?: UploadInfo;
  retryable?: boolean;
  cdnUrl?: string;
  error?: string;
  /** What failed, when it was not the upload itself (a film that was sent but could not be prepared). */
  errorTitle?: string;
  /** Where the refusal is fixed (the storage connection), when the Site says. */
  settingsUrl?: string;
  /** Uploaded, but with a problem to know about (a HEIC picture); the row stays until dismissed. */
  warning?: string;
  /** What happened to the file on the way, such as a HEIC photo converted to JPEG. */
  note?: string;
}

interface Props {
  siteId: string;
  /** The library's newest files; all of them without `initialCursor`. */
  initialItems: Media[];
  /** Where the next files start (GET media/search), when there are more than `initialItems`. */
  initialCursor?: string | null;
  /** What the whole library holds. Counted from `initialItems` when left out. */
  initialCounts?: MediaCounts;
  /** When true, clicking an item copies its URL to the clipboard. */
  selectable?: boolean;
  /** Called when an item is selected (used by MediaPicker). */
  onSelect?: (item: Media) => void;
  /** Publishing a PDF is a Site admin action, like a deploy; the route enforces it too. */
  canPublishFiles?: boolean;
  /** The library's words in the person's language (labelsFor(language, 'media.')); English without them. */
  labels?: Labels | null;
}

const MAX_CONCURRENT_UPLOADS = 4;
/** A pause in typing before the library is searched. */
const SEARCH_DELAY = 250;

export default function MediaLibrary({ siteId, initialItems, initialCursor = null, initialCounts, selectable, onSelect, canPublishFiles = false, labels }: Props) {
  const t = useMediaWords(labels);
  const [items, setItems] = useState<Media[]>(initialItems);
  const [uploads, setUploads] = useState<UploadState[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<{ enabled: boolean; reason?: string; missing?: string[]; settings_url?: string; unreachable?: boolean } | null>(null);
  // Why the Site takes no large film (GET …/media/films `code`), when it does not.
  const [filmCode, setFilmCode] = useState<string | undefined>(undefined);
  // While the library's storage is not connected a chosen file is refused for that, not for its size or type.
  const storageMissing = libraryStorageMissing(uploadStatus, filmCode);
  const storageNow = useRef({ missing: false, settingsUrl: undefined as string | undefined });
  storageNow.current = { missing: storageMissing, settingsUrl: uploadStatus?.settings_url };
  // A Site with a film app takes films the library's own upload refuses (larger than its limit, or a MOV), from its administrators.
  const [takesFilms, setTakesFilms] = useState(false);
  const takesFilmsNow = useRef(false);
  const unmounted = useRef(false);
  const [preparation, setPreparation] = useState<PreparationStatus | null>(null);
  const [preparationError, setPreparationError] = useState('');
  const [filter, setFilter] = useState<MediaFilter>('all');
  const [query, setQuery] = useState('');
  // A link to one file, such as from a failed publication, opens the library with its name in the search.
  useEffect(() => { const wanted = new URLSearchParams(window.location.search).get('q'); if (wanted) setQuery(wanted); }, []);
  // What a deletion left to know about, such as a public copy that stays until the next publication.
  const [deleted, setDeleted] = useState<{ filename: string; warnings: string[] } | null>(null);
  // A file shown as another one was removed with a replacement; it is only the forwarding entry.
  const files = libraryFiles(items);
  const shown = filterMedia(files, filter, query);
  const [counts, setCounts] = useState<MediaCounts>(() => initialCounts ?? mediaCounts(files));
  const demoCount = counts.demo;
  const [cursor, setCursor] = useState(initialCursor);
  const [listing, setListing] = useState<'idle' | 'loading' | 'failed'>('idle');
  // With the whole library here the browser filters it; otherwise the server searches and gives a page at a time.
  const whole = useRef(initialCursor === null);
  const request = useRef(0);
  // Changes made here, which an answer that was already on its way does not know about.
  const addedIds = useRef(new Set<string>()), removedIds = useRef(new Set<string>());
  const more = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const queuedUploads = useRef<Array<{ id: string; file: File; siteId: string }>>([]);
  const activeUploads = useRef(0);
  const refreshPreparation = useRef<() => void>(() => {});

  // The page header counts the files too (media.astro); keep it in step with uploads and deletions.
  useEffect(() => {
    for (const count of document.querySelectorAll<HTMLElement>('[data-media-count]')) {
      if (count.dataset.mediaCount === siteId) count.textContent = mediaCountLabel(counts.total, t);
    }
  }, [siteId, counts.total, t]);

  const add = (item: Media) => {
    if (!addedIds.current.has(item.id) && !items.some((m) => m.id === item.id)) setCounts((cur) => withCounted(cur, item, 1));
    addedIds.current.add(item.id);
    setItems((cur) => [item, ...cur.filter((m) => m.id !== item.id)]);
  };
  const remove = (item: Media) => {
    if (!removedIds.current.has(item.id)) setCounts((cur) => withCounted(cur, item, -1));
    removedIds.current.add(item.id);
    setItems((cur) => cur.filter((m) => m.id !== item.id));
  };

  /** The first page of what is asked for, or the page after `after`. */
  const load = useCallback(async (after: string | null) => {
    const mine = ++request.current;
    setListing('loading');
    const params = new URLSearchParams();
    if (query.trim()) params.set('q', query.trim());
    if (filter !== 'all') params.set('type', filter);
    if (after) params.set('cursor', after);
    try {
      const response = await fetch(`/api/sites/${encodeURIComponent(siteId)}/media/search${params.size ? `?${params}` : ''}`);
      if (!response.ok) throw Error(String(response.status));
      const page = await response.json() as { media: Media[]; next_cursor: string | null };
      if (mine !== request.current) return;
      const found = page.media.filter((item) => !removedIds.current.has(item.id));
      setItems((cur) => {
        // A file changed or added here is newer than the answer.
        const kept = after ? cur : cur.filter((item) => addedIds.current.has(item.id));
        const have = new Set(kept.map((item) => item.id));
        return [...kept, ...found.filter((item) => !have.has(item.id))];
      });
      setCursor(page.next_cursor);
      if (!params.has('q') && !params.has('type') && !page.next_cursor) whole.current = true;
      setListing('idle');
    } catch { if (mine === request.current) setListing('failed'); }
  }, [siteId, filter, query]);

  // Another filter or search asks the server, unless the whole library is already here.
  const opened = useRef(false);
  useEffect(() => {
    if (!opened.current) { opened.current = true; return; }
    if (whole.current) return;
    request.current++;
    setListing('loading'); setCursor(null);
    const timer = setTimeout(() => void load(null), SEARCH_DELAY);
    return () => clearTimeout(timer);
  }, [filter, query, load]);

  // The next files load as the end of the list comes near; the button does the same.
  useEffect(() => {
    const button = more.current;
    if (!button || !cursor || listing !== 'idle' || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) void load(cursor); }, { rootMargin: '600px' });
    observer.observe(button);
    return () => observer.disconnect();
  }, [cursor, listing, load]);

  // A file's details open over the library; a variant made there opens next.
  async function openDetails(start: Media) {
    let item: Media | null = start;
    while (item) {
      const outcome = await openMediaDetail({ siteId, item, canPublishFiles,
        pickReplacement: async (kind) => (await openMediaPicker({ siteId, kinds: [kind], title: mediaT('media.dialog.replacement_title'), manage: false }))?.[0] ?? null });
      const current: Media = item;
      item = null;
      if (outcome.action === 'closed' || outcome.action === 'chosen') setItems((cur) => cur.map((m) => (m.id === outcome.item.id ? outcome.item : m)));
      else if (outcome.action === 'created') { add(outcome.item); item = outcome.item; }
      else {
        remove(current);
        setDeleted(outcome.action === 'deleted' && outcome.warnings.length ? { filename: current.filename, warnings: outcome.warnings } : null);
      }
    }
  }

  // Pre-flight check on mount so users see the disabled state before they
  // try to drop a file and get a tiny per-row error they might miss.
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/sites/${siteId}/media/upload-status`)
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled) setUploadStatus(data);
      })
      .catch(() => {
        if (!cancelled) setUploadStatus({ enabled: false, unreachable: true, reason: mediaT('media.library.status_unreachable') });
      });
    return () => {
      cancelled = true;
    };
  }, [siteId]);

  // Films: whether this Site takes them, and the ones still being processed (a reload does not lose them).
  useEffect(() => {
    let cancelled = false;
    unmounted.current = false;
    void (async () => {
      const films = await siteFilmAvailability(siteId);
      if (cancelled) return;
      setFilmCode(films.code);
      if (!films.available) return;
      takesFilmsNow.current = true; setTakesFilms(true);
      const jobs = await filmsInProgress(siteId);
      if (cancelled) return;
      for (const job of jobs) {
        const id = `film-${job.id}`;
        setUploads((u) => u.some((x) => x.id === id) ? u : [...u, { id, filename: mediaT('media.library.film_name'), progress: filmJobPercent(job), phase: 'processing' }]);
        void followFilm(id, job);
      }
    })();
    return () => { cancelled = true; unmounted.current = true; };
  }, [siteId]);

  useEffect(() => {
    let stopped = false;
    const refresh = async () => {
      try {
        const response = await fetch(`/api/sites/${encodeURIComponent(siteId)}/media/preparation`);
        if (!response.ok) return;
        const value = await response.json(); if (!stopped) setPreparation(value);
      } catch { /* A later poll resumes progress after connectivity returns. */ }
    };
    // Polled while the page is open; an upload asks again at once, so a new batch shows without waiting.
    refreshPreparation.current = () => void refresh();
    void refresh(); const timer = setInterval(refresh, 10000);
    return () => { stopped = true; clearInterval(timer); refreshPreparation.current = () => {}; };
  }, [siteId]);

  async function retryPreparation() {
    setPreparationError('');
    try {
      const response = await fetch(`/api/sites/${encodeURIComponent(siteId)}/media/preparation`, { method: 'POST' });
      const value = await response.json();
      if (!response.ok) throw Error(value.error || mediaT('media.library.preparation_restart_failed'));
      setPreparation(value);
    } catch (error) { setPreparationError(error instanceof Error ? error.message : mediaT('media.library.preparation_restart_failed')); }
  }

  // Drag/drop listener on the whole page so the user can drop anywhere.
  useEffect(() => {
    const onDragOver = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      setDragOver(true);
    };
    const onDragLeave = (e: DragEvent) => {
      if (e.relatedTarget === null) setDragOver(false);
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      setDragOver(false);
      const files = e.dataTransfer?.files;
      if (files && files.length) void uploadFiles(Array.from(files));
    };
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  function uploadFiles(files: File[]) {
    const queue = files.map((f) => ({
      id: `up-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      filename: f.name,
      progress: 0,
      phase: 'queued' as const,
      file: f,
    }));
    setUploads((u) => [...u, ...queue.map(({ file: _, ...rest }) => rest)]);
    queuedUploads.current.push(...queue.map(({ id, file }) => ({ id, file, siteId })));
    drainUploads();
  }

  async function uploadDescribed(file: File) {
    const uploaded = await openMediaUpload({ siteId, file, title: mediaT('media.library.upload_dialog_title') });
    if (uploaded) { add(uploaded); refreshPreparation.current(); }
  }

  function drainUploads() {
    while (activeUploads.current < MAX_CONCURRENT_UPLOADS && queuedUploads.current.length) {
      const task = queuedUploads.current.shift()!;
      activeUploads.current++;
      void runUpload(task);
    }
  }

  /** Follow a film's processing; when it is done its files are added to the list. */
  async function followFilm(id: string, start: FilmJob) {
    try {
      const job = await followFilmJob(siteId, start, {
        stopped: () => unmounted.current,
        onChange: (now) => setUploads((u) => u.map((x) => x.id === id ? { ...x, phase: 'processing', progress: filmJobPercent(now) } : x)),
      });
      if (!job) return;
      if (job.state === 'failed') throw new Error(job.error || mediaT('media.film.not_processed'));
      for (const item of await filmJobMedia(siteId, job)) add(item);
      setUploads((u) => u.map((x) => x.id === id ? { ...x, phase: 'complete', progress: 100 } : x));
      window.setTimeout(() => setUploads((u) => u.filter((x) => x.id !== id)), 1200);
    } catch (error) {
      setUploads((u) => u.map((x) => x.id === id ? { ...x, phase: 'error', errorTitle: mediaT('media.film.not_prepared'), error: error instanceof Error ? error.message : '' } : x));
    }
  }

  async function runUpload(task: { id: string; file: File; siteId: string }) {
    setUploads((u) => u.map((x) => x.id === task.id ? { ...x, phase: 'uploading' } : x));
    try {
      const route = libraryUploadRoute(task.file, takesFilmsNow.current, storageNow.current.missing, mediaT);
      if (route.route === 'refused' && route.storage) {
        setUploads((u) => u.map((x) => x.id === task.id ? { ...x, phase: 'error', errorTitle: mediaT('media.library.not_uploaded'), error: route.reason, settingsUrl: storageNow.current.settingsUrl } : x));
        return;
      }
      if (route.route === 'refused') throw new Error(route.reason);
      if (route.route === 'film') {
        const job = await sendLibraryFilm(task.siteId, task.file, route.contentType, {
          onProgress: (pct) => setUploads((u) => u.map((x) => (x.id === task.id ? { ...x, progress: pct } : x))),
        });
        // The upload's slot is free again; processing is followed on its own.
        void followFilm(task.id, job);
        return;
      }
      // A HEIC photo becomes a JPEG where the browser can decode it (Safari); elsewhere it uploads as it is, with the HEIC warning.
      const prepared = await prepareImageUpload(task.file);
      if (prepared.note) setUploads((u) => u.map((x) => x.id === task.id ? { ...x, filename: prepared.file.name, note: prepared.note } : x));
      const uploaded = await uploadOne(task.siteId, prepared.file, (pct) => {
        setUploads((u) => u.map((x) => (x.id === task.id ? { ...x, progress: pct } : x)));
      }, info => setUploads((u) => u.map((x) => x.id === task.id ? { ...x, phase: 'verifying', progress: 100, finalize: info } : x)));
      completeUpload(task.id, uploaded, prepared.note ? 6000 : undefined);
    } catch (error) {
      setUploads((u) => u.map((x) => x.id === task.id
        ? { ...x, phase: 'error', retryable: error instanceof MediaFinalizeError && error.retryable, error: error instanceof Error ? error.message : mediaT('media.library.failed') }
        : x));
    } finally {
      activeUploads.current--;
      drainUploads();
    }
  }

  /** `keepFor`: how long a finished row stays (longer when it says something, such as a conversion). */
  function completeUpload(id: string, uploaded: Media, keepFor = 1200) {
    add(uploaded);
    // A HEIC picture is kept, but its row stays with the warning until it is dismissed.
    const warning = heicWarning(uploaded) ?? undefined;
    setUploads((u) => u.map((x) => x.id === id ? { ...x, phase: 'complete', progress: 100, cdnUrl: uploaded.cdn_url, error: undefined, retryable: false, warning } : x));
    if (!warning) window.setTimeout(() => setUploads((u) => u.filter((x) => x.id !== id)), keepFor);
    refreshPreparation.current();
  }

  async function retryVerification(upload: UploadState) {
    if (!upload.finalize || !upload.retryable) return;
    setUploads((u) => u.map((x) => x.id === upload.id ? { ...x, phase: 'verifying', error: undefined, retryable: false } : x));
    try {
      completeUpload(upload.id, await verifyLibraryUpload(siteId, upload.finalize));
    } catch (error) {
      setUploads((u) => u.map((x) => x.id === upload.id ? { ...x, phase: 'error', retryable: error instanceof MediaFinalizeError && error.retryable, error: error instanceof Error ? error.message : mediaT('media.library.verification_failed') } : x));
    }
  }

  function copy(url: string) {
    navigator.clipboard?.writeText(url);
  }

  return (
    <div className="media">
      <p className="text-sm muted">{t('media.library.intro')}</p>
      {deleted && (
        <div className="media__alert" role="status" style={{ alignItems: 'center', flexWrap: 'wrap' }} data-media-deleted>
          <div style={{ flex: '1 1 220px', minWidth: 0, overflowWrap: 'anywhere' }}>
            <strong>{t('media.library.deleted', { filename: deleted.filename })}</strong>
            {deleted.warnings.map((warning) => <div key={warning} className="text-sm">{warning}</div>)}
          </div>
          <button type="button" className="btn btn--secondary" onClick={() => setDeleted(null)}>{t('media.library.dismiss')}</button>
        </div>
      )}
      {preparation && filter !== 'pdf' && filter !== 'document' && (() => { const summary = preparationSummary(preparation, t); return (
        <div className={`media__alert media__alert--${summary.tone}`} role="status" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 220px', minWidth: 0 }}>
            <strong>{summary.title}</strong>
            <div className="text-sm">{summary.detail}</div>
            {summary.tone !== 'done' && <div className="text-sm muted">{t('media.preparation.variants_only')}</div>}
          </div>
          {preparation.state === 'failed' && <button type="button" className="btn btn--secondary" onClick={retryPreparation}>{t('media.preparation.retry')}</button>}
          {preparation.state === 'waiting' && <a href="/app/settings/publishing">{t('media.library.open_publishing')}</a>}
          {preparationError && <div role="alert">{preparationError}</div>}
        </div>
      ); })()}
      {uploadStatus && !uploadStatus.enabled && (
        <div className="media__alert" role="alert">
          <div className="media__alert-icon" aria-hidden>⚠</div>
          <div>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>{t('media.library.uploads_disabled')}</div>
            <div className="text-sm">{uploadStatus.reason}</div>
            {uploadStatus.settings_url
              ? <div className="text-sm" style={{ marginTop: 6 }}><a href={uploadStatus.settings_url}>{t('media.library.open_publishing')}</a></div>
              : uploadStatus.missing?.length ? (
                <div className="text-sm muted" style={{ marginTop: 6 }}>
                  {t('media.library.env_hint').split('{file}')[0]}<code>packages/portal/.env</code>{t('media.library.env_hint').split('{file}')[1]}
                </div>
              ) : null}
          </div>
        </div>
      )}
      {dragOver && (
        <div className="media__overlay">
          <div className="media__overlay-inner">
            <div style={{ fontSize: 48 }}>📥</div>
            <div style={{ fontSize: '1.25rem', fontWeight: 600, marginTop: '0.5rem' }}>
              {t('media.library.drop')}
            </div>
          </div>
        </div>
      )}

      <div className="media__toolbar">
        <button className="btn" onClick={() => inputRef.current?.click()}>
          {t('media.library.upload_button')}
        </button>
        <span className="muted text-sm">{t('media.library.upload_hint')}{takesFilms && ` ${t('media.library.upload_hint_films')}`}</span>
        {!selectable && <button type="button" className="btn btn--ghost btn--sm" style={{ marginLeft: 'auto' }} onClick={() => void openDeletedFiles({ siteId,
          pickReplacement: async (kind) => (await openMediaPicker({ siteId, kinds: [kind], title: mediaT('media.dialog.replacement_title'), manage: false }))?.[0] ?? null })}>{t('media.library.deleted_files')}</button>}
        <input
          ref={inputRef}
          type="file"
          accept={takesFilms ? `${LIBRARY_ACCEPT_ALL},video/quicktime,.mov` : LIBRARY_ACCEPT_ALL}
          multiple
          style={{ display: 'none' }}
          onChange={(e) => {
            const files = e.target.files;
            // One file chosen (a phone usually picks one): name and describe it first.
            // A film for the film app has no description step: its files are made later.
            if (files?.length === 1 && libraryUploadRoute(files[0]!, takesFilms, storageMissing).route === 'library') void uploadDescribed(files[0]!);
            else if (files && files.length) void uploadFiles(Array.from(files));
            e.target.value = '';
          }}
        />
      </div>

      {uploads.length > 0 && (
        <div className="media__uploads">
          {uploads.map((u) => (
            <div key={u.id} className={`media__upload ${u.error ? 'media__upload--error' : u.warning ? 'media__upload--warning' : ''}`}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="text-sm" style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{u.filename}</div>
                {u.note && <div className="media__upload-note" role="status">{knownText(u.note, t)}</div>}
                {u.warning && <div className="media__upload-warning" role="note"><strong>{t('media.library.uploaded_with_warning')}</strong> {knownText(u.warning, t)}</div>}
                {!u.error && !u.warning && (
                  <div className="media__bar">
                    <div className="media__bar-fill" style={{ width: `${u.progress}%`, background: 'var(--color-primary)' }} />
                  </div>
                )}
                {u.error && (
                  <div className="media__upload-error">
                    <strong>{u.errorTitle ?? t('media.library.upload_failed')}</strong> {knownText(u.error, t)}
                    {u.settingsUrl && <> <a href={u.settingsUrl}>{t('media.library.open_publishing')}</a></>}
                  </div>
                )}
              </div>
              <div className="media__upload-status">
                {u.phase === 'error' ? '⚠' : u.phase === 'complete' ? '✓' : u.phase === 'queued' ? t('media.library.waiting') : u.phase === 'processing' ? (u.progress > 0 ? t('media.film.processing_percent', { percent: Math.round(u.progress) }) : t('media.film.processing')) : u.phase === 'verifying' || u.progress >= 100 ? t('media.upload.verifying') : `${Math.round(u.progress)}%`}
              </div>
              {u.error && u.retryable && u.finalize && <button type="button" className="btn btn--secondary btn--sm" onClick={() => void retryVerification(u)}>{t('media.upload.retry_verification')}</button>}
              {(u.error || u.warning) && (
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  onClick={() => setUploads((cur) => cur.filter((x) => x.id !== u.id))}
                  aria-label={u.error ? t('media.library.dismiss_error') : t('media.library.dismiss_warning')}
                  title={t('media.library.dismiss')}
                >
                  ×
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {counts.total === 0 ? (
        <div className="card" style={{ textAlign: 'center', padding: '3rem 2rem' }}>
          <div style={{ fontSize: 36 }}>🖼️</div>
          <p className="muted" style={{ marginTop: '0.75rem' }}>{t('media.library.empty')}</p>
        </div>
      ) : (
        <>
        {demoCount > 0 && (
          <p className="media__demo-notice" role="note">
            <span className="media__demo">{t('media.library.demo')}</span> {t('media.library.demo_notice', { count: demoCount })}
          </p>
        )}
        <div className="media__filters">
          <MediaKindFilter counts={counts} value={filter} onChange={setFilter} t={t} />
          <input type="search" className="media__search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('media.library.search_placeholder')} aria-label={t('media.search_label')} />
        </div>
        {shown.length === 0 && listing === 'idle' && !cursor && <p className="muted">{t('media.library.nothing_matches')}</p>}
        <div className="media__grid">
          {shown.map((m) => (
            <div key={m.id} className="media__item">
              <button
                type="button"
                className="media__item-preview"
                disabled={selectable && !mediaReadiness(m).selectable}
                onClick={() => (selectable && onSelect ? mediaReadiness(m).selectable && onSelect(m) : void openDetails(m))}
                title={selectable ? knownText(mediaReadiness(m).message, t) ?? t('media.library.select') : t('media.library.open_details')}
              >
                <MediaThumb item={m} size={200} t={t} />
                <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }}>{`${m.filename} (${mediaKind(m)})`}</span>
              </button>
              <div className="media__meta">
                <div className="text-sm" title={m.filename} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.filename}</div>
                {m.demo && <span className="media__demo" title={t('media.library.demo_title')}>{t('media.library.demo')}</span>}
                <div className="row" style={{ gap: 4, marginTop: 4 }}>
                  <button className="btn btn--ghost btn--sm" onClick={() => publicMediaUrl(m) ? copy(publicMediaUrl(m)!) : void openDetails(m)} title={publicMediaUrl(m) ? t('media.library.copy_url') : t('media.library.view_details')} aria-label={publicMediaUrl(m) ? t('media.library.copy_url_for', { filename: m.filename }) : t('media.library.view_details_for', { filename: m.filename })}>📋</button>
                  {selectable ? (
                    <button className="btn btn--sm" disabled={!mediaReadiness(m).selectable} title={knownText(mediaReadiness(m).message, t) ?? undefined} onClick={() => { if (mediaReadiness(m).selectable) onSelect?.(m); }}>{t('media.library.select')}</button>
                  ) : (
                    <button className="btn btn--ghost btn--sm" onClick={() => void openDetails(m)} title={t('media.library.open_details')}>{t('media.edit')}</button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
        <div className="media__more" role="status">
          {listing === 'loading' && <span className="muted">{t('media.library.loading_files')}</span>}
          {listing === 'failed' && <>{t('media.library.load_failed')} <button type="button" className="btn btn--secondary btn--sm" onClick={() => void load(cursor)}>{t('media.try_again')}</button></>}
          {listing === 'idle' && cursor && <button ref={more} type="button" className="btn btn--secondary" onClick={() => void load(cursor)}>{t('media.library.show_more')}</button>}
        </div>
        </>
      )}

      <style>{`${styles}
.media__more { display:flex; gap:.75rem; align-items:center; justify-content:center; min-height:2.5rem; margin-top:1rem; }
.media__filters { display:flex; flex-wrap:wrap; gap:.75rem; align-items:center; margin-bottom:1rem; }
.media__demo { display:inline-block; margin-top:3px; padding:0 .4rem; border-radius:999px; border:1px solid color-mix(in srgb, var(--color-accent) 50%, var(--color-border)); color:var(--color-accent); font-size:.7rem; font-weight:600; line-height:1.6; }
.media__demo-notice { margin:0 0 1rem; font-size:.9rem; }
.media__search { flex:1; min-width:12rem; max-width:24rem; padding:.4rem .65rem; border:1px solid var(--color-border); border-radius:6px; background:#fff; color:var(--color-text); }
${mediaThumbStyles}`}</style>
    </div>
  );
}

async function uploadOne(
  siteId: string,
  file: File,
  onProgress: (pct: number) => void,
  onVerifying: (upload: UploadInfo) => void
): Promise<Media> {
  const upload = await sendToLibrary(siteId, file, { onProgress });
  // A refused file (for example an SVG that cannot be made safe) is deleted
  // again and its reason shown in the upload list.
  onVerifying(upload);
  return verifyLibraryUpload(siteId, upload);
}

const styles = `
.media__overlay {
  position: fixed; inset: 0; z-index: 100;
  background: rgba(15,23,42,0.6);
  display: flex; align-items: center; justify-content: center;
  pointer-events: none;
}
.media__overlay-inner {
  background: var(--color-surface);
  border: 2px dashed var(--color-primary);
  border-radius: 1rem;
  padding: 3rem 4rem;
  text-align: center;
  color: var(--color-text);
}
.media__toolbar {
  display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem;
  margin-bottom: 1rem;
}
.media__toolbar .muted { flex: 1 1 14rem; min-width: 0; }
.media__uploads {
  display: flex; flex-direction: column; gap: 0.5rem;
  margin-bottom: 1rem;
}
.media__upload {
  display: flex; align-items: center; gap: 0.75rem;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: 0.5rem;
  padding: 0.5rem 0.75rem;
}
.media__upload--error {
  background: color-mix(in srgb, var(--color-danger) 6%, var(--color-surface));
  border-color: color-mix(in srgb, var(--color-danger) 35%, var(--color-border));
}
.media__upload-error {
  margin-top: 4px;
  color: var(--color-danger);
  font-size: 0.85rem;
  line-height: 1.35;
}
.media__upload-status {
  flex-shrink: 0;
  font-size: 0.8rem;
  font-variant-numeric: tabular-nums;
  color: var(--color-text-muted);
  min-width: 2rem;
  text-align: right;
}
.media__upload--error .media__upload-status { color: var(--color-danger); font-size: 1.1rem; }
.media__upload--warning {
  background: color-mix(in srgb, var(--color-accent) 8%, var(--color-surface));
  border-color: color-mix(in srgb, var(--color-accent) 35%, var(--color-border));
}
.media__upload-warning { margin-top: 4px; font-size: 0.85rem; line-height: 1.35; }
.media__upload-note { margin-top: 2px; font-size: 0.8rem; color: var(--color-text-muted); }
.media__alert {
  display: flex;
  align-items: flex-start;
  gap: 0.85rem;
  padding: 1rem 1.1rem;
  margin-bottom: 1rem;
  background: color-mix(in srgb, var(--color-accent) 8%, var(--color-surface));
  border: 1px solid color-mix(in srgb, var(--color-accent) 35%, var(--color-border));
  border-radius: 0.6rem;
}
.media__alert--working {
  background: color-mix(in srgb, var(--color-primary) 5%, var(--color-surface));
  border-color: color-mix(in srgb, var(--color-primary) 25%, var(--color-border));
}
.media__alert--done {
  padding: 0.6rem 0.9rem;
  background: var(--color-surface);
  border-color: var(--color-border);
  border-left: 3px solid var(--color-success);
}
.media__alert-icon {
  width: 1.75rem; height: 1.75rem;
  display: grid; place-items: center;
  background: var(--color-accent);
  color: var(--color-background);
  border-radius: 999px;
  font-size: 0.95rem;
  font-weight: 700;
  flex-shrink: 0;
}
.media__alert code {
  background: var(--color-bg);
  padding: 1px 5px;
  border-radius: 4px;
  font-size: 0.85em;
}
.media__bar {
  margin-top: 4px;
  height: 4px;
  background: var(--color-bg);
  border-radius: 999px;
  overflow: hidden;
}
.media__bar-fill { height: 100%; transition: width 0.2s; }
.media__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 9.5rem), 1fr));
  gap: 1rem;
}
.media__item {
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: 0.5rem;
  overflow: hidden;
  transition: border-color 120ms ease;
}
.media__item:hover { border-color: color-mix(in srgb, var(--color-text) 25%, var(--color-border)); }
.media__item-preview {
  all: unset; display: block; cursor: pointer;
  width: 100%;
}
.media__item-preview img, .media__item-preview .media__placeholder { width: 100%; }
.media__item img {
  width: 100%; aspect-ratio: 1; object-fit: cover;
  display: block;
}
.media__placeholder {
  width: 100%; aspect-ratio: 1;
  background: var(--color-bg);
  display: flex; align-items: center; justify-content: center;
  color: var(--color-text-muted); text-transform: uppercase; font-size: 0.75rem;
}
.media__meta { padding: 0.5rem 0.625rem; }
`;
