import { useEffect, useState } from 'react';

interface Props {
  token: string;
  /** Button text: "Join organization", or "Open <name>" for an existing member. */
  label: string;
  next?: string | null;
}

/** Redeems an organization invite for the signed-in person and opens the app in that organization. */
export default function OrganizationInviteAccept({ token, label, next }: Props) {
  const [hydrated, setHydrated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setHydrated(true), []);

  async function join() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/orgs/invite/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
      window.location.href = next ?? '/app';
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      {error && <div role="alert" style={{ color: 'var(--color-danger)', fontSize: '0.875rem' }}>{error}</div>}
      <button type="button" className="btn" disabled={busy || !hydrated} onClick={join} style={{ width: '100%', justifyContent: 'center' }} data-join-organization>
        {busy ? 'Joining…' : label}
      </button>
    </div>
  );
}
