import { useEffect, useState } from 'react';
import type { Revision } from '@typeroll/shared';
import { confirmInPage } from '../lib/confirm-dialog';
import { useContentLanguage, useContentT, type ContentT } from './content-i18n';

interface Props {
  /** API endpoint that returns { revisions: Revision[] } on GET and accepts { revId } on POST. */
  endpoint: string;
  /** Where to navigate after a successful restore (full reload so the editor re-fetches). */
  reloadOnRestore?: boolean;
  /**
   * Builds the preview URL for a given revision id. When omitted, the
   * Preview button is hidden (e.g. for partials/items where snapshot
   * preview isn't wired up yet).
   */
  previewUrlFor?: (revId: string) => string;
}

function formatRelative(iso: string, tr: ContentT, language: string): string {
  const t = Date.parse(iso);
  if (!t) return iso;
  const diff = Date.now() - t;
  const min = 60_000, hr = 60 * min, day = 24 * hr;
  if (diff < min) return tr('content.common.history.just_now');
  if (diff < hr) return tr('content.common.history.minutes_ago', { n: Math.floor(diff / min) });
  if (diff < day) return tr('content.common.history.hours_ago', { n: Math.floor(diff / hr) });
  if (diff < 30 * day) return tr('content.common.history.days_ago', { n: Math.floor(diff / day) });
  // English keeps the browser's own date format, as before.
  return new Date(t).toLocaleDateString(language === 'en' ? undefined : language);
}

export default function HistoryPanel({ endpoint, reloadOnRestore = true, previewUrlFor }: Props) {
  const t = useContentT();
  const language = useContentLanguage();
  const [revisions, setRevisions] = useState<Revision[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState<string | null>(null);

  async function load() {
    setError(null);
    try {
      const res = await fetch(endpoint);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? t('content.common.history.load_failed'));
      setRevisions(data.revisions ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : t('content.common.history.load_failed'));
    }
  }

  useEffect(() => {
    load();
  }, [endpoint]);

  async function restore(revId: string) {
    if (!await confirmInPage({ title: t('content.common.history.restore_title'), body: [t('content.common.history.restore_body')], confirmLabel: t('content.common.history.restore_confirm'), cancelLabel: t('content.common.cancel') })) return;
    setRestoring(revId);
    setError(null);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? t('content.common.history.restore_failed'));
      if (reloadOnRestore) {
        window.location.reload();
      } else {
        await load();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : t('content.common.history.restore_failed'));
      setRestoring(null);
    }
  }

  if (revisions === null && !error) return <div className="hist hist--empty">{t('content.common.history.loading')}</div>;
  if (error) return <div className="hist hist--error">{error}</div>;
  if (!revisions || revisions.length === 0) {
    return (
      <div className="hist hist--empty">
        <p>{t('content.common.history.empty')}</p>
        <p className="muted text-sm">{t('content.common.history.empty_note')}</p>
      </div>
    );
  }

  return (
    <div className="hist">
      <ul className="hist__list">
        {revisions.map((r) => (
          <li key={r.id} className="hist__row">
            <div className="hist__meta">
              <div className="hist__when">{formatRelative(r.created_at, t, language)}</div>
              <div className="hist__by muted text-sm">{r.created_by}{r.note ? ` · ${r.note}` : ''}</div>
            </div>
            <div className="hist__row-actions">
              {previewUrlFor && (
                <a
                  href={previewUrlFor(r.id)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn--ghost btn--sm"
                  title={t('content.common.history.preview_title')}
                >
                  {t('content.common.history.preview')}
                </a>
              )}
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                disabled={restoring === r.id}
                onClick={() => restore(r.id)}
              >
                {t(restoring === r.id ? 'content.common.history.restoring' : 'content.common.history.restore')}
              </button>
            </div>
          </li>
        ))}
      </ul>
      <p className="muted text-sm" style={{ marginTop: '0.75rem' }}>
        {t('content.common.history.footer')}
      </p>

      <style>{`
        .hist__list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 0.4rem; }
        .hist__row {
          display: flex; align-items: center; justify-content: space-between;
          padding: 0.55rem 0.7rem;
          border: 1px solid var(--color-border);
          border-radius: 0.5rem;
          background: var(--color-surface);
        }
        .hist__row-actions { display: inline-flex; align-items: center; gap: 0.4rem; flex-shrink: 0; }
        .hist__meta { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
        .hist__when { font-weight: 500; font-size: 0.9rem; }
        .hist__by { font-size: 0.78rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .hist--empty, .hist--error {
          padding: 1.5rem;
          text-align: center;
          color: var(--color-text-muted);
          border: 1px dashed var(--color-border);
          border-radius: 0.5rem;
        }
        .hist--error { color: var(--color-danger); border-color: var(--color-danger); }
      `}</style>
    </div>
  );
}
