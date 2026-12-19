// One site taxonomy (categories or tags), on the site's "Categories and tags"
// screen: rename it, change its archive address, see and unlink the content
// type fields that use it, add, rename, re-address, sort and delete its terms
// and edit their archive texts and their own page content
// (TermBlocksEditor), and delete the taxonomy once no field uses it. Every
// change saves at once through the taxonomy API, like the API and MCP tools.
import { lazy, Suspense, useEffect, useId, useState } from 'react';
import { categorySlug } from '@typeroll/shared';
import { announceSaved } from './saved-notice';
import {
  archiveAddress, countText, fieldLinkUrl, linkName, linkText, redirectText, taxonomiesUrl, taxonomyRequest, TaxonomyRequestError,
  type TaxonomyTermView, type TaxonomyView,
} from './taxonomy-ui';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';

// The block editor loads only when someone edits a term's page content.
const TermBlocksEditor = lazy(() => import('./TermBlocksEditor'));

interface InUsePage { page_id: string; title: string; working_copy?: boolean }

export default function TaxonomyEditor({ siteId, taxonomyId, readOnly = false, onChanged, onDeleted }: {
  siteId: string;
  taxonomyId: string;
  /** Viewers see the taxonomy without the buttons that change it. */
  readOnly?: boolean;
  /** After every saved change, with the taxonomy as stored. */
  onChanged?: (taxonomy: TaxonomyView) => void;
  onDeleted?: (taxonomyId: string) => void;
}) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const base = taxonomiesUrl(siteId, taxonomyId);
  const [summary, setSummary] = useState<TaxonomyView | null>(null);
  const [label, setLabel] = useState('');
  const [archivePath, setArchivePath] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [editingContent, setEditingContent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [error, setError] = useState('');
  const [inUse, setInUse] = useState<InUsePage[] | null>(null);
  // Where the result of the last action shows: next to what it was about (a
  // term's id, 'fields' or 'add'), else at the end. A long list would put it
  // out of sight.
  const [at, setAt] = useState<string>('end');
  const show = (taxonomy: TaxonomyView) => { setSummary(taxonomy); setLabel(taxonomy.label); setArchivePath(taxonomy.archive_path); };
  useEffect(() => {
    setSummary(null); setError(''); setMessage(''); setEditing(null); setEditingContent(null); setInUse(null);
    taxonomyRequest<{ taxonomy: TaxonomyView }>(base, 'GET').then(result => show(result.taxonomy)).catch(caught => setError((caught as Error).message));
  }, [base]);
  async function act(run: () => Promise<any>, done: (result: any) => string, place = 'end') {
    setBusy(true); setError(''); setMessage(''); setInUse(null); setAt(place);
    try {
      const result = await run();
      if (result.taxonomy) { show(result.taxonomy); onChanged?.(result.taxonomy); }
      setMessage(done(result));
      announceSaved({ settings: true });
    } catch (caught) {
      setError((caught as Error).message);
      const pages = caught instanceof TaxonomyRequestError ? caught.details?.pages : undefined;
      if (Array.isArray(pages)) setInUse(pages as InUsePage[]);
    } finally { setBusy(false); }
  }
  if (!summary) return <p className="muted text-sm">{error || 'Loading…'}</p>;
  const terms = summary.terms;
  const fields = summary.fields;
  const tags = fields.length > 0 && fields.every(link => link.multiple);
  const noun = tags ? 'tag' : 'category';
  const move = (index: number, by: number) => {
    const order = terms.map(term => term.id);
    const [moved] = order.splice(index, 1);
    order.splice(index + by, 0, moved!);
    return act(() => taxonomyRequest(`${base}/order`, 'PUT', { term_ids: order }), () => `Moved “${terms[index]!.label}”.`, order[index + by]);
  };
  const termUrl = (term: TaxonomyTermView) => `${base}/terms/${encodeURIComponent(term.id)}`;
  // A term's result moves to the end once the term is gone (deleted).
  const place = at !== 'end' && at !== 'fields' && at !== 'add' && !terms.some(term => term.id === at) ? 'end' : at;
  const feedback = (here: string) => place === here && (message || error || inUse) ? <div className="taxonomy-editor__feedback">
    {message && <p role="status">{message}</p>}
    {error && <p className="content-type-editor__error" role="alert">{error}</p>}
    {inUse && <ul className="text-sm" aria-label={`Pages that use the ${noun}`}>{inUse.map(page => <li key={page.page_id}>{page.title || page.page_id}{page.working_copy ? ' (unsaved changes)' : ''}</li>)}</ul>}
  </div> : null;
  return <div className="taxonomy-editor" role="group" aria-labelledby={`${id}-title`}>
    <h3 id={`${id}-title`}>{summary.label} <span className="muted text-sm">({countText(terms.length, 'term', 'terms')})</span></h3>
    <p className="muted text-sm">Pages keep a {noun} by its id, so renaming one or changing its address changes no page. Changes here are saved at once and reach the live site with the next publication.</p>

    <section aria-labelledby={`${id}-fields`} className="taxonomy-editor__choices">
      <h3 id={`${id}-fields`}>Used by</h3>
      {fields.length === 0 ? <p className="muted text-sm">No field uses this taxonomy yet. Link a choice field to it in a content type, under Custom fields.</p>
        : <ul className="taxonomy-editor__fields">{fields.map(link => <li key={linkText(link)} className="taxonomy-editor__row">
          <span><a href={`/app/sites/${encodeURIComponent(siteId)}/content-types/${encodeURIComponent(link.content_type)}`}>{linkName(link)}</a> <span className="muted text-sm"><code>{linkText(link)}</code> · {link.multiple ? 'several per page' : 'one per page'}</span></span>
          {!readOnly && <span className="taxonomy-editor__actions"><button type="button" className="btn btn--ghost btn--sm" disabled={busy} aria-label={`Unlink ${linkName(link)}`} onClick={async () => {
            if (await confirmInPage(dangerConfirmation(`Unlink ${linkName(link)}?`, `It becomes a plain choice field with these terms as its choices, and every page keeps its value. Archive pages, ${noun} links and menu items made through this field stop at the next publication.`, 'Unlink field')))
              act(() => taxonomyRequest(fieldLinkUrl(siteId, taxonomyId, link.content_type, link.field), 'DELETE'), () => `Unlinked ${linkName(link)}.`, 'fields');
          }}>Unlink</button></span>}
        </li>)}</ul>}
      {feedback('fields')}
    </section>

    <ol className="taxonomy-editor__terms" aria-label={`${summary.label} terms`}>
      {terms.map((term, index) => <li key={term.id} className="taxonomy-editor__term">
        <div className="taxonomy-editor__row">
          <span><strong>{term.label}</strong> <span className="muted text-sm">{archiveAddress(summary.archive_path, term.slug)} · {countText(term.usage, 'page', 'pages')}</span></span>
          {!readOnly && <span className="taxonomy-editor__actions">
            <button type="button" className="btn btn--ghost btn--sm" aria-expanded={editing === term.id} onClick={() => setEditing(editing === term.id ? null : term.id)} aria-label={`Edit ${term.label}`}>Edit</button>
            <button type="button" className="btn btn--ghost btn--sm" aria-expanded={editingContent === term.id} onClick={() => setEditingContent(editingContent === term.id ? null : term.id)} aria-label={`Edit the page content of ${term.label}`}>Page content{blockCount(term) ? ` (${blockCount(term)})` : ''}</button>
            <button type="button" className="btn btn--ghost btn--sm" disabled={busy || index === 0} onClick={() => move(index, -1)} aria-label={`Move ${term.label} up`}>↑</button>
            <button type="button" className="btn btn--ghost btn--sm" disabled={busy || index === terms.length - 1} onClick={() => move(index, 1)} aria-label={`Move ${term.label} down`}>↓</button>
            <button type="button" className="btn btn--ghost btn--sm content-type-editor__remove" disabled={busy} aria-describedby={term.usage ? `${id}-${index}-used` : undefined}
              onClick={async () => { if (await confirmInPage(dangerConfirmation(`Delete the ${noun} “${term.label}”?`, 'Its archive page stops at the next publication.', `Delete ${noun}`))) act(() => taxonomyRequest(termUrl(term), 'DELETE'), result => `Deleted “${term.label}”. ${redirectText(result.redirects)}`.trim(), term.id); }}>Delete</button>
          </span>}
          {term.usage > 0 && !readOnly && <span id={`${id}-${index}-used`} className="muted text-sm">Used by {countText(term.usage, 'page', 'pages')}. It can be deleted once no page has it.</span>}
        </div>
        {editing === term.id && <TermForm term={term} archivePath={summary.archive_path} noun={noun} busy={busy}
          onSave={patch => act(() => taxonomyRequest(termUrl(term), 'PATCH', patch), result => { setEditing(null); return `Saved “${result.term.label}”. ${redirectText(result.redirects)}`.trim(); }, term.id)}
          onCancel={() => setEditing(null)} />}
        {editingContent === term.id && <Suspense fallback={<p className="muted text-sm">Loading the block editor…</p>}>
          <TermBlocksEditor siteId={siteId} termLabel={term.label} busy={busy}
            initial={{ blocks_before: term.blocks_before ?? [], blocks_after: term.blocks_after ?? [] }}
            previewHref={`/api/sites/${encodeURIComponent(siteId)}/preview/browse${archiveAddress(summary.archive_path, encodeURIComponent(term.slug))}`}
            onSave={blocks => act(() => taxonomyRequest(termUrl(term), 'PATCH', blocks), result => { setEditingContent(null); return `Saved the page content of “${result.term.label}”.`; }, term.id)}
            onCancel={() => setEditingContent(null)} />
        </Suspense>}
        {feedback(term.id)}
      </li>)}
    </ol>
    {terms.length === 0 && <p className="muted text-sm">No terms yet.</p>}

    {!readOnly && <>
      <form className="taxonomy-editor__add" onSubmit={event => { event.preventDefault(); const value = newLabel.trim(); if (!value) return; act(() => taxonomyRequest(`${base}/terms`, 'POST', { label: value }), result => { setNewLabel(''); return `Added “${result.term.label}” at ${archiveAddress(summary.archive_path, result.term.slug)}.`; }, 'add'); }}>
        <label>New {noun}<input value={newLabel} maxLength={120} onChange={event => setNewLabel(event.target.value)} /></label>
        <button type="submit" className="btn btn--secondary btn--sm" disabled={busy || !newLabel.trim()}>Add</button>
      </form>
      {feedback('add')}
      <form className="taxonomy-editor__address" onSubmit={event => { event.preventDefault(); const value = label.trim(); if (!value || value === summary.label) return; act(() => taxonomyRequest(base, 'PATCH', { label: value }), () => `Renamed to “${value}”.`); }}>
        <label>Name<input required value={label} maxLength={120} onChange={event => setLabel(event.target.value)} /></label>
        <button type="submit" className="btn btn--secondary btn--sm" disabled={busy || !label.trim() || label.trim() === summary.label}>Save name</button>
      </form>
      <form className="taxonomy-editor__address" onSubmit={event => { event.preventDefault(); const value = archivePath.trim(); if (!value || value === summary.archive_path) return; act(() => taxonomyRequest(base, 'PATCH', { archive_path: value }), result => `Saved the archive address. ${redirectText(result.redirects)}`.trim()); }}>
        <label>Archive address<input value={archivePath} onChange={event => setArchivePath(event.target.value)} aria-describedby={`${id}-address-help`} /></label>
        <p id={`${id}-address-help`} className="muted text-sm">End with {'{term}'}, for example /topics/{'{term}'}/. Each {noun}’s page is shown by the list whose “Category pages for field” setting names a linked field. A new address redirects the old ones.</p>
        <button type="submit" className="btn btn--secondary btn--sm" disabled={busy || !archivePath.trim() || archivePath.trim() === summary.archive_path}>Save address</button>
      </form>
      <button type="button" className="btn btn--ghost btn--sm content-type-editor__remove" disabled={busy || fields.length > 0} aria-describedby={fields.length ? `${id}-delete-help` : undefined} onClick={async () => {
        if (!await confirmInPage(dangerConfirmation(`Delete “${summary.label}”?`, `Its ${countText(terms.length, 'term', 'terms')} ${terms.length === 1 ? 'is' : 'are'} deleted too.`, `Delete “${summary.label}”`))) return;
        setBusy(true); setError(''); setMessage(''); setInUse(null); setAt('end');
        try {
          await taxonomyRequest(base, 'DELETE');
          announceSaved({ settings: true });
          onDeleted?.(taxonomyId);
        } catch (caught) { setError((caught as Error).message); } finally { setBusy(false); }
      }}>Delete taxonomy</button>
      {fields.length > 0 && <p id={`${id}-delete-help`} className="muted text-sm">Unlink every field first to delete it.</p>}
    </>}
    {feedback('end')}
  </div>;
}

const blockCount = (term: TaxonomyTermView) => (term.blocks_before?.length ?? 0) + (term.blocks_after?.length ?? 0);

function TermForm({ term, archivePath, noun, busy, onSave, onCancel }: { term: TaxonomyTermView; archivePath: string; noun: string; busy: boolean; onSave: (patch: Record<string, string>) => void; onCancel: () => void }) {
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
    <p id={`${id}-slug`} className="muted text-sm">{archiveAddress(archivePath, draft.slug || '…')}{draft.slug !== term.slug ? ` — the old address ${archiveAddress(archivePath, term.slug)} will redirect here.` : ''}</p>
    <label>Heading of the archive page (optional)<input value={draft.heading} maxLength={200} placeholder={draft.label} onChange={event => set('heading', event.target.value)} /></label>
    <label>Intro (optional)<textarea value={draft.intro} maxLength={4000} rows={3} onChange={event => set('intro', event.target.value)} /></label>
    <label>SEO title (optional)<input value={draft.seo_title} maxLength={200} onChange={event => set('seo_title', event.target.value)} /></label>
    <label>SEO description (optional)<textarea value={draft.seo_description} maxLength={500} rows={2} placeholder="The intro’s first paragraph" onChange={event => set('seo_description', event.target.value)} /></label>
    <div className="row" style={{ gap: 8 }}>
      <button type="submit" className="btn btn--sm" disabled={busy}>{busy ? 'Saving…' : `Save ${noun}`}</button>
      <button type="button" className="btn btn--ghost btn--sm" onClick={onCancel}>Cancel</button>
    </div>
  </form>;
}
