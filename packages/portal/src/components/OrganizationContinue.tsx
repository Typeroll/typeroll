import { useEffect, useState } from 'react';

// The organization switcher announces the switch on the page it lands on.
const SWITCHED_KEY = 'typeroll:organization-switched';

/**
 * Onboarding for a person whose active organization is gone (for example,
 * they were removed from it) but who still belongs to others: one plain
 * button per organization to continue there.
 */
export default function OrganizationContinue({ organizations }: { organizations: Array<{ id: string; name: string }> }) {
  const [hydrated, setHydrated] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  useEffect(() => setHydrated(true), []);

  async function open(org: { id: string; name: string }) {
    setBusy(org.id);
    setError('');
    try {
      const response = await fetch('/api/orgs/switch', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ orgId: org.id }),
      });
      if (!response.ok) throw new Error('Could not open the organization. Reload and try again.');
      try { sessionStorage.setItem(SWITCHED_KEY, org.name); } catch { /* Storage can be unavailable; the switch itself worked. */ }
      window.location.href = '/app';
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not open the organization.');
      setBusy('');
    }
  }

  return (
    <section className="stack" aria-labelledby="organization-continue-heading" data-organization-continue>
      <h2 id="organization-continue-heading" style={{ fontSize: '1rem', margin: 0 }}>Continue in an organization you belong to</h2>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
        {organizations.map((org) => (
          <button key={org.id} type="button" className="btn btn--secondary" disabled={!hydrated || !!busy} onClick={() => void open(org)}>
            {busy === org.id ? 'Opening…' : `Open ${org.name}`}
          </button>
        ))}
      </div>
      {error && <p role="alert" style={{ color: 'var(--color-danger)', fontSize: '0.875rem' }}>{error}</p>}
    </section>
  );
}
