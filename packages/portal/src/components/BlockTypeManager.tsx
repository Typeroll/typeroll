// The Blocks page: the Site's own block types and the builder. New types start
// from a built-in starter, a blank composed or template type, or a copy of
// another of the Site's types. Admins only (the page checks permission).

import { useEffect, useMemo, useState } from 'react';
import { CORE_BLOCK_TYPES, type BlockType, type BlockTypeStarter, type SiteStyle } from '@typeroll/shared';
import { Box, Plus } from 'lucide-react';
import BlockTypeEditor from './BlockTypeEditor';
import { GlobalBlocksContext, RenderVersionContext, SiteStylesContext } from './editor-context';
import type { GlobalBlockSummary } from './editor-context';
import { blankComposedDefinition, blankTemplateDefinition, blockTypeMode, suggestTypeName } from '../lib/block-type-builder';
import { useContentT, withContentLabels, type ContentKey, type ContentT } from './content-i18n';
import { blockLabels, type BlockLabelTable, type BlockLabels } from '../i18n/block-labels';
import './BlockPageEditor.css';
import './BlockTypeBuilder.css';

/** The built-in starters' own words (shared BLOCK_TYPE_STARTERS), by their English text; their field labels are the built-in blocks' words. */
export const STARTER_TEXT_KEYS: Readonly<Record<string, ContentKey>> = {
  'Icon list': 'content.editor.starter.icon_list.label',
  'A list where each item has an icon, a heading and a line of text, and can link somewhere.': 'content.editor.starter.icon_list.description',
  'Short benefits or contact options, each with an icon.': 'content.editor.starter.icon_list.about',
  'Feature cards': 'content.editor.starter.feature_cards.label',
  'A grid of cards with an image, a heading, a short text and an optional link.': 'content.editor.starter.feature_cards.description',
  'Services, products or articles shown as cards.': 'content.editor.starter.feature_cards.about',
  'Numbered steps': 'content.editor.starter.steps.label',
  'A short process: numbered steps with a heading and a text each.': 'content.editor.starter.steps.description',
  'How something works, in order.': 'content.editor.starter.steps.about',
  'A page on the site or an address. The whole item becomes a link.': 'content.editor.starter.link_help',
};

/**
 * A built-in starting point in the person's interface language: its card, and
 * the name, description and field labels the new block type starts with (the
 * author changes them freely before saving). Ids, field names and the
 * composition are untouched. English without labels.
 */
export function localizedStarter<T extends Partial<BlockType>>(definition: T, t: ContentT, labels: BlockLabels): T {
  const say = (english: string) => (Object.hasOwn(STARTER_TEXT_KEYS, english) ? t(STARTER_TEXT_KEYS[english]!) : labels.text(english));
  return {
    ...definition,
    ...(definition.label ? { label: say(definition.label) } : {}),
    ...(definition.description ? { description: say(definition.description) } : {}),
    ...(definition.schema ? { schema: labels.fields(definition.schema, say) } : {}),
  };
}

type View = { kind: 'empty' } | { kind: 'choose' } | { kind: 'new'; initial: Partial<BlockType>; seq: number } | { kind: 'edit'; id: string; notice?: string };

function readView(): View {
  if (typeof window === 'undefined') return { kind: 'empty' };
  const params = new URLSearchParams(window.location.search);
  const id = params.get('type');
  if (id) return { kind: 'edit', id };
  if (params.has('new')) return { kind: 'choose' };
  return { kind: 'empty' };
}

function writeUrl(view: View): void {
  const url = new URL(window.location.href);
  url.searchParams.delete('type');
  url.searchParams.delete('new');
  if (view.kind === 'edit') url.searchParams.set('type', view.id);
  if (view.kind === 'choose' || view.kind === 'new') url.searchParams.set('new', '1');
  window.history.replaceState(null, '', url);
}

function BlockTypeManager({ siteId, siteStyles = [], renderVersion, globalBlocks = [], blockLabels: labelTable }: {
  siteId: string;
  /** The built-in block types' words in the person's interface language (blockLabelTableFor()); English without it. */
  blockLabels?: BlockLabelTable | null;
  siteStyles?: SiteStyle[];
  renderVersion?: number;
  globalBlocks?: GlobalBlockSummary[];
}) {
  const t = useContentT();
  const [types, setTypes] = useState<BlockType[] | null>(null);
  const [view, setViewState] = useState<View>({ kind: 'empty' });
  const setView = (next: View) => { setViewState(next); writeUrl(next); };
  useEffect(() => setViewState(readView()), []);

  async function refresh(): Promise<BlockType[]> {
    const res = await fetch(`/api/sites/${siteId}/blocks/types`);
    if (!res.ok) return [];
    const body = await res.json() as { block_types: BlockType[] };
    const list = (body.block_types ?? []).slice().sort((a, b) => a.label.localeCompare(b.label));
    setTypes(list);
    return list;
  }
  useEffect(() => { void refresh(); }, [siteId]);

  const registry = useMemo(() => {
    const map = new Map<string, BlockType>();
    for (const type of blockLabels(labelTable).types(CORE_BLOCK_TYPES)) map.set(type.id, type);
    for (const type of types ?? []) map.set(type.id, type);
    return map;
  }, [types, labelTable]);
  const takenNames = useMemo(() => [...registry.values()].map(type => type.name).concat((types ?? []).map(type => type.id)), [registry, types]);
  const start = (definition: Partial<BlockType>) => {
    const initial = structuredClone(definition);
    if (initial.name) initial.name = suggestTypeName(initial.name, takenNames);
    setView({ kind: 'new', initial, seq: Date.now() });
  };
  const editing = view.kind === 'edit' ? types?.find(type => type.id === view.id) ?? null : null;

  return (
    <SiteStylesContext.Provider value={siteStyles}>
    <RenderVersionContext.Provider value={renderVersion ?? null}>
    <GlobalBlocksContext.Provider value={{ siteId, blocks: globalBlocks }}>
    <div className="block-builder">
      <aside className="bb-sidebar" aria-label={t('content.block_types.manager.title')}>
        <button type="button" className="bb-new" onClick={() => setView({ kind: 'choose' })}><Plus size={14} aria-hidden="true" /> {t('content.block_types.manager.new')}</button>
        <h2 className="bb-list-heading">{t('content.block_types.manager.site_types')}</h2>
        {types && types.length === 0 && <p className="bb-empty-note">{t('content.block_types.manager.none_yet')}</p>}
        <ul className="bb-list">
          {(types ?? []).map(type => (
            <li key={type.id}>
              <a href={`?type=${encodeURIComponent(type.id)}`} aria-current={view.kind === 'edit' && view.id === type.id ? 'page' : undefined}
                onClick={event => { event.preventDefault(); setView({ kind: 'edit', id: type.id }); }}>
                <Box size={14} aria-hidden="true" />
                <span className="bb-list__label">{type.label}</span>
                <span className="bb-pill">{type.origin === 'third_party' ? t('content.block_types.manager.pill_extension') : blockTypeMode(type) === 'composed' ? t('content.block_types.tab.blocks') : t('content.block_types.tab.markup')}</span>
              </a>
            </li>
          ))}
        </ul>
      </aside>
      <main className="bb-main">
        {view.kind === 'choose' && <StarterChooser siteId={siteId} types={types ?? []} onChoose={start} labels={blockLabels(labelTable)} />}
        {view.kind === 'new' && (
          <BlockTypeEditor key={`new-${view.seq}`} siteId={siteId} saved={null} initial={view.initial} registry={registry} renderVersion={renderVersion}
            onSaved={async saved => { await refresh(); setView({ kind: 'edit', id: saved.id, notice: t('content.block_types.editor.created') }); }}
            onDeleted={() => setView({ kind: 'empty' })} />
        )}
        {view.kind === 'edit' && (editing
          ? <BlockTypeEditor key={`edit-${editing.id}`} siteId={siteId} saved={editing} initial={editing} registry={registry} renderVersion={renderVersion} notice={view.notice}
            onSaved={async () => { await refresh(); }}
            onDeleted={id => { setTypes(list => (list ?? []).filter(type => type.id !== id)); setView({ kind: 'empty' }); }} />
          : <div className="bb-shell"><p className="bb-help">{types ? t('content.block_types.manager.missing') : t('content.common.loading')}</p></div>)}
        {view.kind === 'empty' && (
          <div className="bb-shell" style={{ textAlign: 'center', paddingTop: '4rem' }}>
            <Box size={32} aria-hidden="true" style={{ margin: '0 auto' }} />
            <h2 style={{ margin: '1rem 0 .5rem', color: '#fafafa' }}>{t('content.block_types.manager.title')}</h2>
            <p className="bb-help" style={{ maxWidth: '36rem', margin: '0 auto 1rem' }}>
              {t('content.block_types.manager.intro')}
            </p>
            <button type="button" className="bb-btn bb-btn--primary" onClick={() => setView({ kind: 'choose' })}><Plus size={14} aria-hidden="true" /> {t('content.block_types.manager.new')}</button>
          </div>
        )}
      </main>
    </div>
    </GlobalBlocksContext.Provider>
    </RenderVersionContext.Provider>
    </SiteStylesContext.Provider>
  );
}

export default withContentLabels(BlockTypeManager);

function StarterChooser({ siteId, types, onChoose, labels }: { siteId: string; types: BlockType[]; onChoose: (definition: Partial<BlockType>) => void; labels: BlockLabels }) {
  const t = useContentT();
  const [starters, setStarters] = useState<BlockTypeStarter[] | null>(null);
  const [copyFrom, setCopyFrom] = useState('');
  useEffect(() => {
    fetch(`/api/sites/${siteId}/blocks/types/starters`)
      .then(res => res.ok ? res.json() as Promise<{ starters: BlockTypeStarter[] }> : { starters: [] })
      .then(body => setStarters(body.starters ?? []))
      .catch(() => setStarters([]));
  }, [siteId]);
  return (
    <div className="bb-shell">
      <header className="bb-header"><div><h2>{t('content.block_types.manager.new')}</h2><p>{t('content.block_types.starter.intro')}</p></div></header>
      <section className="bb-card" aria-labelledby="bb-start-blank">
        <h3 id="bb-start-blank">{t('content.block_types.starter.empty')}</h3>
        <div className="bb-starters">
          <button type="button" className="bb-starter" onClick={() => onChoose(localizedStarter(blankComposedDefinition(), t, labels))}>
            <strong>{t('content.block_types.mode.composed')}</strong><span>{t('content.block_types.starter.composed_help')}</span><em>{t('content.block_types.starter.recommended')}</em>
          </button>
          <button type="button" className="bb-starter" onClick={() => onChoose(localizedStarter(blankTemplateDefinition(), t, labels))}>
            <strong>{t('content.block_types.mode.template')}</strong><span>{t('content.block_types.starter.template_help')}</span><em>{t('content.block_types.starter.advanced')}</em>
          </button>
        </div>
      </section>
      <section className="bb-card" aria-labelledby="bb-start-starter">
        <h3 id="bb-start-starter">{t('content.block_types.starter.from_starter')}</h3>
        {!starters ? <p>{t('content.common.loading')}</p> : (
          <div className="bb-starters">
            {starters.map(starter => {
              const card = localizedStarter({ label: starter.label, description: starter.description }, t, labels);
              return (
                <button key={starter.id} type="button" className="bb-starter" onClick={() => onChoose(localizedStarter(starter.definition, t, labels))}>
                  <strong>{card.label}</strong><span>{card.description}</span>
                </button>
              );
            })}
          </div>
        )}
      </section>
      {types.length > 0 && (
        <section className="bb-card" aria-labelledby="bb-start-copy">
          <h3 id="bb-start-copy">{t('content.block_types.starter.copy_heading')}</h3>
          <div className="bb-actions">
            <select aria-label={t('content.block_types.starter.copy_label')} value={copyFrom} onChange={e => setCopyFrom(e.target.value)}>
              <option value="">{t('content.block_types.starter.copy_choose')}</option>
              {types.map(type => <option key={type.id} value={type.id}>{type.label}</option>)}
            </select>
            <button type="button" className="bb-btn" disabled={!copyFrom} onClick={() => {
              const source = types.find(type => type.id === copyFrom);
              if (!source) return;
              const { id: _id, origin: _origin, created_at: _created, css_scope: _scope, ...rest } = structuredClone(source) as BlockType & { updated_at?: string };
              onChoose({ ...rest, name: `${source.name}_copy`, label: t('content.block_types.starter.copy_of', { label: source.label }) });
            }}>{t('content.common.copy')}</button>
          </div>
        </section>
      )}
    </div>
  );
}
