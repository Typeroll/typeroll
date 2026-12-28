// A paged list of one record type, built from its declaration: filters for
// its filterable fields, a title and facts per record, details on demand
// (one record read, which holds sensitive fields only for the roles the
// type allows), and add, edit, supersede and history as the type and the
// person's permission allow. Records load a page at a time, never all at
// once. The Notebook area and the editor's Page notes use it; an app's
// declared types can use it unchanged.

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import RecordHistory from './RecordHistory';
import SiteRecordForm from './SiteRecordForm';
import { useRecordWords } from './record-words';
import {
  detailFields, displayValue, enumLabel, formatWhen, kindCopy, listFilters, listQuery, recordRequest, recordSummary, recordsApi, typeLabel, typeLabelInSentence,
  type PageOption, type RecordItem, type RecordTypeView,
} from './site-records-model';

export interface RecordActionContext {
  record: RecordItem;
  /** Replace the record in the list (after a change). */
  replace: (record: RecordItem) => void;
  close: () => void;
}

export interface RecordAction {
  label: (record: RecordItem) => string;
  /** Whether the action applies to the record. */
  when: (record: RecordItem) => boolean;
  /** The panel the action opens under the record. */
  render: (context: RecordActionContext) => ReactNode;
}

export interface SiteRecordListProps {
  siteId: string;
  view: RecordTypeView;
  /** Only records of this Page; new records name it. */
  pageId?: string;
  /** Pages for the Page field and to name a record's Page. */
  pages?: PageOption[];
  /** Filters the list always applies (not offered as choices). */
  fixedFilters?: Record<string, string>;
  /** Filters chosen when the list opens. */
  initialFilters?: Record<string, string>;
  pageSize?: number;
  /** Extra actions per record, for example answering a question. */
  actions?: RecordAction[];
  /** Values a new record starts with. */
  addInitial?: Record<string, unknown>;
  addLabel?: string;
  /** The list's heading; the type's title by default. */
  title?: string;
  emptyText?: string;
  /** Headings inside the list start at this level. */
  headingLevel?: 3 | 4;
  /** Smaller layout for the editor's side panel. */
  compact?: boolean;
  /** Link to a record's Page in the editor. */
  pageHref?: (pageId: string) => string;
  /** `newest` lists the records added last first (the log); `oldest` by default. */
  order?: 'oldest' | 'newest';
}

type Panel = { id: string; kind: 'details' | 'edit' | 'supersede' | 'history' | `action:${number}` };

export default function SiteRecordList({ siteId, view, pageId, pages, fixedFilters, initialFilters, pageSize = 20, actions = [], addInitial, addLabel, title, emptyText, headingLevel = 3, compact = false, pageHref, order = 'oldest' }: SiteRecordListProps) {
  const { definition } = view;
  const { t, locale } = useRecordWords();
  const listId = useId();
  const filters = listFilters(definition, t).filter(filter => !fixedFilters || !(filter.field in fixedFilters));
  const [chosen, setChosen] = useState<Record<string, string>>(initialFilters ?? {});
  const [includeSuperseded, setIncludeSuperseded] = useState(false);
  const [records, setRecords] = useState<RecordItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [details, setDetails] = useState<Record<string, RecordItem | 'loading'>>({});
  const [status, setStatus] = useState<string | null>(null);
  const request = useRef(0);
  const pageTitles = new Map((pages ?? []).map(page => [page.id, page.title || page.id]));
  const appendOnly = definition.history === 'append_only';
  const Heading = `h${headingLevel}` as 'h3' | 'h4';

  async function load(next: string | null) {
    const ticket = ++request.current;
    setLoading(true);
    const query = listQuery({ filters: { ...chosen, ...fixedFilters }, pageId: pageId ?? null, includeSuperseded, cursor: next, limit: pageSize, order });
    const result = await recordRequest<{ records: RecordItem[]; next_cursor: string | null }>(`${recordsApi(siteId, definition)}${query}`, {}, t);
    if (ticket !== request.current) return;
    setLoading(false);
    if (!result.ok) { setError(result.body.error ?? t('content.shared.records.load_failed')); return; }
    setError(null);
    setRecords(current => next ? [...current, ...result.body.records] : result.body.records);
    setCursor(result.body.next_cursor);
  }
  useEffect(() => { setPanel(null); void load(null); }, [siteId, definition.namespace, definition.type, pageId, includeSuperseded, order, JSON.stringify(chosen), JSON.stringify(fixedFilters ?? {})]);
  /** A new record joins the list where the order puts it. */
  const withAdded = (current: RecordItem[], record: RecordItem) => order === 'newest' ? [record, ...current] : [...current, record];

  const replace = (record: RecordItem) => {
    setRecords(current => current.map(item => item.id === record.id ? record : item));
    setDetails(current => current[record.id] ? { ...current, [record.id]: record } : current);
  };
  const matchesFixed = (record: RecordItem) => Object.entries(fixedFilters ?? {}).every(([field, value]) => String(record.data[field] ?? '') === value);

  async function openDetails(record: RecordItem) {
    if (panel?.id === record.id && panel.kind === 'details') { setPanel(null); return; }
    setPanel({ id: record.id, kind: 'details' });
    if (details[record.id] && details[record.id] !== 'loading') return;
    setDetails(current => ({ ...current, [record.id]: 'loading' }));
    const result = await recordRequest<{ record: RecordItem }>(recordsApi(siteId, definition, record.id), {}, t);
    setDetails(current => ({ ...current, [record.id]: result.ok ? result.body.record : record }));
  }

  /** The full record for an edit: the list leaves sensitive fields out, so read it first. */
  async function openEdit(record: RecordItem, kind: 'edit' | 'supersede') {
    setStatus(null);
    if (!(definition.sensitive ?? []).length) { setPanel({ id: record.id, kind }); return; }
    const result = await recordRequest<{ record: RecordItem }>(recordsApi(siteId, definition, record.id), {}, t);
    if (result.ok) setDetails(current => ({ ...current, [record.id]: result.body.record }));
    setPanel({ id: record.id, kind });
  }

  const fullRecord = (record: RecordItem) => {
    const read = details[record.id];
    return read && read !== 'loading' ? read : record;
  };

  const copy = kindCopy(definition, t);
  return (
    <section className={`records-list${compact ? ' records-list--compact' : ''}`} aria-labelledby={`${listId}-title`} data-record-list={definition.type}>
      <div className="records-list__head">
        <Heading id={`${listId}-title`} className={compact ? 'records-list__title records-list__title--compact' : 'records-visually-hidden'}>{title ?? copy.title}</Heading>
        {view.writable && !adding && <button type="button" className="btn btn--sm" onClick={() => { setAdding(true); setStatus(null); }} data-record-add>{addLabel ?? t('content.shared.records.add_type', { type: typeLabelInSentence(definition, t) })}</button>}
      </div>
      {adding && (
        <div className="records-panel">
          <SiteRecordForm siteId={siteId} view={view} mode="add" pageId={pageId} pages={pages} initial={{ ...addInitial }}
            onCancel={() => setAdding(false)}
            onSaved={record => { setAdding(false); setStatus(t('content.shared.records.type_added', { type: typeLabel(definition, t) })); if (matchesFixed(record)) setRecords(current => withAdded(current, record)); }} />
        </div>
      )}
      {(filters.length > 0 || definition.supersede) && !compact && (
        <div className="records-filters" role="group" aria-label={t('content.shared.records.filter')}>
          {filters.map(filter => (
            <div className="records-field records-filters__field" key={filter.field}>
              <label htmlFor={`${listId}-filter-${filter.field}`}>{filter.label}</label>
              {filter.options
                ? <select id={`${listId}-filter-${filter.field}`} value={chosen[filter.field] ?? ''} onChange={event => setChosen(current => ({ ...current, [filter.field]: event.target.value }))}>
                  <option value="">{t('content.shared.records.all')}</option>
                  {filter.options.map(option => <option key={option} value={option}>{enumLabel(option, t)}</option>)}
                </select>
                : <FilterText id={`${listId}-filter-${filter.field}`} value={chosen[filter.field] ?? ''} onApply={value => setChosen(current => ({ ...current, [filter.field]: value }))} />}
            </div>
          ))}
          {definition.supersede && (
            <label className="records-filters__check">
              <input type="checkbox" checked={includeSuperseded} onChange={event => setIncludeSuperseded(event.target.checked)} /> {t('content.shared.records.show_superseded')}
            </label>
          )}
        </div>
      )}
      {status && <p className="records-status" role="status">{status}</p>}
      {error && <p className="records-error" role="alert">{error} <button type="button" className="btn btn--ghost btn--sm" onClick={() => void load(null)}>{t('content.shared.records.try_again')}</button></p>}
      {!error && !loading && records.length === 0 && <p className="records-empty">{emptyText ?? copy.empty}</p>}
      <ul className="records-items" aria-busy={loading || undefined}>
        {records.map(record => {
          const summary = recordSummary(definition, record, locale, t);
          const open = panel?.id === record.id ? panel.kind : null;
          const full = fullRecord(record);
          return (
            <li key={record.id} className={`records-item${summary.superseded ? ' records-item--superseded' : ''}`} data-record-id={record.id}>
              <div className="records-item__main">
                <p className="records-item__title">{summary.title || <span className="records-muted">{t('content.shared.records.untitled')}</span>}</p>
                <p className="records-item__facts">
                  {summary.superseded && <span className="records-badge records-badge--muted">{t('content.shared.records.superseded')}</span>}
                  {summary.facts.map(fact => <span key={fact.field} className="records-badge" title={fact.label}><span className="records-visually-hidden">{fact.label}: </span>{fact.value}</span>)}
                  {record.page_id && !pageId && (pageHref ? <a className="records-badge records-badge--link" href={pageHref(record.page_id)}>{t('content.shared.records.page_named', { title: pageTitles.get(record.page_id) ?? record.page_id })}</a> : <span className="records-badge">{t('content.shared.records.page_named', { title: pageTitles.get(record.page_id) ?? record.page_id })}</span>)}
                  <span className="records-muted records-item__when">{appendOnly ? formatWhen(record.updated_at || record.created_at, locale) : t(record.updated_at !== record.created_at ? 'content.shared.records.changed_when' : 'content.shared.records.added_when', { when: formatWhen(record.updated_at || record.created_at, locale) })}{record.updated_by ? ` · ${record.updated_by}` : ''}</span>
                </p>
              </div>
              <div className="records-item__actions">
                <button type="button" className="btn btn--ghost btn--sm" aria-expanded={open === 'details'} onClick={() => void openDetails(record)}>{open === 'details' ? t('content.shared.records.hide_details') : t('content.shared.records.details')}</button>
                {actions.map((action, index) => action.when(record) && (
                  <button key={index} type="button" className="btn btn--secondary btn--sm" aria-expanded={open === `action:${index}`} onClick={() => { setStatus(null); setPanel(open === `action:${index}` ? null : { id: record.id, kind: `action:${index}` }); }}>{action.label(record)}</button>
                ))}
                {view.writable && !appendOnly && !summary.superseded && <button type="button" className="btn btn--secondary btn--sm" aria-expanded={open === 'edit'} onClick={() => open === 'edit' ? setPanel(null) : void openEdit(record, 'edit')}>{t('content.shared.records.edit')}</button>}
                {view.writable && definition.supersede && !summary.superseded && <button type="button" className="btn btn--secondary btn--sm" aria-expanded={open === 'supersede'} onClick={() => open === 'supersede' ? setPanel(null) : void openEdit(record, 'supersede')}>{t('content.shared.records.supersede')}</button>}
                {!appendOnly && <button type="button" className="btn btn--ghost btn--sm" aria-expanded={open === 'history'} onClick={() => setPanel(open === 'history' ? null : { id: record.id, kind: 'history' })}>{t('content.shared.records.history')}</button>}
              </div>
              {open === 'details' && (
                <div className="records-panel">
                  {details[record.id] === 'loading' ? <p className="records-muted" role="status">{t('content.shared.records.loading')}</p> : <RecordDetails view={view} record={full} pageTitle={full.page_id ? pageTitles.get(full.page_id) : undefined} />}
                </div>
              )}
              {open === 'edit' && (
                <div className="records-panel">
                  <SiteRecordForm siteId={siteId} view={view} mode="edit" record={full} pageId={pageId} pages={pages}
                    onCancel={() => setPanel(null)}
                    onSaved={saved => { replace(saved); setPanel(null); setStatus(t('content.shared.records.type_saved', { type: typeLabel(definition, t) })); }} />
                </div>
              )}
              {open === 'supersede' && (
                <div className="records-panel">
                  <SiteRecordForm siteId={siteId} view={view} mode="supersede" record={full} pageId={pageId} pages={pages}
                    onCancel={() => setPanel(null)}
                    onSaved={saved => {
                      setPanel(null);
                      setStatus(t('content.shared.records.type_superseded', { type: typeLabel(definition, t) }));
                      setRecords(current => withAdded(current.flatMap(item => item.id !== record.id ? [item] : includeSuperseded ? [{ ...item, data: { ...item.data, superseded_by: saved.id } }] : []), saved));
                    }} />
                </div>
              )}
              {open === 'history' && (
                <div className="records-panel">
                  <RecordHistory siteId={siteId} view={view} recordId={record.id} onRestored={replace} />
                </div>
              )}
              {open?.startsWith('action:') && (
                <div className="records-panel">
                  {actions[Number(open.slice(7))]?.render({ record: full, replace: saved => { replace(saved); if (!matchesFixed(saved)) setRecords(current => current.filter(item => item.id !== saved.id)); }, close: () => setPanel(null) })}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {loading && <p className="records-muted" role="status">{t('content.shared.records.loading')}</p>}
      {!loading && cursor && <button type="button" className="btn btn--secondary btn--sm records-more" onClick={() => void load(cursor)}>{t('content.shared.records.show_more')}</button>}
    </section>
  );
}

function FilterText({ id, value, onApply }: { id: string; value: string; onApply: (value: string) => void }) {
  const { t } = useRecordWords();
  const [text, setText] = useState(value);
  return (
    <form className="records-filters__text" onSubmit={event => { event.preventDefault(); onApply(text.trim()); }}>
      <input id={id} value={text} onChange={event => setText(event.target.value)} placeholder={t('content.shared.records.exact_value')} />
      <button type="submit" className="btn btn--secondary btn--sm">{t('content.shared.records.apply')}</button>
    </form>
  );
}

/** Every field of a record the person may see, in schema order. */
export function RecordDetails({ view, record, pageTitle }: { view: RecordTypeView; record: RecordItem; pageTitle?: string }) {
  const { t, locale } = useRecordWords();
  const fields = detailFields(view, record, t);
  return (
    <>
      <dl className="records-details">
        {record.page_id && <div><dt>{t('content.shared.records.page')}</dt><dd>{pageTitle ?? record.page_id}</dd></div>}
        {fields.map(field => (
          <div key={field.field}>
            <dt>{field.label}{(view.definition.sensitive ?? []).includes(field.field) && <span className="records-badge records-badge--muted">{t('content.shared.records.personal_data')}</span>}</dt>
            <dd>{Array.isArray(field.value) ? <ul>{field.value.map((item, index) => <li key={index}>{displayValue(field.schema.items, item, locale, t)}</li>)}</ul>
                : field.schema.format === 'uri' && typeof field.value === 'string' ? <a href={field.value} target="_blank" rel="noopener noreferrer">{field.value}</a>
                  : displayValue(field.schema, field.value, locale, t)}</dd>
          </div>
        ))}
        <div><dt>{t('content.shared.records.added')}</dt><dd>{record.created_by ? t('content.shared.records.when_by', { when: formatWhen(record.created_at, locale), who: record.created_by }) : formatWhen(record.created_at, locale)}</dd></div>
      </dl>
      {(record.hidden_fields ?? []).length > 0 && <p className="records-muted records-note">{t('content.shared.records.hidden_note', { type: typeLabelInSentence(view.definition, t) })}</p>}
    </>
  );
}
