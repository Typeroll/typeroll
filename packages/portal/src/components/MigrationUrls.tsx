import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { MigrationUrl } from '@typeroll/shared';
import { clientTranslator, type ClientTranslator, type Labels } from '../i18n/client';
import english from '../i18n/catalogs/en/site.json' with { type: 'json' };

type UrlStatus = 'migrated' | 'redirected' | 'excluded' | 'unhandled' | 'matched_draft';

interface AnalyzedUrl extends MigrationUrl {
  status: UrlStatus;
  target?: string;
}

interface Summary {
  total: number;
  migrated: number;
  redirected: number;
  excluded: number;
  unhandled: number;
  matched_draft: number;
}

interface Props {
  siteId: string;
  initial: { urls: AnalyzedUrl[]; summary: Summary };
  /** The component's words in the person's interface language; English when left out. */
  labels?: Labels;
}

type StatusFilter = 'all' | UrlStatus;

export default function MigrationUrls({ siteId, initial, labels }: Props) {
  const t = clientTranslator(english, labels);
  const [data, setData] = useState(initial);
  const [filter, setFilter] = useState<StatusFilter>('unhandled');
  const [search, setSearch] = useState('');
  const [sourceOrigin, setSourceOrigin] = useState('');
  const [discoveryMessage, setDiscoveryMessage] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  // The URL whose redirect form is open, and the last redirect saved.
  const [redirecting, setRedirecting] = useState<string | null>(null);
  const [saved, setSaved] = useState('');
  const notice = useRef<HTMLParagraphElement>(null);

  // Refresh from server (re-runs the classifier against current pages + redirects).
  async function refresh() {
    const res = await fetch(`/api/sites/${siteId}/migration-urls`);
    if (res.ok) setData(await res.json());
  }

  useEffect(() => {
    // Re-classify whenever the user returns to the page (covers the
    // "added a redirect in another tab" case).
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return data.urls.filter((u) => {
      if (filter !== 'all' && u.status !== filter) return false;
      if (q && !u.path.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [data.urls, filter, search]);

  async function toggleExcluded(url: AnalyzedUrl) {
    setBusy(url.id);
    try {
      const res = await fetch(`/api/sites/${siteId}/migration-urls/${encodeURIComponent(url.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ excluded: !url.excluded }),
      });
      if (res.ok) await refresh();
    } finally {
      setBusy(null);
    }
  }

  function closeRedirect(url: AnalyzedUrl) {
    setRedirecting(null);
    // Back to the button that opened the form.
    requestAnimationFrame(() => document.getElementById(redirectButtonId(url))?.focus());
  }

  /** Save the redirect. Returns what is wrong, or null when it is saved. */
  async function addRedirect(url: AnalyzedUrl, to: string): Promise<string | null> {
    setBusy(url.id);
    try {
      // Use the existing redirects form endpoint so behavior matches the
      // Redirects page exactly (de-dupe, normalization, doc id).
      const fd = new FormData();
      fd.set('from_path', url.path);
      fd.set('to_path', to);
      fd.set('status_code', '301');
      const res = await fetch(`/api/sites/${siteId}/redirects`, { method: 'POST', body: fd });
      if (!res.ok) return await refusal(res, t);
      setRedirecting(null);
      setSaved(t('site.migration.redirect_saved', { from: url.path, to }));
      // The row may have left the list: the message says what happened to it.
      requestAnimationFrame(() => notice.current?.focus());
      await refresh();
      return null;
    } catch {
      return t('site.migration.redirect_connection');
    } finally {
      setBusy(null);
    }
  }

  async function discoverSource() {
    setBusy('discovery'); setDiscoveryMessage(t('site.migration.discovery.reading'));
    try {
      const response = await fetch(`/api/sites/${siteId}/migration-urls/discover`, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({source_origin:sourceOrigin})});
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? t('site.migration.discovery.failed'));
      setData(result.coverage);
      setDiscoveryMessage(`${t('site.migration.discovery.added', { count: result.added })} ${result.discovery.coverage} ${result.discovery.truncated ? `${t('site.migration.discovery.limit')} ` : ''}${result.discovery.warnings.join(' ')}`);
    } catch (error) { setDiscoveryMessage(error instanceof Error ? error.message : t('site.migration.discovery.failed')); }
    finally { setBusy(null); }
  }

  const s = data.summary;

  return (
    <div className="stack">
      <details className="card discovery">
        <summary>{t('site.migration.discovery.title')}</summary>
        <p>{t('site.migration.discovery.help')}</p>
        <label>{t('site.migration.discovery.source')} <input type="url" value={sourceOrigin} placeholder="https://example.com" onChange={event => setSourceOrigin(event.target.value)} /></label>
        <button type="button" className="btn" disabled={busy !== null || !sourceOrigin} onClick={() => void discoverSource()}>{t('site.migration.discovery.button')}</button>
        {discoveryMessage && <p role="status">{discoveryMessage}</p>}
      </details>
      <div className="cards-row">
        <SummaryCard label={t('site.migration.total')} value={s.total} muted />
        <SummaryCard label={t('site.migration.migrated')} value={s.migrated} tone="success" onClick={() => setFilter('migrated')} active={filter === 'migrated'} />
        <SummaryCard label={t('site.migration.redirected')} value={s.redirected} tone="info" onClick={() => setFilter('redirected')} active={filter === 'redirected'} />
        <SummaryCard label={t('site.migration.excluded')} value={s.excluded} tone="muted" onClick={() => setFilter('excluded')} active={filter === 'excluded'} />
        <SummaryCard label={t('site.migration.matched_draft')} value={s.matched_draft ?? 0} tone="danger" onClick={() => setFilter('matched_draft')} active={filter === 'matched_draft'} />
        <SummaryCard label={t('site.migration.unhandled')} value={s.unhandled} tone="danger" onClick={() => setFilter('unhandled')} active={filter === 'unhandled'} />
      </div>

      <div className="migration-filters">
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <FilterChip active={filter === 'all'} onClick={() => setFilter('all')}>{t('site.common.all')}</FilterChip>
          <FilterChip active={filter === 'unhandled'} onClick={() => setFilter('unhandled')}>{t('site.migration.unhandled')}</FilterChip>
          <FilterChip active={filter === 'migrated'} onClick={() => setFilter('migrated')}>{t('site.migration.migrated')}</FilterChip>
          <FilterChip active={filter === 'redirected'} onClick={() => setFilter('redirected')}>{t('site.migration.redirected')}</FilterChip>
          <FilterChip active={filter === 'excluded'} onClick={() => setFilter('excluded')}>{t('site.migration.excluded')}</FilterChip>
        </div>
        <div className="migration-search">
          <input
            type="search"
            placeholder={t('site.migration.filter_placeholder')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ padding: '0.4rem 0.75rem', border: '1px solid var(--color-border)', borderRadius: 6 }}
          />
          <button className="btn btn--secondary btn--sm" onClick={refresh}>{t('site.migration.recompute')}</button>
        </div>
      </div>

      {saved && <p ref={notice} role="status" tabIndex={-1} className="migration-saved">{saved}</p>}
      <div className="card migration-table" role="region" aria-label={t('site.migration.inventory_label')} tabIndex={0}>
        <table className="urls-table">
          <thead>
            <tr>
              <th>{t('site.migration.col_path')}</th>
              <th>{t('site.common.status')}</th>
              <th>{t('site.migration.col_target')}</th>
              <th>{t('site.migration.col_sources')}</th>
              <th style={{ textAlign: 'right' }}>{t('site.migration.col_clicks')}</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ padding: '2rem', textAlign: 'center' }} className="muted">
                  {data.urls.length === 0 ? t('site.migration.empty') : t('site.migration.no_match')}
                </td>
              </tr>
            ) : (
              filtered.map((u) => (
                <Fragment key={u.id}>
                <tr>
                  <td className="urls-table__path">{u.path}</td>
                  <td><StatusBadge status={u.status} t={t} /></td>
                  <td className="urls-table__target">{u.target ?? '—'}</td>
                  <td className="urls-table__sources">
                    {u.sources.map((s) => (
                      <span key={s} className="source-tag">{s}</span>
                    ))}
                  </td>
                  <td style={{ textAlign: 'right', color: 'var(--color-text-muted)' }}>
                    {u.gsc_clicks ?? '—'}
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    {u.status === 'unhandled' && (
                      <>
                        <button id={redirectButtonId(u)} type="button" className="btn btn--sm" disabled={busy === u.id} aria-expanded={redirecting === u.id}
                          onClick={() => { setSaved(''); setRedirecting(u.id); }}>
                          {t('site.migration.add_redirect')}
                        </button>{' '}
                        <button className="btn btn--ghost btn--sm" disabled={busy === u.id} onClick={() => toggleExcluded(u)}>
                          {t('site.migration.mark_excluded')}
                        </button>
                      </>
                    )}
                    {u.status === 'excluded' && (
                      <button className="btn btn--ghost btn--sm" disabled={busy === u.id} onClick={() => toggleExcluded(u)}>
                        {t('site.migration.restore')}
                      </button>
                    )}
                  </td>
                </tr>
                {redirecting === u.id && u.status === 'unhandled' && (
                  <tr className="redirect-row">
                    <td colSpan={6}><RedirectForm url={u} t={t} onSave={(to) => addRedirect(u, to)} onCancel={() => closeRedirect(u)} /></td>
                  </tr>
                )}
                </Fragment>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* As markup, not as a text child: React escapes text in a server-rendered <style> (`>` becomes
          `&gt;`), the browser reads a style element raw, and the two then disagree at hydration. */}
      <style dangerouslySetInnerHTML={{ __html: styles }} />
    </div>
  );
}

const redirectButtonId = (url: AnalyzedUrl) => `redirect-${url.id}`;

/** The redirects endpoint answers a refusal as text, the access check as JSON. */
async function refusal(res: Response, t: ClientTranslator): Promise<string> {
  const text = await res.text().catch(() => '');
  try { return (JSON.parse(text) as { error?: string }).error ?? t('site.migration.redirect_failed'); } catch { /* Plain text. */ }
  return text && text.length < 500 && !text.trimStart().startsWith('<') ? text : t('site.migration.redirect_failed_status', { status: res.status });
}

/** English, for a caller that names no language. */
const inEnglish: ClientTranslator = clientTranslator(english);

/** What is wrong with a redirect target before it is sent, or null. */
export function redirectTargetError(from: string, to: string, t: ClientTranslator = inEnglish): string | null {
  const target = to.trim();
  if (!target) return t('site.migration.target.enter_path');
  if (/^https?:\/\//i.test(target)) { try { new URL(target); return null; } catch { return t('site.migration.target.complete_address'); } }
  if (!target.startsWith('/') || target.startsWith('//') || /\s/.test(target)) return t('site.migration.target.path_or_address');
  return target === from ? t('site.migration.target.same') : null;
}

/** The redirect of one row, opened under it. */
function RedirectForm({ url, t, onSave, onCancel }: { url: AnalyzedUrl; t: ClientTranslator; onSave: (to: string) => Promise<string | null>; onCancel: () => void }) {
  // The address is set as code inside the label.
  const [before = '', after = ''] = t('site.migration.redirect_to').split('{path}');
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [to, setTo] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    let problem = redirectTargetError(url.path, to, t);
    if (!problem) {
      setSaving(true);
      problem = await onSave(to.trim());
      if (!problem) return;
      setSaving(false);
    }
    setError(problem);
    input.current?.focus();
  }
  return (
    <form className="redirect-form" onSubmit={(event) => void submit(event)} noValidate
      onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); onCancel(); } }}>
      <label htmlFor={id}>{before}<code>{url.path}</code>{after}</label>
      <input ref={input} id={id} name="to_path" value={to} placeholder="/services" autoFocus readOnly={saving}
        autoComplete="off" autoCapitalize="none" spellCheck={false} inputMode="url"
        aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => { setTo(event.target.value); setError(''); }} />
      {error && <p id={`${id}-error`} role="alert" className="redirect-form__error">{error}</p>}
      <div className="redirect-form__actions">
        <button type="submit" className="btn" disabled={saving}>{saving ? t('site.common.saving') : t('site.migration.save_redirect')}</button>
        <button type="button" className="btn btn--secondary" disabled={saving} onClick={onCancel}>{t('site.common.cancel')}</button>
      </div>
    </form>
  );
}

function SummaryCard({
  label,
  value,
  tone,
  muted,
  active,
  onClick,
}: {
  label: string;
  value: number;
  tone?: 'success' | 'info' | 'danger' | 'muted';
  muted?: boolean;
  active?: boolean;
  onClick?: () => void;
}) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      className={`summary ${active ? 'is-active' : ''}`}
      onClick={onClick}
      data-tone={tone ?? (muted ? 'muted' : 'plain')}
    >
      <div className="summary__label">{label}</div>
      <div className="summary__value">{value}</div>
    </Tag>
  );
}

function FilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button className={`chip ${active ? 'is-active' : ''}`} onClick={onClick}>
      {children}
    </button>
  );
}

function StatusBadge({ status, t }: { status: UrlStatus; t: ClientTranslator }) {
  return <span className={`status status--${status}`}>{t(`site.migration.status.${status}`)}</span>;
}

const styles = `
.discovery p { margin: 0.75rem 0; }
.discovery label { display: grid; gap: 0.4rem; margin-bottom: 0.75rem; }
.discovery input { width: 100%; min-width: 0; box-sizing: border-box; padding: 0.5rem; border: 1px solid var(--color-border); border-radius: 6px; }
.migration-filters { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.75rem; }
.migration-search { display: flex; gap: 0.5rem; flex: 1 1 18rem; min-width: 0; }
.migration-search input { flex: 1; width: 0; min-width: 0; }
.migration-table { padding: 0; max-width: 100%; overflow-x: auto; container-type: inline-size; }
.migration-saved { margin: 0; overflow-wrap: anywhere; }
.migration-saved:focus { outline: none; }
@media (pointer: coarse) { .urls-table .btn { min-height: 44px; } }
.urls-table .redirect-row > td { border-top: 0; padding-top: 0; }
/* The table scrolls sideways on a phone; the form stays as wide as what is shown of it. */
.redirect-form { position: sticky; left: 1rem; display: grid; gap: 0.5rem; width: calc(100cqw - 2rem); max-width: 36rem; box-sizing: border-box; padding: 0.875rem; background: var(--color-bg); border: 1px solid var(--color-border); border-radius: var(--radius-md); }
.redirect-form label { font-weight: 600; font-size: 0.875rem; overflow-wrap: anywhere; }
.redirect-form input { width: 100%; min-width: 0; min-height: 44px; box-sizing: border-box; padding: 0.5rem 0.75rem; font: inherit; font-size: 1rem; color: var(--color-text); background: var(--color-surface); border: 1px solid var(--color-border); border-radius: var(--radius-md); }
.redirect-form input[aria-invalid="true"] { border-color: var(--color-danger); }
.redirect-form__error { margin: 0; color: var(--color-danger); font-size: 0.875rem; overflow-wrap: anywhere; }
.redirect-form__actions { display: flex; flex-wrap: wrap; gap: 0.5rem; }
.redirect-form__actions .btn { min-height: 44px; }

.cards-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 0.75rem;
}
.summary {
  appearance: none;
  display: block;
  text-align: left;
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  padding: 0.75rem 1rem;
  border-radius: var(--radius-md);
  cursor: pointer;
}
.summary:not(button) { cursor: default; }
.summary.is-active {
  border-color: var(--color-primary);
  box-shadow: 0 0 0 3px rgba(15,23,42,0.06);
}
.summary__label {
  font-size: 0.75rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--color-text-muted);
}
.summary__value { font-size: 1.75rem; font-weight: 600; margin-top: 4px; }
.summary[data-tone="success"] .summary__value { color: var(--color-success); }
.summary[data-tone="info"]    .summary__value { color: #1d4ed8; }
.summary[data-tone="danger"]  .summary__value { color: var(--color-danger); }
.summary[data-tone="muted"]   .summary__value { color: var(--color-text-muted); }

.chip {
  appearance: none;
  padding: 0.25rem 0.75rem;
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  border-radius: 999px;
  font-size: 0.875rem;
  cursor: pointer;
  color: var(--color-text);
}
.chip.is-active {
  background: var(--color-primary);
  border-color: var(--color-primary);
  color: white;
}

.urls-table { width: 100%; border-collapse: collapse; }
.urls-table thead tr { background: var(--color-bg); text-align: left; }
.urls-table th { padding: 0.75rem 1rem; font-size: 0.875rem; font-weight: 600; }
.urls-table td { padding: 0.6rem 1rem; border-top: 1px solid var(--color-border); vertical-align: middle; }
.urls-table__path, .urls-table__target {
  font-family: var(--font-mono); font-size: 0.85rem; max-width: 360px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.urls-table__sources .source-tag { margin: 2px 4px 2px 0; }
.source-tag {
  font-size: 0.7rem;
  padding: 0.1rem 0.5rem;
  border-radius: 999px;
  background: var(--color-bg);
  color: var(--color-text-muted);
  border: 1px solid var(--color-border);
}

.status {
  display: inline-block;
  padding: 0.125rem 0.625rem;
  border-radius: 999px;
  font-size: 0.7rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  font-weight: 600;
}
.status--migrated   { background: rgba(22,163,74,0.12);  color: var(--color-success); }
.status--redirected { background: rgba(59,130,246,0.12); color: #1d4ed8; }
.status--excluded   { background: rgba(120,113,108,0.12); color: var(--color-text-muted); }
.status--unhandled  { background: rgba(220,38,38,0.12);  color: var(--color-danger); }
`;
