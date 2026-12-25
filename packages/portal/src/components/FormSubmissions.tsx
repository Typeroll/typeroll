// A form's submissions inbox in the Forms manager: newest first, paginated,
// each answer under its field's label (the field name stays visible beside
// it, as API, MCP and email templates use it), the wording of a ticked consent
// checkbox when the submission recorded it, and, for admins, webhook delivery
// status and a Spam view: submissions the spam checks held back (with the
// reasons), which an admin releases to the inbox (running their held actions)
// or marks by hand. Whoever can read the list can export what the view shows
// as a CSV or JSON file (lib/form-submissions-export). Shares the endpoints
// with the v1 API and MCP (lib/form-submissions).

import { useEffect, useState } from 'react';
import { Trash2, ChevronDown } from 'lucide-react';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';
import {
  submissionsExportFileName, submissionsExportPartName, submissionsExportSummary, submissionsExportUrl, type SubmissionsExportFormat,
} from './form-submissions-export-model';

interface SubmissionRow {
  id: string;
  data: Record<string, unknown>;
  created_at: string;
  status?: string;
  action_status?: 'pending' | 'running' | 'failed' | 'notifying' | 'done';
  consents?: Record<string, { text: string; html?: string; step?: string; accepted_at?: string }>;
  spam?: { status: 'flagged' | 'marked' | 'cleared'; score: number; reasons: string[]; held_actions?: boolean } | null;
  webhook_deliveries?: Array<{
    webhook_id?: string;
    status?: 'pending' | 'delivered' | 'failed';
    attempts?: number;
    response_status?: number;
    last_error?: string;
  }>;
}

interface SubmissionField { name: string; label: string; type: string }

interface Props { siteId: string; formId: string; canWrite: boolean; showWebhookStatus: boolean; canReviewSpam?: boolean }

/** Why the spam checks held a submission back, in words. */
export const SPAM_REASON_LABELS: Record<string, string> = {
  honeypot: 'filled in the hidden field',
  turnstile_missing: 'no Turnstile answer',
  no_ticket: 'sent without the page',
  unscripted_post: 'sent without the form script',
  links: 'several links',
  link_markup: 'link markup',
  link_in_field: 'link in a one-line field',
  html_markup: 'HTML markup in an answer',
  html_tag: 'an HTML tag in an answer',
  template_probe: 'a template-injection probe in an answer',
  script_markup: 'script markup in an answer',
  spam_terms: 'spam terms',
  price_template: 'price question template',
  same_value: 'same text in every field',
  script_mismatch: 'text in another script',
  manual: 'marked by hand',
};

type View = 'inbox' | 'spam';

/** Save a blob under a file name through a temporary link. */
function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export default function FormSubmissions({ siteId, formId, canWrite, showWebhookStatus, canReviewSpam = false }: Props) {
  const [view, setView] = useState<View>('inbox');
  const [spamCount, setSpamCount] = useState<number | null>(null);
  const [rows, setRows] = useState<SubmissionRow[]>([]);
  const [fields, setFields] = useState<SubmissionField[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  // Exporting needs what listing needs (the forms capability), so the control
  // appears once a list has loaded.
  const [canExport, setCanExport] = useState(false);
  const [exporting, setExporting] = useState<SubmissionsExportFormat | null>(null);
  const [exportNote, setExportNote] = useState<{ ok: boolean; text: string } | null>(null);

  async function load(after?: string, which: View = view) {
    setLoading(true);
    setError(null);
    try {
      const url = new URL(`/api/sites/${siteId}/forms/${encodeURIComponent(formId)}/submissions`, window.location.origin);
      if (after) url.searchParams.set('cursor', after);
      if (which === 'spam') url.searchParams.set('spam', 'only');
      const res = await fetch(url.toString());
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Load failed (${res.status})`);
      setRows((r) => (after ? [...r, ...data.submissions] : data.submissions));
      if (Array.isArray(data.fields)) setFields(data.fields);
      if (typeof data.spam_count === 'number') setSpamCount(data.spam_count);
      setCursor(data.next_cursor);
      setCanExport(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Load failed');
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  function show(next: View) {
    if (next === view) return;
    setView(next);
    setRows([]);
    setOpen(null);
    setExportNote(null);
    void load(undefined, next);
  }

  /** Download what the current view shows. A large export arrives as several files, one per part. */
  async function exportAs(format: SubmissionsExportFormat) {
    setExporting(format);
    setExportNote(null);
    try {
      let next: string | null = null;
      let files = 0;
      let total = 0;
      do {
        const res: Response = await fetch(submissionsExportUrl(window.location.origin, siteId, formId, format, view, next));
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error ?? `Export failed (${res.status})`);
        }
        const count = Number(res.headers.get('Typeroll-Export-Rows') ?? 0);
        next = res.headers.get('Typeroll-Export-Next-Cursor');
        if (count > 0) {
          files++;
          total += count;
          saveBlob(await res.blob(), submissionsExportPartName(submissionsExportFileName(res.headers.get('Content-Disposition'), `submissions.${format}`), files));
        }
      } while (next);
      setExportNote({ ok: true, text: submissionsExportSummary(total, files) });
    } catch (e) {
      setExportNote({ ok: false, text: e instanceof Error ? e.message : 'Export failed' });
    } finally {
      setExporting(null);
    }
  }

  async function setSpam(id: string, spam: boolean) {
    setError(null);
    try {
      const res = await fetch(`/api/sites/${siteId}/forms/${encodeURIComponent(formId)}/submissions/${encodeURIComponent(id)}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ spam }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `Update failed (${res.status})`);
      setRows((r) => r.filter((x) => x.id !== id));
      setSpamCount((n) => (n === null ? n : Math.max(0, n + (spam ? 1 : -1))));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Update failed');
    }
  }

  async function remove(id: string) {
    if (!await confirmInPage(dangerConfirmation('Delete this submission?', 'It is removed at once and cannot be restored.', 'Delete submission'))) return;
    try {
      const res = await fetch(`/api/sites/${siteId}/forms/${encodeURIComponent(formId)}/submissions/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(`Delete failed (${res.status})`);
      setRows((r) => r.filter((x) => x.id !== id));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Delete failed');
    }
  }

  const tabs = canReviewSpam ? (
    <div className="row" role="group" aria-label="Submissions view">
      <button type="button" className={view === 'inbox' ? 'btn' : 'btn btn--secondary'} aria-pressed={view === 'inbox'} onClick={() => show('inbox')}>Inbox</button>
      <button type="button" className={view === 'spam' ? 'btn' : 'btn btn--secondary'} aria-pressed={view === 'spam'} onClick={() => show('spam')}>
        Spam{spamCount ? ` (${spamCount})` : ''}
      </button>
    </div>
  ) : null;
  const exportControl = canExport ? (
    <div className="row" role="group" aria-label="Export submissions" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
      <span className="text-sm muted">Export {view === 'spam' ? 'spam' : 'the inbox'}:</span>
      <button type="button" className="btn btn--secondary btn--sm" disabled={exporting !== null} onClick={() => exportAs('csv')}
        title="For spreadsheets. A value that starts with =, +, - or @ gets a single quote in front, so it is never run as a formula.">
        {exporting === 'csv' ? 'Exporting…' : 'CSV'}
      </button>
      <button type="button" className="btn btn--secondary btn--sm" disabled={exporting !== null} onClick={() => exportAs('json')}
        title="The values exactly as they were submitted.">
        {exporting === 'json' ? 'Exporting…' : 'JSON'}
      </button>
      {exportNote && <span className="text-sm" role="status" style={exportNote.ok ? undefined : { color: 'var(--color-danger)' }}>{exportNote.text}</span>}
    </div>
  ) : null;
  const spamNote = view === 'spam'
    ? <p className="text-sm muted">Held back by the spam checks: not in the inbox, and no notifications, webhooks or app actions have run. Not spam moves a submission to the inbox and runs them. Spam is deleted after 30 days.</p>
    : null;

  if (loading && rows.length === 0) return <div className="stack-sm">{tabs}<p className="muted">Loading…</p></div>;
  if (error) return <div className="stack-sm">{tabs}<p style={{ color: 'var(--color-danger)' }}>{error}</p></div>;
  if (rows.length === 0) return <div className="stack-sm">{tabs}{spamNote}<p className="muted">{view === 'spam' ? 'No spam.' : 'No submissions yet.'}</p></div>;

  const fieldByName = new Map(fields.map((field) => [field.name, field]));

  return (
    <div className="stack-sm">
      {tabs}
      {spamNote}
      {exportControl}
      {rows.map((s) => {
        const entries = Object.entries(s.data ?? {});
        const preview = entries.slice(0, 2).map(([, value]) => formatSubmissionValue(value)).filter(Boolean).join(' · ');
        const detailsId = `submission-details-${s.id}`;
        const expanded = open === s.id;
        return (
          <div key={s.id} className="card submission-card">
            <div className="submission-card__header">
              <button
                type="button"
                className="submission-card__toggle"
                aria-expanded={expanded}
                aria-controls={detailsId}
                onClick={() => setOpen(expanded ? null : s.id)}
              >
                <ChevronDown className="submission-card__toggle-icon" size={18} aria-hidden />
                <span className="submission-card__summary">
                  <span className="submission-card__label">Submission {s.status === 'partial' && <em className="muted">(partial)</em>}</span>
                  <time className="submission-card__time" dateTime={s.created_at}>{new Date(s.created_at).toLocaleString()}</time>
                  {preview && <span className="submission-card__preview">{preview}</span>}
                  {view === 'spam' && s.spam && <span className="text-sm muted submission-card__spam">{s.spam.reasons.map((reason) => SPAM_REASON_LABELS[reason] ?? reason).join(', ')}</span>}
                </span>
              </button>
              <div className="submission-card__actions">
                {s.action_status && <span className={`text-sm submission-card__status submission-card__status--${s.action_status === 'done' ? 'delivered' : s.action_status === 'failed' ? 'failed' : 'pending'}`}>
                  App actions: {{ pending: 'waiting', running: 'processing', failed: 'needs attention', notifying: 'completed; sending notifications', done: 'completed' }[s.action_status]}
                </span>}
                {showWebhookStatus && s.webhook_deliveries?.map((delivery, index) => (
                  <span
                    key={`${delivery.webhook_id}-${index}`}
                    className={`text-sm submission-card__status submission-card__status--${delivery.status ?? 'pending'}`}
                    title={delivery.last_error ?? `HTTP ${delivery.response_status ?? 'pending'}`}
                  >
                    webhook: {delivery.status}
                  </span>
                ))}
                {canReviewSpam && (view === 'spam'
                  ? <button type="button" className="btn btn--secondary" onClick={() => setSpam(s.id, false)}>Not spam</button>
                  : <button type="button" className="btn btn--secondary" onClick={() => setSpam(s.id, true)}>Mark as spam</button>)}
                {canWrite && (
                  <button type="button" className="btn-icon" aria-label="Delete submission" onClick={() => remove(s.id)}>
                    <Trash2 size={16} aria-hidden />
                  </button>
                )}
              </div>
            </div>
            {expanded && (
              <dl className="submission-data" id={detailsId}>
                {entries.map(([key, value]) => {
                  const field = fieldByName.get(key);
                  const consent = s.consents?.[key];
                  // A consent checkbox's label is its whole text; the row says
                  // "Consent" and shows the wording the visitor agreed to below.
                  const label = consent || field?.type === 'gdpr_consent' ? 'Consent' : field?.label || key;
                  return (
                    <div className="submission-data__row" key={key} data-field={key}>
                      <dt title={`Field name: ${key}`}>
                        {label}
                        {label !== key && <span className="muted text-sm submission-data__name" style={{ display: 'block', fontWeight: 400 }}>{key}</span>}
                      </dt>
                      <dd>
                        {formatSubmissionValue(value)}
                        {consent && <span className="text-sm submission-data__consent" style={{ display: 'block', marginTop: '0.25rem' }} title="The consent text on the saved form when this answer arrived. A form changed but not yet published shows visitors its previous text.">Consent text on the saved form: “{consent.text}”</span>}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            )}
          </div>
        );
      })}
      {cursor && <button className="btn" onClick={() => load(cursor, view)} disabled={loading}>{loading ? 'Loading…' : 'Load more'}</button>}
    </div>
  );
}

export function formatSubmissionValue(value: unknown): string {
  return Array.isArray(value) ? value.join(', ') : String(value ?? '');
}
