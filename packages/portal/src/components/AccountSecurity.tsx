// A person's own name, password and signed-in browsers (/app/settings/account).

import { useId, useState, type FormEvent } from 'react';
import type { AccountSessionView } from '../lib/account-security';
import { authErrorMessage } from '../lib/auth-errors';
import { confirmInPage, dangerConfirmation } from '../lib/confirm-dialog';
import { formatLocale, orgTranslator, type Labels } from './org-i18n';

const post = (url: string, body: unknown) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) });
const errorText = { color: 'var(--color-danger)', margin: 0 };

export function NameForm({ initialName, labels }: { initialName: string; labels?: Labels }) {
  const t = orgTranslator(labels);
  const FAILED = t('org.common.failed');
  const id = useId();
  const [name, setName] = useState(initialName);
  const [saved, setSaved] = useState(initialName);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setMessage(null);
    try {
      const response = await post('/api/account/name', { name });
      const body = await response.json().catch(() => ({})) as { name?: string; error?: string };
      if (!response.ok || !body.name) throw new Error(body.error ?? FAILED);
      setName(body.name); setSaved(body.name); setMessage({ error: false, text: t('org.account.name_saved') });
    } catch (error) { setMessage({ error: true, text: error instanceof Error ? error.message : FAILED }); }
    finally { setBusy(false); }
  }
  return (
    <form className="stack" onSubmit={submit}>
      <div className="field">
        <label htmlFor={id}>{t('org.account.name')}</label>
        <input id={id} value={name} maxLength={80} required autoComplete="name" onChange={event => setName(event.target.value)} />
      </div>
      {message && <p role={message.error ? 'alert' : 'status'} style={message.error ? errorText : { margin: 0 }}>{message.text}</p>}
      <div><button type="submit" className="btn" disabled={busy || !name.trim() || name.trim() === saved}>{busy ? t('org.common.saving') : t('org.account.save_name')}</button></div>
    </form>
  );
}

export function PasswordForm({ email, labels }: { email: string; labels?: Labels }) {
  const t = orgTranslator(labels);
  const FAILED = t('org.common.failed');
  const id = useId();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setMessage(null);
    try {
      const response = await post('/api/auth/change-password', { currentPassword: current, newPassword: next, revokeOtherSessions: true });
      if (!response.ok) {
        const { code } = await response.json().catch(() => ({})) as { code?: string };
        throw code === 'INVALID_PASSWORD' ? t('org.account.current_password_wrong') : authErrorMessage({ code, status: response.status });
      }
      setCurrent(''); setNext('');
      setMessage({ error: false, text: t('org.account.password_changed') });
    } catch (error) { setMessage({ error: true, text: typeof error === 'string' ? error : FAILED }); }
    finally { setBusy(false); }
  }
  return (
    <form className="stack" onSubmit={submit}>
      <input type="text" name="username" autoComplete="username" value={email} readOnly hidden />
      <div className="field">
        <label htmlFor={`${id}-current`}>{t('org.account.current_password')}</label>
        <input id={`${id}-current`} type="password" autoComplete="current-password" required maxLength={128} value={current} onChange={event => setCurrent(event.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={`${id}-new`}>{t('org.account.new_password')}</label>
        <input id={`${id}-new`} type="password" autoComplete="new-password" required minLength={12} maxLength={128} value={next} onChange={event => setNext(event.target.value)} />
        <span className="muted text-sm">{t('org.account.password_help')}</span>
      </div>
      {message && <p role={message.error ? 'alert' : 'status'} style={message.error ? errorText : { margin: 0 }}>{message.text}</p>}
      <div><button type="submit" className="btn" disabled={busy}>{busy ? t('org.account.changing') : t('org.account.change_password')}</button></div>
    </form>
  );
}

export function SessionList({ initial, labels }: { initial: AccountSessionView[]; labels?: Labels }) {
  const t = orgTranslator(labels);
  const FAILED = t('org.common.failed');
  const when = (value: string) => new Date(value).toLocaleString(formatLocale(labels?.language), { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
  const [sessions, setSessions] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const others = sessions.filter(session => !session.current);
  async function end(session: AccountSessionView | null) {
    if (!session && !await confirmInPage(dangerConfirmation(t('org.account.sign_out_others_title'), t('org.account.sign_out_others_text'), t('org.account.sign_out_others_confirm')))) return;
    setBusy(true); setError(null);
    try {
      const response = await post('/api/account/sessions', session ? { session_id: session.id } : { others: true });
      if (!response.ok) throw new Error((await response.json().catch(() => ({})) as { error?: string }).error ?? FAILED);
      setSessions(list => list.filter(entry => entry.current || (session !== null && entry.id !== session.id)));
    } catch (caught) { setError(caught instanceof Error ? caught.message : FAILED); }
    finally { setBusy(false); }
  }
  return (
    <div className="stack">
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {sessions.map(session => (
          <li key={session.id} className="row" style={{ justifyContent: 'space-between', gap: '0.75rem', padding: '0.6rem 0', borderTop: '1px solid var(--color-border)' }}>
            <div style={{ minWidth: 0 }}>
              <strong>{session.client}</strong>
              <div className="muted text-sm">{session.current ? t('org.account.this_browser') : t('org.account.signed_in_utc', { date: when(session.signed_in_at) })}</div>
            </div>
            {!session.current && <button type="button" className="btn btn--secondary" disabled={busy} aria-label={t('org.account.sign_out_client', { client: session.client })} onClick={() => void end(session)}>{t('org.account.sign_out')}</button>}
          </li>
        ))}
      </ul>
      {error && <p role="alert" style={errorText}>{error}</p>}
      {others.length > 1 && <div><button type="button" className="btn btn--secondary" disabled={busy} onClick={() => void end(null)}>{t('org.account.sign_out_everywhere_else')}</button></div>}
    </div>
  );
}
