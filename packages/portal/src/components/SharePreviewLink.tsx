import { useState } from 'react';

export default function SharePreviewLink({ siteId, versionId }: { siteId: string; versionId: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false), [url, setUrl] = useState(''), [error, setError] = useState('');
  const [copied, setCopied] = useState(false), [copyFailed, setCopyFailed] = useState(false);
  async function copy() {
    setCopyFailed(false);
    try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    catch { setCopied(false); setCopyFailed(true); }
  }
  async function create(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError(''); setUrl(''); setCopied(false); setCopyFailed(false);
    try {
      const response = await fetch(`/api/sites/${encodeURIComponent(siteId)}/preview-link?version=${encodeURIComponent(versionId)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not create the preview link.');
      setUrl(new URL(result.url, window.location.origin).href);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not create the preview link.'); }
    finally { setBusy(false); }
  }
  return <div className="card" style={{ marginBlock: '1rem' }}>
    <button type="button" className="btn btn--secondary" aria-expanded={open} onClick={() => setOpen(!open)}>Share a preview</button>
    {open && <form onSubmit={create} className="stack" style={{ marginTop: '1rem', maxWidth: '44rem' }}>
      <p>Anyone with the link can review this version for four hours. Search engines cannot index it.</p>
      <p>Forms are simulated: nothing is saved or sent.</p>
      <div><button type="submit" className="btn" disabled={busy}>{busy ? 'Creating link…' : 'Create review link'}</button></div>
      {error && <p role="alert">{error}</p>}
      {url && <div role="status" className="stack"><p>Link ready. Expires in four hours.</p>
        <div className="share-preview__link">
          <input className="share-preview__address" aria-label="Preview link" readOnly value={url} onFocus={event => event.currentTarget.select()} />
          <button type="button" className="btn btn--secondary" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy link'}</button>
        </div>
        {copyFailed && <p role="alert">Could not copy. Select the link and copy it yourself.</p>}
        <a href={url} target="_blank" rel="noopener noreferrer" style={{ overflowWrap: 'anywhere' }}>Open shared preview</a>
      </div>}
    </form>}
    <style>{`
      .share-preview__link { display: flex; flex-wrap: wrap; gap: .5rem; align-items: stretch; min-width: 0; }
      .share-preview__address { flex: 1 1 16rem; min-width: 0; box-sizing: border-box; padding: .5rem .75rem; font: inherit; font-size: .875rem; color: var(--color-text); background: var(--color-bg); border: 1px solid var(--color-border); border-radius: var(--radius-md); text-overflow: ellipsis; }
      .share-preview__link .btn { min-height: 44px; }
    `}</style>
  </div>;
}
