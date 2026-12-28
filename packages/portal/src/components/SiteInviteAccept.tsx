import { useEffect, useMemo, useState } from 'react';
import english from '../i18n/catalogs/en/core.json' with { type: 'json' };
import { clientTranslator, type Labels } from '../i18n/client';

interface Props {
  token: string;
  siteName: string;
  /** The component's words in the person's interface language; English when left out. */
  labels?: Labels | null;
}

/** Accepts a site invite for the signed-in person and opens the site. */
export default function SiteInviteAccept({ token, siteName, labels }: Props) {
  const t = useMemo(() => clientTranslator<keyof typeof english>(english, labels), [labels]);
  const [hydrated, setHydrated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setHydrated(true), []);

  async function accept() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/site-invites/accept', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!res.ok || !data.url) throw new Error(data.error ?? t('core.join.request_failed', { status: res.status }));
      window.location.href = data.url;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      {error && <div role="alert" style={{ color: 'var(--color-danger)', fontSize: '0.875rem' }}>{error}</div>}
      <button type="button" className="btn" disabled={busy || !hydrated} onClick={accept} style={{ width: '100%', justifyContent: 'center' }} data-accept-site-invite>
        {busy ? t('core.join.opening') : t('core.join.open', { name: siteName })}
      </button>
    </div>
  );
}
