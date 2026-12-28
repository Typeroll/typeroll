import { useEffect, useMemo, useState } from 'react';
import english from '../i18n/catalogs/en/core.json' with { type: 'json' };
import { clientTranslator, type Labels } from '../i18n/client';

// The organization switcher announces the switch on the page it lands on.
const SWITCHED_KEY = 'typeroll:organization-switched';

/**
 * Onboarding for a person whose active organization is gone (for example,
 * they were removed from it) but who still belongs to others: one plain
 * button per organization to continue there.
 */
export default function OrganizationContinue({ organizations, labels }: { organizations: Array<{ id: string; name: string }>; labels?: Labels | null }) {
  const t = useMemo(() => clientTranslator<keyof typeof english>(english, labels), [labels]);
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
      if (!response.ok) throw new Error(t('core.onboarding.continue.failed_reload'));
      try { sessionStorage.setItem(SWITCHED_KEY, org.name); } catch { /* Storage can be unavailable; the switch itself worked. */ }
      window.location.href = '/app';
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('core.onboarding.continue.failed'));
      setBusy('');
    }
  }

  return (
    <section className="stack" aria-labelledby="organization-continue-heading" data-organization-continue>
      <h2 id="organization-continue-heading" style={{ fontSize: '1rem', margin: 0 }}>{t('core.onboarding.continue.heading')}</h2>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
        {organizations.map((org) => (
          <button key={org.id} type="button" className="btn btn--secondary" disabled={!hydrated || !!busy} onClick={() => void open(org)}>
            {busy === org.id ? t('core.onboarding.continue.opening') : t('core.onboarding.continue.open', { name: org.name })}
          </button>
        ))}
      </div>
      {error && <p role="alert" style={{ color: 'var(--color-danger)', fontSize: '0.875rem' }}>{error}</p>}
    </section>
  );
}
