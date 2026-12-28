// The files an app has on the site: their addresses, what they hold and what
// is wrong. On the app's page and beside its settings in the Notebook.

import { useEffect, useState } from 'react';
import type { AppFilesView } from '../lib/app-files/view';
import { visibleTime } from '../lib/visibility';
import english from '../i18n/catalogs/en/site.json' with { type: 'json' };
import { clientTranslator, type Labels } from '../i18n/client';
import './AppPages.css';

export default function AppFiles({ siteId, initial, canRewrite, labels }: { siteId: string; initial: AppFilesView; canRewrite: boolean; labels?: Labels }) {
  const t = clientTranslator(english, labels);
  const [view, setView] = useState(initial), [busy, setBusy] = useState(false), [error, setError] = useState(''), [copied, setCopied] = useState('');
  const url = `/api/sites/${encodeURIComponent(siteId)}/extensions/${encodeURIComponent(view.installation_id)}/live-files`;
  // Times are the reader's own, which the server does not know.
  const [local, setLocal] = useState(false);
  useEffect(() => setLocal(true), []);
  const when = (iso: string) => local ? visibleTime(iso) : iso.slice(0, 16).replace('T', ' ');

  async function ask(method: 'GET' | 'POST'): Promise<void> {
    const response = await fetch(url, { method }), body = await response.json().catch(() => ({})) as { live_files?: AppFilesView; error?: string };
    if (!response.ok || !body.live_files) throw new Error(body.error ?? t('site.extensions.files.read_failed'));
    setView(body.live_files);
  }
  // Only while something is on its way, and not for ever.
  const [polls, setPolls] = useState(0);
  useEffect(() => {
    if (view.state !== 'updating' || polls >= 20) return;
    const timer = window.setTimeout(() => { ask('GET').catch(() => undefined).finally(() => setPolls(count => count + 1)); }, 3000);
    return () => window.clearTimeout(timer);
  }, [view, polls]);

  async function rewrite() {
    setBusy(true); setError(''); setPolls(0);
    try { await ask('POST'); } catch (problem) { setError((problem as Error).message); } finally { setBusy(false); }
  }
  async function copy(address: string) {
    try { await navigator.clipboard.writeText(address); setCopied(address); window.setTimeout(() => setCopied(''), 1800); } catch { setError(t('site.extensions.files.copy_failed')); }
  }

  return <section className="app-page__section" aria-labelledby="app-files-title" data-app-files={view.state}>
    <div className="app-page__head"><h2 id="app-files-title">{t('site.extensions.files.title')}</h2>
      {canRewrite && view.state !== 'unavailable' && <button type="button" className="btn btn--secondary" disabled={busy || view.state === 'updating'} onClick={() => void rewrite()}>{busy ? t('site.extensions.files.asking') : t('site.extensions.files.write_again')}</button>}</div>
    <div role="status">{view.problem ? <p className="app-page__problem"><strong>{view.problem.message}</strong> {view.problem.what_to_do}</p> : view.state === 'updating' && <p className="muted">{view.message}</p>}</div>
    {error && <p className="app-page__problem" role="alert">{error}</p>}
    {view.files.length > 0 && <ul className="app-page__cards">{view.files.map(file => <li className="app-page__card" key={file.name}>
      <strong>{file.title}</strong>
      {file.summary && <p>{file.summary}</p>}
      <div className="app-page__address"><a href={file.address} target="_blank" rel="noopener">{file.address}</a><button type="button" className="btn btn--secondary btn--sm" aria-label={t('site.extensions.files.copy_address', { title: file.title })} onClick={() => void copy(file.address)}>{copied === file.address ? t('site.common.copied') : t('site.common.copy')}</button></div>
      <p className="muted text-sm">{t('site.extensions.files.records_written', { count: file.records, when: when(file.written_at) })}</p>
    </li>)}</ul>}
    {!view.files.length && view.state === 'current' && <p className="muted">{view.message}</p>}
    {view.warnings.length > 0 && <div className="app-page__warnings"><h3>{t('site.extensions.files.from_app')}</h3><ul>{view.warnings.map((warning, index) => <li key={index}>{warning.message}</li>)}</ul></div>}
  </section>;
}
