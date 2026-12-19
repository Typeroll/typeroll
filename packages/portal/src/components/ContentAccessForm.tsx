// The content types one limited person may change on a site, while an external
// access provider decides access (settings/people/{userId}).

import { useEffect, useState } from 'react';
import { ContentTypeChecks, type ContentTypeOption } from './ContentTypeChoice';

interface Props { siteId: string; userId: string; options: ContentTypeOption[]; initial: string[]; backHref: string }

export default function ContentAccessForm({ siteId, userId, options, initial, backHref }: Props) {
  const [types, setTypes] = useState(initial);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setReady(true), []);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!types.length) { setError('Choose at least one content type.'); return; }
    setBusy(true); setError(null);
    try {
      const response = await fetch(`/api/sites/${encodeURIComponent(siteId)}/content-access/${encodeURIComponent(userId)}`, {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content_types: types }),
      });
      const body = await response.json().catch(() => null) as { error?: unknown } | null;
      if (response.ok) { window.location.assign(backHref); return; }
      setError(typeof body?.error === 'string' ? body.error : 'The choice could not be saved. Try again.');
    } catch { setError('The choice could not be saved. Try again.'); }
    setBusy(false);
  }

  return (
    <form className="card stack" onSubmit={save} data-content-access-form>
      <ContentTypeChecks options={options} value={types} onChange={setTypes} idPrefix="content-access" legend="May change" disabled={!ready || busy} />
      <p className="muted text-sm" style={{ margin: 0 }}>They can upload images for these pages and read the rest of the site.</p>
      {error && <p role="alert" style={{ color: 'var(--color-danger)', margin: 0 }}>{error}</p>}
      <div className="row">
        <button type="submit" className="btn" disabled={!ready || busy}>{busy ? 'Saving…' : 'Save'}</button>
        <a className="btn btn--secondary" href={backHref}>Cancel</a>
      </div>
    </form>
  );
}
