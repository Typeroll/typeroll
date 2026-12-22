// The settings of an installed app, for administrators.

import { useState, type FormEvent } from 'react';
import type { ExtensionObjectSchema } from '@typeroll/shared';
import AppConfigFields from './AppConfigFields';
import { configFields, configPatch, configValues } from './app-config-model';

export default function AppConfigForm({ siteId, installationId, schema, initial }: { siteId: string; installationId: string; schema: ExtensionObjectSchema; initial: Record<string, unknown> }) {
  const [stored, setStored] = useState(initial), fields = configFields(schema, stored);
  const [values, setValues] = useState(() => configValues(configFields(schema, initial), initial));
  const [errors, setErrors] = useState<Record<string, string>>({}), [busy, setBusy] = useState(false), [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const { config, errors: found } = configPatch(fields, values, configValues(fields, stored));
    setErrors(found); setNote(null);
    if (Object.keys(found).length) return;
    if (!Object.keys(config).length) { setNote({ ok: true, text: 'Nothing changed.' }); return; }
    setBusy(true);
    try {
      const url = `/api/sites/${encodeURIComponent(siteId)}/extensions/${encodeURIComponent(installationId)}?version=main`;
      const response = await fetch(url, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ config }) });
      const body = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) { setNote({ ok: false, text: body.error ?? 'Saving failed.' }); return; }
      const next = { ...stored, ...Object.fromEntries(Object.entries(config).map(([name, value]) => [name, fields.find(field => field.name === name)?.control === 'secret' ? value === null ? '' : 'stored' : value ?? undefined])) };
      setStored(next); setValues(configValues(configFields(schema, next), next));
      setNote({ ok: true, text: fields.some(field => field.published && field.name in config) ? 'Saved. Pages show the change when the site is published.' : 'Saved.' });
    } catch { setNote({ ok: false, text: 'Saving failed. Check the connection and try again.' }); }
    finally { setBusy(false); }
  }

  return <form className="records-form app-page__form" onSubmit={event => void submit(event)} noValidate aria-label="App settings">
    <AppConfigFields fields={fields} values={values} errors={errors} onChange={(name, value) => { setValues(current => ({ ...current, [name]: value })); setErrors(({ [name]: _gone, ...rest }) => rest); }} />
    <div aria-live="polite">{note && <p className={note.ok ? 'records-status' : 'records-form__error'}>{note.text}</p>}</div>
    <div className="records-form__actions"><button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save settings'}</button></div>
  </form>;
}
