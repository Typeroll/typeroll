import { useEffect, useRef, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import type { GithubPermissions } from '../lib/publishing/github-permissions';
import { useOrgWords } from './org-i18n';

/** `compact`: show only an update that needs approval, or a failed check; nothing while everything is in order. */
export default function PublishingGithubPermissions({ revision, compact = false }: { revision: string; compact?: boolean }) {
  const { t } = useOrgWords();
  const [result, setResult] = useState<GithubPermissions | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const waiting = useRef(false), inFlight = useRef(false), generation = useRef(0);
  async function check() {
    if (inFlight.current) return;
    const current = generation.current;
    inFlight.current = true; setBusy(true); setError('');
    try {
      const response = await fetch('/api/orgs/publishing/github/permissions', { cache: 'no-store' });
      const value = await response.json();
      if (!response.ok) throw Error(value.error || t('org.github.permissions_failed'));
      if (current !== generation.current) return;
      if (value.revision !== revision) throw Error(t('org.github.connection_changed'));
      setResult(value);
    } catch (error) {
      if (current === generation.current) setError(error instanceof Error ? error.message : t('org.github.permissions_failed'));
    } finally {
      if (current === generation.current) { inFlight.current = false; setBusy(false); }
    }
  }
  useEffect(() => {
    generation.current++; inFlight.current = false; waiting.current = false; setResult(null); void check();
    return () => { generation.current++; };
  }, [revision]);
  useEffect(() => {
    const returned = () => {
      if (waiting.current && !inFlight.current && document.visibilityState === 'visible') { waiting.current = false; void check(); }
    };
    window.addEventListener('focus', returned); document.addEventListener('visibilitychange', returned);
    return () => { window.removeEventListener('focus', returned); document.removeEventListener('visibilitychange', returned); };
  }, [revision]);
  if (compact) {
    if (result?.state === 'approval_required' && result.approval_url) {
      return <div className="stack"><p>{result.message}</p>
        <p><a className="btn" href={result.approval_url} target="_blank" rel="noopener noreferrer" onClick={() => { waiting.current = true; }}>{t('org.github.approve_update')} <ExternalLink size={16} aria-hidden="true" /></a></p></div>;
    }
    return error ? <p role="alert">{error}</p> : null;
  }
  return <div aria-busy={busy}>
    {result?.state === 'approval_required' && result.approval_url && <p><a className="btn" href={result.approval_url} target="_blank" rel="noopener noreferrer" onClick={() => { waiting.current = true; }}>{t('org.github.approve_update')} <ExternalLink size={16} aria-hidden="true" /></a></p>}
    <button className="btn btn--secondary" type="button" disabled={busy} onClick={() => void check()}>{busy ? t('org.github.checking_permissions') : t('org.github.check_permissions')}</button>
    {error ? <p role="alert">{error}</p> : <p role="status">{busy ? t('org.github.checking_connection') : result?.message}</p>}
  </div>;
}
