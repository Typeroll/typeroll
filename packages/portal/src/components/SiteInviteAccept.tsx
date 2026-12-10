import { useEffect, useState } from 'react';

interface Props {
  token: string;
  siteName: string;
}

/** Accepts a site invite for the signed-in person and opens the site. */
export default function SiteInviteAccept({ token, siteName }: Props) {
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
      if (!res.ok || !data.url) throw new Error(data.error ?? `Request failed (${res.status})`);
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
        {busy ? 'Opening…' : `Open ${siteName}`}
      </button>
    </div>
  );
}
