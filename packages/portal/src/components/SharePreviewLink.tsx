import { useState } from 'react';
import { useContentLanguage, useContentT, withContentLabels } from './content-i18n';
import { dateLocale } from './publish-words';

function SharePreviewLink({ siteId, versionId }: { siteId: string; versionId: string }) {
  const t = useContentT(), language = useContentLanguage();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false), [url, setUrl] = useState(''), [error, setError] = useState('');
  const [expiresAt, setExpiresAt] = useState(0);
  const [copied, setCopied] = useState(false), [copyFailed, setCopyFailed] = useState(false);
  async function copy() {
    setCopyFailed(false);
    try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    catch { setCopied(false); setCopyFailed(true); }
  }
  async function create() {
    if (busy) return;
    setBusy(true); setError(''); setUrl(''); setCopied(false); setCopyFailed(false);
    try {
      const response = await fetch(`/api/sites/${encodeURIComponent(siteId)}/preview-link?version=${encodeURIComponent(versionId)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || t('content.publish.share.create_failed'));
      setExpiresAt(Date.parse(result.expires_at));
      setUrl(new URL(result.url, window.location.origin).href);
    } catch (cause) { setError(cause instanceof Error ? cause.message : t('content.publish.share.create_failed')); }
    finally { setBusy(false); }
  }
  return <div className="card" style={{ marginBlock: '1rem' }}>
    <div className="row" style={{ flexWrap: 'wrap' }}>
      <button type="button" className="btn" aria-expanded={open} disabled={busy} onClick={() => {
        if (open) { setOpen(false); return; }
        setOpen(true);
        if (!url || !(expiresAt > Date.now())) void create();
      }}>{t('content.publish.share.button')}</button>
      <a href={'/api/sites/' + encodeURIComponent(siteId) + '/preview/browse/'} className="btn btn--secondary" target="_blank" rel="noopener noreferrer">{t('content.publish.preview_site')}</a>
    </div>
    {open && <div className="stack" style={{ marginTop: '1rem', maxWidth: '44rem' }}>
      <p>{t('content.publish.share.intro')}</p>
      {busy && <p role="status">{t('content.publish.share.creating')}</p>}
      {error && <div><p role="alert">{error}</p><button type="button" className="btn btn--secondary" onClick={() => void create()}>{t('content.common.try_again')}</button></div>}
      {url && <div role="status" className="stack"><p>{t('content.publish.share.ready', { time: new Date(expiresAt).toLocaleTimeString(dateLocale(language) ?? [], { hour: 'numeric', minute: '2-digit' }) })}</p>
        <div className="share-preview__link">
          <input className="share-preview__address" aria-label={t('content.publish.share.link_label')} readOnly value={url} onFocus={event => event.currentTarget.select()} />
          <button type="button" className="btn btn--secondary" onClick={() => void copy()}>{copied ? t('content.common.copied') : t('content.publish.share.copy')}</button>
        </div>
        {copyFailed && <p role="alert">{t('content.publish.share.copy_failed')}</p>}
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <a href={url} target="_blank" rel="noopener noreferrer">{t('content.publish.share.open')}</a>
          <button type="button" className="btn btn--secondary" onClick={() => void create()}>{t('content.publish.share.fresh')}</button>
        </div>
      </div>}
    </div>}
    <style>{`
      .share-preview__link { display: flex; flex-wrap: wrap; gap: .5rem; align-items: stretch; min-width: 0; }
      .share-preview__address { flex: 1 1 16rem; min-width: 0; box-sizing: border-box; padding: .5rem .75rem; font: inherit; font-size: .875rem; color: var(--color-text); background: var(--color-bg); border: 1px solid var(--color-border); border-radius: var(--radius-md); text-overflow: ellipsis; }
      .share-preview__link .btn { min-height: 44px; }
    `}</style>
  </div>;
}

export default withContentLabels(SharePreviewLink);
