// The settings of an installed app, for administrators.

import { useState, type FormEvent } from 'react';
import type { ExtensionObjectSchema } from '@typeroll/shared';
import AppConfigFields from './AppConfigFields';
import { configFields, configPatch, configValues } from './app-config-model';
import english from '../i18n/catalogs/en/site.json' with { type: 'json' };
import { clientTranslator, type Labels } from '../i18n/client';

export default function AppConfigForm({ siteId, installationId, schema, initial, labels }: { siteId: string; installationId: string; schema: ExtensionObjectSchema; initial: Record<string, unknown>; labels?: Labels }) {
  const t = clientTranslator(english, labels);
  const [stored, setStored] = useState(initial), fields = configFields(schema, stored);
  const [values, setValues] = useState(() => configValues(configFields(schema, initial), initial));
  const [errors, setErrors] = useState<Record<string, string>>({}), [busy, setBusy] = useState(false), [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const { config, errors: found } = configPatch(fields, values, configValues(fields, stored), t);
    setErrors(found); setNote(null);
    if (Object.keys(found).length) return;
    if (!Object.keys(config).length) { setNote({ ok: true, text: t('site.extensions.config.nothing_changed') }); return; }
    setBusy(true);
    try {
      const url = `/api/sites/${encodeURIComponent(siteId)}/extensions/${encodeURIComponent(installationId)}?version=main`;
      const response = await fetch(url, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ config }) });
      const body = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) { setNote({ ok: false, text: body.error ?? t('site.extensions.config.saving_failed') }); return; }
      const next = { ...stored, ...Object.fromEntries(Object.entries(config).map(([name, value]) => [name, fields.find(field => field.name === name)?.control === 'secret' ? value === null ? '' : 'stored' : value ?? undefined])) };
      setStored(next); setValues(configValues(configFields(schema, next), next));
      setNote({ ok: true, text: fields.some(field => field.published && field.name in config) ? t('site.extensions.config.saved_published') : t('site.extensions.config.saved') });
    } catch { setNote({ ok: false, text: t('site.extensions.config.saving_failed_connection') }); }
    finally { setBusy(false); }
  }

  return <form className="records-form app-page__form" onSubmit={event => void submit(event)} noValidate aria-label={t('site.extensions.config.form_label')}>
    <AppConfigFields labels={labels} fields={fields} values={values} errors={errors} onChange={(name, value) => { setValues(current => ({ ...current, [name]: value })); setErrors(({ [name]: _gone, ...rest }) => rest); }} />
    <div aria-live="polite">{note && <p className={note.ok ? 'records-status' : 'records-form__error'}>{note.text}</p>}</div>
    <div className="records-form__actions"><button className="btn" disabled={busy}>{busy ? t('site.common.saving') : t('site.apps.save_settings')}</button></div>
  </form>;
}
