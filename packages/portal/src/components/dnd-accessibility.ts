// What a screen reader hears around drag and drop, in the person's interface
// language. dnd-kit's own instructions and announcements are English and name
// internal ids; every DndContext takes its `accessibility` from here (lists)
// or from blockDndAccessibility() in BlockPageEditor (block trees).
import type { Announcements, ScreenReaderInstructions, UniqueIdentifier } from '@dnd-kit/core';
import { englishContent, type ContentT } from './content-i18n';

export interface DndAccessibility {
  announcements: Announcements;
  screenReaderInstructions: ScreenReaderInstructions;
}

export interface ListDndOptions {
  /** Whether the dragged row may take the place of the row it is over. Any row of the list by default. */
  canDropOn?: (activeId: string, overId: string) => boolean;
  /** The list announces a finished move in its own live region, so the drop itself says nothing more. */
  moveAnnounced?: boolean;
}

/** A sortable list: `nameOf` gives the visible name of the row with a sortable id. */
export function listDndAccessibility(nameOf: (id: string) => string, t: ContentT = englishContent, options: ListDndOptions = {}): DndAccessibility {
  const name = (id: UniqueIdentifier) => nameOf(String(id));
  const allowed = (active: UniqueIdentifier, over: UniqueIdentifier) => options.canDropOn?.(String(active), String(over)) ?? true;
  return {
    screenReaderInstructions: { draggable: t('content.common.dnd.instructions') },
    announcements: {
      onDragStart: ({ active }) => t('content.common.dnd.picked_up', { item: name(active.id) }),
      onDragOver: ({ active, over }) => {
        if (over?.id === active.id) return t('content.common.dnd.own_place', { item: name(active.id) });
        if (!over || !allowed(active.id, over.id)) return t('content.common.dnd.not_over', { item: name(active.id) });
        return t('content.common.dnd.is_over', { item: name(active.id), other: name(over.id) });
      },
      onDragEnd: ({ active, over }) => {
        if (!over || over.id === active.id || !allowed(active.id, over.id)) return t('content.common.dnd.put_back', { item: name(active.id) });
        return options.moveAnnounced ? undefined : t('content.common.dnd.dropped', { item: name(active.id), other: name(over.id) });
      },
      onDragCancel: ({ active }) => t('content.common.dnd.cancelled', { item: name(active.id) }),
    },
  };
}
