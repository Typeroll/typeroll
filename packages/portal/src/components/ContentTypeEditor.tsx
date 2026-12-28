import { useRef, useState } from 'react';
import { announceSaved, announceSavedOnNextPage } from './saved-notice';
import FieldTaxonomyLink from './FieldTaxonomyLink';
import { TAXONOMY_EDITOR_CSS } from './taxonomy-ui';
import { CONTENT_TYPE_ID_INPUT_PATTERN, FIELD_ID_INPUT_PATTERN, FIELD_TYPE_OPTIONS, contentTypeIdError, contentTypeIdFrom, fieldIdError, fieldIdFrom, fieldIndexOfError, fieldTypeLabel, suggestedRoute } from './content-type-editor-model';
import { useContentT, withContentLabels } from './content-i18n';
import { richLabel } from './rich-label';
import { templateMatchesContentType, type PageTemplate, type ContentType, type FieldDefinition } from '@typeroll/shared';
import { blocksShowingFields, canShowFieldAutomatically, fieldsMissingFromTemplate, freeIdPrefix, insertBeforePageContent, newTemplateShowingFields } from '../lib/content-type-field-display';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';
function ContentTypeEditor({ siteId, contentType, templates: initialTemplates }: { siteId: string; contentType?: ContentType; templates: PageTemplate[] }) {
  const t = useContentT();
  const [type, setType] = useState<Partial<ContentType>>(contentType ?? { fields: [], route_template: '/{slug}' });
  // The saved content type and templates: what pages show now.
  const [saved, setSaved] = useState<ContentType | undefined>(contentType);
  const [templates, setTemplates] = useState<PageTemplate[]>(initialTemplates);
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [error, setError] = useState('');
  // Where an error belongs: the type ID, one field (by index) or the form.
  const [errorAt, setErrorAt] = useState<'id' | number | null>(null);
  // A new type's ID and URL pattern, and a new field's ID, follow the names until edited by hand.
  const [idEdited, setIdEdited] = useState(false), [routeEdited, setRouteEdited] = useState(false);
  const autoFieldIds = useRef(new Set<FieldDefinition>());
  const formError = useRef<HTMLParagraphElement>(null);
  const update = (patch: Partial<ContentType>) => { setType(current => ({ ...current, ...patch })); setMessage(''); setError(''); setErrorAt(null); };
  const fail = (text: string, at: 'id' | number | null) => {
    setError(text); setErrorAt(at);
    window.requestAnimationFrame(() => {
      const target = at === 'id' ? document.getElementById('content-type-id') : typeof at === 'number' ? document.getElementById(`content-type-field-${at}-id`) : formError.current;
      target?.focus?.();
      target?.scrollIntoView?.({ block: 'center' });
    });
  };
  const idError = contentType ? null : contentTypeIdError(type.name ?? '', t);
  const compatibleTemplates = templates.filter(template => templateMatchesContentType(template, type.name ?? 'page'));
  const allowedTemplates = compatibleTemplates.filter(template => !Array.isArray(type.allowed_templates) || type.allowed_templates.includes(template.id));
  const editField = (index: number, patch: Partial<FieldDefinition>) => update({ fields: type.fields?.map((field, i) => {
    if (i !== index) return field;
    const next = { ...field, ...patch };
    // A new field's ID follows its label until the ID is edited by hand.
    if (autoFieldIds.current.delete(field)) {
      if ('label' in patch && !('name' in patch)) next.name = fieldIdFrom(patch.label ?? '');
      if (!('name' in patch)) autoFieldIds.current.add(next);
    }
    return next;
  }) });
  // A taxonomy link saves through the taxonomy API: take the stored field (its taxonomy id and mirrored choices) and keep other unsaved edits.
  const refreshTaxonomy = async (name: string) => {
    if (!contentType) return;
    const response = await fetch(`/api/sites/${siteId}/content-types/${contentType.id}`);
    if (!response.ok) return;
    const next = (await response.json()).content_type as ContentType;
    const stored = next.fields.find(field => field.name === name);
    setSaved(current => current ? { ...current, fields: current.fields.map(field => field.name === name && stored ? stored : field) } : next);
    setType(current => ({ ...current, fields: current.fields?.map(field => {
      if (field.name !== name) return field;
      const { taxonomy: _old, ...rest } = field;
      return stored ? { ...rest, ...(typeof stored.taxonomy === 'string' && stored.taxonomy ? { taxonomy: stored.taxonomy } : {}), options: stored.options, option_labels: stored.option_labels } : field;
    }) }));
  };
  return <form className="card content-type-editor" onSubmit={async event => {
    event.preventDefault();
    if (idError) { fail(idError, 'id'); return; }
    const badField = (type.fields ?? []).findIndex(field => fieldIdError(field.name));
    if (badField >= 0) { fail(fieldIdError(type.fields![badField].name, t)!, badField); return; }
    setBusy(true); setError(''); setErrorAt(null);
    try {
      const response = await fetch(`/api/sites/${siteId}/content-types${contentType ? `/${contentType.id}` : ''}`, {
        method: contentType ? 'PUT' : 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(type),
      });
      const result = await response.json();
      if (!response.ok) {
        // Show the error at the input it is about.
        const text = String(result.error ?? t('content.content_types.error.save'));
        const index = fieldIndexOfError(text, (type.fields ?? []).map(field => field.name));
        fail(text, !contentType && /content type id|already exists/i.test(text) ? 'id' : index >= 0 ? index : null);
        return;
      }
      if (!contentType) {
        announceSavedOnNextPage({ settings: true });
        window.location.href = `/app/sites/${siteId}/content-types/${result.content_type.id}`;
      } else { setSaved(result.content_type); setMessage(t('content.content_types.saved')); announceSaved({ settings: true }); }
    } catch (error) { fail((error as Error).message, null); } finally { setBusy(false); }
  }}>
    {/* Set as HTML: React escapes the selectors' > and quotes in server-rendered text, which broke hydration. */}
    <style dangerouslySetInnerHTML={{ __html: `
      .content-type-editor { display:flex; flex-direction:column; gap:1rem; min-width:0; }
      .content-type-editor h2, .content-type-editor p { margin:0; }
      .content-type-editor > label, .content-type-editor fieldset > label { display:flex; flex-direction:column; gap:.4rem; min-width:0; }
      .content-type-editor label:has(input[type="checkbox"]) { flex-direction:row; align-items:center; gap:.65rem; min-height:44px; }
      .content-type-editor input:not([type="checkbox"]), .content-type-editor select, .content-type-editor textarea { width:100%; box-sizing:border-box; min-width:0; min-height:44px; padding:.6rem .75rem; font:inherit; color:var(--color-text); background:var(--color-surface); border:1px solid var(--color-border); border-radius:.5rem; }
      .content-type-editor input[type="checkbox"] { width:18px; height:18px; flex-shrink:0; }
      .content-type-editor fieldset { display:flex; flex-direction:column; gap:.75rem; min-width:0; padding:1rem; border:1px solid var(--color-border); border-radius:.5rem; }
      .content-type-editor > button, .content-type-editor fieldset > button { align-self:flex-start; min-height:44px; }
      .content-type-editor [role="status"] { color:var(--color-text); }
      .content-type-editor__field { display:flex; flex-direction:column; gap:.4rem; min-width:0; }
      .content-type-editor [aria-invalid="true"] { border-color:var(--color-danger) !important; box-shadow:0 0 0 1px var(--color-danger); }
      .content-type-editor__error { color:var(--color-danger); font-size:.875rem; }
      .content-type-editor__remove { color:var(--color-danger); }
      .content-type-editor__on-page { display:flex; flex-direction:column; gap:.6rem; min-width:0; padding:1rem; border:1px solid var(--color-border); border-radius:.5rem; }
      .content-type-editor__on-page > button { align-self:flex-start; min-height:44px; white-space:normal; text-align:left; }
      ${TAXONOMY_EDITOR_CSS}
    ` }} />
    <label>{t('content.content_types.singular')}<input required placeholder={t('content.content_types.singular_placeholder')} value={type.label_singular ?? ''} onChange={e => {
      const label_singular = e.target.value;
      update({ label_singular, ...(!contentType && !idEdited ? { name: contentTypeIdFrom(label_singular) } : {}) });
    }} /></label>
    <label>{t('content.content_types.plural')}<input required placeholder={t('content.content_types.plural_placeholder')} value={type.label_plural ?? ''} onChange={e => {
      const label_plural = e.target.value;
      update({ label_plural, ...(!contentType && !routeEdited ? { route_template: suggestedRoute(label_plural) } : {}) });
    }} /></label>
    {!contentType && <div className="content-type-editor__field">
      <label htmlFor="content-type-id">{t('content.content_types.id')}</label>
      <input id="content-type-id" required pattern={CONTENT_TYPE_ID_INPUT_PATTERN} title={t('content.content_types.id_title')} placeholder="article"
        value={type.name ?? ''} aria-invalid={errorAt === 'id' ? 'true' : undefined} aria-describedby={`content-type-id-help${errorAt === 'id' ? ' content-type-id-error' : ''}`}
        onChange={e => { setIdEdited(true); update({ name: e.target.value }); }} />
      {errorAt === 'id' && <p id="content-type-id-error" className="content-type-editor__error" role="alert">{error}</p>}
      <p id="content-type-id-help" className="muted text-sm">{t('content.content_types.id_help')}</p>
    </div>}
    <label>{t('content.content_types.url')}<input placeholder="/articles/{slug}" value={type.route_template ?? ''} onChange={e => { setRouteEdited(true); update({ route_template: e.target.value }); }} /></label>
    <p className="muted text-sm">{t('content.content_types.url_help')}</p>
    <h2>{t('content.content_types.sorting')}</h2>
    <label>{t('content.content_types.sort_field')}<select value={type.sort_field ?? 'sort_order'} onChange={e => update({ sort_field: e.target.value })}>
      <option value="sort_order">{t('content.content_types.sort.manual')}</option><option value="title">{t('content.common.title')}</option><option value="date_published">{t('content.content_types.sort.published')}</option><option value="date_updated">{t('content.content_types.sort.updated')}</option>
      {(type.fields ?? []).filter(field => ['text', 'number', 'date', 'datetime', 'select'].includes(field.type) && field.name).map(field => <option key={field.name} value={field.name}>{field.label || field.name}</option>)}
    </select></label>
    <label>{t('content.content_types.sort_direction')}<select value={type.sort_dir ?? 'asc'} onChange={e => update({ sort_dir: e.target.value as 'asc' | 'desc' })}><option value="asc">{t('content.content_types.sort.asc')}</option><option value="desc">{t('content.content_types.sort.desc')}</option></select></label>
    <p className="muted text-sm">{t('content.content_types.sort_help')}</p>
    <h2>{t('content.content_types.templates.title')}</h2>
    <p className="muted text-sm">{t('content.content_types.templates.help')}</p>
    <label><input type="checkbox" checked={Array.isArray(type.allowed_templates)} onChange={e => update({ allowed_templates: e.target.checked ? (type.template ? [type.template] : []) : null })} /> {t('content.content_types.templates.limit')}</label>
    {Array.isArray(type.allowed_templates) && <fieldset><legend>{t('content.content_types.templates.allowed')}</legend>
      {compatibleTemplates.map(template => <label key={template.id} style={{ display: 'flex', gap: 8, alignItems: 'center', minHeight: 44 }}><input type="checkbox" checked={type.allowed_templates?.includes(template.id) ?? false} onChange={e => update({ allowed_templates: e.target.checked ? [...(type.allowed_templates ?? []), template.id] : type.allowed_templates?.filter(id => id !== template.id), ...(!e.target.checked && type.template === template.id ? { template: '' } : {}) })} />{template.label}{template.status !== 'published' ? ` ${t('content.content_types.templates.draft')}` : ''}</label>)}
      {!compatibleTemplates.length && <p>{t('content.content_types.templates.none')}</p>}
    </fieldset>}
    <label>{t('content.content_types.templates.default')}<select value={type.template ?? ''} onChange={e => update({ template: e.target.value })} aria-describedby="content-type-template-help"><option value="">{t('content.content_types.templates.body_only')}</option>{allowedTemplates.map(template => <option key={template.id} value={template.id}>{template.label}</option>)}</select></label>
    <p id="content-type-template-help" className="muted text-sm">{t('content.content_types.templates.default_help')}</p>
    <h2>{t('content.content_types.fields.title')}</h2><p className="muted text-sm">{t('content.content_types.fields.help')}</p>
    {(type.fields ?? []).map((field, index) => <fieldset key={index} className="stack-sm" style={{ minWidth: 0, padding: 12 }}>
      <label>{t('content.common.label')}<input required value={field.label} onChange={e => editField(index, { label: e.target.value })} /></label>
      <div className="content-type-editor__field">
        <label htmlFor={`content-type-field-${index}-id`}>{t('content.content_types.fields.id')}</label>
        <input id={`content-type-field-${index}-id`} required pattern={FIELD_ID_INPUT_PATTERN} title={t('content.content_types.fields.id_title')} value={field.name}
          aria-invalid={errorAt === index ? 'true' : undefined} aria-describedby={errorAt === index ? `content-type-field-${index}-error` : undefined}
          onChange={e => editField(index, { name: e.target.value })} />
        {errorAt === index && <p id={`content-type-field-${index}-error`} className="content-type-editor__error" role="alert">{error}</p>}
      </div>
      <label>{t('content.common.type')}<select value={field.type} onChange={e => editField(index, { type: e.target.value as FieldDefinition['type'] })}>
        {FIELD_TYPE_OPTIONS.map(option => <option key={option.value} value={option.value}>{fieldTypeLabel(option.value, t)}</option>)}
        {!FIELD_TYPE_OPTIONS.some(option => option.value === field.type) && <option value={field.type}>{field.type}</option>}
      </select></label>
      {['select', 'multiselect'].includes(field.type) && !field.taxonomy && <label>{t('content.content_types.fields.choices')}<textarea value={(field.options ?? []).join('\n')} onChange={e => editField(index, { options: e.target.value.split('\n') })} /></label>}
      {['select', 'multiselect'].includes(field.type) && saved && (() => {
        // Categories are managed on the saved field: a new or changed field is saved first.
        const stored = saved.fields.find(candidate => candidate.name === field.name);
        if (!stored || stored.type !== field.type) return field.taxonomy ? null : <p className="muted text-sm">{t('content.content_types.fields.save_for_categories')}</p>;
        return <FieldTaxonomyLink siteId={siteId} type={saved} field={stored} onChanged={() => { void refreshTaxonomy(field.name); }} />;
      })()}
      <div className="content-type-editor__field">
        <label htmlFor={`content-type-field-${index}-need`}>{t('content.content_types.need.label')}</label>
        <select id={`content-type-field-${index}-need`} value={field.required ? 'required' : field.recommended ? 'recommended' : 'optional'} aria-describedby={`content-type-field-${index}-need-help`}
          onChange={e => editField(index, { required: e.target.value === 'required' || undefined, recommended: e.target.value === 'recommended' || undefined })}>
          <option value="optional">{t('content.content_types.need.optional')}</option>
          <option value="recommended">{t('content.content_types.need.recommended')}</option>
          <option value="required">{t('content.content_types.need.required')}</option>
        </select>
        <p id={`content-type-field-${index}-need-help`} className="muted text-sm">{field.required ? t('content.content_types.need.help_required') : field.recommended ? t('content.content_types.need.help_recommended') : t('content.content_types.need.help_optional')}</p>
      </div>
      <button type="button" className="btn btn--ghost btn--sm content-type-editor__remove" onClick={() => update({ fields: type.fields?.filter((_, i) => i !== index) })}>{t('content.content_types.fields.remove')}</button>
    </fieldset>)}
    <button type="button" className="btn btn--secondary" onClick={() => {
      const field: FieldDefinition = { name: '', label: '', type: 'text' };
      autoFieldIds.current.add(field);
      update({ fields: [...(type.fields ?? []), field] });
    }}>{t('content.content_types.fields.add')}</button>
    {saved && saved.fields.length > 0 && <FieldsOnPage siteId={siteId} saved={saved} templates={templates} unsaved={JSON.stringify(type.fields ?? []) !== JSON.stringify(saved.fields) || (type.template ?? '') !== (saved.template ?? '')}
      onTemplate={template => setTemplates(current => [...current.filter(item => item.id !== template.id), template])}
      onDefault={next => { setSaved(next); setType(current => ({ ...current, template: next.template, allowed_templates: next.allowed_templates })); }} />}
    <label>{t('content.content_types.schema_type')}<input placeholder="Article" value={type.schema_type ?? ''} onChange={e => update({ schema_type: e.target.value })} /></label>
    {error && errorAt === null && <p ref={formError} tabIndex={-1} className="content-type-editor__error" role="alert">{error}</p>}
    <button type="submit" className="btn" disabled={busy}>{busy ? t('content.common.saving') : t('content.content_types.save')}</button>
    {message && <p role="status">{message}</p>}
    {contentType && contentType.id !== 'page' && <button type="button" className="btn btn--secondary" onClick={async () => {
      if (!await confirmInPage(dangerConfirmation(t('content.content_types.delete.title'), t('content.content_types.delete.body'), t('content.content_types.delete.button')))) return;
      const response = await fetch(`/api/sites/${siteId}/content-types/${contentType.id}`, { method: 'DELETE' });
      if (response.ok) window.location.href = `/app/sites/${siteId}/content-types`;
      else { const result = await response.json(); fail(result.error ?? t('content.content_types.error.delete'), null); }
    }}>{t('content.content_types.delete.button')}</button>}
  </form>;
}

export default withContentLabels(ContentTypeEditor);

/**
 * Which custom fields visitors see: a field shows on a page only where its
 * template has a block for it. Offers to add the missing ones to the default
 * template, or to create a template that shows them when there is none.
 */
function FieldsOnPage({ siteId, saved, templates, unsaved, onTemplate, onDefault }: {
  siteId: string; saved: ContentType; templates: PageTemplate[]; unsaved: boolean;
  onTemplate: (template: PageTemplate) => void; onDefault: (type: ContentType) => void;
}) {
  const t = useContentT();
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [error, setError] = useState('');
  const template = saved.template ? templates.find(item => item.id === saved.template) : undefined;
  if (saved.template && !template) return null;
  const missing = fieldsMissingFromTemplate(saved.fields, template);
  const addable = missing.filter(canShowFieldAutomatically);
  const manual = missing.filter(field => !canShowFieldAutomatically(field));
  const names = (fields: FieldDefinition[]) => fields.map(field => field.label || field.name).join(', ');
  const templateUrl = (id: string) => `/app/sites/${siteId}/templates/${encodeURIComponent(id)}`;
  async function request(url: string, method: string, body: unknown): Promise<any> {
    const response = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error ?? t('content.content_types.error.request'));
    return result;
  }
  async function show() {
    setBusy(true); setError(''); setMessage('');
    try {
      if (template) {
        // Start from the template as saved now, not as this page loaded it, so newer edits are kept.
        const list = await fetch(`/api/sites/${siteId}/templates`).then(response => response.ok ? response.json() : null).catch(() => null) as { templates?: PageTemplate[] } | null;
        const current = list?.templates?.find(item => item.id === template.id) ?? template;
        const added = blocksShowingFields(addable, freeIdPrefix(current.blocks ?? []));
        const next = await request(`/api/sites/${siteId}/templates?id=${encodeURIComponent(template.id)}`, 'PATCH', { blocks: insertBeforePageContent(current.blocks ?? [], added) }) as PageTemplate;
        onTemplate(next);
        setMessage(t('content.content_types.on_page.added', { fields: names(addable), name: template.label }));
      } else {
        // The Page title, the page's own blocks, then the fields.
        const created = await request(`/api/sites/${siteId}/templates`, 'POST', {
          name: `${saved.label_singular} page`, applies_to: `content_type:${saved.id}`, status: 'published',
          blocks: newTemplateShowingFields(addable),
        }) as PageTemplate;
        const allowed = Array.isArray(saved.allowed_templates) ? [...saved.allowed_templates, created.id] : saved.allowed_templates;
        let result: { content_type?: ContentType };
        try {
          result = await request(`/api/sites/${siteId}/content-types/${encodeURIComponent(saved.id)}`, 'PUT', { ...saved, template: created.id, allowed_templates: allowed });
        } catch (caught) {
          // Not made the default: remove the new template so a retry does not leave a second one.
          await fetch(`/api/sites/${siteId}/templates?id=${encodeURIComponent(created.id)}`, { method: 'DELETE' }).catch(() => {});
          throw caught;
        }
        onTemplate(created);
        onDefault(result.content_type as ContentType);
        setMessage(t('content.content_types.on_page.created', { name: created.label, fields: names(addable) }));
      }
    } catch (caught) { setError((caught as Error).message); } finally { setBusy(false); }
  }
  return <section className="content-type-editor__on-page" aria-labelledby="fields-on-page-title" data-fields-on-page>
    <h2 id="fields-on-page-title">{t('content.content_types.on_page.title')}</h2>
    {missing.length === 0 ? <p className="text-sm">{richLabel(t('content.content_types.on_page.all_shown'), { name: <a href={templateUrl(template!.id)}>{template!.label}</a> })}</p> : <>
      <p className="text-sm">
        {richLabel(t(template ? 'content.content_types.on_page.missing_template' : 'content.content_types.on_page.missing_body_only'), {
          name: template ? <a href={templateUrl(template.id)}>{template.label}</a> : null, fields: <strong>{names(missing)}</strong>,
        })}
      </p>
      {addable.length > 0 && <button type="button" className="btn btn--secondary" disabled={busy || unsaved} onClick={show}>
        {busy ? t('content.common.saving') : template ? t('content.content_types.on_page.add_to', { fields: names(addable), name: template.label }) : t('content.content_types.on_page.create', { fields: names(addable) })}
      </button>}
      {unsaved && <p className="muted text-sm">{t('content.content_types.on_page.save_first')}</p>}
      {manual.length > 0 && <p className="muted text-sm">{richLabel(t('content.content_types.on_page.manual', { count: manual.length, fields: names(manual) }), { action: template ? <a href={templateUrl(template.id)}>{t('content.content_types.on_page.open_template')}</a> : t('content.content_types.on_page.create_template') })}</p>}
    </>}
    <p className="muted text-sm">{t('content.content_types.on_page.note')}</p>
    {message && <p role="status">{message}</p>}{error && <p role="alert">{error}</p>}
  </section>;
}
