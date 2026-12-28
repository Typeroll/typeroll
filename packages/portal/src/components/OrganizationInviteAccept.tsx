import { useEffect, useMemo, useState } from 'react';
import english from '../i18n/catalogs/en/core.json' with { type: 'json' };
import { clientTranslator, type Labels } from '../i18n/client';

interface Props {
  token: string;
  /** Button text: "Join organization", or "Open <name>" for an existing member. */
  label: string;
  next?: string | null;
  /** The component's words in the person's interface language; English when left out. */
  labels?: Labels | null;
}

/** Redeems an organization invite for the signed-in person and opens the app in that organization. */
export default function OrganizationInviteAccept({ token, label, next, labels }: Props) {
  const t = useMemo(() => clientTranslator<keyof typeof english>(english, labels), [labels]);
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
      if (!res.ok || !data.ok) throw new Error(data.error ?? t('core.join.request_failed', { status: res.status }));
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
        {busy ? t('core.join.joining') : label}
      </button>
    </div>
  );
}
