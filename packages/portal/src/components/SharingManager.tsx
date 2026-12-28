// Manage cross-org shares for a single site. Renders the current grants,
// the "Grant access to another organization" form, and per-row actions
// (change permission, revoke). Owner-org admins only — the API gates with
// requirePermission('admin') and would 403 if a write-shared user reached
// this UI, but the settings page also withholds the link from non-admins.

import { useEffect, useMemo, useRef, useState } from 'react';
import english from '../i18n/catalogs/en/site.json' with { type: 'json' };
import { clientTranslator, type Labels } from '../i18n/client';
import { Share2, Trash2 } from 'lucide-react';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';

type SharePermission = 'read' | 'write' | 'admin';

interface ShareRow {
  id: string;
  site_id: string;
  owner_org_id: string;
  shared_with_org_id: string;
  permission: SharePermission;
  created_at: number;
  created_by: string;
  revoked_at?: number | null;
  label?: string;
  /** pending until the recipient organization accepts; then accepted, or declined. */
  state?: 'pending' | 'accepted' | 'declined' | 'revoked';
}

interface Props {
  siteId: string;
  initialShares: ShareRow[];
  /** The component's words in the person's interface language (labelsFor(language, 'site.sharing.', 'site.common.')); English when left out. */
  labels?: Labels;
}

export default function SharingManager({ siteId, initialShares, labels }: Props) {
  const t = useMemo(() => clientTranslator(english, labels), [labels]);
  // Dates follow the person's language; the browser's own without labels, as before.
  const locale = labels?.language;
  const [shares, setShares] = useState<ShareRow[]>(initialShares);
  const [creating, setCreating] = useState(false);
  const [orgInput, setOrgInput] = useState('');
  const [orgInputMode, setOrgInputMode] = useState<'slug' | 'id'>('slug');
  const [permission, setPermission] = useState<SharePermission>('write');
  const [label, setLabel] = useState('');
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (creating) inputRef.current?.focus();
  }, [creating]);

  async function createShare(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const trimmed = orgInput.trim();
    if (!trimmed) return;
    try {
      const body: Record<string, string> = { permission };
      if (orgInputMode === 'slug') body.org_slug = trimmed;
      else body.org_id = trimmed;
      if (label.trim()) body.label = label.trim();
      const res = await fetch(`/api/sites/${siteId}/shares`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? t('site.sharing.create_failed_status', { status: res.status }));
      setShares((existing) => [data.share, ...existing]);
      setOrgInput('');
      setLabel('');
      setCreating(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : t('site.sharing.create_failed'));
    }
  }

  async function changePermission(shareId: string, newPerm: SharePermission) {
    try {
      const res = await fetch(`/api/sites/${siteId}/shares/${shareId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ permission: newPerm }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? t('site.sharing.update_failed_status', { status: res.status }));
      setShares((existing) =>
        existing.map((s) => (s.id === shareId ? { ...s, permission: newPerm } : s)),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : t('site.sharing.update_failed'));
    }
  }

  async function revoke(shareId: string, label: string) {
    if (!await confirmInPage(dangerConfirmation(t('site.sharing.revoke_confirm_title', { name: label }), t('site.sharing.revoke_confirm_body'), t('site.sharing.revoke_access')))) return;
    try {
      const res = await fetch(`/api/sites/${siteId}/shares/${shareId}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(t('site.sharing.revoke_failed_status', { status: res.status }));
      const revokedAt = Date.now();
      setShares((existing) =>
        existing.map((s) => (s.id === shareId ? { ...s, revoked_at: revokedAt, state: 'revoked' as const } : s)),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : t('site.sharing.revoke_failed'));
    }
  }

  const active = shares.filter((s) => !s.revoked_at);
  const revoked = shares.filter((s) => !!s.revoked_at);

  return (
    <div className="stack">
      <div className="card stack">
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <h2 style={{ fontSize: '1.125rem', margin: 0 }}>{t('site.sharing.heading')}</h2>
            <p className="muted text-sm" style={{ margin: '0.25rem 0 0' }}>
              {t('site.sharing.lead')}
            </p>
          </div>
          {!creating && (
            <button type="button" className="btn" onClick={() => setCreating(true)}>
              <Share2 size={14} /> {t('site.sharing.grant_access')}
            </button>
          )}
        </div>

        {creating && (
          <form className="stack" onSubmit={createShare}>
            <div className="row" style={{ gap: '0.5rem', alignItems: 'flex-end' }}>
              <div className="field" style={{ flex: 1, margin: 0 }}>
                <label>{t(orgInputMode === 'slug' ? 'site.sharing.org_slug_label' : 'site.sharing.org_id_label')}</label>
                <input
                  ref={inputRef}
                  value={orgInput}
                  onChange={(e) => setOrgInput(e.target.value)}
                  placeholder={orgInputMode === 'slug' ? 'acme-corp' : 'org_id'}
                />
              </div>
              <div className="field" style={{ margin: 0 }}>
                <label>{t('site.sharing.lookup_by')}</label>
                <select
                  value={orgInputMode}
                  onChange={(e) => setOrgInputMode(e.target.value as 'slug' | 'id')}
                >
                  <option value="slug">{t('site.sharing.slug')}</option>
                  <option value="id">{t('site.sharing.org_id')}</option>
                </select>
              </div>
              <div className="field" style={{ margin: 0 }}>
                <label>{t('site.sharing.permission')}</label>
                <select value={permission} onChange={(e) => setPermission(e.target.value as SharePermission)}>
                  <option value="read">{t('site.common.read')}</option>
                  <option value="write">{t('site.common.write')}</option>
                  <option value="admin">{t('site.common.admin')}</option>
                </select>
              </div>
            </div>
            <div className="field" style={{ margin: 0 }}>
              <label>{t('site.sharing.label_optional')}</label>
              <input
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={t('site.sharing.label_placeholder')}
              />
            </div>
            <div className="row" style={{ gap: '0.5rem' }}>
              <button type="submit" className="btn">{t('site.sharing.grant')}</button>
              <button
                type="button"
                onClick={() => {
                  setCreating(false);
                  setOrgInput('');
                  setLabel('');
                  setError(null);
                }}
              >
                {t('site.common.cancel')}
              </button>
            </div>
          </form>
        )}

        {error && <p className="text-sm" style={{ color: 'var(--color-danger)' }}>{error}</p>}

        {shares.length === 0 && !creating && (
          <p className="muted text-sm" style={{ margin: 0 }}>
            {t('site.sharing.empty')}
          </p>
        )}

        {active.length > 0 && (
          <ul className="shares">
            {active.map((s) => (
              <li key={s.id} className="shares__row">
                <div className="shares__main">
                  <div className="shares__name">
                    {s.label ?? <code>{s.shared_with_org_id}</code>}
                  </div>
                  <div className="shares__meta muted text-sm">
                    {t('site.sharing.org')} <code>{s.shared_with_org_id}</code>
                    {' · '}{t(s.state === 'pending' ? 'site.sharing.offered' : 'site.sharing.granted', { date: new Date(s.created_at).toLocaleDateString(locale) })}
                    {s.state === 'pending' && <>{' · '}<span data-share-state="pending">{t('site.sharing.pending')}</span></>}
                  </div>
                </div>
                <select
                  value={s.permission}
                  onChange={(e) => changePermission(s.id, e.target.value as SharePermission)}
                  className="shares__perm"
                >
                  <option value="read">{t('site.common.read')}</option>
                  <option value="write">{t('site.common.write')}</option>
                  <option value="admin">{t('site.common.admin')}</option>
                </select>
                <button
                  type="button"
                  className="shares__revoke"
                  onClick={() => revoke(s.id, s.label ?? s.shared_with_org_id)}
                  title={t('site.sharing.revoke_tooltip')}
                >
                  <Trash2 size={14} />
                </button>
              </li>
            ))}
          </ul>
        )}

        {revoked.length > 0 && (
          <details>
            <summary className="muted text-sm">{t('site.sharing.revoked_summary', { count: revoked.length })}</summary>
            <ul className="shares">
              {revoked.map((s) => (
                <li key={s.id} className="shares__row shares__row--revoked">
                  <div className="shares__main">
                    <div className="shares__name">
                      {s.label ?? <code>{s.shared_with_org_id}</code>}
                    </div>
                    <div className="shares__meta muted text-sm">
                      <span>{t(`site.common.${s.permission}`)}</span>
                      {' · '}{t(s.state === 'declined' ? 'site.sharing.declined' : 'site.sharing.revoked')}{' '}
                      {s.revoked_at && new Date(s.revoked_at).toLocaleString(locale)}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>

      <style>{styles}</style>
    </div>
  );
}

const styles = `
.shares { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.5rem; }
.shares__row {
  display: flex; align-items: center; gap: 0.75rem;
  padding: 0.6rem 0.75rem;
  border: 1px solid var(--color-border); border-radius: var(--radius-md);
  background: var(--color-bg);
}
.shares__row--revoked { opacity: 0.55; }
.shares__main { flex: 1; min-width: 0; }
.shares__name { font-weight: 500; }
.shares__meta { word-break: break-all; }
.shares__meta code { font-family: var(--font-mono); }
.shares__perm { padding: 0.25rem 0.5rem; }
.shares__revoke {
  background: none; border: 1px solid transparent; cursor: pointer;
  padding: 0.35rem 0.5rem; border-radius: var(--radius-sm);
  color: var(--color-text-muted);
}
.shares__revoke:hover { color: var(--color-danger); border-color: var(--color-danger); }
`;
