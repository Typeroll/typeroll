import { usePreviewRefresh } from './hooks/usePreviewRefresh';
import { announceSaved, announceSavedOnNextPage } from './saved-notice';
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
import type { Block, BlockTemplate, BlockType, Page, PageTemplate, Breakpoint, WorkingCopy, FieldDefinition, ContentType, SharePermission, SiteSettings, SiteStyle } from '@typeroll/shared';
import { blockImageGuide, buttonRuns, putButtonsInRow, quoteBlockData, hasOwnFocal, hasOwnPage, imageLayoutFields, resolveTemplateH1Conflict, CORE_BLOCK_TYPES, GLOBAL_BLOCK_TYPE_ID, inlineEditableTextFields, videoSourceForAddress, fieldDefaultAt, resolveResponsive, isResponsiveValue, resolveBreakpointWidths, breakpointPreviewWidth, type ResponsiveBreakpoints } from '@typeroll/shared';
import {
  DndContext, DragOverlay, useDraggable, useDroppable, type Announcements, type UniqueIdentifier,
} from '@dnd-kit/core';
import {
  SortableContext, useSortable, verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useBlockDnd, type CanvasGeometry, type DropTarget } from './block-dnd';
import { createBlockHistory } from './block-history';
import ExtensionPreviewContext from './ExtensionPreviewContext';
import ReviewChanges from './ReviewChanges';
import { editorCanvasSandbox, isEditorCanvasMessage, useEditorCanvasId } from '../lib/editor-canvas-frame';
import { acceptedCanvasEdit, canvasEditLockedNote } from '../lib/editor-canvas-edit';
import {
  Monitor, Tablet, Smartphone, ChevronRight, ChevronDown,
  Trash2, Copy, GripVertical, Plus, Square, Columns, Type, Heading, Image as ImageIcon, MousePointerClick,
  ArrowLeft, FileText, SlidersHorizontal, Undo2, Redo2, ClipboardCopy, ClipboardPaste, MoreHorizontal, Save, Check,
} from 'lucide-react';
import { DocStatus } from './EditorStatus';
import PublishMenu, { PAGE_STATUS_OPTIONS, recordStatusOptions } from './PublishMenu';
import RecordVisibility from './RecordVisibility';
import { useVisibility } from './useVisibility';
import { saveLabel, type Visibility } from '../lib/visibility';
import { pageWorkingCopyDiffers, stableJson } from '../lib/editor-saved-state';
import TemplatePicker from './TemplatePicker';
import { PageSettingsActions } from './PageActions';
import PageContentTypePicker from './PageContentTypePicker';
import PageNotesPanel from './PageNotesPanel';
import SharingImageField from './SharingImageField';
import { useImageGuides } from './hooks/useImageGuides';
import ImageCropPanel from './ImageCropPanel';
import './BlockPageEditor.css';
import CustomCssEditor from './CustomCssEditor';
import BlockCssWarnings from './BlockCssWarnings';
import FieldInput, { breakpointName, EditedBlockDataContext, EditedBlockTypeContext, fieldAvailable, fieldGroup, fieldLabel, GlobalBlocksContext, RenderVersionContext, SiteColorsContext, SiteFontsContext, SiteStylesContext, textInput, textareaInput } from './FieldInput';
import type { GlobalBlockSummary } from './editor-context';
import TurnIntoBlockType, { type TurnIntoBlockTypeAction } from './TurnIntoBlockType';
import { compositionFromSelection, detachComposedInstance, propCandidates } from '../lib/block-type-builder';
import { contentTypeLabel } from '../lib/content-type-words';
import { newBlockId, replaceBlockIn } from '../lib/block-tree-ops';
import { loadInternalPages } from './internal-pages';
import { CollectionLibrarySection, alsoInCollection, collectionTwins, useEditorCollection } from './CollectionLibrarySection';
import { savedLinkWarnings } from '../lib/saved-link-warnings';
import { canInsertIntoPage, filterEntries, templateSaveKind, type CollectionEntryView, type CollectionInsertResult } from './collection-model';
import { copiedLine, copyBlocksToClipboard, installClipboardShortcuts, pasteClipboardText, pastedLine, readBlockClipboard } from './block-clipboard';
import { defaultPlacementKey, placementOptions, slotNames, takesChildren, type InsertTarget, type SlotTarget } from '../lib/editor-insert-placement';
import { askInPage, confirmInPage, type ConfirmationQuestion } from '../lib/confirm-dialog';
import { useUnsavedGuard } from './use-unsaved-guard';
import RecordAppearancesPanel from './RecordAppearancesPanel';
import { englishContent, useContentLanguage, useContentT, withContentLabels, type ContentKey, type ContentT } from './content-i18n';
import type { DndAccessibility } from './dnd-accessibility';
import { blockLabels, type BlockLabelTable } from '../i18n/block-labels';
import { usePublishWords } from './publish-words';
import { usePackageWords } from './package-words';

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
  /** What visitors see of the saved page (lib/page-visibility.ts). */
  visibility?: Visibility | null;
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
  /** The person's permission on the Site, for the Page notes (administrators restore their history). */
  permission?: SharePermission;
  /** The built-in block types' words in the person's interface language (blockLabelTableFor()); English without it. */
  blockLabels?: BlockLabelTable | null;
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
  label: ContentKey;
  icon: IconCmp;
  /** Render the icon rotated 90° to read as a landscape orientation. */
  landscape?: boolean;
  /** Preview frame width. '100%' fills the panel (widest preset). */
  width: number | '100%';
  /** Name in the phone's compact preview-width choice. */
  short: ContentKey;
}

const DEVICES: DevicePreset[] = [
  { bp: 'mobile', label: 'content.editor.device.phone', short: 'content.editor.device.phone', icon: Smartphone as IconCmp, width: 390 },
  { bp: 'tablet', label: 'content.editor.device.phone_landscape', short: 'content.editor.device.phone_wide', icon: Smartphone as IconCmp, landscape: true, width: 740 },
  { bp: 'laptop', label: 'content.editor.device.tablet', short: 'content.editor.device.tablet', icon: Tablet as IconCmp, width: 1024 },
  { bp: 'desktop', label: 'content.editor.device.tablet_landscape', short: 'content.editor.device.tablet_wide', icon: Tablet as IconCmp, landscape: true, width: 1280 },
  { bp: 'wide', label: 'content.editor.device.desktop', short: 'content.editor.device.desktop', icon: Monitor as IconCmp, width: '100%' },
];

export const DEFAULT_BP: Breakpoint = 'desktop';

/** The canvas frame on screen and the one loading behind it (see refreshCanvas). */
interface CanvasFrames { shown: number; pending: number | null }
const INITIAL_CANVAS_FRAMES: CanvasFrames = { shown: 0, pending: null };
/** A frame still loading after this long is replaced by the next refresh. */
const PENDING_CANVAS_MAX_MS = 15_000;
/** How long a loaded frame may take to answer before it is shown as it is. */
const PENDING_CANVAS_BRIDGE_WAIT_MS = 1_500;

export const PREVIEW_BP_STORAGE_KEY = 'typeroll.block-editor.preview-width';

function readStoredPreviewBreakpoint(): string | null {
  try { return window.sessionStorage.getItem(PREVIEW_BP_STORAGE_KEY); } catch { return null; }
}

/** The preview width to open with: the one chosen earlier in this session, else Phone on a narrow screen. */
export function initialPreviewBreakpoint(stored: string | null, narrow: boolean): Breakpoint {
  const chosen = DEVICES.find(device => device.bp === stored);
  if (chosen) return chosen.bp;
  return narrow ? 'mobile' : DEFAULT_BP;
}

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

function BlockPageEditor(props: Props) {
  return <PageDraftRecovery siteId={props.siteId} pageId={props.page.id} workingCopy={props.workingCopy}>
    {copy => <BlockPageEditorSession {...props} workingCopy={copy} />}
  </PageDraftRecovery>;
}

/** The page passes `labels` (the interface language's words); without them the editor is English. */
export default withContentLabels(BlockPageEditor);

function stableBlocks(blocks: readonly Block[] | undefined): string {
  return stableJson(blocks ?? []);
}

function BlockPageEditorSession({ siteId, page, workingCopy, previewUrl, previewOrigin, liveUrl, lastDeployedAt: initialDeployedAt, visibility: initialVisibility = null, contentType, responsiveBreakpoints, siteStyles, renderVersion, siteFonts, siteColors, globalBlocks: initialGlobalBlocks = [], blockTemplates: initialTemplates = [], canManageBlockTypes = false, structureLocked = false, address = null, canWrite = true, permission, blockLabels: labelTable }: Props) {
  const t = useContentT();
  const publishWords = usePublishWords();
  // The question asked before blocks with JavaScript are pasted (package-import-model.ts).
  const scriptWords = usePackageWords();
  const lockedNote = t('content.editor.structure_locked');
  const lastDeployedAt = useLastDeployedAt(initialDeployedAt);
  const { visibility, setVisibility, retry: retryVisibility, retrying } = useVisibility(siteId, page.id, initialVisibility);
  // A record without a page of its own (its content type has no URL pattern,
  // or own_page is off) is only shown in lists: the editor shows its fields,
  // without a canvas, address, template or SEO settings that would do nothing.
  const recordOnly = isRecordOnly(page, contentType);
  const typedItem = isTypedItem(contentType);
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
  /** The saved page's blocks as stable JSON: an undo back to them leaves nothing to save. */
  const savedBlocksRef = useRef(stableBlocks(page.blocks));
  /** A deliberate Save is committing the working copy (autosaves do not count). */
  const [committing, setCommitting] = useState(false);
  const hasWcRef = useRef(hasWc);
  hasWcRef.current = hasWc;
  // Counts the edits written (or about to be written) to the working copy, so
  // a save or a discard that ran meanwhile can tell it did not cover them.
  const wcGeneration = useRef(0);
  function markWorkingCopy(): void {
    wcGeneration.current += 1;
    setHasWc(true);
  }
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
  const [activeBp, setActiveBpState] = useState<Breakpoint>(DEFAULT_BP);
  // The preview width the person chose stays for the browser session; until
  // they choose, a narrow screen starts at Phone.
  useEffect(() => {
    setActiveBpState(initialPreviewBreakpoint(readStoredPreviewBreakpoint(), window.matchMedia('(max-width: 1000px)').matches));
  }, []);
  function setActiveBp(bp: Breakpoint): void {
    setActiveBpState(bp);
    try { window.sessionStorage.setItem(PREVIEW_BP_STORAGE_KEY, bp); } catch { /* storage unavailable: not remembered */ }
  }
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
  // The phone top bar's "More actions" menu (Redo, Page settings).
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!moreOpen) return;
    const close = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (moreRef.current?.contains(target) || moreRef.current?.parentElement?.querySelector('.block-editor__more-toggle')?.contains(target))) return;
      setMoreOpen(false);
    };
    document.addEventListener('pointerdown', close, true);
    return () => document.removeEventListener('pointerdown', close, true);
  }, [moreOpen]);
  /** The canvas frame on screen. */
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const editorFocusRef = useRef<HTMLDivElement>(null);
  /** True until the first canvas frame reports ready. */
  const [canvasLoading, setCanvasLoadingState] = useState(true);
  const canvasLoadingRef = useRef(true);
  /** The first frame loaded but never answered (an error page): stop saying it loads. */
  const [canvasStalled, setCanvasStalled] = useState(false);
  function setCanvasLoading(loading: boolean): void {
    canvasLoadingRef.current = loading;
    setCanvasLoadingState(loading);
    setCanvasStalled(false);
  }
  const canvasId = useEditorCanvasId('canvas');
  const canvasGeometryRef = useRef<CanvasGeometry | null>(null);
  const canvasScrollRef = useRef(0);
  const extensionPreviewContextRef = useRef<Record<string, Record<string, string>>>({});
  // Double-buffered canvas (F007): a refresh loads the page in a second,
  // hidden frame while the current one stays on screen; once the new frame
  // is ready, has the scroll position and the selection, it is swapped in.
  // A refresh asked for while one loads waits for it, so continuous edits
  // still show intermediate results instead of a blank canvas.
  const [canvasFrames, setCanvasFrames] = useState<CanvasFrames>(INITIAL_CANVAS_FRAMES);
  const canvasFramesRef = useRef(canvasFrames);
  canvasFramesRef.current = canvasFrames;
  const canvasFrameEls = useRef(new Map<number, HTMLIFrameElement>());
  const canvasPending = useRef<{ revision: number; startedAt: number; ready: boolean; geometry: CanvasGeometry | null; timer: number | null }>({ revision: -1, startedAt: 0, ready: false, geometry: null, timer: null });
  const canvasQueued = useRef(false);
  const canvasRevisionSeq = useRef(0);
  function postCanvasCommandTo(frame: HTMLIFrameElement | null | undefined, command: Record<string, unknown>): void {
    if (!canvasId) return;
    frame?.contentWindow?.postMessage({
      channel: 'typeroll.editor-canvas', version: 1, canvas_id: canvasId, ...command,
    }, previewOrigin || '*');
  }
  function postCanvasCommand(command: Record<string, unknown>): void {
    postCanvasCommandTo(iframeRef.current, command);
  }
  /** Selection, empty-block states, Extension context, scroll and a geometry report for a frame that just loaded. */
  function prepareCanvasFrame(frame: HTMLIFrameElement | null | undefined): void {
    postCanvasCommandTo(frame, { action: 'highlight', selected_id: selectedIdRef.current, hover_id: hoverIdRef.current });
    postCanvasCommandTo(frame, { action: 'placeholders', ...canvasEmptyStates(draftRef.current.blocks ?? [], registryRef.current, t) });
    postCanvasCommandTo(frame, { action: 'extension_context', context: extensionPreviewContextRef.current });
    if (canvasScrollRef.current > 0) postCanvasCommandTo(frame, { action: 'scroll', scroll_y: canvasScrollRef.current });
    postCanvasCommandTo(frame, { action: 'geometry' });
    // Answered once the frame has applied the commands above: a pending frame is swapped in then.
    postCanvasCommandTo(frame, { action: 'sync' });
  }
  function clearPendingTimer(): void {
    if (canvasPending.current.timer !== null) window.clearTimeout(canvasPending.current.timer);
    canvasPending.current.timer = null;
  }
  /** Show the pending frame in place of the current one. */
  function swapCanvas(revision: number): void {
    const frames = canvasFramesRef.current;
    if (frames.pending !== revision) return;
    clearPendingTimer();
    // Keep shortcuts in the parent when the focused frame goes away.
    const shown = canvasFrameEls.current.get(frames.shown);
    if (shown && document.activeElement === shown) editorFocusRef.current?.focus({ preventScroll: true });
    canvasGeometryRef.current = canvasPending.current.geometry;
    setCanvasFrames({ shown: revision, pending: null });
    setCanvasLoading(false);
    if (canvasQueued.current) {
      canvasQueued.current = false;
      window.setTimeout(refreshCanvas, 0);
    }
  }
  // Live preview zoom, read by the canvas hit-test to map on-screen pointer
  // coords into the (unscaled) iframe coordinate space.
  const scaleRef = useRef(1);
  const previewRefresh = usePreviewRefresh(refreshCanvas);
  function reloadPreview(): void { previewRefresh.request(); }
  function refreshCanvas(): void {
    if (!canvasId) return;
    const frames = canvasFramesRef.current;
    const pending = canvasPending.current;
    // One frame loads at a time; a stalled one is replaced after a while.
    if (frames.pending !== null && Date.now() - pending.startedAt < PENDING_CANVAS_MAX_MS) {
      canvasQueued.current = true;
      return;
    }
    clearPendingTimer();
    const revision = ++canvasRevisionSeq.current;
    // A fresh frame keeps the navigation initiated by the authenticated parent.
    // Reloading inside an opaque sandbox can omit SameSite session cookies;
    // assigning src to the existing frame adds unwanted browser Back entries.
    if (canvasLoadingRef.current) {
      // Nothing worth keeping on screen yet: load the new page in its place.
      canvasGeometryRef.current = null;
      setCanvasFrames({ shown: revision, pending: null });
      return;
    }
    canvasPending.current = { revision, startedAt: Date.now(), ready: false, geometry: null, timer: null };
    setCanvasFrames({ shown: frames.shown, pending: revision });
  }
  /** A pending frame that loaded without a working canvas bridge (an error page) is shown anyway. */
  function pendingCanvasLoaded(revision: number): void {
    const pending = canvasPending.current;
    if (pending.revision !== revision || pending.ready) return;
    clearPendingTimer();
    pending.timer = window.setTimeout(() => swapCanvas(revision), PENDING_CANVAS_BRIDGE_WAIT_MS);
  }
  // Center-panel size, tracked so a fixed-width device preset wider than the
  // panel scales DOWN to fit (instead of being capped to the panel width,
  // which would silently show a smaller breakpoint than the one selected).
  const centerRef = useRef<HTMLDivElement>(null);
  const [panelSize, setPanelSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = centerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const style = getComputedStyle(el), px = (value: string) => parseFloat(value) || 0;
      setPanelSize({ w: el.clientWidth - px(style.paddingLeft) - px(style.paddingRight), h: el.clientHeight - px(style.paddingTop) - px(style.paddingBottom) });
    };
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
    // The built-in types read in the person's language; a Site's own types are its own words.
    for (const bt of blockLabels(labelTable).types(CORE_BLOCK_TYPES)) m.set(bt.id, bt);
    for (const bt of customTypes) m.set(bt.id, bt);
    return m;
  }, [customTypes, labelTable]);

  // The page's template (its own choice, else its content type's default):
  // the template's blocks are shown around the page's own in Structure (F057).
  const templateId = draft.template || contentType?.template || null;
  const [pageTemplates, setPageTemplates] = useState<PageTemplate[] | null>(null);
  useEffect(() => {
    if (!templateId || pageTemplates) return;
    let cancelled = false;
    fetch(`/api/sites/${siteId}/templates`, { headers: { accept: 'application/json' } })
      .then((response) => response.ok ? response.json() as Promise<{ templates?: PageTemplate[] }> : { templates: [] })
      .then((body) => { if (!cancelled) setPageTemplates(body.templates ?? []); })
      .catch(() => { if (!cancelled) setPageTemplates([]); });
    return () => { cancelled = true; };
  }, [siteId, templateId, pageTemplates]);
  const pageTemplate = templateId ? pageTemplates?.find((template) => template.id === templateId) ?? null : null;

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
          throw new Error(j.error ?? t('content.editor.error.method_failed', { method: args.method, status: res.status }));
        }
        const result = await res.json() as { blocks?: Block[]; added_id?: string };
        if (result.blocks) {
          setDraft((d) => ({ ...d, blocks: result.blocks }));
          // A queued write that builds on the stored blocks (a canvas item edit) runs before the next render.
          draftRef.current = { ...draftRef.current, blocks: result.blocks };
          markWorkingCopy();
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
    // A raw HTML block is an exception for specially designed pages: the
    // person adding it approves it and says why (lib/page-body-policy.ts).
    let approval: { reason: string } | undefined;
    if (typeId === HTML_BLOCK_TYPE_ID) {
      const answer = await askInPage(htmlBlockQuestion(t));
      if (!answer) return;
      approval = { reason: answer.text };
    }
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
        block: { type: typeId, data, ...(name ? { name } : {}), ...(approval ? { approval } : {}) },
        parent_id: parentId,
        slot_index: slotIndex,
        position,
      },
    });
    if (result?.added_id) selectBlock(result.added_id);
    if (typeId === 'core/button' && result?.blocks && result.added_id) offerButtonRow(result.blocks, result.added_id);
  }

  // A button added after another one stands under it. Most people want them side by side, so offer the row.
  function offerButtonRow(after: Block[], buttonId: string): void {
    const run = buttonRuns(after).find(item => item.ids.includes(buttonId));
    if (!run) return;
    showClipNotice(run.ids.length === 2 ? t('content.editor.notice.buttons_two') : t('content.editor.notice.buttons_many', { count: run.ids.length }), false, {
      label: t('content.editor.notice.buttons_row'),
      run: () => {
        setClipNotice(null);
        void replaceTree(blocks => putButtonsInRow(blocks, buttonId, newBlockId()));
      },
    });
  }

  /** Write a changed tree to the working copy as one step that Undo takes back. `change` returns null to leave it. */
  async function replaceTree(change: (blocks: Block[]) => Block[] | null): Promise<void> {
    await fieldFlush.current?.();
    await blockWrite.current.catch(() => {});
    return enqueueWrite(async () => {
      const next = change(draftRef.current.blocks ?? []);
      if (!next) return;
      setStatus('saving');
      setError(null);
      try {
        const res = await fetch(workingCopyUrl, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fields: { blocks: next } }) });
        if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? t('content.editor.error.change_failed', { status: res.status }));
        setDraft((d) => ({ ...d, blocks: next }));
        draftRef.current = { ...draftRef.current, blocks: next };
        markWorkingCopy();
        historyRef.current?.record(next, `tree:${Date.now()}`);
        bumpHist();
        setStatus('saved');
        window.setTimeout(() => setStatus('idle'), 1200);
        reloadPreview();
      } catch (e) {
        setError((e as Error).message);
        setStatus('error');
      }
    });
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
    showClipNotice(t('content.editor.notice.deleted', { label }), false, {
      label: t('content.common.undo'),
      run: () => {
        if (draftRef.current.blocks !== after) {
          showClipNotice(t('content.editor.notice.changed_after_delete'), true);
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
    if (result?.blocks && result.added_id) offerButtonRow(result.blocks, result.added_id);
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
      if (!res.ok || !result.blocks) throw new Error(result.error ?? t('content.editor.error.request_failed', { status: res.status }));
      setDraft((d) => ({ ...d, blocks: result.blocks }));
      markWorkingCopy();
      historyRef.current?.record(result.blocks, `reusable:${String(body.action)}:${Date.now()}`);
      bumpHist();
      reloadPreview();
      return result;
    });
  }

  // ─── Where new blocks go (editor-insert-placement.ts) ─────────────────
  // Shown above the block library and changeable there: after the selected
  // block, inside it, in an empty list chosen in the tree, or at the end.
  const [slotTarget, setSlotTarget] = useState<SlotTarget | null>(null);
  const [placementChoice, setPlacementChoice] = useState<string | null>(null);
  // Another selection starts from its own default.
  useEffect(() => { setPlacementChoice(null); setSlotTarget(null); }, [selectedId]);
  const placements = useMemo(
    () => placementOptions(draft.blocks ?? [], selectedId, registry, (block) => blockLabel(block, registry.get(block.type)), slotTarget, { t }),
    [draft.blocks, selectedId, registry, slotTarget, t],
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
  }

  async function insertTemplate(templateId: string): Promise<void> {
    if (lockedNotice()) return;
    try {
      const result = await callReusable({ action: 'insert_template', template_id: templateId, ...takeInsertTarget() });
      if (result.added_ids?.[0]) selectBlock(result.added_ids[0]);
    } catch (e) { setError((e as Error).message); setStatus('error'); }
  }

  // A collection entry goes to the Insert place shown above the library (after
  // the selected block by default, else at the end); the server writes it into
  // the working copy, so reload the draft from there.
  async function insertFromCollection(entry: CollectionEntryView): Promise<CollectionInsertResult> {
    if (structureLocked) throw new Error(lockedNote);
    await blockWrite.current.catch(() => {});
    await fieldFlush.current?.();
    const target = takeInsertTarget();
    return enqueueWrite(async () => {
      const result = await collection.insertIntoPage(entry.id, page.id, target);
      const res = await fetch(`${resourceUrl}/blocks`, { headers: { accept: 'application/json' } });
      const body = res.ok ? await res.json().catch(() => ({})) as { blocks?: Block[] } : {};
      if (body.blocks) {
        setDraft((d) => ({ ...d, blocks: body.blocks }));
        markWorkingCopy();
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
    showClipNotice(lockedNote, true);
    return true;
  }

  async function copyBlock(blockId: string, cut = false): Promise<void> {
    // Cutting removes the block: copy only while the structure is locked.
    if (cut && structureLocked) cut = false;
    try {
      await fieldFlush.current?.();
      await blockWrite.current.catch(() => {});
      await editorWrites.current.catch(() => {});
      const result = await copyBlocksToClipboard(siteId, page.id, [blockId], undefined, t);
      if (cut) {
        await callMutation({ method: 'DELETE', query: { block_id: blockId } });
        if (selectedIdRef.current === blockId) setSelectedId(null);
      }
      showClipNotice(copiedLine(result.count.top, cut, t));
    } catch (e) {
      showClipNotice((e as Error).message || t('content.editor.notice.copy_failed'), true);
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
        if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? t('content.editor.error.saving_failed', { status: res.status }));
        setDraft((d) => ({ ...d, blocks }));
        markWorkingCopy();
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
        const result = await pasteClipboardText(siteId, page.id, text, after, { t, words: scriptWords });
        const res = await fetch(`${resourceUrl}/blocks`, { headers: { accept: 'application/json' } });
        const body = res.ok ? await res.json().catch(() => ({})) as { blocks?: Block[] } : {};
        const blocks = body.blocks ?? result.page.blocks;
        setDraft((d) => ({ ...d, blocks }));
        markWorkingCopy();
        historyRef.current?.record(blocks, `paste:${Date.now()}`);
        bumpHist();
        reloadPreview();
        if (result.page.added_ids[0]) selectBlock(result.page.added_ids[0]);
        setStatus('saved');
        window.setTimeout(() => setStatus('idle'), 1200);
        showClipNotice(pastedLine(result, t));
      } catch (e) {
        setStatus('idle');
        showClipNotice((e as Error).message || t('content.editor.notice.paste_failed'), true);
      }
    });
  }

  /** A Paste button, or ⌘V in the canvas (quiet: other clipboard content is ignored there, as in the editor). */
  async function pasteFromButton(afterBlockId: string | null, quiet = false): Promise<void> {
    try {
      const text = await readBlockClipboard(undefined, t);
      if (!text) { if (!quiet) showClipNotice(t('content.editor.notice.clipboard_empty'), true); return; }
      await pasteText(text, afterBlockId);
    } catch (e) {
      showClipNotice((e as Error).message || t('content.editor.notice.paste_failed'), true);
    }
  }

  async function saveSiteTemplate(block: Block, name: string, description: string): Promise<SavedTemplate> {
    await fieldFlush.current?.();
    await blockWrite.current.catch(() => {});
    const res = await fetch(`/api/sites/${siteId}/block-templates`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, ...(description ? { description } : {}), from: { page_id: page.id, block_id: block.id } }) });
    const body = await res.json().catch(() => ({})) as { block_template?: BlockTemplate; design_findings?: TemplateDesignFindingView[]; error?: string };
    if (!res.ok || !body.block_template) throw new Error(body.error ?? t('content.editor.error.template_save_failed', { status: res.status }));
    setBlockTemplates(list => [...list, body.block_template!].sort((a, b) => a.name.localeCompare(b.name)));
    return { template: body.block_template, findings: body.design_findings ?? [] };
  }

  function addGlobalBlock(globalBlockId: string): void {
    const target = takeInsertTarget();
    const name = globalBlocks.find(block => block.id === globalBlockId)?.name;
    void handleAddBlock(GLOBAL_BLOCK_TYPE_ID, target.parent_id, target.slot_index, target.position, { global_block_id: globalBlockId }, name);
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
            throw new Error(problems.length ? problems.join(' ') : body.error ?? t('content.editor.error.type_create_failed', { status: res.status }));
          }
          const created = body.block_type;
          setCustomTypes(list => [...list.filter(type => type.id !== created.id), created]);
          const instance: Block = { id: newBlockId(), type: created.id, data, ...(current.name ? { name: current.name } : {}) };
          await writeTree(replaceBlockIn(draftRef.current.blocks ?? [], current.id, [instance]), `turn-into:${created.id}`);
          selectBlock(instance.id);
          setInspectorNotice({ blockId: instance.id, text: t('content.editor.notice.type_created', { label: created.label }) });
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
        if (blocks[0]) setInspectorNotice({ blockId: blocks[0].id, text: t('content.editor.notice.composed_detached', { label: type.label }) });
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
        setError(j.error ?? t('content.editor.error.page_draft_failed', { status: res.status }));
        throw new Error(j.error ?? t('content.editor.error.page_draft_failed', { status: res.status }));
      }
      setDraft((d) => ({ ...d, blocks }));
      markWorkingCopy();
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
      if (!result) throw new Error(t('content.editor.error.block_draft_failed'));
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
      if (!result) throw new Error(t('content.editor.error.block_draft_failed'));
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
          throw new Error(j.error ?? t(direction === 'undo' ? 'content.editor.error.undo_failed' : 'content.editor.error.redo_failed', { status: res.status }));
        }
        setDraft((d) => ({ ...d, blocks: snap }));
        draftRef.current = { ...draftRef.current, blocks: snap };
        // Back at the saved page (F063): nothing is left to save.
        setHasWc(!(await dropRedundantWorkingCopy()));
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
  /**
   * Discards the working copy when it no longer changes the saved page (an
   * undo back to the saved state), as the server sees both. Runs inside the
   * write queue; a meta edit still waiting to be written keeps the copy.
   * Resolves true when the copy is gone.
   */
  async function dropRedundantWorkingCopy(): Promise<boolean> {
    try {
      await metaWrite.current.catch(() => {});
      if (Object.keys(pendingMeta.current).length > 0) return false;
      const generation = wcGeneration.current;
      // Cheap local check first: the blocks must match what was last saved.
      if (stableBlocks(draftRef.current.blocks) !== savedBlocksRef.current) return false;
      const [copyResponse, savedResponse] = await Promise.all([
        fetch(workingCopyUrl, { cache: 'no-store' }),
        fetch(resourceUrl, { cache: 'no-store' }),
      ]);
      if (!copyResponse.ok || !savedResponse.ok) return false;
      const copy = (await copyResponse.json() as { working_copy?: WorkingCopy | null }).working_copy;
      const saved = await savedResponse.json() as Record<string, unknown>;
      if (copy && pageWorkingCopyDiffers(saved, copy.fields)) return false;
      // An edit made while the copies were read (a meta field, an agent) keeps the copy.
      if (Object.keys(pendingMeta.current).length > 0 || wcGeneration.current !== generation) return false;
      const ifUnchanged = copy?.updated_at ? `?if_updated_at=${encodeURIComponent(copy.updated_at)}` : '';
      if (copy && !(await fetch(`${workingCopyUrl}${ifUnchanged}`, { method: 'DELETE' })).ok) return false;
      if (wcGeneration.current !== generation) return false;
      return true;
    } catch {
      return false;
    }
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
      const s = shortcutsRef.current;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      const inDialog = Boolean(document.querySelector('dialog[open]') || t?.closest?.('dialog,[role="dialog"],[aria-modal="true"]'));
      // ⌘S / Ctrl+S saves from anywhere in the editor, a text field included,
      // instead of opening the browser's save-page dialog.
      if (mod && !e.shiftKey && k === 's') {
        e.preventDefault();
        if (!inDialog && hasWcRef.current) void s.save();
        return;
      }
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      // A dialog, menu or overlay has the keys: Backspace in the media picker must not delete the block behind it.
      if (inDialog || t?.closest?.('.pmenu__panel')) return;
      if (mod && k === 'z') {
        e.preventDefault();
        void s.history(e.shiftKey ? 'redo' : 'undo');
      } else if (mod && k === 'y') {
        e.preventDefault();
        void s.history('redo');
      } else if (mod && k === 'd' && selectedIdRef.current) {
        e.preventDefault();
        void s.duplicate(selectedIdRef.current);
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
  const dndAccessibility = useMemo(() => blockDndAccessibility(draft.blocks ?? [], registry, t), [draft.blocks, registry, t]);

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
    showClipNotice(canvasEditLockedNote(lock, t), refused);
    if (refused) reloadPreview();
  };

  useEffect(() => {
    if (!canvasId) return;
    const firstExisting = (ids: unknown): string | null => {
      if (!Array.isArray(ids)) return null;
      return ids.find((id): id is string => typeof id === 'string' && Boolean(findBlock(draftRef.current.blocks ?? [], id))) ?? null;
    };
    const receive = (event: MessageEvent) => {
      const frames = canvasFramesRef.current;
      // The hidden frame that is loading only reports that it is ready.
      const pendingFrame = frames.pending === null ? null : canvasFrameEls.current.get(frames.pending);
      if (pendingFrame && isEditorCanvasMessage(event, pendingFrame, canvasId, previewOrigin)) {
        const pending = canvasPending.current;
        if (pending.revision !== frames.pending) return;
        if (event.data.type === 'ready') {
          pending.ready = true;
          clearPendingTimer();
          prepareCanvasFrame(pendingFrame);
          // The answer normally arrives at once; do not wait long for it.
          const revision = frames.pending;
          pending.timer = window.setTimeout(() => swapCanvas(revision), PENDING_CANVAS_BRIDGE_WAIT_MS);
        } else if (event.data.type === 'geometry' && Array.isArray(event.data.blocks) && event.data.body && typeof event.data.body === 'object') {
          pending.geometry = { blocks: event.data.blocks.slice(0, 5000), body: event.data.body } as CanvasGeometry;
        } else if (event.data.type === 'synced' && pending.ready) {
          swapCanvas(frames.pending);
        }
        return;
      }
      if (!isEditorCanvasMessage(event, canvasFrameEls.current.get(frames.shown), canvasId, previewOrigin)) return;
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
        // The first frame, or one that replaced it while it was still loading.
        setCanvasLoading(false);
        prepareCanvasFrame(canvasFrameEls.current.get(frames.shown));
      }
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [canvasId, previewOrigin]);

  // Keep the canvas outline in sync when selection changes from the tree,
  // and on a frame that was just swapped in.
  useEffect(() => {
    postCanvasCommand({ action: 'highlight', selected_id: selectedId, hover_id: hoverIdRef.current });
  }, [selectedId, canvasId, previewOrigin, canvasFrames.shown]);
  useEffect(() => () => clearPendingTimer(), []);

  const metaSaveTimer = useRef<number | null>(null);
  const pendingMeta = useRef<Record<string, unknown>>({});
  // Saved as you type: only what is on its way, or was refused, would be lost.
  useUnsavedGuard(() => status === 'saving' || status === 'error' || Object.keys(pendingMeta.current).length > 0);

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
        throw new Error(j.error ?? t('content.editor.error.autosave_failed', { status: res.status }));
      }
      markWorkingCopy();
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
    markWorkingCopy();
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
  /** Saves the working copy; `announce: false` leaves the notice to a caller that saves more. Resolves with success. */
  async function saveAll({ announce = true }: { announce?: boolean } = {}): Promise<boolean> {
    if (metaSaveTimer.current) window.clearTimeout(metaSaveTimer.current);
    setStatus('saving');
    setError(null);
    const wcUrl = workingCopyUrl;
    previewRefresh.hold();
    setCommitting(true);
    try {
      await flushPendingDraft();
      const committedBlocks = draftRef.current.blocks;
      const generation = wcGeneration.current;
      const res = await fetch(wcUrl, { method: 'POST' });
      if (!res.ok) {
        const j = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(j.error ?? t('content.editor.error.save_failed', { status: res.status }));
      }
      const saved = await res.json();
      setVisibility(saved.visibility);
      setLayoutWarnings([...(saved.field_notices ?? []), ...(saved.layout_warnings ?? []).map((warning: { message: string }) => warning.message), ...savedLinkWarnings(saved.validation_issues, publishWords.core)]);
      // An edit stored while the commit ran may have missed it: keep it unsaved.
      if (wcGeneration.current === generation) setHasWc(false);
      savedBlocksRef.current = stableBlocks(committedBlocks);
      setDraft((d) => ({ ...d, date_updated: new Date().toISOString() }));
      // Turning "Has its own page" on or off changes what the editor shows: open the saved record again.
      if (isRecordOnly(draftRef.current, contentType) !== recordOnly) {
        if (announce) announceSavedOnNextPage({ status: draft.status, page_id: page.id, visibility: saved.visibility });
        window.location.reload();
        return true;
      }
      if (announce) announceSaved({ status: draft.status, page_id: page.id, visibility: saved.visibility });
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
    finally { previewRefresh.release(); setCommitting(false); }
  }

  async function discardWc(): Promise<void> {
    try {
      await flushPendingDraft();
      await enqueueWrite(async () => {
        const res = await fetch(workingCopyUrl, { method: 'DELETE' });
        if (!res.ok) throw new Error(t('content.editor.error.discard_failed'));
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
        throw new Error(j.error ?? t('content.editor.error.scheduling_failed', { status: res.status }));
      }
      setVisibility(((await res.json().catch(() => ({}))) as { visibility?: Visibility }).visibility);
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
        throw new Error(j.error ?? t('content.editor.error.status_failed', { status: res.status }));
      }
      setDraft((d) => ({ ...d, status: next as Page['status'], date_updated: new Date().toISOString() }));
      const { visibility: seen } = await res.json().catch(() => ({})) as { visibility?: Visibility };
      setVisibility(seen);
      announceSaved({ status: next, was: draft.status, page_id: page.id, visibility: seen });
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
  const availW = Math.max(1, panelSize.w);
  const availH = Math.max(1, panelSize.h);
  // On a phone, the Phone width is the phone's own: nothing to scale.
  const numericW = typeof deviceWidth !== 'number' ? null : activeBp === 'mobile' && availW >= 320 && availW <= 480 ? availW : deviceWidth;
  const previewScale = numericW ? Math.min(1, availW / numericW) : 1;
  scaleRef.current = previewScale;
  const frameW: number | string = numericW ?? '100%';
  const frameH: number | string = numericW ? availH / previewScale : '100%';
  const selectedBlockType = selected ? registry.get(selected.block.type) : undefined;
  // What the save will do. A record that no list shows, or that gets a page of its own with this save, changes nothing visitors see at once.
  const saveText = saveLabel({ status: draft.status, live: visibility?.live_on_save === true && visibility.state !== 'not_listed' && isRecordOnly(draft, contentType) }, publishWords.visibility);
  // The top bar's Save (and its copy under More actions on a narrow phone).
  const saveButtonProps = {
    disabled: !hasWc || committing,
    'data-unsaved': hasWc ? '' : undefined,
    onClick: () => { void saveAll(); },
    title: hasWc ? `${saveText.full} (⌘S)` : t('content.editor.bar.all_saved'),
    'aria-label': hasWc && !committing ? saveText.full : undefined,
    'aria-keyshortcuts': 'Meta+S Control+S',
  };
  const saveButtonContent = <>
    {hasWc || committing ? <Save size={14} aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}
    <span className="save-text">{committing ? t('content.common.saving') : hasWc ? saveText.full : t('content.common.saved')}</span>{!committing && hasWc && <span className="save-text--short">{saveText.short}</span>}
  </>;

  /** URL values for the Extension preview. Kept in this tab only, never in block data. */
  function applyExtensionPreview(componentId: string, values: Record<string, string>): void {
    extensionPreviewContextRef.current = { ...extensionPreviewContextRef.current, [componentId]: values };
    postCanvasCommand({ action: 'extension_context', context: extensionPreviewContextRef.current });
  }

  if (recordOnly && contentType) return (
    <SiteStylesContext.Provider value={siteStyles ?? []}>
    <div ref={editorFocusRef} tabIndex={-1} className="block-editor block-editor--page block-editor--record" data-record-form="">
      <header className="block-editor__topbar">
        <div className="block-editor__identity">
          <a href={`/app/sites/${siteId}/pages`} style={exitBtn} className="block-editor__exit" title={t('content.editor.bar.exit')}>
            <ArrowLeft size={14} aria-hidden="true" /> <span className="block-editor__exit-label">{t('content.editor.bar.exit')}</span>
          </a>
          <strong className="block-editor__title" title={draft.title}>{draft.title}</strong>
          <div className="block-editor__status" role="status" data-error={status === 'error' ? 'true' : undefined}><DocStatus
            save={status}
            dirty={hasWc}
            error={error}
            pubStatus={draft.status}
            compact
            visibility={visibility}
            onRetry={canWrite ? () => { void retryVisibility(); } : undefined}
            retrying={retrying}
            docUpdatedAt={draft.date_updated ?? null}
            lastDeployedAt={lastDeployedAt}
          /></div>
        </div>
        <div className="block-editor__actions">
          <button type="button" className="block-editor__save" {...saveButtonProps}>{saveButtonContent}</button>
          {/* No preview or live link: the record has no address of its own. */}
          <PublishMenu
            saveInToolbar
            siteId={siteId}
            pubStatus={draft.status}
            statusOptions={recordStatusOptions(visibility?.live_on_save === true)}
            visibility={visibility}
            saveText={saveText.full}
            hasUnsaved={hasWc}
            saving={status === 'saving'}
            onSave={saveAll}
            onDiscard={discardWc}
            onStatusChange={changeStatus}
            problem={error}
            docUpdatedAt={draft.date_updated ?? null}
            lastDeployedAt={lastDeployedAt}
            previewUrl={null}
            liveUrl={null}
            scheduledPublishAt={draft.publish_at ?? null}
            scheduledUnpublishAt={draft.unpublish_at ?? null}
            onSchedule={changeSchedule}
          />
        </div>
      </header>
      <div id="block-editor-fields" className="block-editor__record">
        <RecordForm
          siteId={siteId}
          page={page}
          draft={draft}
          contentType={contentType}
          hasUnsaved={hasWc || status === 'saving'}
          onChange={updateMeta}
          beforeLeave={flushPendingDraft}
          canWrite={canWrite}
          structureLocked={structureLocked}
          visibility={visibility}
          busy={status === 'saving'}
          onStatusChange={(next) => { void changeStatus(next); }}
          onRetry={() => { void retryVisibility(); }}
          retrying={retrying}
        />
      </div>
    </div>
    </SiteStylesContext.Provider>
  );

  return (
    <SiteStylesContext.Provider value={siteStyles ?? []}>
    <RenderVersionContext.Provider value={renderVersion ?? null}>
    <SiteFontsContext.Provider value={siteFonts ?? null}>
    <SiteColorsContext.Provider value={siteColors ?? null}>
    <GlobalBlocksContext.Provider value={{ siteId, blocks: globalBlocks }}>
    <div ref={editorFocusRef} tabIndex={-1} className="block-editor block-editor--page" data-mobile-pane={mobilePane}>
      <header className="block-editor__topbar">
        <div className="block-editor__identity">
          <a href={`/app/sites/${siteId}/pages`} style={exitBtn} className="block-editor__exit" title={t('content.editor.bar.exit')}>
            <ArrowLeft size={14} aria-hidden="true" /> <span className="block-editor__exit-label">{t('content.editor.bar.exit')}</span>
          </a>
          <strong className="block-editor__title" title={draft.title}>{draft.title}</strong>
          <span className="block-editor__slug">{address && draft.slug === page.slug && draft.path === page.path ? address : draft.slug.startsWith('/') ? draft.slug : `/${draft.slug}`}</span>
          <div className="block-editor__status" role="status" data-error={status === 'error' ? 'true' : undefined}><DocStatus
            save={status}
            dirty={hasWc}
            error={error}
            pubStatus={draft.status}
            visibility={visibility}
            onRetry={canWrite ? () => { void retryVisibility(); } : undefined}
            retrying={retrying}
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
              title={t('content.editor.bar.undo_title')}
              aria-label={t('content.common.undo')}
            >
              <Undo2 size={14} aria-hidden="true" />
            </button>
            {/* On a phone the actions below collapse into a "More actions" menu, so the bar is one row. */}
            <button type="button" className="block-editor__more-toggle" aria-label={t('content.editor.bar.more_actions')} aria-expanded={moreOpen} data-unsaved={hasWc ? '' : undefined}
              aria-controls="block-editor-more" onClick={() => setMoreOpen((open) => !open)}>
              <MoreHorizontal size={16} aria-hidden="true" />
            </button>
            <div id="block-editor-more" ref={moreRef} className="block-editor__more" data-open={moreOpen ? '' : undefined}
              onClick={(event) => { if ((event.target as HTMLElement).closest('button')) setMoreOpen(false); }}
              onKeyDown={(event) => { if (event.key === 'Escape') { setMoreOpen(false); moreRef.current?.parentElement?.querySelector<HTMLButtonElement>('.block-editor__more-toggle')?.focus(); } }}>
              {/* A narrow phone has no room for Save in the bar: it leads this menu there. */}
              <button type="button" className="block-editor__menu-save" {...saveButtonProps}>{saveButtonContent}</button>
              <button
                type="button"
                style={histBtn(!historyRef.current?.canRedo())}
                disabled={!historyRef.current?.canRedo()}
                onClick={() => void applyHistory('redo')}
                title={t('content.editor.bar.redo_title')}
                aria-label={t('content.common.redo')}
              >
                <Redo2 size={14} aria-hidden="true" /><span className="block-editor__menu-label">{t('content.common.redo')}</span>
              </button>
              <button
                type="button"
                style={metaBtn(!selectedId)}
                onClick={showPageSettings}
                title={t('content.editor.bar.page_settings_title')}
              >
                <SlidersHorizontal size={14} aria-hidden="true" /> {t('content.editor.bar.page_settings')}
              </button>
            </div>
          </div>
          <div className="block-editor__desktop-devices"><DeviceToggle responsiveBreakpoints={effectiveWidths} activeBp={activeBp} onChange={setActiveBp} /></div>
          {/* Save commits the working copy to the page, and says what that does; publishing the site stays in Publish (F011). */}
          <button type="button" className="block-editor__save" {...saveButtonProps}>{saveButtonContent}</button>
          <PublishMenu
            saveInToolbar
            siteId={siteId}
            pubStatus={draft.status}
            statusOptions={PAGE_STATUS_OPTIONS}
            visibility={visibility}
            saveText={saveText.full}
            hasUnsaved={hasWc}
            saving={status === 'saving'}
            onSave={saveAll}
            onDiscard={discardWc}
            onStatusChange={changeStatus}
            problem={error}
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
              blockLabels={labelTable}
              previewOrigin={previewOrigin}
              previewUrl={previewUrl}
              onClose={() => setReviewOpen(false)}
            />
          )}
        </div>
      </header>
      {layoutWarnings.length > 0 && <div role="status" data-layout-warnings style={{ flexShrink: 0, padding: '.75rem 1rem', background: '#422006', color: '#fef3c7', maxHeight: '25vh', overflow: 'auto', fontSize: '.85rem' }}>
        <strong>{t('content.editor.bar.saved_check')}</strong>
        {layoutWarnings.map((message, i) => <p key={i} style={{ margin: '.4rem 0', overflowWrap: 'anywhere' }}>{message}</p>)}
        <button type="button" onClick={() => setLayoutWarnings([])}>{t('content.editor.bar.dismiss')}</button>
      </div>}

      <nav className="block-editor__mobile-nav" aria-label={t('content.editor.panes.label')}>
        {/* The tabs scroll sideways when the words are too long for the row; a tapped tab comes fully into view. */}
        <div className="block-editor__mobile-tabs">
        {(['blocks', 'preview', 'fields'] as const).map((pane) => (
          <button type="button" key={pane} aria-pressed={mobilePane === pane}
            aria-controls={`block-editor-${pane}`} onClick={(event) => { setMobilePane(pane); event.currentTarget.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }}>
            {t(pane === 'blocks' ? 'content.editor.panes.content' : pane === 'preview' ? 'content.common.preview' : selectedId ? 'content.editor.panes.edit_block' : 'content.editor.panes.details')}
          </button>
        ))}
        </div>
        {/* Phones: the preview width as a compact choice in this row instead of a bar of its own. */}
        <select className="block-editor__nav-device" aria-label={t('content.editor.panes.preview_width')} value={activeBp} onChange={(event) => setActiveBp(event.target.value as Breakpoint)}>
          {DEVICES.map((device) => <option key={device.bp} value={device.bp}>{t(device.short)}</option>)}
        </select>
      </nav>
      <DndContext {...dnd.contextProps} accessibility={dndAccessibility}>
      <div className="block-editor__body">
        {/* Left panel: tabs + content */}
        <aside id="block-editor-blocks" className="block-editor__blocks">
          <div style={tabBar}>
            {!structureLocked && <button
              type="button"
              style={tabBtn(leftTab === 'add')}
              onClick={() => setLeftTab('add')}
            >
              <Plus size={14} /> {t('content.common.add')}
            </button>}
            <button
              type="button"
              style={tabBtn(leftTab === 'structure')}
              onClick={() => setLeftTab('structure')}
            >
              <GripVertical size={14} /> {t('content.editor.tabs.structure')}
            </button>
          </div>
          <div className="block-editor__block-list">
            {structureLocked && <p role="note" className="block-editor__locked-note" data-structure-locked>{lockedNote}</p>}
            {leftTab === 'add' && !structureLocked && <>
              <div className="block-editor__placement">
                <label htmlFor="block-editor-placement">{t('content.editor.insert.label')}</label>
                <select id="block-editor-placement" value={placementKey} onChange={(event) => setPlacementChoice(event.target.value)}
                  title={t('content.editor.insert.title')}>
                  {placements.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
                </select>
              </div>
              <BlockLibrary
                registry={registry}
                customTypes={customTypes}
                reusable={{ globalBlocks, templates: blockTemplates, onAddGlobal: addGlobalBlock, onInsertTemplate: (id) => void insertTemplate(id), collection: { siteId, entries: collection.entries, onInsert: insertFromCollection } }}
                onAdd={(typeId) => {
                  const target = takeInsertTarget();
                  void handleAddBlock(typeId, target.parent_id, target.slot_index, target.position);
                }}
              />
            </>}
            {(leftTab === 'structure' || structureLocked) && (
              <button type="button" className="block-editor__details-row" data-selected={selectedId ? undefined : ''} onClick={showPageSettings}>
                <FileText size={14} aria-hidden="true" />
                <span><strong>{typedItem ? contentType!.label_singular : t('content.editor.page')}</strong><small>{detailsSummary(typedItem ? contentType : undefined, t)}</small></span>
                <ChevronRight size={14} aria-hidden="true" />
              </button>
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
                onInsertAt={structureLocked ? undefined : chooseInsertSlot}
                registry={registry}
                dropTarget={dnd.dropTarget}
              />
            )}
            {(leftTab === 'structure' || structureLocked) && pageTemplate && <TemplateOutline siteId={siteId} template={pageTemplate} registry={registry} canEdit={canManageBlockTypes} />}
          </div>
        </aside>

        {/* Center: preview */}
        <section id="block-editor-preview" className="block-editor__preview">
          <div className="block-editor__mobile-devices"><DeviceToggle responsiveBreakpoints={effectiveWidths} activeBp={activeBp} onChange={setActiveBp} /></div>
          <div ref={centerRef} className="block-editor__canvas">
          {/* The frame on screen stays while the next one loads; this says that it is being updated. */}
          {canvasId && (canvasFrames.pending !== null || (canvasLoading && !canvasStalled)) && <p className="block-editor__canvas-status" aria-hidden="true">
            {t(canvasLoading ? 'content.editor.canvas.loading' : 'content.editor.canvas.updating')}
          </p>}
          <div style={frameOuter}>
            <div style={{
              width: typeof frameW === 'number' ? `${frameW}px` : frameW,
              height: typeof frameH === 'number' ? `${frameH}px` : frameH,
              flex: '0 0 auto',
              position: 'relative',
              transform: previewScale < 1 ? `scale(${previewScale})` : undefined,
              transformOrigin: 'top center',
              boxShadow: '0 0 0 1px #2a2a30', borderRadius: 8, overflow: 'hidden', background: '#fff',
            }}>
              {canvasId && [canvasFrames.shown, canvasFrames.pending].map((revision) => {
                if (revision === null) return null;
                const onScreen = revision === canvasFrames.shown;
                return <iframe
                  key={revision}
                  ref={(element) => {
                    if (element) {
                      canvasFrameEls.current.set(revision, element);
                      if (revision === canvasFramesRef.current.shown) iframeRef.current = element;
                    } else {
                      const previous = canvasFrameEls.current.get(revision);
                      canvasFrameEls.current.delete(revision);
                      if (previous && iframeRef.current === previous) iframeRef.current = null;
                    }
                  }}
                  src={previewUrl + (previewUrl.includes('?') ? '&' : '?') + `embed=1&interactive=1&canvas=${encodeURIComponent(canvasId)}`}
                  title={onScreen ? t('content.common.preview') : t('content.editor.canvas.frame_updating', { title: t('content.common.preview') })}
                  sandbox={editorCanvasSandbox(previewOrigin)}
                  aria-busy={onScreen ? canvasLoading || canvasFrames.pending !== null : true}
                  aria-hidden={onScreen ? undefined : true}
                  tabIndex={onScreen ? undefined : -1}
                  onLoad={() => {
                    if (!onScreen) pendingCanvasLoaded(revision);
                    else if (canvasLoadingRef.current) window.setTimeout(() => { if (canvasLoadingRef.current) setCanvasStalled(true); }, PENDING_CANVAS_BRIDGE_WAIT_MS * 2);
                  }}
                  style={{
                    position: 'absolute', inset: 0, width: '100%', height: '100%', border: 'none',
                    // The next frame loads below the one on screen. Never `pointer-events: none` on a frame: on an iPhone
                    // such a frame stays unscrollable after it is lifted, and one on top stops the frame below it.
                    ...(onScreen ? { zIndex: 1 } : { zIndex: 0, opacity: 0 }),
                  }}
                />;
              })}
              {/* Until the frame answers, and while a block is dragged over it, taps and pointer moves stay in the editor. */}
              {((canvasLoading && !canvasStalled) || dnd.activeDrag) && <div className="block-editor__canvas-shield" aria-hidden="true" />}
            </div>
          </div>
          </div>
          {selected && <div className="block-editor__canvas-selection" role="group" aria-label={t('content.editor.canvas.selected_block')}>
            <span className="block-editor__canvas-selection-label">
              <strong>{blockLabel(selected.block, registry.get(selected.block.type))}</strong>
              {inlineEditableTextFields(selected.block, registry).length > 0 && <small>{t('content.editor.canvas.tap_to_edit')}</small>}
            </span>
            <button type="button" onClick={() => setMobilePane('fields')}>{t('content.editor.panes.edit_block')}</button>
            {!structureLocked && <button type="button" onClick={() => void handleRemove(selected.block.id)} aria-label={t('content.editor.delete_named', { name: blockLabel(selected.block, registry.get(selected.block.type)) })} title={t('content.common.delete')}>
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
          {selectedBlockType?.extension && <ExtensionPreviewContext key={selectedBlockType.extension.component_id}
            values={extensionPreviewContextRef.current[selectedBlockType.extension.component_id] ?? {}}
            onApply={(values) => applyExtensionPreview(selectedBlockType.extension!.component_id, values)} />}
          {selected ? (
            <BlockFieldForm
                responsiveBreakpoints={responsiveBreakpoints}
              key={`${selected.block.id}:${inspectorRevision}`}
              flushRef={fieldFlush}
              onDirty={() => markWorkingCopy()}
              siteId={siteId}
              block={selected.block}
              registry={registry}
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
              pageTemplate={pageTemplate}
              onChange={updateMeta}
              beforeLeave={flushPendingDraft}
              canWrite={canWrite}
              permission={permission ?? (canWrite ? 'write' : 'read')}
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

// Words people search for that are not in a block's name (F039). The same words in the other interface
// languages are the catalog's `content.editor.search.<type>`; English there equals this table.
export const BLOCK_SEARCH_KEYWORDS: Record<string, string> = {
  'core/accordion': 'faq questions answers collapse expand toggle',
  'core/testimonial': 'quote review customer recommendation',
  'core/testimonials': 'quotes reviews customers recommendations',
  'core/embed': 'map maps location google iframe widget script calendar booking',
  'core/html': 'code custom markup',
  'core/pricing_plan': 'price prices plan cost',
  'core/pricing_table': 'price prices plans cost packages',
  'core/share_buttons': 'social share facebook linkedin',
  'core/team_member': 'person people staff employee',
  'core/team_grid': 'people staff employees members',
  'core/stats': 'numbers figures statistics metrics',
  'core/timeline': 'history events dates schedule',
  'core/columns': 'two columns side by side layout split',
  'core/grid': 'columns cards layout',
  'core/section': 'band background wrapper',
  'core/container': 'wrapper box group',
  'core/hero': 'banner header intro cover',
  'core/cta': 'call to action banner',
  'core/prose': 'paragraph text body rich text',
  'core/rich_heading': 'title heading',
  'core/heading': 'title',
  'core/gallery': 'images photos pictures',
  'core/image': 'photo picture',
  'core/video': 'youtube vimeo film movie',
  'core/audio': 'podcast sound music mp3',
  'core/form': 'contact form signup newsletter',
  'core/list': 'bullets checklist',
  'core/table': 'rows columns data opening hours',
  'core/spacer': 'space gap',
  'core/divider': 'line separator rule',
  'core/logo_cloud': 'clients partners brands logos',
  'core/feature_grid': 'features benefits services usp',
  'core/step_card': 'steps process how it works',
  'core/navigation': 'menu links nav',
  'core/search': 'find',
  'core/before_after': 'compare comparison slider',
  'core/media_card': 'image text card',
  'core/icon_box': 'feature service',
  'core/announcement_bar': 'notice banner alert',
  'core/page_list': 'posts articles blog news list',
};

/** The catalog key of a built-in type's search words. */
export const blockSearchKey = (typeId: string): ContentKey => `content.editor.search.${typeId.replace(/^core\//, '')}` as ContentKey;

// Blocks with a near namesake say how they differ, instead of looking like duplicates (F008).
export const BLOCK_LIBRARY_NOTES: Record<string, string> = {
  'core/testimonial': 'One quote',
  'core/testimonials': 'Several quotes',
  'core/team_member': 'One person',
  'core/team_grid': 'Several people',
  'core/pricing_plan': 'One plan',
  'core/pricing_table': 'Several plans',
  'core/show_if': 'Shows blocks on a condition',
  'template/show_if': 'Same as Show if',
  'core/navigation': 'Links of a site menu',
  'core/navigation_menu': 'A menu built from blocks',
};

/** The same notes in the interface language. */
const BLOCK_LIBRARY_NOTE_KEYS: Record<string, ContentKey> = {
  'core/testimonial': 'content.editor.library.note.one_quote',
  'core/testimonials': 'content.editor.library.note.several_quotes',
  'core/team_member': 'content.editor.library.note.one_person',
  'core/team_grid': 'content.editor.library.note.several_people',
  'core/pricing_plan': 'content.editor.library.note.one_plan',
  'core/pricing_table': 'content.editor.library.note.several_plans',
  'core/show_if': 'content.editor.library.note.show_if',
  'template/show_if': 'content.editor.library.note.show_if_same',
  'core/navigation': 'content.editor.library.note.menu_links',
  'core/navigation_menu': 'content.editor.library.note.menu_blocks',
};

const LIBRARY_CATEGORY_KEYS = {
  layout: 'content.editor.library.cat.layout', content: 'content.editor.library.cat.content', media: 'content.editor.library.cat.media', custom: 'content.editor.library.cat.custom',
} as const satisfies Record<string, ContentKey>;

const BUILT_IN_TYPES = new Map(CORE_BLOCK_TYPES.map(type => [type.id, type]));

/**
 * Whether a block type matches the library search: its name or the words
 * people use for it. A built-in type shown in another interface language
 * (blockLabels()) is found by its name and description in that language, and
 * still by its English name and words.
 */
export function blockMatchesSearch(bt: BlockType, query: string, t: ContentT = englishContent): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const english = bt.origin === 'core' ? BUILT_IN_TYPES.get(bt.id) : undefined;
  const translated = english && english !== bt ? ` ${bt.description ?? ''} ${english.label}` : '';
  // The words people search for in their own language (content.editor.search.*), next to the English ones.
  const own = BLOCK_SEARCH_KEYWORDS[bt.id];
  const local = own ? t(blockSearchKey(bt.id)) : '';
  const haystack = `${bt.label} ${own ?? ''}${local && local !== own ? ` ${local}` : ''}${translated}`.toLowerCase();
  return words.every((word) => haystack.includes(word));
}

/** What the screen reader hears while a block is dragged: block names and places, never internal ids. */
export function blockDndAnnouncements(blocks: Block[], registry: ReadonlyMap<string, BlockType>, t: ContentT = englishContent): Announcements {
  const named = (block: Block) => t('content.editor.quoted', { name: blockLabel(block, registry.get(block.type)) });
  const dragged = (id: UniqueIdentifier): string => {
    const key = String(id);
    if (key.startsWith('lib:')) {
      const type = registry.get(key.slice(4));
      return t('content.editor.dnd.new_block', { type: type?.label ?? t('content.editor.dnd.block_word') });
    }
    const found = findBlock(blocks, key);
    return found ? named(found.block) : t('content.editor.dnd.block');
  };
  const place = (id: UniqueIdentifier): string => {
    const key = String(id);
    if (key === 'root') return t('content.editor.dnd.on_page');
    const slot = key.match(/^block:(.+):slot:(\d+)$/);
    const children = key.match(/^block:(.+):children$/);
    const parent = slot ?? children;
    if (parent) {
      const found = findBlock(blocks, parent[1]!);
      if (!found) return t('content.editor.dnd.in_container');
      if (!slot) return t('content.editor.dnd.inside', { name: named(found.block) });
      const slotLabel = slotNames(found.block, registry.get(found.block.type), t)[Number(slot[2])] ?? t('content.editor.column_n', { n: Number(slot[2]) + 1 });
      return t('content.editor.dnd.in_slot', { slot: slotLabel, name: named(found.block) });
    }
    const found = findBlock(blocks, key);
    return found ? t('content.editor.dnd.at', { name: named(found.block) }) : t('content.editor.dnd.in_page');
  };
  return {
    onDragStart: ({ active }) => t('content.editor.dnd.picked_up', { block: dragged(active.id) }),
    onDragOver: ({ active, over }) => over ? t('content.editor.dnd.is_over', { block: dragged(active.id), place: place(over.id) }) : t('content.editor.dnd.not_over', { block: dragged(active.id) }),
    onDragEnd: ({ active, over }) => over ? t('content.editor.dnd.dropped', { block: dragged(active.id), place: place(over.id) }) : t('content.editor.dnd.put_back', { block: dragged(active.id) }),
    onDragCancel: ({ active }) => t('content.editor.dnd.cancelled', { block: dragged(active.id) }),
  };
}

/** The `accessibility` of a block editor's DndContext: how to drag with the keyboard, and what is said while a block is dragged. */
export function blockDndAccessibility(blocks: Block[], registry: ReadonlyMap<string, BlockType>, t: ContentT = englishContent): DndAccessibility {
  return { announcements: blockDndAnnouncements(blocks, registry, t), screenReaderInstructions: { draggable: t('content.editor.dnd.instructions') } };
}

export function BlockLibrary({
  registry,
  customTypes,
  onAdd,
  reusable,
}: {
  registry: Map<string, BlockType>;
  customTypes: BlockType[];
  onAdd: (typeId: string) => void;
  /** Block templates, global blocks and the organization collection, offered after the block types (page editor). */
  reusable?: {
    globalBlocks: GlobalBlockSummary[];
    templates: BlockTemplate[];
    onAddGlobal: (id: string) => void;
    onInsertTemplate: (id: string) => void;
    /** The organization collection's sections, templates and global blocks. */
    collection?: { siteId: string; entries: CollectionEntryView[] | null; onInsert: (entry: CollectionEntryView) => Promise<CollectionInsertResult> };
  };
}) {
  const t = useContentT();
  const [filter, setFilter] = useState('');
  const matches = (text: string) => !filter || text.toLowerCase().includes(filter.toLowerCase());
  const grouped = useMemo(() => {
    const m: Record<string, BlockType[]> = { layout: [], content: [], media: [], custom: [] };
    for (const bt of registry.values()) {
      if (bt.id === 'template_content_slot') continue; // Hide reserved type
      if (bt.id === GLOBAL_BLOCK_TYPE_ID && reusable) continue; // Offered by name under Global blocks
      if (filter && !blockMatchesSearch(bt, filter, t)) continue;
      const cat = customTypes.find((c) => c.id === bt.id) ? 'custom' : bt.category;
      (m[cat] ||= []).push(bt);
    }
    return m;
  }, [registry, customTypes, filter, t]);
  // A search that finds nothing says so, instead of leaving the panel empty.
  const query = filter.trim();
  const nothingFound = query !== ''
    && Object.values(grouped).every((items) => items.length === 0)
    && !(reusable && (
      reusable.templates.some(template => matches(`${template.name} ${template.description ?? ''} ${template.category ?? ''}`))
      || reusable.globalBlocks.some(block => block.content_mode === 'blocks' && matches(block.name))
      || (reusable.collection?.entries && filterEntries(reusable.collection.entries.filter(canInsertIntoPage), { query: filter, source: 'all' }).length > 0)
    ));
  // A site template or global block that the collection also holds keeps both cards, each saying so.
  const twins = useMemo(() => collectionTwins(reusable?.collection?.entries ?? null, {
    templates: reusable?.templates.map(template => template.name) ?? [],
    globalBlocks: reusable?.globalBlocks.filter(block => block.content_mode === 'blocks').map(block => block.name) ?? [],
  }), [reusable?.collection?.entries, reusable?.templates, reusable?.globalBlocks]);

  return (
    <div>
      <input
        type="search"
        placeholder={t('content.editor.library.search_placeholder')}
        aria-label={t('content.editor.library.search')}
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        style={searchInput}
      />
      {nothingFound && <p className="block-library__empty" role="status">{t('content.editor.library.none', { query })}</p>}
      {/* Order (F008): the blocks first, then the site's own templates and global blocks, the organization's Collection last. */}
      {(['layout', 'content', 'media', 'custom'] as const).map((cat) => {
        const items = grouped[cat] ?? [];
        if (!items.length) return null;
        return (
          <div key={cat} style={{ marginTop: '1rem' }} data-library-group={cat}>
            <h4 style={catHeading}>{t(LIBRARY_CATEGORY_KEYS[cat])}</h4>
            <div style={libraryGrid}>
              {items.map((bt) => (
                <LibraryCard key={bt.id} bt={bt} onAdd={onAdd} />
              ))}
            </div>
          </div>
        );
      })}
      {reusable && (() => {
        const templates = reusable.templates.filter(template => matches(`${template.name} ${template.description ?? ''} ${template.category ?? ''}`));
        const globals = reusable.globalBlocks.filter(block => block.content_mode === 'blocks' && matches(block.name));
        return <>
          {templates.length > 0 && <div style={{ marginTop: '1rem' }} data-library-group="templates">
            <h4 style={catHeading}>{t('content.editor.library.templates')}</h4>
            <p className="block-library__hint">{t('content.editor.library.templates_hint')}</p>
            {groupBlockTemplates(templates).map(group => <div key={group.category ?? ''} className="block-library__reusable">
              {group.category && <span className="block-library__category">{group.category}</span>}
              {group.templates.map(template => <button key={template.id} type="button" className="block-library__item" onClick={() => reusable.onInsertTemplate(template.id)} title={template.description}>
                {template.preview && <img src={template.preview} alt="" loading="lazy" />}
                <strong>{template.name}{templateKindLabel(template, t) && <em className="block-library__kind">{templateKindLabel(template, t)}</em>}</strong>
                {template.description && <span>{template.description}</span>}
                {importedFromLabel(template, t) && <span>{importedFromLabel(template, t)}</span>}
                {alsoInCollection(twins.templates, template.name) && <span className="block-library__twin">{t('content.editor.library.also_in_collection')}</span>}
              </button>)}
            </div>)}
          </div>}
          {globals.length > 0 && <div style={{ marginTop: '1rem' }} data-library-group="global-blocks">
            <h4 style={catHeading}>{t('content.editor.library.global_blocks')}</h4>
            <p className="block-library__hint">{t('content.editor.library.global_hint')}</p>
            <div className="block-library__reusable">
              {globals.map(block => <button key={block.id} type="button" className="block-library__item" onClick={() => reusable.onAddGlobal(block.id)}>
                <strong>{block.name}</strong>{block.status === 'draft' && <span>{t('content.editor.library.global_draft')}</span>}
                {alsoInCollection(twins.globalBlocks, block.name) && <span className="block-library__twin">{t('content.editor.library.also_in_collection')}</span>}
              </button>)}
            </div>
          </div>}
          {reusable.collection && <CollectionLibrarySection siteId={reusable.collection.siteId} entries={reusable.collection.entries} filter={filter} onInsert={reusable.collection.onInsert} headingStyle={catHeading} twinNotes={twins.entries} />}
        </>;
      })()}
    </div>
  );
}

// A library entry: click to append, or drag onto the tree to place it at a
// precise spot (the shared DndContext + drop-line handle the positioning).
function LibraryCard({ bt, onAdd }: { bt: BlockType; onAdd: (typeId: string) => void }) {
  const t = useContentT();
  const noteKey = BLOCK_LIBRARY_NOTE_KEYS[bt.id];
  const note = noteKey ? t(noteKey) : '';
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
      title={note ? t('content.editor.library.card_title_note', { label: bt.label, note }) : t('content.editor.library.card_title', { label: bt.label })}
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
      {note && <small className="block-library__note">{note}</small>}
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
  /** Tapping an empty list ("Add block here") chooses it as the place for the next block. */
  onInsertAt?: (target: SlotTarget) => void;
};

export function BlockTree({
  blocks, selectedId, onSelect, onRemove, onDuplicate, onCopy, onPaste, onRename, registry, dropTarget, locked = false, onInsertAt,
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
  /** Makes each empty list's "Drop block here" a button that chooses it for the next added block. */
  onInsertAt?: (target: SlotTarget) => void;
}) {
  const t = useContentT();
  const ctx: TreeCtx = { selectedId, onSelect, onRemove, onDuplicate, onCopy, onPaste: locked ? undefined : onPaste, onRename, registry, dropTarget, locked, onInsertAt: locked ? undefined : onInsertAt };

  // Empty page: still render the (droppable) root list so a block dragged
  // from the library has a landing zone, with a hint above it.
  if (!blocks.length) {
    const [hintBefore, hintAfter = ''] = t('content.editor.tree.empty_hint', { add: '\u0001' }).split('\u0001');
    return (
      <div>
        <div style={emptyHint}>
          <p style={{ marginTop: 0 }}>{t('content.editor.tree.empty_page')}</p>
          <p style={{ fontSize: '.85rem', opacity: 0.7 }}>
            {hintBefore}<strong>{t('content.common.add')}</strong>{hintAfter}
          </p>
        </div>
        <SortableList containerId="root" blocks={[]} depth={0} ctx={ctx} insertAt={{ parentId: null, label: t('content.editor.insert.end') }} />
      </div>
    );
  }

  return <SortableList containerId="root" blocks={blocks} depth={0} ctx={ctx} />;
}

function SortableList({
  containerId, blocks, depth, ctx, insertAt,
}: {
  containerId: string;
  blocks: Block[];
  depth: number;
  ctx: TreeCtx;
  /** The place this list is, for its "Add block here" button while it is empty. */
  insertAt?: SlotTarget;
}) {
  const t = useContentT();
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
        {blocks.length === 0 && gap === null && (ctx.onInsertAt && insertAt
          ? <li style={{ listStyle: 'none' }}>
            <button type="button" className="block-editor__slot-add" onClick={() => ctx.onInsertAt!(insertAt)}
              aria-label={t('content.editor.tree.add_here_named', { place: insertAt.label })} title={t('content.editor.tree.add_here_title')}>
              <Plus size={12} aria-hidden="true" /> {t('content.editor.tree.add_here')}
            </button>
          </li>
          : <li style={emptyDropHint}>
            {t('content.editor.tree.drop_here')}
          </li>)}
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
  const t = useContentT();
  const { selectedId, onSelect, onRemove, onDuplicate, onCopy, onPaste, onRename, registry, locked } = ctx;
  const [open, setOpen] = useState(true);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const bt = registry.get(block.type);
  const Icon = bt ? (ICONS[bt.name] ?? Square) : Square;
  const isSelected = selectedId === block.id;
  const hasChildren = bt?.container === true || bt?.container === false && (block.children?.length ?? 0) > 0;
  // A repeater without an item block repeats its children once per item.
  const isContainer = takesChildren(block, bt);
  const isSlotContainer = bt?.container === 'slots';
  const expandable = isContainer || isSlotContainer
    || (block.children?.length ?? 0) > 0 || (block.slots?.length ?? 0) > 0;
  void hasChildren;

  // Row label priority: a user-given name (double-click to rename) wins;
  // otherwise the block's own content (heading/prose text, button label, image
  // alt text or filename, …) — the icon already conveys the type; otherwise
  // the type label for content-less blocks (sections, grids, columns). A block
  // with nothing to show yet says so ("Empty"), the same blocks the canvas
  // shows an empty state for.
  const summary = blockSummary(block);
  const rowLabel = block.name || summary || bt?.label || block.type;
  const shortLabel = rowLabel.length > 40 ? `${rowLabel.slice(0, 39)}…` : rowLabel;
  const empty = placeholderLabelFor(block, bt) !== null;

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
        {locked ? <span style={{ width: 12 }} /> : <span {...dragHandleProps} style={{ ...dragHandle, touchAction: 'none' }} title={t('content.editor.tree.drag')}>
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
          <button type="button" className="block-editor__block-name" aria-label={t('content.editor.tree.edit_named', { name: rowLabel })}
            title={rowLabel}
            onDoubleClick={(e) => { e.stopPropagation(); startRename(); }}
            style={{
              flex: 1, fontSize: '.85rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
            }}
          >
            {rowLabel}
          </button>
        )}
        {empty && !renaming && <span className="block-editor__empty-badge" title={t('content.editor.tree.empty_title')}>{t('content.editor.tree.empty')}</span>}
        {/* Phones and tablets: the actions open on a line of their own, so the name gets the row's width. */}
        <button type="button" className="block-editor__row-more" aria-label={t('content.editor.tree.actions_named', { name: rowLabel })} aria-expanded={actionsOpen}
          onClick={(e) => { e.stopPropagation(); setActionsOpen((shown) => !shown); }}>
          <MoreHorizontal size={16} aria-hidden="true" />
        </button>
        {/* On a wide screen the actions show on the selected or hovered row, so the name gets the row's width. */}
        <span className="block-editor__tree-actions" data-open={actionsOpen ? '' : undefined} onClick={() => setActionsOpen(false)}>
          {!locked && <button
            type="button"
            style={iconBtn}
            data-label={t('content.common.duplicate')}
            onClick={(e) => { e.stopPropagation(); onDuplicate(block.id); }}
            title={t('content.editor.tree.duplicate_title')}
            aria-label={t('content.editor.tree.duplicate_named', { name: rowLabel })}
          >
            <Copy size={12} />
          </button>}
          {onCopy && <button
            type="button"
            style={iconBtn}
            data-label={t('content.common.copy')}
            onClick={(e) => { e.stopPropagation(); onCopy(block.id); }}
            title={t('content.editor.tree.copy_title')}
            aria-label={t('content.editor.tree.copy_named', { name: rowLabel })}
          >
            <ClipboardCopy size={12} />
          </button>}
          {onPaste && <button
            type="button"
            style={iconBtn}
            data-label={t('content.editor.tree.paste_after')}
            onClick={(e) => { e.stopPropagation(); onPaste(block.id); }}
            title={t('content.editor.tree.paste_title')}
            aria-label={t('content.editor.tree.paste_named', { name: rowLabel })}
          >
            <ClipboardPaste size={12} />
          </button>}
          {!locked && <button
            type="button"
            style={iconBtn}
            data-label={t('content.common.delete')}
            onClick={(e) => { e.stopPropagation(); onRemove(block.id); }}
            title={t('content.common.delete')}
            aria-label={t('content.editor.delete_named', { name: rowLabel })}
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
          insertAt={{ parentId: block.id, label: t('content.editor.insert.inside', { name: t('content.editor.quoted', { name: shortLabel }) }) }}
        />
      )}
      {open && isSlotContainer && (
        <div style={{ marginLeft: 8 }}>
          {(block.slots ?? Array.from({ length: bt?.slot_count ?? 0 }, () => [])).map((slot, slotIdx) => (
            <div key={slotIdx} style={{ marginTop: 4 }}>
              <div style={slotLabel}>{bt?.slot_labels?.[slotIdx] ?? t('content.editor.slot_n', { n: slotIdx + 1 })}</div>
              <SortableList
                containerId={`block:${block.id}:slot:${slotIdx}`}
                blocks={slot}
                depth={depth + 1}
                ctx={ctx}
                insertAt={{ parentId: block.id, slotIndex: slotIdx, label: t('content.editor.insert.in_slot', { slot: bt?.slot_labels?.[slotIdx] ?? t('content.editor.slot_n', { n: slotIdx + 1 }), name: t('content.editor.quoted', { name: shortLabel }) }) }}
              />
            </div>
          ))}
        </div>
      )}
    </>
  );
}

// ─── Template blocks around the page's own (Structure) ─────────────────

/**
 * A page template's blocks in tree order, split where the page's own blocks
 * go (the Page content block). Without one, the page's blocks follow the
 * template's, as the renderer does.
 */
export function templateRows(blocks: readonly Block[]): { before: Array<{ block: Block; depth: number }>; after: Array<{ block: Block; depth: number }>; hasSlot: boolean } {
  const before: Array<{ block: Block; depth: number }> = [];
  const after: Array<{ block: Block; depth: number }> = [];
  let hasSlot = false;
  const visit = (list: readonly Block[], depth: number) => {
    for (const block of list) {
      if (block.type === 'template_content_slot') { hasSlot = true; continue; }
      (hasSlot ? after : before).push({ block, depth });
      visit(block.children ?? [], depth + 1);
      for (const slot of block.slots ?? []) visit(slot, depth + 1);
    }
  };
  visit(blocks, 0);
  return { before, after, hasSlot };
}

/** The template around the page's own blocks: one closed line, since a page is edited without it. Read-only, with a link for those who may edit it. */
function TemplateOutline({ siteId, template, registry, canEdit }: { siteId: string; template: PageTemplate; registry: Map<string, BlockType>; canEdit: boolean }) {
  const t = useContentT();
  const language = useContentLanguage();
  const rows = templateRows(template.blocks ?? []);
  const name = template.label || template.name || template.id;
  const list = (items: typeof rows.before, label: string) => items.length > 0 && <>
    <p className="block-editor__template-part">{label}</p>
    <ul className="block-editor__template-rows" aria-label={t('content.editor.outline.blocks_label', { part: language === 'de' ? label : label.toLowerCase() })}>
      {items.map(({ block, depth }, index) => {
        const bt = registry.get(block.type);
        const Icon = bt ? (ICONS[bt.name] ?? Square) : Square;
        return <li key={`${block.id ?? 'block'}-${index}`} className="block-editor__template-row" style={{ paddingLeft: `${0.4 + depth * 0.5}rem` }}>
          <Icon size={14} />
          <span>{blockLabel(block, bt)}</span>
        </li>;
      })}
    </ul>
  </>;
  return (
    <details className="block-editor__template">
      <summary>{t(template.status !== 'published' ? 'content.editor.outline.title_draft' : 'content.editor.outline.title', { name })}</summary>
      {list(rows.before, t(rows.hasSlot ? 'content.editor.outline.above' : 'content.editor.outline.before'))}
      {list(rows.after, t('content.editor.outline.below'))}
      {canEdit && <a href={`/app/sites/${siteId}/templates/${encodeURIComponent(template.id)}`}>{t('content.editor.outline.edit')}</a>}
    </details>
  );
}

/** An item of a content type of its own, such as a news item: its fields are its content. */
function isTypedItem(contentType: ContentType | null | undefined): boolean {
  return Boolean(contentType && contentType.id !== 'page');
}

/** What the Excerpt is for on this page: lists always, and the page itself when its template shows it. */
export function excerptHelp(template: Pick<PageTemplate, 'blocks'> | null | undefined, t: ContentT = englishContent): string {
  const onPage = /"template\/page_excerpt"|\{\{\{?\s*page\.(?:fields\.)?excerpt\b/.test(JSON.stringify(template?.blocks ?? []));
  return t(onPage ? 'content.editor.meta.excerpt_help_shown' : 'content.editor.meta.excerpt_help_hidden');
}

/** What the details form holds, for its row in Structure. */
export function detailsSummary(contentType: Pick<ContentType, 'fields'> | null | undefined, t: ContentT = englishContent): string {
  const names = (contentType?.fields ?? []).map(field => field.label);
  return contentType ? [t('content.common.title'), ...names.slice(0, 3), ...(names.length > 3 ? ['…'] : [])].join(', ') : t('content.editor.meta.summary_page');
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
/** Every block on the page, including those inside sections, columns and other containers. */
const HTML_BLOCK_TYPE_ID = 'core/html';

/** The question before a person adds a raw HTML block: their approval and its reason. */
export const HTML_BLOCK_QUESTION: ConfirmationQuestion = {
  title: 'Add a raw HTML block?',
  body: [
    'Raw HTML is for a specially designed part that no other block can build. It is not styled or checked like other blocks, and it is harder to edit later.',
    'You approve it by adding it. Say why this page needs it; the reason is saved with the block.',
  ],
  field: { label: 'Why this page needs raw HTML', required: true, maxLength: 1000 },
  confirmLabel: 'Add HTML block',
};

/** The same question in the interface language. */
function htmlBlockQuestion(t: ContentT): ConfirmationQuestion {
  return {
    title: t('content.editor.html_block.title'),
    body: [t('content.editor.html_block.body_1'), t('content.editor.html_block.body_2')],
    field: { label: t('content.editor.html_block.field'), required: true, maxLength: 1000 },
    confirmLabel: t('content.editor.html_block.confirm'),
    cancelLabel: t('content.common.cancel'),
  };
}

/** “Content type: <link>”, with the link where the language puts it. */
function ContentTypeLine({ siteId, contentType }: { siteId: string; contentType: Pick<ContentType, 'name' | 'label_singular'> }) {
  const t = useContentT();
  const [before, after = ''] = t('content.editor.meta.content_type', { type: '\u0001' }).split('\u0001');
  return <p>{before}<a style={{ color: '#a5b4fc' }} href={`/app/sites/${siteId}/content-types/${contentType.name}`}>{contentTypeLabel(contentType.name, contentType.label_singular, 'singular', t)}</a>{after}</p>;
}

export function countAllBlocks(blocks: readonly Block[]): number {
  return blocks.reduce((n, block) => n + 1 + countAllBlocks(block.children ?? []) + (block.slots ?? []).reduce((m, slot) => m + countAllBlocks(slot), 0), 0);
}

function MetaPanel({
  siteId, page, draft, onChange, onFixHeadings, beforeLeave, canWrite = true, permission = canWrite ? 'write' : 'read', contentType, hasUnsaved, structureLocked = false, pageTemplate,
}: {
  /** The template around the page, which can show the Excerpt on the page itself. */
  pageTemplate?: PageTemplate | null;
  /** The person's permission on the Site, for the Page notes. */
  permission?: SharePermission;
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
  const t = useContentT();
  const cssHelp = t('content.editor.meta.page_css_help', { code: '\u0001' }).split('\u0001');
  const siteStyles = useContext(SiteStylesContext);
  const imageGuides = useImageGuides(siteId, contentType, draft.template);
  return (
    <div>
      <h3 style={{ margin: '0 0 1rem', fontSize: '0.95rem', color: '#fafafa' }}>{isTypedItem(contentType) ? contentType!.label_singular : t('content.editor.page')}</h3>

      {/* What the page says comes first: its title, its type's own fields and the intro text. */}
      <div style={fieldGroup}>
        <label htmlFor="block-page-title" style={fieldLabel}>{t('content.editor.meta.page_title')}</label>
        <input id="block-page-title"
          style={textInput}
          value={draft.title ?? ''}
          onChange={(e) => onChange('title', e.target.value)}
          placeholder={t('content.editor.meta.page_name')}
        />
      </div>

      {contentType?.fields.map(field =>
        <FieldInput key={field.name} siteId={siteId} triState field={field} imageGuide={imageGuides?.[field.name]} value={(draft.fields ?? {})[field.name]} onChange={value => onChange('fields', { ...draft.fields, [field.name]: value })} />)}

      {!contentType?.fields.some(field => field.name === 'excerpt') && (
        <div style={fieldGroup}>
          <label htmlFor="block-excerpt" style={fieldLabel}>{t('content.editor.meta.excerpt')}</label>
          <p id="block-excerpt-help" className="field-help" style={{ margin: '0 0 6px', fontSize: '.78rem', lineHeight: 1.45, color: '#a1a1aa' }}>{excerptHelp(pageTemplate, t)}</p>
          <textarea id="block-excerpt" aria-describedby="block-excerpt-help" style={{ ...textInput, minHeight: 64, resize: 'vertical' }} maxLength={1000} value={draft.excerpt ?? ''} onChange={(e) => onChange('excerpt', e.target.value)} placeholder={t('content.editor.meta.excerpt_placeholder')} />
        </div>
      )}

      {/* The Page's notes and open questions from the Site's notebook: read them before editing. */}
      <details className="block-field-settings block-page-notes" open>
        <summary>{t('content.editor.meta.notes')}</summary>
        <PageNotesPanel siteId={siteId} pageId={page.id} permission={permission} dark />
      </details>

      <details className="block-field-settings">
        <summary>{t('content.editor.meta.search_sharing')}</summary>
        <div style={fieldGroup}>
          <label htmlFor="block-seo-title" style={fieldLabel}>{t('content.editor.meta.seo_title')}</label>
          <input id="block-seo-title"
            style={textInput}
            value={draft.seo_title ?? ''}
            onChange={(e) => onChange('seo_title', e.target.value)}
            placeholder={draft.title || t('content.editor.meta.seo_title_placeholder')}
          />
        </div>

        <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', margin: '0.25rem 0 1rem', color: '#d4d4d8', fontSize: '.85rem', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={draft.append_seo_suffix !== false}
            onChange={(e) => onChange('append_seo_suffix', e.target.checked)}
          />
          {t('content.editor.meta.seo_suffix')}
        </label>

        <div style={fieldGroup}>
          <label htmlFor="block-meta-description" style={fieldLabel}>{t('content.editor.meta.description')}</label>
          <textarea id="block-meta-description"
            style={{ ...textareaInput, minHeight: '4.5rem' }}
            value={draft.seo_description ?? ''}
            onChange={(e) => onChange('seo_description', e.target.value)}
            placeholder={t('content.editor.meta.description_placeholder')}
          />
        </div>

        <div style={fieldGroup}>
          <label htmlFor="block-og-title" style={fieldLabel}>{t('content.editor.meta.og_title')}</label>
          <input id="block-og-title" style={textInput} value={draft.og_title ?? ''}
            onChange={(e) => onChange('og_title', e.target.value)} placeholder={t('content.editor.meta.og_title_placeholder')} />
        </div>
        <div style={fieldGroup}>
          <label htmlFor="block-og-description" style={fieldLabel}>{t('content.editor.meta.og_description')}</label>
          <textarea id="block-og-description" style={textareaInput} value={draft.og_description ?? ''}
            onChange={(e) => onChange('og_description', e.target.value)} placeholder={t('content.editor.meta.og_description_placeholder')} />
        </div>

        <SharingImageField id="block-og-image" siteId={siteId} theme="dark" groupStyle={fieldGroup} labelStyle={fieldLabel}
          value={draft.og_image} onChange={(value) => onChange('og_image', value)} />

        <div style={fieldGroup}>
          <label htmlFor="block-og-alt" style={fieldLabel}>{t('content.editor.meta.og_alt')}</label>
          <input id="block-og-alt"
            style={textInput}
            value={draft.seo_image_alt ?? ''}
            onChange={(e) => onChange('seo_image_alt', e.target.value)}
            placeholder={t('content.editor.meta.og_alt_placeholder')}
          />
        </div>

        <div style={fieldGroup}>
          <label htmlFor="block-canonical" style={fieldLabel}>{t('content.editor.meta.canonical')}</label>
          <input id="block-canonical"
            style={textInput}
            value={draft.canonical_url ?? ''}
            onChange={(e) => onChange('canonical_url', e.target.value)}
            placeholder={t('content.editor.meta.canonical_placeholder')}
          />
        </div>

        <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', margin: '0.25rem 0 1rem', color: '#d4d4d8', fontSize: '.85rem', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={!!draft.noindex}
            onChange={(e) => onChange('noindex', e.target.checked)}
          />
          {t('content.editor.meta.noindex')}
        </label>
        <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginBottom: '1rem', color: '#d4d4d8', fontSize: '.85rem' }}>
          <input type="checkbox" checked={!!draft.nofollow} onChange={(e) => onChange('nofollow', e.target.checked)} />
          {t('content.editor.meta.nofollow')}
        </label>
      </details>

      <details className="block-field-settings">
        <summary>{t('content.editor.meta.address_section')}</summary>
        <PageContentTypePicker siteId={siteId} page={page} disabled={hasUnsaved || structureLocked} />
        {!structureLocked && canWrite && <PageSettingsActions siteId={siteId} page={{ ...page, title: draft.title, status: draft.status, date_published: draft.date_published }} hasUnsaved={hasUnsaved} beforeLeave={beforeLeave} />}
        {contentType ? <>
          <ContentTypeLine siteId={siteId} contentType={contentType} />
          {contentType.id !== 'page' && contentType.route_template && <OwnPageField value={draft.own_page} onChange={value => onChange('own_page', value)} />}
          {contentType.template && <a style={{ color: '#a5b4fc' }} href={`/app/sites/${siteId}/templates/${contentType.template}`}>{t('content.editor.meta.edit_default_template')}</a>}
        </> : null}
        <label style={fieldLabel} htmlFor="page-sort-order">{t('content.editor.meta.page_order')}</label>
        <input id="page-sort-order" type="number" step="any" style={textInput} value={draft.sort_order ?? ''} onChange={e => onChange('sort_order', e.target.value === '' ? null : Number(e.target.value))} />
        <p style={{ color: '#a1a1aa', fontSize: '.85rem' }}>{t('content.editor.meta.page_order_help')}</p>
        {!structureLocked && <TemplatePicker siteId={siteId} pageId={page.id} currentTemplate={draft.template} contentType={page.content_type} defaultTemplate={contentType?.template} onChange={value => onChange('template', value)} blocks={draft.blocks ?? []} pageTitle={draft.title ?? page.title} onFixHeadings={onFixHeadings} />}
        <div style={fieldGroup}>
          <label htmlFor="block-breadcrumb-label" style={fieldLabel}>{t('content.editor.meta.breadcrumb')}</label>
          <input id="block-breadcrumb-label" style={textInput} maxLength={200} value={draft.breadcrumb_label ?? ''} onChange={(e) => onChange('breadcrumb_label', e.target.value)} placeholder={draft.title || t('content.editor.meta.breadcrumb_placeholder')} />
        </div>
        <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', margin: '0 0 1rem', color: '#d4d4d8', fontSize: '.85rem', cursor: 'pointer' }}>
          <input type="checkbox" checked={draft.footer_spacing === 'none'} onChange={e => onChange('footer_spacing', e.target.checked ? 'none' : 'auto')} />
          {t('content.editor.meta.footer_edge')}
        </label>
      </details>

      <details className="block-field-settings" open={!!draft.custom_css}>
        <summary>{t('content.editor.meta.page_css')}</summary>
        <CustomCssEditor
          label={t('content.editor.meta.page_css_label')}
          value={draft.custom_css ?? ''}
          onValid={css => onChange('custom_css', css.trim() ? css : '')}
          classHints={cssClassHints(siteStyles, draft.blocks ?? [], t)}
          help={<>{cssHelp[0]}<code>.s-…</code>{cssHelp[1]}</>}
        />
      </details>
    </div>
  );
}

/** A record that is shown only in lists, never on a page of its own. Ordinary pages never are. */
export function isRecordOnly(page: Pick<Page, 'own_page'>, contentType: Pick<ContentType, 'id' | 'route_template'> | null | undefined): boolean {
  return Boolean(contentType) && !hasOwnPage(page, contentType!);
}

/**
 * The editor for a record without a page of its own: its fields, list order
 * and page actions. Status and Save stay in the top bar. The same Page and
 * working copy as the full editor; only the layout is reduced.
 */
function RecordForm({ siteId, page, draft, contentType, hasUnsaved, onChange, beforeLeave, canWrite = true, structureLocked = false, visibility, busy, onStatusChange, onRetry, retrying }: {
  siteId: string;
  page: Page;
  draft: Page;
  contentType: ContentType;
  hasUnsaved: boolean;
  onChange: <K extends keyof Page>(key: K, value: Page[K]) => void;
  beforeLeave?: () => Promise<unknown>;
  canWrite?: boolean;
  structureLocked?: boolean;
  visibility: Visibility | null;
  busy: boolean;
  onStatusChange: (status: string) => void;
  onRetry: () => void;
  retrying: boolean;
}) {
  const t = useContentT();
  const language = useContentLanguage();
  // German writes nouns with a capital letter, also inside a sentence.
  const kind = language === 'de' ? contentType.label_singular : contentType.label_singular.toLowerCase();
  const [noteBefore, noteAfter = ''] = t('content.editor.record.note', { kind, link: '\u0001' }).split('\u0001');
  const imageGuides = useImageGuides(siteId, contentType, draft.template);
  return (
    <div className="block-editor__record-form">
      <h2 className="block-editor__record-heading">{contentType.label_singular}</h2>
      <p className="block-editor__record-note" role="note">
        {noteBefore}<a href="#record-appearances-heading">{t('content.editor.appearances.heading')}</a>{noteAfter}
      </p>
      <RecordVisibility status={draft.status} visibility={visibility} hasUnsaved={hasUnsaved} busy={busy} canWrite={canWrite} onChange={onStatusChange} onRetry={onRetry} retrying={retrying} />
      <div style={fieldGroup}>
        <label htmlFor="block-page-title" style={fieldLabel}>{t('content.common.title')}</label>
        <input id="block-page-title" style={textInput} value={draft.title ?? ''} onChange={(e) => onChange('title', e.target.value)} placeholder={contentType.label_singular} />
      </div>
      {!contentType.fields.some(field => field.name === 'excerpt') && (
        <div style={fieldGroup}>
          <label htmlFor="block-excerpt" style={fieldLabel}>{t('content.editor.meta.excerpt')}</label>
          <p id="block-excerpt-help" className="field-help" style={{ margin: '0 0 6px', fontSize: '.78rem', lineHeight: 1.45, color: '#a1a1aa' }}>{t('content.editor.record.excerpt_help')}</p>
          <textarea id="block-excerpt" aria-describedby="block-excerpt-help" style={{ ...textInput, minHeight: 64, resize: 'vertical' }} maxLength={1000} value={draft.excerpt ?? ''} onChange={(e) => onChange('excerpt', e.target.value)} placeholder={t('content.editor.record.excerpt_placeholder')} />
        </div>
      )}
      {contentType.fields.map(field =>
        <FieldInput key={field.name} siteId={siteId} triState field={field} imageGuide={imageGuides?.[field.name]} value={(draft.fields ?? {})[field.name]} onChange={value => onChange('fields', { ...draft.fields, [field.name]: value })} />)}
      {/* own_page is off on a type with a URL pattern: the record can get its page back. */}
      {contentType.route_template && <OwnPageField value={draft.own_page} onChange={value => onChange('own_page', value)} />}
      <label style={fieldLabel} htmlFor="page-sort-order">{t('content.editor.record.order')}</label>
      <input id="page-sort-order" type="number" step="any" style={textInput} value={draft.sort_order ?? ''} onChange={e => onChange('sort_order', e.target.value === '' ? null : Number(e.target.value))} />
      <p style={{ color: '#a1a1aa', fontSize: '.85rem' }}>{t('content.editor.record.order_help')}</p>
      <RecordAppearancesPanel siteId={siteId} pageId={page.id} kind={kind} savedAt={draft.date_updated} />
      <div style={{ borderTop: '1px solid #2a2a30', paddingTop: '0.85rem' }}>
        {!structureLocked && canWrite && <PageSettingsActions siteId={siteId} page={{ ...page, title: draft.title, status: draft.status, date_published: draft.date_published, visibility }} hasUnsaved={hasUnsaved} beforeLeave={beforeLeave} />}
        <ContentTypeLine siteId={siteId} contentType={contentType} />
      </div>
    </div>
  );
}

/** Whether the record has a page of its own or only appears in lists. */
function OwnPageField({ value, onChange }: { value: boolean | undefined; onChange: (value: boolean) => void }) {
  const t = useContentT();
  return <div style={{ marginBottom: '1rem' }}>
    <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', color: '#d4d4d8', fontSize: '.85rem' }}>
      <input type="checkbox" checked={value !== false} onChange={e => onChange(e.target.checked)} />
      {t('content.editor.record.own_page')}
    </label>
    <p style={{ margin: '.25rem 0 0', color: '#a1a1aa', fontSize: '.8rem' }}>{t('content.editor.record.own_page_help')}</p>
  </div>;
}

/** Classes worth targeting from custom CSS: named styles and classes set on blocks. */
function cssClassHints(styles: SiteStyle[] | null, blocks: Block[], t: ContentT = englishContent): Array<{ className: string; label: string }> {
  const hints = new Map<string, string>();
  for (const style of styles ?? []) if (!['body', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'link'].includes(style.role ?? '')) hints.set(`s-${style.id}`, t('content.editor.meta.hint_style', { name: style.name }));
  const visit = (list: Block[]) => {
    for (const block of list) {
      for (const token of (block.style_overrides?.custom_class ?? '').split(/\s+/)) if (token) hints.set(token, t('content.editor.meta.hint_class', { name: block.name ?? block.type }));
      visit(block.children ?? []);
      for (const slot of block.slots ?? []) visit(slot);
    }
  };
  visit(blocks);
  return [...hints].slice(0, 30).map(([className, label]) => ({ className, label }));
}

export function BlockFieldForm({
  siteId, block, blockType, activeBp = DEFAULT_BP, onChange, onStyleOverrides, reuse, flushRef, onDirty, responsiveBreakpoints, fieldDecorator, blockTypeHref, onRemove, registry,
}: {
  /** Every block type, so a composed type's pictures can be described. */
  registry?: Map<string, BlockType>;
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
  const t = useContentT();
  const [local, setLocal] = useState<Record<string, unknown>>(() => quoteBlockData(block.type, block.data ?? {}));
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
    setLocal(quoteBlockData(block.type, block.data ?? {}));
  }, [block.id]);

  function commit(field: string, storedValue: unknown) {
    setLocal((current) => ({ ...current, [field]: storedValue }));
    // Preserve every field edited within the debounce window.
    pending.current[field] = storedValue === undefined ? null : storedValue;
    // A Text block that was styled as a quote is shown with the quote as an element; its text replaces the style.
    if (field === 'html' && block.data?.style_id && local.style_id === undefined) pending.current.style_id = null;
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
          {t('content.editor.form.unknown_type')}
        </p>
      </div>
    );
  }

  // A picture's shape, fit and focal point stand beside it, not among the other appearance settings.
  // A background's matter only once there is one.
  const layouts = new Map(blockType.schema.filter(field => fieldAvailable(field, renderVersion)).flatMap(field => {
    const layout = imageLayoutFields(blockType, field.name);
    return layout && (!layout.background || local[field.name]) ? [[field.name, layout] as const] : [];
  }));
  const besidePicture = new Set([...layouts.values()].flatMap(layout => [layout.shape, layout.fit, ...(layout.focal ?? [])].filter((name): name is string => Boolean(name))));
  const fieldValue = (f: FieldDefinition) => {
    // A default that changed at a render version shows the site's own.
    const raw = local[f.name], fallback = fieldDefaultAt(f, renderVersion);
    return f.responsive ? resolveResponsive(raw ?? fallback, activeBp) : raw ?? fallback;
  };

  function renderField(f: FieldDefinition, group: string): React.ReactNode {
    if (!blockType) return null;
    const raw = local[f.name];
    const responsive = !!f.responsive;
    const layout = layouts.get(f.name);
    const named = (name: string | undefined) => blockType.schema.find(field => field.name === name && fieldAvailable(field, renderVersion));
    const settings = layout ? [named(layout.shape), named(layout.fit)].filter((field): field is FieldDefinition => Boolean(field)) : [];
    const perScreen = settings.filter(field => isResponsiveValue(local[field.name]));
    const controls = settings.length ? <>
      {settings.map(field => renderField(field, 'picture'))}
      {perScreen.length > 0 && <button type="button" className="image-crop__clear" onClick={() => { for (const field of perScreen) commit(field.name, fieldValue(field)); }}>{t('content.editor.form.shape_all_screens')}</button>}
    </> : undefined;
    const focalFields = layout?.focal?.map(named);
    const [focalX, focalY] = focalFields ?? [];
    const blockFocal = focalX && focalY ? {
      value: { x: Number(fieldValue(focalX) ?? 50), y: Number(fieldValue(focalY) ?? 50) },
      own: hasOwnFocal(local, blockType),
      ...(focalX.responsive ? { screen: activeBp === 'mobile' ? t('content.editor.form.from_phones') : t('content.editor.form.from_width', { width: resolveBreakpointWidths(responsiveBreakpoints)[activeBp] }) } : {}),
      onChange: (point: { x: number; y: number } | null) => {
        for (const [field, at] of [[focalX, point?.x], [focalY, point?.y]] as const) {
          if (at === undefined) commit(field.name, field.default); else set(field.name, at, !!field.responsive, field.default);
        }
      },
    } : undefined;
    // A second picture, such as the one for phones, needs its guide only once it is chosen.
    const guide = layout || (f.type === 'image' && raw) ? blockImageGuide({ ...block, data: local }, f.type === 'image' ? f.name : 'image', registry?.has(blockType.id) ? registry : new Map([[blockType.id, blockType]]), { renderVersion, responsiveBreakpoints }) : null;
    // The input shows the value resolved at the active breakpoint; `hasOwn` marks whether THIS
    // breakpoint sets it explicitly (vs. inheriting a smaller breakpoint's value).
    const hasOwn = responsive && isResponsiveValue(raw) && (raw as Partial<Record<Breakpoint, unknown>>)[activeBp] !== undefined;
    const control = (
      <FieldInput
        siteId={siteId}
        field={f}
        imageGuide={f.type === 'image' ? guide : null}
        imageControls={f.type === 'image' ? controls : undefined}
        blockFocal={f.type === 'image' ? blockFocal : undefined}
        siteWidths={responsiveBreakpoints}
        value={fieldValue(f)}
        responsive={responsive}
        activeBp={activeBp}
        hasOwn={hasOwn}
        onChange={(v) => set(f.name, v, responsive, f.default)}
      />
    );
    return (
      <div key={f.name}>
        {fieldDecorator ? fieldDecorator(f, raw, (v) => commit(f.name, v), control) : control}
        {group !== 'content' && raw != null && (group !== 'picture' || (!responsive && raw !== fieldDefaultAt(f, renderVersion))) && <button type="button" className="block-field-reset" onClick={() => commit(f.name, f.default)}>{t('content.editor.form.reset', { field: f.label.toLowerCase() })}</button>}
        {layout && f.type !== 'image' && <ImageCropPanel siteId={siteId} guide={guide} controls={controls} block={blockFocal} />}
      </div>
    );
  }

  const composedCount = blockType.composition?.length ? countBlocks(blockType.composition) : 0;
  const typeIdLine = t('content.editor.form.type_id', { id: '\u0001' }).split('\u0001');
  return (
    <div>
      <div className="block-editor__inspector-head" style={{ marginBottom: '1rem' }}>
        <h3 style={{ margin: 0, fontSize: '0.95rem' }}>{blockType.label}</h3>
        {onRemove && <button type="button" className="block-editor__inspector-delete" onClick={onRemove} title={t('content.editor.form.delete_title')}>
          <Trash2 size={14} aria-hidden="true" /> {t('content.common.delete')}
        </button>}
      </div>
      {blockType.description && <p className="block-type-description">{blockType.description}</p>}
      {composedCount > 0 && <p className="block-composed-note">
        {t('content.editor.form.composed', { count: composedCount })}
        {blockTypeHref && <> <a href={blockTypeHref}>{t('content.editor.form.edit_type')}</a></>}
      </p>}
      <EditedBlockDataContext.Provider value={local}>
      <EditedBlockTypeContext.Provider value={blockType}>
      <form onSubmit={(e) => e.preventDefault()}>
        {(['content', 'appearance', 'advanced'] as const).map(group => {
          const fields = blockType.schema.filter(field => (field.editor_group ?? 'content') === group && fieldAvailable(field, renderVersion) && !besidePicture.has(field.name));
          const classAndAnchor = group === 'advanced' && onStyleOverrides
            ? <ClassAndAnchor key={block.id} block={block} onSave={onStyleOverrides} onElement={!!blockType.style_element_class && (renderVersion ?? 1) >= 2} showAnchor={!blockType.schema.some(field => field.name === 'anchor_id')} />
            : null;
          // The block type's id is for developers and agents: under Advanced, which every block has.
          if (!fields.length && !classAndAnchor && group !== 'advanced') return null;
          const inputs = fields.map(f => renderField(f, group));
          return group === 'content' ? <div key={group}>{inputs}</div> : <details key={group} className="block-field-settings">
            <summary>{t(group === 'appearance' ? 'content.editor.form.appearance' : 'content.editor.form.advanced')}</summary>
            <p>{t(group === 'appearance' ? 'content.editor.form.appearance_note' : 'content.editor.form.advanced_note')}</p>
            {inputs}
            {classAndAnchor}
            {group === 'advanced' && <p className="block-editor__type-id">{typeIdLine[0]}<code>{blockType.id}</code>{typeIdLine[1]}</p>}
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
  const t = useContentT();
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
      <summary>{t('content.editor.reuse.title')}</summary>
      {isReference ? <>
        <p>{t('content.editor.reuse.is_global')}</p>
        <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => {
          void confirmInPage({ title: t('content.editor.reuse.detach_title'), body: [t('content.editor.reuse.detach_body')], confirmLabel: t('content.editor.reuse.detach_confirm'), cancelLabel: t('content.common.cancel') })
            .then(yes => { if (yes) run(() => actions.detach(), t('content.editor.reuse.detached')); });
        }}>{t('content.editor.reuse.detach')}</button>
      </> : <>
        <p><strong>{t('content.editor.reuse.global_term')}</strong> {t('content.editor.reuse.global_text')} <strong>{t('content.editor.reuse.template_term')}</strong> {t('content.editor.reuse.template_text')}{actions.turnIntoBlockType && <> <strong>{t('content.editor.reuse.type_term')}</strong> {t('content.editor.reuse.type_text')}</>}</p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn btn--secondary" aria-pressed={mode === 'global'} onClick={() => setMode(mode === 'global' ? null : 'global')}>{t('content.editor.reuse.make_global_open')}</button>
          <button type="button" className="btn btn--secondary" aria-pressed={mode === 'template'} onClick={() => setMode(mode === 'template' ? null : 'template')}>{t('content.editor.reuse.save_template_open')}</button>
          {actions.saveToCollection && <button type="button" className="btn btn--secondary" aria-pressed={mode === 'collection'} onClick={() => setMode(mode === 'collection' ? null : 'collection')}>{t('content.editor.reuse.save_collection_open')}</button>}
          {actions.turnIntoBlockType && <button type="button" className="btn btn--secondary" aria-pressed={mode === 'block_type'} onClick={() => setMode(mode === 'block_type' ? null : 'block_type')}>{t('content.editor.reuse.turn_into_open')}</button>}
        </div>
        {actions.detachComposed && <>
          <p>{t('content.editor.reuse.is_composed')}</p>
          <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => {
            void confirmInPage({ title: t('content.editor.reuse.composed_title'), body: [t('content.editor.reuse.composed_body')], confirmLabel: t('content.editor.reuse.composed_confirm'), cancelLabel: t('content.common.cancel') })
              .then(yes => { if (yes) run(() => actions.detachComposed!(), t('content.editor.reuse.composed_detached')); });
          }}>{t('content.editor.reuse.detach_into_blocks')}</button>
        </>}
        {mode === 'block_type' && actions.turnIntoBlockType && <TurnIntoBlockType block={block} action={actions.turnIntoBlockType}
          onDone={(label) => { setMode(null); setMessage(t('content.editor.reuse.type_created', { label })); }} />}
        {(mode === 'global' || mode === 'template' || mode === 'collection') && <form className="block-reuse__form" onSubmit={e => {
          e.preventDefault();
          if (!name.trim()) return;
          if (mode === 'global') run(() => actions.makeGlobal(name.trim()), t('content.editor.reuse.done_global'));
          else if (mode === 'collection' && actions.saveToCollection) run(() => actions.saveToCollection!(name.trim(), description.trim(), category.trim()), t('content.editor.reuse.done_collection'));
          else run(async () => { setSaved(await actions.saveTemplate(name.trim(), description.trim())); }, t('content.editor.reuse.done_template'));
        }}>
          {mode === 'collection' && <p>{t('content.editor.reuse.collection_note')}</p>}
          <label htmlFor={nameId} style={fieldLabel}>{t(mode === 'global' ? 'content.editor.reuse.global_name' : 'content.editor.reuse.template_name')}</label>
          <input id={nameId} style={textInput} value={name} required onChange={e => setName(e.target.value)} />
          {mode !== 'global' && <>
            <label htmlFor={descriptionId} style={fieldLabel}>{t('content.editor.reuse.when')}</label>
            <input id={descriptionId} style={textInput} value={description} onChange={e => setDescription(e.target.value)} placeholder={t('content.editor.reuse.when_placeholder')} />
          </>}
          {mode === 'collection' && <>
            <label htmlFor={categoryId} style={fieldLabel}>{t('content.editor.reuse.category')}</label>
            <input id={categoryId} style={textInput} value={category} onChange={e => setCategory(e.target.value)} placeholder={t('content.editor.reuse.category_placeholder')} />
          </>}
          <button type="submit" className="btn" disabled={busy || !name.trim()}>{t(mode === 'global' ? 'content.editor.reuse.make_global' : mode === 'collection' ? 'content.editor.reuse.save_collection' : 'content.editor.reuse.save_template')}</button>
        </form>}
      </>}
      {message && <p role="status">{message}</p>}
      {saved && siteId && <TemplateDesignFindings siteId={siteId} template={saved.template} findings={saved.findings}
        onSaved={(result) => { setSaved(result); actions.templateSaved?.(result.template); setMessage(t(result.findings.length ? 'content.editor.reuse.saved_with_token' : 'content.editor.reuse.saved_follows_design')); }} />}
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
  const t = useContentT();
  const [cls, setCls] = useState(block.style_overrides?.custom_class ?? '');
  const [anchor, setAnchor] = useState(block.style_overrides?.html_id ?? '');
  const [error, setError] = useState<string | null>(null);
  const classId = useId();
  const anchorId = useId();

  async function save(nextClass: string, nextAnchor: string) {
    const classValue = nextClass.trim().split(/\s+/).filter(Boolean).join(' ');
    const anchorValue = nextAnchor.trim().replace(/^#/, '');
    if (classValue && !classValue.split(' ').every(token => CLASS_TOKEN.test(token))) { setError(t('content.editor.class.class_invalid')); return; }
    if (anchorValue && !ANCHOR_ID.test(anchorValue)) { setError(t('content.editor.class.anchor_invalid')); return; }
    setError(null);
    const current = block.style_overrides ?? {};
    if ((current.custom_class ?? '') === classValue && (current.html_id ?? '') === anchorValue) return;
    const next: NonNullable<Block['style_overrides']> = { ...current };
    if (classValue) next.custom_class = classValue; else delete next.custom_class;
    if (anchorValue) next.html_id = anchorValue; else delete next.html_id;
    try { await onSave(next); } catch (e) { setError((e as Error).message); }
  }

  const anchorHelp = t('content.editor.class.anchor_help', { anchor: '\u0001' }).split('\u0001');
  return (
    <div className="block-class-anchor">
      <div style={fieldGroup}>
        <label htmlFor={classId} style={fieldLabel}>{t('content.editor.class.css_class')}</label>
        <input id={classId} style={textInput} value={cls} placeholder={t('content.editor.class.class_placeholder')} spellCheck={false}
          onChange={e => setCls(e.target.value)} onBlur={() => void save(cls, anchor)} />
        <p className="block-field-help">{t(onElement ? 'content.editor.class.help_element' : 'content.editor.class.help_outer')}</p>
      </div>
      {(showAnchor || anchor) && <div style={fieldGroup}>
        <label htmlFor={anchorId} style={fieldLabel}>{t(showAnchor ? 'content.editor.class.anchor' : 'content.editor.class.block_anchor')}</label>
        <input id={anchorId} style={textInput} value={anchor} placeholder={t('content.editor.class.anchor_placeholder')} spellCheck={false}
          onChange={e => setAnchor(e.target.value)} onBlur={() => void save(cls, anchor)} />
        <p className="block-field-help">{anchorHelp[0]}<code>#{anchor || 'id'}</code>{anchorHelp[1]}</p>
      </div>}
      {error && <p role="alert" className="block-field-error">{error}</p>}
      <BlockCssWarnings block={block} />
    </div>
  );
}

// ─── Device toggle ──────────────────────────────────────────────────────

// Five presets mapped onto the five responsive breakpoints. Selecting one
// drives the preview width AND the active editing breakpoint for responsive
// fields (e.g. grid columns).
export function DeviceToggle({ activeBp, onChange, responsiveBreakpoints }: { activeBp: Breakpoint; onChange: (bp: Breakpoint) => void; responsiveBreakpoints?: ResponsiveBreakpoints | null }) {
  const t = useContentT();
  const language = useContentLanguage();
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
            title={t('content.editor.device.title', { label: t(d.label), bp: breakpointName(d.bp, t, language), width: resolveBreakpointWidths(responsiveBreakpoints)[d.bp] })}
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

const GENERIC_FILE_NAMES = /^(content|download|file|raw|original|media)$/i;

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

  // Image-ish fields → filename. A media library address ends in `/content`,
  // which names nothing: the image's alt text or the block's text names it.
  for (const k of ['src', 'image', 'background_image']) {
    const s = fieldText(data[k]);
    if (s && (k === 'src' || /\.(png|jpe?g|gif|webp|avif|svg)(\?|#|$)/i.test(s))) {
      const name = fileName(s);
      if (!GENERIC_FILE_NAMES.test(name)) return name;
      const alt = stripHtml(fieldText(data.alt) || fieldText(data.image_alt));
      if (alt) return alt.length > 80 ? `${alt.slice(0, 80)}…` : alt;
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

// The fields that hold a media block's media: a new video has the default
// title "Video", but nothing to play until one of these is set.
const MEDIA_FIELDS: Record<string, string[]> = {
  'core/video': ['video_url', 'sources'], 'core/audio': ['src'], 'core/before_after': ['before_image', 'after_image'],
};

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
  // A media block is empty without its media, whatever default title or label it has.
  const media = MEDIA_FIELDS[bt.id];
  if (media) return media.every((name) => isEmptyContent(data[name])) ? bt.label : null;
  const contentFields = (bt.schema ?? []).filter((f) => CONTENT_FIELD_TYPES.has(f.type));
  if (contentFields.length === 0) return null;
  return contentFields.every((f) => isEmptyContent(data[f.name])) ? bt.label : null;
}

// What an empty block in the canvas asks for, under its name (F040).
const EMPTY_STATE_ACTIONS: Record<string, ContentKey> = {
  'core/video': 'content.editor.empty.add_video', 'core/audio': 'content.editor.empty.choose_audio', 'core/image': 'content.editor.empty.choose_image',
  'core/gallery': 'content.editor.empty.choose_images', 'core/logo_item': 'content.editor.empty.choose_logo', 'core/logo_cloud': 'content.editor.empty.add_logos',
  'core/before_after': 'content.editor.empty.choose_two_images', 'core/accordion': 'content.editor.empty.add_questions',
  'core/testimonials': 'content.editor.empty.add_testimonials', 'core/testimonial': 'content.editor.empty.add_quote', 'core/timeline': 'content.editor.empty.add_events',
  'core/team_grid': 'content.editor.empty.add_people', 'core/team_member': 'content.editor.empty.add_person', 'core/stats': 'content.editor.empty.add_figures',
  'core/list': 'content.editor.empty.add_list_items', 'core/pricing_table': 'content.editor.empty.add_plans', 'core/feature_grid': 'content.editor.empty.add_features',
  'core/scroll_steps': 'content.editor.empty.add_steps', 'core/table': 'content.editor.empty.add_rows', 'core/form': 'content.editor.empty.choose_form',
  'core/columns': 'content.editor.empty.add_to_columns', 'core/heading': 'content.editor.empty.add_heading', 'core/prose': 'content.editor.empty.add_text',
  'core/text': 'content.editor.empty.add_text', 'core/button': 'content.editor.empty.add_button_label',
};
// Blocks whose empty markup looks like content (an audio player at 0:00):
// the canvas shows only the empty state for them.
const EMPTY_STATE_HIDES_CONTENT = new Set(['core/audio', 'core/video', 'core/image', 'core/before_after', 'core/logo_item']);

/** The empty state's call to action for a block placeholderLabelFor flags. */
export function emptyStateAction(block: Block, bt: BlockType, t: ContentT = englishContent): string {
  const known = EMPTY_STATE_ACTIONS[bt.id];
  if (known) return t(known);
  if (bt.container === true || bt.container === 'slots') return t('content.editor.empty.add_blocks_inside');
  const first = (bt.schema ?? []).find(field => CONTENT_FIELD_TYPES.has(field.type));
  if (first?.type === 'image') return t('content.editor.empty.choose_image');
  if (first?.type === 'array' || first?.type === 'list_simple') return t('content.editor.empty.add_items');
  return t('content.editor.empty.add_content');
}

/**
 * The canvas `placeholders` command: each empty block's name and call to
 * action, the blocks to show only as their empty state, and the empty columns
 * of a slot container that has content elsewhere ("Right" of Two columns).
 */
export function canvasEmptyStates(blocks: Block[], registry: Map<string, BlockType>, t: ContentT = englishContent): {
  labels: Record<string, string>;
  actions: Record<string, string>;
  hide: Record<string, true>;
  slots: Record<string, Array<{ index: number; count: number; label: string }>>;
} {
  const labels: Record<string, string> = {};
  const actions: Record<string, string> = {};
  const hide: Record<string, true> = {};
  const slots: Record<string, Array<{ index: number; count: number; label: string }>> = {};
  forEachBlock(blocks, (block) => {
    const bt = registry.get(block.type);
    if (!bt) return;
    const label = placeholderLabelFor(block, bt);
    if (label) {
      labels[block.id] = label;
      actions[block.id] = emptyStateAction(block, bt, t);
      if (EMPTY_STATE_HIDES_CONTENT.has(bt.id)) hide[block.id] = true;
      return;
    }
    if (bt.container === 'slots' && block.slots?.length) {
      const names = slotNames(block, bt, t);
      const empty = block.slots.map((slot, index) => ({ index, count: block.slots!.length, label: names[index] ?? t('content.editor.column_n', { n: index + 1 }) }))
        .filter(({ index }) => block.slots![index]!.length === 0);
      if (empty.length) slots[block.id] = empty;
    }
  });
  return { labels, actions, hide, slots };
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
