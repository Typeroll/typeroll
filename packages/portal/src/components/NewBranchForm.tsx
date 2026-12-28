import { useId, useRef, useState } from 'react';
import { rememberVersion } from './site-version-cookie';
import { clientTranslator, type Labels } from '../i18n/client';
import english from '../i18n/catalogs/en/site.json' with { type: 'json' };

interface Props {
  siteId: string;
  /** The version the branch starts from. */
  base: { id: string; name: string };
  /** The page that opened the form: Cancel goes there, and so does the new branch. */
  returnTo: string;
  /** The component's words in the person's interface language; English when left out. */
  labels?: Labels;
}

/** Create a branch, then show the page the person came from on it. */
export default function NewBranchForm({ siteId, base, returnTo, labels }: Props) {
  const t = clientTranslator(english, labels);
  // The version's name is set in bold where the sentence first names it.
  const [before = '', after = ''] = t('site.branches.starts_from').split('{start}').map(part => part.replaceAll('{base}', base.name));
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function create(event: React.FormEvent) {
    event.preventDefault();
    const refuse = (message: string) => { setError(message); setBusy(false); input.current?.focus(); };
    if (!name.trim()) { refuse(t('site.branches.name_required')); return; }
    setBusy(true); setError('');
    try {
      const response = await fetch(`/api/sites/${encodeURIComponent(siteId)}/versions`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name.trim(), base: base.id }),
      });
      const body = await response.json().catch(() => null) as { version?: { id: string }; error?: string } | null;
      if (!response.ok || !body?.version) { refuse(body?.error ?? t('site.branches.create_failed')); return; }
      rememberVersion(body.version.id);
      // Replaces the form: Back does not return to a form that is done.
      window.location.replace(returnTo);
    } catch { refuse(t('site.branches.create_failed_connection')); }
  }

  return <form className="card stack form-page" onSubmit={event => void create(event)} noValidate>
    <p>{before}<strong data-branch-base>{base.name}</strong>{after}</p>
    <div className="field">
      <label htmlFor={`${id}-name`}>{t('site.common.name')}</label>
      <input ref={input} id={`${id}-name`} name="name" value={name} disabled={busy} maxLength={80} autoComplete="off" autoFocus
        aria-invalid={error ? true : undefined} aria-describedby={`${id}-help${error ? ` ${id}-error` : ''}`}
        onChange={event => { setName(event.target.value); setError(''); }} />
      {error && <p id={`${id}-error`} className="form-page__error" role="alert">{error}</p>}
      <p id={`${id}-help`} className="muted text-sm">{t('site.branches.name_example')}</p>
    </div>
    <div className="form-page__actions">
      <button type="submit" className="btn" disabled={busy}>{busy ? t('site.branches.creating') : t('site.branches.create')}</button>
      <a className="btn btn--secondary" href={returnTo}>{t('site.common.cancel')}</a>
    </div>
  </form>;
}
