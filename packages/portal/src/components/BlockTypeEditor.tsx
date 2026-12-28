// One site block type in the builder. Tabs:
//   Fields  — the schema (BlockTypeFieldsEditor)
//   Blocks  — composed types: the block tree and its bindings (BlockTypeCompositionEditor)
//   Markup  — template types: the template (BlockTypeMarkupEditor)
//   CSS     — the block's own stylesheet, scoped to the block
//   Preview — the server preview at three widths, with editable sample content
//   Usage   — pages, templates and global blocks placing it
//   JSON    — the full definition as the API takes it
//
// The shared validator (via the validate endpoint) checks the draft as it
// changes; saving validates again, and errors block the save. Removing or
// renaming fields that placed blocks use answers 409; the impact panel then
// maps old fields to new ones or confirms the data loss.

import { useEffect, useMemo, useState } from 'react';
import { announceSaved } from './saved-notice';
import type { BlockType, BlockTypeProblem, FieldDefinition } from '@typeroll/shared';
import { AlertTriangle, Save, Trash2 } from 'lucide-react';
import BlockTypeFieldsEditor from './BlockTypeFieldsEditor';
import BlockTypeCompositionEditor from './BlockTypeCompositionEditor';
import BlockTypeMarkupEditor from './BlockTypeMarkupEditor';
import BlockTypePreview from './BlockTypePreview';
import CustomCssEditor from './CustomCssEditor';
import {
  blockTypeMode, compositionCssHints, detectRenames, renameBindings, schemaChanges, siblingPaths, suggestTypeName, templateCssHints, writableDefinition,
} from '../lib/block-type-builder';
import type { BlockTypeUsage } from '../lib/block-type-usage';
import type { BlockTypeImpact, ImpactUsage } from '../lib/block-type-migration';
import { confirmInPage } from '../lib/confirm-dialog';
import { englishContent, useContentT, type ContentKey } from './content-i18n';
import { knownMessages } from '../i18n/message-patterns';

/** What the block type validator (shared block-type-definition.ts) says in English, by the catalog text that translates it. */
const sayProblem = knownMessages({
  'content.block_types.problem.icon_in_link': englishContent('content.block_types.problem.icon_in_link'),
} as const);
import { dangerQuestion, rich } from './template-rich-text';

type Tab = 'fields' | 'blocks' | 'markup' | 'css' | 'preview' | 'usage' | 'json';
const CATEGORIES = ['content', 'layout', 'media', 'custom'] as const;

interface Props {
  siteId: string;
  /** The saved type, or null while creating one. */
  saved: BlockType | null;
  /** The starting definition while creating. */
  initial: Partial<BlockType>;
  /** Core and site block types, for the composition and its library. */
  registry: Map<string, BlockType>;
  renderVersion?: number;
  /** A message to start with, e.g. after the type was created. */
  notice?: string;
  onSaved: (type: BlockType) => void;
  onDeleted: (id: string) => void;
}

interface Impact {
  error: string;
  /** Places whose data the change would drop (from the server's impact report). */
  usages: ImpactUsage[];
  /** Old field paths that no longer exist, or changed type. */
  removed: string[];
  retyped: string[];
  /** New field paths, offered as rename targets. */
  added: string[];
}

function tabFor(path: string): Tab | null {
  if (path.startsWith('/schema') || path.startsWith('/renames')) return 'fields';
  if (path.startsWith('/composition')) return 'blocks';
  if (path.startsWith('/template')) return 'markup';
  if (path.startsWith('/styles')) return 'css';
  return null;
}


function usageHref(siteId: string, usage: ImpactUsage): string | null {
  const id = encodeURIComponent(usage.id);
  if (usage.kind === 'page' || usage.kind === 'page_draft') return `/app/sites/${siteId}/pages/${id}`;
  if (usage.kind === 'partial' || usage.kind === 'partial_draft') return `/app/sites/${siteId}/partials/${id}`;
  if (usage.kind === 'page_template') return `/app/sites/${siteId}/templates/${id}`;
  if (usage.kind === 'block_type') return `/app/sites/${siteId}/blocks?type=${id}`;
  return null;
}

export default function BlockTypeEditor({ siteId, saved, initial, registry, renderVersion, notice, onSaved, onDeleted }: Props) {
  const t = useContentT();
  const isNew = !saved;
  const [draft, setDraft] = useState<Partial<BlockType>>(() => structuredClone(saved ?? initial));
  const mode = blockTypeMode(draft);
  const [tab, setTab] = useState<Tab>(isNew ? (mode === 'composed' ? 'blocks' : 'markup') : 'fields');
  const [reported, setProblems] = useState<BlockTypeProblem[]>([]);
  // The validator's answers come translated from the API; a text it has no words for yet is said here when the catalog has it.
  const problems = useMemo(() => reported.map(problem => ({ ...problem, message: sayProblem(problem.message, t) })), [reported, t]);
  const [status, setStatus] = useState<{ kind: 'idle' | 'saving' | 'saved' | 'error'; message?: string }>(notice ? { kind: 'saved', message: notice } : { kind: 'idle' });
  const [impact, setImpact] = useState<Impact | null>(null);
  const [renames, setRenames] = useState<Record<string, string>>({});
  const [jsEnabled, setJsEnabled] = useState(!!saved?.script);
  const [usage, setUsage] = useState<BlockTypeUsage | null>(null);
  const [jsonText, setJsonText] = useState('');
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [nameTouched, setNameTouched] = useState(!isNew);

  const set = <K extends keyof BlockType>(key: K, value: BlockType[K] | undefined) => setDraft(current => {
    const next = { ...current, [key]: value };
    if (value === undefined) delete next[key];
    return next;
  });
  const definition = useMemo(() => {
    const out = writableDefinition(jsEnabled ? draft : { ...draft, script: undefined });
    // Clearing a saved script must reach the server.
    if (!isNew && saved?.script && !out.script) out.script = '';
    return out;
  }, [draft, jsEnabled, isNew, saved?.script]);
  const definitionKey = JSON.stringify(definition);

  // Live validation through the shared validator.
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/sites/${siteId}/blocks/types/validate${saved ? `?type_id=${encodeURIComponent(saved.id)}` : ''}`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: definitionKey, signal: controller.signal,
        });
        if (!res.ok) return;
        const body = await res.json() as { problems?: BlockTypeProblem[] };
        setProblems(body.problems ?? []);
      } catch { /* aborted or offline: keep the last report */ }
    }, 400);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [siteId, saved?.id, definitionKey]);

  useEffect(() => {
    if (tab !== 'usage' || !saved) return;
    fetch(`/api/sites/${siteId}/blocks/types/usage?id=${encodeURIComponent(saved.id)}`)
      .then(res => res.ok ? res.json() as Promise<BlockTypeUsage> : null)
      .then(body => setUsage(body ?? { pages: [], templates: [], partials: [], block_templates: [], block_types: [] }))
      .catch(() => setUsage({ pages: [], templates: [], partials: [], block_templates: [], block_types: [] }));
  }, [tab, saved?.id, siteId]);

  useEffect(() => {
    if (tab === 'json') { setJsonText(JSON.stringify(definition, null, 2)); setJsonError(null); }
  }, [tab]);

  const errors = problems.filter(problem => problem.severity === 'error');
  const warnings = problems.filter(problem => problem.severity === 'warning');
  const countFor = (target: Tab) => errors.filter(problem => tabFor(problem.path) === target).length;
  /** Messages for one field card: its own path and its properties, not its sub-fields (they have their own cards). */
  const problemsAt = (prefix: string) => (pointer: string) => problems.filter(problem => {
    const base = `${prefix}${pointer}`;
    if (problem.path === base) return true;
    return problem.path.startsWith(`${base}/`) && !problem.path.slice(base.length + 1).startsWith('fields/');
  }).map(problem => problem.message);

  async function save(extra: { renames?: Record<string, string>; confirm_data_loss?: boolean } = {}) {
    setStatus({ kind: 'saving' });
    try {
      const check = await fetch(`/api/sites/${siteId}/blocks/types/validate${saved ? `?type_id=${encodeURIComponent(saved.id)}` : ''}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(definition),
      });
      if (check.ok) {
        const report = await check.json() as { problems?: BlockTypeProblem[] };
        setProblems(report.problems ?? []);
        const blocking = (report.problems ?? []).filter(problem => problem.severity === 'error');
        if (blocking.length) {
          setStatus({ kind: 'error', message: t('content.block_types.editor.fix_errors', { count: blocking.length }) });
          const first = tabFor(blocking[0]!.path);
          if (first && (first !== 'blocks' || mode === 'composed') && (first !== 'markup' || mode === 'template')) setTab(first);
          return;
        }
      }
      const res = await fetch(saved ? `/api/sites/${siteId}/blocks/types?id=${encodeURIComponent(saved.id)}` : `/api/sites/${siteId}/blocks/types`, {
        method: saved ? 'PATCH' : 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...definition, ...extra }),
      });
      const body = await res.json().catch(() => ({})) as Record<string, unknown>;
      if (res.status === 409 && saved && body.impact) {
        const report = body.impact as BlockTypeImpact;
        const changes = schemaChanges(saved.schema ?? [], (draft.schema ?? []) as FieldDefinition[]);
        setImpact({
          error: String(body.error ?? t('content.block_types.impact.affects_placed')),
          usages: report.usages ?? [],
          removed: report.removed ?? changes.removed,
          retyped: (report.retyped ?? []).map(entry => entry.path),
          added: changes.added,
        });
        // Fields renamed in place are offered as renames, so their data moves.
        const detected = detectRenames(saved.schema ?? [], (draft.schema ?? []) as FieldDefinition[]);
        setRenames(Object.fromEntries(Object.entries(detected).filter(([from]) => (report.removed ?? changes.removed).includes(from))));
        setStatus({ kind: 'idle' });
        return;
      }
      if (!res.ok) {
        if (Array.isArray(body.problems)) setProblems(body.problems as BlockTypeProblem[]);
        throw new Error(String(body.error ?? t('content.block_types.editor.save_failed', { status: res.status })));
      }
      const result = body as { block_type?: BlockType; warnings?: BlockTypeProblem[]; impact?: BlockTypeImpact };
      if (!result.block_type) throw new Error(t('content.block_types.editor.no_saved_type'));
      setImpact(null);
      const moved = result.impact?.renamed?.length ? ` ${t('content.block_types.editor.moved_data', { count: result.impact.renamed.length })}` : '';
      setStatus({ kind: 'saved', message: isNew ? t('content.block_types.editor.created') : `${t('content.block_types.editor.saved')}${moved}` });
      if (result.warnings) setProblems(result.warnings);
      onSaved(result.block_type);
      if (!isNew) announceSaved();
    } catch (e) {
      setStatus({ kind: 'error', message: (e as Error).message });
    }
  }

  async function remove() {
    if (!saved || !await confirmInPage(dangerQuestion(t, t('content.block_types.editor.delete_title', { label: saved.label }), t('content.block_types.editor.delete_body'), t('content.block_types.editor.delete_confirm')))) return;
    const res = await fetch(`/api/sites/${siteId}/blocks/types?id=${encodeURIComponent(saved.id)}`, { method: 'DELETE' });
    const body = await res.json().catch(() => ({})) as { error?: string };
    if (res.ok) onDeleted(saved.id);
    else setStatus({ kind: 'error', message: body.error ?? t('content.block_types.editor.delete_failed', { status: res.status }) });
  }

  function applyJson() {
    try {
      const parsed = JSON.parse(jsonText) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(t('content.block_types.json.must_be_object'));
      const next = parsed as Partial<BlockType>;
      if (saved && next.name !== undefined && next.name !== saved.name) throw new Error(t('content.block_types.json.no_rename'));
      setDraft({ ...(saved ? { id: saved.id, origin: saved.origin, created_at: saved.created_at } : {}), ...next });
      if (next.script) setJsEnabled(true);
      setJsonError(null);
      setStatus({ kind: 'idle', message: t('content.block_types.json.applied') });
    } catch (e) {
      setJsonError((e as Error).message);
    }
  }

  const schema = (draft.schema ?? []) as FieldDefinition[];
  const otherTypes = useMemo(() => {
    const out = new Map(registry);
    if (draft.name) out.delete(draft.name);
    if (saved) out.delete(saved.id);
    return out;
  }, [registry, draft.name, saved?.id]);
  const cssHints = mode === 'composed' ? compositionCssHints(draft.composition ?? [], registry, t) : templateCssHints(draft.template ?? '', t);
  const tabs: Array<[Tab, string]> = [
    ['fields', t('content.block_types.tab.fields')],
    mode === 'composed' ? ['blocks', t('content.block_types.tab.blocks')] : ['markup', t('content.block_types.tab.markup')],
    ['css', 'CSS'], ['preview', t('content.common.preview')], ['usage', t('content.block_types.tab.usage')], ['json', 'JSON'],
  ];
  const modeLabel = mode === 'composed' ? t('content.block_types.mode.composed') : t('content.block_types.mode.template');
  const statusText = (status: string) => ['draft', 'published', 'scheduled'].includes(status) ? t(`content.block_types.status.${status}` as ContentKey) : status;

  return (
    <div className="bb-shell">
      <header className="bb-header">
        <div>
          <h2>{draft.label || (isNew ? t('content.block_types.manager.new') : saved!.label)}</h2>
          <p>{isNew ? t('content.block_types.editor.not_saved') : rich(t('content.block_types.editor.name_is', { name: saved!.id }))} · {modeLabel}</p>
        </div>
        <div className="bb-actions">
          {status.kind === 'saving' && <span className="bb-status" role="status">{t('content.common.saving')}</span>}
          {status.kind === 'saved' && <span className="bb-status bb-status--ok" role="status">{status.message}</span>}
          {status.kind === 'error' && <span className="bb-status bb-status--error" role="alert">{status.message}</span>}
          {status.kind === 'idle' && status.message && <span className="bb-status" role="status">{status.message}</span>}
          {!isNew && <button type="button" className="bb-btn bb-btn--danger" onClick={() => void remove()}><Trash2 size={14} aria-hidden="true" /> {t('content.common.delete')}</button>}
          <button type="button" className="bb-btn bb-btn--primary" disabled={status.kind === 'saving'} onClick={() => void save()}><Save size={14} aria-hidden="true" /> {isNew ? t('content.block_types.editor.create') : t('content.common.save')}</button>
        </div>
      </header>

      {impact && saved && (
        <section className="bb-impact" aria-labelledby="bb-impact-title">
          <h3 id="bb-impact-title"><AlertTriangle size={16} aria-hidden="true" style={{ display: 'inline', verticalAlign: '-3px' }} /> {t('content.block_types.impact.title')}</h3>
          <p>{impact.error}</p>
          {impact.usages.length > 0 && <ul>{impact.usages.map((usage, i) => {
            const href = usageHref(siteId, usage);
            return <li key={i}>{t(`content.block_types.impact.kind.${usage.kind}` as ContentKey)}: {href ? <a href={href}>{usage.title || usage.id}</a> : usage.title || usage.id}
              {' '}({t('content.block_types.impact.block_count', { count: usage.instances })}{usage.data_loss.length ? `; ${t('content.block_types.impact.data_in', { fields: usage.data_loss.join(', ') })}` : ''})</li>;
          })}</ul>}
          {[...impact.removed, ...impact.retyped].map(path => {
            const retyped = impact.retyped.includes(path);
            const choices = retyped ? [] : [...new Set([...siblingPaths(impact.added, path), ...(renames[path] ? [renames[path]!] : [])])];
            return (
              <div key={path} className="bb-impact__row">
                <span>{rich(t(retyped ? 'content.block_types.impact.changed_type' : 'content.block_types.impact.removed_or_renamed', { path }))}</span>
                <select aria-label={t('content.block_types.impact.what_happens', { path })} value={renames[path] ?? ''} onChange={e => setRenames(current => ({ ...current, [path]: e.target.value }))}>
                  <option value="">{t('content.block_types.impact.delete_data')}</option>
                  {choices.map(choice => <option key={choice} value={choice}>{t('content.block_types.impact.move_to', { field: choice })}</option>)}
                </select>
              </div>
            );
          })}
          <div className="bb-actions" style={{ marginTop: '.75rem' }}>
            <button type="button" className="bb-btn bb-btn--primary" onClick={() => {
              // The API takes old dotted paths mapped to the field's new name.
              const mapped = Object.fromEntries(Object.entries(renames).filter(([, to]) => to).map(([from, to]) => [from, to.slice(to.lastIndexOf('.') + 1)]));
              const losesData = [...impact.removed, ...impact.retyped].some(path => !mapped[path]);
              void save({ ...(Object.keys(mapped).length ? { renames: mapped } : {}), ...(losesData ? { confirm_data_loss: true } : {}) });
            }}>{t('content.block_types.impact.apply')}</button>
            <button type="button" className="bb-btn" onClick={() => setImpact(null)}>{t('content.block_types.impact.keep_editing')}</button>
          </div>
        </section>
      )}

      <details className="bb-details" open={isNew}>
        <summary>{t('content.block_types.settings.summary')}</summary>
        <div className="bb-grid">
          <label className="bb-field"><span>{t('content.common.label')}</span>
            <input value={draft.label ?? ''} required maxLength={120} placeholder={t('content.block_types.settings.label_placeholder')} onChange={e => {
              const label = e.target.value;
              setDraft(current => ({ ...current, label, ...(isNew && !nameTouched ? { name: label.trim() ? suggestTypeName(label, [...registry.values()].map(type => type.name)) : '' } : {}) }));
            }} /><small>{t('content.block_types.settings.label_help')}</small></label>
          <label className="bb-field"><span>{t('content.common.name')}</span>
            <input value={draft.name ?? ''} disabled={!isNew} spellCheck={false} placeholder="icon_list" onChange={e => { setNameTouched(true); set('name', e.target.value); }} />
            <small>{isNew ? t('content.block_types.settings.name_help_new') : t('content.block_types.settings.name_help')}</small></label>
          <label className="bb-field"><span>{t('content.block_types.settings.category')}</span>
            <select value={draft.category ?? 'custom'} onChange={e => set('category', e.target.value as BlockType['category'])}>
              {CATEGORIES.map(value => <option key={value} value={value}>{t(`content.block_types.settings.category_${value}` as ContentKey)}</option>)}
            </select></label>
          <label className="bb-field"><span>{t('content.block_types.settings.icon')}</span><input value={draft.icon ?? ''} placeholder={t('content.block_types.settings.icon_placeholder')} onChange={e => set('icon', e.target.value || undefined)} /></label>
        </div>
        <label className="bb-field" style={{ marginBottom: '.9rem' }}><span>{t('content.block_types.settings.when_to_use')}</span>
          <input value={draft.description ?? ''} maxLength={500} placeholder={t('content.block_types.settings.when_to_use_placeholder')} onChange={e => set('description', e.target.value || undefined)} /></label>
        {mode === 'template' && (
          <div className="bb-grid">
            <label className="bb-field"><span>{t('content.block_types.settings.container')}</span>
              <select value={String(draft.container ?? false)} onChange={e => {
                const value = e.target.value;
                set('container', value === 'true' ? true : value === 'false' ? false : value as BlockType['container']);
                // Slot containers need a slot count; start with two.
                if (value === 'slots' && !draft.slot_count) set('slot_count', 2);
              }}>
                <option value="false">{t('content.common.no')}</option>
                <option value="true">{t('content.block_types.settings.container_children', { token: '{{children}}' })}</option>
                <option value="slots">{t('content.block_types.settings.container_slots', { token: '{{slot:name}}' })}</option>
                <option value="repeater">{t('content.block_types.settings.container_repeater')}</option>
                <option value="conditional">{t('content.block_types.settings.container_conditional')}</option>
              </select></label>
            {draft.container === 'slots' && <>
              <label className="bb-field"><span>{t('content.block_types.settings.slot_count')}</span><input type="number" min={1} max={8} value={draft.slot_count ?? 2} onChange={e => set('slot_count', Number(e.target.value))} /></label>
              <label className="bb-field"><span>{t('content.block_types.settings.slot_labels')}</span><input value={(draft.slot_labels ?? []).join(', ')} placeholder={t('content.block_types.settings.slot_labels_placeholder')} onChange={e => set('slot_labels', e.target.value.split(',').map(label => label.trim()).filter(Boolean))} /></label>
            </>}
          </div>
        )}
        <label className="bb-check" style={{ marginBottom: '.9rem' }}>
          <input type="checkbox" checked={!!draft.item_compatible} onChange={e => set('item_compatible', e.target.checked ? true : undefined)} />
          {t('content.block_types.settings.item_compatible')}
        </label>
        {draft.expand_to && <p className="bb-help">{rich(t('content.block_types.settings.expands_to', { target: draft.expand_to.target, field: 'expand_to' }))}</p>}
        {mode === 'template' && (
          <div style={{ paddingBottom: '.9rem' }}>
            {jsEnabled ? (
              <label className="bb-field"><span>{t('content.block_types.settings.script')}</span>
                <textarea rows={6} value={draft.script ?? ''} spellCheck={false} style={{ fontFamily: 'var(--font-mono)' }}
                  placeholder={`window.TyperollBlocks.register('${draft.name || 'my_block'}', function (el, data) {\n  // runs for every instance on page load\n});`}
                  onChange={e => set('script', e.target.value)} />
                <small>{t('content.block_types.settings.script_help')}</small></label>
            ) : (
              <button type="button" className="bb-btn bb-btn--small" onClick={async () => {
                if (await confirmInPage({ title: t('content.block_types.settings.script_title'), body: [t('content.block_types.settings.script_body')], confirmLabel: t('content.block_types.settings.script_confirm'), cancelLabel: t('content.common.cancel') })) setJsEnabled(true);
              }}>{t('content.block_types.settings.script_add')}</button>
            )}
          </div>
        )}
      </details>

      {(errors.length > 0 || warnings.length > 0) && (
        <ul className="bb-problems" aria-label={t('content.block_types.problem.list')}>
          {[...errors, ...warnings].slice(0, 12).map((problem, i) => {
            const target = tabFor(problem.path);
            return <li key={i} className={`is-${problem.severity}`}>
              <strong>{problem.severity === 'error' ? t('content.block_types.problem.error') : t('content.block_types.problem.warning')}:</strong>
              {target ? <button type="button" onClick={() => setTab(target)}>{problem.message}{problem.line ? ` ${t('content.block_types.problem.at_line', { line: problem.line })}` : ''}</button> : <span>{problem.message}</span>}
            </li>;
          })}
        </ul>
      )}

      <div className="bb-tabs" role="tablist" aria-label={t('content.block_types.editor.tabs')}>
        {tabs.map(([key, label]) => (
          <button key={key} type="button" role="tab" id={`bb-tab-${key}`} aria-selected={tab === key} aria-controls="bb-tabpanel" onClick={() => setTab(key)}>
            {label}{countFor(key) > 0 && <span className="bb-count" aria-label={t('content.block_types.editor.error_count', { count: countFor(key) })}>{countFor(key)}</span>}
          </button>
        ))}
      </div>

      <div id="bb-tabpanel" role="tabpanel" aria-labelledby={`bb-tab-${tab}`} className="bb-panel">
        {tab === 'fields' && <BlockTypeFieldsEditor fields={schema} problemsAt={problemsAt('/schema')} onChange={fields => setDraft(current => {
          // Bindings follow a field whose name was edited in place.
          const renames = detectRenames((current.schema ?? []) as FieldDefinition[], fields);
          return { ...current, schema: fields, ...(current.composition && Object.keys(renames).length ? { composition: renameBindings(current.composition, renames) } : {}) };
        })} />}
        {tab === 'blocks' && mode === 'composed' && (
          <BlockTypeCompositionEditor siteId={siteId} composition={draft.composition ?? []} schema={schema} registry={otherTypes}
            onChange={composition => set('composition', composition)} onSchemaChange={fields => set('schema', fields)} />
        )}
        {tab === 'markup' && mode === 'template' && (
          <BlockTypeMarkupEditor value={draft.template ?? ''} schema={schema} blockName={draft.name ?? ''}
            problems={problems.filter(problem => problem.path === '/template')} onChange={template => set('template', template)} />
        )}
        {tab === 'css' && (
          <CustomCssEditor
            label={t('content.block_types.css.label')}
            value={draft.styles ?? ''}
            onText={css => set('styles', css)}
            ignoreCodes={['platform_selector']}
            extraProblems={problems.filter(problem => problem.path === '/styles').map(problem => ({ severity: problem.severity, message: problem.message, line: problem.line }))}
            classHints={cssHints}
            placeholder={':scope { display: grid; gap: 1rem; }\n.card { padding: 1rem; }'}
            help={rich(t('content.block_types.css.help', { scoped: `[data-block="${draft.name || 'name'}"] .card` }))}
          />
        )}
        {tab === 'preview' && <BlockTypePreview siteId={siteId} typeId={draft.id} definition={definition} schema={schema} renderVersion={renderVersion} />}
        {tab === 'usage' && (
          <div className="bb-card">
            <h3>{t('content.block_types.usage.title')}</h3>
            {!saved ? <p>{t('content.block_types.usage.save_first')}</p>
              : !usage ? <p>{t('content.common.loading')}</p>
              : usage.pages.length + usage.templates.length + usage.partials.length + (usage.block_templates?.length ?? 0) + (usage.block_types?.length ?? 0) === 0 ? <p>{t('content.block_types.usage.none')}</p>
              : <>
                {usage.pages.length > 0 && <><p>{t('content.block_types.usage.pages')}</p><ul>{usage.pages.map(page => <li key={page.page_id}><a href={`/app/sites/${siteId}/pages/${encodeURIComponent(page.page_id)}`}>{page.title || page.page_id}</a> <span className="bb-help">· {statusText(page.status)}{page.sources?.includes('draft') && !page.sources.includes('saved') ? `, ${t('content.block_types.usage.draft_only')}` : ''}{page.via?.length ? `, ${t('content.block_types.usage.through', { names: page.via.join(', ') })}` : ''}</span></li>)}</ul></>}
                {usage.templates.length > 0 && <><p>{t('content.block_types.usage.templates')}</p><ul>{usage.templates.map(template => <li key={template.template_id}><a href={`/app/sites/${siteId}/templates/${encodeURIComponent(template.template_id)}`}>{template.name || template.template_id}</a></li>)}</ul></>}
                {usage.partials.length > 0 && <><p>{t('content.block_types.usage.partials')}</p><ul>{usage.partials.map(partial => <li key={partial.partial_id}><a href={`/app/sites/${siteId}/partials/${encodeURIComponent(partial.partial_id)}`}>{partial.name || partial.partial_id}</a> <span className="bb-help">· {t(`content.block_types.usage.kind.${partial.kind === 'header' || partial.kind === 'footer' ? partial.kind : partial.kind === 'free' ? 'free' : 'global_block'}` as ContentKey)}</span></li>)}</ul></>}
                {(usage.block_templates?.length ?? 0) > 0 && <><p>{t('content.block_types.usage.block_templates')}</p><ul>{usage.block_templates.map(template => <li key={template.block_template_id}>{template.name}</li>)}</ul></>}
                {(usage.block_types?.length ?? 0) > 0 && <><p>{t('content.block_types.usage.block_types')}</p><ul>{usage.block_types.map(type => <li key={type.type_id}><a href={`/app/sites/${siteId}/blocks?type=${encodeURIComponent(type.type_id)}`}>{type.label}</a></li>)}</ul></>}
              </>}
          </div>
        )}
        {tab === 'json' && (
          <div className="bb-card">
            <h3>{t('content.block_types.json.title')}</h3>
            <p>{t('content.block_types.json.help')}</p>
            <textarea className="bb-json" aria-label={t('content.block_types.json.label')} spellCheck={false} value={jsonText} onChange={e => setJsonText(e.target.value)} />
            {jsonError && <p role="alert" className="bb-status bb-status--error">{jsonError}</p>}
            <div className="bb-actions" style={{ marginTop: '.5rem' }}>
              <button type="button" className="bb-btn" onClick={applyJson}>{t('content.block_types.json.apply')}</button>
              <button type="button" className="bb-btn" onClick={() => void navigator.clipboard?.writeText(jsonText)}>{t('content.common.copy')}</button>
              <button type="button" className="bb-btn" onClick={() => { setJsonText(JSON.stringify(definition, null, 2)); setJsonError(null); }}>{t('content.block_types.json.reset')}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
