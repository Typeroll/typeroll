import { useState } from 'react';

export default function SharePreviewLink({ siteId, versionId }: { siteId: string; versionId: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false), [url, setUrl] = useState(''), [error, setError] = useState('');
  async function create(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError(''); setUrl('');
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
      {url && <div role="status"><p>Link ready. Expires in four hours.</p><a href={url} target="_blank" rel="noopener noreferrer" style={{ overflowWrap: 'anywhere' }}>Open shared preview</a><input aria-label="Preview link" readOnly value={url} onFocus={event => event.currentTarget.select()} style={{ width: '100%', marginTop: '.75rem' }} /></div>}
    </form>}
  </div>;
}
