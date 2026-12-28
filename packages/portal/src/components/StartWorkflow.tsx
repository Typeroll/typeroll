import { useId, useState } from 'react';
import type { WorkflowType } from '@typeroll/shared';
import { LIVE_DOMAIN_CONFIRMATION_CODE, type PublicationTargetsView } from './liveDomainConfirmation';
import { publicationConfirmation } from './publishConfirmation';
import { confirmInPage } from '../lib/confirm-dialog';
import { coreT } from './publishing-text';
import { formsTranslator, hasFormsText, type Labels } from './forms-i18n';

interface FieldDef {
  name: string;
  type: 'text' | 'password' | 'textarea' | 'select' | 'number';
  /** An address or another example that reads the same in every language. */
  placeholder?: string;
  options?: string[];
  default?: string;
  optional?: boolean;
}

// A field's label, and its help and worded placeholder when it has them, are in the catalog:
// `forms.workflows.field.<workflow>.<field>.label|help|placeholder`.
const fieldsByWorkflow: Partial<Record<WorkflowType, FieldDef[]>> = {
  migration: [
    { name: 'wp_url', type: 'text', placeholder: 'https://oldsite.com' },
    { name: 'helper_api_key', type: 'password', placeholder: '', optional: true },
  ],
  site_planning: [
    { name: 'business_description', type: 'textarea' },
  ],
  content_generation: [
    { name: 'topic', type: 'textarea' },
    { name: 'tone', type: 'text', default: 'professional, friendly' },
    { name: 'audience', type: 'text', default: 'general readers' },
  ],
  content_improvement: [
    { name: 'limit', type: 'number', default: '5' },
  ],
  rebuild_deploy: [
    { name: 'environment', type: 'select', options: ['staging', 'production'], default: 'staging' },
  ],
  url_parity: [
    { name: 'target_origin', type: 'text', placeholder: 'https://www.example.com', optional: true },
    { name: 'source_origin', type: 'text', placeholder: 'https://oldsite.com', optional: true },
    { name: 'check_source', type: 'select', options: ['false', 'true'], default: 'false', optional: true },
    { name: 'statuses', type: 'text', placeholder: 'unhandled,redirected', optional: true },
  ],
  seo_audit: [],
  link_check: [],
  performance_audit: [],
  schema_markup: [],
};

interface Props {
  siteId: string;
  type: WorkflowType;
  importStorage?: { ready: boolean; message: string; settings_url: string };
  /** The component's words in the person's interface language; English when left out. */
  labels?: Labels;
}

export default function StartWorkflow({ siteId, type, importStorage, labels }: Props) {
  const t = formsTranslator(labels);
  /** A field's text from the catalog, or undefined when it has none. */
  const fieldText = (name: string, part: 'label' | 'help' | 'placeholder') => {
    const key = `forms.workflows.field.${type}.${name}.${part}`;
    return hasFormsText(key) ? t(key) : undefined;
  };
  const optionText = (value: string) => hasFormsText(`forms.workflows.option.${value}`) ? t(`forms.workflows.option.${value}`) : value;
  const fields = (fieldsByWorkflow[type] ?? []).map((field) => ({
    ...field,
    label: fieldText(field.name, 'label') ?? field.name,
    help: fieldText(field.name, 'help'),
    placeholder: fieldText(field.name, 'placeholder') ?? field.placeholder,
  }));
  const [values, setValues] = useState<Record<string, string>>(() => {
    const v: Record<string, string> = {};
    for (const f of fields) if (f.default) v[f.name] = f.default;
    return v;
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const baseId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const fieldId = (name: string) => `${baseId}-${name}`;

  async function start(e: React.FormEvent) {
    e.preventDefault();
    if (type === 'migration' && importStorage?.ready === false) return;
    setBusy(true);
    setError(null);
    const config: Record<string, unknown> = {};
    for (const f of fields) {
      const v = values[f.name] ?? f.default ?? '';
      config[f.name] = f.type === 'number' ? Number(v) : v;
    }
    try {
      const send = (payload: Record<string, unknown>) => fetch(`/api/sites/${siteId}/workflows/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, config: payload }),
      });
      let res = await send(config);
      let data = await res.json();
      // A production rebuild of a cut-over site publishes to its live domain: name it before confirming.
      if (!res.ok && data.code === LIVE_DOMAIN_CONFIRMATION_CODE && Array.isArray(data.live_domains)) {
        const targets: PublicationTargetsView = { production: true, live_domains: data.live_domains, targets: Array.isArray(data.targets) ? data.targets : data.live_domains };
        if (!await confirmInPage(publicationConfirmation(targets, coreT(labels)))) { setBusy(false); return; }
        res = await send({ ...config, confirm_live_domains: true });
        data = await res.json();
      }
      if (!res.ok) throw new Error(data.error ?? t('forms.workflows.start.failed'));
      window.location.href = `/app/sites/${siteId}/workflows/${data.workflowId}`;
    } catch (err) {
      setError(err instanceof Error ? err.message : t('forms.workflows.start.failed_short'));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={start} className="card stack" style={{ maxWidth: 640 }}>
      {fields.length === 0 ? (
        <p className="muted">{t('forms.workflows.start.no_config')}</p>
      ) : (
        fields.map((f) => (
          <div key={f.name} className="field">
            <label htmlFor={fieldId(f.name)}>{f.label}</label>
            {f.type === 'textarea' ? (
              <textarea
                id={fieldId(f.name)}
                aria-describedby={f.help ? `${fieldId(f.name)}-help` : undefined}
                rows={5}
                value={values[f.name] ?? ''}
                onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
                placeholder={f.placeholder}
                required={!f.optional}
              />
            ) : f.type === 'select' ? (
              <select
                id={fieldId(f.name)}
                aria-describedby={f.help ? `${fieldId(f.name)}-help` : undefined}
                value={values[f.name] ?? ''}
                onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
              >
                {f.options!.map((o) => (
                  <option key={o} value={o}>{optionText(o)}</option>
                ))}
              </select>
            ) : (
              <input
                id={fieldId(f.name)}
                aria-describedby={f.help ? `${fieldId(f.name)}-help` : undefined}
                type={f.type === 'number' || f.type === 'password' ? f.type : 'text'}
                autoComplete={f.type === 'password' ? 'off' : undefined}
                value={values[f.name] ?? ''}
                onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
                placeholder={f.placeholder}
                required={!f.optional}
              />
            )}
            {f.help && <span id={`${fieldId(f.name)}-help`} className="muted text-sm">{f.help}</span>}
          </div>
        ))
      )}

      {importStorage?.ready === false && <div role="status"><p>{importStorage.message}</p><a className="btn btn--secondary" href={importStorage.settings_url}>{t('forms.workflows.start.open_storage')}</a></div>}
      {error && <div role="alert" style={{ color: 'var(--color-danger)', fontSize: '0.875rem' }}>{error}</div>}

      <div>
        <button type="submit" className="btn" aria-busy={busy || undefined} disabled={busy || (type === 'migration' && importStorage?.ready === false)}>{busy ? t('forms.workflows.start.starting') : t('forms.workflows.start.start')}</button>
      </div>
      {busy && <p className="muted text-sm" role="status" style={{ margin: 0 }}>{t('forms.workflows.start.starting_note')}</p>}
    </form>
  );
}
