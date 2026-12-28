import { useEffect, useState } from 'react';
import type { ContentType, Page } from '@typeroll/shared';
import FieldInput from './FieldInput';
import { useContentT } from './content-i18n';
import { contentTypeLabel } from '../lib/content-type-words';

export default function PageContentTypePicker({ siteId, page, disabled = false }: { siteId: string; page: Page; disabled?: boolean }) {
  const t = useContentT();
  const [types, setTypes] = useState<ContentType[]>([]);
  const [selected, setSelected] = useState(page.content_type ?? 'page');
  const [nextFields, setNextFields] = useState<Record<string, unknown>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/sites/${encodeURIComponent(siteId)}/content-types`, { signal: controller.signal })
      .then(async response => { if (!response.ok) throw new Error(t('content.editor.type_picker.load_failed')); return response.json(); })
      .then(data => setTypes(data.content_types ?? []))
      .catch(error => { if (error.name !== 'AbortError') setError(error.message); });
    return () => controller.abort();
  }, [siteId]);
  const target = types.find(type => type.id === selected);
  const changing = selected !== (page.content_type ?? 'page');
  const removed = target ? Object.keys(page.fields ?? {}).filter(name => !target.fields.some(field => field.name === name)) : [];
  async function apply() {
    if (!target) return;
    setSaving(true); setError('');
    try {
      const response = await fetch(`/api/sites/${encodeURIComponent(siteId)}/pages/${encodeURIComponent(page.id)}/content-type`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content_type: selected, fields: nextFields }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? t('content.editor.type_picker.change_failed'));
      window.location.reload();
    } catch (error) { setError((error as Error).message); setSaving(false); }
  }
  return <div className="field page-type-picker">
    <label htmlFor="page-content-type">{t('content.editor.type_picker.label')}</label>
    <select id="page-content-type" value={selected} disabled={disabled || saving || !types.length} onChange={event => {
      const next = types.find(type => type.id === event.target.value);
      setSelected(event.target.value); setError('');
      setNextFields(Object.fromEntries((next?.fields ?? []).flatMap(field => field.name in (page.fields ?? {})
        ? [[field.name, page.fields![field.name]]] : field.default !== undefined ? [[field.name, field.default]] : [])));
    }}>
      {types.map(type => <option key={type.id} value={type.id}>{contentTypeLabel(type.id, type.label_singular, 'singular', t)}</option>)}
    </select>
    {disabled && <p className="muted text-sm">{t('content.editor.type_picker.save_first')}</p>}
    {changing && target && <>
      <p className="muted text-sm">{t('content.editor.type_picker.kept')} {target.route_template === '' && t('content.editor.type_picker.no_address')}</p>
      {removed.length > 0 && <p role="status">{t('content.editor.type_picker.removed', { fields: removed.join(', ') })}</p>}
      <fieldset disabled={disabled || saving} className="page-type-picker__fields">
        {target.fields.map(field => <FieldInput key={`${target.id}:${field.name}`} siteId={siteId} triState field={field} value={nextFields[field.name]} onChange={value => setNextFields(current => ({ ...current, [field.name]: value }))} />)}
      </fieldset>
      <button type="button" className="btn btn-primary" disabled={disabled || saving} onClick={() => void apply()}>{t(saving ? 'content.common.saving' : 'content.editor.type_picker.save')}</button>
    </>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
