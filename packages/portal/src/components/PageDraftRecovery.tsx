import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { WorkingCopy } from '@typeroll/shared';
import './PageDraftRecovery.css';
import { useContentT } from './content-i18n';

/** Keep the editor (including autosave and its draft preview) unmounted until a choice is made. */
export default function PageDraftRecovery({ siteId, pageId, workingCopy, children }: {
  siteId: string;
  pageId: string;
  workingCopy?: WorkingCopy | null;
  children: (copy: WorkingCopy | null) => ReactNode;
}) {
  const t = useContentT();
  const [chosen, setChosen] = useState(!workingCopy);
  const [copy, setCopy] = useState(workingCopy ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!chosen) heading.current?.focus();
  }, [chosen]);
  useEffect(() => {
    // Back/forward-cache restores React state without loading the server-side
    // working copy. Re-enter through the same recovery choice in that case too.
    const onShow = (event: PageTransitionEvent) => { if (event.persisted) window.location.reload(); };
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, []);

  async function openSaved() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/sites/${siteId}/working-copy/page/${encodeURIComponent(pageId)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(t('content.editor.recovery.discard_failed'));
      setCopy(null);
      setChosen(true);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  if (chosen) return <>{children(copy)}</>;
  return <section className="draft-recovery" aria-labelledby="draft-recovery-title">
    <h2 id="draft-recovery-title" ref={heading} tabIndex={-1}>{t('content.editor.recovery.title')}</h2>
    <p>{t('content.editor.recovery.intro')}</p>
    <div className="draft-recovery__choices">
      <div><h3>{t('content.editor.recovery.draft_heading')}</h3><p>{t('content.editor.recovery.draft_text')}</p>
        <button type="button" disabled={busy} onClick={() => setChosen(true)}>{t('content.editor.recovery.continue')}</button></div>
      <div><h3>{t('content.editor.recovery.saved_heading')}</h3><p>{t('content.editor.recovery.saved_text')}</p>
        <button type="button" disabled={busy} onClick={() => void openSaved()}>{t(busy ? 'content.editor.recovery.opening' : 'content.editor.recovery.discard')}</button></div>
    </div>
    {error && <p role="alert">{error}</p>}
    <a href={`/app/sites/${siteId}/pages`}>{t('content.editor.recovery.back')}</a>
  </section>;
}
