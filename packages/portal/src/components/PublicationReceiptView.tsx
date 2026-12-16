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

const STATUS_LABEL: Record<ReceiptStatus, string> = {
  passed: 'Verified',
  passed_with_warnings: 'Verified with warnings',
  partial: 'Partly verified',
  failed: 'Failed',
  not_checked: 'Not checked',
  not_recorded: 'Not recorded',
  not_applicable: 'None',
};

const CHECK_LABEL: Record<keyof PublicationReceipt['checks'], string> = {
  pages: 'Pages built',
  internal_links: 'Internal links',
  published_files: 'Published files',
  media: 'Media files',
  redirects: 'Redirects',
};

const REMAINING_LABEL: Record<string, string> = {
  visual_review: 'Look at the pages',
  content_correctness: 'Check the content',
  external_links: 'External links',
  redirect_sample: 'Redirect sample',
  unverified_checks: 'Checks without a result',
};

export function receiptStatusLabel(status: ReceiptStatus): string { return STATUS_LABEL[status] ?? status; }

/** One line for the collapsed summary: how many checks passed, and the changed pages. */
export function receiptHeadline(receipt: PublicationReceipt): string {
  if (receipt.unchanged) return 'Nothing new was published';
  const checks = Object.values(receipt.checks);
  const verified = checks.filter(check => check.status === 'passed' || check.status === 'passed_with_warnings' || check.status === 'not_applicable').length;
  const changed = receipt.changed_pages?.compared ? ` · ${receipt.changed_pages.added + receipt.changed_pages.changed} pages changed` : '';
  return `Verified by Typeroll: ${verified} of ${checks.length} checks${changed}`;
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
      if (!res.ok) throw new Error(data.error ?? 'Could not load the file list.');
      setState({ files: more && state ? [...state.files, ...data.files] : data.files, total: data.total, cursor: data.next_cursor, compared: data.compared });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the file list.');
    } finally { setBusy(false); }
  }

  if (!state) return (
    <div className="receipt__files">
      <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => void load(false)}>{busy ? 'Loading…' : 'Show published files'}</button>
      {error && <p className="receipt__error" role="alert">{error}</p>}
    </div>
  );
  return (
    <div className="receipt__files" data-published-files>
      <div className="receipt__files-bar">
        <span>{state.total} {changedOnly ? 'changed' : ''} {state.total === 1 ? 'entry' : 'entries'}</span>
        {state.compared && <label><input type="checkbox" checked={changedOnly} disabled={busy} onChange={event => { setChangedOnly(event.target.checked); void load(false, event.target.checked); }} /> Changed only</label>}
      </div>
      <table className="receipt__table">
        <thead><tr><th>Path</th><th>Size</th><th>SHA-256</th>{state.compared && <th>Change</th>}</tr></thead>
        <tbody>
          {state.files.map(file => (
            <tr key={file.path}>
              <td>{file.kind === 'page' && website ? <a href={`${website}${file.path}`} target="_blank" rel="noopener noreferrer">{file.path}</a> : file.path}
                {file.redirect_target && <span className="receipt__muted"> → {file.redirect_target}</span>}{file.kind === 'removed' && <span className="receipt__muted"> (removed)</span>}</td>
              <td>{formatBytes(file.size)}</td>
              <td><code title={file.sha256 ?? undefined}>{file.sha256 ? file.sha256.slice(0, 12) : '—'}</code></td>
              {state.compared && <td>{file.change ?? ''}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {state.cursor && <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => void load(true)}>{busy ? 'Loading…' : 'Load more'}</button>}
      {error && <p className="receipt__error" role="alert">{error}</p>}
    </div>
  );
}

export function PublicationReceiptView({ siteId, receipt, className }: { siteId: string; receipt: PublicationReceipt | null | undefined; className?: string }) {
  if (!receipt) return null;
  const changed = receipt.changed_pages;
  return (
    <details className={`receipt ${className ?? ''}`} data-publication-receipt>
      <summary>{receiptHeadline(receipt)}</summary>
      {receipt.note && <p>{receipt.note}</p>}
      {!receipt.unchanged && <>
        <ul className="receipt__checks">
          {(Object.keys(receipt.checks) as Array<keyof PublicationReceipt['checks']>).map(name => {
            const check = receipt.checks[name];
            return (
              <li key={name} data-check={name} data-status={check.status}>
                <strong>{CHECK_LABEL[name]}: {receiptStatusLabel(check.status)}</strong>
                <span className="receipt__muted">{check.checked_at ? ` · ${new Date(check.checked_at).toLocaleString()}` : ''}</span>
                <div>{check.summary}</div>
              </li>
            );
          })}
        </ul>
        {changed && (
          <div className="receipt__section" data-changed-pages>
            <strong>Changed pages</strong>
            {!changed.compared ? <p>First publication of this version: there is no previous one to compare with.</p>
              : changed.total === 0 ? <p>No page changed since the previous publication.</p>
                : <>
                  <p>{changed.added} new, {changed.changed} changed, {changed.removed} removed since the previous publication. Review these first.</p>
                  <ul className="receipt__paths">
                    {changed.sample.map(path => <li key={path}>{receipt.website ? <a href={`${receipt.website}${path}`} target="_blank" rel="noopener noreferrer">{path}</a> : path}</li>)}
                  </ul>
                  {changed.truncated && <p className="receipt__muted">More are listed with Changed only in the published files below.</p>}
                </>}
          </div>
        )}
        {receipt.remaining_checks.length > 0 && (
          <div className="receipt__section" data-remaining-checks>
            <strong>Still to check by a person or agent</strong>
            <ul>
              {receipt.remaining_checks.map(item => (
                <li key={item.check}><strong>{REMAINING_LABEL[item.check] ?? item.check} ({item.sample_size} {item.sample_size === 1 ? 'item' : 'items'}):</strong> {item.why} {item.how}</li>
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
