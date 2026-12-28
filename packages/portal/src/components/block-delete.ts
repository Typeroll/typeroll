// Deleting a block asks nothing: the editor deletes it at once and a notice
// offers Undo. These helpers are shared by the block editors that keep their
// tree in memory (page templates, global blocks, headers and footers): the
// notice, the "Deleted …" line and the Delete/Backspace and Cmd/Ctrl+D keys.
// Browser-safe: no server imports.

import { useEffect, useRef, useState } from 'react';
import { isEditableTarget } from './block-clipboard';
import { englishContent, type ContentT } from './content-i18n';

/** Overlays that own the keyboard while open: Backspace in the media picker must not delete the block behind it. */
const OVERLAY_SELECTOR = 'dialog,[role="dialog"],[aria-modal="true"],.pmenu__panel';

/**
 * Whether a key press belongs to something other than the block tree: a text
 * field, select or contenteditable (Delete while typing must never remove a
 * block), or an open or focused dialog, menu or overlay.
 */
export function blockShortcutBlocked(target: EventTarget | null, doc: Pick<Document, 'querySelector'>): boolean {
  if (isEditableTarget(target)) return true;
  if (doc.querySelector('dialog[open]')) return true;
  const element = target as Element | null;
  return typeof element?.closest === 'function' && element.closest(OVERLAY_SELECTOR) !== null;
}

/** The notice after a deletion, with a long block label shortened. */
export function deletedBlockLine(label: string, t: ContentT = englishContent): string {
  const short = label.length > 60 ? `${label.slice(0, 59)}…` : label;
  return t('content.editor.notice.deleted', { label: short });
}

export interface BlockKeyHandlers {
  /** The selected block, or null when nothing is selected. */
  selectedId(): string | null;
  remove(id: string): void;
  duplicate(id: string): void;
}

/**
 * Delete/Backspace deletes the selected block and Cmd/Ctrl+D duplicates it,
 * except in text fields and open dialogs. Returns the function that removes
 * the listener.
 */
export function installBlockKeyShortcuts(win: Window, handlers: BlockKeyHandlers): () => void {
  const onKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.altKey) return;
    if (blockShortcutBlocked(event.target, win.document)) return;
    const id = handlers.selectedId();
    if (!id) return;
    const mod = event.metaKey || event.ctrlKey;
    if (mod && event.key.toLowerCase() === 'd') {
      event.preventDefault();
      handlers.duplicate(id);
    } else if (!mod && (event.key === 'Delete' || event.key === 'Backspace')) {
      event.preventDefault();
      handlers.remove(id);
    }
  };
  win.addEventListener('keydown', onKey);
  return () => win.removeEventListener('keydown', onKey);
}

export interface EditorNotice {
  text: string;
  error?: boolean;
  action?: { label: string; run: () => void };
}

/** A short notice in the editor's top bar; one with an action or an error stays longer. */
export function useEditorNotice(): [EditorNotice | null, (text: string, error?: boolean, action?: EditorNotice['action']) => void, () => void] {
  const [notice, setNotice] = useState<EditorNotice | null>(null);
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current) window.clearTimeout(timer.current); }, []);
  function show(text: string, error = false, action?: EditorNotice['action']): void {
    if (timer.current) window.clearTimeout(timer.current);
    setNotice({ text, error, action });
    timer.current = window.setTimeout(() => setNotice(null), error || action ? 10000 : 6000);
  }
  function clear(): void {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
    setNotice(null);
  }
  return [notice, show, clear];
}
