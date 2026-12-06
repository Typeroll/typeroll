// Block-tree editor for PageTemplate docs.
//
// Reuses BlockLibrary / BlockTree / BlockFieldForm and the page editor's
// layout classes (three panes, one panel at a time at 1000px and below).
// Differences from the page editor:
//   - target resource is a PageTemplate or a block-mode global block, not a
//     Page (no slug, no SEO). Neither renders on its own, so the preview
//     shows a page that uses it (lib/editor-preview-page.ts), read-only
//   - mutations happen client-side on the in-memory block tree, then
//     the full tree is PATCH'd back to /api/sites/{id}/templates?id=…
//     after each change. No granular mutation routes for templates
//     (yet — the tree is small enough that whole-tree PATCH is fine)
//   - the block library is extended with the reserved
//     `template_content_slot` block, since that's the whole point of
//     a template

import { useEffect, useMemo, useState } from 'react';
import { announceSaved } from './saved-notice';
import EditorPreviewFrame from './EditorPreviewFrame';
import HistoryPanel from './HistoryPanel';
import { usePreviewRefresh } from './hooks/usePreviewRefresh';
import type { EditorPreviewPage } from '../lib/editor-preview-page';
import './BlockPageEditor.css';
import './TemplateEditor.css';
import type { Block, BlockType, PageTemplate, SiteStyle } from '@typeroll/shared';
import { CORE_BLOCK_TYPES, TEMPLATE_CONTENT_SLOT_TYPE_ID } from '@typeroll/shared';
import { Plus, GripVertical, ArrowLeft, History } from 'lucide-react';
import { DndContext, DragOverlay } from '@dnd-kit/core';
import { BlockLibrary, BlockTree, BlockFieldForm, DeviceToggle, DEFAULT_BP, ICONS } from './BlockPageEditor';
import { GlobalBlocksContext, RenderVersionContext, SiteColorsContext, SiteFontsContext, SiteStylesContext } from './FieldInput';
import type { GlobalBlockSummary } from './editor-context';
import { useBlockDnd } from './block-dnd';
import type { Breakpoint } from '@typeroll/shared';
import { blockUsageCount, describeBlockUsage, type BlockUsage } from '../lib/block-usage-summary';
import { addBlockTo as addBlock, duplicateBlockIn, findBlockIn, moveBlockIn as moveBlockTo, removeBlockFrom as removeBlock, setBlockNameIn as setBlockName, setStyleOverridesIn as setStyleOverrides, updateBlockDataIn as updateBlockData } from '../lib/block-tree-ops';

interface Props {
  responsiveBreakpoints?: import('@typeroll/shared').ResponsiveBreakpoints | null;
  siteId: string;
  template: PageTemplate;
  siteStyles?: SiteStyle[];
  renderVersion?: number;
  /** The site's font roles, so font settings name each role's family. */
  siteFonts?: import('@typeroll/shared').SiteSettings['fonts'];
  siteColors?: import('@typeroll/shared').SiteSettings['colors'];
  /**
   * What the tree belongs to. A global block (a block-mode partial, including
   * a block-mode header or footer) saves to the partial routes and has no
   * content slot.
   */
  kind?: 'page_template' | 'global_block';
  /** For a global block: header and footer appear on every page; free blocks where placed. */
  partialKind?: 'header' | 'footer' | 'free';
  /** Global blocks a core/global_block field can choose. */
  globalBlocks?: GlobalBlockSummary[];
  /** A global block, header or footer has an unsaved draft (e.g. written by an agent); it must be saved or discarded before editing here. */
  pendingDraft?: boolean;
  /** A page that shows this tree, previewed read-only; null when no page does yet. */
  preview?: EditorPreviewPage | null;
  /** The isolated canvas origin for the preview, when the deployment has one. */
  previewOrigin?: string | null;
}

type LeftTab = 'add' | 'structure';
type MobilePane = 'blocks' | 'preview' | 'fields';
const MOBILE_PANES: MobilePane[] = ['blocks', 'preview', 'fields'];
type Status = 'idle' | 'saving' | 'saved' | 'error';

// Mutations happen on the in-memory tree (lib/block-tree-ops.ts); the whole
// tree is then written back to the server.
const findIn = findBlockIn;

type UsageResponse = Partial<BlockUsage> & { auto_injected?: boolean };

export default function TemplateEditor({ siteId, template, responsiveBreakpoints, siteStyles, renderVersion, siteFonts, siteColors, kind = 'page_template', partialKind = 'free', globalBlocks = [], pendingDraft = false, preview = null, previewOrigin = null }: Props) {
  const [draftPending, setDraftPending] = useState(pendingDraft);
  const isGlobal = kind === 'global_block';
  const isLayout = isGlobal && partialKind !== 'free';
  const noun = !isGlobal ? 'template' : partialKind === 'header' ? 'header' : partialKind === 'footer' ? 'footer' : 'global block';
  const [usage, setUsage] = useState<(BlockUsage & { auto_injected: boolean }) | null>(null);
  useEffect(() => {
    if (!isGlobal) return;
    const empty = { pages: [], templates: [], global_blocks: [], auto_injected: false };
    fetch(`/api/sites/${siteId}/partials/${encodeURIComponent(template.id)}/usage`)
      .then(r => r.ok ? r.json() as Promise<UsageResponse> : {})
      .then(j => setUsage({ ...empty, ...j }))
      .catch(() => setUsage(empty));
  }, [isGlobal, siteId, template.id]);
  const [draft, setDraft] = useState<PageTemplate>(template);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState<string | null>(null);
  const [activeBp, setActiveBp] = useState<Breakpoint>(DEFAULT_BP);
  // At 1000px and below one panel shows at a time, as in the page editor.
  const [mobilePane, setMobilePane] = useState<MobilePane>('blocks');
  const [showHistory, setShowHistory] = useState(false);
  useEffect(() => {
    if (window.matchMedia('(max-width: 1000px)').matches) setActiveBp('mobile');
  }, []);
  // The preview loads its page again after each save.
  const [previewRevision, setPreviewRevision] = useState(0);
  const previewRefresh = usePreviewRefresh(() => setPreviewRevision((value) => value + 1));
  function selectBlock(id: string | null): void {
    setSelectedId(id);
    if (id) { setShowHistory(false); setMobilePane('fields'); }
  }
  function openHistory(): void {
    setSelectedId(null);
    setShowHistory((open) => !open || mobilePane !== 'fields');
    setMobilePane('fields');
  }
  const [leftTab, setLeftTab] = useState<LeftTab>(
    (template.blocks?.length ?? 0) > 0 ? 'structure' : 'add',
  );

  // Block-type registry: core + custom + the reserved
  // template_content_slot (so it shows up in the library — it normally
  // wouldn't, since BlockLibrary hides it explicitly. We re-include it
  // via a "Template-only" category prepend below).
  const [customTypes, setCustomTypes] = useState<BlockType[]>([]);
  useEffect(() => {
    fetch(`/api/sites/${siteId}/blocks/list`)
      .then((r) => r.ok ? r.json() as Promise<{ block_types: BlockType[] }> : Promise.resolve({ block_types: [] }))
      .then((j) => setCustomTypes(j.block_types ?? []))
      .catch(() => {});
  }, [siteId]);

  const registry = useMemo(() => {
    const m = new Map<string, BlockType>();
    for (const bt of CORE_BLOCK_TYPES) m.set(bt.id, bt);
    for (const bt of customTypes) m.set(bt.id, bt);
    return m;
  }, [customTypes]);

  const selected = useMemo(() => {
    if (!selectedId) return null;
    return findIn(draft.blocks ?? [], selectedId);
  }, [draft.blocks, selectedId]);

  async function resolveDraft(action: 'save' | 'discard'): Promise<void> {
    const res = await fetch(`/api/sites/${siteId}/working-copy/partial/${encodeURIComponent(template.id)}`, { method: action === 'save' ? 'POST' : 'DELETE' });
    if (!res.ok) { setError(`Could not ${action} the draft (${res.status})`); setStatus('error'); return; }
    setDraftPending(false);
    window.location.reload();
  }

  async function persist(nextBlocks: Block[]): Promise<void> {
    if (isGlobal && draftPending) {
      setError('Save or discard the pending draft before editing.');
      setStatus('error');
      setDraft(template);
      return;
    }
    setStatus('saving');
    setError(null);
    try {
      const res = isGlobal
        ? await fetch(`/api/sites/${siteId}/partials/${encodeURIComponent(template.id)}`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ blocks: nextBlocks, content_mode: 'blocks' }),
        })
        : await fetch(`/api/sites/${siteId}/templates?id=${encodeURIComponent(template.id)}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ blocks: nextBlocks }),
        });
      if (!res.ok) {
        const j = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(j.error ?? `Save failed (${res.status})`);
      }
      if (!isGlobal) setDraft(await res.json() as PageTemplate);
      announceSaved({ auto: true });
      previewRefresh.request();
      setStatus('saved');
      window.setTimeout(() => setStatus('idle'), 1200);
    } catch (e) {
      setError((e as Error).message);
      setStatus('error');
    }
  }

  function handleAdd(typeId: string): void {
    const bt = registry.get(typeId);
    const data: Record<string, unknown> = {};
    if (bt) for (const f of bt.schema) if (f.default !== undefined) data[f.name] = f.default;
    const block: Block = { id: '', type: typeId, data };
    const parentId = selected && (selected.block.children !== undefined || selected.block.slots !== undefined)
      ? selected.block.id : null;
    const { tree, addedId } = addBlock(draft.blocks ?? [], block, parentId, 0);
    setDraft({ ...draft, blocks: tree });
    setSelectedId(addedId);
    void persist(tree);
  }

  function handleAddSlot(): void {
    handleAdd(TEMPLATE_CONTENT_SLOT_TYPE_ID);
  }

  function handleRemove(id: string): void {
    if (!confirm('Delete this block?')) return;
    const tree = removeBlock(draft.blocks ?? [], id);
    setDraft({ ...draft, blocks: tree });
    if (selectedId === id) setSelectedId(null);
    void persist(tree);
  }

  function handleDuplicate(id: string): void {
    const { tree, copyId } = duplicateBlockIn(draft.blocks ?? [], id);
    if (!copyId) return;
    setDraft({ ...draft, blocks: tree });
    setSelectedId(copyId);
    void persist(tree);
  }

  function handleUpdateData(id: string, data: Record<string, unknown>): void {
    const tree = updateBlockData(draft.blocks ?? [], id, data);
    setDraft({ ...draft, blocks: tree });
    void persist(tree);
  }

  async function handleStyleOverrides(id: string, overrides: Block['style_overrides']): Promise<void> {
    const tree = setStyleOverrides(draft.blocks ?? [], id, overrides);
    setDraft({ ...draft, blocks: tree });
    await persist(tree);
  }

  function handleRename(id: string, name: string): void {
    const tree = setBlockName(draft.blocks ?? [], id, name);
    setDraft({ ...draft, blocks: tree });
    void persist(tree);
  }

  // Positional insert used by drag-from-library (click-to-add stays as
  // handleAdd, which drops into the selected container).
  function handleAddAt(typeId: string, parentId: string | null, slotIdx: number | undefined, position: number): void {
    const bt = registry.get(typeId);
    const data: Record<string, unknown> = {};
    if (bt) for (const f of bt.schema) if (f.default !== undefined) data[f.name] = f.default;
    const { tree, addedId } = addBlock(draft.blocks ?? [], { id: '', type: typeId, data }, parentId, slotIdx, position);
    setDraft({ ...draft, blocks: tree });
    setSelectedId(addedId);
    void persist(tree);
  }

  function handleMove(id: string, parentId: string | null, slotIdx: number | undefined, targetPosition: number | undefined): void {
    const tree = moveBlockTo(draft.blocks ?? [], id, parentId, slotIdx, targetPosition ?? 0);
    setDraft({ ...draft, blocks: tree });
    void persist(tree);
  }

  const dnd = useBlockDnd({
    blocks: draft.blocks ?? [],
    registry,
    icons: ICONS,
    onAdd: handleAddAt,
    onMove: handleMove,
    onNewDragStart: () => setLeftTab('structure'),
  });

  async function setStatus_(s: 'draft' | 'published'): Promise<void> {
    if (isGlobal) {
      const res = await fetch(`/api/sites/${siteId}/partials/${encodeURIComponent(template.id)}`, {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: s, content_mode: 'blocks' }),
      });
      if (res.ok) { setDraft({ ...draft, status: s }); previewRefresh.request(); }
      return;
    }
    const res = await fetch(`/api/sites/${siteId}/templates?id=${encodeURIComponent(template.id)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: s }),
    });
    if (res.ok) {
      const body = await res.json() as PageTemplate;
      setDraft(body);
      previewRefresh.request();
    }
  }

  const effectiveWidths = (selected?.block.data.responsive_breakpoints as import('@typeroll/shared').ResponsiveBreakpoints | null | undefined) ?? responsiveBreakpoints;

  const hasContentSlot = useMemo(() => {
    function walk(list: Block[]): boolean {
      for (const b of list) {
        if (b.type === TEMPLATE_CONTENT_SLOT_TYPE_ID) return true;
        if (b.children && walk(b.children)) return true;
        if (b.slots) for (const s of b.slots) if (walk(s)) return true;
      }
      return false;
    }
    return walk(draft.blocks ?? []);
  }, [draft.blocks]);

  const panelLabel = (pane: MobilePane): string => pane === 'blocks' ? 'Blocks' : pane === 'preview' ? 'Preview' : selectedId ? 'Edit block' : showHistory ? 'History' : 'Details';
  const previewTitle = `${capitalize(noun)} preview`;
  const isDraftLayout = isLayout && draft.status !== 'published';
  const pageCount = usage === null ? null : usage.pages.length;

  return (
    <SiteStylesContext.Provider value={siteStyles ?? []}>
    <RenderVersionContext.Provider value={renderVersion ?? null}>
    <SiteFontsContext.Provider value={siteFonts ?? null}>
    <SiteColorsContext.Provider value={siteColors ?? null}>
    <GlobalBlocksContext.Provider value={{ siteId, blocks: globalBlocks.filter(block => !(isGlobal && block.id === template.id)) }}>
    <div className="block-editor template-editor" data-mobile-pane={mobilePane}>
      <header className="block-editor__topbar">
        <div className="block-editor__identity">
          <a href={isGlobal ? `/app/sites/${siteId}/partials` : `/app/sites/${siteId}/templates`} style={backLink} className="block-editor__exit">
            <ArrowLeft size={14} /> {isGlobal ? 'Global blocks' : 'Templates'}
          </a>
          <strong className="block-editor__title" title={draft.label}>{draft.label}</strong>
          <span className="block-editor__slug">{draft.name}</span>
          <div className="block-editor__status" role="status">
            {status === 'saving' && <span style={muted}>Saving…</span>}
            {status === 'saved' && <span style={{ color: '#22c55e', fontSize: '.85rem' }}>Saved</span>}
            {status === 'error' && <span style={{ color: '#ef4444', fontSize: '.85rem' }}>{error}</span>}
          </div>
          <p className="template-editor__save-model">
            <strong>Saves as you edit</strong> — there is no Publish step.{' '}
            {isGlobal
              ? <>Saved changes show on {isLayout ? 'every page' : 'the pages that use it'} in previews at once and on the live site at the next deploy. History restores an earlier version.</>
              : <>Pages that use it show saved changes in previews at once and on the live site at the next deploy.</>}
          </p>
        </div>
        <div className="block-editor__actions">
          {!isGlobal && !hasContentSlot && (draft.blocks ?? []).length > 0 && (
            <span className="template-editor__warn" title="This template has no template_content_slot — page content will render at the end">
              ⚠ No content slot
            </span>
          )}
          <select
            aria-label="Status"
            title={isLayout ? `Only a Published ${noun} shows on pages` : isGlobal ? 'Only a Published global block shows on pages' : 'Template status'}
            className="template-editor__status-select"
            value={draft.status}
            onChange={(e) => void setStatus_(e.target.value as 'draft' | 'published')}
          >
            <option value="draft">Draft</option>
            <option value="published">Published</option>
          </select>
          {isGlobal && <button type="button" className="template-editor__history-btn" aria-pressed={showHistory} onClick={openHistory} title={`Earlier versions of this ${noun}`}>
            <History size={14} /> History
          </button>}
          <div className="block-editor__desktop-devices"><DeviceToggle responsiveBreakpoints={effectiveWidths} activeBp={activeBp} onChange={setActiveBp} /></div>
        </div>
      </header>

      {isGlobal && draftPending && <div role="alert" style={{ flexShrink: 0, padding: '10px 16px', background: '#422006', color: '#fef3c7', borderBottom: '1px solid #92400e', display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <span>This {noun} has a draft that isn't saved yet, for example from an agent. It is shown below. Save or discard it before editing here.</span>
        <button type="button" onClick={() => void resolveDraft('save')} style={{ padding: '4px 10px', background: '#fef3c7', color: '#422006', border: 0, borderRadius: 4, cursor: 'pointer', minHeight: 36 }}>Save draft</button>
        <button type="button" onClick={() => { if (confirm(`Discard the draft? The saved ${noun} stays as it is.`)) void resolveDraft('discard'); }} style={{ padding: '4px 10px', background: 'transparent', color: '#fef3c7', border: '1px solid #fcd34d', borderRadius: 4, cursor: 'pointer', minHeight: 36 }}>Discard draft</button>
      </div>}

      <nav className="block-editor__mobile-nav" aria-label="Editor panels">
        {MOBILE_PANES.map((pane) => (
          <button type="button" key={pane} aria-pressed={mobilePane === pane}
            aria-controls={`block-editor-${pane}`} onClick={() => setMobilePane(pane)}>
            {panelLabel(pane)}
          </button>
        ))}
      </nav>
      <DndContext {...dnd.contextProps}>
      <div className="block-editor__body">
        <aside id="block-editor-blocks" className="block-editor__blocks">
          <div style={tabBar}>
            <button type="button" style={tabBtn(leftTab === 'add')} onClick={() => setLeftTab('add')}>
              <Plus size={14} /> Add
            </button>
            <button type="button" style={tabBtn(leftTab === 'structure')} onClick={() => setLeftTab('structure')}>
              <GripVertical size={14} /> Structure
            </button>
          </div>
          <div className="block-editor__block-list">
            {leftTab === 'add' && (
              <>
                {!isGlobal && <button type="button" onClick={handleAddSlot} className="template-editor__slot-button">
                  <Plus size={14} />
                  <span>
                    <strong style={{ fontSize: '.85rem' }}>Content slot</strong>
                    <small>Marks where the page's own blocks render</small>
                  </span>
                </button>}
                <BlockLibrary
                  registry={registry}
                  customTypes={customTypes}
                  onAdd={handleAdd}
                />
              </>
            )}
            {leftTab === 'structure' && (
              <BlockTree
                blocks={draft.blocks ?? []}
                selectedId={selectedId}
                onSelect={selectBlock}
                onRemove={handleRemove}
                onDuplicate={handleDuplicate}
                onRename={handleRename}
                registry={registry}
                dropTarget={dnd.dropTarget}
              />
            )}
          </div>
        </aside>

        <section id="block-editor-preview" className="block-editor__preview">
          <div className="block-editor__mobile-devices"><DeviceToggle responsiveBreakpoints={effectiveWidths} activeBp={activeBp} onChange={setActiveBp} /></div>
          {preview ? <>
            {isDraftLayout
              ? <p className="template-editor__preview-note" data-tone="warning" role="note">
                This {noun} is a <strong>Draft</strong>, so pages don't show it and neither does this preview. Set it to Published to show it on every page.
              </p>
              : <p className="template-editor__preview-note">
                {isLayout
                  ? <>Showing the {noun} on <strong>{preview.title}</strong> ({preview.path}). Shown on every page{pageCount === null ? '' : ` (${pageCount} ${pageCount === 1 ? 'page' : 'pages'})`}.{partialKind === 'footer' ? ' Scroll to the end of the page to see it.' : ''}</>
                  : isGlobal
                    ? <>Showing <strong>{preview.title}</strong> ({preview.path}), a page that uses this global block.</>
                    : <>Showing <strong>{preview.title}</strong> ({preview.path}), a page that uses this template. Its own blocks fill the content slot.</>}
              </p>}
            <div className="block-editor__canvas">
              <EditorPreviewFrame previewUrl={preview.url} previewOrigin={previewOrigin} title={previewTitle}
                activeBp={activeBp} responsiveBreakpoints={effectiveWidths} revision={previewRevision} />
            </div>
          </> : <div className="template-editor__info">
            <div className="template-editor__info-card">
              <h3>{previewTitle}</h3>
              {isLayout ? <>
                <p>Every page shows the {noun} while it is <strong>Published</strong>. The site has no page to show it on yet, so there is nothing to preview. Add a page and the {noun} appears on it here.</p>
                <p>{pageCount === null ? 'Counting pages…' : `Shown on every page (${pageCount} ${pageCount === 1 ? 'page' : 'pages'}).`}</p>
              </> : isGlobal ? <>
                <p>A global block shows on the pages that use it, so the preview needs one of them. No page uses this block yet: add it from a page's block library under Global blocks, and it appears here.</p>
              </> : <>
                <p>A template only renders around a page, and no page uses this one yet. Choose it for a page (or as a content type's default) and that page appears here.</p>
                <p>Blocks of type <code>template_content_slot</code> are replaced by the page's own blocks.</p>
              </>}
            </div>
          </div>}
        </section>

        <aside id="block-editor-fields" className="block-editor__fields">
          {selected ? (
            selected.block.type === TEMPLATE_CONTENT_SLOT_TYPE_ID ? (
              <div>
                <h3 style={{ marginTop: 0, fontSize: '.95rem' }}>Content slot</h3>
                <p style={muted}>
                  Marks where the blocks of a page using this template render. It has no fields of its own.
                </p>
              </div>
            ) : (
              <BlockFieldForm
                responsiveBreakpoints={responsiveBreakpoints}
                key={selected.block.id}
                siteId={siteId}
                block={selected.block}
                blockType={registry.get(selected.block.type) ?? null}
                activeBp={activeBp}
                onChange={(data) => handleUpdateData(selected.block.id, data)}
                onStyleOverrides={(overrides) => handleStyleOverrides(selected.block.id, overrides)}
              />
            )
          ) : showHistory && isGlobal ? (
            <section className="template-editor__history" aria-label="History">
              <h3>History</h3>
              <p>Each save keeps the version before it. Restoring one replaces the {noun} everywhere it shows; the current version is kept here first, so a restore can be undone too.</p>
              <HistoryPanel endpoint={`/api/sites/${siteId}/partials/${encodeURIComponent(template.id)}/revisions`} />
            </section>
          ) : (
            <div className="template-editor__empty">
              <p style={{ color: '#e4e4e7' }}>No block selected.</p>
              <p>
                {isGlobal ? 'Select a block under Structure to edit it, or add one.' : 'Add a content slot first, then build blocks around it.'}
              </p>
              {isGlobal && !isLayout && <GlobalBlockUsage siteId={siteId} usage={usage} />}
            </div>
          )}
        </aside>
      </div>
        <DragOverlay dropAnimation={null}>{dnd.overlay}</DragOverlay>
      </DndContext>
    </div>
    </GlobalBlocksContext.Provider>
    </SiteColorsContext.Provider>
    </SiteFontsContext.Provider>
    </RenderVersionContext.Provider>
    </SiteStylesContext.Provider>
  );
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function GlobalBlockUsage({ siteId, usage }: { siteId: string; usage: BlockUsage | null }) {
  return (
    <div className="template-editor__info-card" style={{ marginTop: '1rem' }}>
      <h4 style={{ marginTop: 0 }}>Used on</h4>
      {usage === null ? <p>Loading…</p> : blockUsageCount(usage) === 0 ? <p>No pages use it yet. Add it from a page's block library under Global blocks.</p> : (
        <div data-testid="global-block-usage">
          <p>{capitalize(describeBlockUsage(usage))}.</p>
          {usage.pages.length > 0 && <UsageGroup title="Pages">
            {usage.pages.map(page => <li key={page.page_id}><a href={`/app/sites/${siteId}/pages/${encodeURIComponent(page.page_id)}`}>{page.title || page.page_id}</a>{page.status !== 'published' && <span className="template-editor__usage-note"> · {page.status}</span>}</li>)}
          </UsageGroup>}
          {usage.templates.length > 0 && <UsageGroup title="Page templates">
            {usage.templates.map(t => <li key={t.template_id}><a href={`/app/sites/${siteId}/templates/${encodeURIComponent(t.template_id)}`}>{t.label || t.template_id}</a><span className="template-editor__usage-note"> · pages using this template show it</span></li>)}
          </UsageGroup>}
          {usage.global_blocks.length > 0 && <UsageGroup title="Global blocks">
            {usage.global_blocks.map(b => <li key={b.partial_id}><a href={`/app/sites/${siteId}/partials/${encodeURIComponent(b.partial_id)}`}>{b.name || b.partial_id}</a><span className="template-editor__usage-note"> · {b.kind === 'free' ? 'wherever that global block is used' : `${b.kind}, every page`}</span></li>)}
          </UsageGroup>}
        </div>
      )}
    </div>
  );
}

function UsageGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <>
      <h5>{title}</h5>
      <ul>{children}</ul>
    </>
  );
}

// ─── Styles (the panes use the page editor's .block-editor classes) ─────

const backLink: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 4,
  color: '#a1a1aa', textDecoration: 'none', fontSize: '.8rem',
};
const tabBar: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: '1fr 1fr', borderBottom: '1px solid #2a2a30', flexShrink: 0,
};
const tabBtn = (active: boolean): React.CSSProperties => ({
  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
  padding: '0.65rem 0.5rem', minHeight: 44,
  background: active ? '#1f1f23' : 'transparent',
  color: active ? '#fafafa' : '#a1a1aa',
  border: 'none',
  borderBottom: active ? '2px solid #6366f1' : '2px solid transparent',
  cursor: 'pointer',
  fontSize: '.85rem',
});
const muted: React.CSSProperties = { color: '#a1a1aa', fontSize: '.85rem', margin: '0 0 .5rem' };
