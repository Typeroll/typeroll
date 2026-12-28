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
import { dateLocale, formsTranslator, hasFormsText, type Labels } from './forms-i18n';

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

interface Props { siteId: string; formId: string; canWrite: boolean; showWebhookStatus: boolean; canReviewSpam?: boolean; /** The component's words in the person's interface language; English when left out. */ labels?: Labels }

/** Why the spam checks held a submission back, in words (English; the catalog's `forms.submissions.spam_reason.*` carry every language). */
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

export default function FormSubmissions({ siteId, formId, canWrite, showWebhookStatus, canReviewSpam = false, labels }: Props) {
  const t = formsTranslator(labels);
  const spamReason = (reason: string) => hasFormsText(`forms.submissions.spam_reason.${reason}`) ? t(`forms.submissions.spam_reason.${reason}`) : SPAM_REASON_LABELS[reason] ?? reason;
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
      if (!res.ok) throw new Error(data.error ?? t('forms.submissions.load_failed_status', { status: res.status }));
      setRows((r) => (after ? [...r, ...data.submissions] : data.submissions));
      if (Array.isArray(data.fields)) setFields(data.fields);
      if (typeof data.spam_count === 'number') setSpamCount(data.spam_count);
      setCursor(data.next_cursor);
      setCanExport(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : t('forms.submissions.load_failed'));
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
          throw new Error(data.error ?? t('forms.submissions.export_failed_status', { status: res.status }));
        }
        const count = Number(res.headers.get('Typeroll-Export-Rows') ?? 0);
        next = res.headers.get('Typeroll-Export-Next-Cursor');
        if (count > 0) {
          files++;
          total += count;
          saveBlob(await res.blob(), submissionsExportPartName(submissionsExportFileName(res.headers.get('Content-Disposition'), `submissions.${format}`), files));
        }
      } while (next);
      setExportNote({ ok: true, text: submissionsExportSummary(total, files, t) });
    } catch (e) {
      setExportNote({ ok: false, text: e instanceof Error ? e.message : t('forms.submissions.export_failed') });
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
      if (!res.ok) throw new Error(data.error ?? t('forms.submissions.update_failed_status', { status: res.status }));
      setRows((r) => r.filter((x) => x.id !== id));
      setSpamCount((n) => (n === null ? n : Math.max(0, n + (spam ? 1 : -1))));
    } catch (e) {
      setError(e instanceof Error ? e.message : t('forms.submissions.update_failed'));
    }
  }

  async function remove(id: string) {
    if (!await confirmInPage({ ...dangerConfirmation(t('forms.submissions.delete_title'), t('forms.submissions.delete_body'), t('forms.submissions.delete_confirm')), cancelLabel: t('forms.common.cancel') })) return;
    try {
      const res = await fetch(`/api/sites/${siteId}/forms/${encodeURIComponent(formId)}/submissions/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(t('forms.common.delete_failed_status', { status: res.status }));
      setRows((r) => r.filter((x) => x.id !== id));
    } catch (e) {
      setError(e instanceof Error ? e.message : t('forms.common.delete_failed'));
    }
  }

  const tabs = canReviewSpam ? (
    <div className="row" role="group" aria-label={t('forms.submissions.view_aria')}>
      <button type="button" className={view === 'inbox' ? 'btn' : 'btn btn--secondary'} aria-pressed={view === 'inbox'} onClick={() => show('inbox')}>{t('forms.submissions.inbox')}</button>
      <button type="button" className={view === 'spam' ? 'btn' : 'btn btn--secondary'} aria-pressed={view === 'spam'} onClick={() => show('spam')}>
        {spamCount ? t('forms.submissions.spam_count', { count: spamCount }) : t('forms.submissions.spam')}
      </button>
    </div>
  ) : null;
  const exportControl = canExport ? (
    <div className="row" role="group" aria-label={t('forms.submissions.export_aria')} style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
      <span className="text-sm muted">{t(view === 'spam' ? 'forms.submissions.export_spam' : 'forms.submissions.export_inbox')}</span>
      <button type="button" className="btn btn--secondary btn--sm" disabled={exporting !== null} onClick={() => exportAs('csv')}
        title={t('forms.submissions.export_csv_title')}>
        {exporting === 'csv' ? t('forms.submissions.exporting') : 'CSV'}
      </button>
      <button type="button" className="btn btn--secondary btn--sm" disabled={exporting !== null} onClick={() => exportAs('json')}
        title={t('forms.submissions.export_json_title')}>
        {exporting === 'json' ? t('forms.submissions.exporting') : 'JSON'}
      </button>
      {exportNote && <span className="text-sm" role="status" style={exportNote.ok ? undefined : { color: 'var(--color-danger)' }}>{exportNote.text}</span>}
    </div>
  ) : null;
  const spamNote = view === 'spam'
    ? <p className="text-sm muted">{t('forms.submissions.spam_note')}</p>
    : null;

  if (loading && rows.length === 0) return <div className="stack-sm">{tabs}<p className="muted">{t('forms.common.loading')}</p></div>;
  if (error) return <div className="stack-sm">{tabs}<p style={{ color: 'var(--color-danger)' }}>{error}</p></div>;
  if (rows.length === 0) return <div className="stack-sm">{tabs}{spamNote}<p className="muted">{t(view === 'spam' ? 'forms.submissions.no_spam' : 'forms.submissions.empty')}</p></div>;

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
                  <span className="submission-card__label">{t('forms.submissions.item')} {s.status === 'partial' && <em className="muted">{t('forms.submissions.partial')}</em>}</span>
                  <time className="submission-card__time" dateTime={s.created_at}>{new Date(s.created_at).toLocaleString(dateLocale(labels))}</time>
                  {preview && <span className="submission-card__preview">{preview}</span>}
                  {view === 'spam' && s.spam && <span className="text-sm muted submission-card__spam">{s.spam.reasons.map(spamReason).join(', ')}</span>}
                </span>
              </button>
              <div className="submission-card__actions">
                {s.action_status && <span className={`text-sm submission-card__status submission-card__status--${s.action_status === 'done' ? 'delivered' : s.action_status === 'failed' ? 'failed' : 'pending'}`}>
                  {t('forms.submissions.app_actions', { status: hasFormsText(`forms.submissions.action_status.${s.action_status}`) ? t(`forms.submissions.action_status.${s.action_status}`) : s.action_status })}
                </span>}
                {showWebhookStatus && s.webhook_deliveries?.map((delivery, index) => (
                  <span
                    key={`${delivery.webhook_id}-${index}`}
                    className={`text-sm submission-card__status submission-card__status--${delivery.status ?? 'pending'}`}
                    title={delivery.last_error ?? `HTTP ${delivery.response_status ?? t('forms.submissions.webhook_status.pending')}`}
                  >
                    {t('forms.submissions.webhook', { status: delivery.status ? (hasFormsText(`forms.submissions.webhook_status.${delivery.status}`) ? t(`forms.submissions.webhook_status.${delivery.status}`) : delivery.status) : '' })}
                  </span>
                ))}
                {canReviewSpam && (view === 'spam'
                  ? <button type="button" className="btn btn--secondary" onClick={() => setSpam(s.id, false)}>{t('forms.submissions.not_spam')}</button>
                  : <button type="button" className="btn btn--secondary" onClick={() => setSpam(s.id, true)}>{t('forms.submissions.mark_spam')}</button>)}
                {canWrite && (
                  <button type="button" className="btn-icon" aria-label={t('forms.submissions.delete_confirm')} onClick={() => remove(s.id)}>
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
                  const label = consent || field?.type === 'gdpr_consent' ? t('forms.submissions.consent') : field?.label || key;
                  return (
                    <div className="submission-data__row" key={key} data-field={key}>
                      <dt title={t('forms.submissions.field_name_title', { name: key })}>
                        {label}
                        {label !== key && <span className="muted text-sm submission-data__name" style={{ display: 'block', fontWeight: 400 }}>{key}</span>}
                      </dt>
                      <dd>
                        {formatSubmissionValue(value)}
                        {consent && <span className="text-sm submission-data__consent" style={{ display: 'block', marginTop: '0.25rem' }} title={t('forms.submissions.consent_title')}>{t('forms.submissions.consent_text', { text: consent.text })}</span>}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            )}
          </div>
        );
      })}
      {cursor && <button className="btn" onClick={() => load(cursor, view)} disabled={loading}>{loading ? t('forms.common.loading') : t('forms.submissions.load_more')}</button>}
    </div>
  );
}

export function formatSubmissionValue(value: unknown): string {
  return Array.isArray(value) ? value.join(', ') : String(value ?? '');
}
