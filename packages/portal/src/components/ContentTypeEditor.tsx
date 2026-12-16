import { useRef, useState } from 'react';
import { announceSaved, announceSavedOnNextPage } from './saved-notice';
import TaxonomyEditor from './TaxonomyEditor';
import { CONTENT_TYPE_ID_INPUT_PATTERN, FIELD_ID_INPUT_PATTERN, FIELD_TYPE_OPTIONS, contentTypeIdError, contentTypeIdFrom, fieldIdError, fieldIdFrom, fieldIndexOfError, suggestedRoute } from './content-type-editor-model';
import { templateMatchesContentType, type PageTemplate, type ContentType, type FieldDefinition } from '@typeroll/shared';
import { blocksShowingFields, canShowFieldAutomatically, fieldsMissingFromTemplate, freeIdPrefix, insertBeforePageContent } from '../lib/content-type-field-display';
export default function ContentTypeEditor({ siteId, contentType, templates: initialTemplates }: { siteId: string; contentType?: ContentType; templates: PageTemplate[] }) {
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
  const idError = contentType ? null : contentTypeIdError(type.name ?? '');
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
  // A taxonomy saves through its own API: take the stored field (terms and mirrored choices) and keep other unsaved edits.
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
      return stored ? { ...rest, ...(stored.taxonomy ? { taxonomy: stored.taxonomy } : {}), options: stored.options, option_labels: stored.option_labels } : field;
    }) }));
  };
  return <form className="card content-type-editor" onSubmit={async event => {
    event.preventDefault();
    if (idError) { fail(idError, 'id'); return; }
    const badField = (type.fields ?? []).findIndex(field => fieldIdError(field.name));
    if (badField >= 0) { fail(fieldIdError(type.fields![badField].name)!, badField); return; }
    setBusy(true); setError(''); setErrorAt(null);
    try {
      const response = await fetch(`/api/sites/${siteId}/content-types${contentType ? `/${contentType.id}` : ''}`, {
        method: contentType ? 'PUT' : 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(type),
      });
      const result = await response.json();
      if (!response.ok) {
        // Show the error at the input it is about.
        const text = String(result.error ?? 'Could not save content type');
        const index = fieldIndexOfError(text, (type.fields ?? []).map(field => field.name));
        fail(text, !contentType && /content type id|already exists/i.test(text) ? 'id' : index >= 0 ? index : null);
        return;
      }
      if (!contentType) {
        announceSavedOnNextPage({ settings: true });
        window.location.href = `/app/sites/${siteId}/content-types/${result.content_type.id}`;
      } else { setSaved(result.content_type); setMessage('Content type saved.'); announceSaved({ settings: true }); }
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
      .taxonomy-editor { display:flex; flex-direction:column; gap:.6rem; min-width:0; padding:.75rem; border:1px dashed var(--color-border); border-radius:.5rem; }
      .taxonomy-editor h3 { margin:0; font-size:1rem; }
      .taxonomy-editor label { display:flex; flex-direction:column; gap:.4rem; min-width:0; }
      .taxonomy-editor > button, .taxonomy-editor__add > button, .taxonomy-editor__address > button { align-self:flex-start; min-height:44px; }
      .taxonomy-editor__terms { display:flex; flex-direction:column; gap:.4rem; margin:0; padding-inline-start:1.25rem; }
      .taxonomy-editor__row { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:.25rem .75rem; min-width:0; }
      .taxonomy-editor__actions { display:flex; flex-wrap:wrap; gap:.25rem; }
      .taxonomy-editor__actions button { min-height:44px; min-width:44px; }
      .taxonomy-editor__form, .taxonomy-editor__add, .taxonomy-editor__address { display:flex; flex-direction:column; gap:.5rem; padding-block:.5rem; }
    ` }} />
    <label>Singular name<input required placeholder="Article" value={type.label_singular ?? ''} onChange={e => {
      const label_singular = e.target.value;
      update({ label_singular, ...(!contentType && !idEdited ? { name: contentTypeIdFrom(label_singular) } : {}) });
    }} /></label>
    <label>Plural name<input required placeholder="Articles" value={type.label_plural ?? ''} onChange={e => {
      const label_plural = e.target.value;
      update({ label_plural, ...(!contentType && !routeEdited ? { route_template: suggestedRoute(label_plural) } : {}) });
    }} /></label>
    {!contentType && <div className="content-type-editor__field">
      <label htmlFor="content-type-id">Content type ID</label>
      <input id="content-type-id" required pattern={CONTENT_TYPE_ID_INPUT_PATTERN} title="Lowercase letters, digits, hyphens and underscores, starting with a letter" placeholder="article"
        value={type.name ?? ''} aria-invalid={errorAt === 'id' ? 'true' : undefined} aria-describedby={`content-type-id-help${errorAt === 'id' ? ' content-type-id-error' : ''}`}
        onChange={e => { setIdEdited(true); update({ name: e.target.value }); }} />
      {errorAt === 'id' && <p id="content-type-id-error" className="content-type-editor__error" role="alert">{error}</p>}
      <p id="content-type-id-help" className="muted text-sm">Made from the singular name. The API, MCP and templates use it, and it cannot be changed later.</p>
    </div>}
    <label>URL pattern<input placeholder="/articles/{slug}" value={type.route_template ?? ''} onChange={e => { setRouteEdited(true); update({ route_template: e.target.value }); }} /></label>
    <p className="muted text-sm">Use {'{slug}'} or a custom field such as {'{category}'}. Leave empty if these pages should have no public URL.</p>
    <h2>Sorting</h2>
    <label>Default sort field<select value={type.sort_field ?? 'sort_order'} onChange={e => update({ sort_field: e.target.value })}>
      <option value="sort_order">Manual page order</option><option value="title">Title</option><option value="date_published">Publication date</option><option value="date_updated">Last updated</option>
      {(type.fields ?? []).filter(field => ['text', 'number', 'date', 'datetime', 'select'].includes(field.type) && field.name).map(field => <option key={field.name} value={field.name}>{field.label || field.name}</option>)}
    </select></label>
    <label>Default sort direction<select value={type.sort_dir ?? 'asc'} onChange={e => update({ sort_dir: e.target.value as 'asc' | 'desc' })}><option value="asc">Ascending</option><option value="desc">Descending</option></select></label>
    <p className="muted text-sm">Listings and previous/next links use this order. Each listing can override it. Set a page’s order in its metadata; lower numbers come first in ascending lists.</p>
    <h2>Page templates</h2>
    <p className="muted text-sm">Templates control presentation. Several templates can share this content type’s fields.</p>
    <label><input type="checkbox" checked={Array.isArray(type.allowed_templates)} onChange={e => update({ allowed_templates: e.target.checked ? (type.template ? [type.template] : []) : null })} /> Limit the templates editors can choose</label>
    {Array.isArray(type.allowed_templates) && <fieldset><legend>Allowed templates</legend>
      {compatibleTemplates.map(template => <label key={template.id} style={{ display: 'flex', gap: 8, alignItems: 'center', minHeight: 44 }}><input type="checkbox" checked={type.allowed_templates?.includes(template.id) ?? false} onChange={e => update({ allowed_templates: e.target.checked ? [...(type.allowed_templates ?? []), template.id] : type.allowed_templates?.filter(id => id !== template.id), ...(!e.target.checked && type.template === template.id ? { template: '' } : {}) })} />{template.label}{template.status !== 'published' ? ' (draft)' : ''}</label>)}
      {!compatibleTemplates.length && <p>No compatible templates. Create a template first.</p>}
    </fieldset>}
    <label>Default template<select value={type.template ?? ''} onChange={e => update({ template: e.target.value })} aria-describedby="content-type-template-help"><option value="">Page body only</option>{allowedTemplates.map(template => <option key={template.id} value={template.id}>{template.label}</option>)}</select></label>
    <p id="content-type-template-help" className="muted text-sm">Page body only shows the page’s own blocks and none of the custom fields below. A template shows a field where it has a block for it.</p>
    <h2>Custom fields</h2><p className="muted text-sm">Every page already has a title, slug, block content, SEO settings and publication status.</p>
    {(type.fields ?? []).map((field, index) => <fieldset key={index} className="stack-sm" style={{ minWidth: 0, padding: 12 }}>
      <label>Label<input required value={field.label} onChange={e => editField(index, { label: e.target.value })} /></label>
      <div className="content-type-editor__field">
        <label htmlFor={`content-type-field-${index}-id`}>Field ID</label>
        <input id={`content-type-field-${index}-id`} required pattern={FIELD_ID_INPUT_PATTERN} title="Lowercase letters, digits and underscores, starting with a letter" value={field.name}
          aria-invalid={errorAt === index ? 'true' : undefined} aria-describedby={errorAt === index ? `content-type-field-${index}-error` : undefined}
          onChange={e => editField(index, { name: e.target.value })} />
        {errorAt === index && <p id={`content-type-field-${index}-error`} className="content-type-editor__error" role="alert">{error}</p>}
      </div>
      <label>Type<select value={field.type} onChange={e => editField(index, { type: e.target.value as FieldDefinition['type'] })}>
        {FIELD_TYPE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        {!FIELD_TYPE_OPTIONS.some(option => option.value === field.type) && <option value={field.type}>{field.type}</option>}
      </select></label>
      {['select', 'multiselect'].includes(field.type) && !field.taxonomy && <label>Choices, one per line<textarea value={(field.options ?? []).join('\n')} onChange={e => editField(index, { options: e.target.value.split('\n') })} /></label>}
      {['select', 'multiselect'].includes(field.type) && saved && (() => {
        // Categories are managed on the saved field: a new or changed field is saved first.
        const stored = saved.fields.find(candidate => candidate.name === field.name);
        if (!stored || stored.type !== field.type) return field.taxonomy ? null : <p className="muted text-sm">Save the content type to manage these choices as categories.</p>;
        return <TaxonomyEditor siteId={siteId} type={saved} field={stored} onChanged={() => { void refreshTaxonomy(field.name); }} />;
      })()}
      <label><input type="checkbox" checked={!!field.required} onChange={e => editField(index, { required: e.target.checked })} /> Required</label>
      <button type="button" className="btn btn--ghost btn--sm content-type-editor__remove" onClick={() => update({ fields: type.fields?.filter((_, i) => i !== index) })}>Remove field</button>
    </fieldset>)}
    <button type="button" className="btn btn--secondary" onClick={() => {
      const field: FieldDefinition = { name: '', label: '', type: 'text' };
      autoFieldIds.current.add(field);
      update({ fields: [...(type.fields ?? []), field] });
    }}>Add field</button>
    {saved && saved.fields.length > 0 && <FieldsOnPage siteId={siteId} saved={saved} templates={templates} unsaved={JSON.stringify(type.fields ?? []) !== JSON.stringify(saved.fields) || (type.template ?? '') !== (saved.template ?? '')}
      onTemplate={template => setTemplates(current => [...current.filter(item => item.id !== template.id), template])}
      onDefault={next => { setSaved(next); setType(current => ({ ...current, template: next.template, allowed_templates: next.allowed_templates })); }} />}
    <label>Schema.org type<input placeholder="Article" value={type.schema_type ?? ''} onChange={e => update({ schema_type: e.target.value })} /></label>
    {error && errorAt === null && <p ref={formError} tabIndex={-1} className="content-type-editor__error" role="alert">{error}</p>}
    <button type="submit" className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save content type'}</button>
    {message && <p role="status">{message}</p>}
    {contentType && contentType.id !== 'page' && <button type="button" className="btn btn--secondary" onClick={async () => {
      if (!window.confirm('Delete this content type? Pages must be moved or deleted first.')) return;
      const response = await fetch(`/api/sites/${siteId}/content-types/${contentType.id}`, { method: 'DELETE' });
      if (response.ok) window.location.href = `/app/sites/${siteId}/content-types`;
      else { const result = await response.json(); fail(result.error ?? 'Could not delete content type', null); }
    }}>Delete content type</button>}
  </form>;
}

/**
 * Which custom fields visitors see: a field shows on a page only where its
 * template has a block for it. Offers to add the missing ones to the default
 * template, or to create a template that shows them when there is none.
 */
function FieldsOnPage({ siteId, saved, templates, unsaved, onTemplate, onDefault }: {
  siteId: string; saved: ContentType; templates: PageTemplate[]; unsaved: boolean;
  onTemplate: (template: PageTemplate) => void; onDefault: (type: ContentType) => void;
}) {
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
    if (!response.ok) throw new Error(result.error ?? 'Could not save. Try again.');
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
        setMessage(`Added ${names(addable)} to “${template.label}”, just before the page’s own content. Pages that use it show them in previews now and on the live site after the next deploy.`);
      } else {
        // The page's own blocks come first: pages without a template start with their own H1 title.
        const created = await request(`/api/sites/${siteId}/templates`, 'POST', {
          name: `${saved.label_singular} page`, applies_to: `content_type:${saved.id}`, status: 'published',
          blocks: [{ id: 'body', type: 'template_content_slot', data: {} }, ...blocksShowingFields(addable)],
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
        setMessage(`Created the template “${created.label}”, which shows ${names(addable)} after the page’s own content, and made it the default. Open it to move them.`);
      }
    } catch (caught) { setError((caught as Error).message); } finally { setBusy(false); }
  }
  return <section className="content-type-editor__on-page" aria-labelledby="fields-on-page-title" data-fields-on-page>
    <h2 id="fields-on-page-title">Shown on the page</h2>
    {missing.length === 0 ? <p className="text-sm">The default template <a href={templateUrl(template!.id)}>{template!.label}</a> shows every custom field.</p> : <>
      <p className="text-sm">
        {template ? <>The default template <a href={templateUrl(template.id)}>{template.label}</a> does not show </> : <>With Page body only, pages show their own blocks and not </>}
        <strong>{names(missing)}</strong>. Their values are saved with each page, but visitors do not see them until a template has a block for them.
      </p>
      {addable.length > 0 && <button type="button" className="btn btn--secondary" disabled={busy || unsaved} onClick={show}>
        {busy ? 'Saving…' : template ? `Add ${names(addable)} to “${template.label}”` : `Create a template that shows ${names(addable)}`}
      </button>}
      {unsaved && <p className="muted text-sm">Save the content type first.</p>}
      {manual.length > 0 && <p className="muted text-sm">{names(manual)} {manual.length === 1 ? 'needs' : 'need'} a block of {manual.length === 1 ? 'its' : 'their'} own: {template ? <a href={templateUrl(template.id)}>open the template</a> : 'create a template'} and add one that shows it.</p>}
    </>}
    <p className="muted text-sm">A Page field list shows text, numbers, dates, links and choices; a Page featured image shows an image field. Pages that use another template show what that template has.</p>
    {message && <p role="status">{message}</p>}{error && <p role="alert">{error}</p>}
  </section>;
}
