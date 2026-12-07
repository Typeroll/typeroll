// A form's submissions inbox in the Forms manager: newest first, paginated,
// each answer under its field's label (the field name stays visible beside
// it, as API, MCP and email templates use it), the wording of a ticked consent
// checkbox when the submission recorded it, and, for admins, webhook delivery
// status. Shares the list endpoint with the v1 API and MCP (lib/form-submissions).

import { useEffect, useState } from 'react';
import { Trash2, ChevronDown } from 'lucide-react';

interface SubmissionRow {
  id: string;
  data: Record<string, unknown>;
  created_at: string;
  status?: string;
  action_status?: 'pending' | 'running' | 'failed' | 'notifying' | 'done';
  consents?: Record<string, { text: string; html?: string; step?: string; accepted_at?: string }>;
  webhook_deliveries?: Array<{
    webhook_id?: string;
    status?: 'pending' | 'delivered' | 'failed';
    attempts?: number;
    response_status?: number;
    last_error?: string;
  }>;
}

interface SubmissionField { name: string; label: string; type: string }

interface Props { siteId: string; formId: string; canWrite: boolean; showWebhookStatus: boolean }

export default function FormSubmissions({ siteId, formId, canWrite, showWebhookStatus }: Props) {
  const [rows, setRows] = useState<SubmissionRow[]>([]);
  const [fields, setFields] = useState<SubmissionField[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  async function load(after?: string) {
    setLoading(true);
    setError(null);
    try {
      const url = new URL(`/api/sites/${siteId}/forms/${encodeURIComponent(formId)}/submissions`, window.location.origin);
      if (after) url.searchParams.set('cursor', after);
      const res = await fetch(url.toString());
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `Load failed (${res.status})`);
      setRows((r) => (after ? [...r, ...data.submissions] : data.submissions));
      if (Array.isArray(data.fields)) setFields(data.fields);
      setCursor(data.next_cursor);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Load failed');
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  async function remove(id: string) {
    if (!confirm('Delete this submission?')) return;
    try {
      const res = await fetch(`/api/sites/${siteId}/forms/${encodeURIComponent(formId)}/submissions/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(`Delete failed (${res.status})`);
      setRows((r) => r.filter((x) => x.id !== id));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Delete failed');
    }
  }

  if (loading && rows.length === 0) return <p className="muted">Loading…</p>;
  if (error) return <p style={{ color: 'var(--color-danger)' }}>{error}</p>;
  if (rows.length === 0) return <p className="muted">No submissions yet.</p>;

  const fieldByName = new Map(fields.map((field) => [field.name, field]));

  return (
    <div className="stack-sm">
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
      {cursor && <button className="btn" onClick={() => load(cursor)} disabled={loading}>{loading ? 'Loading…' : 'Load more'}</button>}
    </div>
  );
}

export function formatSubmissionValue(value: unknown): string {
  return Array.isArray(value) ? value.join(', ') : String(value ?? '');
}
