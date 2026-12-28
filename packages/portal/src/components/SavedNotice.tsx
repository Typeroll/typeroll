import { useEffect, useRef, useState } from 'react';
import './SavedNotice.css';
import { usePublishingReadiness } from './usePublishingReadiness';
import { startPublication } from './startPublication';
import { EDITED_EVENT, PUBLISHED_EVENT, SAVED_EVENT, savedMessage, showsNotice, takeSavedFromPreviousPage, type SavedDetail } from './saved-notice';
import { VISIBILITY_EVENT, type VisibilityChange } from './useVisibility';
import type { DeployProgress } from './useDeployProgress';
import { customerPhase, customerQueueNotice } from '../lib/publishing/customer-messages';
import { visibilityTranslator } from '../lib/visibility';
import { coreT, type Labels } from './publishing-text';

interface Props {
  siteId: string; canPublish: boolean; version?: string;
  /** The notice's words in the person's interface language (`core.saved.`, `core.publish.`, `core.common.`, `system.visibility.`); English when left out. */
  labels?: Labels;
}
type Phase = 'saved' | 'starting' | 'publishing' | 'published' | 'failed';

/** How long a notice that asks nothing urgent stays in view. Paused while pointed at, focused or hidden. */
export const SAVED_NOTICE_VISIBLE_MS = 8000;
const TICK_MS = 500;

/** After a save: when visitors see it, and the choice to publish now or go on editing. */
export default function SavedNotice({ siteId, canPublish, version, labels }: Props) {
  const t = coreT(labels);
  const translated = labels && labels.language !== 'en' ? labels : null;
  const [detail, setDetail] = useState<SavedDetail | null>(null);
  const [phase, setPhase] = useState<Phase>('saved');
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<DeployProgress | null>(null);
  const dismissed = useRef(false);
  const section = useRef<HTMLElement>(null);
  const pointed = useRef(false);
  const running = useRef<{ id: string; at: string; detail: SavedDetail } | null>(null);
  /** Something was saved while a publication was running. */
  const later = useRef<SavedDetail | null>(null);
  const [hasLater, setHasLater] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const message = detail ? savedMessage(detail, { canPublish, version, t, ...(translated ? { visibility: visibilityTranslator(translated), locale: translated.language } : {}) }) : null;
  const { setup, error: setupError, refresh } = usePublishingReadiness(siteId, Boolean(message?.publish) && phase !== 'published', t('core.publish.setup_check_failed'));

  useEffect(() => {
    const saved = (event: Event) => {
      const next = (event as CustomEvent<SavedDetail>).detail ?? {};
      if (running.current) { later.current = next; setHasLater(true); return; }
      if (!showsNotice(next, dismissed.current)) return;
      setError(null);
      setPhase('saved');
      setDetail(next);
    };
    window.addEventListener(SAVED_EVENT, saved);
    const earlier = takeSavedFromPreviousPage();
    if (earlier) setDetail(earlier);
    return () => window.removeEventListener(SAVED_EVENT, saved);
  }, []);

  // A save answers while its live file is still being written: the editor asks for the outcome, and this follows it.
  useEffect(() => {
    const settled = (event: Event) => {
      const { page_id, visibility } = (event as CustomEvent<VisibilityChange>).detail;
      setDetail(current => current?.page_id === page_id && current.visibility ? { ...current, visibility } : current);
    };
    window.addEventListener(VISIBILITY_EVENT, settled);
    return () => window.removeEventListener(VISIBILITY_EVENT, settled);
  }, []);

  // The editor's status line says "Unsaved changes" from here, so a notice about the earlier save goes away. A publication stays in view.
  useEffect(() => {
    if (phase !== 'saved') return;
    const edited = () => { pointed.current = false; setDetail(null); };
    window.addEventListener(EDITED_EVENT, edited);
    return () => window.removeEventListener(EDITED_EVENT, edited);
  }, [phase]);

  useEffect(() => {
    if (!jobId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function tick() {
      try {
        const response = await fetch(`/api/sites/${siteId}/deploys/${jobId}`, { cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw new Error('unavailable');
        const job = await response.json() as DeployProgress;
        if (controller.signal.aborted) return;
        setProgress(job);
        if (job.status === 'succeeded' || job.status === 'failed') { finish(job); return; }
      } catch { /* A failed status request says nothing about the publication. */ }
      if (!controller.signal.aborted) timer = setTimeout(tick, 3000);
    }
    void tick();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [siteId, jobId]);

  function finish(job: DeployProgress) {
    const run = running.current;
    running.current = null;
    setJobId(null);
    setHasLater(false);
    // A closed notice comes back: the person expects the change to be live.
    if (job.status === 'failed') { if (run) setDetail(current => current ?? later.current ?? run.detail); later.current = null; setError(job.error ?? t('core.saved.failed')); setPhase('failed'); return; }
    if (run) window.dispatchEvent(new CustomEvent(PUBLISHED_EVENT, { detail: { at: run.at } }));
    const next = later.current;
    later.current = null;
    // Saved after this publication started: offer another.
    if (next) { setDetail(next); setPhase('saved'); return; }
    setPhase('published');
  }

  // Set on the click itself: a second click while setup is checked or the question is open does nothing.
  const starting = useRef(false);
  async function publish(control?: HTMLElement) {
    // What was saved during a publication goes out with the next one, which waits for it.
    if (running.current && !later.current || starting.current) return;
    starting.current = true;
    try { await startPublish(control); } finally { starting.current = false; }
  }
  async function startPublish(control?: HTMLElement) {
    setError(null);
    const current = await refresh();
    if (!current?.ready) return;
    const at = new Date().toISOString();
    const before = running.current;
    const resume = () => setPhase(value => value !== 'starting' ? value : before ? 'publishing' : 'saved');
    try {
      const started = await startPublication(siteId, current, { returnFocus: control, t, onConfirmed: () => { setProgress(null); setPhase('starting'); } });
      if ('cancelled' in started) { resume(); return; }
      if ('setupRequired' in started) { resume(); await refresh(); return; }
      running.current = { id: started.jobId, at, detail: later.current ?? detail! };
      later.current = null;
      setHasLater(false);
      setProgress(null);
      setPhase('publishing');
      setJobId(started.jobId);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : t('core.saved.could_not_start'));
      if (before) resume(); else setPhase('failed');
    }
  }

  function close() { dismissed.current = true; pointed.current = false; setDetail(null); }

  // After a save or a finished publication the notice goes away on its own, so it
  // never stays over the editor. It counts only while it can be seen and read: not
  // while a dialog or the Publish menu hides it, nor while pointed at or focused.
  const fades = Boolean(detail) && (phase === 'saved' || phase === 'published');
  useEffect(() => {
    if (!fades) return;
    let shown = 0;
    const timer = setInterval(() => {
      const element = section.current;
      if (!element) return;
      if (getComputedStyle(element).display === 'none') { shown = 0; return; }
      if (pointed.current || element.contains(document.activeElement)) return;
      shown += TICK_MS;
      if (shown >= SAVED_NOTICE_VISIBLE_MS) close();
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [fades, detail, phase]);

  if (!detail || !message) return null;
  const asks = message.publish && (phase === 'saved' || phase === 'failed');
  const step = phase === 'publishing' ? customerPhase(progress, t) : null;
  const queued = phase === 'publishing' ? customerQueueNotice(progress, t) : null;
  return (
    <section ref={section} className="saved-notice" aria-label={t('core.saved.label')}
      onPointerEnter={() => { pointed.current = true; }} onPointerLeave={() => { pointed.current = false; }}>
      <div role="status">
        {phase === 'saved' && <p>{message.text}</p>}
        {phase === 'starting' && <p>{t('core.saved.starting')}</p>}
        {phase === 'publishing' && <p>{t(hasLater ? 'core.saved.publishing_later' : 'core.saved.publishing')}{step && !queued ? ` (${step})` : ''}</p>}
        {queued && <p className="saved-notice__progress">{queued}</p>}
        {phase === 'published' && <p>{t(progress?.warnings?.length ? 'core.saved.published_warnings' : 'core.saved.published')}</p>}
        {phase === 'failed' && <p>{t('core.saved.not_published')}</p>}
      </div>
      {error && <p className="saved-notice__error" role="alert">{error}</p>}
      {asks && setup && !setup.ready && <p className="saved-notice__setup">{t('core.saved.not_set_up')} {setup.required[0] && <a href={setup.required[0].settings_url}>{t('core.saved.set_up')}</a>}</p>}
      {asks && setupError && <p className="saved-notice__setup">{setupError} <button type="button" className="btn btn--secondary btn--sm" onClick={() => { void refresh(); }}>{t('core.saved.check_again')}</button></p>}
      {(phase === 'starting' || phase === 'publishing') && <p className="saved-notice__progress"><a href={`/app/sites/${encodeURIComponent(siteId)}`}>{t('core.saved.follow')}</a></p>}
      <div className="saved-notice__actions">
        {asks && !(setup && !setup.ready) && (
          // Enabled while the setup check runs: the click waits for it (publish → refresh), so the button never looks unavailable.
          <button type="button" className="btn btn--sm" onClick={(event) => { void publish(event.currentTarget); }}>{phase === 'failed' ? t('core.common.try_again') : t('core.saved.publish_now')}</button>
        )}
        {phase === 'publishing' && hasLater && message.publish && (
          <button type="button" className="btn btn--sm" onClick={(event) => { void publish(event.currentTarget); }}>{t('core.saved.publish_too')}</button>
        )}
        <button type="button" className="btn btn--secondary btn--sm" onClick={close}>{phase === 'saved' && message.publish ? t('core.saved.more_changes') : t('core.common.close')}</button>
      </div>
    </section>
  );
}
