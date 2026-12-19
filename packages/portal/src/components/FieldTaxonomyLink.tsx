// A saved choice field's link to a site taxonomy, in the content type editor.
// Linked: which taxonomy, a link to its terms on the site's "Categories and
// tags" screen, and Unlink. Not linked: link it to an existing taxonomy
// (with a preview of how its values map to terms), or convert its choices
// into a new taxonomy. Nothing changes until the person confirms.
import { useEffect, useId, useState } from 'react';
import { suggestedArchivePath, type ContentType, type FieldDefinition } from '@typeroll/shared';
import { announceSaved } from './saved-notice';
import {
  archiveAddress, countText, fieldLinkUrl, taxonomiesUrl, taxonomyRequest, taxonomyScreenHref,
  type CreateTaxonomyPlan, type LinkFieldPlan, type TaxonomyView,
} from './taxonomy-ui';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';

export default function FieldTaxonomyLink({ siteId, type, field, onChanged }: { siteId: string; type: ContentType; field: FieldDefinition; onChanged: () => void }) {
  return typeof field.taxonomy === 'string' && field.taxonomy
    ? <Linked siteId={siteId} type={type} field={field} taxonomyId={field.taxonomy} onChanged={onChanged} />
    : <NotLinked siteId={siteId} type={type} field={field} onChanged={onChanged} />;
}

function Linked({ siteId, type, field, taxonomyId, onChanged }: { siteId: string; type: ContentType; field: FieldDefinition; taxonomyId: string; onChanged: () => void }) {
  const [taxonomy, setTaxonomy] = useState<TaxonomyView | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => {
    taxonomyRequest<{ taxonomy: TaxonomyView }>(taxonomiesUrl(siteId, taxonomyId), 'GET').then(result => setTaxonomy(result.taxonomy)).catch(caught => setError((caught as Error).message));
  }, [siteId, taxonomyId]);
  const name = taxonomy?.label ?? taxonomyId;
  return <div className="taxonomy-editor" role="group" aria-label={`${field.label} categories`}>
    <p className="text-sm">Linked to <strong>{name}</strong>{taxonomy ? ` — ${countText(taxonomy.terms.length, 'term', 'terms')}` : ''}. Its terms are this field’s choices.</p>
    <p className="text-sm"><a href={taxonomyScreenHref(siteId, taxonomyId)}>Manage the terms of {name}</a> <span className="muted">under Categories and tags.</span></p>
    <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={async () => {
      if (!await confirmInPage(dangerConfirmation(`Unlink “${field.label}” from ${name}?`, 'It becomes a plain choice field with the terms as its choices, and every page keeps its value.', 'Unlink field'))) return;
      setBusy(true); setError('');
      try {
        await taxonomyRequest(fieldLinkUrl(siteId, taxonomyId, type.id, field.name), 'DELETE');
        announceSaved({ settings: true });
        onChanged();
      } catch (caught) { setError((caught as Error).message); } finally { setBusy(false); }
    }}>{busy ? 'Unlinking…' : 'Unlink'}</button>
    {error && <p className="content-type-editor__error" role="alert">{error}</p>}
  </div>;
}

function NotLinked({ siteId, type, field, onChanged }: { siteId: string; type: ContentType; field: FieldDefinition; onChanged: () => void }) {
  const [mode, setMode] = useState<'link' | 'convert' | null>(null);
  if (mode === 'link') return <LinkExisting siteId={siteId} type={type} field={field} onChanged={onChanged} onCancel={() => setMode(null)} />;
  if (mode === 'convert') return <Convert siteId={siteId} type={type} field={field} onChanged={onChanged} onCancel={() => setMode(null)} />;
  return <div className="taxonomy-editor">
    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
      <button type="button" className="btn btn--secondary btn--sm" onClick={() => setMode('link')}>Link to an existing taxonomy…</button>
      <button type="button" className="btn btn--secondary btn--sm" onClick={() => setMode('convert')}>Manage these choices as categories…</button>
    </div>
    <p className="muted text-sm">Each category then gets an archive page, a name, address, heading and intro you keep under Categories and tags, links from pages, and a menu item that lists them all. Several content types can share one taxonomy.</p>
  </div>;
}

function LinkExisting({ siteId, type, field, onChanged, onCancel }: { siteId: string; type: ContentType; field: FieldDefinition; onChanged: () => void; onCancel: () => void }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [taxonomies, setTaxonomies] = useState<TaxonomyView[] | null>(null);
  const [chosen, setChosen] = useState('');
  const [addMissing, setAddMissing] = useState(false);
  const [plan, setPlan] = useState<LinkFieldPlan | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => {
    taxonomyRequest<{ taxonomies: TaxonomyView[] }>(taxonomiesUrl(siteId), 'GET').then(result => setTaxonomies(result.taxonomies)).catch(caught => { setTaxonomies([]); setError((caught as Error).message); });
  }, [siteId]);
  // A content type links a taxonomy from one field.
  const usedHere = (taxonomy: TaxonomyView) => taxonomy.fields.find(link => link.content_type === type.id);
  async function run(dry_run: boolean) {
    setBusy(true); setError('');
    try {
      const result = await taxonomyRequest<LinkFieldPlan>(fieldLinkUrl(siteId, chosen, type.id, field.name), 'PUT', { dry_run, add_missing_terms: addMissing });
      if (dry_run) setPlan(result); else { announceSaved({ settings: true }); onChanged(); }
    } catch (caught) { setError((caught as Error).message); } finally { setBusy(false); }
  }
  const termLabel = (termId: string) => plan?.taxonomy.terms.find(term => term.id === termId)?.label ?? termId;
  const byText = { id: 'same id', label: 'same name', slug: 'same address', added: 'new term' } as const;
  return <div className="taxonomy-editor" role="group" aria-labelledby={`${id}-title`}>
    <h3 id={`${id}-title`}>Link “{field.label}” to a taxonomy</h3>
    {taxonomies === null ? <p className="muted text-sm">Loading…</p> : taxonomies.length === 0 ? <p className="muted text-sm">The site has no categories or tags yet. Manage these choices as categories instead, or create a taxonomy under <a href={taxonomyScreenHref(siteId)}>Categories and tags</a>.</p> : <>
      <label>Taxonomy<select value={chosen} onChange={event => { setChosen(event.target.value); setPlan(null); }}>
        <option value="">Choose…</option>
        {taxonomies.map(taxonomy => {
          const other = usedHere(taxonomy);
          return <option key={taxonomy.id} value={taxonomy.id} disabled={!!other}>{taxonomy.label} ({countText(taxonomy.terms.length, 'term', 'terms')}){other ? ` — linked from ${other.field}` : ''}</option>;
        })}
      </select></label>
      <p className="muted text-sm">Each value maps to the term with the same id, else the same name, else the same address. Pages with a value matched by name or address are changed to store the term’s id.</p>
      {!plan ? <button type="button" className="btn btn--secondary btn--sm" disabled={busy || !chosen} onClick={() => run(true)}>{busy ? 'Checking…' : 'Preview'}</button> : <>
        {plan.matches.length > 0 ? <ul className="text-sm" aria-label="Values and their terms">{plan.matches.map(match => <li key={match.value}>“{match.value}” → {termLabel(match.term_id)} <span className="muted">({byText[match.by]} · {countText(match.pages, 'page', 'pages')})</span></li>)}</ul>
          : <p className="text-sm">No value matches a term.</p>}
        {plan.unmatched_values.length > 0 && <>
          <p className="text-sm" role="note">No term for: {plan.unmatched_values.map(entry => `“${entry.value}” (${countText(entry.pages, 'page', 'pages')})`).join(', ')}. Pages keep these values, but they get no archive page.</p>
          <label><input type="checkbox" checked={addMissing} onChange={event => setAddMissing(event.target.checked)} /> Add the unmatched values as new terms</label>
        </>}
        <p className="text-sm">{plan.rewritten_pages ? `${countText(plan.rewritten_pages, 'page', 'pages')} will be changed to store the term id.` : 'No page changes.'} The field’s choices become the terms of {plan.taxonomy.label}.</p>
        <button type="button" className="btn btn--sm" disabled={busy} onClick={() => run(false)}>{busy ? 'Linking…' : 'Link'}</button>
      </>}
    </>}
    <button type="button" className="btn btn--ghost btn--sm" onClick={onCancel}>Cancel</button>
    {error && <p className="content-type-editor__error" role="alert">{error}</p>}
  </div>;
}

function Convert({ siteId, type, field, onChanged, onCancel }: { siteId: string; type: ContentType; field: FieldDefinition; onChanged: () => void; onCancel: () => void }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [label, setLabel] = useState(field.label);
  const [archivePath, setArchivePath] = useState(() => suggestedArchivePath(type, field.name));
  const [plan, setPlan] = useState<CreateTaxonomyPlan | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function run(dry_run: boolean) {
    setBusy(true); setError('');
    try {
      const result = await taxonomyRequest<CreateTaxonomyPlan>(taxonomiesUrl(siteId), 'POST', { content_type: type.id, field: field.name, label: label.trim() || field.label, archive_path: archivePath.trim(), dry_run });
      if (dry_run) setPlan(result); else { announceSaved({ settings: true }); onChanged(); }
    } catch (caught) { setError((caught as Error).message); } finally { setBusy(false); }
  }
  return <div className="taxonomy-editor" role="group" aria-labelledby={`${id}-title`}>
    <h3 id={`${id}-title`}>Manage “{field.label}” as categories</h3>
    <p className="text-sm">Every choice becomes a category that keeps its stored value as its id, so no page changes. Nothing is converted until you confirm.</p>
    <label>Name<input value={label} maxLength={120} onChange={event => { setLabel(event.target.value); setPlan(null); }} /></label>
    <label>Archive address of a category<input value={archivePath} onChange={event => { setArchivePath(event.target.value); setPlan(null); }} aria-describedby={`${id}-path-help`} /></label>
    <p id={`${id}-path-help`} className="muted text-sm">End with {'{term}'}, for example /news/{'{term}'}/. The list of {type.label_plural.toLowerCase()} whose “Category pages for field” setting names this field shows each category there.</p>
    {!plan ? <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => run(true)}>{busy ? 'Checking…' : 'Preview the categories'}</button> : <>
      <p className="text-sm"><strong>{plan.taxonomy.terms.length}</strong> {plan.taxonomy.terms.length === 1 ? 'category' : 'categories'}:</p>
      <ul className="text-sm">{plan.taxonomy.terms.map(term => <li key={term.id}>{term.label} <span className="muted">{archiveAddress(plan.taxonomy.archive_path, term.slug)} · {countText(term.usage, 'page', 'pages')}</span></li>)}</ul>
      {plan.unmatched_values.length > 0 && <p className="text-sm" role="note">Pages also have values that are no choice: {plan.unmatched_values.map(entry => `“${entry.value}” (${entry.pages})`).join(', ')}. They get no category; give those pages a category after converting.</p>}
      <button type="button" className="btn btn--sm" disabled={busy} onClick={() => run(false)}>{busy ? 'Converting…' : 'Convert to categories'}</button>
    </>}
    <button type="button" className="btn btn--ghost btn--sm" onClick={onCancel}>Cancel</button>
    {error && <p className="content-type-editor__error" role="alert">{error}</p>}
  </div>;
}
