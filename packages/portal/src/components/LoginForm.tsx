import { useEffect, useMemo, useState } from 'react';
import english from '../i18n/catalogs/en/core.json' with { type: 'json' };
import { clientTranslator, type Labels } from '../i18n/client';
import { translatedAuthError } from './auth-error-label';

type Mode = 'signin' | 'signup' | 'reset';

interface Props {
  next?: string | null;
  /** `login?mode=signup` opens account creation directly. */
  initialMode?: 'signin' | 'signup';
  /** Shown only when the deployment configured a GitHub OAuth App. */
  githubSignIn?: boolean;
  /**
   * The deployment's OpenID Connect provider ("Continue with …"), when configured. `signUp`
   * (OIDC_SIGNIN_SIGNUP=on) also offers "Create an account with …" at the provider.
   */
  externalSignIn?: { providerId: string; name: string; signUp?: boolean } | null;
  /** False when the deployment turned password sign-in off: no password form. */
  passwordSignIn?: boolean;
  /** False when the deployment turned password sign-up off. */
  passwordSignUp?: boolean;
  /** Message for a failed provider sign-in (`/login?error=…`). */
  initialError?: string | null;
  /** The component's words in the person's interface language; English when left out. */
  labels?: Labels | null;
}

interface AuthResult { user?: { emailVerified?: boolean }; url?: string; redirect?: boolean }

/** POST to a Better Auth endpoint; throws `{ code, status }` on failure. */
async function authPost(path: string, body: Record<string, unknown>): Promise<AuthResult> {
  let response: Response;
  try {
    response = await fetch(`/api/auth${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    });
  } catch {
    throw { code: 'NETWORK' };
  }
  const data = await response.json().catch(() => ({})) as AuthResult & { code?: string };
  if (!response.ok) throw { code: data.code, status: response.status };
  return data;
}

function verifyEmailPath(next: string | null, sent: boolean): string {
  const params = new URLSearchParams();
  if (next) params.set('next', next);
  if (sent) params.set('sent', '1');
  const query = params.toString();
  return `/verify-email${query ? `?${query}` : ''}`;
}

export default function LoginForm({ next = null, initialMode = 'signin', githubSignIn = false, externalSignIn = null, passwordSignIn = true, passwordSignUp = true, initialError = null, labels }: Props) {
  const t = useMemo(() => clientTranslator<keyof typeof english>(english, labels), [labels]);
  const providerSignUp = !!externalSignIn?.signUp;
  const signUpOffered = (passwordSignIn && passwordSignUp) || providerSignUp;
  const [mode, setMode] = useState<Mode>(signUpOffered ? initialMode : 'signin');
  const [name, setName] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(initialError);
  const [busy, setBusy] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  // Account creation without password sign-up happens at the provider only.
  const showPasswordForm = passwordSignIn && (mode !== 'signup' || passwordSignUp);

  useEffect(() => { setHydrated(true); }, []);

  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(translatedAuthError(t, e));
    } finally {
      setBusy(false);
    }
  }

  async function handleGithub() {
    await run(async () => {
      // Sign-in reads the person's email addresses only. Publishing uses the
      // Organization's GitHub App installation, never this sign-in.
      const result = await authPost('/sign-in/social', {
        provider: 'github',
        callbackURL: next ?? '/app',
        errorCallbackURL: `/login${next ? `?next=${encodeURIComponent(next)}` : ''}`,
      });
      if (!result.url) throw { code: 'GITHUB' };
      window.location.href = result.url;
    });
  }

  async function handleExternal(provider: { providerId: string }, signUp = false) {
    await run(async () => {
      // The error page names the provider, so /login can say which one failed.
      const params = new URLSearchParams({ ...signUp ? { mode: 'signup' } : {}, provider: provider.providerId });
      if (next) params.set('next', next);
      const result = await authPost('/sign-in/social', {
        provider: provider.providerId,
        callbackURL: next ?? '/app',
        errorCallbackURL: `/login?${params}`,
        // OpenID Connect Prompt Create: the provider's sign-up page instead of its sign-in page.
        ...signUp ? { additionalParams: { prompt: 'create' } } : {},
      });
      if (!result.url) throw { code: 'PROVIDER' };
      window.location.href = result.url;
    });
  }

  async function handleEmail(e: React.FormEvent) {
    e.preventDefault();
    await run(async () => {
      const address = email.trim();
      if (mode === 'reset') {
        await authPost('/request-password-reset', { email: address, redirectTo: '/reset-password' });
        setNotice(t('core.login.form.reset_sent'));
        return;
      }
      if (mode === 'signup') {
        if (!name.trim()) { setError(t('core.login.form.enter_name')); return; }
        // The answer is the same whether or not the address already has an
        // account, and starts no session: a new account gets a confirmation
        // link that signs it in, an existing one a note to sign in or reset.
        await authPost('/sign-up/email', { name: name.trim(), email: address, password, callbackURL: verifyEmailPath(next, false) });
        setMode('signin');
        setPassword('');
        setNotice(t('core.login.form.check_email', { address }));
        return;
      }
      const result = await authPost('/sign-in/email', { email: address, password, rememberMe: true });
      window.location.href = result.user?.emailVerified === false ? verifyEmailPath(next, false) : next ?? '/app';
    });
  }

  return (
    <div className="stack">
      <h2 style={{ fontSize: '1.125rem' }}>{mode === 'signin' ? t('core.login.form.heading_signin') : mode === 'signup' ? t('core.login.form.heading_signup') : t('core.login.form.heading_reset')}</h2>
      {externalSignIn && mode === 'signup' && providerSignUp && (
        <button type="button" onClick={() => handleExternal(externalSignIn, true)} disabled={busy || !hydrated} className={showPasswordForm ? 'btn btn--secondary' : 'btn'} style={{ width: '100%', justifyContent: 'center' }}>
          {t('core.login.form.create_with', { provider: externalSignIn.name })}
        </button>
      )}
      {externalSignIn && mode === 'signup' && providerSignUp && !showPasswordForm && (
        <p className="muted text-sm">{t('core.login.form.create_with_note', { provider: externalSignIn.name })}</p>
      )}
      {externalSignIn && mode !== 'reset' && !(mode === 'signup' && providerSignUp) && (
        <button type="button" onClick={() => handleExternal(externalSignIn)} disabled={busy || !hydrated} className={passwordSignIn ? 'btn btn--secondary' : 'btn'} style={{ width: '100%', justifyContent: 'center' }}>
          {t('core.login.form.continue_with', { provider: externalSignIn.name })}
        </button>
      )}
      {githubSignIn && mode !== 'reset' && <>
        <button type="button" onClick={handleGithub} disabled={busy || !hydrated} className="btn btn--secondary" style={{ width: '100%', justifyContent: 'center' }}>
          {t('core.login.form.continue_with', { provider: 'GitHub' })}
        </button>
        <p className="muted text-sm">{t('core.login.form.github_note')}</p>
      </>}
      {(githubSignIn || externalSignIn) && showPasswordForm && mode !== 'reset' && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }} aria-hidden="true">
          <div style={{ flex: 1, height: 1, background: 'var(--color-border)' }} />
          <span className="muted text-sm">{t('core.login.form.or')}</span>
          <div style={{ flex: 1, height: 1, background: 'var(--color-border)' }} />
        </div>
      )}
      {!showPasswordForm && <>
        {notice && <p role="status">{notice}</p>}
        {error && <div role="alert" style={{ color: 'var(--color-danger)', fontSize: '0.875rem' }}>{error}</div>}
        {!githubSignIn && !externalSignIn && <p className="muted text-sm">{t('core.login.form.no_provider')}</p>}
      </>}
      {showPasswordForm && <>
        <form onSubmit={handleEmail} className="stack" data-login-ready={hydrated ? 'true' : 'false'}>
          {mode === 'signup' && <>
            <p className="muted text-sm">{t('core.login.form.signup_intro')}</p>
            <div className="field"><label htmlFor="login-name">{t('core.login.form.your_name')}</label><input id="login-name" autoComplete="name" value={name} onChange={e => setName(e.target.value)} required maxLength={80} disabled={busy || !hydrated} /></div>
          </>}
          {mode === 'reset' && <p className="muted text-sm">{t('core.login.form.reset_intro')}</p>}
          <div className="field">
            <label htmlFor="login-email">{t('core.common.email')}</label>
            <input id="login-email" type="email" disabled={busy || !hydrated} required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
          </div>
          {mode !== 'reset' && <div className="field">
            <label htmlFor="login-password">{t('core.common.password')}</label>
            <input id="login-password" type="password" disabled={busy || !hydrated} required minLength={mode === 'signup' ? 12 : undefined} maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === 'signin' ? 'current-password' : 'new-password'} />
            {mode === 'signup' && <span className="muted text-sm">{t('core.password.hint')}</span>}
          </div>}
          {notice && <p role="status">{notice}</p>}
          {error && <div role="alert" style={{ color: 'var(--color-danger)', fontSize: '0.875rem' }}>{error}</div>}
          <button type="submit" disabled={busy || !hydrated} className="btn" style={{ width: '100%', justifyContent: 'center' }}>
            {mode === 'signin' ? t('core.login.form.heading_signin') : mode === 'reset' ? t('core.login.form.submit_reset') : t('core.login.form.submit_signup')}
          </button>
        </form>
      </>}
      {(signUpOffered || mode !== 'signin') && <button type="button" disabled={busy || !hydrated} onClick={() => { setMode(mode === 'signin' ? 'signup' : 'signin'); setError(null); setNotice(null); }} className="btn btn--ghost" style={{ width: '100%', justifyContent: 'center' }}>
        {mode === 'signin' ? t('core.login.form.to_signup') : t('core.login.form.to_signin')}
      </button>}
      {passwordSignIn && mode === 'signin' && <button type="button" className="btn btn--ghost" disabled={busy || !hydrated} onClick={() => { setMode('reset'); setError(null); setNotice(null); }}>{t('core.login.form.forgot')}</button>}
    </div>
  );
}
