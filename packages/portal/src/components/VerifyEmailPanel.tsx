import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import english from '../i18n/catalogs/en/core.json' with { type: 'json' };
import { clientTranslator, type Labels } from '../i18n/client';
import { around } from '../i18n/around';

interface Props {
  email: string;
  /** Sanitized same-origin continuation (invitation, MCP consent, app page). */
  next?: string | null;
  /** True when sign-up has just sent the first confirmation email. */
  sent?: boolean;
  /** The component's words in the person's interface language; English when left out. */
  labels?: Labels | null;
}

/** How often the page asks the server while it is visible, and for how long. */
export const CONFIRMATION_POLL_MS = 10_000;
export const CONFIRMATION_POLL_WINDOW_MS = 15 * 60_000;

/**
 * Confirming the address ends the sessions from before it. A password stays only when the link was
 * opened in the browser that signed up (lib/identity/portal-auth.ts).
 */
const SIGNED_OUT = 'core.verify_email.signed_out';

async function post(path: string, body: unknown = {}) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({})) as { verified?: boolean; error?: string };
  return { response, data };
}

/**
 * Only the server knows whether the address is confirmed, so the page asks it:
 * when it opens (also after the confirmation link brings the person back),
 * whenever the tab becomes visible again, and every few seconds while it is
 * visible. Once confirmed it continues without any action from the person.
 */
export default function VerifyEmailPanel({ email, next = null, sent = false, labels }: Props) {
  const t = useMemo(() => clientTranslator<keyof typeof english>(english, labels), [labels]);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [emailSent, setEmailSent] = useState(sent);
  const checking = useRef(false);
  const stopped = useRef(false);
  const startedAt = useRef(Date.now());

  const continueOn = useCallback(() => { stopped.current = true; window.location.href = next ?? '/app'; }, [next]);

  const check = useCallback(async () => {
    if (checking.current || stopped.current) return;
    checking.current = true;
    try {
      const { response, data } = await post('/api/auth/verification-status');
      if (response.ok && data.verified) { continueOn(); return; }
      if (response.status === 401) {
        stopped.current = true;
        setError(t(SIGNED_OUT));
      }
      // Not confirmed yet, rate limited or a transient failure: stay quiet and
      // ask again on the next tick or when the tab is shown.
    } catch { /* offline: the next tick tries again */ }
    finally { checking.current = false; }
  }, [continueOn, t]);

  useEffect(() => {
    setHydrated(true);
    void check();
    const onVisible = () => { if (document.visibilityState === 'visible') void check(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - startedAt.current > CONFIRMATION_POLL_WINDOW_MS) return;
      void check();
    }, CONFIRMATION_POLL_MS);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      window.clearInterval(timer);
    };
  }, [check]);

  async function send() {
    if (sending) return;
    setSending(true); setError(null); setNotice(null);
    try {
      const { response, data } = await post('/api/auth/verification-email', { next });
      if (data.verified) { continueOn(); return; }
      if (response.ok) {
        setEmailSent(true);
        startedAt.current = Date.now();
        setNotice(t('core.verify_email.sent_notice', { address: email }));
        return;
      }
      setError(response.status === 429
        ? t('core.auth_error.too_many')
        : response.status === 401 ? t(SIGNED_OUT)
        : t('core.verify_email.send_failed'));
    } catch {
      setError(t('core.auth_error.network'));
    } finally { setSending(false); }
  }

  const [beforeEmail, afterEmail] = around(t(emailSent ? 'core.verify_email.body_sent' : 'core.verify_email.body_unsent'), 'address');
  return (
    <div className="stack" data-verify-ready={hydrated ? 'true' : 'false'}>
      <p>
        {beforeEmail}<strong style={{ overflowWrap: 'anywhere' }}>{email || t('core.verify_email.your_account')}</strong>{afterEmail}
      </p>
      <p className="muted text-sm">{t('core.verify_email.limits')}</p>
      {notice && <p role="status">{notice}</p>}
      {error && <div role="alert" style={{ color: 'var(--color-danger)', fontSize: '0.875rem' }}>{error}</div>}
      <button type="button" className={emailSent ? 'btn btn--secondary' : 'btn'} style={{ width: '100%', justifyContent: 'center' }} disabled={!hydrated || sending} onClick={send}>
        {sending ? t('core.verify_email.sending') : emailSent ? t('core.verify_email.resend') : t('core.verify_email.send')}
      </button>
      <p className="muted text-sm">{t('core.verify_email.cant_find')}</p>
      <form method="POST" action="/api/auth/logout">
        <button type="submit" className="btn btn--ghost" style={{ width: '100%', justifyContent: 'center' }}>{t('core.common.sign_out')}</button>
      </form>
    </div>
  );
}
