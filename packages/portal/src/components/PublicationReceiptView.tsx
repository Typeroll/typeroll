/**
 * The receipt of a succeeded publication (lib/publishing/publication-receipt.ts):
 * what Typeroll verified, the pages that changed since the previous
 * publication, what remains to check by hand with a sample size, and the
 * published file list with sizes and checksums (loaded on request from
 * GET /api/sites/{siteId}/deploys/{jobId}/files, page by page).
 *
 * Shown in Recent deploys and in the editor's Publish menu. Collapsed: it is
 * reference material for a reviewer, not news.
 */
import { useState } from 'react';
import type { PublicationReceipt, ReceiptStatus } from '../lib/publishing/publication-receipt';
import { englishContent, useContentLanguage, useContentT, type ContentT } from './content-i18n';
import { dateLocale } from './publish-words';

const STATUS_LABEL = {
  passed: 'content.publish.receipt.status.passed',
  passed_with_warnings: 'content.publish.receipt.status.passed_with_warnings',
  partial: 'content.publish.receipt.status.partial',
  failed: 'content.publish.receipt.status.failed',
  not_checked: 'content.publish.receipt.status.not_checked',
  not_recorded: 'content.publish.receipt.status.not_recorded',
  not_applicable: 'content.publish.receipt.status.not_applicable',
} as const satisfies Record<ReceiptStatus, string>;

const CHECK_LABEL = {
  pages: 'content.publish.receipt.check.pages',
  internal_links: 'content.publish.receipt.check.internal_links',
  published_files: 'content.publish.receipt.check.published_files',
  media: 'content.publish.receipt.check.media',
  redirects: 'content.publish.receipt.check.redirects',
} as const satisfies Record<keyof PublicationReceipt['checks'], string>;

const REMAINING_LABEL = {
  visual_review: 'content.publish.receipt.remaining.visual_review',
  content_correctness: 'content.publish.receipt.remaining.content_correctness',
  external_links: 'content.publish.receipt.remaining.external_links',
  redirect_sample: 'content.publish.receipt.remaining.redirect_sample',
  unverified_checks: 'content.publish.receipt.remaining.unverified_checks',
} as const;

export function receiptStatusLabel(status: ReceiptStatus, t: ContentT = englishContent): string { return STATUS_LABEL[status] ? t(STATUS_LABEL[status]) : status; }

/** One line for the collapsed summary: how many checks passed, and the changed pages. */
export function receiptHeadline(receipt: PublicationReceipt, t: ContentT = englishContent): string {
  if (receipt.unchanged) return t('content.publish.receipt.nothing_new');
  const checks = Object.values(receipt.checks);
  const verified = checks.filter(check => check.status === 'passed' || check.status === 'passed_with_warnings' || check.status === 'not_applicable').length;
  const changed = receipt.changed_pages?.compared ? ` · ${t('content.publish.receipt.pages_changed', { n: receipt.changed_pages.added + receipt.changed_pages.changed })}` : '';
  return `${t('content.publish.receipt.verified', { verified, total: checks.length })}${changed}`;
}

export function formatBytes(bytes: number | null): string {
  if (bytes === null) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

interface FileRow { path: string; kind: string; size: number | null; sha256: string | null; change?: string; redirect_target?: string }
interface FilePage { total: number; files: FileRow[]; next_cursor: string | null; compared: boolean }

function PublishedFiles({ siteId, jobId, website }: { siteId: string; jobId: string; website: string | null }) {
  const t = useContentT();
  const [changedOnly, setChangedOnly] = useState(false);
  const [state, setState] = useState<{ files: FileRow[]; total: number; cursor: string | null; compared: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load(more: boolean, changed = changedOnly) {
    setBusy(true); setError(null);
    try {
      const query = new URLSearchParams({ limit: '200', ...(changed ? { changed_only: 'true' } : {}), ...(more && state?.cursor ? { cursor: state.cursor } : {}) });
      const res = await fetch(`/api/sites/${siteId}/deploys/${jobId}/files?${query}`, { cache: 'no-store' });
      const data = await res.json() as FilePage & { error?: string };
      if (!res.ok) throw new Error(data.error ?? t('content.publish.receipt.files_failed'));
      setState({ files: more && state ? [...state.files, ...data.files] : data.files, total: data.total, cursor: data.next_cursor, compared: data.compared });
    } catch (e) {
      setError(e instanceof Error ? e.message : t('content.publish.receipt.files_failed'));
    } finally { setBusy(false); }
  }

  if (!state) return (
    <div className="receipt__files">
      <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => void load(false)}>{busy ? t('content.common.loading') : t('content.publish.receipt.show_files')}</button>
      {error && <p className="receipt__error" role="alert">{error}</p>}
    </div>
  );
  return (
    <div className="receipt__files" data-published-files>
      <div className="receipt__files-bar">
        <span>{t(changedOnly ? 'content.publish.receipt.changed_entries' : 'content.publish.receipt.entries', { count: state.total })}</span>
        {state.compared && <label><input type="checkbox" checked={changedOnly} disabled={busy} onChange={event => { setChangedOnly(event.target.checked); void load(false, event.target.checked); }} /> {t('content.publish.receipt.changed_only')}</label>}
      </div>
      <table className="receipt__table">
        <thead><tr><th>{t('content.publish.receipt.path')}</th><th>{t('content.publish.receipt.size')}</th><th>SHA-256</th>{state.compared && <th>{t('content.publish.receipt.change')}</th>}</tr></thead>
        <tbody>
          {state.files.map(file => (
            <tr key={file.path}>
              <td>{file.kind === 'page' && website ? <a href={`${website}${file.path}`} target="_blank" rel="noopener noreferrer">{file.path}</a> : file.path}
                {file.redirect_target && <span className="receipt__muted"> → {file.redirect_target}</span>}{file.kind === 'removed' && <span className="receipt__muted"> {t('content.publish.receipt.removed')}</span>}</td>
              <td>{formatBytes(file.size)}</td>
              <td><code title={file.sha256 ?? undefined}>{file.sha256 ? file.sha256.slice(0, 12) : '—'}</code></td>
              {state.compared && <td>{file.change ?? ''}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {state.cursor && <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => void load(true)}>{busy ? t('content.common.loading') : t('content.publish.receipt.load_more')}</button>}
      {error && <p className="receipt__error" role="alert">{error}</p>}
    </div>
  );
}

export function PublicationReceiptView({ siteId, receipt, className }: { siteId: string; receipt: PublicationReceipt | null | undefined; className?: string }) {
  const t = useContentT(), language = useContentLanguage();
  if (!receipt) return null;
  const changed = receipt.changed_pages;
  return (
    <details className={`receipt ${className ?? ''}`} data-publication-receipt>
      <summary>{receiptHeadline(receipt, t)}</summary>
      {receipt.note && <p>{receipt.note}</p>}
      {!receipt.unchanged && <>
        <ul className="receipt__checks">
          {(Object.keys(receipt.checks) as Array<keyof PublicationReceipt['checks']>).map(name => {
            const check = receipt.checks[name];
            return (
              <li key={name} data-check={name} data-status={check.status}>
                <strong>{t(CHECK_LABEL[name])}: {receiptStatusLabel(check.status, t)}</strong>
                <span className="receipt__muted">{check.checked_at ? ` · ${new Date(check.checked_at).toLocaleString(dateLocale(language))}` : ''}</span>
                <div>{check.summary}</div>
              </li>
            );
          })}
        </ul>
        {changed && (
          <div className="receipt__section" data-changed-pages>
            <strong>{t('content.publish.receipt.changed_pages')}</strong>
            {!changed.compared ? <p>{t('content.publish.receipt.first_publication')}</p>
              : changed.total === 0 ? <p>{t('content.publish.receipt.no_page_changed')}</p>
                : <>
                  <p>{t('content.publish.receipt.changed_summary', { added: changed.added, changed: changed.changed, removed: changed.removed })}</p>
                  <ul className="receipt__paths">
                    {changed.sample.map(path => <li key={path}>{receipt.website ? <a href={`${receipt.website}${path}`} target="_blank" rel="noopener noreferrer">{path}</a> : path}</li>)}
                  </ul>
                  {changed.truncated && <p className="receipt__muted">{t('content.publish.receipt.more_listed')}</p>}
                </>}
          </div>
        )}
        {receipt.remaining_checks.length > 0 && (
          <div className="receipt__section" data-remaining-checks>
            <strong>{t('content.publish.receipt.still_to_check')}</strong>
            <ul>
              {receipt.remaining_checks.map(item => (
                <li key={item.check}><strong>{item.check in REMAINING_LABEL ? t(REMAINING_LABEL[item.check as keyof typeof REMAINING_LABEL]) : item.check} ({t('content.publish.count.items', { count: item.sample_size })}):</strong> {item.why} {item.how}</li>
              ))}
            </ul>
            <p className="receipt__muted">{receipt.request_policy.message}</p>
          </div>
        )}
        {receipt.checks.published_files.status !== 'not_recorded' && receipt.checks.published_files.count !== null && <PublishedFiles siteId={siteId} jobId={receipt.job_id} website={receipt.website} />}
      </>}
      <style>{`
        .receipt { min-width: 0; overflow-wrap: anywhere; }
        .receipt summary { cursor: pointer; }
        .receipt p { margin: 0.35rem 0 0; }
        .receipt ul { margin: 0.35rem 0 0; padding-inline-start: 1.1rem; display: grid; gap: 0.35rem; }
        .receipt__section { margin-top: 0.6rem; }
        .receipt__muted { opacity: 0.8; }
        .receipt__error { color: var(--color-danger); }
        .receipt__files { margin-top: 0.6rem; display: grid; gap: 0.4rem; justify-items: start; }
        .receipt__files-bar { display: flex; gap: 0.75rem; align-items: center; flex-wrap: wrap; }
        .receipt__table { border-collapse: collapse; font-size: 0.8rem; width: 100%; display: block; max-height: 20rem; overflow: auto; }
        .receipt__table th, .receipt__table td { text-align: left; padding: 0.15rem 0.5rem 0.15rem 0; vertical-align: top; }
        .receipt__table a { color: inherit; text-decoration: underline; }
        .receipt__paths a { color: inherit; text-decoration: underline; }
      `}</style>
    </details>
  );
}
