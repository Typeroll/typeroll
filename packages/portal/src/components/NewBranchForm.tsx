import { useId, useRef, useState } from 'react';
import { rememberVersion } from './site-version-cookie';

interface Props {
  siteId: string;
  /** The version the branch starts from. */
  base: { id: string; name: string };
  /** The page that opened the form: Cancel goes there, and so does the new branch. */
  returnTo: string;
}

/** Create a branch, then show the page the person came from on it. */
export default function NewBranchForm({ siteId, base, returnTo }: Props) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function create(event: React.FormEvent) {
    event.preventDefault();
    const refuse = (message: string) => { setError(message); setBusy(false); input.current?.focus(); };
    if (!name.trim()) { refuse('Enter a name for the branch.'); return; }
    setBusy(true); setError('');
    try {
      const response = await fetch(`/api/sites/${encodeURIComponent(siteId)}/versions`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name.trim(), base: base.id }),
      });
      const body = await response.json().catch(() => null) as { version?: { id: string }; error?: string } | null;
      if (!response.ok || !body?.version) { refuse(body?.error ?? 'Could not create the branch. Try again.'); return; }
      rememberVersion(body.version.id);
      // Replaces the form: Back does not return to a form that is done.
      window.location.replace(returnTo);
    } catch { refuse('Could not create the branch. Check your connection and try again.'); }
  }

  return <form className="card stack form-page" onSubmit={event => void create(event)} noValidate>
    <p>Starts from <strong data-branch-base>{base.name}</strong>. The branch shows the content of {base.name} until you change something on it. {base.name} stays as it is, and search engines are kept away from the branch.</p>
    <div className="field">
      <label htmlFor={`${id}-name`}>Name</label>
      <input ref={input} id={`${id}-name`} name="name" value={name} disabled={busy} maxLength={80} autoComplete="off" autoFocus
        aria-invalid={error ? true : undefined} aria-describedby={`${id}-help${error ? ` ${id}-error` : ''}`}
        onChange={event => { setName(event.target.value); setError(''); }} />
      {error && <p id={`${id}-error`} className="form-page__error" role="alert">{error}</p>}
      <p id={`${id}-help`} className="muted text-sm">For example “Spring redesign” or “Pricing test”.</p>
    </div>
    <div className="form-page__actions">
      <button type="submit" className="btn" disabled={busy}>{busy ? 'Creating…' : 'Create branch'}</button>
      <a className="btn btn--secondary" href={returnTo}>Cancel</a>
    </div>
  </form>;
}
