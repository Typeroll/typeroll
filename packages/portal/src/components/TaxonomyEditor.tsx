// The categories or tags of a choice field, in the content type editor:
// convert the field (explicitly, with a preview), then add, rename,
// re-address, sort and delete terms and edit their archive texts and their
// own page content (TermBlocksEditor). Every change saves at once through
// the taxonomy API, like the API and MCP tools.
import { lazy, Suspense, useEffect, useId, useState } from 'react';
import { categorySlug, suggestedArchivePath, type Block, type ContentType, type FieldDefinition } from '@typeroll/shared';
import { announceSaved } from './saved-notice';

// The block editor loads only when someone edits a category's page content.
const TermBlocksEditor = lazy(() => import('./TermBlocksEditor'));

interface Term { id: string; label: string; slug: string; heading?: string; intro?: string; seo_title?: string; seo_description?: string; blocks_before?: Block[]; blocks_after?: Block[]; usage: number }
interface Summary { content_type: string; field: string; archive_path: string; terms: Term[] }
interface Redirect { from_path: string; to_path: string; action: string; reason?: string }

async function call(url: string, method: string, body?: unknown): Promise<any> {
  const response = await fetch(url, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(result.error ?? 'Could not save. Try again.'), { details: result.details });
  return result;
}

const redirectText = (redirects: Redirect[] | undefined) => {
  const made = (redirects ?? []).filter(redirect => redirect.action === 'created' || redirect.action === 'updated');
  const kept = (redirects ?? []).filter(redirect => redirect.action === 'kept' || redirect.action === 'skipped');
  return [made.length ? `Redirected ${made.filter(redirect => !redirect.from_path.endsWith('*')).map(redirect => `${redirect.from_path} → ${redirect.to_path}`).join(', ')}.` : '',
    kept.length ? `No redirect from ${kept.map(redirect => `${redirect.from_path} (${redirect.reason ?? ''})`).join(', ')}.` : ''].filter(Boolean).join(' ');
};

/** Converts a choice field to a taxonomy, or manages the taxonomy it holds. Saved fields only. */
export default function TaxonomyEditor({ siteId, type, field, onChanged }: { siteId: string; type: ContentType; field: FieldDefinition; onChanged: () => void }) {
  const base = `/api/sites/${siteId}/content-types/${encodeURIComponent(type.id)}/taxonomies/${encodeURIComponent(field.name)}`;
  return field.taxonomy ? <TermsEditor siteId={siteId} base={base} field={field} onChanged={onChanged} /> : <Convert base={base} type={type} field={field} onChanged={onChanged} />;
}

function Convert({ base, type, field, onChanged }: { base: string; type: ContentType; field: FieldDefinition; onChanged: () => void }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [open, setOpen] = useState(false);
  const [archivePath, setArchivePath] = useState(() => suggestedArchivePath(type, field.name));
  const [plan, setPlan] = useState<{ taxonomy: Summary; unmatched_values: Array<{ value: string; pages: number }> } | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function run(dry_run: boolean) {
    setBusy(true); setError('');
    try {
      const result = await call(base, 'PUT', { archive_path: archivePath, dry_run });
      if (dry_run) setPlan(result); else { announceSaved({ settings: true }); onChanged(); }
    } catch (caught) { setError((caught as Error).message); } finally { setBusy(false); }
  }
  if (!open) return <div className="taxonomy-editor">
    <button type="button" className="btn btn--secondary btn--sm" onClick={() => setOpen(true)}>Manage these choices as categories…</button>
    <p className="muted text-sm">Each category then gets an archive page, a name, address, heading and intro you keep here, links from articles, and a menu item that lists them all.</p>
  </div>;
  return <div className="taxonomy-editor" role="group" aria-labelledby={`${id}-title`}>
    <h3 id={`${id}-title`}>Manage “{field.label}” as categories</h3>
    <p className="text-sm">Every choice becomes a category that keeps its stored value as its id, so no page changes. Nothing is converted until you confirm.</p>
    <label>Archive address of a category<input value={archivePath} onChange={event => { setArchivePath(event.target.value); setPlan(null); }} aria-describedby={`${id}-path-help`} /></label>
    <p id={`${id}-path-help`} className="muted text-sm">End with {'{term}'}, for example /news/{'{term}'}/. The list of {type.label_plural.toLowerCase()} whose “Category pages for field” setting names this field shows each category there.</p>
    {!plan ? <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => run(true)}>{busy ? 'Checking…' : 'Preview the categories'}</button> : <>
      <p className="text-sm"><strong>{plan.taxonomy.terms.length}</strong> {plan.taxonomy.terms.length === 1 ? 'category' : 'categories'}:</p>
      <ul className="text-sm">{plan.taxonomy.terms.map(term => <li key={term.id}>{term.label} <span className="muted">{archivePath.replace('{term}', term.slug)} · {term.usage} {term.usage === 1 ? 'page' : 'pages'}</span></li>)}</ul>
      {plan.unmatched_values.length > 0 && <p className="text-sm" role="note">Pages also have values that are no choice: {plan.unmatched_values.map(entry => `“${entry.value}” (${entry.pages})`).join(', ')}. They get no category; give those pages a category after converting.</p>}
      <button type="button" className="btn btn--sm" disabled={busy} onClick={() => run(false)}>{busy ? 'Converting…' : 'Convert to categories'}</button>
    </>}
    <button type="button" className="btn btn--ghost btn--sm" onClick={() => { setOpen(false); setPlan(null); }}>Cancel</button>
    {error && <p className="content-type-editor__error" role="alert">{error}</p>}
  </div>;
}

function TermsEditor({ siteId, base, field, onChanged }: { siteId: string; base: string; field: FieldDefinition; onChanged: () => void }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [summary, setSummary] = useState<Summary | null>(null);
  const [archivePath, setArchivePath] = useState(field.taxonomy?.archive_path ?? '');
  const [newLabel, setNewLabel] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [editingContent, setEditingContent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [error, setError] = useState('');
  const [inUse, setInUse] = useState<{ term: string; pages: Array<{ page_id: string; title: string; working_copy?: boolean }> } | null>(null);
  useEffect(() => { call(base, 'GET').then(result => setSummary(result.taxonomy)).catch(caught => setError((caught as Error).message)); }, [base]);
  async function act(run: () => Promise<any>, done: (result: any) => string) {
    setBusy(true); setError(''); setMessage(''); setInUse(null);
    try {
      const result = await run();
      if (result.taxonomy) setSummary(result.taxonomy);
      setMessage(done(result));
      announceSaved({ settings: true });
      onChanged();
    } catch (caught) {
      const details = (caught as { details?: { pages?: Array<{ page_id: string; title: string }> } }).details;
      setError((caught as Error).message);
      if (details?.pages) setInUse({ term: '', pages: details.pages });
    } finally { setBusy(false); }
  }
  if (!summary) return <p className="muted text-sm">{error || 'Loading categories…'}</p>;
  const terms = summary.terms;
  const move = (index: number, by: number) => {
    const order = terms.map(term => term.id);
    const [moved] = order.splice(index, 1);
    order.splice(index + by, 0, moved!);
    return act(() => call(`${base}/order`, 'PUT', { term_ids: order }), () => `Moved “${terms[index]!.label}”.`);
  };
  return <div className="taxonomy-editor" role="group" aria-labelledby={`${id}-title`}>
    <h3 id={`${id}-title`}>{field.type === 'multiselect' ? 'Tags' : 'Categories'} ({terms.length})</h3>
    <p className="muted text-sm">Pages keep a category by its id, so renaming one or changing its address changes no page. Changes here are saved at once and reach the live site with the next publication.</p>
    <ol className="taxonomy-editor__terms" aria-label={`${field.label} terms`}>
      {terms.map((term, index) => <li key={term.id} className="taxonomy-editor__term">
        <div className="taxonomy-editor__row">
          <span><strong>{term.label}</strong> <span className="muted text-sm">{summary.archive_path.replace('{term}', term.slug)} · {term.usage} {term.usage === 1 ? 'page' : 'pages'}</span></span>
          <span className="taxonomy-editor__actions">
            <button type="button" className="btn btn--ghost btn--sm" aria-expanded={editing === term.id} onClick={() => setEditing(editing === term.id ? null : term.id)} aria-label={`Edit ${term.label}`}>Edit</button>
            <button type="button" className="btn btn--ghost btn--sm" aria-expanded={editingContent === term.id} onClick={() => setEditingContent(editingContent === term.id ? null : term.id)} aria-label={`Edit the page content of ${term.label}`}>Page content{blockCount(term) ? ` (${blockCount(term)})` : ''}</button>
            <button type="button" className="btn btn--ghost btn--sm" disabled={busy || index === 0} onClick={() => move(index, -1)} aria-label={`Move ${term.label} up`}>↑</button>
            <button type="button" className="btn btn--ghost btn--sm" disabled={busy || index === terms.length - 1} onClick={() => move(index, 1)} aria-label={`Move ${term.label} down`}>↓</button>
            <button type="button" className="btn btn--ghost btn--sm content-type-editor__remove" disabled={busy} aria-describedby={term.usage ? `${id}-${index}-used` : undefined}
              onClick={() => { if (window.confirm(`Delete the category “${term.label}”?`)) act(() => call(`${base}/terms/${encodeURIComponent(term.id)}`, 'DELETE'), () => `Deleted “${term.label}”.`); }}>Delete</button>
          </span>
          {term.usage > 0 && <span id={`${id}-${index}-used`} className="muted text-sm">Used by {term.usage} {term.usage === 1 ? 'page' : 'pages'}: it can be deleted once they have another category.</span>}
        </div>
        {editing === term.id && <TermForm term={term} archivePath={summary.archive_path} busy={busy}
          onSave={patch => act(() => call(`${base}/terms/${encodeURIComponent(term.id)}`, 'PATCH', patch), result => { setEditing(null); return `Saved “${result.term.label}”. ${redirectText(result.redirects)}`.trim(); })}
          onCancel={() => setEditing(null)} />}
        {editingContent === term.id && <Suspense fallback={<p className="muted text-sm">Loading the block editor…</p>}>
          <TermBlocksEditor siteId={siteId} termLabel={term.label} busy={busy}
            initial={{ blocks_before: term.blocks_before ?? [], blocks_after: term.blocks_after ?? [] }}
            previewHref={`/api/sites/${encodeURIComponent(siteId)}/preview/browse${summary.archive_path.replace('{term}', encodeURIComponent(term.slug))}`}
            onSave={blocks => act(() => call(`${base}/terms/${encodeURIComponent(term.id)}`, 'PATCH', blocks), result => { setEditingContent(null); return `Saved the page content of “${result.term.label}”.`; })}
            onCancel={() => setEditingContent(null)} />
        </Suspense>}
      </li>)}
    </ol>
    {inUse && <ul className="text-sm" aria-label="Pages that use the category">{inUse.pages.map(page => <li key={page.page_id}>{page.title || page.page_id}{page.working_copy ? ' (unsaved changes)' : ''}</li>)}</ul>}
    <form className="taxonomy-editor__add" onSubmit={event => { event.preventDefault(); const label = newLabel.trim(); if (!label) return; act(() => call(`${base}/terms`, 'POST', { label }), result => { setNewLabel(''); return `Added “${result.term.label}” at ${summary.archive_path.replace('{term}', result.term.slug)}.`; }); }}>
      <label>New {field.type === 'multiselect' ? 'tag' : 'category'}<input value={newLabel} maxLength={120} onChange={event => setNewLabel(event.target.value)} /></label>
      <button type="submit" className="btn btn--secondary btn--sm" disabled={busy || !newLabel.trim()}>Add</button>
    </form>
    <div className="taxonomy-editor__address">
      <label>Archive address<input value={archivePath} onChange={event => setArchivePath(event.target.value)} aria-describedby={`${id}-address-help`} /></label>
      <p id={`${id}-address-help`} className="muted text-sm">End with {'{term}'}. Each category’s page is shown by the list whose “Category pages for field” setting names this field. A new address redirects the old ones.</p>
      <button type="button" className="btn btn--secondary btn--sm" disabled={busy || archivePath.trim() === summary.archive_path}
        onClick={() => act(() => call(base, 'PUT', { archive_path: archivePath.trim() }), result => `Saved the archive address. ${redirectText(result.redirects)}`.trim())}>Save address</button>
    </div>
    <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => {
      if (window.confirm('Stop managing these as categories? The choices and every page’s value stay; archive pages, category links and category menu items stop at the next publication.'))
        act(() => call(base, 'DELETE'), () => 'The field is a plain choice field again.');
    }}>Stop managing as categories</button>
    {message && <p role="status">{message}</p>}
    {error && <p className="content-type-editor__error" role="alert">{error}</p>}
  </div>;
}

const blockCount = (term: Term) => (term.blocks_before?.length ?? 0) + (term.blocks_after?.length ?? 0);

function TermForm({ term, archivePath, busy, onSave, onCancel }: { term: Term; archivePath: string; busy: boolean; onSave: (patch: Record<string, string>) => void; onCancel: () => void }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [draft, setDraft] = useState({ label: term.label, slug: term.slug, heading: term.heading ?? '', intro: term.intro ?? '', seo_title: term.seo_title ?? '', seo_description: term.seo_description ?? '' });
  // The address follows a rename while it was the name's own slug and nobody edited it.
  const [slugFollows, setSlugFollows] = useState(term.slug === categorySlug(term.label));
  const set = (key: keyof typeof draft, value: string) => setDraft(current => ({ ...current, [key]: value, ...(key === 'label' && slugFollows ? { slug: categorySlug(value) } : {}) }));
  return <form className="taxonomy-editor__form" aria-label={`Edit ${term.label}`} onSubmit={event => {
    event.preventDefault();
    const patch: Record<string, string> = {};
    for (const key of Object.keys(draft) as Array<keyof typeof draft>) if (draft[key] !== ((term as unknown as Record<string, string>)[key] ?? '')) patch[key] = draft[key];
    if (Object.keys(patch).length) onSave(patch); else onCancel();
  }}>
    <label>Name<input required value={draft.label} maxLength={120} onChange={event => set('label', event.target.value)} /></label>
    <label>Address<input required value={draft.slug} maxLength={80} aria-describedby={`${id}-slug`} onChange={event => { setSlugFollows(false); set('slug', event.target.value); }} /></label>
    <p id={`${id}-slug`} className="muted text-sm">{archivePath.replace('{term}', draft.slug || '…')}{draft.slug !== term.slug ? ` — the old address ${archivePath.replace('{term}', term.slug)} will redirect here.` : ''}</p>
    <label>Heading of the archive page (optional)<input value={draft.heading} maxLength={200} placeholder={draft.label} onChange={event => set('heading', event.target.value)} /></label>
    <label>Intro (optional)<textarea value={draft.intro} maxLength={4000} rows={3} onChange={event => set('intro', event.target.value)} /></label>
    <label>SEO title (optional)<input value={draft.seo_title} maxLength={200} onChange={event => set('seo_title', event.target.value)} /></label>
    <label>SEO description (optional)<textarea value={draft.seo_description} maxLength={500} rows={2} placeholder="The intro’s first paragraph" onChange={event => set('seo_description', event.target.value)} /></label>
    <div className="row" style={{ gap: 8 }}>
      <button type="submit" className="btn btn--sm" disabled={busy}>{busy ? 'Saving…' : 'Save category'}</button>
      <button type="button" className="btn btn--ghost btn--sm" onClick={onCancel}>Cancel</button>
    </div>
  </form>;
}
