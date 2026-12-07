// Per-form admin editor: metadata, a field builder for simple one-step forms,
// registry-driven admin actions, and submissions with webhook delivery status.
// Custom block content and multi-step funnels remain on the block/MCP surface.

import { useEffect, useState } from 'react';
import { announceSaved } from './saved-notice';
import { Plus, Trash2, Mail, ChevronUp, ChevronDown } from 'lucide-react';
import { hasSubmittedRecipient } from '../lib/email/submitted-recipient';
import { successEmailWarning, visitorEmailDefaults } from '../lib/forms/success-email';

interface EmailActionConfig {
  to: string;
  cc?: string;
  bcc?: string;
  reply_to?: string;
  subject: string;
  body: string;
  include_all?: boolean;
  format?: 'html' | 'text';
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
}

type Tab = 'overview' | 'email' | 'submissions';

export default function FormEditor({ siteId, formId, initialForm, fields: initialFields, fieldsEditable, stepWarnings, hasConnector, canWrite, canManageActions, siteLanguage }: Props) {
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
      if (!res.ok) throw new Error(data.error ?? `Save failed (${res.status})`);
      setMsg('Saved.');
      announceSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Save failed');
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
        ? { type: 'email', config: { to: '', subject: `New submission — ${form.name}`, body: '<p>You received a new submission.</p>', include_all: true, format: 'html' } }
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
  const emailWarning = successEmailWarning(form);

  function updateField(index: number, patch: Partial<FieldInfo>) {
    setFields((current) => current.map((field, i) => i === index ? { ...field, ...patch } : field));
  }
  function addField() {
    const used = new Set(fields.map((field) => field.name));
    let number = fields.length + 1;
    while (used.has(`field_${number}`)) number++;
    setFields((current) => [...current, {
      name: `field_${number}`, label: 'New field', type: 'text', required: false, placeholder: '', options: [],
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
      <div className="form-editor__tabs" role="tablist" aria-label="Form sections">
        <TabButton tabId="overview" active={tab === 'overview'} onClick={() => selectTab('overview')}>Overview</TabButton>
        {canManageActions && <TabButton tabId="email" active={tab === 'email'} onClick={() => selectTab('email')}>Actions{form.actions.length > 0 ? ` (${form.actions.length})` : ''}</TabButton>}
        <TabButton tabId="submissions" active={tab === 'submissions'} onClick={() => selectTab('submissions')}>Submissions</TabButton>
      </div>

      {error && <p style={{ color: 'var(--color-danger)' }}>{error}</p>}
      {msg && <p style={{ color: 'var(--color-success)' }}>{msg}</p>}

      {tab === 'overview' && (
        <div className="stack" role="tabpanel" id="form-panel-overview" aria-labelledby="form-tab-overview">
          <div className="card stack">
            <label className="field"><span>Name</span>
              <input value={form.name} disabled={!canWrite} onChange={(e) => patch('name', e.target.value)} />
            </label>
            <label className="field"><span>Submit button text</span>
              <input value={form.submit_text} disabled={!canWrite} onChange={(e) => patch('submit_text', e.target.value)} />
            </label>
            <label className="field"><span>Success message</span>
              <input value={form.success_message} disabled={!canWrite} aria-describedby={emailWarning ? 'form-success-email-warning' : undefined} onChange={(e) => patch('success_message', e.target.value)} />
            </label>
            {emailWarning && (
              <div className="row" style={{ gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                <p id="form-success-email-warning" className="text-sm" role="status" style={{ color: 'var(--warning, #b45309)', margin: 0 }}>{emailWarning}</p>
                {canManageActions && <button type="button" className="btn btn--ghost btn--sm" onClick={() => selectTab('email')}>Open Actions</button>}
              </div>
            )}
            <label className="field"><span>Redirect after submit (optional)</span>
              <input value={form.success_redirect_url} disabled={!canWrite} placeholder="https://… or /thank-you/"
                onChange={(e) => patch('success_redirect_url', e.target.value)} />
            </label>
            <label className="row text-sm" style={{ gap: '0.4rem' }}>
              <input type="checkbox" checked={form.required_marker} disabled={!canWrite} onChange={(e) => patch('required_marker', e.target.checked)} />
              Mark required fields with an asterisk (*) after their label
            </label>
            {form.has_steps && (
              <label className="field"><span>Partial submission retention (days)</span>
                <input type="number" min={1} value={form.partial_ttl_days} disabled={!canWrite}
                  onChange={(e) => patch('partial_ttl_days', Number(e.target.value))} />
              </label>
            )}
          </div>

          {multiStep && (
            <div className="card stack">
              <h2 style={{ fontSize: '1rem' }}>Steps</h2>
              <p className="muted text-sm">
                Leave a button label empty for the default: “Continue” on every step but the last, and the submit button text on the last
                (render version 5 and later; earlier render versions use the submit button text on every step).
              </p>
              {form.steps.map((step, i) => (
                <label className="field" key={step.id}>
                  <span>Step {i + 1}{step.title ? `: ${step.title}` : ''} <code className="muted">{step.id}</code> — button label</span>
                  <input value={step.submit_label} maxLength={80} disabled={!canWrite} placeholder={i === form.steps.length - 1 ? (form.submit_text || 'Default') : 'Default'}
                    onChange={(e) => patchStepLabel(step.id, e.target.value)} />
                </label>
              ))}
              <label className="field"><span>Back button</span>
                <select value={form.allow_back === null ? 'default' : form.allow_back ? 'on' : 'off'} disabled={!canWrite}
                  onChange={(e) => patch('allow_back', e.target.value === 'default' ? null : e.target.value === 'on')}>
                  <option value="default">Default (shown from render version 5)</option>
                  <option value="on">Show</option>
                  <option value="off">Hide</option>
                </select>
              </label>
              <label className="field"><span>Progress</span>
                <select value={form.show_progress || 'off'} disabled={!canWrite}
                  onChange={(e) => patch('show_progress', e.target.value === 'off' ? false : e.target.value as 'text' | 'bar')}>
                  <option value="off">Off</option>
                  <option value="text">“Step 2 of 3”</option>
                  <option value="bar">Progress bar</option>
                </select>
              </label>
              {stepWarnings.map((warning) => <p key={warning} className="text-sm" style={{ color: 'var(--warning, #b45309)' }}>{warning}</p>)}
            </div>
          )}

          <div className="card stack">
            <h2 style={{ fontSize: '1rem' }}>Fields</h2>
            <p className="muted text-sm">
              {fieldsEditable
                ? 'Edit this single-step form here. Saving replaces its field blocks in the order shown.'
                : 'This form has custom content or multiple steps. Edit its block structure via the page/block tools; the variables are shown here.'}
            </p>
            {fields.length === 0 ? (
              <p className="muted">No fields detected.</p>
            ) : (
              fieldsEditable ? (
                <div className="stack">
                  {fields.map((f, i) => (
                    <div className="card stack" key={i} style={{ background: 'var(--surface-subtle, #fafafa)' }}>
                      <div className="row" style={{ gap: '0.35rem' }}>
                        <strong style={{ marginRight: 'auto' }}>Field {i + 1}</strong>
                        <button className="btn-icon" title="Move up" disabled={!canWrite || i === 0} onClick={() => moveField(i, -1)}><ChevronUp size={16} /></button>
                        <button className="btn-icon" title="Move down" disabled={!canWrite || i === fields.length - 1} onClick={() => moveField(i, 1)}><ChevronDown size={16} /></button>
                        <button className="btn-icon" title="Remove" disabled={!canWrite || fields.length === 1} onClick={() => setFields((current) => current.filter((_, index) => index !== i))}><Trash2 size={16} /></button>
                      </div>
                      <div className="row" style={{ gap: '0.75rem', alignItems: 'flex-start', flexWrap: 'wrap' }}>
                        <label className="field" style={{ flex: '1 1 180px' }}><span>Label</span><input disabled={!canWrite} value={f.label} onChange={(e) => updateField(i, { label: e.target.value })} /></label>
                        <label className="field" style={{ flex: '1 1 160px' }}><span>Field name</span><input disabled={!canWrite} value={f.name} onChange={(e) => updateField(i, { name: e.target.value })} /></label>
                        <label className="field" style={{ flex: '1 1 140px' }}><span>Type</span>
                          <select disabled={!canWrite} value={f.type} onChange={(e) => updateField(i, { type: e.target.value })}>
                            {['text', 'email', 'tel', 'url', 'number', 'date', 'time', 'textarea', 'select', 'radio', 'checkbox', 'gdpr_consent', 'hidden'].map((type) => <option key={type} value={type}>{type}</option>)}
                          </select>
                        </label>
                      </div>
                      {!['gdpr_consent', 'hidden', 'date', 'time'].includes(f.type) && <label className="field"><span>Placeholder</span><input disabled={!canWrite} value={f.placeholder} onChange={(e) => updateField(i, { placeholder: e.target.value })} /></label>}
                      {['select', 'radio', 'checkbox'].includes(f.type) && <label className="field"><span>Options (comma-separated)</span><OptionsInput disabled={!canWrite} options={f.options} onChange={(options) => updateField(i, { options })} /></label>}
                      <label className="row text-sm" style={{ gap: '0.4rem' }}><input type="checkbox" disabled={!canWrite || f.type === 'gdpr_consent'} checked={f.required || f.type === 'gdpr_consent'} onChange={(e) => updateField(i, { required: e.target.checked })} />Required</label>
                    </div>
                  ))}
                  {canWrite && <button className="btn" style={{ alignSelf: 'flex-start' }} onClick={addField}><Plus size={16} /> Add field</button>}
                </div>
              ) : (
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <tbody>{fields.map((f) => <tr key={f.name}>
                    <td style={{ padding: '4px 12px 4px 0' }}><code>{`{{${f.name}}}`}</code></td>
                    <td style={{ padding: '4px 0' }}>{f.label}</td>
                    <td style={{ padding: '4px 0' }} className="muted text-sm">{f.type}</td>
                  </tr>)}</tbody>
                </table>
              )
            )}
          </div>
          {canWrite && <SaveBar saving={saving} onSave={save} />}
        </div>
      )}

      {tab === 'email' && canManageActions && (
        <div className="stack" role="tabpanel" id="form-panel-email" aria-labelledby="form-tab-email">
          {!hasConnector && (
            <div className="card" style={{ borderColor: 'var(--warning, #d97706)' }}>
              <p className="text-sm">
                No email connector is configured for this site, so these emails won't send yet.{' '}
                <a href={`/app/sites/${siteId}/settings/email`}>Set up a connector →</a>
              </p>
            </div>
          )}
          {fields.length > 0 && (
            <p className="text-sm muted">
              Variables: <code>{variables}</code> · use <code>{'{{field}}'}</code> (escaped) or <code>{'{{{field}}}'}</code> (raw).
            </p>
          )}

          {(caps?.option_sources?.length || form.option_sources?.length) ? <section className="card stack">
            <h3>Live field options</h3>
            <p>Choose an installed app to keep a select or radio field up to date without publishing the site again.</p>
            {(form.option_sources??[]).map((source,i)=><div key={i} className="stack">
              <label className="field"><span>Form field name</span><input value={source.field} disabled={!canWrite} onChange={e=>patch('option_sources',(form.option_sources??[]).map((v,n)=>n===i?{...v,field:e.target.value}:v))}/></label>
              <label className="field"><span>Source</span><select value={source.type} disabled={!canWrite} onChange={e=>patch('option_sources',(form.option_sources??[]).map((v,n)=>n===i?{...v,type:e.target.value,config:{}}:v))}>
                {(caps?.option_sources??[]).map(o=><option key={o.type} value={o.type}>{o.label}</option>)}
              </select></label>
              {(caps?.option_sources?.find(o=>o.type===source.type)?.config_fields??[]).map(f=><label className="field" key={f.key}><span>{f.label}</span><input disabled={!canWrite} value={String(source.config[f.key]??'')} onChange={e=>patch('option_sources',(form.option_sources??[]).map((v,n)=>n===i?{...v,config:{...v.config,[f.key]:f.type==='number'?Number(e.target.value):e.target.value}}:v))}/></label>)}
              <label className="field"><span>Notice version hidden field (if supplied by the app)</span><input disabled={!canWrite} value={source.notice_field??''} onChange={e=>patch('option_sources',(form.option_sources??[]).map((v,n)=>n===i?{...v,notice_field:e.target.value}:v))}/></label>
              <button className="btn" disabled={!canWrite} onClick={()=>patch('option_sources',(form.option_sources??[]).filter((_,n)=>n!==i))}>Remove live source</button>
            </div>)}
            {!!caps?.option_sources?.length&&<button className="btn" disabled={!canWrite} onClick={()=>patch('option_sources',[...(form.option_sources??[]),{field:'',type:caps!.option_sources![0].type,config:{}}])}>Add live source</button>}
          </section>:null}
          {form.actions.map((a, i) => (a.type !== 'email' ? (
            // Any other registered type renders from its declared config
            // schema. Deliberately generic rather than another hand-written
            // panel — that is what stopped the last one from scaling.
            <div key={i} className="card stack">
              <div className="row" style={{ alignItems: 'center' }}>
                <strong style={{ marginRight: 'auto' }}>
                  {caps?.actions.find((c) => c.type === a.type)?.label ?? a.type}
                </strong>
                {caps?.actions.find((c) => c.type === a.type)?.has_before && (
                  <span className="text-sm muted" title="Runs before the submission is accepted, and can reject it">
                    can block submit
                  </span>
                )}
                {canWrite && (
                  <button className="btn-icon" title="Remove" onClick={() => removeAction(i)}><Trash2 size={16} /></button>
                )}
              </div>
              {(caps?.actions.find((c) => c.type === a.type)?.config_fields ?? []).map((f) => (
                <label className="field" key={f.key}><span>{f.label}</span>
                  {f.type === 'json' ? (<JsonConfig value={a.config[f.key]} disabled={!canWrite} onChange={value=>updateActionConfig(i,f.key,value)} />) : f.type === 'boolean' ? (
                    <input type="checkbox" disabled={!canWrite}
                      checked={Boolean(a.config[f.key])}
                      onChange={(e) => updateActionConfig(i, f.key, e.target.checked)} />
                  ) : f.type === 'form_field' || f.type === 'select' ? (
                    <select disabled={!canWrite} value={String(a.config[f.key] ?? '')}
                      onChange={(e) => updateActionConfig(i, f.key, e.target.value)}>
                      <option value="">{f.required ? 'Choose…' : 'None'}</option>
                      {(f.type === 'select' ? (f.options ?? []).map((value) => ({ value, label: value })) : fields.map((field) => ({ value: field.name, label: `${field.label} (${field.name})` })))
                        .map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                      {/* A saved name that is no longer a field stays visible, so it can be corrected. */}
                      {f.type === 'form_field' && a.config[f.key] && !fields.some((field) => field.name === a.config[f.key])
                        ? <option value={String(a.config[f.key])}>{String(a.config[f.key])} (not in this form)</option> : null}
                    </select>
                  ) : (
                    <input disabled={!canWrite} type={f.type === 'password' ? 'password' : 'text'} placeholder={f.placeholder}
                      value={String(a.config[f.key] ?? '')}
                      onChange={(e) => updateActionConfig(i, f.key, e.target.value)} />
                  )}
                  {f.help && <span className="text-sm muted">{f.help}</span>}
                </label>
              ))}
              {!caps && <p className="text-sm muted">Loading this action's settings…</p>}
              {caps && a.type.startsWith('connector:') && !caps.actions.some((c) => c.type === a.type) && (
                <p className="text-sm muted">This tool is not connected, so nothing is sent. <a href={`/app/sites/${siteId}/settings/integrations`}>Open Integrations →</a></p>
              )}
            </div>
          ) : (
            <div key={i} className="card stack">
              <div className="row" style={{ alignItems: 'center' }}>
                <Mail size={16} aria-hidden />
                <strong style={{ marginRight: 'auto' }}>Email #{i + 1}</strong>
                {canWrite && (
                  <button className="btn-icon" title="Remove" onClick={() => removeAction(i)}><Trash2 size={16} /></button>
                )}
              </div>
              <label className="field"><span>To (recipient or {'{{field}}'})</span>
                <input value={String(a.config.to ?? '')} disabled={!canWrite} onChange={(e) => updateAction(i, { to: e.target.value })} placeholder="you@company.com or {{email}}" />
              </label>
              {form.steps.length > 1 && (
                <div className="row" style={{ gap: '0.75rem', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                  <label className="field" style={{ flex: '1 1 240px' }}><span>Send</span>
                    <select value={a.trigger === 'partial_abandoned' ? 'partial_abandoned' : 'complete'} disabled={!canWrite}
                      onChange={(e) => updateActionTrigger(i, e.target.value as FormAction['trigger'])}>
                      <option value="complete">When the form is completed</option>
                      <option value="partial_abandoned">When a started form is abandoned</option>
                    </select>
                  </label>
                  {a.trigger === 'partial_abandoned' && (
                    <label className="field" style={{ flex: '0 1 180px' }}><span>After (hours without progress)</span>
                      <input type="number" min={1} max={720} value={a.after_hours ?? 2} disabled={!canWrite}
                        onChange={(e) => updateActionTrigger(i, 'partial_abandoned', Number(e.target.value))} />
                    </label>
                  )}
                </div>
              )}
              {a.trigger === 'partial_abandoned' && (
                <p className="text-sm muted">Sent once per submission that stopped after at least one step and has not continued for this long. Never sent for completed submissions; it lists the answers given so far.</p>
              )}
              <label className="field"><span>Subject</span>
                <input value={String(a.config.subject ?? '')} disabled={!canWrite} onChange={(e) => updateAction(i, { subject: e.target.value })} />
              </label>
              <label className="field"><span>Body</span>
                <textarea rows={5} value={String(a.config.body ?? '')} disabled={!canWrite} onChange={(e) => updateAction(i, { body: e.target.value })} />
              </label>
              <div className="row" style={{ gap: '1rem', flexWrap: 'wrap' }}>
                {hasSubmittedRecipient(a.config) ? (
                  <label className="row text-sm muted" style={{ gap: '0.4rem' }}>
                    <input type="checkbox" checked={false} disabled aria-describedby={`email-${i}-submitted-recipient`} />
                    Append all submitted values
                  </label>
                ) : (
                  <label className="row text-sm" style={{ gap: '0.4rem' }}>
                    <input type="checkbox" checked={Boolean(a.config.include_all)} disabled={!canWrite}
                      onChange={(e) => updateAction(i, { include_all: e.target.checked })} />
                    Append all submitted values
                  </label>
                )}
                <label className="row text-sm" style={{ gap: '0.4rem' }}>
                  Format
                  <select value={String(a.config.format ?? 'html')} disabled={!canWrite}
                    onChange={(e) => updateAction(i, { format: e.target.value as 'html' | 'text' })}>
                    <option value="html">HTML</option>
                    <option value="text">Plain text</option>
                  </select>
                </label>
              </div>
              {hasSubmittedRecipient(a.config) && (
                <p id={`email-${i}-submitted-recipient`} className="text-sm muted">
                  This email goes to an address from the submission, so it contains only its own subject and body. Use {'{{field}}'} in the body for values the recipient should see.
                </p>
              )}
              <details>
                <summary className="text-sm muted">Advanced (cc, bcc, reply-to)</summary>
                <div className="stack" style={{ marginTop: '0.5rem' }}>
                  <label className="field"><span>Cc</span><input value={String(a.config.cc ?? '')} disabled={!canWrite} onChange={(e) => updateAction(i, { cc: e.target.value })} /></label>
                  <label className="field"><span>Bcc</span><input value={String(a.config.bcc ?? '')} disabled={!canWrite} onChange={(e) => updateAction(i, { bcc: e.target.value })} /></label>
                  <label className="field"><span>Reply-To</span><input value={String(a.config.reply_to ?? '')} disabled={!canWrite} onChange={(e) => updateAction(i, { reply_to: e.target.value })} /></label>
                </div>
              </details>
            </div>
          )))}

          {canWrite && (
            <div className="row" style={{ gap: '0.5rem', flexWrap: 'wrap' }}>
              <button className="btn" onClick={() => addAction('admin')}><Plus size={16} /> Admin notification</button>
              <button className="btn" onClick={() => addAction('autoresponder')}><Plus size={16} /> Autoresponder</button>

              {(caps?.actions ?? []).filter((c) => c.type !== 'email').length > 0 && (
                <label className="row text-sm" style={{ gap: '0.4rem' }}>
                  Add
                  <select
                    value=""
                    onChange={(e) => { if (e.target.value) { addTypedAction(e.target.value); e.target.value = ''; } }}
                  >
                    <option value="">Another action…</option>
                    {(caps?.actions ?? [])
                      .filter((c) => c.type !== 'email')
                      .map((c) => <option key={c.type} value={c.type}>{c.label}</option>)}
                  </select>
                </label>
              )}
            </div>
          )}
          {canWrite && !!caps?.available_integrations?.length && (
            <p className="text-sm muted">
              Send submissions to {caps.available_integrations.slice(0, 3).map((tool) => tool.name).join(', ')}{caps.available_integrations.length > 3 ? ' or another tool' : ''}:{' '}
              <a href={`/app/sites/${siteId}/settings/integrations`}>connect it under Integrations →</a>
            </p>
          )}
          {canWrite && <SaveBar saving={saving} onSave={save} />}
        </div>
      )}

      {tab === 'submissions' && (
        <div role="tabpanel" id="form-panel-submissions" aria-labelledby="form-tab-submissions">
          <Submissions siteId={siteId} formId={formId} canWrite={canWrite} showWebhookStatus={canManageActions} />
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

function SaveBar({ saving, onSave }: { saving: boolean; onSave: () => void }) {
  return (
    <div className="row">
      <button className="btn btn-primary" onClick={onSave} disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
    </div>
  );
}

// ─── Submissions viewer ────────────────────────────────────────────────────
interface SubmissionRow {
  id: string;
  data: Record<string, unknown>;
  created_at: string;
  status?: string;
  action_status?: "pending" | "running" | "failed" | "notifying" | "done";
  webhook_deliveries?: Array<{
    webhook_id?: string;
    status?: 'pending' | 'delivered' | 'failed';
    attempts?: number;
    response_status?: number;
    last_error?: string;
  }>;
}

function Submissions({ siteId, formId, canWrite, showWebhookStatus }: { siteId: string; formId: string; canWrite: boolean; showWebhookStatus: boolean }) {
  const [rows, setRows] = useState<SubmissionRow[]>([]);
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
                  App actions: {{pending:'waiting',running:'processing',failed:'needs attention',notifying:'completed; sending notifications',done:'completed'}[s.action_status]}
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
                {entries.map(([key, value]) => (
                  <div className="submission-data__row" key={key}>
                    <dt>{key}</dt>
                    <dd>{formatSubmissionValue(value)}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        );
      })}
      {cursor && <button className="btn" onClick={() => load(cursor)} disabled={loading}>{loading ? 'Loading…' : 'Load more'}</button>}
    </div>
  );
}

function formatSubmissionValue(value: unknown): string {
  return Array.isArray(value) ? value.join(', ') : String(value ?? '');
}

function JsonConfig({value,disabled,onChange}:{value:unknown;disabled:boolean;onChange:(value:unknown)=>void}) {
  const [draft,setDraft]=useState(()=>JSON.stringify(value??{},null,2));
  const [invalid,setInvalid]=useState(false);
  return <><textarea rows={5} disabled={disabled} value={draft} aria-invalid={invalid} onChange={e=>{setDraft(e.target.value);try{const value=JSON.parse(e.target.value);if(!value||typeof value!=='object'||Array.isArray(value))throw Error();setInvalid(false);onChange(value);}catch{setInvalid(true);onChange(e.target.value);}}}/>{invalid&&<span role="alert">Enter a JSON object. Invalid configuration cannot be saved.</span>}</>;
}
