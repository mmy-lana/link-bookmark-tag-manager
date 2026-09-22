/**
 * Bookmark action menu.
 *
 * The grid card, dense row and headline layouts expose the same contextual
 * actions; the item list is built once here so the three layouts can never drift
 * apart. Each layout maps the emitted action id onto its own typed events.
 */
import { Archive, ArchiveRestore, Copy, ExternalLink, Star, Trash2 } from '@lucide/vue';
import type { BookmarkWithDetails } from '@/types/bookmark';
import type { DropdownAction } from '@/types/ui';

/** Identifiers emitted by every bookmark layout's action menu. */
export type BookmarkActionId =
  | 'open-link'
  | 'copy-link'
  | 'toggle-favorite'
  | 'toggle-archive'
  | 'move-to-trash'
  | 'restore'
  | 'delete-forever';

/**
 * Builds the contextual action list for one bookmark.
 *
 * Trashed bookmarks only offer restoration or permanent deletion; live ones
 * additionally offer archive. Labels reflect the current state so the menu never
 * reads as a no-op ("Archive" vs "Restore from archive").
 */
export function buildBookmarkActionItems(bookmark: BookmarkWithDetails): DropdownAction[] {
  const items: DropdownAction[] = [
    { id: 'open-link', label: 'Open link', icon: ExternalLink },
    { id: 'copy-link', label: 'Copy link', icon: Copy },
    {
      id: 'toggle-favorite',
      label: bookmark.is_favorite ? 'Remove from favorites' : 'Add to favorites',
      icon: Star,
      separated: true
    }
  ];

  if (bookmark.is_trash) {
    items.push({
      id: 'restore',
      label: 'Restore from trash',
      icon: ArchiveRestore,
      separated: true
    });
    items.push({ id: 'delete-forever', label: 'Delete permanently', icon: Trash2, tone: 'danger' });
    return items;
  }

  items.push({
    id: 'toggle-archive',
    label: bookmark.is_archived ? 'Restore from archive' : 'Archive',
    icon: Archive
  });
  items.push({
    id: 'move-to-trash',
    label: 'Move to trash',
    icon: Trash2,
    tone: 'danger',
    separated: true
  });

  return items;
}

/** Narrows an arbitrary action id to the known set. */
export function isBookmarkActionId(value: string): value is BookmarkActionId {
  return (
    value === 'open-link' ||
    value === 'copy-link' ||
    value === 'toggle-favorite' ||
    value === 'toggle-archive' ||
    value === 'move-to-trash' ||
    value === 'restore' ||
    value === 'delete-forever'
  );
}

/** Opens a bookmark in a new tab without leaking the opener reference. */
export function openBookmarkInNewTab(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer');
}
