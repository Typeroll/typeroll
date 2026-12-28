import { useEffect, useMemo, useState, useRef } from 'react';
import english from '../i18n/catalogs/en/core.json' with { type: 'json' };
import { clientTranslator, type Labels } from '../i18n/client';

type Tab = 'create' | 'join';

interface Props {
  next?: string | null;
  /** The installation is by invitation (ORGANIZATION_CREATION=invited): only joining is offered. */
  joinOnly?: boolean;
  /** The component's words in the person's interface language; English when left out. */
  labels?: Labels | null;
}

export default function OnboardingForm({ next, joinOnly = false, labels }: Props) {
  const t = useMemo(() => clientTranslator<keyof typeof english>(english, labels), [labels]);
  const [tab, setTab] = useState<Tab>(joinOnly ? 'join' : 'create');

  // Create org state
  const [orgName, setOrgName] = useState('');
  const creationKey = useRef<{ name: string; key: string } | null>(null);

  // Join state
  const [inviteInput, setInviteInput] = useState('');

  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (creationKey.current?.name !== orgName.trim()) {
        let saved: { name?: string; key?: string } | null = null;
        try { saved = JSON.parse(sessionStorage.getItem('typeroll-organization-creation') ?? 'null'); } catch { /* Storage may be unavailable. */ }
        creationKey.current = { name: orgName.trim(), key: saved?.name === orgName.trim() && typeof saved.key === 'string' ? saved.key : crypto.randomUUID() };
        try { sessionStorage.setItem('typeroll-organization-creation', JSON.stringify(creationKey.current)); } catch { /* The in-memory key still protects retries. */ }
      }
      const res = await fetch('/api/orgs/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': creationKey.current.key },
        body: JSON.stringify({ name: orgName }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string; };
      if (!res.ok) throw new Error(data.error ?? t('core.onboarding.form.request_failed', { status: res.status }));
      try { sessionStorage.removeItem('typeroll-organization-creation'); } catch { /* No persistent storage. */ }
      window.location.href = next ?? '/app';
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleJoin(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await fetch('/api/orgs/invite/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: inviteInput }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string; };
      if (!res.ok) throw new Error(data.error ?? t('core.onboarding.form.request_failed', { status: res.status }));
      window.location.href = next ?? '/app';
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      {/* Tab switcher */}
      {!joinOnly && <div style={{ display: 'flex', gap: '0.5rem', borderBottom: '1px solid var(--color-border)', paddingBottom: '0.75rem' }}>
        <button
          type="button"
          disabled={busy || !hydrated}
          onClick={() => { setTab('create'); setError(null); }}
          style={{
            background: 'none',
            border: 'none',
            cursor: 'pointer',
            padding: '0.375rem 0.75rem',
            fontWeight: tab === 'create' ? 600 : 400,
            borderBottom: tab === 'create' ? '2px solid var(--color-primary)' : '2px solid transparent',
            color: tab === 'create' ? 'var(--color-primary)' : 'var(--color-text-muted)',
          }}
        >
          {t('core.onboarding.form.tab_create')}
        </button>
        <button
          type="button"
          disabled={busy || !hydrated}
          onClick={() => { setTab('join'); setError(null); }}
          style={{
            background: 'none',
            border: 'none',
            cursor: 'pointer',
            padding: '0.375rem 0.75rem',
            fontWeight: tab === 'join' ? 600 : 400,
            borderBottom: tab === 'join' ? '2px solid var(--color-primary)' : '2px solid transparent',
            color: tab === 'join' ? 'var(--color-primary)' : 'var(--color-text-muted)',
          }}
        >
          {t('core.onboarding.form.tab_join')}
        </button>
      </div>}

      {/* Create org tab */}
      {tab === 'create' && (
        <form onSubmit={handleCreate} className="stack">
          <p className="muted text-sm">
            {t('core.onboarding.form.create_intro')}
          </p>
          <div className="field">
            <label htmlFor="org-name">{t('core.onboarding.form.org_name')}</label>
            <input
              disabled={busy || !hydrated}
              id="org-name"
              type="text"
              required
              maxLength={80}
              placeholder={t('core.onboarding.form.org_placeholder')}
              value={orgName}
              onChange={(e) => setOrgName(e.target.value)}
              autoComplete="organization"
            />
          </div>
          {error && (
            <div style={{ color: 'var(--color-danger)', fontSize: '0.875rem' }}>{error}</div>
          )}
          <button
            type="submit"
            disabled={busy || !hydrated}
            className="btn"
            style={{ width: '100%', justifyContent: 'center' }}
          >
            {busy ? t('core.onboarding.form.creating') : t('core.onboarding.form.tab_create')}
          </button>
        </form>
      )}

      {/* Join tab */}
      {tab === 'join' && (
        <form onSubmit={handleJoin} className="stack">
          <p className="muted text-sm">
            {t('core.onboarding.form.join_intro')}
          </p>
          <div className="field">
            <label htmlFor="invite-input">{t('core.onboarding.form.invite_label')}</label>
            <input
              disabled={busy || !hydrated}
              id="invite-input"
              type="text"
              required
              placeholder={t('core.onboarding.form.invite_placeholder')}
              value={inviteInput}
              onChange={(e) => setInviteInput(e.target.value)}
              autoComplete="off"
            />
          </div>
          {error && (
            <div style={{ color: 'var(--color-danger)', fontSize: '0.875rem' }}>{error}</div>
          )}
          <button
            type="submit"
            disabled={busy || !hydrated}
            className="btn"
            style={{ width: '100%', justifyContent: 'center' }}
          >
            {busy ? t('core.onboarding.form.joining') : t('core.onboarding.form.join')}
          </button>
        </form>
      )}
    </div>
  );
}
