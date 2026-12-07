import { usePreviewRefresh } from './hooks/usePreviewRefresh';
import { announceSaved } from './saved-notice';
import { useLastDeployedAt } from './useLastDeployedAt';
import { changesVisualPreview } from '../lib/editor-preview-refresh';
import { TemplateDesignFindings, type TemplateDesignFindingView } from './TemplateDesignFindings';
import { decodeHTML } from 'entities';
import PageDraftRecovery from './PageDraftRecovery';
// Block-mode page editor.
//
// Three-column layout matching the HtmlPageEditor pattern:
//   - Left: two tabs ("Add" — block library, "Structure" — tree)
//   - Center: preview iframe (re-renders on save)
//   - Right: field form for the selected block, generated from its schema
//
// Mutations call the v1 block-tree routes (POST/PATCH/PUT/DELETE
// /api/v1/sites/{id}/pages/{pageId}/blocks). State is mirrored locally for
// optimistic UI; on failure the server response replaces the local copy.
//
// DnD v1: same-parent reorder via @dnd-kit/sortable. Cross-parent /
// cross-slot moves use a "Move into…" button on each tree node — drag
// across containers is a Phase 2.5 polish.

import { Fragment, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { groupBlockTemplates, importedFromLabel, templateKindLabel } from './block-template-model';
import type { Block, BlockTemplate, BlockType, Page, Breakpoint, WorkingCopy, FieldDefinition, ContentType, SiteSettings, SiteStyle } from '@typeroll/shared';
import { resolveTemplateH1Conflict, CORE_BLOCK_TYPES, GLOBAL_BLOCK_TYPE_ID, inlineEditableTextFields, videoSourceForAddress, fieldDefaultAt, resolveResponsive, isResponsiveValue, resolveBreakpointWidths, breakpointPreviewWidth, type ResponsiveBreakpoints } from '@typeroll/shared';
import {
  DndContext, DragOverlay, useDraggable, useDroppable,
} from '@dnd-kit/core';
import {
  SortableContext, useSortable, verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useBlockDnd, type CanvasGeometry, type DropTarget } from './block-dnd';
import { createBlockHistory } from './block-history';
import ReviewChanges from './ReviewChanges';
import { editorCanvasSandbox, isEditorCanvasMessage, useEditorCanvasId } from '../lib/editor-canvas-frame';
import { acceptedCanvasEdit, canvasEditLockedNote } from '../lib/editor-canvas-edit';
import {
  Monitor, Tablet, Smartphone, ChevronRight, ChevronDown,
  Trash2, Copy, GripVertical, Plus, Square, Columns, Type, Heading, Image as ImageIcon, MousePointerClick,
  ArrowLeft, SlidersHorizontal, Undo2, Redo2, ClipboardCopy, ClipboardPaste,
} from 'lucide-react';
import { DocStatus } from './EditorStatus';
import PublishMenu, { PAGE_STATUS_OPTIONS } from './PublishMenu';
import ContentModeSwitcher from './ContentModeSwitcher';
import TemplatePicker from './TemplatePicker';
import { PageSettingsActions } from './PageActions';
import PageContentTypePicker from './PageContentTypePicker';
import './BlockPageEditor.css';
import CustomCssEditor from './CustomCssEditor';
import FieldInput, { EditedBlockDataContext, EditedBlockTypeContext, fieldAvailable, fieldGroup, fieldLabel, GlobalBlocksContext, RenderVersionContext, SiteColorsContext, SiteFontsContext, SiteStylesContext, textInput, textareaInput } from './FieldInput';
import type { GlobalBlockSummary } from './editor-context';
import TurnIntoBlockType, { type TurnIntoBlockTypeAction } from './TurnIntoBlockType';
import { compositionFromSelection, detachComposedInstance, propCandidates } from '../lib/block-type-builder';
import { newBlockId, replaceBlockIn } from '../lib/block-tree-ops';
import { loadInternalPages } from './internal-pages';
import { CollectionLibrarySection, useEditorCollection } from './CollectionLibrarySection';
import { templateSaveKind, type CollectionEntryView, type CollectionInsertResult } from './collection-model';
import { copiedLine, copyBlocksToClipboard, installClipboardShortcuts, pasteClipboardText, pastedLine, readBlockClipboard } from './block-clipboard';

interface Props {
  responsiveBreakpoints?: ResponsiveBreakpoints | null;
  /** The site's style library, offered by `style` fields. */
  siteStyles?: SiteStyle[];
  /** The site's render version; fields of newer versions are hidden. */
  renderVersion?: number;
  /** The site's font roles, so font settings name each role's family. */
  siteFonts?: SiteSettings['fonts'];
  siteColors?: SiteSettings['colors'];
  /** Global blocks (free partials) a page can reference. */
  globalBlocks?: GlobalBlockSummary[];
  /** Block templates (copy-in section starters). */
  blockTemplates?: BlockTemplate[];
  siteId: string;
  page: Page;
  contentType?: ContentType;
  /** Unsaved edits, offered for recovery before the editor mounts. */
  workingCopy?: WorkingCopy | null;
  previewUrl: string;
  previewOrigin?: string | null;
  /** Permalink on the deployed site (null when the site has no live base). */
  liveUrl?: string | null;
  lastDeployedAt: string | null;
  /** Site editors and admins may create block types ("Turn into block type…"). */
  canManageBlockTypes?: boolean;
  /**
   * The site's handover locks its structure for this person (no design
   * rights): text and images stay editable, but blocks cannot be added,
   * removed, moved, duplicated, pasted or made global, and the page keeps
   * its template and content type. The server refuses those writes too.
   */
  structureLocked?: boolean;
  /** The page's saved public address (a record's comes from its content type), shown in the title bar. */
  address?: string | null;
  /** Write access: a reader gets no address, duplicate or delete actions. */
  canWrite?: boolean;
}

export const STRUCTURE_LOCKED_NOTE = "The site's structure is locked; you can edit text and images.";

type Status = 'idle' | 'saving' | 'saved' | 'error';
type LeftTab = 'add' | 'structure';
const LEFT_TAB_STORAGE_KEY = 'typeroll.block-editor.left-tab';

// The editor's device presets map 1:1 onto the five fixed responsive
// breakpoints (mobile/tablet/laptop/desktop/wide). Picking a device does two
// things: it sets the preview iframe width (approximate — a narrow editor
// panel may cap the larger presets) AND it sets the *active editing
// breakpoint*, so changing a responsive field (e.g. grid columns) writes to
// that breakpoint. Device labels follow the user's mental model; the title
// carries the exact min-width that breakpoint actually triggers at.
interface DevicePreset {
  bp: Breakpoint;
  label: string;
  icon: IconCmp;
  /** Render the icon rotated 90° to read as a landscape orientation. */
  landscape?: boolean;
  /** Preview frame width. '100%' fills the panel (widest preset). */
  width: number | '100%';
}

const DEVICES: DevicePreset[] = [
  { bp: 'mobile', label: 'Phone', icon: Smartphone as IconCmp, width: 390 },
  { bp: 'tablet', label: 'Phone — landscape', icon: Smartphone as IconCmp, landscape: true, width: 740 },
  { bp: 'laptop', label: 'Tablet', icon: Tablet as IconCmp, width: 1024 },
  { bp: 'desktop', label: 'Tablet — landscape', icon: Tablet as IconCmp, landscape: true, width: 1280 },
  { bp: 'wide', label: 'Desktop', icon: Monitor as IconCmp, width: '100%' },
];

export const DEFAULT_BP: Breakpoint = 'desktop';

type IconCmp = React.ComponentType<{ size?: number }>;
export const ICONS: Record<string, IconCmp> = {
  section: Square as IconCmp,
  columns: Columns as IconCmp,
  prose: Type as IconCmp,
  heading: Heading as IconCmp,
  image: ImageIcon as IconCmp,
  button: MousePointerClick as IconCmp,
};

// ─── Top-level component ────────────────────────────────────────────────

export default function BlockPageEditor(props: Props) {
  return <PageDraftRecovery siteId={props.siteId} pageId={props.page.id} workingCopy={props.workingCopy}>
    {copy => <BlockPageEditorSession {...props} workingCopy={copy} />}
  </PageDraftRecovery>;
}

function BlockPageEditorSession({ siteId, page, workingCopy, previewUrl, previewOrigin, liveUrl, lastDeployedAt: initialDeployedAt, contentType, responsiveBreakpoints, siteStyles, renderVersion, siteFonts, siteColors, globalBlocks: initialGlobalBlocks = [], blockTemplates: initialTemplates = [], canManageBlockTypes = false, structureLocked = false, address = null, canWrite = true }: Props) {
  const lastDeployedAt = useLastDeployedAt(initialDeployedAt);
  const [globalBlocks, setGlobalBlocks] = useState(initialGlobalBlocks);
  const [blockTemplates, setBlockTemplates] = useState(initialTemplates);
  // The organization collection; null when this person may not use it.
  const collection = useEditorCollection(siteId);
  // The editor edits the working-copy view of the page: canonical doc with
  // any unsaved (autosaved) fields overlaid. All edits autosave to the
  // working copy; the deliberate Save in the Publish menu promotes them.
  const resourceUrl = `/api/sites/${siteId}/pages/${encodeURIComponent(page.id)}`;
  const workingCopyUrl = `/api/sites/${siteId}/working-copy/page/${encodeURIComponent(page.id)}`;
  const [draft, setDraft] = useState<Page>({ ...page, ...(workingCopy?.fields ?? {}) } as Page);
  const [hasWc, setHasWc] = useState<boolean>(!!workingCopy);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** A message for the block an action just put in place (e.g. a new block type instance). */
  const [inspectorNotice, setInspectorNotice] = useState<{ blockId: string; text: string } | null>(null);
  const [mobilePane, setMobilePane] = useState<'blocks' | 'preview' | 'fields'>('blocks');
  // Bumped when the selected block's data changes outside its form (an edit
  // in the canvas, undo or redo), so the form shows the stored values again.
  const [inspectorRevision, setInspectorRevision] = useState(0);
  // A canvas edit that arrived while someone typed in the block panel: the
  // panel reloads once focus leaves it and its own edit has landed.
  const inspectorReloadWaiting = useRef(false);
  function reloadInspector(): void {
    const panel = document.getElementById('block-editor-fields');
    if (panel?.contains(document.activeElement)) { inspectorReloadWaiting.current = true; return; }
    setInspectorRevision((value) => value + 1);
  }
  function selectBlock(id: string | null) {
    setSelectedId(id);
    if (id) setMobilePane('fields');
  }
  // A link to a block (a publication problem names it: ?block=<id>) opens with that block selected.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('block');
    if (id && findBlock(draft.blocks ?? [], id)) selectBlock(id);
  }, []);
  function showPageSettings() {
    setSelectedId(null);
    setMobilePane('fields');
  }
  // Mirrors for the iframe event handlers (installed once, must read latest).
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedId;
  const hoverIdRef = useRef<string | null>(null);
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState<string | null>(null);
  const [layoutWarnings, setLayoutWarnings] = useState<string[]>([]);
  const [activeBp, setActiveBp] = useState<Breakpoint>(DEFAULT_BP);
  useEffect(() => {
    if (window.matchMedia('(max-width: 1000px)').matches) setActiveBp('mobile');
  }, []);
  // Undo/redo over the block tree. Snapshots record every successful block
  // mutation (server-authoritative state); applying a step PUTs the
  // snapshot back into the working copy — undo never touches the saved
  // page. histTick re-renders the toolbar buttons' disabled states.
  const historyRef = useRef<ReturnType<typeof createBlockHistory> | null>(null);
  if (!historyRef.current) {
    historyRef.current = createBlockHistory();
    const wcBlocks = (workingCopy?.fields as { blocks?: Block[] } | undefined)?.blocks;
    historyRef.current.init(wcBlocks ?? ((page.blocks ?? []) as Block[]));
  }
  const [, setHistTick] = useState(0);
  const bumpHist = () => setHistTick((t) => t + 1);
  const [reviewOpen, setReviewOpen] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const editorFocusRef = useRef<HTMLDivElement>(null);
  const [canvasLoading, setCanvasLoading] = useState(true);
  const canvasId = useEditorCanvasId('canvas');
  const canvasGeometryRef = useRef<CanvasGeometry | null>(null);
  const canvasScrollRef = useRef(0);
  const [canvasRevision, setCanvasRevision] = useState(0);
  const restoreCanvasScrollRef = useRef<number | null>(null);
  const extensionPreviewContextRef = useRef<Record<string, Record<string, string>>>({});
  function postCanvasCommand(command: Record<string, unknown>): void {
    if (!canvasId) return;
    iframeRef.current?.contentWindow?.postMessage({
      channel: 'typeroll.editor-canvas', version: 1, canvas_id: canvasId, ...command,
    }, previewOrigin || '*');
  }
  // Live preview zoom, read by the canvas hit-test to map on-screen pointer
  // coords into the (unscaled) iframe coordinate space.
  const scaleRef = useRef(1);
  const previewRefresh = usePreviewRefresh(refreshCanvas);
  function reloadPreview(): void { previewRefresh.request(); }
  function refreshCanvas(): void {
    const ifr = iframeRef.current;
    if (!ifr) return;
    restoreCanvasScrollRef.current = canvasScrollRef.current;
    canvasGeometryRef.current = null;
    setCanvasLoading(true);
    // Keep shortcuts in the parent while the focused frame is navigating.
    if (document.activeElement === ifr) editorFocusRef.current?.focus({ preventScroll: true });
    // A fresh frame keeps the navigation initiated by the authenticated parent.
    // Reloading inside an opaque sandbox can omit SameSite session cookies;
    // assigning src to the existing frame adds unwanted browser Back entries.
    setCanvasRevision((value) => value + 1);
  }
  // Center-panel size, tracked so a fixed-width device preset wider than the
  // panel scales DOWN to fit (instead of being capped to the panel width,
  // which would silently show a smaller breakpoint than the one selected).
  const centerRef = useRef<HTMLDivElement>(null);
  const [panelSize, setPanelSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = centerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => setPanelSize({ w: el.clientWidth, h: el.clientHeight });
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);
  // Derived from props only, so SSR and the first client render agree — the
  // tab drives inline styles, and reading localStorage here made the two
  // disagree and blew up hydration for anyone with a stored preference.
  const [leftTab, setLeftTab] = useState<LeftTab>(
    (page.blocks?.length ?? 0) > 0 ? 'structure' : 'add',
  );

  // The stored preference is applied after mount instead.
  useEffect(() => {
    const stored = window.localStorage.getItem(LEFT_TAB_STORAGE_KEY);
    if (stored === 'add' || stored === 'structure') setLeftTab(stored);
  }, []);

  const leftTabMounted = useRef(false);
  useEffect(() => {
    // Skip the first run: it fires with the props-derived default, which
    // would overwrite the stored preference before the effect above reads it.
    if (!leftTabMounted.current) {
      leftTabMounted.current = true;
      return;
    }
    window.localStorage.setItem(LEFT_TAB_STORAGE_KEY, leftTab);
  }, [leftTab]);

  // Build the block-type registry once. Custom blocks come from a separate
  // fetch below.
  const [customTypes, setCustomTypes] = useState<BlockType[]>([]);
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/sites/${siteId}/blocks/list`)
      .then((r) => r.ok ? r.json() as Promise<{ block_types: BlockType[] }> : Promise.resolve({ block_types: [] }))
      .then((j) => { if (!cancelled) setCustomTypes(j.block_types ?? []); })
      .catch(() => { /* not fatal */ });
    return () => { cancelled = true; };
  }, [siteId]);

  const registry = useMemo(() => {
    const m = new Map<string, BlockType>();
    for (const bt of CORE_BLOCK_TYPES) m.set(bt.id, bt);
    for (const bt of customTypes) m.set(bt.id, bt);
    return m;
  }, [customTypes]);

  const selected = useMemo(() => {
    if (!selectedId) return null;
    return findBlock(draft.blocks ?? [], selectedId);
  }, [draft.blocks, selectedId]);

  async function refresh(): Promise<void> {
    const res = await fetch(`${resourceUrl}/blocks`, {
      headers: { accept: 'application/json' },
    });
    if (!res.ok) return;
    const body = await res.json() as { blocks?: Block[] };
    setDraft((d) => ({ ...d, blocks: body.blocks ?? [] }));
    reloadPreview();
  }

  // Serialize block mutations and history writes. A quick Cmd-Z must wait for
  // the preceding autosave, not disappear or race its response.
  const editorWrites = useRef<Promise<unknown>>(Promise.resolve());
  function enqueueWrite<T>(operation: () => Promise<T>): Promise<T> {
    const next = editorWrites.current.catch(() => {}).then(operation);
    editorWrites.current = next;
    return next;
  }

  async function callMutation(args: {
    method: 'POST' | 'PATCH' | 'PUT' | 'DELETE';
    body?: Record<string, unknown>;
    query?: Record<string, string>;
    /** History coalescing signature — same sig within the window = one undo step. */
    histSig?: string;
  }): Promise<{ blocks?: Block[]; added_id?: string } | null> {
    return enqueueWrite(async () => {
      setStatus('saving');
      setError(null);
      // Block mutations always target the working copy server-side (buffer
      // model) — the saved page only changes on the deliberate Save.
      const url = new URL(`${resourceUrl}/blocks`, window.location.origin);
      if (args.query) for (const [k, v] of Object.entries(args.query)) url.searchParams.set(k, v);
      try {
        const res = await fetch(url.toString(), {
          method: args.method,
          headers: { 'content-type': 'application/json' },
          body: args.body ? JSON.stringify(args.body) : undefined,
        });
        if (!res.ok) {
          const j = await res.json().catch(() => ({})) as { error?: string };
          throw new Error(j.error ?? `${args.method} failed (${res.status})`);
        }
        const result = await res.json() as { blocks?: Block[]; added_id?: string };
        if (result.blocks) {
          setDraft((d) => ({ ...d, blocks: result.blocks }));
          // A queued write that builds on the stored blocks (a canvas item edit) runs before the next render.
          draftRef.current = { ...draftRef.current, blocks: result.blocks };
          setHasWc(true);
          historyRef.current?.record(result.blocks, args.histSig);
          bumpHist();
          reloadPreview();
        }
        setStatus('saved');
        window.setTimeout(() => setStatus('idle'), 1200);
        return result;
      } catch (e) {
        setError((e as Error).message);
        setStatus('error');
        return null;
      }
    });
  }

  async function handleAddBlock(
    typeId: string,
    parentId: string | null = null,
    slotIndex?: number,
    position?: number,
    extraData?: Record<string, unknown>,
    name?: string,
  ): Promise<void> {
    if (lockedNotice()) return;
    const bt = registry.get(typeId);
    const data: Record<string, unknown> = {};
    if (bt) {
      for (const f of bt.schema) {
        if (f.default !== undefined) data[f.name] = f.default;
      }
    }
    Object.assign(data, extraData);
    const result = await callMutation({
      method: 'POST',
      body: {
        block: { type: typeId, data, ...(name ? { name } : {}) },
        parent_id: parentId,
        slot_index: slotIndex,
        position,
      },
    });
    if (result?.added_id) selectBlock(result.added_id);
  }

  // Deleting asks nothing: the notice offers Undo, which restores the block
  // while the deletion is still the latest change.
  async function handleRemove(blockId: string): Promise<void> {
    if (lockedNotice()) return;
    // Land a field edit still on its way first, so it is not lost or sent to a deleted block.
    await fieldFlush.current?.();
    await blockWrite.current.catch(() => {});
    const removed = findBlock(draftRef.current.blocks ?? [], blockId)?.block;
    if (!removed) return;
    const result = await callMutation({ method: 'DELETE', query: { block_id: blockId } });
    if (!result?.blocks) return;
    const after = result.blocks;
    setSelectedId((current) => current && findBlock(after, current) ? current : null);
    const fullLabel = blockLabel(removed, registryRef.current.get(removed.type));
    const label = fullLabel.length > 60 ? `${fullLabel.slice(0, 59)}…` : fullLabel;
    showClipNotice(`Deleted ${label}.`, false, {
      label: 'Undo',
      run: () => {
        if (draftRef.current.blocks !== after) {
          showClipNotice('The page changed after the deletion. Use Undo (⌘Z) to step back.', true);
          return;
        }
        setClipNotice(null);
        void applyHistory('undo');
      },
    });
  }

  async function handleDuplicate(blockId: string): Promise<void> {
    if (lockedNotice()) return;
    const result = await callMutation({ method: 'POST', body: { duplicate_of: blockId } });
    if (result?.added_id) selectBlock(result.added_id);
  }

  const fieldFlush = useRef<(() => Promise<void>) | null>(null);
  const blockWrite = useRef<Promise<void>>(Promise.resolve());
  // Reusable blocks: global block references and block templates.
  async function callReusable(body: Record<string, unknown>): Promise<{ blocks?: Block[]; added_ids?: string[]; reference_id?: string; global_block?: GlobalBlockSummary }> {
    await blockWrite.current.catch(() => {});
    await fieldFlush.current?.();
    return enqueueWrite(async () => {
      const res = await fetch(`${resourceUrl}/blocks/reusable`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const result = await res.json().catch(() => ({})) as { blocks?: Block[]; added_ids?: string[]; reference_id?: string; global_block?: GlobalBlockSummary; error?: string };
      if (!res.ok || !result.blocks) throw new Error(result.error ?? `Request failed (${res.status})`);
      setDraft((d) => ({ ...d, blocks: result.blocks }));
      setHasWc(true);
      historyRef.current?.record(result.blocks, `reusable:${String(body.action)}:${Date.now()}`);
      bumpHist();
      reloadPreview();
      return result;
    });
  }

  const insertTarget = (): { parent_id: string | null; position?: number } =>
    selected?.block.children !== undefined || selected?.block.slots !== undefined ? { parent_id: selected!.block.id, position: 0 } : { parent_id: null };

  async function insertTemplate(templateId: string): Promise<void> {
    if (lockedNotice()) return;
    try {
      const result = await callReusable({ action: 'insert_template', template_id: templateId, ...insertTarget() });
      if (result.added_ids?.[0]) selectBlock(result.added_ids[0]);
    } catch (e) { setError((e as Error).message); setStatus('error'); }
  }

  // A collection entry goes after the selected block, else at the end; the
  // server writes it into the working copy, so reload the draft from there.
  async function insertFromCollection(entry: CollectionEntryView): Promise<CollectionInsertResult> {
    if (structureLocked) throw new Error(STRUCTURE_LOCKED_NOTE);
    await blockWrite.current.catch(() => {});
    await fieldFlush.current?.();
    return enqueueWrite(async () => {
      const result = await collection.insertIntoPage(entry.id, page.id, selectedIdRef.current);
      const res = await fetch(`${resourceUrl}/blocks`, { headers: { accept: 'application/json' } });
      const body = res.ok ? await res.json().catch(() => ({})) as { blocks?: Block[] } : {};
      if (body.blocks) {
        setDraft((d) => ({ ...d, blocks: body.blocks }));
        setHasWc(true);
        historyRef.current?.record(body.blocks, `collection:${entry.id}:${Date.now()}`);
        bumpHist();
      }
      reloadPreview();
      return result;
    });
  }

  // ─── Copy and paste (block-clipboard.ts) ──────────────────────────────
  // Copy asks the server for the clipboard of the block's current draft, so
  // pending field edits are saved first. Paste goes after the selected block
  // (else at the end); the server writes the working copy, so the draft is
  // reloaded from there, as after a collection insert.
  const [clipNotice, setClipNotice] = useState<{ text: string; error?: boolean; action?: { label: string; run: () => void } } | null>(null);
  const clipNoticeTimer = useRef<number | null>(null);
  function showClipNotice(text: string, error = false, action?: { label: string; run: () => void }): void {
    if (clipNoticeTimer.current) window.clearTimeout(clipNoticeTimer.current);
    setClipNotice({ text, error, action });
    clipNoticeTimer.current = window.setTimeout(() => setClipNotice(null), error || action ? 10000 : 6000);
  }

  /** While the structure is locked: say so and refuse the action. */
  function lockedNotice(): boolean {
    if (!structureLocked) return false;
    showClipNotice(STRUCTURE_LOCKED_NOTE, true);
    return true;
  }

  async function copyBlock(blockId: string, cut = false): Promise<void> {
    // Cutting removes the block: copy only while the structure is locked.
    if (cut && structureLocked) cut = false;
    try {
      await fieldFlush.current?.();
      await blockWrite.current.catch(() => {});
      await editorWrites.current.catch(() => {});
      const result = await copyBlocksToClipboard(siteId, page.id, [blockId]);
      if (cut) {
        await callMutation({ method: 'DELETE', query: { block_id: blockId } });
        if (selectedIdRef.current === blockId) setSelectedId(null);
      }
      showClipNotice(copiedLine(result.count.top, cut));
    } catch (e) {
      showClipNotice((e as Error).message || 'Copying failed', true);
    }
  }

  /**
   * Replace the page's blocks in one undoable step (the template picker's
   * heading fix). The change is computed from the blocks as they are once
   * every queued write has landed, so it never restores an older state.
   */
  async function replaceBlocks(change: (current: Block[]) => Block[], sig: string): Promise<void> {
    if (lockedNotice()) return;
    await blockWrite.current.catch(() => {});
    await fieldFlush.current?.();
    return enqueueWrite(async () => {
      setStatus('saving');
      setError(null);
      try {
        const blocks = change(draftRef.current.blocks ?? []);
        const res = await fetch(workingCopyUrl, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fields: { blocks } }) });
        if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Saving failed (${res.status})`);
        setDraft((d) => ({ ...d, blocks }));
        setHasWc(true);
        historyRef.current?.record(blocks, `${sig}:${Date.now()}`);
        bumpHist();
        setInspectorRevision((value) => value + 1);
        reloadPreview();
        setStatus('saved');
        window.setTimeout(() => setStatus('idle'), 1200);
      } catch (e) {
        setError((e as Error).message);
        setStatus('error');
      }
    });
  }

  async function pasteText(text: string, afterBlockId: string | null = selectedIdRef.current): Promise<void> {
    if (lockedNotice()) return;
    await blockWrite.current.catch(() => {});
    await fieldFlush.current?.();
    return enqueueWrite(async () => {
      setStatus('saving');
      setError(null);
      try {
        const after = afterBlockId && findBlock(draftRef.current.blocks ?? [], afterBlockId) ? afterBlockId : null;
        const result = await pasteClipboardText(siteId, page.id, text, after);
        const res = await fetch(`${resourceUrl}/blocks`, { headers: { accept: 'application/json' } });
        const body = res.ok ? await res.json().catch(() => ({})) as { blocks?: Block[] } : {};
        const blocks = body.blocks ?? result.page.blocks;
        setDraft((d) => ({ ...d, blocks }));
        setHasWc(true);
        historyRef.current?.record(blocks, `paste:${Date.now()}`);
        bumpHist();
        reloadPreview();
        if (result.page.added_ids[0]) selectBlock(result.page.added_ids[0]);
        setStatus('saved');
        window.setTimeout(() => setStatus('idle'), 1200);
        showClipNotice(pastedLine(result));
      } catch (e) {
        setStatus('idle');
        showClipNotice((e as Error).message || 'Pasting failed', true);
      }
    });
  }

  /** A Paste button, or ⌘V in the canvas (quiet: other clipboard content is ignored there, as in the editor). */
  async function pasteFromButton(afterBlockId: string | null, quiet = false): Promise<void> {
    try {
      const text = await readBlockClipboard();
      if (!text) { if (!quiet) showClipNotice('The clipboard holds no copied blocks. Copy a block with ⌘C / Ctrl+C first.', true); return; }
      await pasteText(text, afterBlockId);
    } catch (e) {
      showClipNotice((e as Error).message || 'Pasting failed', true);
    }
  }

  async function saveSiteTemplate(block: Block, name: string, description: string): Promise<SavedTemplate> {
    await fieldFlush.current?.();
    await blockWrite.current.catch(() => {});
    const res = await fetch(`/api/sites/${siteId}/block-templates`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, ...(description ? { description } : {}), from: { page_id: page.id, block_id: block.id } }) });
    const body = await res.json().catch(() => ({})) as { block_template?: BlockTemplate; design_findings?: TemplateDesignFindingView[]; error?: string };
    if (!res.ok || !body.block_template) throw new Error(body.error ?? `Could not save the template (${res.status})`);
    setBlockTemplates(list => [...list, body.block_template!].sort((a, b) => a.name.localeCompare(b.name)));
    return { template: body.block_template, findings: body.design_findings ?? [] };
  }

  function addGlobalBlock(globalBlockId: string): void {
    const target = insertTarget();
    const name = globalBlocks.find(block => block.id === globalBlockId)?.name;
    void handleAddBlock(GLOBAL_BLOCK_TYPE_ID, target.parent_id, target.parent_id ? 0 : undefined, target.position, { global_block_id: globalBlockId }, name);
  }

  const reuseActions = (block: Block): ReuseActions => ({
    async makeGlobal(name) {
      const result = await callReusable({ action: 'make_global', block_id: block.id, name });
      if (result.global_block) setGlobalBlocks(list => [...list, { ...result.global_block!, content_mode: 'blocks' }]);
      if (result.reference_id) selectBlock(result.reference_id);
    },
    async detach() {
      const result = await callReusable({ action: 'detach', block_id: block.id });
      if (result.added_ids?.[0]) selectBlock(result.added_ids[0]);
    },
    async saveTemplate(name, description) {
      return saveSiteTemplate(block, name, description);
    },
    templateSaved(template) {
      setBlockTemplates(list => list.map(item => item.id === template.id ? template : item));
    },
    // The collection saves existing site items, so the block becomes a site
    // template first (the same flow as Save as template) and that is saved.
    ...(collection.entries && block.type !== GLOBAL_BLOCK_TYPE_ID ? {
      async saveToCollection(name: string, description: string, category: string) {
        const { template } = await saveSiteTemplate(block, name, description);
        await collection.save(templateSaveKind(template), template.id, { name, description, category });
      },
    } : {}),
    ...(canManageBlockTypes && !registry.get(block.type)?.composition?.length && block.type !== GLOBAL_BLOCK_TYPE_ID ? {
      turnIntoBlockType: {
        candidates: propCandidates(block, registry),
        takenNames: [...registry.values()].map(type => type.name).concat(customTypes.map(type => type.id)),
        async submit({ name, label, picks }) {
          await blockWrite.current.catch(() => {});
          await fieldFlush.current?.();
          const current = findBlock(draftRef.current.blocks ?? [], block.id)?.block ?? block;
          const { composition, schema, data } = compositionFromSelection(current, picks, registry);
          const res = await fetch(`/api/sites/${siteId}/blocks/types`, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name, label, category: 'custom', schema, composition }),
          });
          const body = await res.json().catch(() => ({})) as { block_type?: BlockType; error?: string; problems?: Array<{ severity: string; message: string }> };
          if (!res.ok || !body.block_type) {
            const problems = (body.problems ?? []).filter(problem => problem.severity === 'error').map(problem => problem.message);
            throw new Error(problems.length ? problems.join(' ') : body.error ?? `Could not create the block type (${res.status})`);
          }
          const created = body.block_type;
          setCustomTypes(list => [...list.filter(type => type.id !== created.id), created]);
          const instance: Block = { id: newBlockId(), type: created.id, data, ...(current.name ? { name: current.name } : {}) };
          await writeTree(replaceBlockIn(draftRef.current.blocks ?? [], current.id, [instance]), `turn-into:${created.id}`);
          selectBlock(instance.id);
          setInspectorNotice({ blockId: instance.id, text: `Created the block type “${created.label}”. This block is now one, and the block library offers it on every page.` });
        },
      } satisfies TurnIntoBlockTypeAction,
    } : {}),
    ...(registry.get(block.type)?.composition?.length ? {
      async detachComposed() {
        await blockWrite.current.catch(() => {});
        await fieldFlush.current?.();
        const type = registry.get(block.type)!;
        const current = findBlock(draftRef.current.blocks ?? [], block.id)?.block ?? block;
        const pages = await loadInternalPages(siteId).catch(() => []);
        const blocks = detachComposedInstance(current, type, (pageId) => pages.find(candidate => candidate.id === pageId)?.url || undefined);
        await writeTree(replaceBlockIn(draftRef.current.blocks ?? [], current.id, blocks), `detach-composed:${current.id}`);
        selectBlock(blocks[0]?.id ?? null);
        if (blocks[0]) setInspectorNotice({ blockId: blocks[0].id, text: `Detached: the blocks of “${type.label}” are now on this page.` });
      },
    } : {}),
  });

  /** Replace the whole block tree in the working copy (one undo step). */
  async function writeTree(blocks: Block[], sig: string): Promise<void> {
    return enqueueWrite(async () => {
      setStatus('saving');
      setError(null);
      const res = await fetch(workingCopyUrl, {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ fields: { blocks } }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({})) as { error?: string };
        setStatus('error');
        setError(j.error ?? `Could not save the page draft (${res.status})`);
        throw new Error(j.error ?? `Could not save the page draft (${res.status})`);
      }
      setDraft((d) => ({ ...d, blocks }));
      setHasWc(true);
      historyRef.current?.record(blocks, `${sig}:${Date.now()}`);
      bumpHist();
      setStatus('saved');
      window.setTimeout(() => setStatus('idle'), 1200);
      reloadPreview();
    });
  }

  function handleUpdateOverrides(blockId: string, overrides: Block['style_overrides']): Promise<void> {
    const write = blockWrite.current.catch(() => {}).then(async () => {
      const result = await callMutation({ method: 'PATCH', body: { block_id: blockId, style_overrides: overrides ?? {} }, histSig: `overrides:${blockId}` });
      if (!result) throw new Error('Could not save the block draft. Retry the edit before saving.');
    });
    blockWrite.current = write;
    return write;
  }

  /**
   * `build`, when given, makes the patch once the earlier writes are stored, so
   * a patch built from the block's current data (a canvas item edit replaces the
   * whole list) keeps the edits queued before it.
   */
  function handleUpdateData(blockId: string, data: Record<string, unknown>, build?: () => Record<string, unknown> | null): Promise<void> {
    // Serialize edits so a slower response cannot overwrite a newer block tree.
    const sig = `patch:${blockId}:${Object.keys(data).sort().join(',')}`;
    const write = blockWrite.current.catch(() => {}).then(async () => {
      const patch = build ? build() : data;
      if (!patch) return;
      const result = await callMutation({ method: 'PATCH', body: { block_id: blockId, data: patch }, histSig: sig });
      if (!result) throw new Error('Could not save the block draft. Retry the edit before saving.');
    });
    blockWrite.current = write;
    return write;
  }

  // ─── Undo / redo ──────────────────────────────────────────────────────
  // A step re-applies a recorded snapshot by PUTting it into the working
  // copy (whole-field `blocks` write — the same channel meta autosave
  // uses). On network failure the pointer is rolled back so the stack
  // never drifts from what's actually on the server.
  async function applyHistory(direction: 'undo' | 'redo'): Promise<void> {
    try {
      await fieldFlush.current?.();
      await blockWrite.current;
    } catch (e) {
      setError((e as Error).message);
      setStatus('error');
      return;
    }
    return enqueueWrite(async () => {
      const h = historyRef.current;
      if (!h) return;
      const snap = direction === 'undo' ? h.undo() : h.redo();
      if (!snap) return;
      setStatus('saving');
      setError(null);
      try {
        const res = await fetch(workingCopyUrl, {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ fields: { blocks: snap } }),
        });
        if (!res.ok) {
          const j = await res.json().catch(() => ({})) as { error?: string };
          throw new Error(j.error ?? `${direction} failed (${res.status})`);
        }
        setDraft((d) => ({ ...d, blocks: snap }));
        setHasWc(true);
        if (selectedIdRef.current && !findBlock(snap, selectedIdRef.current)) setSelectedId(null);
        setInspectorRevision((value) => value + 1);
        setStatus('saved');
        window.setTimeout(() => setStatus('idle'), 1200);
        reloadPreview();
      } catch (e) {
        if (direction === 'undo') h.revertUndo(); else h.revertRedo();
        setError((e as Error).message);
        setStatus('error');
      }
      bumpHist();
    });
  }
  // Keyboard shortcuts. Installed once; handlers go through a ref so the
  // stable listener always sees the latest closures. Editable targets are
  // skipped — text inputs keep native undo/select-all, and Delete while
  // typing must never remove a block.
  const shortcutsRef = useRef({
    history: applyHistory,
    duplicate: handleDuplicate,
    remove: handleRemove,
    save: saveAll,
  });
  shortcutsRef.current = { history: applyHistory, duplicate: handleDuplicate, remove: handleRemove, save: saveAll };
  const clipboardRef = useRef({ copy: copyBlock, paste: pasteText, pasteFromButton });
  clipboardRef.current = { copy: copyBlock, paste: pasteText, pasteFromButton };

  // Cmd/Ctrl+C, X and V for the selected block (block-clipboard.ts); text
  // fields keep their own. Installed once, like the shortcuts below.
  useEffect(() => installClipboardShortcuts(window, {
    canCopy: () => Boolean(selectedIdRef.current),
    copy: (cut) => { if (selectedIdRef.current) void clipboardRef.current.copy(selectedIdRef.current, cut); },
    paste: (text) => { void clipboardRef.current.paste(text); },
  }), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      // A dialog, menu or overlay has the keys: Backspace in the media picker must not delete the block behind it.
      if (document.querySelector('dialog[open]') || t?.closest?.('dialog,[role="dialog"],[aria-modal="true"],.pmenu__panel')) return;
      const s = shortcutsRef.current;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (mod && k === 'z') {
        e.preventDefault();
        void s.history(e.shiftKey ? 'redo' : 'undo');
      } else if (mod && k === 'y') {
        e.preventDefault();
        void s.history('redo');
      } else if (mod && k === 'd' && selectedIdRef.current) {
        e.preventDefault();
        void s.duplicate(selectedIdRef.current);
      } else if (mod && k === 's') {
        // Take over the browser's save-page dialog even with nothing selected.
        e.preventDefault();
        void s.save();
      } else if (!mod && (e.key === 'Delete' || e.key === 'Backspace') && selectedIdRef.current) {
        e.preventDefault();
        void s.remove(selectedIdRef.current);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  async function handleRename(blockId: string, name: string): Promise<void> {
    // Empty name clears the custom label back to the derived one (server trims).
    await callMutation({ method: 'PATCH', body: { block_id: blockId, name } });
  }

  async function handleMove(blockId: string, targetParentId: string | null, targetSlotIndex?: number, targetPosition?: number): Promise<void> {
    if (lockedNotice()) return;
    await callMutation({
      method: 'PUT',
      body: {
        block_id: blockId,
        target_parent_id: targetParentId,
        target_slot_index: targetSlotIndex,
        target_position: targetPosition,
      },
    });
  }

  // ─── Drag-and-drop (library → tree, tree → tree) ──────────────────────
  // The shared hook owns the drag session for the whole left panel; it
  // computes the live drop position (container + gap) that the colored
  // drop-line renders, and dispatches an add or move on drop.
  const dnd = useBlockDnd({
    blocks: draft.blocks ?? [],
    registry,
    icons: ICONS,
    onAdd: (typeId, parentId, slotIdx, position) => void handleAddBlock(typeId, parentId, slotIdx, position),
    onMove: (blockId, parentId, slotIdx, position) => void handleMove(blockId, parentId, slotIdx, position),
    // Reveal the tree so a library-dragged block has a landing zone.
    onNewDragStart: () => setLeftTab('structure'),
    // Also let blocks be dropped straight onto the live preview canvas.
    canvas: {
      getIframe: () => iframeRef.current,
      getScale: () => scaleRef.current,
      getGeometry: () => canvasGeometryRef.current,
      sendCommand: postCanvasCommand,
    },
  });

  // ─── Page meta (title + SEO) ──────────────────────────────────────────
  // Block content autosaves through the /blocks endpoint (working-copy
  // mode); page metadata autosaves to the same working copy via the
  // working-copy PUT. Nothing touches the canonical page until saveAll().
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const registryRef = useRef(registry);
  registryRef.current = registry;

  // ─── Opaque-origin editor canvas bridge ───────────────────────────────
  const inlineCommitRef = useRef(handleUpdateData);
  inlineCommitRef.current = handleUpdateData;
  // An edit the canvas cannot store must not look stored: say where the text
  // is edited and redraw the canvas so it shows the saved text again.
  const inlineRefusedRef = useRef<(lock: unknown, refused: boolean) => void>(() => {});
  inlineRefusedRef.current = (lock, refused) => {
    showClipNotice(canvasEditLockedNote(lock), refused);
    if (refused) reloadPreview();
  };

  useEffect(() => {
    const ifr = iframeRef.current;
    if (!ifr) return;
    const firstExisting = (ids: unknown): string | null => {
      if (!Array.isArray(ids)) return null;
      return ids.find((id): id is string => typeof id === 'string' && Boolean(findBlock(draftRef.current.blocks ?? [], id))) ?? null;
    };
    const receive = (event: MessageEvent) => {
      if (!isEditorCanvasMessage(event, ifr, canvasId, previewOrigin)) return;
      const data = event.data;
      if (data.type === 'history' && (data.direction === 'undo' || data.direction === 'redo')) {
        void shortcutsRef.current.history(data.direction);
      } else if (data.type === 'clipboard' && (data.action === 'copy' || data.action === 'cut' || data.action === 'paste')) {
        // The canvas forwards the keys only; the clipboard is read and written here.
        editorFocusRef.current?.focus({ preventScroll: true });
        if (data.action === 'paste') void clipboardRef.current.pasteFromButton(selectedIdRef.current, true);
        else if (selectedIdRef.current) void clipboardRef.current.copy(selectedIdRef.current, data.action === 'cut');
      } else if (data.type === 'geometry' && Array.isArray(data.blocks) && data.body && typeof data.body === 'object') {
        canvasGeometryRef.current = { blocks: data.blocks.slice(0, 5000), body: data.body } as CanvasGeometry;
      } else if (data.type === 'select') {
        // Selecting in the canvas keeps the canvas in view on a phone or
        // tablet; its selection bar opens the block's fields.
        setSelectedId(firstExisting(data.ancestor_ids));
      } else if (data.type === 'shortcut' && (data.action === 'remove' || data.action === 'duplicate')) {
        // Delete/Backspace and ⌘D pressed while the canvas has focus.
        const id = selectedIdRef.current;
        if (id) {
          editorFocusRef.current?.focus({ preventScroll: true });
          void (data.action === 'remove' ? shortcutsRef.current.remove(id) : shortcutsRef.current.duplicate(id));
        }
      } else if (data.type === 'hover') {
        const id = firstExisting(data.ancestor_ids);
        if (id !== hoverIdRef.current) {
          hoverIdRef.current = id;
          postCanvasCommand({ action: 'highlight', selected_id: selectedIdRef.current, hover_id: id });
        }
      } else if (data.type === 'edit') {
        // Only a field the renderer marked inline-editable for this block.
        const accept = () => acceptedCanvasEdit(data, (id) => findBlock(draftRef.current.blocks ?? [], id)?.block, registryRef.current);
        const edit = accept();
        // A failed write is already shown as the editor's error. The patch is
        // rebuilt when the write runs, so quick edits of two items both stay.
        if (edit) inlineCommitRef.current(edit.blockId, edit.data, () => accept()?.data ?? null)
          .then(() => { if (edit.blockId === selectedIdRef.current) reloadInspector(); })
          .catch(() => {});
        else inlineRefusedRef.current('panel', true);
      } else if (data.type === 'edit_locked') {
        inlineRefusedRef.current(data.lock, false);
      } else if (data.type === 'scroll' && typeof data.scroll_y === 'number' && Number.isFinite(data.scroll_y)) {
        canvasScrollRef.current = data.scroll_y;
      } else if (data.type === 'ready') {
        setCanvasLoading(false);
        postCanvasCommand({ action: 'highlight', selected_id: selectedIdRef.current, hover_id: hoverIdRef.current });
        const labels: Record<string, string> = {};
        forEachBlock(draftRef.current.blocks ?? [], (block) => {
          const label = placeholderLabelFor(block, registryRef.current.get(block.type));
          if (label) labels[block.id] = label;
        });
        postCanvasCommand({ action: 'placeholders', labels });
        postCanvasCommand({ action: 'extension_context', context: extensionPreviewContextRef.current });
        if (restoreCanvasScrollRef.current !== null) {
          postCanvasCommand({ action: 'scroll', scroll_y: restoreCanvasScrollRef.current });
          restoreCanvasScrollRef.current = null;
        }
        postCanvasCommand({ action: 'geometry' });
      }
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [canvasId, canvasRevision]);

  // Keep the canvas outline in sync when selection changes from the tree.
  useEffect(() => {
    postCanvasCommand({ action: 'highlight', selected_id: selectedId, hover_id: hoverIdRef.current });
  }, [selectedId, canvasId, previewOrigin]);

  const metaSaveTimer = useRef<number | null>(null);
  const pendingMeta = useRef<Record<string, unknown>>({});

  const metaWrite = useRef<Promise<void>>(Promise.resolve());
  function flushMetaToWc(): Promise<void> {
    const write = metaWrite.current.catch(() => {}).then(writePendingMeta);
    metaWrite.current = write;
    return write;
  }

  async function writePendingMeta(): Promise<void> {
    const fields = pendingMeta.current;
    if (Object.keys(fields).length === 0) return;
    pendingMeta.current = {};
    setStatus('saving');
    setError(null);
    try {
      const res = await fetch(workingCopyUrl, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ fields }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(j.error ?? `Autosave failed (${res.status})`);
      }
      setHasWc(true);
      setStatus('saved');
      window.setTimeout(() => setStatus('idle'), 1200);
      if (changesVisualPreview(fields)) reloadPreview();
    } catch (e) {
      // Keep the fields pending so the next edit retries them.
      pendingMeta.current = { ...fields, ...pendingMeta.current };
      setError((e as Error).message);
      setStatus('error');
      throw e;
    }
  }

  function updateMeta<K extends keyof Page>(key: K, value: Page[K]): void {
    if (JSON.stringify(draft[key]) === JSON.stringify(value) && !(key in pendingMeta.current)) return;
    setDraft((d) => ({ ...d, [key]: value }));
    setHasWc(true);
    pendingMeta.current[key] = value;
    if (metaSaveTimer.current) window.clearTimeout(metaSaveTimer.current);
    metaSaveTimer.current = window.setTimeout(() => { void flushMetaToWc().catch(() => {}); }, 700);
  }

  async function flushPendingDraft(): Promise<void> {
    if (metaSaveTimer.current) window.clearTimeout(metaSaveTimer.current);
    await fieldFlush.current?.();
    await blockWrite.current;
    await editorWrites.current;
    await flushMetaToWc();
  }

  async function reviewChanges(): Promise<void> {
    try {
      await flushPendingDraft();
      setReviewOpen(true);
    } catch (e) {
      setError((e as Error).message);
      setStatus('error');
    }
  }

  // ─── Deliberate actions (Publish menu) ────────────────────────────────

  /** Save = commit the working copy server-side through the shared commit
   *  path (revision snapshot, SEO transform, redirect hygiene — same as
   *  agents use via the v1 API). Status is deliberately excluded — it has
   *  its own action below and never rides along with a content save. */
  const savedRecord = { content_type: draft.content_type, own_page: draft.own_page !== false && Boolean(contentType?.route_template) };

  /** Saves the working copy; `announce: false` leaves the notice to a caller that saves more. Resolves with success. */
  async function saveAll({ announce = true }: { announce?: boolean } = {}): Promise<boolean> {
    if (metaSaveTimer.current) window.clearTimeout(metaSaveTimer.current);
    setStatus('saving');
    setError(null);
    const wcUrl = workingCopyUrl;
    previewRefresh.hold();
    try {
      await flushPendingDraft();
      const res = await fetch(wcUrl, { method: 'POST' });
      if (!res.ok) {
        const j = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(j.error ?? `Save failed (${res.status})`);
      }
      const saved = await res.json();
      setLayoutWarnings((saved.layout_warnings ?? []).map((warning: { message: string }) => warning.message));
      setHasWc(false);
      setDraft((d) => ({ ...d, date_updated: new Date().toISOString() }));
      if (announce) announceSaved({ status: draft.status, record: savedRecord });
      setStatus('saved');
      window.setTimeout(() => setStatus('idle'), 1200);
      // The flush above may already have reloaded the canvas, but that render
      // ran during the commit and can read the page before it and the working
      // copy after it (the edits before this save). Render the saved page.
      reloadPreview();
      return true;
    } catch (e) {
      setError((e as Error).message);
      setStatus('error');
      return false;
    }
    finally { previewRefresh.release(); }
  }

  async function discardWc(): Promise<void> {
    try {
      await flushPendingDraft();
      await enqueueWrite(async () => {
        const res = await fetch(workingCopyUrl, { method: 'DELETE' });
        if (!res.ok) throw new Error('Could not discard the draft. Please try again.');
        window.location.reload();
      });
    } catch (e) {
      setError((e as Error).message);
      setStatus('error');
    }
  }

  async function changeSchedule(field: 'publish_at' | 'unpublish_at', iso: string | null): Promise<void> {
    setStatus('saving');
    setError(null);
    try {
      const res = await fetch(resourceUrl, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ [field]: iso }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(j.error ?? `Scheduling failed (${res.status})`);
      }
      setDraft((d) => ({ ...d, [field]: iso }));
      setStatus('saved');
      window.setTimeout(() => setStatus('idle'), 1200);
    } catch (e) {
      setError((e as Error).message);
      setStatus('error');
    }
  }

  async function changeStatus(next: string): Promise<void> {
    // A status applies to the saved page: save unsaved edits with it, so the
    // notice never says "Saved" while they are still only in the draft.
    if (hasWc && !(await saveAll({ announce: false }))) return;
    setStatus('saving');
    setError(null);
    try {
      const res = await fetch(resourceUrl, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ status: next }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(j.error ?? `Status change failed (${res.status})`);
      }
      setDraft((d) => ({ ...d, status: next as Page['status'], date_updated: new Date().toISOString() }));
      announceSaved({ status: next, was: draft.status, record: savedRecord });
      setStatus('saved');
      window.setTimeout(() => setStatus('idle'), 1200);
      reloadPreview();
    } catch (e) {
      setError((e as Error).message);
      setStatus('error');
    }
  }

  const componentWidths = selected?.block.data.responsive_breakpoints as ResponsiveBreakpoints | null | undefined;
  const effectiveWidths = componentWidths ?? responsiveBreakpoints;
  const deviceWidth = breakpointPreviewWidth(activeBp, resolveBreakpointWidths(effectiveWidths));
  // Scale-to-fit math: a numeric preset wider than the available panel is
  // shrunk with a CSS transform so its FULL width still renders (the iframe's
  // own @media queries then react to the real preset width, not the panel's).
  const numericW = typeof deviceWidth === 'number' ? deviceWidth : null;
  const availW = Math.max(1, panelSize.w - 32); // centerPanel has 1rem padding each side
  const availH = Math.max(1, panelSize.h - 32);
  const previewScale = numericW ? Math.min(1, availW / numericW) : 1;
  scaleRef.current = previewScale;
  const frameW: number | string = numericW ?? '100%';
  const frameH: number | string = numericW ? availH / previewScale : '100%';
  const selectedBlockType = selected ? registry.get(selected.block.type) : undefined;

  function configureExtensionPreview(): void {
    const componentId = selectedBlockType?.extension?.component_id;
    if (!componentId) return;
    const current = extensionPreviewContextRef.current[componentId] ?? {};
    const value = window.prompt(
      'Synthetic URL context for this preview only (JSON object). It is never saved in block data.',
      JSON.stringify(current, null, 2),
    );
    if (value === null) return;
    try {
      const parsed = JSON.parse(value) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.values(parsed).some((entry) => typeof entry !== 'string')) {
        throw new Error('Every value must be a string.');
      }
      extensionPreviewContextRef.current = {
        ...extensionPreviewContextRef.current,
        [componentId]: parsed as Record<string, string>,
      };
      postCanvasCommand({ action: 'extension_context', context: extensionPreviewContextRef.current });
    } catch (contextError) {
      setError(contextError instanceof Error ? contextError.message : 'Invalid preview context');
    }
  }

  return (
    <SiteStylesContext.Provider value={siteStyles ?? []}>
    <RenderVersionContext.Provider value={renderVersion ?? null}>
    <SiteFontsContext.Provider value={siteFonts ?? null}>
    <SiteColorsContext.Provider value={siteColors ?? null}>
    <GlobalBlocksContext.Provider value={{ siteId, blocks: globalBlocks }}>
    <div ref={editorFocusRef} tabIndex={-1} className="block-editor" data-mobile-pane={mobilePane}>
      <header className="block-editor__topbar">
        <div className="block-editor__identity">
          <a href={`/app/sites/${siteId}/pages`} style={exitBtn} className="block-editor__exit" title="Exit editor">
            <ArrowLeft size={14} /> Exit editor
          </a>
          <strong className="block-editor__title" title={draft.title}>{draft.title}</strong>
          <span className="block-editor__slug">{address && draft.slug === page.slug && draft.path === page.path ? address : draft.slug.startsWith('/') ? draft.slug : `/${draft.slug}`}</span>
          <div className="block-editor__status" role="status"><DocStatus
            save={status}
            dirty={hasWc}
            error={error}
            pubStatus={draft.status}
            docUpdatedAt={draft.date_updated ?? null}
            lastDeployedAt={lastDeployedAt}
          /></div>
          {clipNotice && <p className="block-editor__clip-notice" role={clipNotice.error ? 'alert' : 'status'} data-error={clipNotice.error ? 'true' : undefined}>
            {clipNotice.text}
            {clipNotice.action && <> <button type="button" className="block-editor__notice-action" onClick={clipNotice.action.run}>{clipNotice.action.label}</button></>}
          </p>}
        </div>
        <div className="block-editor__actions">
          <div style={{ display: 'flex', gap: '0.125rem' }}>
            <button
              type="button"
              style={histBtn(!historyRef.current?.canUndo())}
              disabled={!historyRef.current?.canUndo()}
              onClick={() => void applyHistory('undo')}
              title="Undo (⌘Z)"
            >
              <Undo2 size={14} />
            </button>
            <button
              type="button"
              style={histBtn(!historyRef.current?.canRedo())}
              disabled={!historyRef.current?.canRedo()}
              onClick={() => void applyHistory('redo')}
              title="Redo (⇧⌘Z)"
            >
              <Redo2 size={14} />
            </button>
          </div>
          <div className="block-editor__desktop-devices"><DeviceToggle responsiveBreakpoints={effectiveWidths} activeBp={activeBp} onChange={setActiveBp} /></div>
          {selectedBlockType?.extension && <button type="button" style={metaBtn(false)} onClick={configureExtensionPreview} title="Set URL values for the Extension preview without saving them">
            URL context
          </button>}
          <button
            type="button"
            style={metaBtn(!selectedId)}
            onClick={showPageSettings}
            aria-label="Page settings"
            title="Page metadata — title & SEO"
          >
            <SlidersHorizontal size={14} /> Meta
          </button>
          <PublishMenu
            siteId={siteId}
            pubStatus={draft.status}
            statusOptions={PAGE_STATUS_OPTIONS}
            hasUnsaved={hasWc}
            saving={status === 'saving'}
            onSave={saveAll}
            onDiscard={discardWc}
            onStatusChange={changeStatus}
            docUpdatedAt={draft.date_updated ?? null}
            lastDeployedAt={lastDeployedAt}
            previewUrl={previewUrl}
            liveUrl={liveUrl}
            scheduledPublishAt={draft.publish_at ?? null}
            scheduledUnpublishAt={draft.unpublish_at ?? null}
            onSchedule={changeSchedule}
            onReviewChanges={() => { void reviewChanges(); }}
          />
          {reviewOpen && (
            <ReviewChanges
              siteId={siteId}
              pageId={page.id}
              changesUrl={`${resourceUrl}/changes`}
              previewOrigin={previewOrigin}
              previewUrl={previewUrl}
              onClose={() => setReviewOpen(false)}
            />
          )}
        </div>
      </header>
      {layoutWarnings.length > 0 && <div role="status" data-layout-warnings style={{ flexShrink: 0, padding: '.75rem 1rem', background: '#422006', color: '#fef3c7', maxHeight: '25vh', overflow: 'auto', fontSize: '.85rem' }}>
        <strong>Saved — check page spacing</strong>
        {layoutWarnings.map((message, i) => <p key={i} style={{ margin: '.4rem 0', overflowWrap: 'anywhere' }}>{message}</p>)}
        <button type="button" onClick={() => setLayoutWarnings([])}>Dismiss spacing warning</button>
      </div>}

      <nav className="block-editor__mobile-nav" aria-label="Editor panels">
        {(['blocks', 'preview', 'fields'] as const).map((pane) => (
          <button type="button" key={pane} aria-pressed={mobilePane === pane}
            aria-controls={`block-editor-${pane}`} onClick={() => setMobilePane(pane)}>
            {pane === 'blocks' ? 'Blocks' : pane === 'preview' ? 'Preview' : selectedId ? 'Edit block' : 'Settings'}
          </button>
        ))}
      </nav>
      <DndContext {...dnd.contextProps}>
      <div className="block-editor__body">
        {/* Left panel: tabs + content */}
        <aside id="block-editor-blocks" className="block-editor__blocks">
          <div style={tabBar}>
            {!structureLocked && <button
              type="button"
              style={tabBtn(leftTab === 'add')}
              onClick={() => setLeftTab('add')}
            >
              <Plus size={14} /> Add
            </button>}
            <button
              type="button"
              style={tabBtn(leftTab === 'structure')}
              onClick={() => setLeftTab('structure')}
            >
              <GripVertical size={14} /> Structure
            </button>
          </div>
          <div className="block-editor__block-list">
            {structureLocked && <p role="note" className="block-editor__locked-note" data-structure-locked>{STRUCTURE_LOCKED_NOTE}</p>}
            {leftTab === 'add' && !structureLocked && (
              <BlockLibrary
                registry={registry}
                customTypes={customTypes}
                reusable={{ globalBlocks, templates: blockTemplates, onAddGlobal: addGlobalBlock, onInsertTemplate: (id) => void insertTemplate(id), collection: { siteId, entries: collection.entries, onInsert: insertFromCollection } }}
                onAdd={(typeId) => {
                  if (selected?.block.children !== undefined || selected?.block.slots !== undefined) {
                    handleAddBlock(typeId, selected.block.id, 0);
                  } else {
                    handleAddBlock(typeId);
                  }
                }}
              />
            )}
            {(leftTab === 'structure' || structureLocked) && (
              <BlockTree
                locked={structureLocked}
                blocks={draft.blocks ?? []}
                selectedId={selectedId}
                onSelect={selectBlock}
                onRemove={handleRemove}
                onDuplicate={handleDuplicate}
                onCopy={(id) => void copyBlock(id)}
                onPaste={(id) => void pasteFromButton(id)}
                onRename={handleRename}
                registry={registry}
                dropTarget={dnd.dropTarget}
              />
            )}
          </div>
        </aside>

        {/* Center: preview */}
        <section id="block-editor-preview" className="block-editor__preview">
          <div className="block-editor__mobile-devices"><DeviceToggle responsiveBreakpoints={effectiveWidths} activeBp={activeBp} onChange={setActiveBp} /></div>
          <div ref={centerRef} className="block-editor__canvas">
          <div style={frameOuter}>
            <div style={{
              width: typeof frameW === 'number' ? `${frameW}px` : frameW,
              height: typeof frameH === 'number' ? `${frameH}px` : frameH,
              flex: '0 0 auto',
              transform: previewScale < 1 ? `scale(${previewScale})` : undefined,
              transformOrigin: 'top center',
              boxShadow: '0 0 0 1px #2a2a30', borderRadius: 8, overflow: 'hidden', background: '#fff',
            }}>
              {canvasId && <iframe
                key={canvasRevision}
                ref={iframeRef}
                src={previewUrl + (previewUrl.includes('?') ? '&' : '?') + `embed=1&interactive=1&canvas=${encodeURIComponent(canvasId)}`}
                title="Preview"
                sandbox={editorCanvasSandbox(previewOrigin)}
                aria-busy={canvasLoading}
                style={{ width: '100%', height: '100%', border: 'none', pointerEvents: canvasLoading ? 'none' : undefined }}
              />}
            </div>
          </div>
          </div>
          {selected && <div className="block-editor__canvas-selection" role="group" aria-label="Selected block">
            <span className="block-editor__canvas-selection-label">
              <strong>{blockLabel(selected.block, registry.get(selected.block.type))}</strong>
              {inlineEditableTextFields(selected.block, registry).length > 0 && <small>Tap its text again to edit it here.</small>}
            </span>
            <button type="button" onClick={() => setMobilePane('fields')}>Edit block</button>
            {!structureLocked && <button type="button" onClick={() => void handleRemove(selected.block.id)} aria-label={`Delete ${blockLabel(selected.block, registry.get(selected.block.type))}`} title="Delete">
              <Trash2 size={16} aria-hidden="true" />
            </button>}
          </div>}
        </section>

        {/* Right: field form */}
        <aside id="block-editor-fields" className="block-editor__fields" onBlur={(event) => {
          if (!inspectorReloadWaiting.current || event.currentTarget.contains(event.relatedTarget as Node | null)) return;
          inspectorReloadWaiting.current = false;
          void Promise.resolve(fieldFlush.current?.()).then(() => blockWrite.current).catch(() => {}).then(() => setInspectorRevision((value) => value + 1));
        }}>
          {selected && inspectorNotice?.blockId === selected.block.id && <p role="status" className="block-composed-note">{inspectorNotice.text}</p>}
          {selected ? (
            <BlockFieldForm
                responsiveBreakpoints={responsiveBreakpoints}
              key={`${selected.block.id}:${inspectorRevision}`}
              flushRef={fieldFlush}
              onDirty={() => setHasWc(true)}
              siteId={siteId}
              block={selected.block}
              blockType={registry.get(selected.block.type) ?? null}
              activeBp={activeBp}
              onChange={(data) => handleUpdateData(selected.block.id, data)}
              onStyleOverrides={(overrides) => handleUpdateOverrides(selected.block.id, overrides)}
              reuse={structureLocked ? undefined : reuseActions(selected.block)}
              onRemove={structureLocked ? undefined : () => void handleRemove(selected.block.id)}
              blockTypeHref={canManageBlockTypes && registry.get(selected.block.type)?.origin === 'user' ? `/app/sites/${siteId}/blocks?type=${encodeURIComponent(selected.block.type)}` : undefined}
            />
          ) : (
            <MetaPanel
              siteId={siteId}
              page={page}
              contentType={contentType}
              hasUnsaved={hasWc || status === 'saving'}
              draft={draft}
              onChange={updateMeta}
              beforeLeave={flushPendingDraft}
              canWrite={canWrite}
              onFixHeadings={() => { void replaceBlocks(current => resolveTemplateH1Conflict(current, draftRef.current.title ?? page.title), 'fix-headings'); }}
              structureLocked={structureLocked}
            />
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

// ─── Block library ──────────────────────────────────────────────────────

export function BlockLibrary({
  registry,
  customTypes,
  onAdd,
  reusable,
}: {
  registry: Map<string, BlockType>;
  customTypes: BlockType[];
  onAdd: (typeId: string) => void;
  /** Global blocks and block templates, offered above the block types (page editor). */
  reusable?: {
    globalBlocks: GlobalBlockSummary[];
    templates: BlockTemplate[];
    onAddGlobal: (id: string) => void;
    onInsertTemplate: (id: string) => void;
    /** The organization collection's sections, templates and global blocks. */
    collection?: { siteId: string; entries: CollectionEntryView[] | null; onInsert: (entry: CollectionEntryView) => Promise<CollectionInsertResult> };
  };
}) {
  const [filter, setFilter] = useState('');
  const matches = (text: string) => !filter || text.toLowerCase().includes(filter.toLowerCase());
  const grouped = useMemo(() => {
    const m: Record<string, BlockType[]> = { layout: [], content: [], media: [], custom: [] };
    for (const bt of registry.values()) {
      if (bt.id === 'template_content_slot') continue; // Hide reserved type
      if (bt.id === GLOBAL_BLOCK_TYPE_ID && reusable) continue; // Offered by name under Global blocks
      if (filter && !bt.label.toLowerCase().includes(filter.toLowerCase())) continue;
      const cat = customTypes.find((c) => c.id === bt.id) ? 'custom' : bt.category;
      (m[cat] ||= []).push(bt);
    }
    return m;
  }, [registry, customTypes, filter]);

  return (
    <div>
      <input
        type="search"
        placeholder="Search blocks…"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        style={searchInput}
      />
      {reusable && (() => {
        const templates = reusable.templates.filter(template => matches(`${template.name} ${template.description ?? ''} ${template.category ?? ''}`));
        const globals = reusable.globalBlocks.filter(block => block.content_mode === 'blocks' && matches(block.name));
        return <>
          {templates.length > 0 && <div style={{ marginTop: '1rem' }}>
            <h4 style={catHeading}>Templates</h4>
            <p className="block-library__hint">Inserts a copy you can change on this page.</p>
            {groupBlockTemplates(templates).map(group => <div key={group.category ?? ''} className="block-library__reusable">
              {group.category && <span className="block-library__category">{group.category}</span>}
              {group.templates.map(template => <button key={template.id} type="button" className="block-library__item" onClick={() => reusable.onInsertTemplate(template.id)} title={template.description}>
                {template.preview && <img src={template.preview} alt="" loading="lazy" />}
                <strong>{template.name}{templateKindLabel(template) && <em className="block-library__kind">{templateKindLabel(template)}</em>}</strong>
                {template.description && <span>{template.description}</span>}
                {importedFromLabel(template) && <span>{importedFromLabel(template)}</span>}
              </button>)}
            </div>)}
          </div>}
          {reusable.collection && <CollectionLibrarySection siteId={reusable.collection.siteId} entries={reusable.collection.entries} filter={filter} onInsert={reusable.collection.onInsert} headingStyle={catHeading} />}
          {globals.length > 0 && <div style={{ marginTop: '1rem' }}>
            <h4 style={catHeading}>Global blocks</h4>
            <p className="block-library__hint">Shared: the same content on every page that uses it.</p>
            <div className="block-library__reusable">
              {globals.map(block => <button key={block.id} type="button" className="block-library__item" onClick={() => reusable.onAddGlobal(block.id)}>
                <strong>{block.name}</strong>{block.status === 'draft' && <span>Draft, not shown on pages</span>}
              </button>)}
            </div>
          </div>}
        </>;
      })()}
      {(['layout', 'content', 'media', 'custom'] as const).map((cat) => {
        const items = grouped[cat] ?? [];
        if (!items.length) return null;
        return (
          <div key={cat} style={{ marginTop: '1rem' }}>
            <h4 style={catHeading}>{cat}</h4>
            <div style={libraryGrid}>
              {items.map((bt) => (
                <LibraryCard key={bt.id} bt={bt} onAdd={onAdd} />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// A library entry: click to append, or drag onto the tree to place it at a
// precise spot (the shared DndContext + drop-line handle the positioning).
function LibraryCard({ bt, onAdd }: { bt: BlockType; onAdd: (typeId: string) => void }) {
  const Icon = ICONS[bt.name] ?? Square;
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `lib:${bt.id}`,
    data: { kind: 'new', typeId: bt.id },
  });
  return (
    <button
      ref={setNodeRef}
      type="button"
      onClick={() => onAdd(bt.id)}
      style={{ ...libraryCard, opacity: isDragging ? 0.4 : 1, touchAction: 'pan-y' }}
      title={`Add ${bt.label} — or drag it where you want it`}
      {...attributes}
      {...listeners}
      className="block-editor__library-card"
      onPointerDown={(event) => {
        // Touch users tap to add and swipe to scroll the library. Tree handles
        // still support dragging; desktop library cards remain draggable.
        if (event.pointerType !== 'touch') listeners?.onPointerDown?.(event);
      }}
    >
      <Icon size={20} />
      <span style={{ fontSize: '.8rem' }}>{bt.label}</span>
    </button>
  );
}

// ─── Block tree (Structure) ──────────────────────────────────────────────

// Cross-parent / cross-slot DnD: the parent editor owns ONE DndContext
// (spanning the library + the tree). Each list here (top level, children of
// a container, contents of a slot) gets:
//   - a stable `containerId` string encoding the destination
//   - a `useDroppable` so the empty area is a valid drop target
//   - a SortableContext with the item ids + the containerId itself
//     (so empty lists are still droppable — sortable items pluralise)
//   - a colored drop-line at `dropTarget.index` while a drag hovers it
//
// containerId grammar:
//   "root"                                — top-level page blocks
//   "block:{blockId}:children"            — container's children list
//   "block:{blockId}:slot:{slotIdx}"      — slot N of a slot-container

type TreeCtx = {
  selectedId: string | null;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
  onDuplicate: (id: string) => void;
  /** Copy the block to the clipboard (⌘C). */
  onCopy?: (id: string) => void;
  /** Paste copied blocks after the block (⌘V). */
  onPaste?: (id: string) => void;
  onRename: (id: string, name: string) => void;
  registry: Map<string, BlockType>;
  /** Live drop position from the parent's drag handlers; null when idle. */
  dropTarget: DropTarget | null;
  /** The structure is locked: no dragging, duplicating, pasting or deleting. */
  locked?: boolean;
};

export function BlockTree({
  blocks, selectedId, onSelect, onRemove, onDuplicate, onCopy, onPaste, onRename, registry, dropTarget, locked = false,
}: {
  blocks: Block[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
  onDuplicate: (id: string) => void;
  onCopy?: (id: string) => void;
  onPaste?: (id: string) => void;
  onRename: (id: string, name: string) => void;
  registry: Map<string, BlockType>;
  dropTarget: DropTarget | null;
  locked?: boolean;
}) {
  const ctx: TreeCtx = { selectedId, onSelect, onRemove, onDuplicate, onCopy, onPaste: locked ? undefined : onPaste, onRename, registry, dropTarget, locked };

  // Empty page: still render the (droppable) root list so a block dragged
  // from the library has a landing zone, with a hint above it.
  if (!blocks.length) {
    return (
      <div>
        <div style={emptyHint}>
          <p style={{ marginTop: 0 }}>This page is empty.</p>
          <p style={{ fontSize: '.85rem', opacity: 0.7 }}>
            Drag a block here from <strong>Add</strong> — or click one to append it.
          </p>
        </div>
        <SortableList containerId="root" blocks={[]} depth={0} ctx={ctx} />
      </div>
    );
  }

  return <SortableList containerId="root" blocks={blocks} depth={0} ctx={ctx} />;
}

function SortableList({
  containerId, blocks, depth, ctx,
}: {
  containerId: string;
  blocks: Block[];
  depth: number;
  ctx: TreeCtx;
}) {
  const droppable = useDroppable({ id: containerId, data: { containerId } });
  // Include the containerId in items so the empty area is droppable
  // (SortableContext only treats listed items as drop targets).
  const items = [...blocks.map((b) => b.id), containerId];

  // The gap this list should draw its drop-line at (null = not the active
  // target). `index` is a between-items position: 0..blocks.length.
  const gap = ctx.dropTarget && ctx.dropTarget.containerId === containerId
    ? ctx.dropTarget.index
    : null;

  return (
    <SortableContext items={items} strategy={verticalListSortingStrategy}>
      <ul
        ref={droppable.setNodeRef}
        style={{
          ...treeList,
          marginLeft: depth > 0 ? 8 : 0,
          minHeight: blocks.length === 0 ? 40 : undefined,
          background: droppable.isOver ? 'rgba(99, 102, 241, 0.08)' : 'transparent',
          borderRadius: 4,
          transition: 'background 0.1s',
        }}
      >
        {blocks.length === 0 && gap === null && (
          <li style={emptyDropHint}>
            Drop block here
          </li>
        )}
        {blocks.map((b, i) => (
          <Fragment key={b.id}>
            {gap === i && <DropLine />}
            <SortableBlockNode
              block={b}
              depth={depth}
              containerId={containerId}
              ctx={ctx}
            />
          </Fragment>
        ))}
        {gap === blocks.length && <DropLine />}
      </ul>
    </SortableContext>
  );
}

// The colored insertion marker: a 2px indigo bar drawn in the gap where the
// dragged block will land. Rendered as a non-interactive list item so it
// doesn't register as a sortable/droppable of its own.
function DropLine() {
  return <li aria-hidden style={dropLine} />;
}

function SortableBlockNode({
  block, depth, containerId, ctx,
}: {
  block: Block;
  depth: number;
  containerId: string;
  ctx: TreeCtx;
}) {
  const sortable = useSortable({ id: block.id, data: { containerId }, disabled: ctx.locked });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(sortable.transform),
    transition: sortable.transition,
    opacity: sortable.isDragging ? 0.4 : 1,
  };
  return (
    <li ref={sortable.setNodeRef} style={style}>
      <BlockNodeInner
        block={block}
        depth={depth}
        ctx={ctx}
        dragHandleProps={{ ...sortable.attributes, ...sortable.listeners }}
      />
    </li>
  );
}

function BlockNodeInner({
  block, depth, ctx, dragHandleProps,
}: {
  block: Block;
  depth: number;
  ctx: TreeCtx;
  dragHandleProps?: React.HTMLAttributes<HTMLElement>;
}) {
  const { selectedId, onSelect, onRemove, onDuplicate, onCopy, onPaste, onRename, registry, locked } = ctx;
  const [open, setOpen] = useState(true);
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const bt = registry.get(block.type);
  const Icon = bt ? (ICONS[bt.name] ?? Square) : Square;
  const isSelected = selectedId === block.id;
  const hasChildren = bt?.container === true || bt?.container === false && (block.children?.length ?? 0) > 0;
  // A repeater without an item block repeats its children once per item.
  const isContainer = bt?.container === true || (bt?.container === 'repeater' && Array.isArray(block.children) && !block.data?.item_block);
  const isSlotContainer = bt?.container === 'slots';
  const expandable = isContainer || isSlotContainer
    || (block.children?.length ?? 0) > 0 || (block.slots?.length ?? 0) > 0;
  void hasChildren;

  // Row label priority: a user-given name (double-click to rename) wins;
  // otherwise the block's own content (heading/prose text, button label, image
  // filename, …) — the icon already conveys the type; otherwise the type label
  // for content-less blocks (sections, grids, columns). The fallback reads
  // muted+italic to signal "no content / name yet".
  const summary = blockSummary(block);
  const rowLabel = block.name || summary || bt?.label || block.type;
  const derivedTypeOnly = !block.name && !summary;

  function startRename(): void {
    setNameDraft(block.name ?? '');
    setRenaming(true);
  }
  function commitRename(): void {
    onRename(block.id, nameDraft);
    setRenaming(false);
  }

  return (
    <>
      <div
        className="block-editor__tree-row"
        data-selected={isSelected ? '' : undefined}
        style={treeRow(depth)}
        onClick={() => onSelect(block.id)}
      >
        {locked ? <span style={{ width: 12 }} /> : <span {...dragHandleProps} style={{ ...dragHandle, touchAction: 'none' }} title="Drag to move">
          <GripVertical size={12} />
        </span>}
        {expandable ? (
          <button type="button" style={chevron} onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}>
            {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>
        ) : <span style={{ width: 16 }} />}
        <Icon size={14} />
        {renaming ? (
          <input
            autoFocus
            value={nameDraft}
            placeholder={summary || bt?.label || block.type}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => setNameDraft(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); commitRename(); }
              else if (e.key === 'Escape') { e.preventDefault(); setRenaming(false); }
            }}
            style={renameInput}
          />
        ) : (
          <button type="button" className="block-editor__block-name" aria-label={`Edit ${rowLabel}`}
            title={`${rowLabel} — double-click to rename`}
            onDoubleClick={(e) => { e.stopPropagation(); startRename(); }}
            style={{
              flex: 1, fontSize: '.85rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
              fontStyle: derivedTypeOnly ? 'italic' : 'normal', opacity: derivedTypeOnly ? 0.7 : 1,
            }}
          >
            {rowLabel}
          </button>
        )}
        {/* On a wide screen the actions show on the selected or hovered row, so the name gets the row's width. */}
        <span className="block-editor__tree-actions">
          {!locked && <button
            type="button"
            style={iconBtn}
            onClick={(e) => { e.stopPropagation(); onDuplicate(block.id); }}
            title="Duplicate (⌘D)"
            aria-label={`Duplicate ${rowLabel}`}
          >
            <Copy size={12} />
          </button>}
          {onCopy && <button
            type="button"
            style={iconBtn}
            onClick={(e) => { e.stopPropagation(); onCopy(block.id); }}
            title="Copy (⌘C) — paste on any page or site"
            aria-label={`Copy ${rowLabel}`}
          >
            <ClipboardCopy size={12} />
          </button>}
          {onPaste && <button
            type="button"
            style={iconBtn}
            onClick={(e) => { e.stopPropagation(); onPaste(block.id); }}
            title="Paste after this block (⌘V)"
            aria-label={`Paste after ${rowLabel}`}
          >
            <ClipboardPaste size={12} />
          </button>}
          {!locked && <button
            type="button"
            style={iconBtn}
            onClick={(e) => { e.stopPropagation(); onRemove(block.id); }}
            title="Delete"
            aria-label={`Delete ${rowLabel}`}
          >
            <Trash2 size={12} />
          </button>}
        </span>
      </div>
      {open && isContainer && (
        <SortableList
          containerId={`block:${block.id}:children`}
          blocks={block.children ?? []}
          depth={depth + 1}
          ctx={ctx}
        />
      )}
      {open && isSlotContainer && (
        <div style={{ marginLeft: 8 }}>
          {(block.slots ?? Array.from({ length: bt?.slot_count ?? 0 }, () => [])).map((slot, slotIdx) => (
            <div key={slotIdx} style={{ marginTop: 4 }}>
              <div style={slotLabel}>{bt?.slot_labels?.[slotIdx] ?? `Slot ${slotIdx + 1}`}</div>
              <SortableList
                containerId={`block:${block.id}:slot:${slotIdx}`}
                blocks={slot}
                depth={depth + 1}
                ctx={ctx}
              />
            </div>
          ))}
        </div>
      )}
    </>
  );
}

// ─── Field form ─────────────────────────────────────────────────────────

/**
 * Merge a single-breakpoint edit into a responsive field value.
 *
 * `raw` is the stored value (scalar = "applies everywhere", or a sparse
 * mobile-first object). Editing at `bp` writes that breakpoint; an empty
 * value clears the override. The result collapses back to a scalar when only
 * `mobile` survives, and to `undefined` when nothing is left (caller then
 * falls back to the schema default so the field doesn't go blank).
 */
function mergeResponsive(raw: unknown, bp: Breakpoint, value: unknown): unknown {
  const obj: Partial<Record<Breakpoint, unknown>> = isResponsiveValue(raw)
    ? { ...(raw as Partial<Record<Breakpoint, unknown>>) }
    : raw === undefined || raw === null || raw === ''
      ? {}
      : { mobile: raw };

  const isEmpty = value === undefined || value === null || value === '';
  if (isEmpty) delete obj[bp];
  else obj[bp] = value;

  const keys = Object.keys(obj) as Breakpoint[];
  if (keys.length === 0) return undefined;
  if (keys.length === 1 && keys[0] === 'mobile') return obj.mobile;
  return obj;
}

// ─── Meta panel ─────────────────────────────────────────────────────────
// Shown in the right rail when no block is selected (and reachable any time
// via the "Meta" button in the top bar). Holds page-level metadata — title,
// SEO, template, content mode — so block-mode pages can edit their title/SEO
// without leaving the editor. Saves are debounced by the parent's updateMeta.
function MetaPanel({
  siteId, page, draft, onChange, onFixHeadings, beforeLeave, canWrite = true, contentType, hasUnsaved, structureLocked = false,
}: {
  /** Replaces the page's blocks: the template picker's one-step heading fix. */
  onFixHeadings?: (blocks: Block[]) => void;
  /** Lands edits still waiting to autosave, before the page is duplicated. */
  beforeLeave?: () => Promise<unknown>;
  canWrite?: boolean;
  siteId: string;
  page: Page;
  draft: Page;
  contentType?: ContentType;
  hasUnsaved: boolean;
  /** The page keeps its template and content type while the structure is locked. */
  structureLocked?: boolean;
  onChange: <K extends keyof Page>(key: K, value: Page[K]) => void;
}) {
  const siteStyles = useContext(SiteStylesContext);
  return (
    <div>
      <h3 style={{ margin: '0 0 0.25rem', fontSize: '0.95rem', color: '#fafafa' }}>Page metadata</h3>
      <p style={{ margin: '0 0 1rem', fontSize: '.8rem', color: '#a1a1aa' }}>
        Title &amp; SEO for the whole page. Select a block to edit its content.
      </p>

      <p style={{ margin: '0 0 1rem', fontSize: '.72rem', color: '#a1a1aa' }}>
        Status, saving and deploy live under the <strong>Publish</strong> button, top right.
      </p>

      <div style={fieldGroup}>
        <label htmlFor="block-page-title" style={fieldLabel}>Page title</label>
        <input id="block-page-title"
          style={textInput}
          value={draft.title ?? ''}
          onChange={(e) => onChange('title', e.target.value)}
          placeholder="Page name"
        />
      </div>

      <div style={fieldGroup}>
        <label htmlFor="block-breadcrumb-label" style={fieldLabel}>Breadcrumb label</label>
        <input id="block-breadcrumb-label" style={textInput} maxLength={200} value={draft.breadcrumb_label ?? ''} onChange={(e) => onChange('breadcrumb_label', e.target.value)} placeholder={draft.title || 'Uses the page title'} />
      </div>

      {!contentType?.fields.some(field => field.name === 'excerpt') && (
        <div style={fieldGroup}>
          <label htmlFor="block-excerpt" style={fieldLabel}>Excerpt</label>
          <textarea id="block-excerpt" style={{ ...textInput, minHeight: 64, resize: 'vertical' }} maxLength={1000} value={draft.excerpt ?? ''} onChange={(e) => onChange('excerpt', e.target.value)} placeholder="Short summary for templates and listings" />
        </div>
      )}

      <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', margin: '0 0 1rem', color: '#d4d4d8', fontSize: '.85rem', cursor: 'pointer' }}>
        <input type="checkbox" checked={draft.footer_spacing === 'none'} onChange={e => onChange('footer_spacing', e.target.checked ? 'none' : 'auto')} />
        Meet the footer edge to edge
      </label>
      <div style={fieldGroup}>
        <label htmlFor="block-seo-title" style={fieldLabel}>SEO title</label>
        <input id="block-seo-title"
          style={textInput}
          value={draft.seo_title ?? ''}
          onChange={(e) => onChange('seo_title', e.target.value)}
          placeholder={draft.title || 'Falls back to the page title'}
        />
      </div>

      <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', margin: '0.25rem 0 1rem', color: '#d4d4d8', fontSize: '.85rem', cursor: 'pointer' }}>
        <input
          type="checkbox"
          checked={draft.append_seo_suffix !== false}
          onChange={(e) => onChange('append_seo_suffix', e.target.checked)}
        />
        Append the site SEO suffix
      </label>

      <div style={fieldGroup}>
        <label htmlFor="block-meta-description" style={fieldLabel}>Meta description</label>
        <textarea id="block-meta-description"
          style={{ ...textareaInput, minHeight: '4.5rem' }}
          value={draft.seo_description ?? ''}
          onChange={(e) => onChange('seo_description', e.target.value)}
          placeholder="Short description for search results & sharing"
        />
      </div>

      <div style={fieldGroup}>
        <label htmlFor="block-og-title" style={fieldLabel}>Sharing title</label>
        <input id="block-og-title" style={textInput} value={draft.og_title ?? ''}
          onChange={(e) => onChange('og_title', e.target.value)} placeholder="Uses the SEO title when empty" />
      </div>
      <div style={fieldGroup}>
        <label htmlFor="block-og-description" style={fieldLabel}>Sharing description</label>
        <textarea id="block-og-description" style={textareaInput} value={draft.og_description ?? ''}
          onChange={(e) => onChange('og_description', e.target.value)} placeholder="Uses the meta description when empty" />
      </div>

      <div style={fieldGroup}>
        <label htmlFor="block-og-image" style={fieldLabel}>OG image (URL)</label>
        <input id="block-og-image"
          style={textInput}
          value={draft.og_image ?? ''}
          onChange={(e) => onChange('og_image', e.target.value)}
          placeholder="https://…"
        />
      </div>

      <div style={fieldGroup}>
        <label htmlFor="block-og-alt" style={fieldLabel}>OG image alt text</label>
        <input id="block-og-alt"
          style={textInput}
          value={draft.seo_image_alt ?? ''}
          onChange={(e) => onChange('seo_image_alt', e.target.value)}
          placeholder="Description of the sharing image"
        />
      </div>

      <div style={fieldGroup}>
        <label htmlFor="block-canonical" style={fieldLabel}>Canonical URL</label>
        <input id="block-canonical"
          style={textInput}
          value={draft.canonical_url ?? ''}
          onChange={(e) => onChange('canonical_url', e.target.value)}
          placeholder="Leave empty for the default"
        />
      </div>

      <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', margin: '0.25rem 0 1rem', color: '#d4d4d8', fontSize: '.85rem', cursor: 'pointer' }}>
        <input
          type="checkbox"
          checked={!!draft.noindex}
          onChange={(e) => onChange('noindex', e.target.checked)}
        />
        Hide from search engines (noindex)
      </label>
      <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginBottom: '1rem', color: '#d4d4d8', fontSize: '.85rem' }}>
        <input type="checkbox" checked={!!draft.nofollow} onChange={(e) => onChange('nofollow', e.target.checked)} />
        Ask search engines not to follow links (nofollow)
      </label>

      <div style={{ borderTop: '1px solid #2a2a30', paddingTop: '0.85rem' }}>
        <PageContentTypePicker siteId={siteId} page={page} disabled={hasUnsaved || structureLocked} />
        {!structureLocked && canWrite && <PageSettingsActions siteId={siteId} page={{ ...page, title: draft.title, status: draft.status, date_published: draft.date_published }} hasUnsaved={hasUnsaved} beforeLeave={beforeLeave} />}
        {contentType ? <>
          <p>Content type: <a style={{ color: '#a5b4fc' }} href={`/app/sites/${siteId}/content-types/${contentType.name}`}>{contentType.label_singular}</a></p>
          {contentType.id !== 'page' && contentType.route_template && <OwnPageField value={draft.own_page} onChange={value => onChange('own_page', value)} />}
          {contentType.fields.map(field =>
            <FieldInput key={field.name} siteId={siteId} triState field={field} value={(draft.fields ?? {})[field.name]} onChange={value => onChange('fields', { ...draft.fields, [field.name]: value })} />)}
          {contentType.template && <a style={{ color: '#a5b4fc' }} href={`/app/sites/${siteId}/templates/${contentType.template}`}>Edit default template</a>}
        </> : null}
        <label style={fieldLabel} htmlFor="page-sort-order">Page order</label>
        <input id="page-sort-order" type="number" step="any" style={textInput} value={draft.sort_order ?? ''} onChange={e => onChange('sort_order', e.target.value === '' ? null : Number(e.target.value))} />
        <p style={{ color: '#a1a1aa', fontSize: '.85rem' }}>Lower numbers come first when sorting by page order. Empty values come last.</p>
        {!structureLocked && <TemplatePicker siteId={siteId} pageId={page.id} currentTemplate={draft.template} contentType={page.content_type} defaultTemplate={contentType?.template} onChange={value => onChange('template', value)} blocks={draft.blocks ?? []} pageTitle={draft.title ?? page.title} onFixHeadings={onFixHeadings} />}
        <ContentModeSwitcher siteId={siteId} pageId={page.id} currentMode="blocks" />
      </div>

      <details className="block-field-settings" open={!!draft.custom_css}>
        <summary>Page CSS</summary>
        <CustomCssEditor
          label="CSS for this page only"
          value={draft.custom_css ?? ''}
          onValid={css => onChange('custom_css', css.trim() ? css : '')}
          classHints={cssClassHints(siteStyles, draft.blocks ?? [])}
          help={<>Loaded after the site CSS. Target named styles (<code>.s-…</code>) or a block's CSS class from its Advanced settings. Changes save with the page draft.</>}
        />
      </details>
    </div>
  );
}

/** Whether the record has a page of its own or only appears in lists. */
function OwnPageField({ value, onChange }: { value: boolean | undefined; onChange: (value: boolean) => void }) {
  return <div style={{ marginBottom: '1rem' }}>
    <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', color: '#d4d4d8', fontSize: '.85rem' }}>
      <input type="checkbox" checked={value !== false} onChange={e => onChange(e.target.checked)} />
      Has its own page
    </label>
    <p style={{ margin: '.25rem 0 0', color: '#a1a1aa', fontSize: '.8rem' }}>Turn off to show this only in lists. With its own page, the link works once the site is published.</p>
  </div>;
}

/** Classes worth targeting from custom CSS: named styles and classes set on blocks. */
function cssClassHints(styles: SiteStyle[] | null, blocks: Block[]): Array<{ className: string; label: string }> {
  const hints = new Map<string, string>();
  for (const style of styles ?? []) if (!['body', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'link'].includes(style.role ?? '')) hints.set(`s-${style.id}`, `Style: ${style.name}`);
  const visit = (list: Block[]) => {
    for (const block of list) {
      for (const token of (block.style_overrides?.custom_class ?? '').split(/\s+/)) if (token) hints.set(token, `Class on ${block.name ?? block.type}`);
      visit(block.children ?? []);
      for (const slot of block.slots ?? []) visit(slot);
    }
  };
  visit(blocks);
  return [...hints].slice(0, 30).map(([className, label]) => ({ className, label }));
}

export function BlockFieldForm({
  siteId, block, blockType, activeBp = DEFAULT_BP, onChange, onStyleOverrides, reuse, flushRef, onDirty, responsiveBreakpoints, fieldDecorator, blockTypeHref, onRemove,
}: {
  /** Delete the block (a Delete button beside its title). Omitted where it cannot be deleted. */
  onRemove?: () => void;
  /** Make global, detach, save as template. Omitted where the editor cannot. */
  reuse?: ReuseActions;
  /**
   * Wraps each field's control, e.g. the block type builder's "Bind to
   * field" control. Receives the stored value and a setter.
   */
  fieldDecorator?: (field: FieldDefinition, value: unknown, set: (value: unknown) => void, control: React.ReactNode) => React.ReactNode;
  /** Where a composed block's type is edited (admins only). */
  blockTypeHref?: string;
  /** Save the block's class and anchor (Block.style_overrides). Omitted where they cannot be edited. */
  onStyleOverrides?: (overrides: Block['style_overrides']) => Promise<void>;
  siteId?: string;
  block: Block;
  blockType: BlockType | null;
  responsiveBreakpoints?: ResponsiveBreakpoints | null;
  activeBp?: Breakpoint;
  onChange: (data: Record<string, unknown>) => void | Promise<void>;
  flushRef?: React.MutableRefObject<(() => Promise<void>) | null>;
  onDirty?: () => void;
}) {
  const [local, setLocal] = useState<Record<string, unknown>>(block.data ?? {});
  const renderVersion = useContext(RenderVersionContext);
  const saveTimer = useRef<number | null>(null);
  const pending = useRef<Record<string, unknown>>({});
  const changeRef = useRef(onChange);
  changeRef.current = onChange;

  async function flush(): Promise<void> {
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    const data = pending.current;
    if (Object.keys(data).length === 0) return;
    pending.current = {};
    try {
      await changeRef.current(data);
    } catch (e) {
      pending.current = { ...data, ...pending.current };
      throw e;
    }
  }

  useEffect(() => {
    if (flushRef) flushRef.current = flush;
    return () => {
      if (flushRef) flushRef.current = null;
      // Moving to metadata or another block must not leave a delayed edit
      // behind the next review/save action.
      void flush().catch(() => {});
    };
  }, [block.id, flushRef]);

  useEffect(() => {
    setLocal(block.data ?? {});
  }, [block.id]);

  function commit(field: string, storedValue: unknown) {
    setLocal((current) => ({ ...current, [field]: storedValue }));
    // Preserve every field edited within the debounce window.
    pending.current[field] = storedValue === undefined ? null : storedValue;
    onDirty?.();
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => { void flush().catch(() => {}); }, 600);
  }

  function set(fieldName: string, value: unknown, responsive: boolean, fallback: unknown) {
    if (!responsive) {
      commit(fieldName, value);
      // A pasted video address picks its own source, so a file or Vimeo link does not stay on "YouTube".
      if (blockType?.id === 'core/video' && fieldName === 'video_url') {
        const source = videoSourceForAddress(value);
        if (source && source !== local.source) commit('source', source);
      }
      return;
    }
    const merged = mergeResponsive(local[fieldName], activeBp, value);
    commit(fieldName, merged === undefined ? fallback : merged);
  }

  if (!blockType) {
    return (
      <div>
        <h3 style={{ marginTop: 0 }}>{block.type}</h3>
        <p style={{ fontSize: '.85rem', opacity: 0.7 }}>
          Unknown block type — install the package or create it as a custom block.
        </p>
      </div>
    );
  }

  const composedCount = blockType.composition?.length ? countBlocks(blockType.composition) : 0;
  return (
    <div>
      <div className="block-editor__inspector-head">
        <h3 style={{ margin: 0, fontSize: '0.95rem' }}>{blockType.label}</h3>
        {onRemove && <button type="button" className="block-editor__inspector-delete" onClick={onRemove} title="Delete this block (Delete key)">
          <Trash2 size={14} aria-hidden="true" /> Delete
        </button>}
      </div>
      <p style={{ fontSize: '.75rem', color: '#a1a1aa', marginTop: 0, marginBottom: '1rem' }}>{blockType.id}</p>
      {blockType.description && <p className="block-type-description">{blockType.description}</p>}
      {composedCount > 0 && <p className="block-composed-note">
        Built from {composedCount} {composedCount === 1 ? 'block' : 'blocks'}. Edit its fields here; its layout is set in the block type.
        {blockTypeHref && <> <a href={blockTypeHref}>Edit the block type</a></>}
      </p>}
      <EditedBlockDataContext.Provider value={local}>
      <EditedBlockTypeContext.Provider value={blockType}>
      <form onSubmit={(e) => e.preventDefault()}>
        {(['content', 'appearance', 'advanced'] as const).map(group => {
          const fields = blockType.schema.filter(field => (field.editor_group ?? 'content') === group && fieldAvailable(field, renderVersion));
          const classAndAnchor = group === 'advanced' && onStyleOverrides
            ? <ClassAndAnchor key={block.id} block={block} onSave={onStyleOverrides} onElement={!!blockType.style_element_class && (renderVersion ?? 1) >= 2} showAnchor={!blockType.schema.some(field => field.name === 'anchor_id')} />
            : null;
          if (!fields.length && !classAndAnchor) return null;
          const inputs = fields.map((f) => {
            const raw = local[f.name];
            const responsive = !!(f as { responsive?: boolean }).responsive;
            // The input shows the value resolved at the active breakpoint;
            // `hasOwn` marks whether THIS breakpoint sets it explicitly (vs.
            // inheriting a smaller breakpoint's value).
            // A default that changed at a render version shows the site's own.
            const fallback = fieldDefaultAt(f, renderVersion);
            const value = responsive ? resolveResponsive(raw ?? fallback, activeBp) : (raw ?? fallback);
            const hasOwn = responsive && isResponsiveValue(raw)
              && (raw as Partial<Record<Breakpoint, unknown>>)[activeBp] !== undefined;
            const control = (
              <FieldInput
                siteId={siteId}
                field={f}
                siteWidths={responsiveBreakpoints}
                value={value}
                responsive={responsive}
                activeBp={activeBp}
                hasOwn={hasOwn}
                onChange={(v) => set(f.name, v, responsive, f.default)}
              />
            );
            return (
              <div key={f.name}>
                {fieldDecorator ? fieldDecorator(f, raw, (v) => commit(f.name, v), control) : control}
                {group !== 'content' && raw != null && <button type="button" className="block-field-reset" onClick={() => commit(f.name, f.default)}>Reset {f.label.toLowerCase()}</button>}
              </div>
            );
          });
          return group === 'content' ? <div key={group}>{inputs}</div> : <details key={group} className="block-field-settings">
            <summary>{group === 'appearance' ? 'Appearance' : 'Advanced settings'}</summary>
            <p>{group === 'appearance' ? 'Defaults follow the block and Site theme.' : 'Exact measurements and component-specific overrides.'}</p>
            {inputs}
            {classAndAnchor}
          </details>;
        })}
      </form>
      </EditedBlockTypeContext.Provider>
      </EditedBlockDataContext.Provider>
      {reuse && <ReusePanel key={block.id} block={block} actions={reuse} siteId={siteId} />}
    </div>
  );
}

function countBlocks(blocks: readonly Block[]): number {
  return blocks.reduce((sum, block) => sum + 1 + countBlocks(block.children ?? []) + (block.slots ?? []).reduce((n, slot) => n + countBlocks(slot), 0), 0);
}

/** A template saved from a block, with its design findings. */
export interface SavedTemplate { template: BlockTemplate; findings: TemplateDesignFindingView[] }

export interface ReuseActions {
  makeGlobal(name: string): Promise<void>;
  detach(): Promise<void>;
  /** Saves the block as a site template; answers with its hard-coded colours and fonts (design_findings). */
  saveTemplate(name: string, description: string): Promise<SavedTemplate>;
  /** The template changed after a "Use <token>" fix. */
  templateSaved?(template: BlockTemplate): void;
  /** Save as a site template and put that in the organization collection. Only when the collection is available. */
  saveToCollection?(name: string, description: string, category: string): Promise<void>;
  /** Admins: make a block type from this block and its children (TurnIntoBlockType). */
  turnIntoBlockType?: TurnIntoBlockTypeAction;
  /** A placed composed block: replace it with the blocks it is made of. */
  detachComposed?: () => Promise<void>;
}

/**
 * Reuse a block: as a global block (shared, every page shows the same
 * content) or as a template (a starting point copied into pages).
 */
function ReusePanel({ block, actions, siteId }: { block: Block; actions: ReuseActions; siteId?: string }) {
  const [saved, setSaved] = useState<SavedTemplate | null>(null);
  const [mode, setMode] = useState<'global' | 'template' | 'collection' | 'block_type' | null>(null);
  const [name, setName] = useState(block.name ?? '');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('');
  const categoryId = useId();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const nameId = useId();
  const descriptionId = useId();
  const run = (work: () => Promise<void>, done: string) => {
    setBusy(true);
    setMessage(null);
    work().then(() => { setMessage(done); setMode(null); }, (e: Error) => setMessage(e.message)).finally(() => setBusy(false));
  };
  const isReference = block.type === GLOBAL_BLOCK_TYPE_ID;
  return (
    <details className="block-field-settings block-reuse">
      <summary>Reuse</summary>
      {isReference ? <>
        <p>This is a global block: its content is shared. Edit the global block to change it everywhere, or detach it to change it on this page only.</p>
        <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => {
          if (confirm('Replace the global block with a copy on this page? The copy matches what the editor shows, including an unsaved draft of the global block. Later changes to the global block will not reach this page.')) run(() => actions.detach(), 'Detached: this page now has its own copy.');
        }}>Detach (edit on this page only)</button>
      </> : <>
        <p><strong>Global block:</strong> one shared source; every page using it shows the same content. <strong>Template:</strong> a starting point; each insert is a copy.{actions.turnIntoBlockType && <> <strong>Block type:</strong> a new kind of block whose chosen fields people fill in on any page.</>}</p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn btn--secondary" aria-pressed={mode === 'global'} onClick={() => setMode(mode === 'global' ? null : 'global')}>Make global block…</button>
          <button type="button" className="btn btn--secondary" aria-pressed={mode === 'template'} onClick={() => setMode(mode === 'template' ? null : 'template')}>Save as template…</button>
          {actions.saveToCollection && <button type="button" className="btn btn--secondary" aria-pressed={mode === 'collection'} onClick={() => setMode(mode === 'collection' ? null : 'collection')}>Save to collection…</button>}
          {actions.turnIntoBlockType && <button type="button" className="btn btn--secondary" aria-pressed={mode === 'block_type'} onClick={() => setMode(mode === 'block_type' ? null : 'block_type')}>Turn into block type…</button>}
        </div>
        {actions.detachComposed && <>
          <p>This block is built from other blocks. Detach it to edit those blocks on this page; it stops following changes to its block type.</p>
          <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => {
            if (confirm('Replace this block with the blocks it is made of? Its current field values are kept.')) run(() => actions.detachComposed!(), 'Detached: the blocks are now on this page.');
          }}>Detach into blocks</button>
        </>}
        {mode === 'block_type' && actions.turnIntoBlockType && <TurnIntoBlockType block={block} action={actions.turnIntoBlockType}
          onDone={(label) => { setMode(null); setMessage(`Created the block type “${label}”. This block is now one, and it is in the block library.`); }} />}
        {(mode === 'global' || mode === 'template' || mode === 'collection') && <form className="block-reuse__form" onSubmit={e => {
          e.preventDefault();
          if (!name.trim()) return;
          if (mode === 'global') run(() => actions.makeGlobal(name.trim()), 'Now a global block. Other pages can add it from the block library.');
          else if (mode === 'collection' && actions.saveToCollection) run(() => actions.saveToCollection!(name.trim(), description.trim(), category.trim()), 'Saved to the organization’s collection, and as a template on this site. Insert it into any of the organization’s sites.');
          else run(async () => { setSaved(await actions.saveTemplate(name.trim(), description.trim())); }, 'Saved as a template. Insert it from the block library.');
        }}>
          {mode === 'collection' && <p>Saves this block as a template on this site and a copy, with the styles it uses, in the organization’s collection.</p>}
          <label htmlFor={nameId} style={fieldLabel}>{mode === 'global' ? 'Global block name' : 'Template name'}</label>
          <input id={nameId} style={textInput} value={name} required onChange={e => setName(e.target.value)} />
          {mode !== 'global' && <>
            <label htmlFor={descriptionId} style={fieldLabel}>When to use it</label>
            <input id={descriptionId} style={textInput} value={description} onChange={e => setDescription(e.target.value)} placeholder="e.g. Pricing row with three plans" />
          </>}
          {mode === 'collection' && <>
            <label htmlFor={categoryId} style={fieldLabel}>Category (optional)</label>
            <input id={categoryId} style={textInput} value={category} onChange={e => setCategory(e.target.value)} placeholder="e.g. Heroes or Pricing" />
          </>}
          <button type="submit" className="btn" disabled={busy || !name.trim()}>{mode === 'global' ? 'Make global block' : mode === 'collection' ? 'Save to collection' : 'Save template'}</button>
        </form>}
      </>}
      {message && <p role="status">{message}</p>}
      {saved && siteId && <TemplateDesignFindings siteId={siteId} template={saved.template} findings={saved.findings}
        onSaved={(result) => { setSaved(result); actions.templateSaved?.(result.template); setMessage(result.findings.length ? 'Template saved with the token.' : 'Template saved: it now follows the site’s design.'); }} />}
    </details>
  );
}

const CLASS_TOKEN = /^-?[A-Za-z_][\w-]*$/;
const ANCHOR_ID = /^[A-Za-z][\w-]*$/;

/**
 * A block's custom class and anchor id (Block.style_overrides). The class is
 * for site or page custom CSS; a named style is the better choice for a look
 * that recurs.
 */
function ClassAndAnchor({ block, onSave, onElement, showAnchor }: { block: Block; onSave: (overrides: Block['style_overrides']) => Promise<void>; onElement: boolean; showAnchor: boolean }) {
  const [cls, setCls] = useState(block.style_overrides?.custom_class ?? '');
  const [anchor, setAnchor] = useState(block.style_overrides?.html_id ?? '');
  const [error, setError] = useState<string | null>(null);
  const classId = useId();
  const anchorId = useId();

  async function save(nextClass: string, nextAnchor: string) {
    const classValue = nextClass.trim().split(/\s+/).filter(Boolean).join(' ');
    const anchorValue = nextAnchor.trim().replace(/^#/, '');
    if (classValue && !classValue.split(' ').every(token => CLASS_TOKEN.test(token))) { setError('Classes are words of letters, digits, - and _, separated by spaces.'); return; }
    if (anchorValue && !ANCHOR_ID.test(anchorValue)) { setError('An anchor starts with a letter and contains letters, digits, - and _.'); return; }
    setError(null);
    const current = block.style_overrides ?? {};
    if ((current.custom_class ?? '') === classValue && (current.html_id ?? '') === anchorValue) return;
    const next: NonNullable<Block['style_overrides']> = { ...current };
    if (classValue) next.custom_class = classValue; else delete next.custom_class;
    if (anchorValue) next.html_id = anchorValue; else delete next.html_id;
    try { await onSave(next); } catch (e) { setError((e as Error).message); }
  }

  return (
    <div className="block-class-anchor">
      <div style={fieldGroup}>
        <label htmlFor={classId} style={fieldLabel}>CSS class</label>
        <input id={classId} style={textInput} value={cls} placeholder="e.g. pricing-note" spellCheck={false}
          onChange={e => setCls(e.target.value)} onBlur={() => void save(cls, anchor)} />
        <p className="block-field-help">{onElement ? 'Added to the heading or link element itself.' : 'Added to the block’s outer element.'} Use it in site or page custom CSS. For a look that recurs, create a named style instead.</p>
      </div>
      {(showAnchor || anchor) && <div style={fieldGroup}>
        <label htmlFor={anchorId} style={fieldLabel}>{showAnchor ? 'Anchor id' : 'Block anchor id'}</label>
        <input id={anchorId} style={textInput} value={anchor} placeholder="e.g. pricing" spellCheck={false}
          onChange={e => setAnchor(e.target.value)} onBlur={() => void save(cls, anchor)} />
        <p className="block-field-help">Link to this block with <code>#{anchor || 'id'}</code>.</p>
      </div>}
      {error && <p role="alert" className="block-field-error">{error}</p>}
    </div>
  );
}

// ─── Device toggle ──────────────────────────────────────────────────────

// Five presets mapped onto the five responsive breakpoints. Selecting one
// drives the preview width AND the active editing breakpoint for responsive
// fields (e.g. grid columns).
export function DeviceToggle({ activeBp, onChange, responsiveBreakpoints }: { activeBp: Breakpoint; onChange: (bp: Breakpoint) => void; responsiveBreakpoints?: ResponsiveBreakpoints | null }) {
  return (
    <div style={{ display: 'flex', gap: 4, border: '1px solid #2a2a30', borderRadius: 6, padding: 2 }}>
      {DEVICES.map((d) => {
        const Icon = d.icon;
        return (
          <button
            key={d.bp}
            type="button"
            onClick={() => onChange(d.bp)}
            style={deviceBtn(activeBp === d.bp)}
            title={`${d.label} — ${d.bp} starts at ${resolveBreakpointWidths(responsiveBreakpoints)[d.bp]}px`}
          >
            <span style={{ display: 'inline-flex', transform: d.landscape ? 'rotate(90deg)' : undefined }}>
              <Icon size={14} />
            </span>
          </button>
        );
      })}
    </div>
  );
}

// ─── Tree helpers (client-side mirror of lib/block-mutations) ───────────

// ─── Tree row label ─────────────────────────────────────────────────────

/** Resolve a field value to a display string. Responsive objects collapse to
 *  their effective (mobile-first) value; non-strings are ignored. */
function fieldText(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    for (const bp of ['mobile', 'tablet', 'laptop', 'desktop', 'wide']) {
      if (typeof o[bp] === 'string') return o[bp] as string;
    }
  }
  return '';
}

/** How the editor names a block: its own name, else its content, else its type. */
export function blockLabel(block: Block, blockType: BlockType | undefined): string {
  return block.name || blockSummary(block) || blockType?.label || block.type;
}

function stripHtml(s: string): string {
  // Strip markup before decoding so escaped literal markup stays visible text.
  return decodeHTML(s.replace(/<!--[\s\S]*?-->|<\/?[a-z][^>]*>/gi, ' ')).replace(/\s+/g, ' ').trim();
}

function fileName(url: string): string {
  const clean = url.split(/[?#]/)[0]!.replace(/\/+$/, '');
  const base = clean.slice(clean.lastIndexOf('/') + 1);
  return base || url;
}

/**
 * Derive a content summary for a block to show in the Structure tree instead of
 * the block-type name (the icon already conveys the type). Images show their
 * filename; text-bearing blocks show their text. Returns '' for content-less
 * blocks (sections, grids, columns), where the caller falls back to the label.
 */
export function blockSummary(block: Block): string {
  const data = (block.data ?? {}) as Record<string, unknown>;

  // Image-ish fields → filename.
  for (const k of ['src', 'image', 'background_image']) {
    const s = fieldText(data[k]);
    if (s && (k === 'src' || /\.(png|jpe?g|gif|webp|avif|svg)(\?|#|$)/i.test(s))) {
      return fileName(s);
    }
  }

  // Text-bearing fields, most-specific first.
  for (const k of [
    'text', 'heading', 'title', 'label', 'primary_label', 'quote',
    'caption', 'name', 'content', 'html', 'prose', 'body', 'alt',
  ]) {
    let s = fieldText(data[k]);
    if (!s) continue;
    s = stripHtml(s);
    if (s) return s.length > 80 ? `${s.slice(0, 80)}…` : s;
  }
  return '';
}

function findBlock(blocks: Block[], id: string): { block: Block; parent: Block | null } | null {
  for (const b of blocks) {
    if (b.id === id) return { block: b, parent: null };
    if (b.children) {
      for (const c of b.children) {
        if (c.id === id) return { block: c, parent: b };
        const deep = findBlock([c], id);
        if (deep) return deep;
      }
    }
    if (b.slots) {
      for (const slot of b.slots) {
        for (const c of slot) {
          if (c.id === id) return { block: c, parent: b };
          const deep = findBlock([c], id);
          if (deep) return deep;
        }
      }
    }
  }
  return null;
}

// ─── Empty-block placeholders (editor preview only) ─────────────────────
// A block with no content yet — a freshly dragged-in heading, an empty
// container — renders to nothing and is invisible + un-clickable. In the
// editor preview we tag such blocks with a `data-empty-label` and a ghost
// label so they're visible and selectable; nothing is persisted, so the live
// site never shows placeholder text.

// Field types whose emptiness would leave a block with nothing visible. Config
// types (select, boolean, color, number, date, refs, object) are excluded —
// they never produce standalone visible content.
const CONTENT_FIELD_TYPES = new Set([
  'text', 'textarea', 'richtext', 'string', 'url', 'email',
  'image', 'media', 'icon', 'array', 'list_simple',
]);

function isEmptyContent(v: unknown): boolean {
  if (v == null) return true;
  if (typeof v === 'string') return stripHtml(v).trim() === '';
  if (Array.isArray(v)) return v.length === 0;
  return false; // objects (e.g. responsive values) → treat as "has a value"
}

/** The ghost label for a block that would render empty, or null when it has
 *  visible content (or isn't a kind we placeholder). */
export function placeholderLabelFor(block: Block, bt: BlockType | undefined): string | null {
  if (!bt) return null;
  // template/* blocks render from render context (page/site/item), not their
  // own data — their fields being empty doesn't mean the output is empty.
  if (bt.id.startsWith('template/')) return null;

  // Containers are empty when they hold no children / slot content.
  if (bt.container === true || bt.container === 'slots') {
    const noChildren = (block.children?.length ?? 0) === 0;
    const noSlots = !block.slots || block.slots.every((s) => s.length === 0);
    return noChildren && noSlots ? bt.label : null;
  }

  // Leaf blocks: empty when EVERY content-bearing field is blank. Requiring
  // *all* of them (not just one) avoids false-flagging a block that has, say, a
  // filled heading but an empty secondary field (a hero with no button label).
  const data = (block.data ?? {}) as Record<string, unknown>;
  const contentFields = (bt.schema ?? []).filter((f) => CONTENT_FIELD_TYPES.has(f.type));
  if (contentFields.length === 0) return null;
  return contentFields.every((f) => isEmptyContent(data[f.name])) ? bt.label : null;
}

function forEachBlock(blocks: Block[], cb: (b: Block) => void): void {
  for (const b of blocks) {
    cb(b);
    if (b.children) forEachBlock(b.children, cb);
    if (b.slots) for (const s of b.slots) forEachBlock(s, cb);
  }
}

// ─── Styles ─────────────────────────────────────────────────────────────

const tabBar: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 0, borderBottom: '1px solid #2a2a30',
};
const tabBtn = (active: boolean): React.CSSProperties => ({
  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
  padding: '0.65rem 0.5rem',
  background: active ? '#1f1f23' : 'transparent',
  color: active ? '#fafafa' : '#a1a1aa',
  border: 'none',
  borderBottom: active ? '2px solid #6366f1' : '2px solid transparent',
  cursor: 'pointer',
  fontSize: '.85rem',
});
const frameOuter: React.CSSProperties = {
  width: '100%', height: '100%', display: 'flex', justifyContent: 'center',
  alignItems: 'flex-start', overflow: 'hidden',
};
const emptyHint: React.CSSProperties = { padding: '1rem', color: '#a1a1aa' };
const metaBtn = (active: boolean): React.CSSProperties => ({
  display: 'inline-flex', alignItems: 'center', gap: 5,
  padding: '0.45rem 0.7rem', borderRadius: 6, cursor: 'pointer', fontSize: '.8rem',
  background: active ? '#1f1f3d' : '#1f1f23',
  color: active ? '#c7d2fe' : '#d4d4d8',
  border: active ? '1px solid #4f46e5' : '1px solid #2a2a30',
});
const histBtn = (disabled: boolean): React.CSSProperties => ({
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  width: 30, height: 30, borderRadius: 6, cursor: disabled ? 'default' : 'pointer',
  background: '#1f1f23', color: disabled ? '#4b4b52' : '#d4d4d8',
  border: '1px solid #2a2a30',
});
const searchInput: React.CSSProperties = {
  width: '100%', padding: '0.4rem 0.6rem', background: '#1f1f23', color: '#fafafa',
  border: '1px solid #2a2a30', borderRadius: 6, fontSize: '.85rem',
};
const catHeading: React.CSSProperties = {
  margin: '0 0 .5rem', textTransform: 'uppercase', fontSize: '.65rem',
  letterSpacing: '0.05em', opacity: 0.55,
};
const libraryGrid: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 5.25rem), 1fr))', gap: 6,
};
const libraryCard: React.CSSProperties = {
  display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4,
  minWidth: 0, overflowWrap: 'anywhere', textAlign: 'center',
  padding: '.6rem .4rem', background: '#1a1a1f', border: '1px solid #2a2a30',
  borderRadius: 6, color: '#e4e4e7', cursor: 'pointer',
};
const treeList: React.CSSProperties = { listStyle: 'none', padding: 0, margin: 0 };
// The row background (selected, hovered) is in BlockPageEditor.css, where the row actions match it.
const treeRow = (depth: number): React.CSSProperties => ({
  display: 'flex', alignItems: 'center', gap: 4,
  padding: '.3rem .4rem',
  paddingLeft: `${0.4 + depth * 0.5}rem`,
  borderRadius: 4,
  cursor: 'pointer',
});
const renameInput: React.CSSProperties = {
  flex: 1, minWidth: 0, fontSize: '.85rem',
  padding: '1px 4px', background: '#0f0f12', color: '#fafafa',
  border: '1px solid #6366f1', borderRadius: 4, outline: 'none',
};
const dragHandle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', opacity: 0.5, cursor: 'grab',
};
const chevron: React.CSSProperties = {
  display: 'flex', alignItems: 'center', background: 'none', border: 'none',
  color: '#a1a1aa', cursor: 'pointer', padding: 0,
};
const iconBtn: React.CSSProperties = {
  display: 'flex', alignItems: 'center', background: 'none', border: 'none',
  color: '#a1a1aa', cursor: 'pointer', padding: 2, opacity: 0.6,
};
const slotLabel: React.CSSProperties = {
  fontSize: '.7rem', textTransform: 'uppercase', letterSpacing: '0.05em', opacity: 0.55,
  paddingLeft: '0.5rem', margin: '0.25rem 0',
};
const emptyDropHint: React.CSSProperties = {
  fontSize: '.7rem', color: '#a1a1aa', fontStyle: 'italic',
  padding: '.25rem .5rem', listStyle: 'none',
};
const dropLine: React.CSSProperties = {
  listStyle: 'none', height: 2, margin: '2px 0', padding: 0,
  background: '#6366f1', borderRadius: 2,
  boxShadow: '0 0 4px rgba(99,102,241,0.7)',
};
const exitBtn: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 5,
  padding: '0.3rem 0.6rem', fontSize: '.8rem',
  background: '#1f1f23', color: '#e4e4e7', textDecoration: 'none',
  border: '1px solid #2a2a30', borderRadius: 6,
};
const deviceBtn = (active: boolean): React.CSSProperties => ({
  display: 'flex', alignItems: 'center', padding: 4,
  background: active ? '#2a2a30' : 'transparent',
  border: 'none', color: '#e4e4e7', cursor: 'pointer', borderRadius: 4,
});
