// Pickers for two list settings of core/page_list and core/repeater that
// store ids: the field whose values get category pages (`category_field`)
// and the other content types the list shows too (`content_types`). People
// choose names; the stored values stay the ids they were before, so a value
// typed by hand, or one whose field or type is gone, stays visible.
import { useEffect, useState } from 'react';
import type { ContentType, FieldDefinition } from '@typeroll/shared';
import { taxonomiesUrl } from './taxonomy-ui';
import { englishContent, useContentT, type ContentT } from './content-i18n';
import { contentTypeLabel } from '../lib/content-type-words';

type TypeOption = Pick<ContentType, 'id' | 'label_plural' | 'fields'>;
interface TaxonomyName { id: string; label: string }

/** The site's content types, or `null` while loading; `failed` when they could not be loaded. */
export function useSiteContentTypes(siteId: string): { types: TypeOption[] | null; failed: boolean } {
  const [types, setTypes] = useState<TypeOption[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setTypes(null); setFailed(false);
    fetch(`/api/sites/${encodeURIComponent(siteId)}/content-types`, { signal: controller.signal })
      .then(async response => { if (!response.ok) throw new Error('Could not load content types.'); return response.json(); })
      .then(data => setTypes(Array.isArray(data.content_types) ? data.content_types : []))
      .catch(() => { if (!controller.signal.aborted) { setTypes([]); setFailed(true); } });
    return () => controller.abort();
  }, [siteId]);
  return { types, failed };
}

/** Names of the site's taxonomies by id; empty until loaded or when they cannot be loaded. */
function useTaxonomyNames(siteId: string, needed: boolean): Map<string, string> {
  const [names, setNames] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    if (!needed) return;
    const controller = new AbortController();
    fetch(taxonomiesUrl(siteId), { signal: controller.signal })
      .then(async response => response.ok ? response.json() : { taxonomies: [] })
      .then(data => setNames(new Map((Array.isArray(data.taxonomies) ? data.taxonomies as TaxonomyName[] : []).map(taxonomy => [taxonomy.id, taxonomy.label]))))
      .catch(() => undefined);
    return () => controller.abort();
  }, [siteId, needed]);
  return names;
}

/** Field types whose values can get category pages: choices, references and text. */
const CATEGORY_FIELD_KINDS = {
  select: 'content.fields.list_source.kind_select', multiselect: 'content.fields.list_source.kind_multiselect', page_ref: 'content.fields.list_source.kind_page_ref', page_ref_list: 'content.fields.list_source.kind_page_ref_list', text: 'content.fields.list_source.kind_text',
} as const;

/** "Topics — Topics tags", "Kind (choice)", "Author (reference)". */
export function categoryFieldOptionLabel(field: Pick<FieldDefinition, 'name' | 'label' | 'type' | 'taxonomy'>, taxonomyNames: ReadonlyMap<string, string>, t: ContentT = englishContent): string {
  const name = field.label || field.name;
  if (field.taxonomy && (field.type === 'select' || field.type === 'multiselect'))
    return t(field.type === 'multiselect' ? 'content.fields.list_source.tags_option' : 'content.fields.list_source.categories_option', { name, taxonomy: taxonomyNames.get(field.taxonomy) ?? field.taxonomy });
  const kind = CATEGORY_FIELD_KINDS[field.type as keyof typeof CATEGORY_FIELD_KINDS];
  return `${name} (${kind ? t(kind) : field.type})`;
}

/** The fields of a content type a list can make category pages for, in the type's order. */
export function categoryFieldChoices(type: Pick<ContentType, 'fields'> | undefined): FieldDefinition[] {
  return (type?.fields ?? []).filter(field => field.type in CATEGORY_FIELD_KINDS);
}

export function CategoryFieldPicker({ id, siteId, label, value, onChange, describedBy, selectStyle, inputStyle, contentType }: {
  id: string; siteId: string; label: string; value: string; onChange: (value: unknown) => void; describedBy?: string;
  selectStyle: React.CSSProperties; inputStyle: React.CSSProperties; contentType: string;
}) {
  const t = useContentT();
  const { types, failed } = useSiteContentTypes(siteId);
  const type = types?.find(candidate => candidate.id === contentType);
  const choices = categoryFieldChoices(type);
  const taxonomyNames = useTaxonomyNames(siteId, choices.some(field => field.taxonomy));
  if (failed) return <>
    <input id={id} type="text" aria-label={label} aria-describedby={describedBy} value={value} onChange={event => onChange(event.target.value)} style={inputStyle} />
    <p className="field-help" style={noteStyle}>{t('content.fields.list_source.types_failed_field')}</p>
  </>;
  const typeName = (type ? contentTypeLabel(type.id, type.label_plural, 'plural', t) : '') || contentType || t('content.fields.list_source.the_content_type');
  return <>
    <select id={id} aria-label={label} aria-describedby={describedBy} aria-busy={types === null} value={value}
      onChange={event => onChange(event.target.value || undefined)} style={selectStyle}>
      <option value="">{types === null ? t('content.common.loading') : t('content.common.none')}</option>
      {choices.map(field => <option key={field.name} value={field.name}>{categoryFieldOptionLabel(field, taxonomyNames, t)}</option>)}
      {value && !choices.some(field => field.name === value) && <option value={value}>{types === null ? value : t('content.fields.list_source.not_a_field', { value, type: typeName })}</option>}
    </select>
    {types !== null && !contentType && <p className="field-help" style={noteStyle}>{t('content.fields.list_source.choose_type')}</p>}
  </>;
}

/** The ids in `selected`, checked or unchecked, keeping the stored order and adding new ones at the end. */
export function toggleContentType(selected: readonly string[], typeId: string, checked: boolean): string[] {
  if (checked) return selected.includes(typeId) ? [...selected] : [...selected, typeId];
  return selected.filter(candidate => candidate !== typeId);
}

export function ContentTypesChecklist({ id, siteId, label, help, value, onChange, textareaStyle, contentType, legendStyle, groupStyle }: {
  id: string; siteId: string; label: string; help: React.ReactNode; value: unknown; onChange: (value: unknown) => void; contentType: string;
  textareaStyle: React.CSSProperties; legendStyle: React.CSSProperties; groupStyle: React.CSSProperties;
}) {
  const t = useContentT();
  const { types, failed } = useSiteContentTypes(siteId);
  const selected = Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string' && entry !== '') : [];
  const set = (next: string[]) => onChange(next.length ? next : undefined);
  if (failed) return <div style={groupStyle}>
    <label htmlFor={id} style={legendStyle}>{label}</label>
    {help}
    <textarea id={id} aria-label={label} rows={4} value={selected.join('\n')} placeholder={t('content.fields.list_source.ids_placeholder')} style={textareaStyle}
      onChange={event => set(event.target.value.split(/\r?\n/).map(item => item.trim()).filter(Boolean))} />
    <p className="field-help" style={noteStyle}>{t('content.fields.list_source.types_failed_ids')}</p>
  </div>;
  const options = (types ?? []).filter(type => type.id !== 'page' && type.id !== contentType);
  // Stored ids the checklist does not offer: unknown ones, and the list's own type or Pages if someone stored them.
  const others = selected.filter(typeId => !options.some(type => type.id === typeId));
  const otherLabel = (typeId: string) => {
    const known = types?.find(type => type.id === typeId);
    return known ? t(typeId === contentType ? 'content.fields.list_source.own_type' : 'content.fields.list_source.not_offered', { name: contentTypeLabel(known.id, known.label_plural, 'plural', t) || typeId }) : t('content.fields.shared.missing', { id: typeId });
  };
  return <fieldset id={id} style={{ ...groupStyle, border: 0, padding: 0, minWidth: 0 }} aria-busy={types === null}>
    <legend style={legendStyle}>{label}</legend>
    {help}
    {types === null && <p className="field-help" style={noteStyle}>{t('content.common.loading')}</p>}
    {types !== null && options.length === 0 && others.length === 0 && <p className="field-help" style={noteStyle}>{t('content.fields.list_source.no_other')}</p>}
    {options.map(type => <label key={type.id} style={checkRow}>
      <input type="checkbox" checked={selected.includes(type.id)} onChange={event => set(toggleContentType(selected, type.id, event.target.checked))} />
      {type.label_plural || type.id}
    </label>)}
    {types !== null && others.map(typeId => <label key={typeId} style={checkRow}>
      <input type="checkbox" checked onChange={event => set(toggleContentType(selected, typeId, event.target.checked))} />
      {otherLabel(typeId)}
    </label>)}
  </fieldset>;
}

const noteStyle: React.CSSProperties = { margin: '.25rem 0 0', fontSize: '.78rem', lineHeight: 1.45, color: 'var(--color-text-muted)' };
const checkRow: React.CSSProperties = { display: 'flex', gap: 8, alignItems: 'center', minHeight: 36, fontSize: '.85rem' };
