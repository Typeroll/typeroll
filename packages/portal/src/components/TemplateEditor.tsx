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

import { useEffect, useMemo, useRef, useState } from 'react';
import { announceSaved } from './saved-notice';
import EditorPreviewFrame from './EditorPreviewFrame';
import HistoryPanel from './HistoryPanel';
import { usePreviewRefresh } from './hooks/usePreviewRefresh';
import type { EditorPreviewPage } from '../lib/editor-preview-page';
import './BlockPageEditor.css';
import './TemplateEditor.css';
import type { Block, BlockType, PageTemplate, SiteStyle } from '@typeroll/shared';
import { CORE_BLOCK_TYPES, TEMPLATE_CONTENT_SLOT_TYPE_ID } from '@typeroll/shared';
import { blockLabels, type BlockLabelTable } from '../i18n/block-labels';
import { Plus, GripVertical, ArrowLeft, History, Trash2 } from 'lucide-react';
import { DndContext, DragOverlay } from '@dnd-kit/core';
import { BlockLibrary, BlockTree, BlockFieldForm, DeviceToggle, DEFAULT_BP, ICONS, blockDndAccessibility, blockLabel } from './BlockPageEditor';
import { deletedBlockLine, installBlockKeyShortcuts, useEditorNotice } from './block-delete';
import { GlobalBlocksContext, RenderVersionContext, SiteColorsContext, SiteFontsContext, SiteStylesContext } from './FieldInput';
import type { GlobalBlockSummary } from './editor-context';
import { useBlockDnd } from './block-dnd';
import type { Breakpoint } from '@typeroll/shared';
import { blockUsageCount, describeBlockUsage, type BlockUsage } from '../lib/block-usage-summary';
import { defaultPlacementKey, placementOptions, type InsertTarget, type SlotTarget } from '../lib/editor-insert-placement';
import { addBlockTo as addBlock, duplicateBlockIn, findBlockIn, moveBlockIn as moveBlockTo, removeBlockFrom as removeBlock, setBlockNameIn as setBlockName, setStyleOverridesIn as setStyleOverrides, updateBlockDataIn as updateBlockData } from '../lib/block-tree-ops';
import { confirmInPage } from '../lib/confirm-dialog';
import { useContentT, withContentLabels, type ContentKey } from './content-i18n';
import { dangerQuestion, rich } from './template-rich-text';

interface Props {
  responsiveBreakpoints?: import('@typeroll/shared').ResponsiveBreakpoints | null;
  /** The built-in block types' words in the person's interface language (blockLabelTableFor()); English without it. */
  blockLabels?: BlockLabelTable | null;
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

function TemplateEditor({ siteId, template, responsiveBreakpoints, siteStyles, renderVersion, siteFonts, siteColors, kind = 'page_template', partialKind = 'free', globalBlocks = [], pendingDraft = false, preview = null, previewOrigin = null, blockLabels: labelTable }: Props) {
  const t = useContentT();
  const [draftPending, setDraftPending] = useState(pendingDraft);
  const isGlobal = kind === 'global_block';
  const isLayout = isGlobal && partialKind !== 'free';
  // What is edited: each text that names it has one wording per kind, so every language can agree with it.
  const noun = !isGlobal ? 'template' : partialKind === 'header' ? 'header' : partialKind === 'footer' ? 'footer' : 'global_block';
  const tn = (key: string, values?: Readonly<Record<string, string | number>>) => t(`content.templates.editor.${key}.${noun}` as ContentKey, values);
  const [usage, setUsage] = useState<(BlockUsage & { auto_injected: boolean }) | null>(null);
  const pageCount = usage === null ? null : usage.pages.length;
  useEffect(() => {
    if (!isGlobal) return;
    const empty = { pages: [], templates: [], global_blocks: [], auto_injected: false };
    fetch(`/api/sites/${siteId}/partials/${encodeURIComponent(template.id)}/usage`)
      .then(r => r.ok ? r.json() as Promise<UsageResponse> : {})
      .then(j => setUsage({ ...empty, ...j }))
      .catch(() => setUsage(empty));
  }, [isGlobal, siteId, template.id]);
  const [draft, setDraftState] = useState<PageTemplate>(template);
  // Handlers read the tree from a ref, so a field edit landing just before a
  // deletion (or the reverse) builds on the latest tree, not a stale render.
  const draftRef = useRef(draft);
  function setDraft(next: PageTemplate): void {
    draftRef.current = next;
    setDraftState(next);
  }
  // Counts tree changes; Undo after a deletion acts only while it is the latest.
  const changeSeq = useRef(0);
  // Writes go to the server one at a time, in the order they were made.
  const writes = useRef<Promise<boolean>>(Promise.resolve(true));
  // The block form's pending field edits (BlockFieldForm debounces them).
  const fieldFlush = useRef<(() => Promise<void>) | null>(null);
  const [notice, showNotice, clearNotice] = useEditorNotice();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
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
  // A link to a block (a publication or readiness finding names it: ?block=<id>) opens with that block selected.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('block');
    if (id && findIn(draft.blocks ?? [], id)) selectBlock(id);
  }, []);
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
    for (const bt of blockLabels(labelTable).types(CORE_BLOCK_TYPES)) m.set(bt.id, bt);
    for (const bt of customTypes) m.set(bt.id, bt);
    return m;
  }, [customTypes, labelTable]);

  const selected = useMemo(() => {
    if (!selectedId) return null;
    return findIn(draft.blocks ?? [], selectedId);
  }, [draft.blocks, selectedId]);

  async function resolveDraft(action: 'save' | 'discard'): Promise<void> {
    const res = await fetch(`/api/sites/${siteId}/working-copy/partial/${encodeURIComponent(template.id)}`, { method: action === 'save' ? 'POST' : 'DELETE' });
    if (!res.ok) { setError(t(action === 'save' ? 'content.templates.editor.draft_save_failed' : 'content.templates.editor.draft_discard_failed', { status: res.status })); setStatus('error'); return; }
    setDraftPending(false);
    window.location.reload();
  }

  /** Apply a new tree and save it. Resolves false when the save failed. */
  function changeTree(tree: Block[]): Promise<boolean> {
    changeSeq.current += 1;
    setDraft({ ...draftRef.current, blocks: tree });
    return persist(tree);
  }

  function persist(nextBlocks: Block[]): Promise<boolean> {
    const seq = changeSeq.current;
    const run = writes.current.then(() => write(nextBlocks, seq));
    writes.current = run;
    return run;
  }

  async function write(nextBlocks: Block[], seq: number): Promise<boolean> {
    if (isGlobal && draftPending) {
      setError(t('content.templates.editor.pending_draft_blocks'));
      setStatus('error');
      changeSeq.current += 1;
      setDraft(template);
      return false;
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
        throw new Error(j.error ?? t('content.templates.editor.save_failed', { status: res.status }));
      }
      if (!isGlobal) {
        const saved = await res.json() as PageTemplate;
        // A newer change is already on its way; do not show this older tree.
        if (seq === changeSeq.current) setDraft(saved);
      }
      announceSaved({ auto: true });
      previewRefresh.request();
      setStatus('saved');
      window.setTimeout(() => setStatus('idle'), 1200);
      return true;
    } catch (e) {
      setError((e as Error).message);
      setStatus('error');
      return false;
    }
  }

  // ─── Where new blocks go (lib/editor-insert-placement.ts) ─────────────
  // As in the page editor: shown above the library and changeable there.
  // With nothing selected, a template whose blocks sit in one frame section
  // (the starters' layout) gets new blocks inside that frame, so they line
  // up with the title instead of running full width after it.
  const [slotTarget, setSlotTarget] = useState<SlotTarget | null>(null);
  const [placementChoice, setPlacementChoice] = useState<string | null>(null);
  useEffect(() => { setPlacementChoice(null); setSlotTarget(null); }, [selectedId]);
  const placements = useMemo(
    () => placementOptions(draft.blocks ?? [], selectedId, registry, (block) => blockLabel(block, registry.get(block.type)), slotTarget,
      { frame: true, endLabel: tn('end_of'), t }),
    [draft.blocks, selectedId, registry, slotTarget, noun, t],
  );
  const placementKey = placementChoice && placements.some(option => option.key === placementChoice)
    ? placementChoice : defaultPlacementKey(placements, draft.blocks ?? [], selectedId);
  const placement = placements.find(option => option.key === placementKey) ?? placements[placements.length - 1]!;
  /** The chosen position; an empty list chosen in the tree is used once. */
  function takeInsertTarget(): InsertTarget {
    const target = placement.target;
    setSlotTarget(null);
    setPlacementChoice(null);
    return target;
  }
  /** "Add block here" in the tree: open the library with that list as the place. */
  function chooseInsertSlot(target: SlotTarget): void {
    setSlotTarget(target);
    setPlacementChoice(null);
    setLeftTab('add');
    setMobilePane('blocks');
  }

  function handleAdd(typeId: string): void {
    const target = takeInsertTarget();
    handleAddAt(typeId, target.parent_id, target.slot_index, target.position);
  }

  function handleAddSlot(): void {
    handleAdd(TEMPLATE_CONTENT_SLOT_TYPE_ID);
  }

  // Deleting asks nothing: the notice offers Undo, which restores the block
  // while the deletion is still the latest change.
  async function handleRemove(id: string): Promise<void> {
    // Land a field edit still on its way first, so it is not lost or written
    // back into the deleted block, and let earlier writes finish.
    await fieldFlush.current?.().catch(() => {});
    await writes.current;
    const before = draftRef.current.blocks ?? [];
    const removed = findIn(before, id)?.block;
    if (!removed) return;
    const tree = removeBlock(before, id);
    setSelectedId((current) => current && findIn(tree, current) ? current : null);
    const saved = changeTree(tree);
    const deletion = changeSeq.current;
    if (!await saved) return;
    showNotice(deletedBlockLine(blockLabel(removed, registry.get(removed.type))), false, {
      label: t('content.common.undo'),
      run: () => void (async () => {
        await fieldFlush.current?.().catch(() => {});
        if (changeSeq.current !== deletion) {
          showNotice(tn('undo_gone'), true);
          return;
        }
        clearNotice();
        if (await changeTree(before)) setSelectedId(id);
      })(),
    });
  }

  function handleDuplicate(id: string): void {
    const { tree, copyId } = duplicateBlockIn(draftRef.current.blocks ?? [], id);
    if (!copyId) return;
    setSelectedId(copyId);
    void changeTree(tree);
  }

  async function handleUpdateData(id: string, data: Record<string, unknown>): Promise<void> {
    await changeTree(updateBlockData(draftRef.current.blocks ?? [], id, data));
  }

  async function handleStyleOverrides(id: string, overrides: Block['style_overrides']): Promise<void> {
    await changeTree(setStyleOverrides(draftRef.current.blocks ?? [], id, overrides));
  }

  function handleRename(id: string, name: string): void {
    void changeTree(setBlockName(draftRef.current.blocks ?? [], id, name));
  }

  // Delete/Backspace and Cmd/Ctrl+D for the selected block, as in the page
  // editor. Installed once; handlers go through a ref so the listener always
  // sees the latest closures.
  const shortcutsRef = useRef({ remove: handleRemove, duplicate: handleDuplicate });
  shortcutsRef.current = { remove: handleRemove, duplicate: handleDuplicate };
  useEffect(() => installBlockKeyShortcuts(window, {
    selectedId: () => selectedIdRef.current,
    remove: (id) => void shortcutsRef.current.remove(id),
    duplicate: (id) => shortcutsRef.current.duplicate(id),
  }), []);

  // Positional insert: drag-from-library gives the place, click-to-add the Insert choice.
  function handleAddAt(typeId: string, parentId: string | null, slotIdx: number | undefined, position?: number): void {
    const bt = registry.get(typeId);
    const data: Record<string, unknown> = {};
    if (bt) for (const f of bt.schema) if (f.default !== undefined) data[f.name] = f.default;
    const { tree, addedId } = addBlock(draftRef.current.blocks ?? [], { id: '', type: typeId, data }, parentId, slotIdx, position);
    setSelectedId(addedId);
    void changeTree(tree);
  }

  function handleMove(id: string, parentId: string | null, slotIdx: number | undefined, targetPosition: number | undefined): void {
    void changeTree(moveBlockTo(draftRef.current.blocks ?? [], id, parentId, slotIdx, targetPosition ?? 0));
  }

  const dnd = useBlockDnd({
    blocks: draft.blocks ?? [],
    registry,
    icons: ICONS,
    onAdd: handleAddAt,
    onMove: handleMove,
    onNewDragStart: () => setLeftTab('structure'),
  });
  const dndAccessibility = useMemo(() => blockDndAccessibility(draft.blocks ?? [], registry, t), [draft.blocks, registry, t]);

  async function setStatus_(s: 'draft' | 'published'): Promise<void> {
    if (isGlobal) {
      const res = await fetch(`/api/sites/${siteId}/partials/${encodeURIComponent(template.id)}`, {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: s, content_mode: 'blocks' }),
      });
      if (res.ok) { setDraft({ ...draftRef.current, status: s }); previewRefresh.request(); }
      return;
    }
    const res = await fetch(`/api/sites/${siteId}/templates?id=${encodeURIComponent(template.id)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: s }),
    });
    if (res.ok) {
      const body = await res.json() as PageTemplate;
      // Keep the tree as edited: a block write may still be on its way.
      setDraft({ ...body, blocks: draftRef.current.blocks });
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

  const panelLabel = (pane: MobilePane): string => pane === 'blocks' ? t('content.templates.editor.panel_blocks') : pane === 'preview' ? t('content.common.preview')
    : selectedId ? t('content.templates.editor.panel_edit_block') : showHistory ? t('content.templates.editor.history') : t('content.templates.editor.panel_details');
  const previewTitle = tn('preview_title');
  const shownOnEveryPage = pageCount === null ? t('content.templates.editor.shown_every_page') : t('content.templates.editor.shown_every_page_count', { count: pageCount });
  const isDraftLayout = isLayout && draft.status !== 'published';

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
            <ArrowLeft size={14} /> {isGlobal ? t('content.templates.editor.back_global_blocks') : t('content.templates.editor.back_templates')}
          </a>
          <strong className="block-editor__title" title={draft.label}>{draft.label}</strong>
          <span className="block-editor__slug">{draft.name}</span>
          <div className="block-editor__status" role="status">
            {status === 'saving' && <span style={muted}>{t('content.common.saving')}</span>}
            {status === 'saved' && <span style={{ color: '#22c55e', fontSize: '.85rem' }}>{t('content.common.saved')}</span>}
            {status === 'error' && <span style={{ color: '#ef4444', fontSize: '.85rem' }}>{error}</span>}
          </div>
          {notice && <p className="block-editor__clip-notice" role={notice.error ? 'alert' : 'status'} data-error={notice.error ? 'true' : undefined}>
            {notice.text}
            {notice.action && <> <button type="button" className="block-editor__notice-action" onClick={notice.action.run}>{notice.action.label}</button></>}
          </p>}
          <p className="template-editor__save-model">
            {rich(t('content.templates.editor.save_model'))}{' '}
            {t(isLayout ? 'content.templates.editor.save_model_every_page' : isGlobal ? 'content.templates.editor.save_model_global' : 'content.templates.editor.save_model_template')}
          </p>
        </div>
        <div className="block-editor__actions">
          {!isGlobal && !hasContentSlot && (draft.blocks ?? []).length > 0 && (
            <span className="template-editor__warn" title={t('content.templates.editor.no_slot_title')}>
              {t('content.templates.editor.no_slot')}
            </span>
          )}
          <select
            aria-label={t('content.common.status')}
            title={tn('status_title')}
            className="template-editor__status-select"
            value={draft.status}
            onChange={(e) => void setStatus_(e.target.value as 'draft' | 'published')}
          >
            <option value="draft">{t('content.common.draft')}</option>
            <option value="published">{t('content.common.published')}</option>
          </select>
          {isGlobal && <button type="button" className="template-editor__history-btn" aria-pressed={showHistory} onClick={openHistory} title={tn('history_title')}>
            <History size={14} /> {t('content.templates.editor.history')}
          </button>}
          <div className="block-editor__desktop-devices"><DeviceToggle responsiveBreakpoints={effectiveWidths} activeBp={activeBp} onChange={setActiveBp} /></div>
        </div>
      </header>

      {isGlobal && draftPending && <div role="alert" style={{ flexShrink: 0, padding: '10px 16px', background: '#422006', color: '#fef3c7', borderBottom: '1px solid #92400e', display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <span>{tn('draft_pending')}</span>
        <button type="button" onClick={() => void resolveDraft('save')} style={{ padding: '4px 10px', background: '#fef3c7', color: '#422006', border: 0, borderRadius: 4, cursor: 'pointer', minHeight: 36 }}>{t('content.templates.editor.save_draft')}</button>
        <button type="button" onClick={async () => { if (await confirmInPage(dangerQuestion(t, t('content.templates.editor.discard_title'), tn('discard_body'), t('content.templates.editor.discard_draft')))) void resolveDraft('discard'); }} style={{ padding: '4px 10px', background: 'transparent', color: '#fef3c7', border: '1px solid #fcd34d', borderRadius: 4, cursor: 'pointer', minHeight: 36 }}>{t('content.templates.editor.discard_draft')}</button>
      </div>}

      <nav className="block-editor__mobile-nav" aria-label={t('content.templates.editor.panels')}>
        {MOBILE_PANES.map((pane) => (
          <button type="button" key={pane} aria-pressed={mobilePane === pane}
            aria-controls={`block-editor-${pane}`} onClick={() => setMobilePane(pane)}>
            {panelLabel(pane)}
          </button>
        ))}
      </nav>
      <DndContext {...dnd.contextProps} accessibility={dndAccessibility}>
      <div className="block-editor__body">
        <aside id="block-editor-blocks" className="block-editor__blocks">
          <div style={tabBar}>
            <button type="button" style={tabBtn(leftTab === 'add')} onClick={() => setLeftTab('add')}>
              <Plus size={14} /> {t('content.common.add')}
            </button>
            <button type="button" style={tabBtn(leftTab === 'structure')} onClick={() => setLeftTab('structure')}>
              <GripVertical size={14} /> {t('content.templates.editor.structure')}
            </button>
          </div>
          <div className="block-editor__block-list">
            {leftTab === 'add' && (
              <>
                <div className="block-editor__placement">
                  <label htmlFor="template-editor-placement">{t('content.templates.editor.insert')}</label>
                  <select id="template-editor-placement" value={placementKey} onChange={(event) => setPlacementChoice(event.target.value)}
                    title={t('content.templates.editor.insert_title')}>
                    {placements.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
                  </select>
                </div>
                {!isGlobal && <button type="button" onClick={handleAddSlot} className="template-editor__slot-button">
                  <Plus size={14} />
                  <span>
                    <strong style={{ fontSize: '.85rem' }}>{t('content.templates.editor.content_slot')}</strong>
                    <small>{t('content.templates.editor.content_slot_help')}</small>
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
                onRemove={(id) => void handleRemove(id)}
                onDuplicate={handleDuplicate}
                onRename={handleRename}
                onInsertAt={chooseInsertSlot}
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
                {rich(tn('draft_layout'))}
              </p>
              : <p className="template-editor__preview-note">
                {isLayout
                  ? <>{rich(tn('showing_layout', { title: preview.title, path: preview.path }))} {shownOnEveryPage}{partialKind === 'footer' ? ` ${t('content.templates.editor.scroll_to_end')}` : ''}</>
                  : rich(t(isGlobal ? 'content.templates.editor.showing_global_block' : 'content.templates.editor.showing_template', { title: preview.title, path: preview.path }))}
              </p>}
            <div className="block-editor__canvas">
              <EditorPreviewFrame previewUrl={preview.url} previewOrigin={previewOrigin} title={previewTitle}
                activeBp={activeBp} responsiveBreakpoints={effectiveWidths} revision={previewRevision} />
            </div>
          </> : <div className="template-editor__info">
            <div className="template-editor__info-card">
              <h3>{previewTitle}</h3>
              {isLayout ? <>
                <p>{rich(tn('no_page_layout'))}</p>
                <p>{pageCount === null ? t('content.templates.editor.counting_pages') : shownOnEveryPage}</p>
              </> : isGlobal ? <>
                <p>{t('content.templates.editor.no_page_global_block')}</p>
              </> : <>
                <p>{t('content.templates.editor.no_page_template')}</p>
                <p>{t('content.templates.editor.no_page_template_slot')}</p>
              </>}
            </div>
          </div>}
        </section>

        <aside id="block-editor-fields" className="block-editor__fields">
          {selected ? (
            selected.block.type === TEMPLATE_CONTENT_SLOT_TYPE_ID ? (
              <div>
                <div className="block-editor__inspector-head">
                  <h3 style={{ margin: 0, fontSize: '.95rem' }}>{t('content.templates.editor.content_slot')}</h3>
                  <button type="button" className="block-editor__inspector-delete" onClick={() => void handleRemove(selected.block.id)} title={t('content.templates.editor.delete_block_title')}>
                    <Trash2 size={14} aria-hidden="true" /> {t('content.common.delete')}
                  </button>
                </div>
                <p style={muted}>
                  {t('content.templates.editor.content_slot_inspector')}
                </p>
              </div>
            ) : (
              <BlockFieldForm
                responsiveBreakpoints={responsiveBreakpoints}
                key={selected.block.id}
                siteId={siteId}
                block={selected.block}
                registry={registry}
                blockType={registry.get(selected.block.type) ?? null}
                activeBp={activeBp}
                flushRef={fieldFlush}
                onChange={(data) => handleUpdateData(selected.block.id, data)}
                onStyleOverrides={(overrides) => handleStyleOverrides(selected.block.id, overrides)}
                onRemove={() => void handleRemove(selected.block.id)}
              />
            )
          ) : showHistory && isGlobal ? (
            <section className="template-editor__history" aria-label={t('content.templates.editor.history')}>
              <h3>{t('content.templates.editor.history')}</h3>
              <p>{tn('history_help')}</p>
              <HistoryPanel endpoint={`/api/sites/${siteId}/partials/${encodeURIComponent(template.id)}/revisions`} />
            </section>
          ) : (
            <div className="template-editor__empty">
              <p style={{ color: '#e4e4e7' }}>{t('content.templates.editor.no_block_selected')}</p>
              <p>
                {isGlobal || hasContentSlot ? t('content.templates.editor.select_block') : t('content.templates.editor.add_slot_first')}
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

export default withContentLabels(TemplateEditor);

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function GlobalBlockUsage({ siteId, usage }: { siteId: string; usage: BlockUsage | null }) {
  const t = useContentT();
  const statusText = (status: string) => ['draft', 'published', 'scheduled'].includes(status) ? t(`content.partials.status.${status}` as ContentKey) : status;
  return (
    <div className="template-editor__info-card" style={{ marginTop: '1rem' }}>
      <h4 style={{ marginTop: 0 }}>{t('content.templates.editor.used_on')}</h4>
      {usage === null ? <p>{t('content.common.loading')}</p> : blockUsageCount(usage) === 0 ? <p>{t('content.templates.editor.usage_none')}</p> : (
        <div data-testid="global-block-usage">
          <p>{capitalize(describeBlockUsage(usage, t))}.</p>
          {usage.pages.length > 0 && <UsageGroup title={t('content.templates.editor.usage_pages')}>
            {usage.pages.map(page => <li key={page.page_id}><a href={`/app/sites/${siteId}/pages/${encodeURIComponent(page.page_id)}`}>{page.title || page.page_id}</a>{page.status !== 'published' && <span className="template-editor__usage-note"> · {statusText(page.status)}</span>}</li>)}
          </UsageGroup>}
          {usage.templates.length > 0 && <UsageGroup title={t('content.templates.editor.usage_templates')}>
            {usage.templates.map(item => <li key={item.template_id}><a href={`/app/sites/${siteId}/templates/${encodeURIComponent(item.template_id)}`}>{item.label || item.template_id}</a><span className="template-editor__usage-note"> · {t('content.templates.editor.usage_template_note')}</span></li>)}
          </UsageGroup>}
          {usage.global_blocks.length > 0 && <UsageGroup title={t('content.templates.editor.back_global_blocks')}>
            {usage.global_blocks.map(b => <li key={b.partial_id}><a href={`/app/sites/${siteId}/partials/${encodeURIComponent(b.partial_id)}`}>{b.name || b.partial_id}</a><span className="template-editor__usage-note"> · {t(`content.templates.editor.usage_kind.${b.kind}` as ContentKey)}</span></li>)}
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
