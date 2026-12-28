// A saved choice field's link to a site taxonomy, in the content type editor.
// Linked: which taxonomy, a link to its terms on the site's "Categories and
// tags" screen, and Unlink. Not linked: link it to an existing taxonomy
// (with a preview of how its values map to terms), or convert its choices
// into a new taxonomy. Nothing changes until the person confirms.
import { useEffect, useId, useState } from 'react';
import { suggestedArchivePath, type ContentType, type FieldDefinition } from '@typeroll/shared';
import { announceSaved } from './saved-notice';
import {
  archiveAddress, fieldLinkUrl, taxonomiesUrl, taxonomyRequest, taxonomyScreenHref,
  type CreateTaxonomyPlan, type LinkFieldPlan, type TaxonomyView,
} from './taxonomy-ui';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';
import { useContentT } from './content-i18n';
import { slotted } from './field-text';

export default function FieldTaxonomyLink({ siteId, type, field, onChanged }: { siteId: string; type: ContentType; field: FieldDefinition; onChanged: () => void }) {
  return typeof field.taxonomy === 'string' && field.taxonomy
    ? <Linked siteId={siteId} type={type} field={field} taxonomyId={field.taxonomy} onChanged={onChanged} />
    : <NotLinked siteId={siteId} type={type} field={field} onChanged={onChanged} />;
}

function Linked({ siteId, type, field, taxonomyId, onChanged }: { siteId: string; type: ContentType; field: FieldDefinition; taxonomyId: string; onChanged: () => void }) {
  const t = useContentT();
  const [taxonomy, setTaxonomy] = useState<TaxonomyView | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => {
    taxonomyRequest<{ taxonomy: TaxonomyView }>(taxonomiesUrl(siteId, taxonomyId), 'GET', undefined, t).then(result => setTaxonomy(result.taxonomy)).catch(caught => setError((caught as Error).message));
  }, [siteId, taxonomyId]);
  const name = taxonomy?.label ?? taxonomyId;
  return <div className="taxonomy-editor" role="group" aria-label={t('content.fields.taxonomy_link.group_aria', { label: field.label })}>
    <p className="text-sm">{slotted(taxonomy ? t('content.fields.taxonomy_link.linked_terms', { count: taxonomy.terms.length }) : t('content.fields.taxonomy_link.linked'), { name: <strong>{name}</strong> })}</p>
    <p className="text-sm"><a href={taxonomyScreenHref(siteId, taxonomyId)}>{t('content.fields.taxonomy_link.manage_terms', { name })}</a> <span className="muted">{t('content.fields.taxonomy_link.manage_terms_where')}</span></p>
    <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={async () => {
      if (!await confirmInPage(dangerConfirmation(t('content.fields.taxonomy_link.unlink_title', { label: field.label, name }), t('content.fields.taxonomy_link.unlink_body'), t('content.fields.taxonomy_link.unlink_confirm')))) return;
      setBusy(true); setError('');
      try {
        await taxonomyRequest(fieldLinkUrl(siteId, taxonomyId, type.id, field.name), 'DELETE', undefined, t);
        announceSaved({ settings: true });
        onChanged();
      } catch (caught) { setError((caught as Error).message); } finally { setBusy(false); }
    }}>{busy ? t('content.fields.taxonomy_link.unlinking') : t('content.fields.taxonomy_link.unlink')}</button>
    {error && <p className="content-type-editor__error" role="alert">{error}</p>}
  </div>;
}

function NotLinked({ siteId, type, field, onChanged }: { siteId: string; type: ContentType; field: FieldDefinition; onChanged: () => void }) {
  const t = useContentT();
  const [mode, setMode] = useState<'link' | 'convert' | null>(null);
  if (mode === 'link') return <LinkExisting siteId={siteId} type={type} field={field} onChanged={onChanged} onCancel={() => setMode(null)} />;
  if (mode === 'convert') return <Convert siteId={siteId} type={type} field={field} onChanged={onChanged} onCancel={() => setMode(null)} />;
  return <div className="taxonomy-editor">
    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
      <button type="button" className="btn btn--secondary btn--sm" onClick={() => setMode('link')}>{t('content.fields.taxonomy_link.link_existing')}</button>
      <button type="button" className="btn btn--secondary btn--sm" onClick={() => setMode('convert')}>{t('content.fields.taxonomy_link.convert_button')}</button>
    </div>
    <p className="muted text-sm">{t('content.fields.taxonomy_link.intro')}</p>
  </div>;
}

function LinkExisting({ siteId, type, field, onChanged, onCancel }: { siteId: string; type: ContentType; field: FieldDefinition; onChanged: () => void; onCancel: () => void }) {
  const t = useContentT();
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [taxonomies, setTaxonomies] = useState<TaxonomyView[] | null>(null);
  const [chosen, setChosen] = useState('');
  const [addMissing, setAddMissing] = useState(false);
  const [plan, setPlan] = useState<LinkFieldPlan | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => {
    taxonomyRequest<{ taxonomies: TaxonomyView[] }>(taxonomiesUrl(siteId), 'GET', undefined, t).then(result => setTaxonomies(result.taxonomies)).catch(caught => { setTaxonomies([]); setError((caught as Error).message); });
  }, [siteId]);
  // A content type links a taxonomy from one field.
  const usedHere = (taxonomy: TaxonomyView) => taxonomy.fields.find(link => link.content_type === type.id);
  async function run(dry_run: boolean) {
    setBusy(true); setError('');
    try {
      const result = await taxonomyRequest<LinkFieldPlan>(fieldLinkUrl(siteId, chosen, type.id, field.name), 'PUT', { dry_run, add_missing_terms: addMissing }, t);
      if (dry_run) setPlan(result); else { announceSaved({ settings: true }); onChanged(); }
    } catch (caught) { setError((caught as Error).message); } finally { setBusy(false); }
  }
  const termLabel = (termId: string) => plan?.taxonomy.terms.find(term => term.id === termId)?.label ?? termId;
  const byText = { id: t('content.fields.taxonomy_link.by_id'), label: t('content.fields.taxonomy_link.by_label'), slug: t('content.fields.taxonomy_link.by_slug'), added: t('content.fields.taxonomy_link.by_added') } as const;
  const termsText = (count: number) => t('content.fields.taxonomy_link.terms_count', { count });
  const pagesText = (count: number) => t('content.fields.taxonomy_link.pages_count', { count });
  return <div className="taxonomy-editor" role="group" aria-labelledby={`${id}-title`}>
    <h3 id={`${id}-title`}>{t('content.fields.taxonomy_link.link_title', { label: field.label })}</h3>
    {taxonomies === null ? <p className="muted text-sm">{t('content.common.loading')}</p> : taxonomies.length === 0 ? <p className="muted text-sm">{slotted(t('content.fields.taxonomy_link.none_yet'), { link: <a href={taxonomyScreenHref(siteId)}>{t('content.fields.taxonomy_link.categories_and_tags')}</a> })}</p> : <>
      <label>{t('content.fields.taxonomy_link.taxonomy')}<select value={chosen} onChange={event => { setChosen(event.target.value); setPlan(null); }}>
        <option value="">{t('content.fields.shared.choose')}</option>
        {taxonomies.map(taxonomy => {
          const other = usedHere(taxonomy);
          return <option key={taxonomy.id} value={taxonomy.id} disabled={!!other}>{other ? t('content.fields.taxonomy_link.option_linked', { label: taxonomy.label, terms: termsText(taxonomy.terms.length), field: other.field }) : t('content.fields.taxonomy_link.option', { label: taxonomy.label, terms: termsText(taxonomy.terms.length) })}</option>;
        })}
      </select></label>
      <p className="muted text-sm">{t('content.fields.taxonomy_link.mapping_help')}</p>
      {!plan ? <button type="button" className="btn btn--secondary btn--sm" disabled={busy || !chosen} onClick={() => run(true)}>{busy ? t('content.fields.taxonomy_link.checking') : t('content.common.preview')}</button> : <>
        {plan.matches.length > 0 ? <ul className="text-sm" aria-label={t('content.fields.taxonomy_link.values_aria')}>{plan.matches.map(match => <li key={match.value}>“{match.value}” → {termLabel(match.term_id)} <span className="muted">({byText[match.by]} · {pagesText(match.pages)})</span></li>)}</ul>
          : <p className="text-sm">{t('content.fields.taxonomy_link.no_match')}</p>}
        {plan.unmatched_values.length > 0 && <>
          <p className="text-sm" role="note">{t('content.fields.taxonomy_link.unmatched', { values: plan.unmatched_values.map(entry => `“${entry.value}” (${pagesText(entry.pages)})`).join(', ') })}</p>
          <label><input type="checkbox" checked={addMissing} onChange={event => setAddMissing(event.target.checked)} /> {t('content.fields.taxonomy_link.add_missing')}</label>
        </>}
        <p className="text-sm">{plan.rewritten_pages ? t('content.fields.taxonomy_link.rewritten', { count: plan.rewritten_pages }) : t('content.fields.taxonomy_link.no_page_changes')} {t('content.fields.taxonomy_link.choices_become', { name: plan.taxonomy.label })}</p>
        <button type="button" className="btn btn--sm" disabled={busy} onClick={() => run(false)}>{busy ? t('content.fields.taxonomy_link.linking') : t('content.fields.taxonomy_link.link')}</button>
      </>}
    </>}
    <button type="button" className="btn btn--ghost btn--sm" onClick={onCancel}>{t('content.common.cancel')}</button>
    {error && <p className="content-type-editor__error" role="alert">{error}</p>}
  </div>;
}

function Convert({ siteId, type, field, onChanged, onCancel }: { siteId: string; type: ContentType; field: FieldDefinition; onChanged: () => void; onCancel: () => void }) {
  const t = useContentT();
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [label, setLabel] = useState(field.label);
  const [archivePath, setArchivePath] = useState(() => suggestedArchivePath(type, field.name));
  const [plan, setPlan] = useState<CreateTaxonomyPlan | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function run(dry_run: boolean) {
    setBusy(true); setError('');
    try {
      const result = await taxonomyRequest<CreateTaxonomyPlan>(taxonomiesUrl(siteId), 'POST', { content_type: type.id, field: field.name, label: label.trim() || field.label, archive_path: archivePath.trim(), dry_run }, t);
      if (dry_run) setPlan(result); else { announceSaved({ settings: true }); onChanged(); }
    } catch (caught) { setError((caught as Error).message); } finally { setBusy(false); }
  }
  return <div className="taxonomy-editor" role="group" aria-labelledby={`${id}-title`}>
    <h3 id={`${id}-title`}>{t('content.fields.taxonomy_link.convert_title', { label: field.label })}</h3>
    <p className="text-sm">{t('content.fields.taxonomy_link.convert_intro')}</p>
    <label>{t('content.common.name')}<input value={label} maxLength={120} onChange={event => { setLabel(event.target.value); setPlan(null); }} /></label>
    <label>{t('content.fields.taxonomy_link.archive_address')}<input value={archivePath} onChange={event => { setArchivePath(event.target.value); setPlan(null); }} aria-describedby={`${id}-path-help`} /></label>
    <p id={`${id}-path-help`} className="muted text-sm">{t('content.fields.taxonomy_link.path_help', { types: type.label_plural.toLowerCase() })}</p>
    {!plan ? <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => run(true)}>{busy ? t('content.fields.taxonomy_link.checking') : t('content.fields.taxonomy_link.preview_categories')}</button> : <>
      <p className="text-sm"><strong>{plan.taxonomy.terms.length}</strong> {t('content.fields.taxonomy_link.categories_label', { count: plan.taxonomy.terms.length })}</p>
      <ul className="text-sm">{plan.taxonomy.terms.map(term => <li key={term.id}>{term.label} <span className="muted">{archiveAddress(plan.taxonomy.archive_path, term.slug)} · {t('content.fields.taxonomy_link.pages_count', { count: term.usage })}</span></li>)}</ul>
      {plan.unmatched_values.length > 0 && <p className="text-sm" role="note">{t('content.fields.taxonomy_link.unmatched_convert', { values: plan.unmatched_values.map(entry => `“${entry.value}” (${entry.pages})`).join(', ') })}</p>}
      <button type="button" className="btn btn--sm" disabled={busy} onClick={() => run(false)}>{busy ? t('content.fields.taxonomy_link.converting') : t('content.fields.taxonomy_link.convert')}</button>
    </>}
    <button type="button" className="btn btn--ghost btn--sm" onClick={onCancel}>{t('content.common.cancel')}</button>
    {error && <p className="content-type-editor__error" role="alert">{error}</p>}
  </div>;
}
