// The site's "Categories and tags" screen: every taxonomy with its archive
// address, terms and the content type fields that use it, a form to create
// an empty one, and the editor of the one that is open (`?taxonomy=` in the
// address, so a content type's field can link straight to it).
import { useEffect, useId, useState } from 'react';
import { defaultArchivePath, newTaxonomyId } from '@typeroll/shared';
import { announceSaved } from './saved-notice';
import TaxonomyEditor from './TaxonomyEditor';
import { linkName, linkText, TAXONOMY_EDITOR_CSS, taxonomiesUrl, taxonomyRequest, type CreateTaxonomyPlan, type TaxonomyView } from './taxonomy-ui';
import { useContentT, withContentLabels } from './content-i18n';
import type { BlockLabelTable } from '../i18n/block-labels';
import { richLabel } from './rich-label';

function TaxonomiesScreen({ siteId, initialTaxonomies, initialSelected = null, canEdit = true, categorySetting, blockLabels }: {
  siteId: string;
  /** The built-in block types' words in the person's interface language, for a category's own blocks; English without it. */
  blockLabels?: BlockLabelTable | null;
  initialTaxonomies: TaxonomyView[];
  /** The taxonomy to open first, from `?taxonomy=`. */
  initialSelected?: string | null;
  canEdit?: boolean;
  /** What the list blocks' “Category pages for field” setting is called in the block editor. */
  categorySetting?: string;
}) {
  const t = useContentT();
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [taxonomies, setTaxonomies] = useState<TaxonomyView[]>(initialTaxonomies);
  const [selected, setSelected] = useState<string | null>(initialTaxonomies.some(taxonomy => taxonomy.id === initialSelected) ? initialSelected : null);
  const [label, setLabel] = useState(''), [archivePath, setArchivePath] = useState('');
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [error, setError] = useState('');
  const reload = () => taxonomyRequest<{ taxonomies: TaxonomyView[] }>(taxonomiesUrl(siteId), 'GET', undefined, t).then(result => setTaxonomies(result.taxonomies)).catch(() => {});
  // The open taxonomy follows the address, so the back button and shared links work.
  const open = (next: string | null) => {
    setSelected(next); setMessage(''); setError('');
    const url = new URL(window.location.href);
    if (next) url.searchParams.set('taxonomy', next); else url.searchParams.delete('taxonomy');
    window.history.pushState({ taxonomy: next }, '', url);
  };
  useEffect(() => {
    const onPop = () => setSelected(new URL(window.location.href).searchParams.get('taxonomy'));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const suggestedPath = label.trim() ? defaultArchivePath({ id: newTaxonomyId(label, taxonomies), label }) : '/topics/{term}/';
  const current = selected ? taxonomies.find(taxonomy => taxonomy.id === selected) : undefined;
  return <div className="taxonomies-screen">
    <style dangerouslySetInnerHTML={{ __html: `${TAXONOMY_EDITOR_CSS}
      .taxonomies-screen { display:flex; flex-direction:column; gap:1rem; min-width:0; max-width:48rem; }
      .taxonomies-screen h2 { margin:0; font-size:1.1rem; }
      .taxonomies-screen p { margin:0; }
      .taxonomies-screen__list { display:flex; flex-direction:column; gap:.5rem; margin:0; padding:0; list-style:none; }
      .taxonomies-screen__item { display:flex; flex-direction:column; gap:.25rem; }
      .taxonomies-screen__item button { align-self:flex-start; min-height:44px; padding:0; font:inherit; font-weight:600; color:var(--color-link, inherit); background:none; border:0; cursor:pointer; text-align:left; }
      .taxonomies-screen__create { display:flex; flex-direction:column; gap:.5rem; }
      .taxonomies-screen__create label { display:flex; flex-direction:column; gap:.4rem; min-width:0; }
      .taxonomies-screen__create input { width:100%; box-sizing:border-box; min-height:44px; padding:.6rem .75rem; font:inherit; color:var(--color-text); background:var(--color-surface); border:1px solid var(--color-border); border-radius:.5rem; }
      .taxonomies-screen__create > button, .taxonomies-screen > button { align-self:flex-start; min-height:44px; }
      .taxonomies-screen .content-type-editor__error { color:var(--color-danger); font-size:.875rem; }
    ` }} />
    {selected ? <>
      <button type="button" className="btn btn--ghost btn--sm" onClick={() => { open(null); void reload(); }}>{t('content.taxonomies.back')}</button>
      {!current && <p className="muted text-sm">{t('content.taxonomies.missing')}</p>}
      <TaxonomyEditor key={selected} siteId={siteId} taxonomyId={selected} readOnly={!canEdit} categorySetting={categorySetting} blockLabels={blockLabels}
        onChanged={taxonomy => setTaxonomies(list => list.map(entry => entry.id === taxonomy.id ? taxonomy : entry))}
        onDeleted={deleted => { setTaxonomies(list => list.filter(entry => entry.id !== deleted)); open(null); setMessage(t('content.taxonomies.deleted')); }} />
    </> : <>
      <section className="card" aria-labelledby={`${id}-list`}>
        <h2 id={`${id}-list`}>{t('content.taxonomies.list.heading', { total: taxonomies.length })}</h2>
        {taxonomies.length === 0 ? <p className="muted">{t('content.taxonomies.list.empty')}</p>
          : <ul className="taxonomies-screen__list">{taxonomies.map(taxonomy => <li key={taxonomy.id} className="taxonomies-screen__item">
            <button type="button" onClick={() => open(taxonomy.id)}>{taxonomy.label}</button>
            <span className="muted text-sm">{`${taxonomy.archive_path} · ${t('content.taxonomies.terms', { count: taxonomy.terms.length })}`}</span>
            <span className="muted text-sm">{taxonomy.fields.length ? richLabel(t('content.taxonomies.list.used_by'), { fields: taxonomy.fields.map((link, index) => <span key={linkText(link)}>{index ? ', ' : ''}<span title={linkText(link)}>{linkName(link)}</span></span>) }) : t('content.taxonomies.list.unused')}</span>
          </li>)}</ul>}
      </section>
      {canEdit && <form className="card taxonomies-screen__create" aria-labelledby={`${id}-create`} onSubmit={async event => {
        event.preventDefault();
        const name = label.trim();
        if (!name) return;
        setBusy(true); setError(''); setMessage('');
        try {
          const result = await taxonomyRequest<CreateTaxonomyPlan>(taxonomiesUrl(siteId), 'POST', { label: name, ...(archivePath.trim() ? { archive_path: archivePath.trim() } : {}) }, t);
          setTaxonomies(list => [...list, result.taxonomy]);
          setLabel(''); setArchivePath('');
          announceSaved({ settings: true });
          open(result.taxonomy.id);
        } catch (caught) { setError((caught as Error).message); } finally { setBusy(false); }
      }}>
        <h2 id={`${id}-create`}>{t('content.taxonomies.create.title')}</h2>
        <p className="muted text-sm">{t('content.taxonomies.create.help')}</p>
        <label>{t('content.common.name')}<input required value={label} maxLength={120} placeholder={t('content.taxonomies.create.name_placeholder')} onChange={event => setLabel(event.target.value)} /></label>
        <label>{t('content.taxonomies.create.archive_optional')}<input value={archivePath} placeholder={suggestedPath} aria-describedby={`${id}-path-help`} onChange={event => setArchivePath(event.target.value)} /></label>
        <p id={`${id}-path-help`} className="muted text-sm">{t('content.taxonomies.create.path_help', { path: suggestedPath })}</p>
        <button type="submit" className="btn btn--sm" disabled={busy || !label.trim()}>{busy ? t('content.common.creating') : t('content.common.create')}</button>
        {error && <p className="content-type-editor__error" role="alert">{error}</p>}
      </form>}
    </>}
    {message && <p role="status">{message}</p>}
  </div>;
}

export default withContentLabels(TaxonomiesScreen);
