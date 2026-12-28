// Create a personal API token for scripts. The token is shown once. Optional
// limits narrow it to some organizations, to reads, or to a period. Creating
// one after an older sign-in asks for the password in the same form.

import { useState } from 'react';
import PasswordConfirmation from './PasswordConfirmation';
import { asksForPassword } from '../lib/recent-sign-in';
import { orgTranslator, rich, type Labels } from './org-i18n';

interface Props { organizations: Array<{ id: string; name: string }>; labels?: Labels }

export default function PersonalApiToken({ organizations, labels }: Props) {
  const t = orgTranslator(labels);
  const [name, setName] = useState('');
  const [limitOrgs, setLimitOrgs] = useState(false);
  const [orgIds, setOrgIds] = useState<string[]>([]);
  const [readOnly, setReadOnly] = useState(false);
  const [expiry, setExpiry] = useState('');
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [askPassword, setAskPassword] = useState(false);
  const [password, setPassword] = useState('');

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/account/api-tokens', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, read_only: readOnly, expires_in_days: expiry ? Number(expiry) : null, ...(limitOrgs ? { organization_ids: orgIds } : {}), ...(askPassword ? { password } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? t('org.connections.token_failed_status', { status: res.status }));
        if (asksForPassword(data.code)) setAskPassword(true);
        setPassword('');
        return;
      }
      setToken(data.token);
      setAskPassword(false);
      setPassword('');
      setName('');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('org.connections.token_failed'));
    } finally {
      setBusy(false);
    }
  }

  const toggle = (id: string) => setOrgIds(ids => ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id]);

  return (
    <form onSubmit={create} className="card stack" aria-labelledby="api-token-heading">
      <h2 id="api-token-heading" style={{ fontSize: '1.125rem' }}>{t('org.connections.token_heading')}</h2>
      <p className="text-sm muted">
        {rich(t('org.connections.token_help'), { header: <code>Typeroll-Organization</code> })}
      </p>
      <label className="field">
        <span>{t('org.connections.token_name')}</span>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder={t('org.connections.token_name_placeholder')} required />
      </label>
      <label className="row" style={{ gap: '0.5rem' }}>
        <input type="checkbox" checked={limitOrgs} onChange={(e) => setLimitOrgs(e.target.checked)} />
        <span>{t('org.connections.only_these_organizations')}</span>
      </label>
      {limitOrgs && (
        <fieldset className="stack" style={{ border: 0, padding: 0 }}>
          <legend className="sr-only">{t('org.connections.organizations')}</legend>
          {organizations.map(org => (
            <label key={org.id} className="row" style={{ gap: '0.5rem' }}>
              <input type="checkbox" checked={orgIds.includes(org.id)} onChange={() => toggle(org.id)} />
              <span>{org.name} <span className="muted">({org.id})</span></span>
            </label>
          ))}
        </fieldset>
      )}
      <label className="row" style={{ gap: '0.5rem' }}>
        <input type="checkbox" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} />
        <span>{t('org.connections.read_only')}</span>
      </label>
      <label className="field">
        <span>{t('org.connections.token_expires')}</span>
        <select value={expiry} onChange={(e) => setExpiry(e.target.value)}>
          <option value="">{t('org.connections.expiry_never')}</option>
          <option value="30">{t('org.connections.expiry_days', { count: 30 })}</option>
          <option value="90">{t('org.connections.expiry_days', { count: 90 })}</option>
          <option value="365">{t('org.connections.expiry_year')}</option>
        </select>
      </label>
      {error && (
        <p className="text-sm" role="alert" style={{ color: 'var(--color-danger)' }}>
          {error}
        </p>
      )}
      {token && (
        <div className="stack" role="status">
          <p className="text-sm"><strong>{t('org.connections.copy_token_now')}</strong> {t('org.connections.token_shown_once')}</p>
          <code style={{ overflowWrap: 'anywhere' }}>{token}</code>
        </div>
      )}
      {askPassword && <PasswordConfirmation value={password} onChange={setPassword} labels={labels} />}
      <div className="row"><button type="submit" className="btn" disabled={busy || (limitOrgs && !orgIds.length)}>{t('org.connections.create_token')}</button></div>
    </form>
  );
}
