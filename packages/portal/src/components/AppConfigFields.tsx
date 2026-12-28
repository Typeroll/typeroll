// The fields of an app's settings, for its settings page, its installation
// and an update that asks for more.

import { useId } from 'react';
import type { ConfigField, ConfigValues } from './app-config-model';
import english from '../i18n/catalogs/en/site.json' with { type: 'json' };
import { clientTranslator, type Labels } from '../i18n/client';
import './SiteRecords.css';

export default function AppConfigFields({ fields, values, errors = {}, onChange, labels }: { fields: readonly ConfigField[]; values: ConfigValues; errors?: Record<string, string>; onChange: (name: string, value: string | boolean) => void; labels?: Labels }) {
  const form = useId(), t = clientTranslator(english, labels);
  return <>{fields.map(field => {
    const id = `${form}-${field.name}`, error = errors[field.name], hint = field.control === 'secret' && field.stored ? `${field.hint ? `${field.hint} ` : ''}${t('site.extensions.config.keep_stored')}` : field.hint;
    const common = { id, 'aria-invalid': error ? true : undefined, 'aria-required': field.required || undefined, 'aria-describedby': [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined };
    const text = String(values[field.name] ?? ''), set = (event: { target: { value: string } }) => onChange(field.name, event.target.value);
    const about = <>
      {hint && <p className="records-field__hint" id={`${id}-hint`}>{hint}</p>}
      {error && <p className="records-field__error" id={`${id}-error`} role="alert">{error}</p>}
    </>;
    const label = <>{field.label}{field.required ? '' : <span className="records-field__optional"> {t('site.extensions.config.optional')}</span>}</>;
    if (field.control === 'checkbox') return <div className="records-field records-field--check" key={field.name}><label><input type="checkbox" {...common} checked={values[field.name] === true} onChange={event => onChange(field.name, event.target.checked)} /> {label}</label>{about}</div>;
    return <div className="records-field" key={field.name} data-config-field={field.name}>
      <label htmlFor={id}>{label}{field.control === 'lines' && <span className="records-field__optional"> · {t('site.extensions.config.one_per_line')}</span>}{field.control === 'json' && <span className="records-field__optional"> · JSON</span>}</label>
      {field.control === 'select' ? <select {...common} value={text} onChange={set}><option value="">{t(field.required ? 'site.extensions.config.choose' : 'site.extensions.config.not_set')}</option>{field.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
        : field.control === 'lines' || field.control === 'json' ? <textarea {...common} rows={field.control === 'json' ? 6 : 3} spellCheck={false} value={text} onChange={set} />
          // Never a saved password of the person's own, and never sent back once stored.
          : field.control === 'secret' ? <input {...common} type="password" autoComplete="new-password" data-1p-ignore data-lpignore="true" spellCheck={false} placeholder={values[field.name] === false ? t('site.extensions.config.removed_on_save') : field.stored ? t('site.extensions.config.stored') : ''} disabled={values[field.name] === false} value={values[field.name] === false ? '' : text} onChange={set} />
            : <input {...common} type={field.control === 'number' ? 'number' : field.control} step={field.control === 'number' && field.schema.type !== 'integer' ? 'any' : undefined} value={text} onChange={set} />}
      {about}
      {field.control === 'secret' && field.stored && !field.required && <label className="app-config__remove"><input type="checkbox" checked={values[field.name] === false} onChange={event => onChange(field.name, event.target.checked ? false : '')} /> {t('site.extensions.config.remove_stored')}</label>}
    </div>;
  })}</>;
}
