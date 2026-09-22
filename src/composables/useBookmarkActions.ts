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

/** Protocols a stored bookmark may be navigated with (SEC-03). */
const SAFE_NAVIGATION_PROTOCOLS: readonly string[] = ['http:', 'https:'];

/**
 * Sanitizes URLs bound to anchor hrefs in templates (SEC-05).
 *
 * SEC-03 validates the URL at the point of `window.open()`, but every layout
 * also renders a plain `<a href>` that the browser navigates on its own. A
 * stored `javascript:` URL in that binding executes in this origin's context on
 * click, so the value bound to the attribute is validated here as well.
 *
 * @returns The validated URL, or `#` (an inert same-document target) when the
 * value is unparseable or uses any protocol other than `http(s)`.
 */
export function resolveSafeHref(url: string): string {
  try {
    const parsed = new URL(url);
    if (SAFE_NAVIGATION_PROTOCOLS.includes(parsed.protocol)) {
      return parsed.toString();
    }
  } catch {
    // Unparseable URL
  }
  return '#';
}

/**
 * Opens a bookmark in a new tab without leaking the opener reference.
 *
 * SEC-03: the URL is re-validated at the point of navigation instead of being
 * trusted from storage. A row captured before validation existed, restored from
 * an import, or synced from a compromised client can carry `javascript:`,
 * `data:` or `vbscript:`, and `window.open()` would execute it in this origin's
 * context. Only `http(s)` navigates; anything else aborts with a warning.
 *
 * @returns `true` when navigation started, `false` when it was blocked.
 */
export function openBookmarkInNewTab(url: string): boolean {
  if (typeof window === 'undefined') return false;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    console.warn('[security] Blocked navigation to an unparseable bookmark URL:', url);
    return false;
  }

  if (!SAFE_NAVIGATION_PROTOCOLS.includes(parsed.protocol)) {
    console.warn(`[security] Blocked navigation to a "${parsed.protocol}" bookmark URL:`, url);
    return false;
  }

  window.open(parsed.toString(), '_blank', 'noopener,noreferrer');
  return true;
}
