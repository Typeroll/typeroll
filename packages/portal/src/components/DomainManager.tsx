// Custom-domain UI — domain-first model.
//
// The order is deliberately: (1) you DECLARE the domain you intend to use,
// (2) we immediately republish with it baked in as the canonical host
// (sitemap + <link rel=canonical> + robots), (3) you point your DNS at us
// LAST. There is no separate "activate" step — declaring the domain is what
// makes it canonical. This is what keeps the internal *.sites fallback from
// ever leaking into a public sitemap/canonical.
//
//   no domain  → POST /domain { hostname, auto_deploy } → domain set (+ republish)
//   any state  → POST /domain/poll                      → refresh DNS health
//   any state  → DELETE /domain                         → remove
//
// `status` (pending/verified/failed) is a DNS-HEALTH diagnostic ONLY — the
// domain is the canonical URL regardless of it. It just tells the customer
// whether their DNS change has landed yet. The component fetches GET /domain
// on mount and re-fetches after every mutation.

import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import english from '../i18n/catalogs/en/site.json' with { type: 'json' };
import { clientTranslator, type ClientTranslator, type Labels } from '../i18n/client';
import { classifyHostname, pickCanonical } from '../lib/domain-pair';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';

/** A DNS record to add, as the domain status reports it. */
interface DnsRecord {
  phase: 'validation' | 'traffic';
  type: string;
  name: string;
  content: string;
  status: 'required' | 'configured';
}

interface AliasState {
  hostname: string;
  status: 'pending' | 'verified' | 'live' | 'failed';
  failure_reason: string | null;
  /** Older servers omit these. */
  requirements?: DnsRecord[];
  notes?: string[];
}

interface DomainState {
  hostname: string;
  status: 'pending' | 'verified' | 'live' | 'failed';
  dns_target: string;
  verified_at: string | null;
  failure_reason: string | null;
  requirements?: DnsRecord[];
  notes?: string[];
  alias?: AliasState | null;
  canonical_kind?: 'apex' | 'www';
}

interface Props {
  siteId: string;
  /** Where the customer can preview the site while DNS is being set up.
   *  Passed in from the Astro page so we don't need to fetch the site doc. */
  fallbackUrl?: string;
  /** Whether this person may publish the site. Without it the domain is set without publishing (auto_deploy: false). */
  canPublish?: boolean;
  /** The component's words in the person's interface language (labelsFor(language, 'site.domains.', 'site.common.')); English when left out. */
  labels?: Labels;
}

/** A translated sentence with elements in place of its {name} markers. */
function rich(text: string, parts: Record<string, ReactNode>): ReactNode[] {
  return text.split(/(\{\w+\})/).map((piece, index) => {
    const name = /^\{(\w+)\}$/.exec(piece)?.[1];
    return name && name in parts ? <Fragment key={index}>{parts[name]}</Fragment> : piece;
  });
}

/** Shown instead of Remove domain to an administrator who may not publish: removal changes what is live. */
export const DOMAIN_REMOVAL_NO_PUBLISH_TEXT = english['site.domains.remove_needs_publish'];

export default function DomainManager({ siteId, fallbackUrl, canPublish = true, labels }: Props) {
  const t = useMemo(() => clientTranslator(english, labels), [labels]);
  const [state, setState] = useState<DomainState | null | undefined>(undefined);  // undefined = loading
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [input, setInput] = useState('');
  // Default to apex-as-canonical (modern best practice; matches the
  // server's default). Customers can flip for the apex/www pair flow.
  const [prefer, setPrefer] = useState<'apex' | 'www'>('apex');
  // Publish-on-declare is on by default — the canonical URL is baked into the
  // build, so declaring a domain only takes effect for search engines once we
  // republish. Customers can opt out (e.g. unpublished drafts they don't want
  // to ship yet) and deploy later from the deploy panel.
  const [publishChoice, setAutoDeploy] = useState(true);
  // Declaring with auto_deploy needs `publish`; without it the domain is set and someone who may publish deploys it.
  const autoDeploy = canPublish && publishChoice;
  const [deployJob, setDeployJob] = useState<{ job_id?: string; error?: string } | null>(null);

  // Live classification of the input so we can render the "we'll register
  // BOTH apex + www" preview before the user clicks submit. The server
  // does this authoritatively; this is just the UI mirror.
  const inputPick = useMemo(() => {
    const trimmed = input.trim();
    if (!trimmed) return null;
    const classification = classifyHostname(trimmed);
    if (classification.kind === 'subdomain' && !classification.apex) {
      // Either an invalid input or a real subdomain (app.example.com,
      // example.co.uk-style). Either way no pair preview.
      return null;
    }
    return pickCanonical(trimmed, prefer);
  }, [input, prefer]);

  // Initial fetch.
  useEffect(() => { void load(); }, []);

  async function load() {
    setError(null);
    try {
      const res = await fetch(`/api/sites/${siteId}/domain`);
      if (!res.ok) throw new Error(t('site.domains.load_failed', { status: res.status }));
      const body = await res.json() as { domain: DomainState | null };
      setState(body.domain);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setState(null);
    }
  }

  async function callApi(path: string, init?: RequestInit): Promise<DomainState | null | undefined> {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/sites/${siteId}/domain${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        ...init,
      });
      const body = await res.json() as {
        domain?: DomainState | null;
        ok?: boolean;
        error?: string;
        deploy?: { job_id?: string; error?: string };
      };
      if (!res.ok) {
        setError(body.error ?? `HTTP ${res.status}`);
        return state;
      }
      if (body.deploy) setDeployJob(body.deploy);
      if ('domain' in body) {
        setState(body.domain ?? null);
        return body.domain ?? null;
      }
      // DELETE returns { ok: true }
      setState(null);
      return null;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return state;
    } finally {
      setBusy(false);
    }
  }

  async function onAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!input.trim()) return;
    const next = await callApi('', {
      body: JSON.stringify({ hostname: input.trim(), prefer, auto_deploy: autoDeploy }),
    });
    if (next) setInput('');
  }

  // Loading state
  if (state === undefined) {
    return <div style={{ color: 'var(--color-text-light)', fontSize: '0.9rem' }}>{t('site.domains.loading')}</div>;
  }

  // No domain configured — the "Add a custom domain" entry point.
  if (state === null) {
    return (
      <div className="stack">
        {fallbackUrl && (
          <p className="muted text-sm">
            {rich(t('site.domains.developing_on'), { url: <a href={fallbackUrl} target="_blank" rel="noopener"><code>{fallbackUrl}</code></a> })}
          </p>
        )}
        <div className="text-sm" style={{
          padding: '0.6rem 0.85rem', background: 'var(--color-surface)',
          border: '1px solid var(--color-border)', borderRadius: '0.5rem',
        }}>
          <strong>{t('site.domains.how_title')}</strong>
          <ol style={{ margin: '0.35rem 0 0', paddingLeft: '1.25rem' }}>
            <li>{t('site.domains.how_step_1')}</li>
            <li>{rich(t('site.domains.how_step_2'), { then: <strong>{t('site.domains.how_then')}</strong> })}</li>
          </ol>
        </div>
        <form onSubmit={onAdd} className="stack">
          <div className="field">
            <label>{t('site.domains.your_domain')}</label>
            <input
              name="hostname"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={t('site.domains.placeholder')}
              autoComplete="off"
              disabled={busy}
              required
            />
            <p className="muted text-sm">
              {rich(t('site.domains.input_help'), { apex: <code>example.com</code>, www: <code>www.example.com</code>, both: <strong>{t('site.domains.both')}</strong> })}
            </p>
          </div>

          {inputPick && inputPick.alias && (
            <RegisterPreview pick={inputPick} prefer={prefer} setPrefer={setPrefer} t={t} />
          )}

          {inputPick && !inputPick.alias && (
            <p className="muted text-sm" style={{
              padding: '0.5rem 0.75rem',
              background: 'var(--color-surface)',
              borderRadius: '0.375rem',
              border: '1px solid var(--color-border)',
            }}>
              {rich(t('site.domains.subdomain_note'), { hostname: <code>{inputPick.canonical}</code> })}
            </p>
          )}

          {!canPublish && <p className="muted text-sm">{t('site.domains.no_publish_note')}</p>}
          {canPublish && <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-start', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={autoDeploy}
              onChange={(e) => setAutoDeploy(e.target.checked)}
              style={{ marginTop: '0.25rem' }}
              disabled={busy}
            />
            <span className="text-sm">
              <strong>{t('site.domains.publish_now')}</strong> <span className="muted">{t('site.domains.recommended')}</span>
              <br />
              <span className="muted text-sm">
                {t('site.domains.publish_now_help')}
              </span>
            </span>
          </label>}

          {error && <p className="text-sm" style={{ color: 'var(--color-danger)' }}>⚠ {error}</p>}
          <div>
            <button className="btn btn-primary" type="submit" disabled={busy || !input.trim()}>
              {busy ? t(autoDeploy ? 'site.domains.setting_up_publishing' : 'site.domains.setting_up') : t(autoDeploy ? 'site.domains.use_publish' : 'site.domains.use')}
            </button>
          </div>
        </form>
      </div>
    );
  }

  // Domain configured. The domain is ALREADY the canonical URL of the
  // published site (domain-first model); `state.status` only tells us whether
  // the customer's DNS change has landed yet.
  const dnsOk = state.status === 'verified' || state.status === 'live';
  return (
    <div className="stack">
      <DomainBadge status={state.status} t={t} />

      <p className="text-sm">
        <strong>{t('site.domains.domain_label')}</strong> <code>{state.hostname}</code>
        {state.alias && (
          <>
            {' '}<span className="muted">+</span> <code>{state.alias.hostname}</code>{' '}
            <span className="muted text-sm">
              (301 → {state.hostname})
            </span>
          </>
        )}
      </p>

      <p className="muted text-sm">
        {t('site.domains.canonical_note')}{' '}
        {t(dnsOk ? 'site.domains.dns_verified' : 'site.domains.goes_live')}
      </p>

      {deployJob?.job_id && (
        <p className="muted text-sm">
          {rich(t('site.domains.republish_queued'), { job: <code>{deployJob.job_id}</code> })}
        </p>
      )}
      {deployJob?.error && (
        <p className="text-sm" style={{ color: 'var(--color-danger)' }}>
          {t('site.domains.republish_failed', { error: deployJob.error })}
        </p>
      )}

      {state.alias && (state.status !== state.alias.status || state.alias.status === 'failed') && (
        <p className="text-sm" style={{
          background: 'var(--color-surface)',
          border: '1px solid var(--color-border)',
          borderRadius: '0.375rem',
          padding: '0.5rem 0.75rem',
        }}>
          <strong>{t('site.domains.sister_label')}</strong>{' '}
          {rich(t('site.domains.sister_status', { hostname: state.alias.hostname }), { status: <strong>{t(`site.domains.status.${state.alias.status}`)}</strong> })}
          {state.alias.failure_reason && (
            <span style={{ color: 'var(--color-danger)' }}> {state.alias.failure_reason}</span>
          )}
          {state.alias.status === 'pending' && (state.alias.requirements?.length ? (
            <span className="muted"> {t('site.domains.sister_records')}</span>
          ) : (
            <span className="muted"> {rich(t('site.domains.sister_cname'), { target: <code>{state.dns_target}</code> })}</span>
          ))}
        </p>
      )}

      {!dnsOk && state.status !== 'failed' && (
        <PendingInstructions state={state} fallbackUrl={fallbackUrl} t={t} />
      )}

      {dnsOk && (
        <p className="text-sm">
          {rich(t('site.domains.serving_at'), { url: <a href={`https://${state.hostname}`} target="_blank" rel="noopener">https://{state.hostname}</a> })}
        </p>
      )}

      {state.status === 'failed' && (
        <FailedInstructions reason={state.failure_reason} t={t} />
      )}

      {error && <p className="text-sm" style={{ color: 'var(--color-danger)' }}>⚠ {error}</p>}

      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
        {!dnsOk && (
          <button
            className="btn"
            type="button"
            onClick={() => void callApi('/poll')}
            disabled={busy}
          >
            {busy ? t('site.domains.checking') : t('site.domains.check_dns')}
          </button>
        )}
        {canPublish && <button
          className="btn btn-ghost"
          type="button"
          onClick={async () => {
            if (await confirmInPage(dangerConfirmation(t('site.domains.remove_title', { hostname: state.hostname }), t('site.domains.remove_body'), t('site.domains.remove_domain')))) {
              void callApi('', { method: 'DELETE' });
            }
          }}
          disabled={busy}
        >
          {t('site.domains.remove_domain')}
        </button>}
      </div>
      {!canPublish && <p className="muted text-sm" role="note">{t('site.domains.remove_needs_publish')}</p>}
    </div>
  );
}

function RegisterPreview({
  pick, prefer, setPrefer, t,
}: {
  t: ClientTranslator;
  pick: { canonical: string; alias: string | null; registrations: string[] };
  prefer: 'apex' | 'www';
  setPrefer: (v: 'apex' | 'www') => void;
}) {
  if (!pick.alias) return null;
  return (
    <div style={{
      padding: '0.75rem 1rem',
      background: 'var(--color-surface)',
      borderRadius: '0.5rem',
      border: '1px solid var(--color-border)',
      display: 'flex',
      flexDirection: 'column',
      gap: '0.5rem',
    }}>
      <div className="text-sm">
        <strong>{t('site.domains.both_registered')}</strong>
        <ul style={{ margin: '0.25rem 0 0', paddingLeft: '1.25rem' }}>
          <li><code>{pick.canonical}</code> <span className="muted">{t('site.domains.canonical_tag')}</span></li>
          <li><code>{pick.alias}</code> <span className="muted">{t('site.domains.redirect_tag')}</span></li>
        </ul>
      </div>
      <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
        <span className="text-sm muted">{t('site.domains.canonical_label')}</span>
        <label style={{ display: 'inline-flex', gap: '0.25rem', alignItems: 'center', cursor: 'pointer' }}>
          <input type="radio" name="prefer" checked={prefer === 'apex'} onChange={() => setPrefer('apex')} />
          <span className="text-sm">{t('site.domains.apex')} <span className="muted">{t('site.domains.recommended')}</span></span>
        </label>
        <label style={{ display: 'inline-flex', gap: '0.25rem', alignItems: 'center', cursor: 'pointer' }}>
          <input type="radio" name="prefer" checked={prefer === 'www'} onChange={() => setPrefer('www')} />
          <span className="text-sm">www</span>
        </label>
      </div>
    </div>
  );
}

function DomainBadge({ status, t }: { status: DomainState['status']; t: ClientTranslator }) {
  const styles: Record<DomainState['status'], { bg: string; fg: string }> = {
    pending:  { bg: '#fffbeb', fg: '#7c2d12' },
    verified: { bg: '#dcfce7', fg: '#14532d' },
    live:     { bg: '#dcfce7', fg: '#14532d' },
    failed:   { bg: '#fee2e2', fg: '#7f1d1d' },
  };
  const s = styles[status];
  return (
    <span style={{
      background: s.bg, color: s.fg, padding: '0.25rem 0.6rem',
      borderRadius: '0.375rem', fontSize: '0.85rem', fontWeight: 500,
      display: 'inline-block', alignSelf: 'flex-start',
    }}>{t(`site.domains.badge.${status}`)}</span>
  );
}

function PendingInstructions({ state, fallbackUrl, t }: { state: DomainState; fallbackUrl?: string; t: ClientTranslator }) {
  const check = <strong>{t('site.domains.check_dns')}</strong>;
  // Two DNS records when a pair is registered — one for canonical, one
  // for alias. Both must resolve at the same CNAME/A target before CF
  // verifies either of them.
  const hostnames = state.alias ? [state.hostname, state.alias.hostname] : [state.hostname];
  const records = [...state.requirements ?? [], ...state.alias?.requirements ?? []];
  if (records.length) return <RecordInstructions state={state} records={records} fallbackUrl={fallbackUrl} t={t} />;
  return (
    <div className="stack" style={{ gap: '0.5rem' }}>
      <p className="text-sm">
        <strong>{t('site.domains.last_step_point')}</strong>{' '}
        {t('site.domains.pending_intro', { count: hostnames.length })}
      </p>
      {state.dns_target ? (
        <>
          <pre style={{
            background: 'var(--color-surface)', padding: '0.75rem 1rem',
            borderRadius: '0.375rem', fontSize: '0.85rem', overflow: 'auto',
          }}>{hostnames.map((h) => `CNAME  ${asLabel(h)}  →  ${state.dns_target}`).join('\n')}</pre>
          <p className="muted text-sm">
            {rich(t('site.domains.apex_note', { count: hostnames.length }), { a: <strong>A</strong>, aaaa: <strong>AAAA</strong>, check })}
          </p>
        </>
      ) : (
        // domain_dns_target is empty (attached before the CF project was
        // stamped). Don't render a broken "CNAME @ → " with no value — tell
        // the customer it's being finalised; a poll backfills it server-side.
        <p className="text-sm" style={{
          background: 'var(--color-surface)', border: '1px solid var(--color-border)',
          borderRadius: '0.375rem', padding: '0.6rem 0.85rem',
        }}>
          {hostnames.length === 2
            ? rich(t('site.domains.finalising_hosts'), { check })
            : rich(t('site.domains.finalising_host'), { hostname: <code>{state.hostname}</code>, check })}
        </p>
      )}
      {state.alias && (
        <p className="muted text-sm">
          {rich(t('site.domains.both_must_resolve'), { lead: <strong>{t('site.domains.both_must_resolve_lead')}</strong> })}
        </p>
      )}
      {fallbackUrl && (
        <p className="muted text-sm">
          {rich(t('site.domains.already_canonical'), { hostname: <code>{state.hostname}</code>, url: <a href={fallbackUrl} target="_blank" rel="noopener"><code>{fallbackUrl}</code></a> })}
        </p>
      )}
    </div>
  );
}

/** The DNS records the domain status lists, such as an ownership TXT record and the traffic record. */
function RecordInstructions({ state, records, fallbackUrl, t }: { state: DomainState; records: DnsRecord[]; fallbackUrl?: string; t: ClientTranslator }) {
  const required = records.filter(record => record.status === 'required');
  const notes = [...new Set([...state.notes ?? [], ...state.alias?.notes ?? []])];
  return (
    <div className="stack" style={{ gap: '0.5rem' }}>
      <p className="text-sm">
        <strong>{t(required.length === 1 ? 'site.domains.records_lead.one' : 'site.domains.records_lead.other')}</strong>{' '}
        {rich(t(required.length === 1 ? 'site.domains.records_add.one' : 'site.domains.records_add.other'), { check: <strong>{t('site.domains.check_dns')}</strong> })}
        {required.length === 0 && ` ${t('site.domains.records_all_set')}`}
      </p>
      <table className="text-sm">
        <thead><tr><th align="left">{t('site.common.type')}</th><th align="left">{t('site.common.name')}</th><th align="left">{t('site.common.value')}</th><th align="left">{t('site.common.status')}</th></tr></thead>
        <tbody>
          {records.map(record => (
            <tr key={`${record.type} ${record.name} ${record.content}`}>
              <td><code>{record.type}</code></td>
              <td><code>{record.name}</code></td>
              <td><code style={{ wordBreak: 'break-all' }}>{record.content}</code></td>
              <td>{record.status === 'configured' ? t('site.domains.record_found') : record.phase === 'validation' ? t('site.domains.record_add_proof') : t('site.common.add')}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {notes.length > 0 && (
        <ul className="muted text-sm" style={{ margin: 0, paddingLeft: '1.25rem' }}>
          {notes.map(note => <li key={note}>{note}</li>)}
        </ul>
      )}
      {fallbackUrl && (
        <p className="muted text-sm">
          {rich(t('site.domains.preview_wait'), { url: <a href={fallbackUrl} target="_blank" rel="noopener"><code>{fallbackUrl}</code></a> })}
        </p>
      )}
    </div>
  );
}

function FailedInstructions({ reason, t }: { reason: string | null; t: ClientTranslator }) {
  return (
    <div className="stack" style={{ gap: '0.5rem' }}>
      <p className="text-sm" style={{ color: 'var(--color-danger)' }}>
        {reason ?? t('site.domains.failed_default')}
      </p>
      <p className="muted text-sm">
        {rich(t('site.domains.failed_help'), { check: <strong>{t('site.domains.check_status')}</strong> })}
      </p>
    </div>
  );
}

function asLabel(hostname: string): string {
  // For www.example.com the DNS record name is `www`. For apex (example.com)
  // it's `@`. Cosmetic — the customer will likely paste into their registrar's
  // dialog which has its own field labels, but showing the right token saves
  // a question.
  const parts = hostname.split('.');
  if (parts.length === 2) return '@';
  return parts.slice(0, parts.length - 2).join('.');
}
