// Per-form admin editor: metadata, a field builder for simple one-step forms,
// registry-driven admin actions, and submissions with webhook delivery status.
// Custom block content and multi-step funnels remain on the block/MCP surface.

import { useEffect, useState } from 'react';
import { announceSaved } from './saved-notice';
import { Plus, Trash2, Mail, ChevronUp, ChevronDown } from 'lucide-react';
import { hasSubmittedRecipient } from '../lib/email/submitted-recipient';
import { tripleBraceFields, unescapedValuesWarning } from '../lib/email/unescaped-values';
import { successEmailWarning, visitorEmailDefaults } from '../lib/forms/success-email';
import { fieldTypeLabel } from '../lib/forms/field-type-labels';
import FormSubmissions from './FormSubmissions';
import { actionText, formsTranslator, rich, type FormsTranslator, type Labels } from './forms-i18n';

interface EmailActionConfig {
  to: string;
  cc?: string;
  bcc?: string;
  reply_to?: string;
  subject: string;
  body: string;
  include_all?: boolean;
  format?: 'html' | 'text';
  allow_unescaped_values?: boolean;
}
// Config is per-type, so it can't be EmailActionConfig any more — this editor
// now renders whatever the registry declares. The email panel narrows back to
// EmailActionConfig where it needs to.
interface FormAction {
  id?: string;
  type: string;
  config: Record<string, unknown>;
  /** Email only: run once when a started submission stops for after_hours. */
  trigger?: 'complete' | 'partial_abandoned';
  after_hours?: number;
}
interface FieldInfo {
  name: string;
  label: string;
  type: string;
  required: boolean;
  placeholder: string;
  options: string[];
}

interface StepInfo {
  id: string;
  title: string;
  submit_label: string;
}

interface InitialForm {
  name: string;
  submit_text: string;
  success_message: string;
  success_redirect_url: string;
  partial_ttl_days: number;
  has_steps: boolean;
  /** Multi-step navigation: per-step button labels, Back and progress. */
  steps: StepInfo[];
  /** null: the render version's default (on from render version 5). */
  allow_back: boolean | null;
  show_progress: false | 'text' | 'bar';
  /** An asterisk after the label of every required field. */
  required_marker: boolean;
  actions: FormAction[];
  option_sources?: Array<{field:string;type:string;config:Record<string,unknown>;notice_field?:string}>;
}

interface Props {
  siteId: string;
  formId: string;
  initialForm: InitialForm;
  fields: FieldInfo[];
  fieldsEditable: boolean;
  /** Authoring hints for the steps, such as a title that repeats a heading. */
  stepWarnings: string[];
  hasConnector: boolean;
  canWrite: boolean;
  canManageActions: boolean;
  /** The site's language: a new email to the visitor is written in it. */
  siteLanguage?: string;
  /** Texts a new field and a new notification start with, in the Site's language; `{name}` in the subject is the form's name. */
  defaults?: { field_label: string; email_field_label: string; notification_subject: string; notification_body: string };
  /** The editor's own words in the person's interface language; English when left out. What visitors read (labels, button text, messages) is the form's content and is never translated here. */
  labels?: Labels;
}

type Tab = 'overview' | 'email' | 'submissions';

export default function FormEditor({ siteId, formId, initialForm, fields: initialFields, fieldsEditable, stepWarnings, hasConnector, canWrite, canManageActions, siteLanguage, defaults, labels }: Props) {
  const t = formsTranslator(labels);
  const [tab, setTab] = useState<Tab>('overview');
  const [form, setForm] = useState<InitialForm>(initialForm);
  const [fields, setFields] = useState<FieldInfo[]>(initialFields);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function patch<K extends keyof InitialForm>(key: K, value: InitialForm[K]) {
    setForm((f) => ({ ...f, [key]: value }));
  }
  const multiStep = form.steps.length > 1;
  function patchStepLabel(id: string, label: string) {
    patch('steps', form.steps.map((step) => (step.id === id ? { ...step, submit_label: label } : step)));
  }

  function selectTab(next: Tab) {
    setTab(next);
    setMsg(null);
    setError(null);
  }

  async function save() {
    setSaving(true);
    setError(null);
    setMsg(null);
    try {
      const res = await fetch(`/api/sites/${siteId}/forms/${encodeURIComponent(formId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: form.name,
          submit_text: form.submit_text,
          success_message: form.success_message,
          success_redirect_url: form.success_redirect_url,
          partial_ttl_days: form.partial_ttl_days,
          required_marker: form.required_marker,
          ...(multiStep ? {
            step_labels: Object.fromEntries(form.steps.map((step) => [step.id, step.submit_label])),
            allow_back: form.allow_back,
            show_progress: form.show_progress,
          } : {}),
          ...(canManageActions ? { actions: form.actions, option_sources: form.option_sources??[] } : {}),
          ...(fieldsEditable ? { fields } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? t('forms.common.save_failed_status', { status: res.status }));
      setMsg(t('forms.common.saved'));
      announceSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : t('forms.common.save_failed'));
    } finally {
      setSaving(false);
    }
  }

  // ─── Actions ────────────────────────────────────────────────────────────
  // Types come from the registry, not from this file. An app that contributes
  // an action shows up here without a change — which is the whole reason
  // /form-capabilities exists: this editor used to be able to offer only the
  // one type it was hand-coded for.
  const [caps, setCaps] = useState<{
    option_sources?:Array<{type:string;label:string;config_fields:Array<{key:string;label:string;type:string}>}>;
    actions: Array<{ type: string; label: string; description?: string; admin_only: boolean; has_before: boolean; config_fields: Array<{ key: string; label: string; type: string; help?: string; default?: unknown; required?: boolean; options?: string[]; placeholder?: string }> }>;
    available_integrations?: Array<{ id: string; name: string }>;
  } | null>(null);
  useEffect(() => {
    fetch(`/api/sites/${siteId}/form-capabilities`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setCaps(d))
      .catch(() => { /* the email editor below still works without it */ });
  }, [siteId]);

  function addTypedAction(type: string) {
    const def = caps?.actions.find((a) => a.type === type);
    const config: Record<string, unknown> = {};
    for (const f of def?.config_fields ?? []) {
      if (f.default !== undefined) config[f.key] = f.default;
    }
    patch('actions', [...form.actions, { type, config }]);
  }
  function updateActionConfig(i: number, key: string, value: unknown) {
    patch('actions', form.actions.map((a, idx) => (idx === i
      ? { ...a, config: { ...a.config, [key]: value } }
      : a)));
  }

  // ─── Email actions ──────────────────────────────────────────────────────
  function addAction(kind: 'admin' | 'autoresponder') {
    const submitter = fields.find((f) => f.type === 'email')?.name ?? 'email';
    const action: FormAction =
      kind === 'admin'
        ? { type: 'email', config: { to: '', subject: defaults ? defaults.notification_subject.replace('{name}', () => form.name) : `New submission — ${form.name}`, body: defaults?.notification_body ?? '<p>You received a new submission.</p>', include_all: true, format: 'html' } }
        : { type: 'email', config: { to: `{{${submitter}}}`, ...visitorEmailDefaults(siteLanguage), format: 'html' } };
    patch('actions', [...form.actions, action]);
  }
  /** Email-only patcher; the generic one is updateActionConfig above. */
  function updateAction(i: number, cfg: Partial<EmailActionConfig>) {
    patch('actions', form.actions.map((a, idx) => (idx === i ? { ...a, config: { ...a.config, ...cfg } } : a)));
  }
  function updateActionTrigger(i: number, trigger: FormAction['trigger'], afterHours?: number) {
    patch('actions', form.actions.map((a, idx) => {
      if (idx !== i) return a;
      const { trigger: _t, after_hours: _h, ...rest } = a;
      return trigger === 'partial_abandoned' ? { ...rest, trigger, after_hours: afterHours ?? a.after_hours ?? 2 } : rest;
    }));
  }
  function removeAction(i: number) {
    patch('actions', form.actions.filter((_, idx) => idx !== i));
  }

  const variables = fields.map((f) => `{{${f.name}}}`).join('  ');
  // F062: a success message that promises an email the form never sends.
  const emailWarning = successEmailWarning(form) ? t('forms.editor.success_email_warning') : null;

  function updateField(index: number, patch: Partial<FieldInfo>) {
    setFields((current) => current.map((field, i) => i === index ? { ...field, ...patch } : field));
  }
  function addField() {
    const used = new Set(fields.map((field) => field.name));
    let number = fields.length + 1;
    while (used.has(`field_${number}`)) number++;
    setFields((current) => [...current, {
      name: `field_${number}`, label: defaults?.field_label ?? 'New field', type: 'text', required: false, placeholder: '', options: [],
    }]);
  }
  function moveField(index: number, direction: -1 | 1) {
    const nextIndex = index + direction;
    if (nextIndex < 0 || nextIndex >= fields.length) return;
    setFields((current) => {
      const copy = [...current];
      [copy[index], copy[nextIndex]] = [copy[nextIndex]!, copy[index]!];
      return copy;
    });
  }

  return (
    <div className="stack form-editor">
      <div className="form-editor__tabs" role="tablist" aria-label={t('forms.editor.tabs_aria')}>
        <TabButton tabId="overview" active={tab === 'overview'} onClick={() => selectTab('overview')}>{t('forms.editor.tab.overview')}</TabButton>
        {canManageActions && <TabButton tabId="email" active={tab === 'email'} onClick={() => selectTab('email')}>{form.actions.length > 0 ? t('forms.editor.tab.actions_count', { count: form.actions.length }) : t('forms.editor.tab.actions')}</TabButton>}
        <TabButton tabId="submissions" active={tab === 'submissions'} onClick={() => selectTab('submissions')}>{t('forms.editor.tab.submissions')}</TabButton>
      </div>

      {error && <p style={{ color: 'var(--color-danger)' }}>{error}</p>}
      {msg && <p style={{ color: 'var(--color-success)' }}>{msg}</p>}

      {tab === 'overview' && (
        <div className="stack" role="tabpanel" id="form-panel-overview" aria-labelledby="form-tab-overview">
          <div className="card stack">
            <label className="field"><span>{t('forms.common.name')}</span>
              <input value={form.name} disabled={!canWrite} onChange={(e) => patch('name', e.target.value)} />
            </label>
            <label className="field"><span>{t('forms.editor.submit_text')}</span>
              <input value={form.submit_text} disabled={!canWrite} onChange={(e) => patch('submit_text', e.target.value)} />
            </label>
            <label className="field"><span>{t('forms.editor.success_message')}</span>
              <input value={form.success_message} disabled={!canWrite} aria-describedby={emailWarning ? 'form-success-email-warning' : undefined} onChange={(e) => patch('success_message', e.target.value)} />
            </label>
            {emailWarning && (
              <div className="row" style={{ gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                <p id="form-success-email-warning" className="text-sm" role="status" style={{ color: 'var(--warning, #b45309)', margin: 0 }}>{emailWarning}</p>
                {canManageActions && <button type="button" className="btn btn--ghost btn--sm" onClick={() => selectTab('email')}>{t('forms.editor.open_actions')}</button>}
              </div>
            )}
            <label className="field"><span>{t('forms.editor.redirect')}</span>
              <input value={form.success_redirect_url} disabled={!canWrite} placeholder={t('forms.editor.redirect_placeholder')}
                onChange={(e) => patch('success_redirect_url', e.target.value)} />
            </label>
            <label className="row text-sm" style={{ gap: '0.4rem' }}>
              <input type="checkbox" checked={form.required_marker} disabled={!canWrite} onChange={(e) => patch('required_marker', e.target.checked)} />
              {t('forms.editor.required_marker')}
            </label>
            {form.has_steps && (
              <label className="field"><span>{t('forms.editor.partial_retention')}</span>
                <input type="number" min={1} value={form.partial_ttl_days} disabled={!canWrite}
                  onChange={(e) => patch('partial_ttl_days', Number(e.target.value))} />
              </label>
            )}
          </div>

          {multiStep && (
            <div className="card stack">
              <h2 style={{ fontSize: '1rem' }}>{t('forms.editor.steps.heading')}</h2>
              <p className="muted text-sm">
                {t('forms.editor.steps.help')}
              </p>
              {form.steps.map((step, i) => (
                <label className="field" key={step.id}>
                  <span>{step.title ? t('forms.editor.steps.label_titled', { number: i + 1, title: step.title }) : t('forms.editor.steps.label', { number: i + 1 })} <code className="muted">{step.id}</code> — {t('forms.editor.steps.button_label')}</span>
                  <input value={step.submit_label} maxLength={80} disabled={!canWrite} placeholder={i === form.steps.length - 1 ? (form.submit_text || t('forms.editor.steps.default')) : t('forms.editor.steps.default')}
                    onChange={(e) => patchStepLabel(step.id, e.target.value)} />
                </label>
              ))}
              <label className="field"><span>{t('forms.editor.steps.back_button')}</span>
                <select value={form.allow_back === null ? 'default' : form.allow_back ? 'on' : 'off'} disabled={!canWrite}
                  onChange={(e) => patch('allow_back', e.target.value === 'default' ? null : e.target.value === 'on')}>
                  <option value="default">{t('forms.editor.steps.back_default')}</option>
                  <option value="on">{t('forms.editor.steps.show')}</option>
                  <option value="off">{t('forms.editor.steps.hide')}</option>
                </select>
              </label>
              <label className="field"><span>{t('forms.editor.steps.progress')}</span>
                <select value={form.show_progress || 'off'} disabled={!canWrite}
                  onChange={(e) => patch('show_progress', e.target.value === 'off' ? false : e.target.value as 'text' | 'bar')}>
                  <option value="off">{t('forms.editor.steps.progress_off')}</option>
                  <option value="text">{t('forms.editor.steps.progress_text')}</option>
                  <option value="bar">{t('forms.editor.steps.progress_bar')}</option>
                </select>
              </label>
              {stepWarnings.map((warning) => <p key={warning} className="text-sm" style={{ color: 'var(--warning, #b45309)' }}>{warning}</p>)}
            </div>
          )}

          <div className="card stack">
            <h2 style={{ fontSize: '1rem' }}>{t('forms.editor.fields.heading')}</h2>
            <p className="muted text-sm">
              {fieldsEditable
                ? t('forms.editor.fields.help_editable')
                : t('forms.editor.fields.help_custom')}
            </p>
            {fields.length === 0 ? (
              <p className="muted">{t('forms.editor.fields.none')}</p>
            ) : (
              fieldsEditable ? (
                <div className="stack">
                  {fields.map((f, i) => (
                    <div className="card stack" key={i} style={{ background: 'var(--surface-subtle, #fafafa)' }}>
                      <div className="row" style={{ gap: '0.35rem' }}>
                        <strong style={{ marginRight: 'auto' }}>{t('forms.editor.fields.field_number', { number: i + 1 })}</strong>
                        <button className="btn-icon" title={t('forms.editor.fields.move_up')} disabled={!canWrite || i === 0} onClick={() => moveField(i, -1)}><ChevronUp size={16} /></button>
                        <button className="btn-icon" title={t('forms.editor.fields.move_down')} disabled={!canWrite || i === fields.length - 1} onClick={() => moveField(i, 1)}><ChevronDown size={16} /></button>
                        <button className="btn-icon" title={t('forms.common.remove')} disabled={!canWrite || fields.length === 1} onClick={() => setFields((current) => current.filter((_, index) => index !== i))}><Trash2 size={16} /></button>
                      </div>
                      <div className="row" style={{ gap: '0.75rem', alignItems: 'flex-start', flexWrap: 'wrap' }}>
                        <label className="field" style={{ flex: '1 1 180px' }}><span>{t('forms.editor.fields.label')}</span><input disabled={!canWrite} value={f.label} onChange={(e) => updateField(i, { label: e.target.value })} /></label>
                        <label className="field" style={{ flex: '1 1 160px' }}><span>{t('forms.editor.fields.name')}</span><input disabled={!canWrite} value={f.name} onChange={(e) => updateField(i, { name: e.target.value })} /></label>
                        <label className="field" style={{ flex: '1 1 260px' }}><span>{t('forms.editor.fields.type')}</span>
                          <select disabled={!canWrite} value={f.type} onChange={(e) => updateField(i, { type: e.target.value })} style={{ minHeight: '2.5rem' }}>
                            {['text', 'email', 'tel', 'url', 'number', 'date', 'time', 'textarea', 'select', 'radio', 'checkbox', 'gdpr_consent', 'hidden'].map((type) => <option key={type} value={type}>{fieldTypeLabel(type, t)}</option>)}
                          </select>
                        </label>
                      </div>
                      {!['gdpr_consent', 'hidden', 'date', 'time'].includes(f.type) && <label className="field"><span>{t('forms.editor.fields.placeholder')}</span><input disabled={!canWrite} value={f.placeholder} onChange={(e) => updateField(i, { placeholder: e.target.value })} /></label>}
                      {['select', 'radio', 'checkbox'].includes(f.type) && <label className="field"><span>{t('forms.editor.fields.options')}</span><OptionsInput disabled={!canWrite} options={f.options} onChange={(options) => updateField(i, { options })} /></label>}
                      <label className="row text-sm" style={{ gap: '0.4rem' }}><input type="checkbox" disabled={!canWrite || f.type === 'gdpr_consent'} checked={f.required || f.type === 'gdpr_consent'} onChange={(e) => updateField(i, { required: e.target.checked })} />{t('forms.editor.fields.required')}</label>
                    </div>
                  ))}
                  {canWrite && <button className="btn" style={{ alignSelf: 'flex-start' }} onClick={addField}><Plus size={16} /> {t('forms.editor.fields.add')}</button>}
                </div>
              ) : (
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <tbody>{fields.map((f) => <tr key={f.name}>
                    <td style={{ padding: '4px 12px 4px 0' }}><code>{`{{${f.name}}}`}</code></td>
                    <td style={{ padding: '4px 0' }}>{f.label}</td>
                    <td style={{ padding: '4px 0' }} className="muted text-sm">{fieldTypeLabel(f.type, t)}</td>
                  </tr>)}</tbody>
                </table>
              )
            )}
          </div>
          {canWrite && <SaveBar saving={saving} onSave={save} t={t} />}
        </div>
      )}

      {tab === 'email' && canManageActions && (
        <div className="stack" role="tabpanel" id="form-panel-email" aria-labelledby="form-tab-email">
          {!hasConnector && (
            <div className="card" style={{ borderColor: 'var(--warning, #d97706)' }}>
              <p className="text-sm">
                {rich(t('forms.editor.actions.no_connector'), { link: <a href={`/app/sites/${siteId}/settings/email`}>{t('forms.editor.actions.set_up_connector')}</a> })}
              </p>
            </div>
          )}
          {fields.length > 0 && (
            <p className="text-sm muted">
              {rich(t('forms.editor.actions.variables'), { variables: <code>{variables}</code>, field: <code>{'{{field}}'}</code> })}
            </p>
          )}

          {(caps?.option_sources?.length || form.option_sources?.length) ? <section className="card stack">
            <h3>{t('forms.editor.live.heading')}</h3>
            <p>{t('forms.editor.live.help')}</p>
            {(form.option_sources??[]).map((source,i)=><div key={i} className="stack">
              <label className="field"><span>{t('forms.editor.live.field')}</span><input value={source.field} disabled={!canWrite} onChange={e=>patch('option_sources',(form.option_sources??[]).map((v,n)=>n===i?{...v,field:e.target.value}:v))}/></label>
              <label className="field"><span>{t('forms.editor.live.source')}</span><select value={source.type} disabled={!canWrite} onChange={e=>patch('option_sources',(form.option_sources??[]).map((v,n)=>n===i?{...v,type:e.target.value,config:{}}:v))}>
                {(caps?.option_sources??[]).map(o=><option key={o.type} value={o.type}>{o.label}</option>)}
              </select></label>
              {(caps?.option_sources?.find(o=>o.type===source.type)?.config_fields??[]).map(f=><label className="field" key={f.key}><span>{f.label}</span><input disabled={!canWrite} value={String(source.config[f.key]??'')} onChange={e=>patch('option_sources',(form.option_sources??[]).map((v,n)=>n===i?{...v,config:{...v.config,[f.key]:f.type==='number'?Number(e.target.value):e.target.value}}:v))}/></label>)}
              <label className="field"><span>{t('forms.editor.live.notice_field')}</span><input disabled={!canWrite} value={source.notice_field??''} onChange={e=>patch('option_sources',(form.option_sources??[]).map((v,n)=>n===i?{...v,notice_field:e.target.value}:v))}/></label>
              <button className="btn" disabled={!canWrite} onClick={()=>patch('option_sources',(form.option_sources??[]).filter((_,n)=>n!==i))}>{t('forms.editor.live.remove')}</button>
            </div>)}
            {!!caps?.option_sources?.length&&<button className="btn" disabled={!canWrite} onClick={()=>patch('option_sources',[...(form.option_sources??[]),{field:'',type:caps!.option_sources![0].type,config:{}}])}>{t('forms.editor.live.add')}</button>}
          </section>:null}
          {form.actions.map((a, i) => (a.type !== 'email' ? (
            // Any other registered type renders from its declared config
            // schema. Deliberately generic rather than another hand-written
            // panel — that is what stopped the last one from scaling.
            <div key={i} className="card stack">
              <div className="row" style={{ alignItems: 'center' }}>
                <strong style={{ marginRight: 'auto' }}>
                  {actionText(t, a.type, 'label', caps?.actions.find((c) => c.type === a.type)?.label) ?? a.type}
                </strong>
                {caps?.actions.find((c) => c.type === a.type)?.has_before && (
                  <span className="text-sm muted" title={t('forms.editor.actions.can_block_title')}>
                    {t('forms.editor.actions.can_block')}
                  </span>
                )}
                {canWrite && (
                  <button className="btn-icon" title={t('forms.common.remove')} onClick={() => removeAction(i)}><Trash2 size={16} /></button>
                )}
              </div>
              {(caps?.actions.find((c) => c.type === a.type)?.config_fields ?? []).map((f) => (
                <label className="field" key={f.key}><span>{actionText(t, a.type, `field.${f.key}`, f.label)}</span>
                  {f.type === 'json' ? (<JsonConfig value={a.config[f.key]} disabled={!canWrite} invalidText={t('forms.editor.actions.json_invalid')} onChange={value=>updateActionConfig(i,f.key,value)} />) : f.type === 'boolean' ? (
                    <input type="checkbox" disabled={!canWrite}
                      checked={Boolean(a.config[f.key])}
                      onChange={(e) => updateActionConfig(i, f.key, e.target.checked)} />
                  ) : f.type === 'form_field' || f.type === 'select' ? (
                    <select disabled={!canWrite} value={String(a.config[f.key] ?? '')}
                      onChange={(e) => updateActionConfig(i, f.key, e.target.value)}>
                      <option value="">{f.required ? t('forms.editor.actions.choose') : t('forms.editor.actions.none')}</option>
                      {(f.type === 'select' ? (f.options ?? []).map((value) => ({ value, label: value })) : fields.map((field) => ({ value: field.name, label: `${field.label} (${field.name})` })))
                        .map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                      {/* A saved name that is no longer a field stays visible, so it can be corrected. */}
                      {f.type === 'form_field' && a.config[f.key] && !fields.some((field) => field.name === a.config[f.key])
                        ? <option value={String(a.config[f.key])}>{t('forms.editor.actions.not_in_form', { name: String(a.config[f.key]) })}</option> : null}
                    </select>
                  ) : (
                    <input disabled={!canWrite} type={f.type === 'password' ? 'password' : 'text'} placeholder={f.placeholder}
                      value={String(a.config[f.key] ?? '')}
                      onChange={(e) => updateActionConfig(i, f.key, e.target.value)} />
                  )}
                  {f.help && <span className="text-sm muted">{actionText(t, a.type, `help.${f.key}`, f.help)}</span>}
                </label>
              ))}
              {!caps && <p className="text-sm muted">{t('forms.editor.actions.loading')}</p>}
              {caps && a.type.startsWith('connector:') && !caps.actions.some((c) => c.type === a.type) && (
                <p className="text-sm muted">{rich(t('forms.editor.actions.not_connected'), { link: <a href={`/app/sites/${siteId}/settings/integrations`}>{t('forms.editor.actions.open_integrations')}</a> })}</p>
              )}
            </div>
          ) : (
            <div key={i} className="card stack">
              <div className="row" style={{ alignItems: 'center' }}>
                <Mail size={16} aria-hidden />
                <strong style={{ marginRight: 'auto' }}>{t('forms.editor.email.title', { number: i + 1 })}</strong>
                {canWrite && (
                  <button className="btn-icon" title={t('forms.common.remove')} onClick={() => removeAction(i)}><Trash2 size={16} /></button>
                )}
              </div>
              <label className="field"><span>{t('forms.editor.email.to', { field: '{{field}}' })}</span>
                <input value={String(a.config.to ?? '')} disabled={!canWrite} onChange={(e) => updateAction(i, { to: e.target.value })} placeholder={t('forms.editor.email.to_placeholder', { example: '{{email}}' })} />
              </label>
              {form.steps.length > 1 && (
                <div className="row" style={{ gap: '0.75rem', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                  <label className="field" style={{ flex: '1 1 240px' }}><span>{t('forms.editor.email.send')}</span>
                    <select value={a.trigger === 'partial_abandoned' ? 'partial_abandoned' : 'complete'} disabled={!canWrite}
                      onChange={(e) => updateActionTrigger(i, e.target.value as FormAction['trigger'])}>
                      <option value="complete">{t('forms.editor.email.when_completed')}</option>
                      <option value="partial_abandoned">{t('forms.editor.email.when_abandoned')}</option>
                    </select>
                  </label>
                  {a.trigger === 'partial_abandoned' && (
                    <label className="field" style={{ flex: '0 1 180px' }}><span>{t('forms.editor.email.after_hours')}</span>
                      <input type="number" min={1} max={720} value={a.after_hours ?? 2} disabled={!canWrite}
                        onChange={(e) => updateActionTrigger(i, 'partial_abandoned', Number(e.target.value))} />
                    </label>
                  )}
                </div>
              )}
              {a.trigger === 'partial_abandoned' && (
                <p className="text-sm muted">{t('forms.editor.email.abandoned_help')}</p>
              )}
              <label className="field"><span>{t('forms.editor.email.subject')}</span>
                <input value={String(a.config.subject ?? '')} disabled={!canWrite} onChange={(e) => updateAction(i, { subject: e.target.value })} />
              </label>
              <label className="field"><span>{t('forms.editor.email.body')}</span>
                <textarea rows={5} value={String(a.config.body ?? '')} disabled={!canWrite} onChange={(e) => updateAction(i, { body: e.target.value })} />
              </label>
              <div className="row" style={{ gap: '1rem', flexWrap: 'wrap' }}>
                {hasSubmittedRecipient(a.config) ? (
                  <label className="row text-sm muted" style={{ gap: '0.4rem' }}>
                    <input type="checkbox" checked={false} disabled aria-describedby={`email-${i}-submitted-recipient`} />
                    {t('forms.editor.email.append_all')}
                  </label>
                ) : (
                  <label className="row text-sm" style={{ gap: '0.4rem' }}>
                    <input type="checkbox" checked={Boolean(a.config.include_all)} disabled={!canWrite}
                      onChange={(e) => updateAction(i, { include_all: e.target.checked })} />
                    {t('forms.editor.email.append_all')}
                  </label>
                )}
                <label className="row text-sm" style={{ gap: '0.4rem' }}>
                  {t('forms.editor.email.format')}
                  <select value={String(a.config.format ?? 'html')} disabled={!canWrite}
                    onChange={(e) => updateAction(i, { format: e.target.value as 'html' | 'text' })}>
                    <option value="html">HTML</option>
                    <option value="text">{t('forms.editor.email.format_text')}</option>
                  </select>
                </label>
              </div>
              {unescapedValuesWarning(a.config) && (
                <p className="text-sm" role="status" data-testid={`email-${i}-unescaped-warning`} style={{ color: 'var(--warning, #b45309)', margin: 0 }}>
                  {a.config.allow_unescaped_values === true
                    ? t('forms.editor.email.unescaped_allowed', { tokens: tripleBraceFields(a.config.body).map((name) => `{{{${name}}}}`).join(', ') })
                    : rich(t('forms.editor.email.unescaped_escaped', { tokens: tripleBraceFields(a.config.body).map((name) => `{{{${name}}}}`).join(', '), field: '{{field}}' }), { setting: <strong>{t('forms.editor.email.allow_unescaped_name')}</strong> })}
                </p>
              )}
              {hasSubmittedRecipient(a.config) && (
                <p id={`email-${i}-submitted-recipient`} className="text-sm muted">
                  {t('forms.editor.email.submitted_recipient', { field: '{{field}}' })}
                </p>
              )}
              <details>
                <summary className="text-sm muted">{t('forms.editor.email.advanced')}</summary>
                <div className="stack" style={{ marginTop: '0.5rem' }}>
                  <label className="field"><span>{t('forms.editor.email.cc')}</span><input value={String(a.config.cc ?? '')} disabled={!canWrite} onChange={(e) => updateAction(i, { cc: e.target.value })} /></label>
                  <label className="field"><span>{t('forms.editor.email.bcc')}</span><input value={String(a.config.bcc ?? '')} disabled={!canWrite} onChange={(e) => updateAction(i, { bcc: e.target.value })} /></label>
                  <label className="field"><span>{t('forms.editor.email.reply_to')}</span><input value={String(a.config.reply_to ?? '')} disabled={!canWrite} onChange={(e) => updateAction(i, { reply_to: e.target.value })} /></label>
                  {a.config.format !== 'text' && (
                    <label className="row text-sm" style={{ gap: '0.4rem', alignItems: 'flex-start' }}>
                      <input type="checkbox" checked={a.config.allow_unescaped_values === true} disabled={!canWrite}
                        onChange={(e) => updateAction(i, { allow_unescaped_values: e.target.checked })} />
                      <span>
                        {t('forms.editor.email.allow_unescaped', { triple: '{{{field}}}', field: '{{field}}' })}
                      </span>
                    </label>
                  )}
                </div>
              </details>
            </div>
          )))}

          {canWrite && (
            <div className="row" style={{ gap: '0.5rem', flexWrap: 'wrap' }}>
              <button className="btn" onClick={() => addAction('admin')}><Plus size={16} /> {t('forms.editor.actions.add_admin')}</button>
              <button className="btn" onClick={() => addAction('autoresponder')}><Plus size={16} /> {t('forms.editor.actions.add_autoresponder')}</button>

              {(caps?.actions ?? []).filter((c) => c.type !== 'email').length > 0 && (
                <label className="row text-sm" style={{ gap: '0.4rem' }}>
                  {t('forms.editor.actions.add')}
                  <select
                    value=""
                    onChange={(e) => { if (e.target.value) { addTypedAction(e.target.value); e.target.value = ''; } }}
                  >
                    <option value="">{t('forms.editor.actions.add_other')}</option>
                    {(caps?.actions ?? [])
                      .filter((c) => c.type !== 'email')
                      .map((c) => <option key={c.type} value={c.type}>{actionText(t, c.type, 'label', c.label)}</option>)}
                  </select>
                </label>
              )}
            </div>
          )}
          {canWrite && !!caps?.available_integrations?.length && (
            <p className="text-sm muted">
              {rich(t(caps.available_integrations.length > 3 ? 'forms.editor.actions.send_to_tools_more' : 'forms.editor.actions.send_to_tools', { tools: caps.available_integrations.slice(0, 3).map((tool) => tool.name).join(', ') }),
                { link: <a href={`/app/sites/${siteId}/settings/integrations`}>{t('forms.editor.actions.connect_link')}</a> })}
            </p>
          )}
          {canWrite && <SaveBar saving={saving} onSave={save} t={t} />}
        </div>
      )}

      {tab === 'submissions' && (
        <div role="tabpanel" id="form-panel-submissions" aria-labelledby="form-tab-submissions">
          <FormSubmissions siteId={siteId} formId={formId} canWrite={canWrite} showWebhookStatus={canManageActions} canReviewSpam={canManageActions} labels={labels} />
        </div>
      )}
    </div>
  );
}

function TabButton({ tabId, active, onClick, children }: { tabId: Tab; active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      id={`form-tab-${tabId}`}
      aria-controls={`form-panel-${tabId}`}
      aria-selected={active}
      onClick={onClick}
      className="form-editor__tab"
    >{children}</button>
  );
}

/** Splits the comma-separated options text into trimmed, non-empty options. */
export function parseOptionsText(text: string): string[] {
  return text.split(',').map((value) => value.trim()).filter(Boolean);
}

function sameOptions(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/**
 * The options of a select, radio or checkbox field as one comma-separated text.
 * The typed text stays as typed (a trailing comma or space is the start of the
 * next option); only the parsed list goes up, and the text is tidied on blur.
 * It takes the list from outside again only when that list really changed.
 */
function OptionsInput({ options, disabled, onChange }: { options: string[]; disabled: boolean; onChange: (options: string[]) => void }) {
  const [text, setText] = useState(() => options.join(', '));
  useEffect(() => {
    setText((current) => (sameOptions(parseOptionsText(current), options) ? current : options.join(', ')));
  }, [options]);
  return (
    <input
      disabled={disabled}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const next = parseOptionsText(e.target.value);
        if (!sameOptions(next, options)) onChange(next);
      }}
      onBlur={() => setText(options.join(', '))}
    />
  );
}

function SaveBar({ saving, onSave, t }: { saving: boolean; onSave: () => void; t: FormsTranslator }) {
  return (
    <div className="row">
      <button className="btn btn-primary" onClick={onSave} disabled={saving}>{saving ? t('forms.common.saving') : t('forms.common.save')}</button>
    </div>
  );
}

function JsonConfig({value,disabled,invalidText,onChange}:{value:unknown;disabled:boolean;invalidText:string;onChange:(value:unknown)=>void}) {
  const [draft,setDraft]=useState(()=>JSON.stringify(value??{},null,2));
  const [invalid,setInvalid]=useState(false);
  return <><textarea rows={5} disabled={disabled} value={draft} aria-invalid={invalid} onChange={e=>{setDraft(e.target.value);try{const value=JSON.parse(e.target.value);if(!value||typeof value!=='object'||Array.isArray(value))throw Error();setInvalid(false);onChange(value);}catch{setInvalid(true);onChange(e.target.value);}}}/>{invalid&&<span role="alert">{invalidText}</span>}</>;
}
