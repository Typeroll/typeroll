import { useEffect, useMemo, useState } from 'react';
import english from '../i18n/catalogs/en/core.json' with { type: 'json' };
import { clientTranslator, type Labels } from '../i18n/client';
import { translatedAuthError } from './auth-error-label';

interface Props {
  /** The reset token from the emailed link, or null when the link was invalid. */
  token: string | null;
  /** The component's words in the person's interface language; English when left out. */
  labels?: Labels | null;
}

/** Choose a new password. A successful reset signs the person out everywhere. */
export default function ResetPasswordForm({ token, labels }: Props) {
  const t = useMemo(() => clientTranslator<keyof typeof english>(english, labels), [labels]);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(token ? null : t('core.auth_error.link_expired'));
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => { setHydrated(true); }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !token) return;
    setBusy(true); setError(null);
    try {
      const response = await fetch('/api/auth/reset-password', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ token, newPassword: password }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({})) as { code?: string };
        throw { code: data.code, status: response.status };
      }
      setDone(true);
    } catch (e) {
      setError(translatedAuthError(t, e));
    } finally { setBusy(false); }
  }

  if (done) return (
    <div className="stack">
      <p role="status">{t('core.reset_password.done')}</p>
      <a className="btn" href="/login" style={{ justifyContent: 'center' }}>{t('core.common.sign_in')}</a>
    </div>
  );

  return (
    <form onSubmit={submit} className="stack" data-reset-ready={hydrated ? 'true' : 'false'}>
      <div className="field">
        <label htmlFor="reset-password">{t('core.reset_password.new_password')}</label>
        <input id="reset-password" type="password" autoComplete="new-password" required minLength={12} maxLength={128} value={password} onChange={e => setPassword(e.target.value)} disabled={busy || !hydrated || !token} />
        <span className="muted text-sm">{t('core.password.hint')}</span>
      </div>
      {error && <div role="alert" style={{ color: 'var(--color-danger)', fontSize: '0.875rem' }}>{error}</div>}
      <button type="submit" className="btn" style={{ width: '100%', justifyContent: 'center' }} disabled={busy || !hydrated || !token}>{t('core.reset_password.submit')}</button>
      {!token && <a className="btn btn--ghost" href="/login" style={{ justifyContent: 'center' }}>{t('core.reset_password.back_to_sign_in')}</a>}
    </form>
  );
}
