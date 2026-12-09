import { useState } from 'react';

export default function SharePreviewLink({ siteId, versionId }: { siteId: string; versionId: string }) {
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
      if (!response.ok) throw new Error(result.error || 'Could not create the preview link.');
      setExpiresAt(Date.parse(result.expires_at));
      setUrl(new URL(result.url, window.location.origin).href);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not create the preview link.'); }
    finally { setBusy(false); }
  }
  return <div className="card" style={{ marginBlock: '1rem' }}>
    <div className="row" style={{ flexWrap: 'wrap' }}>
      <button type="button" className="btn" aria-expanded={open} disabled={busy} onClick={() => {
        if (open) { setOpen(false); return; }
        setOpen(true);
        if (!url || !(expiresAt > Date.now())) void create();
      }}>Share a preview</button>
      <a href={'/api/sites/' + encodeURIComponent(siteId) + '/preview/browse/'} className="btn btn--secondary" target="_blank" rel="noopener noreferrer">Preview site</a>
    </div>
    {open && <div className="stack" style={{ marginTop: '1rem', maxWidth: '44rem' }}>
      <p>Anyone with the link can review the saved version. Forms are simulated.</p>
      {busy && <p role="status">Creating link…</p>}
      {error && <div><p role="alert">{error}</p><button type="button" className="btn btn--secondary" onClick={() => void create()}>Try again</button></div>}
      {url && <div role="status" className="stack"><p>Link ready. Expires at {new Date(expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.</p>
        <div className="share-preview__link">
          <input className="share-preview__address" aria-label="Preview link" readOnly value={url} onFocus={event => event.currentTarget.select()} />
          <button type="button" className="btn btn--secondary" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy link'}</button>
        </div>
        {copyFailed && <p role="alert">Could not copy. Select the link and copy it yourself.</p>}
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <a href={url} target="_blank" rel="noopener noreferrer">Open shared preview</a>
          <button type="button" className="btn btn--secondary" onClick={() => void create()}>Create a fresh link</button>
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
