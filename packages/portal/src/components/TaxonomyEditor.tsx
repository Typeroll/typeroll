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
  archiveAddress, fieldLinkUrl, linkName, linkText, redirectText as redirectTextIn, taxonomiesUrl, taxonomyRequest as requestTaxonomy, TaxonomyRequestError,
  type TaxonomyRedirectView,
  type TaxonomyTermView, type TaxonomyView,
} from './taxonomy-ui';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';
import { useContentT } from './content-i18n';
import type { BlockLabelTable } from '../i18n/block-labels';

// The block editor loads only when someone edits a term's page content.
const TermBlocksEditor = lazy(() => import('./TermBlocksEditor'));

interface InUsePage { page_id: string; title: string; working_copy?: boolean }

export default function TaxonomyEditor({ siteId, taxonomyId, readOnly = false, categorySetting, onChanged, onDeleted, blockLabels }: {
  siteId: string;
  /** The built-in block types' words in the person's interface language, for a category's own blocks; English without it. */
  blockLabels?: BlockLabelTable | null;
  taxonomyId: string;
  /** Viewers see the taxonomy without the buttons that change it. */
  readOnly?: boolean;
  /** What the list blocks' “Category pages for field” setting is called in the block editor. */
  categorySetting?: string;
  /** After every saved change, with the taxonomy as stored. */
  onChanged?: (taxonomy: TaxonomyView) => void;
  onDeleted?: (taxonomyId: string) => void;
}) {
  const t = useContentT();
  // Every request of this editor, with the fallback error texts in the person's language.
  const taxonomyRequest: typeof requestTaxonomy = (url, method, body) => requestTaxonomy(url, method, body, t);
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
  if (!summary) return <p className="muted text-sm">{error || t('content.common.loading')}</p>;
  const redirectText = (redirects: TaxonomyRedirectView[] | undefined) => redirectTextIn(redirects, t);
  const terms = summary.terms;
  const fields = summary.fields;
  const tags = fields.length > 0 && fields.every(link => link.multiple);
  const termsText = (count: number) => t('content.taxonomies.terms', { count });
  const pagesText = (count: number) => t('content.taxonomies.pages', { count });
  const move = (index: number, by: number) => {
    const order = terms.map(term => term.id);
    const [moved] = order.splice(index, 1);
    order.splice(index + by, 0, moved!);
    return act(() => taxonomyRequest(`${base}/order`, 'PUT', { term_ids: order }), () => t('content.taxonomies.editor.moved', { label: terms[index]!.label }), order[index + by]);
  };
  const termUrl = (term: TaxonomyTermView) => `${base}/terms/${encodeURIComponent(term.id)}`;
  // A term's result moves to the end once the term is gone (deleted).
  const place = at !== 'end' && at !== 'fields' && at !== 'add' && !terms.some(term => term.id === at) ? 'end' : at;
  const feedback = (here: string) => place === here && (message || error || inUse) ? <div className="taxonomy-editor__feedback">
    {message && <p role="status">{message}</p>}
    {error && <p className="content-type-editor__error" role="alert">{error}</p>}
    {inUse && <ul className="text-sm" aria-label={t(tags ? 'content.taxonomies.editor.in_use_aria.tag' : 'content.taxonomies.editor.in_use_aria.category')}>{inUse.map(page => <li key={page.page_id}>{page.title || page.page_id}{page.working_copy ? ` ${t('content.taxonomies.editor.in_use_unsaved')}` : ''}</li>)}</ul>}
  </div> : null;
  return <div className="taxonomy-editor" role="group" aria-labelledby={`${id}-title`}>
    <h3 id={`${id}-title`}>{summary.label} <span className="muted text-sm">({termsText(terms.length)})</span></h3>
    <p className="muted text-sm">{t(tags ? 'content.taxonomies.editor.intro.tag' : 'content.taxonomies.editor.intro.category')}</p>

    <section aria-labelledby={`${id}-fields`} className="taxonomy-editor__choices">
      <h3 id={`${id}-fields`}>{t('content.taxonomies.editor.used_by')}</h3>
      {fields.length === 0 ? <p className="muted text-sm">{t('content.taxonomies.editor.no_fields')}</p>
        : <ul className="taxonomy-editor__fields">{fields.map(link => <li key={linkText(link)} className="taxonomy-editor__row">
          <span><a href={`/app/sites/${encodeURIComponent(siteId)}/content-types/${encodeURIComponent(link.content_type)}`}>{linkName(link)}</a> <span className="muted text-sm"><code>{linkText(link)}</code> · {link.multiple ? t('content.taxonomies.editor.several_per_page') : t('content.taxonomies.editor.one_per_page')}</span></span>
          {!readOnly && <span className="taxonomy-editor__actions"><button type="button" className="btn btn--ghost btn--sm" disabled={busy} aria-label={t('content.taxonomies.editor.unlink.aria', { field: linkName(link) })} onClick={async () => {
            if (await confirmInPage(dangerConfirmation(t('content.taxonomies.editor.unlink.title', { field: linkName(link) }), t(tags ? 'content.taxonomies.editor.unlink.body.tag' : 'content.taxonomies.editor.unlink.body.category'), t('content.taxonomies.editor.unlink.confirm'))))
              act(() => taxonomyRequest(fieldLinkUrl(siteId, taxonomyId, link.content_type, link.field), 'DELETE'), () => t('content.taxonomies.editor.unlink.done', { field: linkName(link) }), 'fields');
          }}>{t('content.taxonomies.editor.unlink.button')}</button></span>}
        </li>)}</ul>}
      {feedback('fields')}
    </section>

    <ol className="taxonomy-editor__terms" aria-label={t('content.taxonomies.editor.terms_aria', { taxonomy: summary.label })}>
      {terms.map((term, index) => <li key={term.id} className="taxonomy-editor__term">
        <div className="taxonomy-editor__row">
          <span><strong>{term.label}</strong> <span className="muted text-sm">{archiveAddress(summary.archive_path, term.slug)} · {pagesText(term.usage)}</span></span>
          {!readOnly && <span className="taxonomy-editor__actions">
            <button type="button" className="btn btn--ghost btn--sm" aria-expanded={editing === term.id} onClick={() => setEditing(editing === term.id ? null : term.id)} aria-label={t('content.taxonomies.editor.edit_aria', { label: term.label })}>{t('content.common.edit')}</button>
            <button type="button" className="btn btn--ghost btn--sm" aria-expanded={editingContent === term.id} onClick={() => setEditingContent(editingContent === term.id ? null : term.id)} aria-label={t('content.taxonomies.editor.page_content_aria', { label: term.label })}>{t('content.taxonomies.editor.page_content')}{blockCount(term) ? ` (${blockCount(term)})` : ''}</button>
            <button type="button" className="btn btn--ghost btn--sm" disabled={busy || index === 0} onClick={() => move(index, -1)} aria-label={t('content.taxonomies.editor.up_aria', { label: term.label })}>↑</button>
            <button type="button" className="btn btn--ghost btn--sm" disabled={busy || index === terms.length - 1} onClick={() => move(index, 1)} aria-label={t('content.taxonomies.editor.down_aria', { label: term.label })}>↓</button>
            <button type="button" className="btn btn--ghost btn--sm content-type-editor__remove" disabled={busy} aria-describedby={term.usage ? `${id}-${index}-used` : undefined}
              onClick={async () => { if (await confirmInPage(dangerConfirmation(t(tags ? 'content.taxonomies.editor.delete_term.title.tag' : 'content.taxonomies.editor.delete_term.title.category', { label: term.label }), t('content.taxonomies.editor.delete_term.body'), t(tags ? 'content.taxonomies.editor.delete_term.confirm.tag' : 'content.taxonomies.editor.delete_term.confirm.category')))) act(() => taxonomyRequest(termUrl(term), 'DELETE'), result => `${t('content.taxonomies.editor.deleted_term', { label: term.label })} ${redirectText(result.redirects)}`.trim(), term.id); }}>{t('content.common.delete')}</button>
          </span>}
          {term.usage > 0 && !readOnly && <span id={`${id}-${index}-used`} className="muted text-sm">{t('content.taxonomies.editor.term_used', { pages: pagesText(term.usage) })}</span>}
        </div>
        {editing === term.id && <TermForm term={term} archivePath={summary.archive_path} tags={tags} busy={busy}
          onSave={patch => act(() => taxonomyRequest(termUrl(term), 'PATCH', patch), result => { setEditing(null); return `${t('content.taxonomies.editor.saved_term', { label: result.term.label })} ${redirectText(result.redirects)}`.trim(); }, term.id)}
          onCancel={() => setEditing(null)} />}
        {editingContent === term.id && <Suspense fallback={<p className="muted text-sm">{t('content.taxonomies.editor.loading_blocks')}</p>}>
          <TermBlocksEditor siteId={siteId} termLabel={term.label} busy={busy} blockLabels={blockLabels}
            initial={{ blocks_before: term.blocks_before ?? [], blocks_after: term.blocks_after ?? [] }}
            previewHref={`/api/sites/${encodeURIComponent(siteId)}/preview/browse${archiveAddress(summary.archive_path, encodeURIComponent(term.slug))}`}
            onSave={blocks => act(() => taxonomyRequest(termUrl(term), 'PATCH', blocks), result => { setEditingContent(null); return t('content.taxonomies.editor.saved_content', { label: result.term.label }); }, term.id)}
            onCancel={() => setEditingContent(null)} />
        </Suspense>}
        {feedback(term.id)}
      </li>)}
    </ol>
    {terms.length === 0 && <p className="muted text-sm">{t('content.taxonomies.editor.no_terms')}</p>}

    {!readOnly && <>
      <form className="taxonomy-editor__add" onSubmit={event => { event.preventDefault(); const value = newLabel.trim(); if (!value) return; act(() => taxonomyRequest(`${base}/terms`, 'POST', { label: value }), result => { setNewLabel(''); return t('content.taxonomies.editor.added', { label: result.term.label, address: archiveAddress(summary.archive_path, result.term.slug) }); }, 'add'); }}>
        <label>{t(tags ? 'content.taxonomies.editor.new.tag' : 'content.taxonomies.editor.new.category')}<input value={newLabel} maxLength={120} onChange={event => setNewLabel(event.target.value)} /></label>
        <button type="submit" className="btn btn--secondary btn--sm" disabled={busy || !newLabel.trim()}>{t('content.common.add')}</button>
      </form>
      {feedback('add')}
      <form className="taxonomy-editor__address" onSubmit={event => { event.preventDefault(); const value = label.trim(); if (!value || value === summary.label) return; act(() => taxonomyRequest(base, 'PATCH', { label: value }), () => t('content.taxonomies.editor.renamed', { label: value })); }}>
        <label>{t('content.common.name')}<input required value={label} maxLength={120} onChange={event => setLabel(event.target.value)} /></label>
        <button type="submit" className="btn btn--secondary btn--sm" disabled={busy || !label.trim() || label.trim() === summary.label}>{t('content.taxonomies.editor.save_name')}</button>
      </form>
      <form className="taxonomy-editor__address" onSubmit={event => { event.preventDefault(); const value = archivePath.trim(); if (!value || value === summary.archive_path) return; act(() => taxonomyRequest(base, 'PATCH', { archive_path: value }), result => `${t('content.taxonomies.editor.saved_address')} ${redirectText(result.redirects)}`.trim()); }}>
        <label>{t('content.taxonomies.editor.archive_address')}<input value={archivePath} onChange={event => setArchivePath(event.target.value)} aria-describedby={`${id}-address-help`} /></label>
        <p id={`${id}-address-help`} className="muted text-sm">{t(tags ? 'content.taxonomies.editor.address_help.tag' : 'content.taxonomies.editor.address_help.category', { setting: categorySetting ?? t('content.taxonomies.editor.category_setting') })}</p>
        <button type="submit" className="btn btn--secondary btn--sm" disabled={busy || !archivePath.trim() || archivePath.trim() === summary.archive_path}>{t('content.taxonomies.editor.save_address')}</button>
      </form>
      <button type="button" className="btn btn--ghost btn--sm content-type-editor__remove" disabled={busy || fields.length > 0} aria-describedby={fields.length ? `${id}-delete-help` : undefined} onClick={async () => {
        if (!await confirmInPage(dangerConfirmation(t('content.taxonomies.editor.delete.title', { label: summary.label }), t('content.taxonomies.editor.delete.body', { count: terms.length }), t('content.taxonomies.editor.delete.confirm', { label: summary.label })))) return;
        setBusy(true); setError(''); setMessage(''); setInUse(null); setAt('end');
        try {
          await taxonomyRequest(base, 'DELETE');
          announceSaved({ settings: true });
          onDeleted?.(taxonomyId);
        } catch (caught) { setError((caught as Error).message); } finally { setBusy(false); }
      }}>{t('content.taxonomies.editor.delete.button')}</button>
      {fields.length > 0 && <p id={`${id}-delete-help`} className="muted text-sm">{t('content.taxonomies.editor.delete.help')}</p>}
    </>}
    {feedback('end')}
  </div>;
}

const blockCount = (term: TaxonomyTermView) => (term.blocks_before?.length ?? 0) + (term.blocks_after?.length ?? 0);

function TermForm({ term, archivePath, tags, busy, onSave, onCancel }: { term: TaxonomyTermView; archivePath: string; tags: boolean; busy: boolean; onSave: (patch: Record<string, string>) => void; onCancel: () => void }) {
  const t = useContentT();
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [draft, setDraft] = useState({ label: term.label, slug: term.slug, heading: term.heading ?? '', intro: term.intro ?? '', seo_title: term.seo_title ?? '', seo_description: term.seo_description ?? '' });
  // The address follows a rename while it was the name's own slug and nobody edited it.
  const [slugFollows, setSlugFollows] = useState(term.slug === categorySlug(term.label));
  const set = (key: keyof typeof draft, value: string) => setDraft(current => ({ ...current, [key]: value, ...(key === 'label' && slugFollows ? { slug: categorySlug(value) } : {}) }));
  return <form className="taxonomy-editor__form" aria-label={t('content.taxonomies.editor.edit_aria', { label: term.label })} onSubmit={event => {
    event.preventDefault();
    const patch: Record<string, string> = {};
    for (const key of Object.keys(draft) as Array<keyof typeof draft>) if (draft[key] !== ((term as unknown as Record<string, string>)[key] ?? '')) patch[key] = draft[key];
    if (Object.keys(patch).length) onSave(patch); else onCancel();
  }}>
    <label>{t('content.common.name')}<input required value={draft.label} maxLength={120} onChange={event => set('label', event.target.value)} /></label>
    <label>{t('content.taxonomies.editor.term.address')}<input required value={draft.slug} maxLength={80} aria-describedby={`${id}-slug`} onChange={event => { setSlugFollows(false); set('slug', event.target.value); }} /></label>
    <p id={`${id}-slug`} className="muted text-sm">{archiveAddress(archivePath, draft.slug || '…')}{draft.slug !== term.slug ? ` — ${t('content.taxonomies.editor.term.old_redirects', { old: archiveAddress(archivePath, term.slug) })}` : ''}</p>
    <label>{t('content.taxonomies.editor.term.heading_optional')}<input value={draft.heading} maxLength={200} placeholder={draft.label} onChange={event => set('heading', event.target.value)} /></label>
    <label>{t('content.taxonomies.editor.term.intro_optional')}<textarea value={draft.intro} maxLength={4000} rows={3} onChange={event => set('intro', event.target.value)} /></label>
    <label>{t('content.taxonomies.editor.term.seo_title_optional')}<input value={draft.seo_title} maxLength={200} onChange={event => set('seo_title', event.target.value)} /></label>
    <label>{t('content.taxonomies.editor.term.seo_description_optional')}<textarea value={draft.seo_description} maxLength={500} rows={2} placeholder={t('content.taxonomies.editor.term.seo_placeholder')} onChange={event => set('seo_description', event.target.value)} /></label>
    <div className="row" style={{ gap: 8 }}>
      <button type="submit" className="btn btn--sm" disabled={busy}>{busy ? t('content.common.saving') : t(tags ? 'content.taxonomies.editor.term.save.tag' : 'content.taxonomies.editor.term.save.category')}</button>
      <button type="button" className="btn btn--ghost btn--sm" onClick={onCancel}>{t('content.common.cancel')}</button>
    </div>
  </form>;
}
