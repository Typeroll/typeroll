// Site fields page: settings pages (groups of fields) shared by the whole
// site. Editors fill in the values of the pages they may change; admins also
// define the pages and their fields. Values save per settings page (PATCH),
// definitions save together (PUT); both send the updated_at they were read
// at so a stale save is refused. The editing operations are pure helpers in
// site-fields-model.ts.

import { Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { announceSaved } from './saved-notice';
import { ArrowDown, ArrowUp, Check, ChevronDown, ChevronRight, Clock, Copy, Lock, Plus, Trash2 } from 'lucide-react';
import {
  MAIN_VERSION_ID, MAX_SITE_FIELD_GROUPS, MAX_SITE_FIELDS, WEEKDAYS, localDate, siteTimeZone, validateSiteFieldGroups, validateSiteFieldValues,
  type FieldDefinition, type FieldType, type SiteFieldError, type SiteFieldGroup, type SiteFields, type Weekday,
} from '@typeroll/shared';
import FieldInput from './FieldInput';
import HistoryPanel from './HistoryPanel';
import TimeZoneNote from './TimeZoneNote';
import { suggestFieldName } from '../lib/block-type-builder';
import { useContentLanguage, useContentT, withContentLabels } from './content-i18n';
import {
  siteFieldTypeLabel, weekdayLabel, MAX_EXCEPTIONS,
  addFieldTo, addUpcomingException, breakProblem, hasBreak, hoursNote, setHoursNote, withoutBreak, duplicateExceptionDates, exceptionOrder, isPastDate, removePastExceptions, addGroup, addOpeningHours, canAddField, canAddGroup, canEditGroup, canMoveField, copyDay,
  countSiteFields, definitionKey, definitionsPutBody, describeProblemPath, describeValue, exceptionRows, fieldNameProblem,
  fieldUsage, groupHasDefinitionErrors, groupIdProblem, groupValues, isOpeningHours, mapDefinitionErrors, mapValueErrors,
  moveFieldAt, moveInList, openingHoursRows, optionsFromText, optionsToText, problemsUnder, reindexKeys, removeException,
  removeFieldAt, removeGroup, setDay, siteFieldNames, suggestGroupId, timeProblem, typeChange, typesAtDepth, updateException,
  updateFieldAt, updateGroup, valuesLostBySave, valuesPatchBody,
  type DayRow, type DefinitionErrors, type ExceptionRow, type FieldPath, type ValueProblem,
} from './site-fields-model';

type Permission = 'read' | 'write' | 'admin';

/** A top-level field marked live updates on the site without a publication. */
export const isLiveField = (field: FieldDefinition): boolean => (field as FieldDefinition & { live?: boolean }).live === true;

interface Props {
  siteId: string;
  /** The version being edited; a non-main version is sent as `?version=`. */
  versionId?: string;
  permission: Permission;
  /** Defining settings pages is design work: an administrator or builder (SiteContext.design). Default: admin permission. */
  canDefine?: boolean;
  /** Server-loaded fields; without them the editor loads them itself. */
  initial?: SiteFields | null;
  /** The site's time zone (`siteTimeZone(settings)`), which opening hours' "today" follows. */
  timeZone?: string;
  /** For tests: the moment "today" is read from (else the browser's clock after loading). */
  now?: Date;
}

interface Problem { kind: 'stale' | 'error'; message: string }
interface SaveResponse extends Partial<Omit<SiteFields, 'updated_at'>> { updated_at?: string | null; site_fields?: SiteFields; error?: string; errors?: SiteFieldError[] }

const EMPTY_ERRORS: DefinitionErrors = { general: [], byKey: new Map() };

/** A text with `{name}` marks filled with elements (code samples, the block's name in bold). */
function rich(text: string, nodes: Record<string, ReactNode>): ReactNode {
  return text.split(/\{([a-z_]+)\}/).map((part, index) => (index % 2 ? <Fragment key={index}>{nodes[part] ?? `{${part}}`}</Fragment> : part));
}

/** The site fields from a response body, whether wrapped or not. */
function readFields(body: SaveResponse): SiteFields | null {
  const source = body.site_fields ?? body;
  return Array.isArray(source.groups) ? { groups: source.groups, values: source.values ?? {}, ...(source.updated_at ? { updated_at: source.updated_at } : {}) } : null;
}

function SiteFieldsEditor({ siteId, versionId, permission, canDefine, initial, timeZone, now }: Props) {
  const t = useContentT();
  const isAdmin = canDefine ?? permission === 'admin';
  const query = versionId && versionId !== MAIN_VERSION_ID ? `?version=${encodeURIComponent(versionId)}` : '';
  const endpoint = `/api/sites/${encodeURIComponent(siteId)}/site-fields${query}`;
  const domId = useId().replace(/[^a-zA-Z0-9_-]/g, '');

  const [saved, setSaved] = useState<SiteFields | null>(initial ?? null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Record<string, unknown>>>({});
  const [active, setActive] = useState<string>('');
  const [mode, setMode] = useState<'values' | 'define' | 'history'>('values');
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [valueErrors, setValueErrors] = useState<Record<string, Map<string, ValueProblem[]>>>({});
  const [notice, setNotice] = useState('');
  // Define mode.
  const [defGroups, setDefGroups] = useState<SiteFieldGroup[]>([]);
  const [defActive, setDefActive] = useState(0);
  const [defErrors, setDefErrors] = useState<DefinitionErrors>(EMPTY_ERRORS);
  const [confirmLoss, setConfirmLoss] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const pendingFocus = useRef<string | null>(null);
  // Today in the site's time zone, read in the browser so hydration matches.
  const [today, setToday] = useState<string | null>(() => (now ? todayIn(timeZone, now) : null));
  useEffect(() => { if (!now) setToday(todayIn(timeZone)); }, [now, timeZone]);

  useEffect(() => {
    if (initial) return;
    let cancelled = false;
    fetch(endpoint)
      .then(async (response) => {
        const body = await response.json().catch(() => ({})) as SaveResponse;
        if (cancelled) return;
        const fields = response.ok ? readFields(body) : null;
        if (!fields) setLoadError(body.error ?? t('content.site_fields.error.load_status', { status: response.status }));
        else setSaved(fields);
      })
      .catch((error) => { if (!cancelled) setLoadError(error instanceof Error ? error.message : t('content.site_fields.error.load')); });
    return () => { cancelled = true; };
  }, [endpoint, initial]);

  const groups = saved?.groups ?? [];
  const values = saved?.values ?? {};

  // The tab follows the address (#group-id) so a reload or a shared link opens it.
  useEffect(() => {
    if (!saved) return;
    const fromHash = typeof window !== 'undefined' ? decodeURIComponent(window.location.hash.slice(1)) : '';
    setActive((current) => (groups.some((group) => group.id === current) ? current
      : groups.some((group) => group.id === fromHash) ? fromHash : groups[0]?.id ?? ''));
  }, [saved]);

  const draftOf = (group: SiteFieldGroup) => drafts[group.id] ?? groupValues(group, values);
  const dirtyGroups = useMemo(() => groups.filter((group) => drafts[group.id]
    && JSON.stringify(drafts[group.id]) !== JSON.stringify(groupValues(group, values))).map((group) => group.id), [groups, drafts, values]);
  const defDirty = mode === 'define' && JSON.stringify(defGroups) !== JSON.stringify(groups);
  const anyDirty = dirtyGroups.length > 0 || defDirty;

  useEffect(() => {
    if (!anyDirty) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [anyDirty]);

  useEffect(() => {
    if (!pendingFocus.current) return;
    document.getElementById(pendingFocus.current)?.focus();
    pendingFocus.current = null;
  });

  function choose(id: string) {
    setActive(id);
    setNotice('');
    if (typeof window !== 'undefined') window.history.replaceState(null, '', `#${encodeURIComponent(id)}`);
  }

  function changeValue(group: SiteFieldGroup, name: string, value: unknown) {
    setDrafts((current) => ({ ...current, [group.id]: { ...(current[group.id] ?? groupValues(group, values)), [name]: value } }));
    setNotice('');
  }

  function adopt(next: SiteFields) {
    setSaved(next);
    setDrafts({});
  }

  async function saveGroup(group: SiteFieldGroup) {
    const draft = draftOf(group);
    const body = valuesPatchBody(group, draft, saved?.updated_at);
    const local = validateSiteFieldValues(groups, body.values, [group.id]);
    if (local.errors.length) {
      setValueErrors((current) => ({ ...current, [group.id]: mapValueErrors(local.errors) }));
      setProblem({ kind: 'error', message: t('content.site_fields.error.group_not_saved', { label: group.label }) });
      return;
    }
    setSaving(true);
    setProblem(null);
    setNotice('');
    try {
      const response = await fetch(endpoint, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const result = await response.json().catch(() => ({})) as SaveResponse;
      if (!response.ok) {
        if (result.errors?.length) setValueErrors((current) => ({ ...current, [group.id]: mapValueErrors(result.errors!) }));
        setProblem(response.status === 409
          ? { kind: 'stale', message: result.error ?? t('content.site_fields.error.stale') }
          : { kind: 'error', message: result.errors?.length ? t('content.site_fields.error.group_not_saved', { label: group.label }) : result.error ?? t('content.site_fields.error.save_status', { status: response.status }) });
        return;
      }
      const next = readFields(result) ?? { groups, values: { ...values, ...groupValues(group, draft) }, updated_at: saved?.updated_at };
      setSaved(next);
      setDrafts((current) => { const copy = { ...current }; delete copy[group.id]; return copy; });
      setValueErrors((current) => { const copy = { ...current }; delete copy[group.id]; return copy; });
      const live = group.fields.filter(isLiveField).length;
      if (live < group.fields.length) announceSaved({ partlyLive: live > 0 });
      setNotice(live === 0 ? t('content.site_fields.notice.saved_publish', { label: group.label })
        : live === group.fields.length ? t('content.site_fields.notice.saved_live', { label: group.label })
        : t('content.site_fields.notice.saved_mixed', { label: group.label }));
    } catch (error) {
      setProblem({ kind: 'error', message: error instanceof Error ? error.message : t('content.site_fields.error.save') });
    } finally {
      setSaving(false);
    }
  }

  async function reload() {
    setProblem(null);
    try {
      const response = await fetch(endpoint);
      const body = await response.json().catch(() => ({})) as SaveResponse;
      const fields = response.ok ? readFields(body) : null;
      if (!fields) { setProblem({ kind: 'error', message: body.error ?? t('content.site_fields.error.reload') }); return; }
      adopt(fields);
      setValueErrors({});
      if (mode === 'define') { setDefGroups(fields.groups); setDefErrors(EMPTY_ERRORS); setConfirmLoss(false); }
      setNotice(t('content.site_fields.notice.reloaded'));
    } catch (error) {
      setProblem({ kind: 'error', message: error instanceof Error ? error.message : t('content.site_fields.error.reload') });
    }
  }

  function startDefining(createFirst = false) {
    const start = createFirst && groups.length === 0 ? addGroup(groups, t('content.site_fields.default.first_page')) : groups;
    setDefGroups(start);
    const index = Math.max(0, groups.findIndex((group) => group.id === active));
    setDefActive(createFirst ? start.length - 1 : index);
    setDefErrors(EMPTY_ERRORS);
    setConfirmLoss(false);
    setOpen(new Set());
    setProblem(null);
    setNotice('');
    setMode('define');
  }

  function stopDefining() {
    setMode('values');
    setDefErrors(EMPTY_ERRORS);
    setProblem(null);
  }

  const lost = mode === 'define' ? valuesLostBySave(groups, defGroups, values) : [];

  async function saveDefinitions() {
    const local = validateSiteFieldGroups(defGroups);
    if (local.errors.length) {
      showDefinitionErrors(local.errors);
      return;
    }
    if (lost.length && !confirmLoss) return;
    setSaving(true);
    setProblem(null);
    try {
      const response = await fetch(endpoint, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(definitionsPutBody(defGroups, saved?.updated_at)) });
      const result = await response.json().catch(() => ({})) as SaveResponse;
      if (!response.ok) {
        if (result.errors?.length) showDefinitionErrors(result.errors);
        else setProblem(response.status === 409
          ? { kind: 'stale', message: result.error ?? t('content.site_fields.error.stale') }
          : { kind: 'error', message: result.error ?? t('content.site_fields.error.save_status', { status: response.status }) });
        return;
      }
      const next = readFields(result) ?? { groups: definitionsPutBody(defGroups, undefined).groups, values, updated_at: saved?.updated_at };
      adopt(next);
      setDefGroups(next.groups);
      setDefErrors(EMPTY_ERRORS);
      setConfirmLoss(false);
      setMode('values');
      const current = next.groups[defActive]?.id ?? next.groups[0]?.id ?? '';
      setActive(current);
      setNotice(t('content.site_fields.notice.definitions_saved'));
      announceSaved();
    } catch (error) {
      setProblem({ kind: 'error', message: error instanceof Error ? error.message : t('content.site_fields.error.save') });
    } finally {
      setSaving(false);
    }
  }

  function showDefinitionErrors(errors: SiteFieldError[]) {
    const mapped = mapDefinitionErrors(errors);
    setDefErrors(mapped);
    // Open the fields with problems and go to the first page that has one.
    setOpen((current) => {
      const next = new Set(current);
      for (const key of mapped.byKey.keys()) {
        const [group, path] = key.split(':');
        if (!path) continue;
        const parts = path.split('.');
        for (let i = 1; i <= parts.length; i++) next.add(`${group}:${parts.slice(0, i).join('.')}`);
      }
      return next;
    });
    const firstGroup = defGroups.findIndex((_, index) => groupHasDefinitionErrors(mapped, index));
    if (firstGroup >= 0) setDefActive(firstGroup);
    setProblem({ kind: 'error', message: t('content.site_fields.error.fields_not_saved') });
  }

  // ─── Rendering ──────────────────────────────────────────────────────

  if (!saved) {
    return (
      <div className="site-fields">
        <Header />
        {loadError ? <p className="sf-error" role="alert">{t('content.site_fields.error.load_detail', { error: loadError })}</p> : <p className="sf-muted">{t('content.site_fields.loading')}</p>}
        <style dangerouslySetInnerHTML={{ __html: SITE_FIELDS_CSS }} />
      </div>
    );
  }

  const problemBox = problem && (
    <div className={`sf-problem sf-problem--${problem.kind}`} role="alert">
      <p>{problem.message}</p>
      {problem.kind === 'stale' && (
        <p className="sf-row">
          <button type="button" className="btn btn--secondary btn--sm" onClick={reload}>{t('content.site_fields.stale.reload')}</button>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => setProblem(null)}>{t('content.site_fields.stale.keep')}</button>
        </p>
      )}
    </div>
  );

  if (mode === 'define') {
    const group = defGroups[defActive];
    return (
      <div className="site-fields">
        <Header>
          <span className="sf-status" role="status">{saving ? t('content.common.saving') : defDirty ? t('content.common.unsaved_changes') : t('content.site_fields.status.no_changes')}</span>
          <button type="button" className="btn btn--ghost btn--sm" disabled={saving} onClick={stopDefining}>{defDirty ? t('content.site_fields.discard') : t('content.common.done')}</button>
          <button type="button" className="btn btn--sm" disabled={saving || !defDirty || (lost.length > 0 && !confirmLoss)} onClick={saveDefinitions}>{t('content.site_fields.define.save')}</button>
        </Header>
        <p className="sf-muted sf-intro">
          {rich(t('content.site_fields.define.intro'), { code: <code>{'{{site.fields.<name>}}'}</code>, block: <strong>{t('content.site_fields.block_name')}</strong> })}
        </p>
        {problemBox}
        {defErrors.general.length > 0 && <ul className="sf-errors">{defErrors.general.map((message) => <li key={message}>{message}</li>)}</ul>}
        {lost.length > 0 && (
          <div className="sf-problem sf-problem--stale" role="alert">
            <p>{t('content.site_fields.define.lost', { count: lost.length, fields: lost.map((field) => `“${field.label}” (${field.name})`).join(', ') })}</p>
            <label className="sf-check"><input type="checkbox" checked={confirmLoss} onChange={(event) => setConfirmLoss(event.target.checked)} /> {t('content.site_fields.define.confirm_loss', { count: lost.length })}</label>
          </div>
        )}
        <div className="sf-tabs" role="tablist" aria-label={t('content.site_fields.pages.label')}>
          {defGroups.map((g, index) => (
            <button key={index} type="button" role="tab" aria-selected={index === defActive} className={index === defActive ? 'is-active' : ''}
              onClick={() => setDefActive(index)}>
              {g.label || g.id || t('content.site_fields.untitled')}{groupHasDefinitionErrors(defErrors, index) && <span className="sf-dot" aria-label={` (${t('content.site_fields.pages.has_problems')})`} />}
            </button>
          ))}
          <button type="button" className="sf-tabs__add" disabled={!canAddGroup(defGroups)}
            title={canAddGroup(defGroups) ? undefined : t('content.site_fields.pages.max', { max: MAX_SITE_FIELD_GROUPS })}
            onClick={() => { setDefGroups(addGroup(defGroups, t('content.site_fields.pages.new'))); setDefActive(defGroups.length); pendingFocus.current = `${domId}-group-label`; }}>
            <Plus size={14} aria-hidden="true" /> {t('content.site_fields.pages.new')}
          </button>
        </div>
        {group ? (
          <GroupDefinition key={defActive} domId={domId} groups={defGroups} groupIndex={defActive} savedNames={new Set(siteFieldNames(groups))} savedGroupIds={new Set(groups.map((g) => g.id))}
            values={values} errors={defErrors} open={open} setOpen={setOpen} pendingFocus={pendingFocus}
            onChange={setDefGroups}
            onRemove={() => { setDefGroups(removeGroup(defGroups, defActive)); setDefActive(Math.max(0, defActive - 1)); setOpen(new Set()); }}
            onMove={(delta) => { setDefGroups(moveInList(defGroups, defActive, defActive + delta)); setDefActive(defActive + delta); setOpen(new Set()); }} />
        ) : (
          <div className="sf-card sf-empty">
            <p>{rich(t('content.site_fields.define.no_pages'), { button: <strong>{t('content.site_fields.pages.new')}</strong> })}</p>
          </div>
        )}
        <style dangerouslySetInnerHTML={{ __html: SITE_FIELDS_CSS }} />
      </div>
    );
  }

  if (mode === 'history') {
    return (
      <div className="site-fields">
        <Header><button type="button" className="btn btn--secondary btn--sm" onClick={() => setMode('values')}>{t('content.site_fields.history.back')}</button></Header>
        <section className="sf-card">
          <h2>{t('content.site_fields.history.title')}</h2>
          <p className="sf-muted sf-small">{t('content.site_fields.history.intro')}</p>
          <HistoryPanel endpoint={`/api/sites/${encodeURIComponent(siteId)}/site-fields/revisions${query}`} />
        </section>
        <style dangerouslySetInnerHTML={{ __html: SITE_FIELDS_CSS }} />
      </div>
    );
  }

  const group = groups.find((g) => g.id === active) ?? groups[0];
  return (
    <div className="site-fields">
      <Header>
        {group && <span className="sf-status" role="status">{saving ? t('content.common.saving') : dirtyGroups.length ? t('content.site_fields.status.unsaved_pages', { count: dirtyGroups.length }) : t('content.site_fields.status.all_saved')}</span>}
        {isAdmin && saved.updated_at && (
          <button type="button" className="btn btn--ghost btn--sm" disabled={dirtyGroups.length > 0}
            title={dirtyGroups.length ? t('content.site_fields.status.save_first') : undefined} onClick={() => { setNotice(''); setProblem(null); setMode('history'); }}>{t('content.site_fields.history.title')}</button>
        )}
        {isAdmin && groups.length > 0 && (
          <button type="button" className="btn btn--secondary btn--sm" disabled={dirtyGroups.length > 0}
            title={dirtyGroups.length ? t('content.site_fields.status.save_first') : undefined} onClick={() => startDefining()}>{t('content.site_fields.define.open')}</button>
        )}
      </Header>
      {problemBox}
      {notice && <p className="sf-notice" role="status"><Check size={16} aria-hidden="true" /> {notice}</p>}
      {groups.length === 0 ? (
        <div className="sf-card sf-empty">
          <h2>{t('content.site_fields.empty.title')}</h2>
          <p>
            {t('content.site_fields.empty.what')}
          </p>
          <p>
            {rich(t('content.site_fields.empty.how'), { code: <code>{'{{site.fields.phone}}'}</code>, block: <strong>{t('content.site_fields.block_name')}</strong>, condition: <code>site.fields.show_booking</code> })}
          </p>
          {isAdmin
            ? <p><button type="button" className="btn" onClick={() => startDefining(true)}><Plus size={16} aria-hidden="true" /> {t('content.site_fields.empty.create')}</button></p>
            : <p className="sf-muted">{t('content.site_fields.empty.admin')}</p>}
        </div>
      ) : (
        <>
          <div className="sf-tabs" role="tablist" aria-label={t('content.site_fields.pages.label')}>
            {groups.map((g) => (
              <button key={g.id} type="button" role="tab" id={`${domId}-tab-${g.id}`} aria-selected={g.id === group!.id}
                aria-controls={`${domId}-panel`} className={g.id === group!.id ? 'is-active' : ''} onClick={() => choose(g.id)}>
                {g.access === 'admin' && <Lock size={13} aria-label={t('content.site_fields.access.admin')} />}
                {g.label}
                {dirtyGroups.includes(g.id) && <span className="sf-dot" aria-label={` (${t('content.site_fields.pages.unsaved')})`} />}
              </button>
            ))}
          </div>
          {group && (
            <GroupValues key={group.id} id={`${domId}-panel`} labelledBy={`${domId}-tab-${group.id}`} siteId={siteId} group={group}
              draft={draftOf(group)} editable={canEditGroup(group, permission)} permission={permission} saving={saving} timeZone={timeZone} today={today}
              dirty={dirtyGroups.includes(group.id)} errors={valueErrors[group.id] ?? new Map()}
              onChange={(name, value) => changeValue(group, name, value)}
              onSave={() => saveGroup(group)}
              onDiscard={() => { setDrafts((current) => { const copy = { ...current }; delete copy[group.id]; return copy; }); setValueErrors((current) => { const copy = { ...current }; delete copy[group.id]; return copy; }); setProblem(null); }} />
          )}
        </>
      )}
      <style dangerouslySetInnerHTML={{ __html: SITE_FIELDS_CSS }} />
    </div>
  );
}

function Header({ children }: { children?: React.ReactNode }) {
  const t = useContentT();
  return (
    <div className="sf-header">
      <div>
        <h1>{t('content.site_fields.title')}</h1>
        <p className="sf-muted">{t('content.site_fields.subtitle')}</p>
      </div>
      {children && <div className="sf-header__actions">{children}</div>}
    </div>
  );
}

// ─── Values ─────────────────────────────────────────────────────────────

function GroupValues({ id, labelledBy, siteId, group, draft, editable, permission, saving, timeZone, today, dirty, errors, onChange, onSave, onDiscard }: {
  id: string; labelledBy: string; siteId: string; group: SiteFieldGroup; draft: Record<string, unknown>; editable: boolean; permission: Permission;
  timeZone?: string; today: string | null;
  saving: boolean; dirty: boolean; errors: Map<string, ValueProblem[]>;
  onChange: (name: string, value: unknown) => void; onSave: () => void; onDiscard: () => void;
}) {
  const t = useContentT();
  const general = errors.get('') ?? [];
  return (
    <section id={id} role="tabpanel" aria-labelledby={labelledBy} className="sf-card sf-panel">
      <div className="sf-panel__head">
        <div>
          <h2>{group.label}</h2>
          {group.description && <p className="sf-muted">{group.description}</p>}
        </div>
        {!editable && (
          <p className="sf-readonly"><Lock size={14} aria-hidden="true" />
            {permission === 'read' ? t('content.site_fields.values.read_only') : t('content.site_fields.values.admin_only')}
          </p>
        )}
      </div>
      {general.length > 0 && <ul className="sf-errors" role="alert">{general.map((problem) => <li key={problem.path + problem.message}>{problem.message}</li>)}</ul>}
      {group.fields.length === 0 && <p className="sf-muted">{t('content.site_fields.values.no_fields')}</p>}
      <div className="sf-fields">
        {group.fields.map((field) => {
          const problems = errors.get(field.name) ?? [];
          const value = draft[field.name];
          return (
            <div key={field.name} className={`sf-field${problems.length ? ' sf-field--error' : ''}`}>
              {isOpeningHours(field)
                ? <OpeningHoursInput siteId={siteId} timeZone={timeZone} today={today} field={field} value={value} disabled={!editable} problems={problems} onChange={(next) => onChange(field.name, next)} />
                : editable
                  ? <FieldInput siteId={siteId} field={field} value={value} onChange={(next) => onChange(field.name, next)} />
                  : <ReadOnlyValue field={field} value={value} />}
              {!isOpeningHours(field) && problems.length > 0 && (
                <ul className="sf-errors" role="alert">
                  {problems.map((problem) => (
                    <li key={problem.path + problem.message}>{problem.path ? `${describeProblemPath(field, problem.path, t)}: ` : ''}{problem.message}</li>
                  ))}
                </ul>
              )}
              {isLiveField(field) && <p className="sf-live-note"><span className="sf-live">{t('content.site_fields.live.badge')}</span> <span className="sf-muted">{t('content.site_fields.live.note')}</span></p>}
              <UsageHint field={field} />
            </div>
          );
        })}
      </div>
      {editable && group.fields.length > 0 && (
        <div className="sf-panel__actions">
          <button type="button" className="btn" disabled={saving || !dirty} onClick={onSave}>{saving ? t('content.common.saving') : t('content.site_fields.values.save', { label: group.label })}</button>
          {dirty && <button type="button" className="btn btn--ghost" disabled={saving} onClick={onDiscard}>{t('content.site_fields.discard')}</button>}
        </div>
      )}
    </section>
  );
}

function ReadOnlyValue({ field, value }: { field: FieldDefinition; value: unknown }) {
  const t = useContentT();
  return (
    <div className="sf-readonly-value">
      <span className="sf-label">{field.label}</span>
      <span>{describeValue(field, value, t)}</span>
    </div>
  );
}

/**
 * A row's break (behind "Add break" until it has one) and, for weekdays, its
 * comment shown to visitors. Date exceptions keep their comment in the row.
 */
function RowExtras({ rowKey, name, row, disabled, breakOpen, setBreakOpen, commentPlaceholder, onChange }: {
  rowKey: string; name: string; row: DayRow | ExceptionRow; disabled: boolean;
  breakOpen: Set<string>; setBreakOpen: React.Dispatch<React.SetStateAction<Set<string>>>;
  /** Given for weekdays: shows the comment input. */
  commentPlaceholder?: string;
  onChange: (patch: Partial<DayRow & ExceptionRow>) => void;
}) {
  const t = useContentT();
  const base = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const open = hasBreak(row) || breakOpen.has(rowKey);
  const toggle = (on: boolean) => setBreakOpen((current) => { const next = new Set(current); if (on) next.add(rowKey); else next.delete(rowKey); return next; });
  return (
    <div className="sf-hours__extras">
      {row.closed ? null : open ? (
        <span className="sf-hours__break" role="group" aria-label={t('content.site_fields.hours.break_on', { name })}>
          <label><span>{t('content.site_fields.hours.break_from')}</span><input id={`${base}-from`} type="time" value={row.break_starts} aria-label={t('content.site_fields.hours.break_from_of', { name })}
            onChange={(event) => onChange({ break_starts: event.target.value })} /></label>
          <label><span>{t('content.site_fields.hours.break_until')}</span><input type="time" value={row.break_ends} aria-label={t('content.site_fields.hours.break_until_of', { name })}
            onChange={(event) => onChange({ break_ends: event.target.value })} /></label>
          {!disabled && <button type="button" className="btn btn--ghost btn--sm" onClick={() => { toggle(false); onChange({ ...withoutBreak }); }}>{t('content.site_fields.hours.remove_break')}</button>}
        </span>
      ) : !disabled && (
        <button type="button" className="btn btn--ghost btn--sm" aria-label={t('content.site_fields.hours.add_break_on', { name })}
          onClick={() => { toggle(true); window.setTimeout(() => document.getElementById(`${base}-from`)?.focus(), 0); }}>
          <Plus size={14} aria-hidden="true" /> {t('content.site_fields.hours.add_break')}
        </button>
      )}
      {commentPlaceholder !== undefined && (
        <label className="sf-hours__comment"><span>{t('content.site_fields.hours.comment')}</span><input value={row.note} maxLength={200} placeholder={commentPlaceholder}
          aria-label={t('content.site_fields.hours.comment_for', { name })} onChange={(event) => onChange({ note: event.target.value })} /></label>
      )}
    </div>
  );
}

/** "Thursday 24 December" in the person's language; English as it always read (en-GB). */
const exceptionDayLabel = (date: string, language = 'en') => {
  const [y, m, d] = date.split('-').map(Number);
  return new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : language, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(y!, m! - 1, d!, 12)));
};
const todayIn = (timeZone: string | undefined, at = new Date()) => {
  try { return localDate(at, timeZone ?? siteTimeZone(undefined)).date; } catch { return localDate(at).date; }
};

function OpeningHoursInput({ siteId, timeZone, today, field, value, disabled, problems, onChange }: {
  siteId: string; timeZone?: string; today: string | null;
  field: FieldDefinition; value: unknown; disabled: boolean; problems: ValueProblem[]; onChange: (value: unknown) => void;
}) {
  const t = useContentT();
  const language = useContentLanguage();
  const base = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const days = openingHoursRows(value);
  const exceptions = exceptionRows(value);
  const own = problems.filter((problem) => !problem.path);
  const rowProblems = (prefix: string) => problemsUnder(problems, prefix).map((problem) => problem.message);
  const weekdays = WEEKDAYS.slice(0, 5) as readonly Weekday[];
  const order = exceptionOrder(value);
  const duplicates = duplicateExceptionDates(value);
  const pastCount = today ? exceptions.filter((row) => isPastDate(row.date, today)).length : 0;
  const focusNew = useRef<string | null>(null);
  const [breakOpen, setBreakOpen] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!focusNew.current) return;
    document.getElementById(focusNew.current)?.focus();
    focusNew.current = null;
  });
  return (
    <fieldset className="sf-hours" disabled={disabled}>
      <legend className="sf-label"><Clock size={14} aria-hidden="true" /> {field.label}{field.required && <span aria-hidden="true"> *</span>}</legend>
      {field.help && <p className="sf-muted sf-small">{field.help}</p>}
      {own.length > 0 && <ul className="sf-errors" role="alert">{own.map((problem) => <li key={problem.message}>{problem.message}</li>)}</ul>}
      <TimeZoneNote siteId={siteId} zone={timeZone ?? siteTimeZone(undefined)} className="sf-muted" />
      <table className="sf-hours__week">
        <caption className="sf-sr">{t('content.site_fields.hours.weekly')}</caption>
        <thead><tr><th scope="col">{t('content.site_fields.hours.day')}</th><th scope="col">{t('content.site_fields.hours.closed')}</th><th scope="col">{t('content.site_fields.hours.opens')}</th><th scope="col">{t('content.site_fields.hours.closes')}</th></tr></thead>
        <tbody>
          {days.map((row, index) => {
            const label = weekdayLabel(row.day, t);
            const messages = [...rowProblems(`days[${index}]`), ...(timeProblem(row, t) ? [timeProblem(row, t)!] : []), ...(breakProblem(row, t) ? [breakProblem(row, t)!] : [])];
            return (
              <Fragment key={row.day}>
              <tr className={messages.length ? 'is-error' : ''}>
                <th scope="row">{label}</th>
                <td data-label="Closed" data-text={t('content.site_fields.hours.closed')}><input type="checkbox" aria-label={t('content.site_fields.hours.day_closed', { day: label })} checked={row.closed}
                  onChange={(event) => onChange(setDay(value, row.day, { closed: event.target.checked }))} /></td>
                <td data-label="Opens" data-text={t('content.site_fields.hours.opens')}><input type="time" aria-label={t('content.site_fields.hours.day_opens', { day: label })} value={row.opens} disabled={row.closed}
                  onChange={(event) => onChange(setDay(value, row.day, { opens: event.target.value }))} /></td>
                <td data-label="Closes" data-text={t('content.site_fields.hours.closes')}><input type="time" aria-label={t('content.site_fields.hours.day_closes', { day: label })} value={row.closes} disabled={row.closed}
                  onChange={(event) => onChange(setDay(value, row.day, { closes: event.target.value }))} /></td>
              </tr>
              <tr className="sf-hours__extra-row"><td colSpan={4} className="sf-hours__extra">
                <RowExtras rowKey={row.day} name={label} row={row} disabled={disabled} breakOpen={breakOpen} setBreakOpen={setBreakOpen}
                  commentPlaceholder={t('content.site_fields.hours.comment_placeholder')} onChange={(patch) => onChange(setDay(value, row.day, patch))} />
              </td></tr>
              {messages.length > 0 && <tr className="sf-hours__note-row"><td className="sf-hours__note" colSpan={4} role="alert">{label}: {messages.join(' · ')}</td></tr>}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      {!disabled && (
        <p className="sf-row">
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => onChange(copyDay(value, 'monday', weekdays.slice(1)))}>{t('content.site_fields.hours.copy_monday')}</button>
        </p>
      )}
      <p className="sf-muted sf-small">{t('content.site_fields.hours.help')}</p>
      <div className="sf-input">
        <label htmlFor={`${base}-note`}>{t('content.site_fields.hours.note')}</label>
        <textarea id={`${base}-note`} rows={2} maxLength={500} value={hoursNote(value)} placeholder={t('content.site_fields.hours.note_placeholder')}
          onChange={(event) => onChange(setHoursNote(value, event.target.value))} />
        <small className="sf-muted">{t('content.site_fields.hours.note_help')}</small>
      </div>

      <h3 className="sf-label" id={`${base}-exceptions`}>{t('content.site_fields.exceptions.title')}</h3>
      <p className="sf-muted sf-small">
        {t('content.site_fields.exceptions.help')}
      </p>
      {exceptions.length === 0 && <p className="sf-muted sf-small">{t('content.site_fields.exceptions.none')}</p>}
      <ol className="sf-hours__exceptions" aria-labelledby={`${base}-exceptions`}>
        {order.map((index, position) => {
          const row = exceptions[index]!;
          const name = row.date || t('content.site_fields.exceptions.new_date', { number: position + 1 });
          const past = today ? isPastDate(row.date, today) : false;
          const twice = !!row.date && duplicates.has(row.date);
          const messages = [
            ...rowProblems(`exceptions[${index}]`),
            ...(timeProblem(row, t) ? [timeProblem(row, t)!] : []),
            ...(breakProblem(row, t) ? [breakProblem(row, t)!] : []),
            ...(twice ? [t('content.site_fields.exceptions.twice', { date: row.date })] : []),
            ...(!row.date ? [t('content.site_fields.exceptions.pick_date')] : []),
          ];
          const id = `${base}-ex-${index}`;
          return (
            <li key={index} className={`${messages.length ? 'is-error' : ''}${past ? ' is-past' : ''}`.trim() || undefined}>
              <label><span>{past ? t('content.site_fields.exceptions.date_past') : t('content.site_fields.exceptions.date')}</span><input id={`${id}-date`} type="date" required value={row.date} aria-label={t('content.site_fields.exceptions.date_of', { name })}
                aria-invalid={twice || !row.date || undefined}
                onChange={(event) => onChange(updateException(value, index, { date: event.target.value }))} /></label>
              {row.date && <span className="sf-hours__weekday">{exceptionDayLabel(row.date, language)}</span>}
              <label className="sf-check"><input type="checkbox" checked={row.closed} aria-label={t('content.site_fields.exceptions.closed_on', { name })}
                onChange={(event) => onChange(updateException(value, index, { closed: event.target.checked }))} /> {t('content.site_fields.hours.closed')}</label>
              <label><span>{t('content.site_fields.hours.opens')}</span><input type="time" value={row.opens} disabled={row.closed} aria-label={t('content.site_fields.exceptions.opens_on', { name })}
                onChange={(event) => onChange(updateException(value, index, { opens: event.target.value }))} /></label>
              <label><span>{t('content.site_fields.hours.closes')}</span><input type="time" value={row.closes} disabled={row.closed} aria-label={t('content.site_fields.exceptions.closes_on', { name })}
                onChange={(event) => onChange(updateException(value, index, { closes: event.target.value }))} /></label>
              <label className="sf-hours__note-input"><span>{t('content.site_fields.exceptions.comment')}</span><input value={row.note} maxLength={200} placeholder={t('content.site_fields.exceptions.comment_placeholder')}
                aria-label={t('content.site_fields.exceptions.comment_on', { name })}
                onChange={(event) => onChange(updateException(value, index, { note: event.target.value }))} /></label>
              {!disabled && <button type="button" className="sf-iconbtn" aria-label={t('content.site_fields.remove_named', { name })} title={t('content.common.remove')} onClick={() => onChange(removeException(value, index))}><Trash2 size={15} aria-hidden="true" /></button>}
              <div className="sf-hours__exception-break">
                <RowExtras rowKey={`ex-${index}`} name={name} row={row} disabled={disabled} breakOpen={breakOpen} setBreakOpen={setBreakOpen}
                  onChange={(patch) => onChange(updateException(value, index, patch))} />
              </div>
              {messages.length > 0 && <p className="sf-error sf-small" role="alert">{messages.join(' · ')}</p>}
            </li>
          );
        })}
      </ol>
      {!disabled && (
        <p className="sf-row">
          <button type="button" className="btn btn--secondary btn--sm" disabled={exceptions.length >= MAX_EXCEPTIONS}
            onClick={() => { onChange(addUpcomingException(value, today ?? todayIn(timeZone))); focusNew.current = `${base}-ex-${exceptions.length}-date`; }}>
            <Plus size={14} aria-hidden="true" /> {t('content.site_fields.exceptions.add')}
          </button>
          {pastCount > 0 && (
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => onChange(removePastExceptions(value, today!))}>
              {t('content.site_fields.exceptions.remove_past', { count: pastCount })}
            </button>
          )}
        </p>
      )}
    </fieldset>
  );
}

/** A control under its label; the notes after the control stay outside the label. */
function Labeled({ label, id, children }: { label: string; id?: string; children: (id: string) => React.ReactNode }) {
  const auto = useId();
  const controlId = id ?? auto;
  return <div className="sf-input"><label htmlFor={controlId}>{label}</label>{children(controlId)}</div>;
}

function UsageHint({ field }: { field: FieldDefinition }) {
  const t = useContentT();
  const usage = fieldUsage(field, t);
  return (
    <div className="sf-usage">
      <code>{usage.placeholder}</code>
      <CopyButton text={usage.placeholder} label={t('content.site_fields.usage.copy', { label: field.label })} />
      {usage.condition && <><span className="sf-muted">{t('content.site_fields.usage.condition')}</span> <code>{usage.condition}</code></>}
      <span className="sf-muted">{usage.hint}</span>
    </div>
  );
}

/** Copy to the clipboard; without the Clipboard API, through a selected text area. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* fall back below */ }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const t = useContentT();
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  return (
    <>
      <button type="button" className="sf-iconbtn" aria-label={label} title={t('content.common.copy')}
        onClick={async () => { setState((await copyText(text)) ? 'copied' : 'failed'); window.setTimeout(() => setState('idle'), 2000); }}>
        {state === 'copied' ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
      </button>
      <span className="sf-sr" aria-live="polite">{state === 'copied' ? t('content.common.copied') : state === 'failed' ? t('content.site_fields.usage.copy_failed') : ''}</span>
      {state === 'failed' && <span className="sf-error sf-small">{t('content.site_fields.usage.copy_manually')}</span>}
    </>
  );
}

// ─── Definitions ────────────────────────────────────────────────────────

export interface DefinitionContext {
  domId: string;
  groups: SiteFieldGroup[];
  groupIndex: number;
  savedNames: Set<string>;
  savedGroupIds: Set<string>;
  values: Record<string, unknown>;
  errors: DefinitionErrors;
  open: Set<string>;
  setOpen: React.Dispatch<React.SetStateAction<Set<string>>>;
  pendingFocus: React.MutableRefObject<string | null>;
  onChange: (groups: SiteFieldGroup[]) => void;
}

/** One settings page in define mode: its title, id, access and fields. Exported for tests. */
export function GroupDefinition(props: DefinitionContext & { onRemove: () => void; onMove: (delta: -1 | 1) => void }) {
  const { domId, groups, groupIndex, values, errors, onChange, onRemove, onMove, setOpen, pendingFocus } = props;
  const t = useContentT();
  const group = groups[groupIndex]!;
  const [confirmRemove, setConfirmRemove] = useState(false);
  const problems = errors.byKey.get(definitionKey(groupIndex)) ?? [];
  const problemOf = (property: string) => problems.filter((problem) => problem.property === property).map((problem) => problem.message);
  const otherIds = groups.filter((_, i) => i !== groupIndex).map((g) => g.id);
  const idProblem = groupIdProblem(group.id, otherIds, t);
  const withValues = group.fields.filter((field) => values[field.name] !== undefined).length;
  const set = (patch: Partial<Omit<SiteFieldGroup, 'fields'>>) => onChange(updateGroup(groups, groupIndex, patch));
  const setFields = (fields: FieldDefinition[]) => onChange(groups.map((g, i) => (i === groupIndex ? { ...g, fields } : g)));
  const totalFields = countSiteFields(groups);

  function add(kind: 'field' | 'hours') {
    const result = kind === 'hours' ? addOpeningHours(groups, groupIndex, t) : addFieldTo(groups, groupIndex, [], { label: t('content.site_fields.default.new_field') });
    onChange(result.groups);
    const key = definitionKey(groupIndex, result.path);
    setOpen((current) => new Set(current).add(key));
    pendingFocus.current = `${domId}-${key}-label`;
  }

  return (
    <section className="sf-card sf-panel" aria-label={t('content.site_fields.define.page_label', { name: group.label || group.id })}>
      <div className="sf-define-grid">
        <Labeled label={t('content.common.title')} id={`${domId}-group-label`}>{() => <>
          <input id={`${domId}-group-label`} value={group.label} maxLength={120} aria-invalid={!group.label.trim()}
            onChange={(event) => {
              const label = event.target.value;
              // A page that is not saved yet takes its id from the title.
              const follows = !props.savedGroupIds.has(group.id) && group.id === suggestGroupId(group.label, otherIds);
              set({ label, ...(follows && label.trim() ? { id: suggestGroupId(label, otherIds) } : {}) });
            }} />
          {[...problemOf('label'), ...(!group.label.trim() ? [t('content.site_fields.problem.page_title')] : [])].slice(0, 1).map((message) => <small key={message} className="sf-error">{message}</small>)}
        </>}</Labeled>
        <Labeled label={t('content.site_fields.define.id')}>{(id) => <>
          <input id={id} value={group.id} spellCheck={false} maxLength={64} aria-invalid={!!idProblem} onChange={(event) => set({ id: event.target.value })} />
          {(idProblem || problemOf('id')[0]) ? <small className="sf-error">{idProblem ?? problemOf('id')[0]}</small> : <small className="sf-muted">{t('content.site_fields.define.id_help')}</small>}
        </>}</Labeled>
        <Labeled label={t('content.site_fields.access.label')}>{(id) => <>
          <select id={id} value={group.access ?? 'editor'} onChange={(event) => set({ access: event.target.value as 'editor' | 'admin' })}>
            <option value="editor">{t('content.site_fields.access.editor')}</option>
            <option value="admin">{t('content.site_fields.access.admin')}</option>
          </select>
        </>}</Labeled>
      </div>
      <Labeled label={t('content.site_fields.define.description')}>{(id) => <>
        <input id={id} value={group.description ?? ''} maxLength={300} placeholder={t('content.site_fields.define.description_placeholder')} onChange={(event) => set({ description: event.target.value })} />
      </>}</Labeled>
      {problems.filter((problem) => !['label', 'id'].includes(problem.property)).map((problem) => <p key={problem.message} className="sf-error">{problem.message}</p>)}

      <div className="sf-section-head">
        <h2>{t('content.site_fields.define.fields')}</h2>
        <span className="sf-muted sf-small">{t('content.site_fields.define.field_count', { total: totalFields, max: MAX_SITE_FIELDS })}</span>
      </div>
      {group.fields.length === 0 && <p className="sf-muted">{t('content.site_fields.define.no_fields')}</p>}
      <FieldList {...props} fields={group.fields} parent={[]} depth={1} setFields={setFields} />
      <p className="sf-row">
        <button type="button" className="btn btn--secondary btn--sm" disabled={!canAddField(groups, [])} onClick={() => add('field')}><Plus size={14} aria-hidden="true" /> {t('content.site_fields.define.add_field')}</button>
        <button type="button" className="btn btn--secondary btn--sm" disabled={!canAddField(groups, [])} onClick={() => add('hours')}><Clock size={14} aria-hidden="true" /> {t('content.site_fields.define.add_hours')}</button>
      </p>

      <div className="sf-define-footer">
        <span className="sf-row">
          <button type="button" className="btn btn--ghost btn--sm" disabled={groupIndex === 0} onClick={() => onMove(-1)}><ArrowUp size={14} aria-hidden="true" /> {t('content.site_fields.define.move_earlier')}</button>
          <button type="button" className="btn btn--ghost btn--sm" disabled={groupIndex === groups.length - 1} onClick={() => onMove(1)}><ArrowDown size={14} aria-hidden="true" /> {t('content.site_fields.define.move_later')}</button>
        </span>
        {!confirmRemove ? (
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => setConfirmRemove(true)}><Trash2 size={14} aria-hidden="true" /> {t('content.site_fields.define.delete_page_open')}</button>
        ) : (
          <div className="sf-confirm" role="group" aria-label={t('content.site_fields.define.delete_page_confirm')}>
            <p>{t('content.site_fields.define.delete_page_question', { count: group.fields.length, name: group.label || group.id })}{withValues ? ` ${t('content.site_fields.define.delete_page_values', { count: withValues })}` : ''}</p>
            <span className="sf-row">
              <button type="button" className="btn btn--danger btn--sm" onClick={() => { setConfirmRemove(false); onRemove(); }}>{t('content.site_fields.define.delete_page')}</button>
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => setConfirmRemove(false)}>{t('content.common.cancel')}</button>
            </span>
          </div>
        )}
      </div>
    </section>
  );
}

function FieldList(props: DefinitionContext & { fields: FieldDefinition[]; parent: FieldPath; depth: number; setFields: (fields: FieldDefinition[]) => void }) {
  const { fields, parent, depth, groupIndex, setOpen, setFields } = props;
  const group = props.groups[groupIndex]!;
  const list = fields;
  return (
    <ol className={`sf-deflist${depth > 1 ? ' sf-deflist--nested' : ''}`}>
      {list.map((field, index) => {
        const path = [...parent, index];
        return (
          <FieldCard key={`${definitionKey(groupIndex, path)}`} {...props} field={field} path={path} depth={depth}
            siblings={list}
            onMove={(delta) => {
              setFields(moveFieldAt(group.fields, path, delta));
              setOpen((current) => reindexKeys(current, groupIndex, parent, (i) => (i === index ? index + delta : i === index + delta ? index : i)));
            }}
            onRemove={() => {
              setFields(removeFieldAt(group.fields, path));
              setOpen((current) => reindexKeys(current, groupIndex, parent, (i) => (i === index ? null : i > index ? i - 1 : i)));
            }} />
        );
      })}
    </ol>
  );
}

function FieldCard(props: DefinitionContext & {
  field: FieldDefinition; path: FieldPath; depth: number; siblings: FieldDefinition[];
  setFields: (fields: FieldDefinition[]) => void; onMove: (delta: -1 | 1) => void; onRemove: () => void;
}) {
  const { domId, groups, groupIndex, field, path, depth, siblings, savedNames, values, errors, open, setOpen, setFields, onMove, onRemove, pendingFocus } = props;
  const t = useContentT();
  const group = groups[groupIndex]!;
  const key = definitionKey(groupIndex, path);
  const controlId = `${domId}-${key}`;
  const expanded = open.has(key);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const problems = errors.byKey.get(key) ?? [];
  const problemOf = (property: string) => problems.filter((problem) => problem.property === property).map((problem) => problem.message);
  const topLevel = path.length === 1;
  const taken = topLevel
    ? groups.flatMap((g, gi) => g.fields.filter((_, fi) => !(gi === groupIndex && fi === path[0])).map((f) => f.name))
    : siblings.filter((other) => other !== field).map((other) => other.name);
  const nameProblem = fieldNameProblem(field.name, taken, t);
  const hours = isOpeningHours(field);
  const isGroup = (field.type === 'array' || field.type === 'object') && !hours;
  const holdsValue = topLevel && savedNames.has(field.name) && values[field.name] !== undefined;
  const set = (patch: Partial<FieldDefinition>) => setFields(updateFieldAt(group.fields, path, patch));
  const toggle = () => setOpen((current) => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next; });

  function setLabel(label: string) {
    // A field that is not saved yet takes its name from the label.
    const savedTop = savedNames.has(group.fields[path[0]!]?.name ?? '');
    const derived = !savedTop && field.name === suggestFieldName(field.label, taken);
    set({ label, ...(derived && label.trim() ? { name: suggestFieldName(label, taken) } : {}) });
  }

  function addChild() {
    const children = field.fields ?? [];
    const label = t('content.site_fields.default.new_field');
    const name = suggestFieldName(label, children.map((child) => child.name));
    set({ fields: [...children, { name, type: 'text', label }] });
    const childKey = definitionKey(groupIndex, [...path, children.length]);
    setOpen((current) => new Set(current).add(childKey));
    pendingFocus.current = `${domId}-${childKey}-label`;
  }

  const meta = `${field.name} · ${hours ? t('content.site_fields.opening_hours') : siteFieldTypeLabel(field.type, t)}${field.required ? ` · ${t('content.common.required')}` : ''}${topLevel && isLiveField(field) ? ` · ${t('content.site_fields.live.meta')}` : ''}`;
  return (
    <li className={`sf-defcard${problems.length ? ' sf-defcard--error' : ''}`}>
      <div className="sf-defcard__head">
        <button type="button" className="sf-defcard__toggle" aria-expanded={expanded} aria-controls={`${controlId}-body`} onClick={toggle}>
          {expanded ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />}
          <span className="sf-defcard__text"><span>{field.label || field.name || t('content.site_fields.field.untitled')}</span><span className="sf-muted sf-small">{meta}</span></span>
        </button>
        <span className="sf-defcard__actions">
          <button type="button" className="sf-iconbtn" aria-label={t('content.site_fields.field.move_up', { label: field.label })} title={t('content.common.move_up')} disabled={!canMoveField(group.fields, path, -1)} onClick={() => onMove(-1)}><ArrowUp size={15} aria-hidden="true" /></button>
          <button type="button" className="sf-iconbtn" aria-label={t('content.site_fields.field.move_down', { label: field.label })} title={t('content.common.move_down')} disabled={!canMoveField(group.fields, path, 1)} onClick={() => onMove(1)}><ArrowDown size={15} aria-hidden="true" /></button>
          <button type="button" className="sf-iconbtn" aria-label={t('content.site_fields.remove_named', { name: field.label })} title={t('content.common.remove')} onClick={() => setConfirmRemove(true)}><Trash2 size={15} aria-hidden="true" /></button>
        </span>
      </div>
      {confirmRemove && (
        <div className="sf-confirm" role="group" aria-label={t('content.site_fields.field.remove_confirm', { label: field.label })}>
          <p>{t('content.site_fields.field.remove_question', { label: field.label })}{holdsValue ? ` ${t('content.site_fields.field.remove_value')}` : topLevel ? '' : ` ${t('content.site_fields.field.remove_nested')}`}</p>
          <span className="sf-row">
            <button type="button" className="btn btn--danger btn--sm" onClick={() => { setConfirmRemove(false); onRemove(); }}>{t('content.site_fields.field.remove')}</button>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setConfirmRemove(false)}>{t('content.common.cancel')}</button>
          </span>
        </div>
      )}
      {!expanded && problems.length > 0 && <p className="sf-error sf-small sf-defcard__summary">{problems[0]!.message}</p>}
      {expanded && (
        <div id={`${controlId}-body`} className="sf-defcard__body">
          <div className="sf-define-grid">
            <Labeled label={t('content.common.label')} id={`${controlId}-label`}>{() => <>
              <input id={`${controlId}-label`} value={field.label} maxLength={120} aria-invalid={!field.label.trim()} onChange={(event) => setLabel(event.target.value)} />
              {problemOf('label').map((message) => <small key={message} className="sf-error">{message}</small>)}
            </>}</Labeled>
            <Labeled label={t('content.common.name')}>{(id) => <>
              <input id={id} value={field.name} spellCheck={false} maxLength={64} aria-invalid={!!nameProblem} onChange={(event) => set({ name: event.target.value })} />
              {nameProblem || problemOf('name')[0]
                ? <small className="sf-error">{nameProblem ?? problemOf('name')[0]}</small>
                : <small className="sf-muted">{holdsValue ? t('content.site_fields.field.name_rename') : t('content.site_fields.field.name_help')}</small>}
            </>}</Labeled>
            {hours ? (
              <div className="sf-input"><span>{t('content.common.type')}</span><p className="sf-muted sf-small">{t('content.site_fields.field.hours_type')}</p></div>
            ) : (
              <Labeled label={t('content.common.type')}>{(id) => <>
                <select id={id} value={field.type} onChange={(event) => set(typeChange(field, event.target.value as FieldType, t))}>
                  {typesAtDepth(depth).map((type) => <option key={type} value={type}>{siteFieldTypeLabel(type, t)}</option>)}
                </select>
                {problemOf('type').map((message) => <small key={message} className="sf-error">{message}</small>)}
              </>}</Labeled>
            )}
          </div>
          <Labeled label={t('content.site_fields.field.help')}>{(id) => <>
            <input id={id} value={field.help ?? ''} maxLength={300} placeholder={t('content.site_fields.field.help_placeholder')} onChange={(event) => set({ help: event.target.value })} />
          </>}</Labeled>
          <label className="sf-check"><input type="checkbox" checked={!!field.required} onChange={(event) => set({ required: event.target.checked || undefined })} /> {t('content.site_fields.field.required')}</label>
          {topLevel && (
            <div className="sf-input">
              <label className="sf-check"><input type="checkbox" checked={isLiveField(field)} aria-describedby={`${controlId}-live-help`}
                onChange={(event) => set({ live: event.target.checked || undefined } as Partial<FieldDefinition>)} /> {t('content.site_fields.live.option')}</label>
              <small id={`${controlId}-live-help`} className="sf-muted">{rich(t('content.site_fields.live.help'), { block: <strong>{t('content.site_fields.block_name')}</strong> })}</small>
            </div>
          )}
          {['text', 'textarea', 'url', 'email', 'number'].includes(field.type) && (
            <Labeled label={t('content.site_fields.field.placeholder')}>{(id) => <>
              <input id={id} value={field.placeholder ?? ''} maxLength={120} onChange={(event) => set({ placeholder: event.target.value })} />
            </>}</Labeled>
          )}
          {field.type === 'number' && (
            <div className="sf-define-grid">
              <Labeled label={t('content.site_fields.field.min')}>{(id) => <><input id={id} type="number" value={field.min ?? ''} onChange={(event) => set({ min: event.target.value === '' ? undefined : Number(event.target.value) })} /></>}</Labeled>
              <Labeled label={t('content.site_fields.field.max')}>{(id) => <><input id={id} type="number" value={field.max ?? ''} onChange={(event) => set({ max: event.target.value === '' ? undefined : Number(event.target.value) })} /></>}</Labeled>
            </div>
          )}
          {(field.type === 'select' || field.type === 'multiselect') && <OptionsInput field={field} problems={problemOf('options')} onChange={(options, labels) => set({ options, option_labels: labels })} />}
          {field.type === 'array' && !hours && (
            <div className="sf-define-grid">
              <Labeled label={t('content.site_fields.field.item_title')}>{(id) => <>
                <select id={id} value={field.item_label ?? ''} onChange={(event) => set({ item_label: event.target.value || undefined })}>
                  <option value="">{t('content.site_fields.field.item_title_first')}</option>
                  {(field.fields ?? []).map((child) => <option key={child.name} value={child.name}>{child.label}</option>)}
                </select>
              </>}</Labeled>
              <Labeled label={t('content.site_fields.field.min_items')}>{(id) => <><input id={id} type="number" min={0} max={500} value={field.min_items ?? ''} onChange={(event) => set({ min_items: event.target.value === '' ? undefined : Number(event.target.value) })} /></>}</Labeled>
              <Labeled label={t('content.site_fields.field.max_items')}>{(id) => <><input id={id} type="number" min={0} max={500} value={field.max_items ?? ''} onChange={(event) => set({ max_items: event.target.value === '' ? undefined : Number(event.target.value) })} /></>}</Labeled>
            </div>
          )}
          {isGroup && (
            <div className="sf-subfields">
              <h3 className="sf-label">{field.type === 'array' ? t('content.site_fields.field.item_fields') : t('content.site_fields.field.group_fields')}</h3>
              {problemOf('fields').map((message) => <p key={message} className="sf-error sf-small">{message}</p>)}
              <FieldList {...props} fields={field.fields ?? []} parent={path} depth={depth + 1} />
              <button type="button" className="btn btn--secondary btn--sm" onClick={addChild}><Plus size={14} aria-hidden="true" /> {field.type === 'array' ? t('content.site_fields.field.add_to_item') : t('content.site_fields.field.add_to_group')}</button>
            </div>
          )}
          {problems.filter((problem) => !['label', 'name', 'type', 'options', 'fields'].includes(problem.property)).map((problem) => <p key={problem.message} className="sf-error sf-small">{problem.message}</p>)}
          {topLevel && <UsageHint field={field} />}
        </div>
      )}
    </li>
  );
}

function OptionsInput({ field, problems, onChange }: { field: FieldDefinition; problems: string[]; onChange: (options: string[], labels: string[] | undefined) => void }) {
  const t = useContentT();
  const id = useId();
  const [text, setText] = useState(() => optionsToText(field));
  return (
    <div className="sf-input">
      <label htmlFor={id}>{t('content.site_fields.field.options')}</label>
      <textarea id={id} rows={4} value={text} spellCheck={false} aria-describedby={`${id}-help`}
        onChange={(event) => { setText(event.target.value); const parsed = optionsFromText(event.target.value); onChange(parsed.options, parsed.labels); }} />
      <small id={`${id}-help`} className="sf-muted">{rich(t('content.site_fields.field.options_help'), { code: <code>{t('content.site_fields.field.options_example')}</code> })}</small>
      {problems.map((message) => <small key={message} className="sf-error">{message}</small>)}
    </div>
  );
}

export default withContentLabels(SiteFieldsEditor);

// Dark surface like the page editor and block builder, which the shared field
// inputs are made for. Every text colour keeps at least 4.5:1 against its
// background. Raw text: React would escape the attribute selectors' quotes.
const SITE_FIELDS_CSS = `
.site-fields {
  display: grid; gap: 1rem; min-width: 0; max-width: 1100px; padding: 1.25rem; border-radius: var(--radius-lg);
  background: #0f0f12; color: #e4e4e7; color-scheme: dark;
  --color-text: #fafafa; --color-text-muted: #c4c4cc; --color-border: #3a3a42; --color-surface: #1f1f23; --color-bg: #18181b;
  --color-primary: #4f46e5; --color-primary-hover: #4338ca; --color-danger: #ef4444;
}
.site-fields :where(input:not([type="checkbox"], [type="radio"]), textarea, select) {
  background-color: #1f1f23; color: #fafafa; border: 1px solid #3a3a42; border-radius: 6px; padding: .45rem .6rem; font-size: .9rem; min-width: 0; max-width: 100%;
}
.site-fields :where(input, textarea)::placeholder { color: #a1a1aa; opacity: 1; }
.site-fields :where(input, textarea, select):disabled { opacity: .55; }
.site-fields :where(button, a, input, select, textarea, summary):focus-visible { outline: 2px solid #a5b4fc; outline-offset: 2px; }
.site-fields a { color: #a5b4fc; }
.site-fields code { font-family: var(--font-mono); font-size: .82em; background: #27272a; color: #f4f4f5; padding: 1px 5px; border-radius: 4px; overflow-wrap: anywhere; }
.site-fields .btn--secondary { background: #27272a; color: #f4f4f5; border: 1px solid #52525b; }
.site-fields .btn--secondary:hover { background: #3f3f46; }
.site-fields .btn--ghost { color: #e4e4e7; }
.site-fields .btn--ghost:hover { background: #27272a; }
.site-fields .btn--sm { min-height: 36px; }
.site-fields h1 { font-size: 1.5rem; color: #fafafa; }
.site-fields h2 { font-size: 1.05rem; color: #fafafa; }
.sf-header { display: flex; align-items: flex-start; justify-content: space-between; gap: .75rem 1rem; flex-wrap: wrap; }
.sf-header__actions { display: flex; align-items: center; gap: .5rem; flex-wrap: wrap; }
.sf-status { font-size: .875rem; color: #c4c4cc; }
.sf-intro { max-width: 760px; }
.sf-muted { color: #c4c4cc; }
.sf-small { font-size: .82rem; }
.sf-label { display: inline-flex; align-items: center; gap: 6px; font-size: .875rem; font-weight: 600; color: #fafafa; }
.sf-row { display: flex; align-items: center; gap: .5rem; flex-wrap: wrap; }
.sf-card { background: #161618; border: 1px solid #2a2a30; border-radius: 10px; padding: 1rem; min-width: 0; }
.sf-empty { display: grid; gap: .75rem; max-width: 760px; }
.sf-panel { display: grid; gap: 1rem; }
.sf-panel__head { display: flex; justify-content: space-between; align-items: flex-start; gap: .5rem 1rem; flex-wrap: wrap; }
.sf-panel__actions { display: flex; gap: .5rem; flex-wrap: wrap; padding-top: .75rem; border-top: 1px solid #2a2a30; position: sticky; bottom: 0; background: #161618; }
.sf-readonly { display: inline-flex; align-items: center; gap: 6px; font-size: .85rem; color: #fcd34d; }
.sf-readonly-value { display: grid; gap: 2px; }
.sf-fields { display: grid; gap: .5rem; }
.sf-field { display: grid; gap: .35rem; padding: .75rem; border: 1px solid #2a2a30; border-radius: 8px; min-width: 0; }
.sf-field--error { border-color: #ef4444; }
.sf-live { display: inline-block; font-size: .72rem; font-weight: 600; padding: 0 8px; border-radius: 999px; border: 1px solid #166534; background: #052e16; color: #bbf7d0; }
.sf-live-note { display: flex; flex-wrap: wrap; align-items: center; gap: .25rem .5rem; margin: 0; font-size: .78rem; }
.sf-usage { display: flex; flex-wrap: wrap; align-items: center; gap: .25rem .5rem; font-size: .78rem; }
.sf-tabs { display: flex; flex-wrap: wrap; gap: 4px; border-bottom: 1px solid #3a3a42; }
.sf-tabs button { display: inline-flex; align-items: center; gap: 6px; min-height: 40px; padding: .45rem .75rem; background: none; border: 0; border-bottom: 2px solid transparent; margin-bottom: -1px; color: #c4c4cc; font-weight: 500; cursor: pointer; }
.sf-tabs button.is-active { color: #fafafa; border-bottom-color: #818cf8; }
.sf-tabs button:hover:not(:disabled) { color: #fafafa; }
.sf-tabs__add { color: #a5b4fc !important; }
.sf-tabs button:disabled { opacity: .5; cursor: not-allowed; }
.sf-dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: #fbbf24; }
.sf-notice { display: flex; align-items: center; gap: .5rem; padding: .6rem .85rem; border-radius: 8px; background: #052e16; border: 1px solid #166534; color: #bbf7d0; }
.sf-problem { padding: .75rem 1rem; border-radius: 8px; border: 1px solid #ef4444; background: #2a1215; color: #fecaca; display: grid; gap: .5rem; }
.sf-problem--stale { border-color: #f59e0b; background: #2a1f0b; color: #fde68a; }
.sf-error { color: #fca5a5; }
.sf-errors { margin: 0; padding-left: 1.25rem; color: #fca5a5; font-size: .85rem; }
.sf-check { display: inline-flex; align-items: center; gap: .5rem; min-height: 36px; cursor: pointer; }
.sf-check input { width: 18px; height: 18px; }
.sf-iconbtn { display: inline-grid; place-items: center; width: 32px; height: 32px; padding: 0; border: 1px solid transparent; border-radius: 6px; background: none; color: #e4e4e7; cursor: pointer; }
.sf-iconbtn:hover:not(:disabled) { border-color: #52525b; background: #27272a; }
.sf-iconbtn:disabled { color: #71717a; cursor: not-allowed; }
.sf-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.sf-hours { border: 0; padding: 0; margin: 0; min-width: 0; display: grid; gap: .5rem; }
.sf-hours legend { padding: 0; margin-bottom: .35rem; }
.sf-hours__week { border-collapse: collapse; width: 100%; max-width: 560px; }
.sf-hours__week th, .sf-hours__week td { text-align: left; padding: .3rem .5rem .3rem 0; font-size: .875rem; }
.sf-hours__week thead th { color: #c4c4cc; font-weight: 500; font-size: .78rem; }
.sf-hours__week tbody th { font-weight: 500; color: #fafafa; }
.sf-hours__week input[type="time"] { width: 8rem; }
.sf-hours__week input[type="checkbox"] { width: 18px; height: 18px; }
.sf-hours__week tr.is-error th { color: #fca5a5; }
.sf-hours__note { color: #fca5a5; font-size: .8rem; }
.sf-hours__exceptions { list-style: none; margin: 0; padding: 0; display: grid; gap: .5rem; }
.sf-hours__exceptions li { display: flex; flex-wrap: wrap; align-items: flex-end; gap: .5rem .75rem; padding: .6rem; border: 1px solid #2a2a30; border-radius: 8px; }
.sf-hours__exceptions li.is-error { border-color: #ef4444; }
.sf-hours__exceptions li.is-past { opacity: .62; border-style: dashed; }
.sf-hours__exceptions li.is-past:focus-within { opacity: 1; }
.sf-hours__week .sf-hours__extra-row td { padding-top: 0; }
.sf-hours__extras { display: flex; flex-wrap: wrap; align-items: flex-end; gap: .35rem .75rem; padding-bottom: .4rem; border-bottom: 1px solid #2a2a30; }
.sf-hours__break { display: inline-flex; flex-wrap: wrap; align-items: flex-end; gap: .35rem .5rem; }
.sf-hours__break label, .sf-hours__comment { display: grid; gap: 2px; font-size: .78rem; color: #c4c4cc; }
.sf-hours__break input[type="time"] { width: 8rem; }
.sf-hours__comment { flex: 1 1 14rem; min-width: 0; }
.sf-hours__exception-break { flex-basis: 100%; }
.sf-hours__exception-break .sf-hours__extras { border-bottom: 0; padding-bottom: 0; }
.sf-hours__weekday { align-self: center; font-size: .82rem; color: #e4e4e7; min-width: 9rem; }
.sf-hours__exceptions label:not(.sf-check) { display: grid; gap: 2px; font-size: .78rem; color: #c4c4cc; }
.sf-hours__exceptions input[type="time"] { width: 8rem; }
.sf-hours__note-input { flex: 1 1 10rem; }
.sf-hours__exceptions p { flex-basis: 100%; margin: 0; }
.sf-input { display: grid; gap: 4px; align-content: start; min-width: 0; font-size: .85rem; }
.sf-input > span, .sf-input > label { color: #e4e4e7; font-weight: 500; }
.sf-input input, .sf-input select, .sf-input textarea { width: 100%; }
.sf-input small { font-size: .78rem; }
.sf-define-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr)); gap: .75rem; }
.sf-section-head { display: flex; justify-content: space-between; align-items: baseline; gap: .5rem; flex-wrap: wrap; padding-top: .5rem; border-top: 1px solid #2a2a30; }
.sf-deflist { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
.sf-deflist--nested { margin-left: .25rem; padding-left: .75rem; border-left: 2px solid #3a3a42; }
.sf-defcard { border: 1px solid #3a3a42; border-radius: 8px; background: #18181b; min-width: 0; }
.sf-defcard--error { border-color: #ef4444; }
.sf-defcard__head { display: flex; align-items: center; gap: 2px; padding: 2px 4px; flex-wrap: wrap; }
.sf-defcard__toggle { flex: 1 1 12rem; min-width: 0; display: flex; align-items: center; gap: 6px; min-height: 44px; padding: 4px; border: 0; background: none; color: #fafafa; text-align: left; cursor: pointer; border-radius: 4px; }
.sf-defcard__text { display: grid; min-width: 0; }
.sf-defcard__text > span { overflow-wrap: anywhere; }
.sf-defcard__actions { display: inline-flex; gap: 2px; margin-left: auto; }
.sf-defcard__summary { margin: 0 .75rem .5rem; }
.sf-defcard__body { display: grid; gap: .75rem; padding: .75rem; border-top: 1px solid #3a3a42; }
.sf-subfields { display: grid; gap: .5rem; justify-items: start; }
.sf-subfields > ol { width: 100%; }
.sf-confirm { display: grid; gap: .5rem; padding: .6rem .75rem; margin: 0 .25rem .25rem; border: 1px solid #f59e0b; border-radius: 8px; background: #2a1f0b; color: #fde68a; }
.sf-define-footer { display: flex; justify-content: space-between; align-items: flex-start; gap: .75rem; flex-wrap: wrap; padding-top: .75rem; border-top: 1px solid #2a2a30; }
@media (max-width: 640px) {
  .site-fields { padding: .85rem; border-radius: 8px; }
  .sf-card { padding: .75rem; }
  .sf-hours__week thead { display: none; }
  .sf-hours__week, .sf-hours__week tbody { display: block; width: 100%; }
  .sf-hours__week tr { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .35rem .5rem; padding: .5rem 0; border-top: 1px solid #2a2a30; }
  .sf-hours__week tr.sf-hours__note-row, .sf-hours__week tr.sf-hours__extra-row { border-top: 0; padding-top: 0; }
  .sf-hours__week td.sf-hours__extra { grid-column: 1 / -1; }
  .sf-hours__break { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); width: 100%; }
  .sf-hours__break input[type="time"] { width: 100%; min-height: 40px; }
  .sf-hours__break .btn { grid-column: 1 / -1; justify-self: start; }
  .sf-hours__week th, .sf-hours__week td { padding: 0; min-width: 0; }
  .sf-hours__week tbody th, .sf-hours__week td[data-label="Closed"], .sf-hours__note { grid-column: 1 / -1; }
  .sf-hours__week td[data-label="Closed"] { display: flex; align-items: center; gap: .5rem; font-size: .8rem; color: #c4c4cc; }
  .sf-hours__week td[data-label="Closed"]::before { content: attr(data-text); order: 2; }
  .sf-hours__week td[data-label="Opens"], .sf-hours__week td[data-label="Closes"] { display: grid; gap: 2px; font-size: .78rem; color: #c4c4cc; }
  .sf-hours__week td[data-label="Opens"]::before, .sf-hours__week td[data-label="Closes"]::before { content: attr(data-text); }
  .sf-hours__week input[type="time"], .sf-hours__exceptions input:not([type="checkbox"]) { width: 100%; min-width: 0; min-height: 40px; }
  .sf-hours__exceptions li { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: end; }
  .sf-hours__exceptions label:not(.sf-check) { min-width: 0; }
  .sf-hours__note-input, .sf-hours__exceptions li > label:first-child { grid-column: 1 / -1; }
  .sf-hours__exceptions .sf-iconbtn { justify-self: end; grid-column: 2; }
  .sf-hours__exceptions p { grid-column: 1 / -1; }
  .sf-iconbtn { width: 44px; height: 44px; }
  .sf-panel__actions .btn { flex: 1 1 auto; justify-content: center; }
}
`;
