// Forms list + create/delete for the portal Forms admin area. Per-form editing
// (simple fields, actions, submissions) lives on the form detail page.

import { useState } from 'react';
import { Inbox, Trash2, Plus, Mail } from 'lucide-react';
import { formIdFromName } from '../lib/forms/form-id';
import { askInPage, dangerConfirmation } from '../lib/confirm-dialog';
import { formsTranslator, type Labels } from './forms-i18n';

interface FormRow {
  id: string;
  name: string;
  kind: string;
  field_count: number;
  step_count: number;
  has_steps: boolean;
  action_count: number;
  submission_count: number;
  created_at: string;
}

interface Props {
  siteId: string;
  initialForms: FormRow[];
  canWrite: boolean;
  /** May delete submissions, as the forms API decides (the site capability "forms"). */
  canDeleteSubmissions?: boolean;
  /** Open the new-form panel at once (`?new=1`, the Form block's "Create form…" link). */
  startCreating?: boolean;
  /** The label of the field a new form starts with, in the Site's language. */
  emailFieldLabel?: string;
  /** The component's words in the person's interface language; English when left out. */
  labels?: Labels;
}

const ID_RE = /^[a-z][a-z0-9_-]{0,62}$/;

export default function FormsManager({ siteId, initialForms, canWrite, canDeleteSubmissions = false, startCreating = false, emailFieldLabel = 'Email', labels }: Props) {
  const t = formsTranslator(labels);
  const [forms, setForms] = useState<FormRow[]>(initialForms);
  const [creating, setCreating] = useState(startCreating && canWrite);
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  // The ID follows the name until someone edits the ID itself.
  const [idEdited, setIdEdited] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function createForm(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const fid = id.trim();
    if (!ID_RE.test(fid)) {
      setError(t('forms.manager.id_invalid'));
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/sites/${siteId}/forms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: fid,
          name: name.trim() || fid,
          // A form needs at least one field; seed a sensible default the admin
          // can rename in the form's simple field builder.
          fields: [{ name: 'email', type: 'email', label: emailFieldLabel, required: true }],
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? t('forms.manager.create_failed_status', { status: res.status }));
      window.location.href = `/app/sites/${siteId}/forms/${fid}`;
    } catch (e) {
      setError(e instanceof Error ? e.message : t('forms.manager.create_failed'));
      setBusy(false);
    }
  }

  async function deleteForm(form: FormRow) {
    const formId = form.id;
    const answer = await askInPage({
      ...dangerConfirmation(t('forms.manager.delete_title', { name: form.name }), t(canDeleteSubmissions ? 'forms.manager.delete_body_choice' : 'forms.manager.delete_body_kept'), t('forms.manager.delete_confirm')),
      cancelLabel: t('forms.common.cancel'),
      checkbox: canDeleteSubmissions ? { label: t('forms.manager.delete_also_submissions') } : undefined,
    });
    if (!answer) return;
    const alsoSubs = answer.checked;
    setError(null);
    try {
      const res = await fetch(
        `/api/sites/${siteId}/forms/${encodeURIComponent(formId)}${alsoSubs ? '?delete_submissions=true' : ''}`,
        { method: 'DELETE' },
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? t('forms.common.delete_failed_status', { status: res.status }));
      }
      setForms((f) => f.filter((x) => x.id !== formId));
    } catch (e) {
      setError(e instanceof Error ? e.message : t('forms.common.delete_failed'));
    }
  }

  return (
    <div className="stack">
      {error && <p style={{ color: 'var(--color-danger)' }}>{error}</p>}

      {forms.length === 0 && <p className="muted">{t('forms.manager.empty')}</p>}

      <div className="stack" style={{ gap: '0.5rem' }}>
        {forms.map((f) => (
          <div key={f.id} className="card forms-list__item">
            <Inbox size={18} aria-hidden />
            <div className="forms-list__body">
              <div className="forms-list__heading">
                <a className="forms-list__name" href={`/app/sites/${siteId}/forms/${f.id}`}>{f.name}</a>
                <span className="muted text-sm forms-list__id">{f.id}</span>
              </div>
              <span className="text-sm muted forms-list__meta">
                <span>
                  {t('forms.manager.submissions', { count: f.submission_count })}
                  {` · ${t('forms.manager.fields', { count: f.field_count })}`}
                  {f.step_count > 1 && ` · ${t('forms.manager.steps', { count: f.step_count })}`}
                </span>
                {f.action_count > 0 && (
                  <span className="forms-list__email-count" title={t('forms.manager.action_count', { count: f.action_count })}>
                    <Mail size={14} aria-hidden /> {f.action_count}
                  </span>
                )}
              </span>
            </div>
            {canWrite && (
              <button type="button" className="btn-icon" aria-label={t('forms.manager.delete_aria', { name: f.name })} onClick={() => void deleteForm(f)}>
                <Trash2 size={16} aria-hidden />
              </button>
            )}
          </div>
        ))}
      </div>

      {canWrite && (
        creating ? (
          <form onSubmit={createForm} className="card stack" style={{ maxWidth: 480 }}>
            <h2 style={{ fontSize: '1rem' }}>{t('forms.manager.new_form')}</h2>
            <label className="field">
              <span>{t('forms.common.name')}</span>
              <input value={name} placeholder={t('forms.manager.name_placeholder')} autoFocus
                onChange={(e) => { setName(e.target.value); if (!idEdited) setId(formIdFromName(e.target.value)); }} />
            </label>
            <label className="field">
              <span>{t('forms.manager.id')}</span>
              <input value={id} placeholder="contact" aria-describedby="new-form-id-help"
                onChange={(e) => { setId(e.target.value); setIdEdited(e.target.value !== ''); }} />
              <span id="new-form-id-help" className="muted text-sm">
                {t('forms.manager.id_help')}
              </span>
            </label>
            <div className="row" style={{ gap: '0.5rem' }}>
              <button type="submit" className="btn btn-primary" disabled={busy}>{t('forms.manager.create')}</button>
              <button type="button" className="btn btn--secondary" onClick={() => { setCreating(false); setError(null); setIdEdited(false); }}>{t('forms.common.cancel')}</button>
            </div>
          </form>
        ) : (
          <button className="btn" onClick={() => setCreating(true)} style={{ alignSelf: 'flex-start' }}>
            <Plus size={16} aria-hidden /> {t('forms.manager.new_form')}
          </button>
        )
      )}
    </div>
  );
}
