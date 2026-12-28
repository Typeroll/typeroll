// The form for one site record, built from its type's declaration
// (site-records-model.ts): a control per field the person may set, labels
// and hints from the schema, the same validation the server makes, and the
// server's own refusals beside the fields they concern. Adds (POST), edits
// (PATCH with expected_updated_at) and supersedes (POST with supersedes).

import { useId, useState, type FormEvent, type ReactNode } from 'react';
import {
  contentChoices, enumLabel, errorsByField, fieldLabel, formData, formErrors, formFields, formValues, recordRequest, recordsApi,
  type FormField, type FormValue, type PageOption, type RecordItem, type RecordTypeView,
  typeLabelInSentence, type RecordsT,
} from './site-records-model';
import { useRecordWords } from './record-words';

export interface SiteRecordFormProps {
  siteId: string;
  view: RecordTypeView;
  /** add: a new record; edit: change `record`; supersede: a new record that replaces `record`. */
  mode: 'add' | 'edit' | 'supersede';
  record?: RecordItem;
  /** The Page the record concerns, fixed (the editor's Page notes). */
  pageId?: string;
  /** Pages to choose from when the type names a Page and none is fixed. */
  pages?: PageOption[];
  /** Values a new record starts with. */
  initial?: Record<string, unknown>;
  submitLabel?: string;
  onSaved: (record: RecordItem) => void;
  onCancel?: () => void;
}

export default function SiteRecordForm({ siteId, view, mode, record, pageId, pages, initial, submitLabel, onSaved, onCancel }: SiteRecordFormProps) {
  const { definition } = view;
  const { t } = useRecordWords();
  const formId = useId();
  const hidden = mode === 'edit' ? record?.hidden_fields ?? [] : [];
  const fields = formFields(definition, hidden, t);
  const [values, setValues] = useState<Record<string, FormValue>>(() => formValues(fields, mode === 'edit' ? record?.data : mode === 'supersede' ? { ...record?.data, ...initial } : initial));
  const [page, setPage] = useState<string>(pageId ?? (mode === 'add' ? '' : record?.page_id ?? ''));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const showPage = definition.page_link !== 'none' && !pageId;

  const set = (name: string, value: FormValue) => {
    setValues(current => ({ ...current, [name]: value }));
    if (errors[name]) setErrors(({ [name]: _gone, ...rest }) => rest);
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    const data = formData(fields, values, mode === 'edit' ? 'edit' : 'add');
    const local = formErrors(definition, data, mode === 'edit' ? record?.data : {}, t);
    for (const name of hidden) delete local[name];
    if (definition.page_link === 'required' && !page) local.page_id = t('content.shared.records.choose_page_error');
    if (Object.keys(local).length) { setErrors(local); focusFirstError(formId, local); return; }
    setBusy(true);
    const pageChange = showPage && (mode !== 'edit' || (record?.page_id ?? '') !== page) ? { page_id: page || null } : pageId && mode !== 'edit' ? { page_id: pageId } : {};
    const result = mode === 'edit' && record
      ? await recordRequest<{ record: RecordItem }>(recordsApi(siteId, definition, record.id), { method: 'PATCH', body: { data, ...pageChange, expected_updated_at: record.updated_at } }, t)
      : await recordRequest<{ record: RecordItem }>(recordsApi(siteId, definition), { method: 'POST', body: { data, ...(pageChange.page_id ? { page_id: pageChange.page_id } : {}), ...(mode === 'supersede' && record ? { supersedes: record.id } : {}) } }, t);
    setBusy(false);
    if (result.ok) { onSaved(result.body.record); return; }
    const refused: Record<string, string> = {};
    const shown = new Set([...fields.map(field => field.name), ...(showPage ? ['page_id'] : [])]);
    for (const [field, text] of Object.entries(result.body.errors?.length ? errorsByField(result.body.errors, t) : {})) {
      const at = shown.has(field) ? field : '';
      refused[at] = refused[at] ? `${refused[at]} ${text}` : text;
    }
    if (!result.body.errors?.length) refused[''] = result.body.error ?? t('content.shared.records.saving_failed');
    else if (!refused['']) refused[''] = t('content.shared.records.nothing_saved');
    setErrors(refused);
    focusFirstError(formId, refused);
  }

  const label = submitLabel ?? (mode === 'edit' ? t('content.shared.records.save_changes') : mode === 'supersede' ? t('content.shared.records.supersede_type', { type: typeLabelInSentence(definition, t) }) : t('content.shared.records.add_type', { type: typeLabelInSentence(definition, t) }));
  return (
    <form className="records-form" onSubmit={event => void submit(event)} noValidate data-record-form={definition.type} aria-label={label}>
      {mode === 'supersede' && <p className="records-form__note">{t('content.shared.records.supersede_note', { type: typeLabelInSentence(definition, t) })}</p>}
      {hidden.length > 0 && <p className="records-form__note">{t('content.shared.records.hidden_fields_note')}</p>}
      {showPage && (
        <div className="records-field">
          <label htmlFor={`${formId}-page_id`}>{t('content.shared.records.page')}{definition.page_link === 'required' ? '' : ` ${t('content.shared.records.optional')}`}</label>
          <select id={`${formId}-page_id`} value={page} onChange={event => { setPage(event.target.value); setErrors(({ page_id: _gone, ...rest }) => rest); }}
            aria-invalid={errors.page_id ? true : undefined} aria-describedby={errors.page_id ? `${formId}-page_id-error` : undefined}>
            <option value="">{definition.page_link === 'required' ? t('content.shared.records.choose_page') : t('content.shared.records.whole_site')}</option>
            {(pages ?? []).map(option => <option key={option.id} value={option.id}>{option.title || option.id}{option.path ? ` (${option.path})` : ''}</option>)}
          </select>
          {errors.page_id && <p className="records-field__error" id={`${formId}-page_id-error`}>{errors.page_id}</p>}
        </div>
      )}
      {fields.map(field => <FieldControl key={field.name} choices={field.control === 'content' ? contentChoices(definition, view.contentTypes ?? [], field.name, values, t) : undefined} t={t} formId={formId} field={field} value={values[field.name]} error={errors[field.name]} onChange={value => set(field.name, value)} />)}
      {errors[''] && <p className="records-form__error" role="alert" id={`${formId}--error`}>{errors['']}</p>}
      <div className="records-form__actions">
        <button type="submit" className="btn btn--sm" disabled={busy}>{busy ? t('content.shared.records.saving') : label}</button>
        {onCancel && <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={onCancel}>{t('content.shared.records.cancel')}</button>}
      </div>
    </form>
  );
}

function focusFirstError(formId: string, errors: Record<string, string>) {
  const first = Object.keys(errors)[0];
  if (first === undefined || typeof document === 'undefined') return;
  window.setTimeout(() => document.getElementById(first ? `${formId}-${first}` : `${formId}--error`)?.focus(), 0);
}

function FieldControl({ formId, field, value, error, choices, t, onChange }: { t: RecordsT; choices?: ReturnType<typeof contentChoices>; formId: string; field: FormField; value: FormValue | undefined; error?: string; onChange: (value: FormValue) => void }) {
  const id = `${formId}-${field.name}`;
  const described = [field.hint || field.serverDefault || choices?.hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined;
  const common = { id, 'aria-invalid': error ? true : undefined, 'aria-describedby': described, 'aria-required': field.required || undefined };
  const hint = (field.hint || field.serverDefault || choices?.hint) && (
    <p className="records-field__hint" id={`${id}-hint`}>
      {choices?.hint ?? field.hint}{field.hint && field.serverDefault ? ' ' : ''}{field.serverDefaultKind && t(`content.shared.records.left_empty.${field.serverDefaultKind}`)}
    </p>
  );
  const errorText = error && <p className="records-field__error" id={`${id}-error`}>{error}</p>;
  const label = <>{field.label}{field.required ? '' : <span className="records-field__optional"> {t('content.shared.records.optional')}</span>}</>;

  if (field.control === 'checkbox') {
    return (
      <div className="records-field records-field--check">
        <label><input type="checkbox" {...common} checked={value === true} onChange={event => onChange(event.target.checked)} /> {label}</label>
        {hint}{errorText}
      </div>
    );
  }
  if (field.control === 'objects') return <ObjectRows id={id} field={field} rows={Array.isArray(value) ? value : []} error={error} hint={hint} label={label} t={t} onChange={onChange} />;
  const text = typeof value === 'string' ? value : '';
  let control;
  switch (field.control) {
    case 'select':
      control = (
        <select {...common} value={text} onChange={event => onChange(event.target.value)}>
          {(!field.required || !field.schema.default) && <option value="">{field.required ? t('content.shared.records.choose') : t('content.shared.records.not_set')}</option>}
          {(field.schema.enum ?? []).map(option => <option key={option} value={option}>{enumLabel(option, t)}</option>)}
        </select>
      );
      break;
    case 'content':
      control = (
        <select {...common} value={text} onChange={event => onChange(event.target.value)}>
          <option value="">{field.required ? t('content.shared.records.choose') : t('content.shared.records.not_set')}</option>
          {choices!.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      );
      break;
    case 'textarea':
      control = <textarea {...common} rows={field.schema.format === 'markdown' ? 8 : 3} maxLength={field.schema.maxLength} value={text} onChange={event => onChange(event.target.value)} />;
      break;
    case 'lines':
      control = <textarea {...common} rows={3} value={text} onChange={event => onChange(event.target.value)} />;
      break;
    default:
      control = <input {...common} type={field.control === 'datetime' ? 'datetime-local' : field.control === 'text' ? 'text' : field.control} maxLength={field.schema.maxLength} value={text} onChange={event => onChange(event.target.value)} />;
  }
  return (
    <div className="records-field">
      <label htmlFor={id}>{label}{field.control === 'lines' && <span className="records-field__optional"> · {t('content.shared.records.one_per_line')}</span>}</label>
      {control}{hint}{errorText}
    </div>
  );
}

function ObjectRows({ id, field, rows, error, hint, label, t, onChange }: { t: RecordsT; id: string; field: FormField; rows: Array<Record<string, string>>; error?: string; hint: ReactNode; label: ReactNode; onChange: (value: FormValue) => void }) {
  const properties = Object.entries(field.schema.items?.properties ?? {});
  const blank = () => Object.fromEntries(properties.map(([key, schema]) => [key, schema.format === 'date' ? new Date().toISOString().slice(0, 10) : '']));
  const change = (index: number, key: string, text: string) => onChange(rows.map((row, at) => at === index ? { ...row, [key]: text } : row));
  return (
    <fieldset className="records-field records-rows" id={id} tabIndex={-1} aria-describedby={error ? `${id}-error` : undefined}>
      <legend>{label}</legend>
      {hint}
      {rows.map((row, index) => (
        <div className="records-rows__row" key={index}>
          {properties.map(([key, schema]) => {
            const inputId = `${id}-${index}-${key}`;
            return (
              <div className="records-rows__cell" key={key} data-format={schema.format ?? schema.type}>
                <label htmlFor={inputId}>{fieldLabel(key, schema, t)} {index + 1}</label>
                <input id={inputId} type={schema.format === 'date' ? 'date' : schema.type === 'number' || schema.type === 'integer' ? 'number' : 'text'} maxLength={schema.maxLength} value={row[key] ?? ''} onChange={event => change(index, key, event.target.value)} />
              </div>
            );
          })}
          <button type="button" className="btn btn--ghost btn--sm" aria-label={t('content.shared.records.remove_line', { number: index + 1 })} onClick={() => onChange(rows.filter((_, at) => at !== index))}>{t('content.shared.records.remove')}</button>
        </div>
      ))}
      <button type="button" className="btn btn--secondary btn--sm" onClick={() => onChange([...rows, blank()])}>{t('content.shared.records.add_line')}</button>
      {error && <p className="records-field__error" id={`${id}-error`}>{error}</p>}
    </fieldset>
  );
}

