/**
 * Bookmark store — the reactive heart of the app.
 *
 * Responsibilities:
 *  1. **Local replica reads** — loads bookmarks, joins their tags and collection
 *     from IndexedDB, and exposes derived collections of data (filtered stream,
 *     counts, selection) to the views.
 *  2. **Local-first writes** — every mutation is applied to Dexie immediately,
 *     reflected in reactive state, and queued in the sync outbox.
 *  3. **Navigation scope** — the sidebar selection (all / favorites / trash /
 *     archived / unsorted / one collection) is modelled explicitly rather than
 *     folded into the search string, so highlighting and counting stay correct.
 *  4. **Batch engine** — selection set plus bulk tag / move / favorite / archive
 *     / trash operations used by the floating action bar.
 */
import { computed, ref, type ComputedRef, type Ref } from 'vue';
import { defineStore } from 'pinia';
import { db } from '@/composables/useDexieStore';
import { useSupabaseSync } from '@/composables/useSupabaseSync';
import { useTagStore } from '@/stores/useTagStore';
import { toastError, toastSuccess } from '@/composables/useToast';
import { filterBookmarks, isSearchActive, parseSearchQuery, sortBookmarks } from '@/composables/useSearchEngine';
import { createUuid } from '@/utils/id';
import type {
  BookmarkMetadataPatch,
  BookmarkWithDetails,
  LocalBookmark,
  LocalBookmarkTagPivot,
  LocalCollection,
  LocalTag,
  NewBookmarkInput,
  SortOption,
  SyncAction,
  SyncMutationRecord,
  SyncTableName,
  ViewMode
} from '@/types/bookmark';

/** Which subset of bookmarks the stream currently shows. */
export type CollectionScope =
  | { kind: 'all' }
  | { kind: 'favorites' }
  | { kind: 'trash' }
  | { kind: 'archived' }
  | { kind: 'unsorted' }
  | { kind: 'collection'; id: string };

/** Icon names available to user collections (Lucide identifiers). */
export const COLLECTION_ICON_OPTIONS = [
  'folder',
  'bookmark',
  'star',
  'code',
  'book',
  'briefcase',
  'graduation-cap',
  'lightbulb',
  'music',
  'image',
  'shopping-cart',
  'plane'
] as const;

/** Palette offered when creating or recoloring a collection. */
export const COLLECTION_COLOR_PALETTE = [
  '#71717a',
  '#3b82f6',
  '#8b5cf6',
  '#ec4899',
  '#ef4444',
  '#f59e0b',
  '#10b981',
  '#14b8a6'
] as const;

const VIEW_MODE_STORAGE_KEY = 'bookmark_view_mode';
const SORT_STORAGE_KEY = 'bookmark_sort_option';

function readStoredViewMode(): ViewMode {
  if (typeof window === 'undefined') return 'grid';
  const stored = window.localStorage.getItem(VIEW_MODE_STORAGE_KEY);
  return stored === 'grid' || stored === 'list' || stored === 'headline' ? stored : 'grid';
}

function readStoredSort(): SortOption {
  if (typeof window === 'undefined') return 'created_desc';
  const stored = window.localStorage.getItem(SORT_STORAGE_KEY);
  return stored === 'created_desc' ||
    stored === 'created_asc' ||
    stored === 'title_asc' ||
    stored === 'domain_asc'
    ? stored
    : 'created_desc';
}

/** Aggregate counters rendered by the sidebar and the empty states. */
export interface BookmarkCounts {
  all: number;
  favorites: number;
  trash: number;
  archived: number;
  unsorted: number;
  byCollection: Record<string, number>;
}

/**
 * One local mutation collected by the batch engine before the selection is
 * committed.
 *
 * Building a plan first is what turns a bulk action into a single Dexie
 * transaction with a single outbox flush, instead of one transaction and one
 * network round trip per selected bookmark.
 */
export type BatchOperation =
  | { kind: 'bookmark-patch'; id: string; patch: Partial<LocalBookmark> }
  | { kind: 'bookmark-add-tag'; id: string; tagId: string; userId: string };

export interface BookmarkStoreState {
  bookmarks: Ref<BookmarkWithDetails[]>;
  collections: Ref<LocalCollection[]>;
  selectedIds: Ref<Set<string>>;
  activeScope: Ref<CollectionScope>;
  activeViewMode: Ref<ViewMode>;
  activeSort: Ref<SortOption>;
  searchQuery: Ref<string>;
  isInspecting: Ref<boolean>;
  inspectingBookmarkId: Ref<string | null>;
  isLoading: Ref<boolean>;
  isMutating: Ref<boolean>;
  loadError: Ref<string | null>;
  counts: ComputedRef<BookmarkCounts>;
  filteredBookmarks: ComputedRef<BookmarkWithDetails[]>;
  inspectingBookmark: ComputedRef<BookmarkWithDetails | null>;
  visibleIds: ComputedRef<string[]>;
  hasActiveSearch: ComputedRef<boolean>;
  isSelectionActive: ComputedRef<boolean>;
  allVisibleSelected: ComputedRef<boolean>;
  loadAll: () => Promise<void>;
  loadBookmarks: () => Promise<void>;
  findById: (id: string) => BookmarkWithDetails | undefined;
  findByUrl: (url: string) => BookmarkWithDetails | undefined;
  setScope: (scope: CollectionScope) => void;
  setViewMode: (mode: ViewMode) => void;
  setSort: (sort: SortOption) => void;
  setSearchQuery: (query: string) => void;
  openInspector: (id: string) => void;
  closeInspector: () => void;
  addBookmark: (input: NewBookmarkInput) => Promise<string>;
  updateBookmark: (id: string, patch: BookmarkMetadataPatch) => Promise<void>;
  updateBookmarkAndTags: (
    id: string,
    patch: BookmarkMetadataPatch,
    tagIds: string[]
  ) => Promise<void>;
  setFavorite: (id: string, value: boolean) => Promise<void>;
  toggleFavorite: (id: string) => Promise<void>;
  setArchiveState: (id: string, value: boolean) => Promise<void>;
  setTrashState: (id: string, value: boolean) => Promise<void>;
  deleteForever: (id: string) => Promise<void>;
  setBookmarkTags: (id: string, tagIds: string[]) => Promise<void>;
  toggleSelection: (id: string) => void;
  isSelected: (id: string) => boolean;
  selectAllVisible: () => void;
  invertSelection: () => void;
  clearSelection: () => void;
  bulkFavorite: () => Promise<void>;
  bulkArchive: () => Promise<void>;
  bulkTrash: () => Promise<void>;
  bulkRestore: () => Promise<void>;
  bulkMoveToCollection: (collectionId: string | null) => Promise<void>;
  bulkAddTags: (tagIds: string[]) => Promise<void>;
  createCollection: (name: string, parentId?: string | null) => Promise<LocalCollection>;
  renameCollection: (id: string, name: string) => Promise<void>;
  updateCollectionAppearance: (id: string, changes: { color?: string; icon?: string }) => Promise<void>;
  deleteCollection: (id: string) => Promise<void>;
}

export const useBookmarkStore = defineStore('bookmarks', (): BookmarkStoreState => {
  const sync = useSupabaseSync();
  const tagStore = useTagStore();

  const bookmarks = ref<BookmarkWithDetails[]>([]);
  const collections = ref<LocalCollection[]>([]);
  const selectedIds = ref<Set<string>>(new Set<string>());
  const activeScope = ref<CollectionScope>({ kind: 'all' });
  const activeViewMode = ref<ViewMode>(readStoredViewMode());
  const activeSort = ref<SortOption>(readStoredSort());
  const searchQuery = ref<string>('');
  const inspectingBookmarkId = ref<string | null>(null);
  const isLoading = ref<boolean>(false);
  const isMutating = ref<boolean>(false);
  const loadError = ref<string | null>(null);

  /* ---------------------------------------------------------------------- */
  /* Reads                                                                   */
  /* ---------------------------------------------------------------------- */

  /**
   * Loads bookmarks and joins their tags and collection from IndexedDB.
   *
   * PERF-01: the join is resolved in a single pass. The previous implementation
   * built two intermediate arrays per row (`map` then `filter`) and re-walked
   * the junction table through closures, so the cost scaled with allocations
   * rather than with rows. Reading the four tables in parallel and grouping the
   * pivots before the loop keeps the reload at one array plus one allocation per
   * tag assignment.
   *
   * Bookmarks without tags receive their own empty array: a single shared one
   * would be a latent aliasing bug the moment a caller mutated `tags` in place.
   */
  async function loadBookmarks(): Promise<void> {
    isLoading.value = true;
    loadError.value = null;

    try {
      const [rawBookmarks, rawTags, rawPivots, rawCollections] = await Promise.all([
        db.bookmarks.toArray(),
        db.tags.toArray(),
        db.bookmark_tags.toArray(),
        db.collections.toArray()
      ]);

      const tagMap = new Map<string, LocalTag>();
      for (const tag of rawTags) {
        tagMap.set(tag.id, tag);
      }

      const collectionMap = new Map<string, LocalCollection>();
      for (const collection of rawCollections) {
        collectionMap.set(collection.id, collection);
      }

      // Group the junction rows in one pass over the pivot table.
      const tagIdsByBookmark = new Map<string, string[]>();
      for (const pivot of rawPivots) {
        const existing = tagIdsByBookmark.get(pivot.bookmark_id);
        if (existing === undefined) {
          tagIdsByBookmark.set(pivot.bookmark_id, [pivot.tag_id]);
        } else {
          existing.push(pivot.tag_id);
        }
      }

      const joined: BookmarkWithDetails[] = [];

      for (const bookmark of rawBookmarks) {
        const tagIds = tagIdsByBookmark.get(bookmark.id);
        const assignedTags: LocalTag[] = [];

        if (tagIds !== undefined) {
          for (const tagId of tagIds) {
            const tag = tagMap.get(tagId);
            if (tag !== undefined) assignedTags.push(tag);
          }
        }

        joined.push({
          ...bookmark,
          tags: assignedTags,
          collection:
            bookmark.collection_id === null
              ? null
              : (collectionMap.get(bookmark.collection_id) ?? null)
        });
      }

      bookmarks.value = joined;
      collections.value = rawCollections;
    } catch (error: unknown) {
      loadError.value = error instanceof Error ? error.message : 'Unable to read local bookmarks.';
    } finally {
      isLoading.value = false;
    }
  }

  /** Full bootstrap: bookmarks, collections and tag usage counters. */
  async function loadAll(): Promise<void> {
    await Promise.all([loadBookmarks(), tagStore.loadTags()]);
    await tagStore.refreshUsage();
  }

  function findById(id: string): BookmarkWithDetails | undefined {
    return bookmarks.value.find((bookmark) => bookmark.id === id);
  }

  /** Duplicate detection for the add flow (ignores trashed bookmarks). */
  function findByUrl(url: string): BookmarkWithDetails | undefined {
    const normalized = url.trim().replace(/\/+$/, '').toLowerCase();
    return bookmarks.value.find(
      (bookmark) => !bookmark.is_trash && bookmark.url.trim().replace(/\/+$/, '').toLowerCase() === normalized
    );
  }

  /* ---------------------------------------------------------------------- */
  /* Derived state                                                           */
  /* ---------------------------------------------------------------------- */

  const counts = computed<BookmarkCounts>(() => {
    // CODE-02: a prototype-less map. A collection id that happens to spell
    // `constructor`, `toString` or `__proto__` would otherwise collide with an
    // inherited `Object.prototype` key, so the counter would read a function
    // (or be silently swallowed) instead of the real number.
    const byCollection: Record<string, number> = Object.create(null);
    let all = 0;
    let favorites = 0;
    let trash = 0;
    let archived = 0;
    let unsorted = 0;

    for (const bookmark of bookmarks.value) {
      if (bookmark.is_trash) {
        trash += 1;
        continue;
      }
      if (bookmark.is_archived) {
        archived += 1;
        continue;
      }

      all += 1;
      if (bookmark.is_favorite) favorites += 1;
      if (bookmark.collection_id === null) {
        unsorted += 1;
      } else {
        byCollection[bookmark.collection_id] = (byCollection[bookmark.collection_id] ?? 0) + 1;
      }
    }

    return { all, favorites, trash, archived, unsorted, byCollection };
  });

  /** Scope constraints are layered on top of the parsed search query. */
  const filteredBookmarks = computed<BookmarkWithDetails[]>(() => {
    const parsed = parseSearchQuery(searchQuery.value);
    const scope = activeScope.value;

    switch (scope.kind) {
      case 'favorites':
        parsed.isFavorite = true;
        break;
      case 'trash':
        parsed.isTrash = true;
        break;
      case 'archived':
        parsed.isArchived = true;
        break;
      case 'collection':
        parsed.collectionId = scope.id;
        break;
      case 'unsorted':
      case 'all':
      default:
        break;
    }

    const filtered = filterBookmarks(bookmarks.value, parsed);

    const scoped =
      scope.kind === 'unsorted'
        ? filtered.filter((bookmark) => bookmark.collection_id === null)
        : filtered;

    return sortBookmarks(scoped, activeSort.value);
  });

  const inspectingBookmark = computed<BookmarkWithDetails | null>(() => {
    if (!inspectingBookmarkId.value) return null;
    return findById(inspectingBookmarkId.value) ?? null;
  });

  /** Ids currently rendered in the stream; the scope for select-all/invert. */
  const visibleIds = computed<string[]>(() =>
    filteredBookmarks.value.map((bookmark) => bookmark.id)
  );

  const hasActiveSearch = computed<boolean>(() => isSearchActive(parseSearchQuery(searchQuery.value)));

  const isSelectionActive = computed<boolean>(() => selectedIds.value.size > 0);

  const allVisibleSelected = computed<boolean>(
    () => visibleIds.value.length > 0 && visibleIds.value.every((id) => selectedIds.value.has(id))
  );

  /* ---------------------------------------------------------------------- */
  /* Navigation state                                                        */
  /* ---------------------------------------------------------------------- */

  /**
   * Changing the navigation scope invalidates the selection (CODE-03).
   *
   * A selection is only ever made against what the stream is showing. Keeping it
   * across a scope change leaves ids selected that the user can no longer see,
   * and a bulk action would then silently apply to bookmarks outside the current
   * view.
   */
  function setScope(scope: CollectionScope): void {
    activeScope.value = scope;
    clearSelection();
    closeInspector();
  }

  function setViewMode(mode: ViewMode): void {
    activeViewMode.value = mode;
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
    }
  }

  function setSort(sort: SortOption): void {
    activeSort.value = sort;
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(SORT_STORAGE_KEY, sort);
    }
  }

  /**
   * Changing the query invalidates the selection (CODE-03), for the same reason
   * a scope change does: the filter can hide rows that are still selected.
   */
  function setSearchQuery(query: string): void {
    searchQuery.value = query;
    clearSelection();
  }

  function openInspector(id: string): void {
    inspectingBookmarkId.value = id;
  }

  function closeInspector(): void {
    inspectingBookmarkId.value = null;
  }

  /* ---------------------------------------------------------------------- */
  /* Local-first write helpers                                               */
  /* ---------------------------------------------------------------------- */

  /**
   * Appends an entry to the outbox without leaving the surrounding Dexie
   * transaction.
   *
   * `sync.stageMutation()` also triggers a flush, and a flush started inside an
   * open transaction would read `sync_queue` from within it. The transactional
   * paths therefore stage here and trigger exactly one flush once the
   * transaction has committed.
   */
  function stageOutboxMutation(
    table: SyncTableName,
    recordId: string,
    action: SyncAction,
    payload: Record<string, unknown>
  ): Promise<string> {
    const entry: SyncMutationRecord = {
      id: createUuid(),
      table_name: table,
      record_id: recordId,
      action,
      payload,
      created_at: new Date().toISOString(),
      attempts: 0
    };

    return db.sync_queue.add(entry);
  }

  /**
   * Opportunistically flushes the outbox after a local write has committed.
   * Mirrors the engine's own connectivity gate so an offline capture stays
   * silent instead of surfacing a transport error.
   */
  function flushOutboxIfOnline(): void {
    if (navigator.onLine) {
      void sync.processSyncQueue();
    }
  }

  /**
   * Applies a bookmark patch locally, queues the remote update and refreshes the
   * in-memory row. `patch` must contain only remote columns.
   */
  async function applyBookmarkPatch(
    id: string,
    patch: Partial<LocalBookmark>
  ): Promise<LocalBookmark | null> {
    const existing = await db.bookmarks.get(id);
    if (!existing) return null;

    const now = new Date().toISOString();
    const changes = { ...patch, updated_at: now, sync_status: 'pending_update' as const };

    await db.bookmarks.update(id, changes);
    await sync.stageMutation('bookmarks', id, 'UPDATE', { ...patch, updated_at: now });

    const updated: LocalBookmark = { ...existing, ...changes };
    bookmarks.value = bookmarks.value.map((bookmark) =>
      bookmark.id === id ? { ...bookmark, ...changes } : bookmark
    );

    return updated;
  }

  /** Adds a tag assignment locally and queues the remote insert. */
  async function addPivot(bookmarkId: string, tagId: string, userId: string): Promise<void> {
    const existing = await db.bookmark_tags.get([bookmarkId, tagId]);
    if (existing) return;

    const pivot: LocalBookmarkTagPivot = {
      bookmark_id: bookmarkId,
      tag_id: tagId,
      user_id: userId,
      created_at: new Date().toISOString(),
      sync_status: 'pending_insert',
      last_synced_at: null
    };

    await db.bookmark_tags.add(pivot);
    await stageOutboxMutation('bookmark_tags', `${bookmarkId}:${tagId}`, 'INSERT', { ...pivot });
  }

  /** Removes a tag assignment locally and queues the remote delete. */
  async function removePivot(bookmarkId: string, tagId: string): Promise<void> {
    const existing = await db.bookmark_tags.get([bookmarkId, tagId]);
    if (!existing) return;

    await db.bookmark_tags.delete([bookmarkId, tagId]);
    await stageOutboxMutation('bookmark_tags', `${bookmarkId}:${tagId}`, 'DELETE', {});
  }

  /* ---------------------------------------------------------------------- */
  /* Single-bookmark operations                                              */
  /* ---------------------------------------------------------------------- */

  /**
   * Creates a bookmark locally and queues the remote insert.
   *
   * DATA-04: the bookmark row, its tag assignments and every outbox entry are
   * committed as one unit. A mid-capture failure (quota exhaustion, a closed tab,
   * an interrupt) can no longer leave a bookmark without its tags, or a queued
   * mutation whose local row was never written.
   */
  async function addBookmark(input: NewBookmarkInput): Promise<string> {
    isMutating.value = true;

    try {
      const userId = await sync.resolveActiveUserId();
      const now = new Date().toISOString();
      const id = createUuid();
      // A repeated tag id would collide on the composite pivot key.
      const tagIds = [...new Set(input.tag_ids)];

      const localBookmark: LocalBookmark = {
        id,
        user_id: userId,
        collection_id: input.collection_id,
        url: input.url,
        title: input.title.trim().length > 0 ? input.title.trim() : input.domain,
        description: input.description,
        note: '',
        cover_image_url: input.cover_image_url,
        favicon_url: input.favicon_url,
        domain: input.domain,
        is_favorite: false,
        is_archived: false,
        is_trash: false,
        created_at: now,
        updated_at: now,
        sync_status: 'pending_insert',
        last_synced_at: null
      };

      await db.transaction(
        'rw',
        [db.bookmarks, db.bookmark_tags, db.sync_queue],
        async () => {
          await db.bookmarks.add(localBookmark);
          await stageOutboxMutation('bookmarks', id, 'INSERT', { ...localBookmark });

          for (const tagId of tagIds) {
            const pivot: LocalBookmarkTagPivot = {
              bookmark_id: id,
              tag_id: tagId,
              user_id: userId,
              created_at: now,
              sync_status: 'pending_insert',
              last_synced_at: null
            };

            await db.bookmark_tags.add(pivot);
            await stageOutboxMutation('bookmark_tags', `${id}:${tagId}`, 'INSERT', { ...pivot });
          }
        }
      );

      // One flush for the whole capture, after the transaction has committed.
      flushOutboxIfOnline();

      await loadBookmarks();
      await tagStore.refreshUsage();

      return id;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unable to save the bookmark.';
      toastError('Bookmark not saved', message);
      throw error;
    } finally {
      isMutating.value = false;
    }
  }

  /** Updates title/description/note/collection and queues the remote update. */
  async function updateBookmark(id: string, patch: BookmarkMetadataPatch): Promise<void> {
    isMutating.value = true;

    try {
      const changes: Partial<LocalBookmark> = {};
      if (patch.title !== undefined) changes.title = patch.title;
      if (patch.description !== undefined) changes.description = patch.description;
      if (patch.note !== undefined) changes.note = patch.note;
      if (patch.collection_id !== undefined) changes.collection_id = patch.collection_id;

      const updated = await applyBookmarkPatch(id, changes);
      if (!updated) return;

      await loadBookmarks();
    } catch (error: unknown) {
      toastError(
        'Changes not saved',
        error instanceof Error ? error.message : 'Unable to update the bookmark.'
      );
      throw error;
    } finally {
      isMutating.value = false;
    }
  }

  /**
   * Applies metadata changes and a tag-set replacement as one unit (DATA-09).
   *
   * The inspection drawer edits both at once, and the previous two-call sequence
   * (`updateBookmark` then `setBookmarkTags`) had three defects: an interrupt
   * between the calls left the title saved and the tags not, the metadata call
   * bumped `updated_at` while the tag diff bumped it again, and each call opened
   * its own transaction, reloaded the whole stream and triggered its own outbox
   * flush. Committing both in one transaction with a single flush makes the save
   * all-or-nothing and halves the reloads.
   */
  async function updateBookmarkAndTags(
    id: string,
    patch: BookmarkMetadataPatch,
    tagIds: string[]
  ): Promise<void> {
    isMutating.value = true;

    try {
      const existing = await db.bookmarks.get(id);
      if (!existing) return;

      const userId = await sync.resolveActiveUserId();
      const now = new Date().toISOString();
      const currentPivots = await db.bookmark_tags.where('bookmark_id').equals(id).toArray();
      const currentIds = new Set(currentPivots.map((pivot) => pivot.tag_id));
      const nextIds = new Set(tagIds);

      const changes: Partial<LocalBookmark> = {
        updated_at: now,
        sync_status: 'pending_update'
      };
      if (patch.title !== undefined) changes.title = patch.title;
      if (patch.description !== undefined) changes.description = patch.description;
      if (patch.note !== undefined) changes.note = patch.note;
      if (patch.collection_id !== undefined) changes.collection_id = patch.collection_id;

      // The remote payload carries only the columns the caller actually
      // changed, plus the shared `updated_at`, so a later merge cannot be told
      // that untouched fields were rewritten.
      const remotePayload = { ...patch, updated_at: now };

      await db.transaction(
        'rw',
        [db.bookmarks, db.bookmark_tags, db.sync_queue],
        async () => {
          await db.bookmarks.update(id, changes);
          await stageOutboxMutation('bookmarks', id, 'UPDATE', remotePayload);

          for (const tagId of nextIds) {
            if (currentIds.has(tagId)) continue;

            const pivot: LocalBookmarkTagPivot = {
              bookmark_id: id,
              tag_id: tagId,
              user_id: userId,
              created_at: now,
              sync_status: 'pending_insert',
              last_synced_at: null
            };

            await db.bookmark_tags.add(pivot);
            await stageOutboxMutation('bookmark_tags', `${id}:${tagId}`, 'INSERT', { ...pivot });
          }

          for (const tagId of currentIds) {
            if (nextIds.has(tagId)) continue;

            await db.bookmark_tags.delete([id, tagId]);
            await stageOutboxMutation('bookmark_tags', `${id}:${tagId}`, 'DELETE', {});
          }
        }
      );

      // One flush for the whole save, after the transaction has committed.
      flushOutboxIfOnline();

      await loadBookmarks();
      await tagStore.refreshUsage();
    } catch (error: unknown) {
      toastError(
        'Changes not saved',
        error instanceof Error ? error.message : 'Unable to update the bookmark.'
      );
      throw error;
    } finally {
      isMutating.value = false;
    }
  }

  async function setFavorite(id: string, value: boolean): Promise<void> {
    await applyBookmarkPatch(id, { is_favorite: value });
  }

  async function toggleFavorite(id: string): Promise<void> {
    const target = findById(id);
    if (!target) return;
    await setFavorite(id, !target.is_favorite);
  }

  async function setArchiveState(id: string, value: boolean): Promise<void> {
    // Archiving implies leaving the trash, and vice versa.
    const patch: Partial<LocalBookmark> = { is_archived: value };
    if (value) patch.is_trash = false;
    await applyBookmarkPatch(id, patch);
  }

  /**
   * Moves a bookmark to or out of the trash.
   *
   * Tag associations are intentionally preserved so restoring a bookmark brings
   * its tags back; they are only purged by `deleteForever`.
   */
  async function setTrashState(id: string, value: boolean): Promise<void> {
    const patch: Partial<LocalBookmark> = { is_trash: value };
    if (value) patch.is_archived = false;

    await applyBookmarkPatch(id, patch);
    await tagStore.refreshUsage();
  }

  /**
   * Permanently deletes a bookmark and its tag assignments.
   *
   * DATA-06: the local removal and every outbox entry it implies are committed
   * in one Dexie transaction. Staging the deletes afterwards meant an interrupt
   * between the two — a closed tab, a quota error — left the remote copy of a
   * locally vanished bookmark, and the next delta pull resurrected it.
   */
  async function deleteForever(id: string): Promise<void> {
    isMutating.value = true;

    try {
      const pivots = await db.bookmark_tags.where('bookmark_id').equals(id).toArray();

      await db.transaction(
        'rw',
        [db.bookmarks, db.bookmark_tags, db.sync_queue],
        async () => {
          await db.bookmark_tags.where('bookmark_id').equals(id).delete();
          await db.bookmarks.delete(id);

          for (const pivot of pivots) {
            await stageOutboxMutation(
              'bookmark_tags',
              `${pivot.bookmark_id}:${pivot.tag_id}`,
              'DELETE',
              {}
            );
          }
          await stageOutboxMutation('bookmarks', id, 'DELETE', {});
        }
      );

      // One flush for the whole removal, after the transaction has committed.
      flushOutboxIfOnline();

      bookmarks.value = bookmarks.value.filter((bookmark) => bookmark.id !== id);
      selectedIds.value.delete(id);
      if (inspectingBookmarkId.value === id) {
        inspectingBookmarkId.value = null;
      }

      await tagStore.refreshUsage();
    } finally {
      isMutating.value = false;
    }
  }

  /** Replaces the tag set of one bookmark, diffing the pivots. */
  async function setBookmarkTags(id: string, tagIds: string[]): Promise<void> {
    isMutating.value = true;

    try {
      const userId = await sync.resolveActiveUserId();
      const current = await db.bookmark_tags.where('bookmark_id').equals(id).toArray();
      const currentIds = new Set(current.map((pivot) => pivot.tag_id));
      const nextIds = new Set(tagIds);

      for (const tagId of nextIds) {
        if (!currentIds.has(tagId)) {
          await addPivot(id, tagId, userId);
        }
      }

      for (const tagId of currentIds) {
        if (!nextIds.has(tagId)) {
          await removePivot(id, tagId);
        }
      }

      // One flush for the whole diff instead of one per added/removed pivot.
      flushOutboxIfOnline();

      await loadBookmarks();
      await tagStore.refreshUsage();
    } finally {
      isMutating.value = false;
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Selection engine                                                        */
  /* ---------------------------------------------------------------------- */

  function toggleSelection(id: string): void {
    if (selectedIds.value.has(id)) {
      selectedIds.value.delete(id);
    } else {
      selectedIds.value.add(id);
    }
  }

  function isSelected(id: string): boolean {
    return selectedIds.value.has(id);
  }

  /** Selects every bookmark currently visible in the stream. */
  function selectAllVisible(): void {
    visibleIds.value.forEach((id) => selectedIds.value.add(id));
  }

  /** Flips selection for every visible bookmark. */
  function invertSelection(): void {
    visibleIds.value.forEach((id) => {
      if (selectedIds.value.has(id)) {
        selectedIds.value.delete(id);
      } else {
        selectedIds.value.add(id);
      }
    });
  }

  function clearSelection(): void {
    selectedIds.value.clear();
  }

  /* ---------------------------------------------------------------------- */
  /* Batch engine                                                            */
  /* ---------------------------------------------------------------------- */

  /**
   * Runs a planned batch over the current selection.
   *
   * DATA-04 / PERF-01: the whole plan is committed in one Dexie transaction and
   * followed by exactly one outbox flush. The previous implementation walked the
   * selection one bookmark at a time, opening a transaction *and* a network flush
   * per row: a 300-item batch produced 300 round trips, and any other reader of
   * the replica could observe it half-applied.
   *
   * `buildPlan` is called with the frozen selection, so a plan is derived before
   * any write happens and the transaction body stays purely mechanical.
   */
  async function runBulk(
    buildPlan: (targets: string[]) => BatchOperation[],
    successMessage: (count: number) => string
  ): Promise<void> {
    // CODE-03: a bulk action may only touch what the user can currently see.
    // `setScope` / `setSearchQuery` already drop the selection, but the batch
    // engine is the last line of defence: acting on an id that the stream no
    // longer renders would change rows the user never had a chance to review.
    const visibleSet = new Set(visibleIds.value);
    const targets = [...selectedIds.value].filter((id) => visibleSet.has(id));
    if (targets.length === 0) return;

    isMutating.value = true;

    try {
      const plan = buildPlan(targets);
      const now = new Date().toISOString();

      const failed = await db.transaction(
        'rw',
        [db.bookmarks, db.bookmark_tags, db.sync_queue],
        async () => {
          let missing = 0;

          for (const operation of plan) {
            // Every operation targets an existing bookmark; one that vanished
            // between planning and committing counts as a failure.
            const bookmark = await db.bookmarks.get(operation.id);
            if (bookmark === undefined) {
              missing += 1;
              continue;
            }

            if (operation.kind === 'bookmark-add-tag') {
              const existingPivot = await db.bookmark_tags.get([operation.id, operation.tagId]);
              // Already assigned: a no-op, not a failure.
              if (existingPivot) continue;

              const pivot: LocalBookmarkTagPivot = {
                bookmark_id: operation.id,
                tag_id: operation.tagId,
                user_id: operation.userId,
                created_at: now,
                sync_status: 'pending_insert',
                last_synced_at: null
              };

              await db.bookmark_tags.add(pivot);
              await stageOutboxMutation(
                'bookmark_tags',
                `${operation.id}:${operation.tagId}`,
                'INSERT',
                { ...pivot }
              );
              continue;
            }

            const changes = {
              ...operation.patch,
              updated_at: now,
              sync_status: 'pending_update' as const
            };

            await db.bookmarks.update(operation.id, changes);
            await stageOutboxMutation('bookmarks', operation.id, 'UPDATE', {
              ...operation.patch,
              updated_at: now
            });
          }

          return missing;
        }
      );

      // A single flush covers the entire batch, after the commit.
      flushOutboxIfOnline();

      if (failed > 0) {
        toastError(
          `${failed} of ${targets.length} bookmarks could not be updated`,
          'The remaining changes were applied.'
        );
      } else {
        toastSuccess(successMessage(targets.length));
      }

      clearSelection();
      await loadBookmarks();
      await tagStore.refreshUsage();
    } finally {
      isMutating.value = false;
    }
  }

  async function bulkFavorite(): Promise<void> {
    await runBulk(
      (targets) =>
        targets.map<BatchOperation>((id) => ({
          kind: 'bookmark-patch',
          id,
          patch: { is_favorite: true }
        })),
      (count) => `${count} bookmark${count === 1 ? '' : 's'} added to favorites`
    );
  }

  async function bulkArchive(): Promise<void> {
    await runBulk(
      (targets) =>
        targets.map<BatchOperation>((id) => ({
          kind: 'bookmark-patch',
          id,
          // Archiving implies leaving the trash, as in setArchiveState().
          patch: { is_archived: true, is_trash: false }
        })),
      (count) => `${count} bookmark${count === 1 ? '' : 's'} archived`
    );
  }

  async function bulkTrash(): Promise<void> {
    await runBulk(
      (targets) =>
        targets.map<BatchOperation>((id) => ({
          kind: 'bookmark-patch',
          id,
          // Trashing implies leaving the archive, as in setTrashState().
          patch: { is_trash: true, is_archived: false }
        })),
      (count) => `${count} bookmark${count === 1 ? '' : 's'} moved to trash`
    );
  }

  async function bulkRestore(): Promise<void> {
    await runBulk(
      (targets) =>
        targets.map<BatchOperation>((id) => ({
          kind: 'bookmark-patch',
          id,
          patch: { is_trash: false }
        })),
      (count) => `${count} bookmark${count === 1 ? '' : 's'} restored`
    );
  }

  async function bulkMoveToCollection(collectionId: string | null): Promise<void> {
    await runBulk(
      (targets) =>
        targets.map<BatchOperation>((id) => ({
          kind: 'bookmark-patch',
          id,
          patch: { collection_id: collectionId }
        })),
      (count) => `${count} bookmark${count === 1 ? '' : 's'} moved`
    );
  }

  /** Adds tags to every selected bookmark without removing existing ones. */
  async function bulkAddTags(tagIds: string[]): Promise<void> {
    if (tagIds.length === 0) return;
    if (selectedIds.value.size === 0) return;

    const uniqueTagIds = [...new Set(tagIds)];
    const userId = await sync.resolveActiveUserId();

    await runBulk(
      (targets) =>
        targets.flatMap((id) =>
          uniqueTagIds.map<BatchOperation>((tagId) => ({
            kind: 'bookmark-add-tag',
            id,
            tagId,
            userId
          }))
        ),
      (count) =>
        `${uniqueTagIds.length} tag${uniqueTagIds.length === 1 ? '' : 's'} added to ${count} bookmark${count === 1 ? '' : 's'}`
    );
  }

  /* ---------------------------------------------------------------------- */
  /* Collections                                                             */
  /* ---------------------------------------------------------------------- */

  /** Creates a collection locally and queues the remote insert. */
  async function createCollection(name: string, parentId: string | null = null): Promise<LocalCollection> {
    const trimmed = name.trim();

    if (trimmed.length === 0) {
      throw new Error('A collection name cannot be empty.');
    }
    if (trimmed.length > 60) {
      throw new Error('Collection names are limited to 60 characters.');
    }
    if (collections.value.some((collection) => collection.name.toLowerCase() === trimmed.toLowerCase())) {
      throw new Error(`A collection named “${trimmed}” already exists.`);
    }

    isMutating.value = true;

    try {
      const userId = await sync.resolveActiveUserId();
      const now = new Date().toISOString();

      const collection: LocalCollection = {
        id: createUuid(),
        user_id: userId,
        name: trimmed,
        icon: 'folder',
        color: COLLECTION_COLOR_PALETTE[0],
        parent_id: parentId,
        is_system: false,
        created_at: now,
        updated_at: now,
        sync_status: 'pending_insert',
        last_synced_at: null
      };

      await db.collections.add(collection);
      await sync.stageMutation('collections', collection.id, 'INSERT', { ...collection });
      collections.value = [...collections.value, collection];

      return collection;
    } finally {
      isMutating.value = false;
    }
  }

  /** Applies a collection change locally and queues the remote update. */
  async function applyCollectionPatch(
    id: string,
    patch: Partial<Pick<LocalCollection, 'name' | 'color' | 'icon' | 'parent_id'>>
  ): Promise<void> {
    const now = new Date().toISOString();
    const payload = { ...patch, updated_at: now };

    await db.collections.update(id, { ...payload, sync_status: 'pending_update' });
    await sync.stageMutation('collections', id, 'UPDATE', payload);

    collections.value = collections.value.map((collection) =>
      collection.id === id ? { ...collection, ...payload, sync_status: 'pending_update' as const } : collection
    );
    await loadBookmarks();
  }

  async function renameCollection(id: string, name: string): Promise<void> {
    const trimmed = name.trim();
    if (trimmed.length === 0) throw new Error('A collection name cannot be empty.');

    const duplicate = collections.value.some(
      (collection) => collection.id !== id && collection.name.toLowerCase() === trimmed.toLowerCase()
    );
    if (duplicate) throw new Error(`A collection named “${trimmed}” already exists.`);

    await applyCollectionPatch(id, { name: trimmed });
  }

  async function updateCollectionAppearance(
    id: string,
    changes: { color?: string; icon?: string }
  ): Promise<void> {
    await applyCollectionPatch(id, changes);
  }

  /**
   * Deletes a collection: its bookmarks become unsorted, its sub-collections are
   * re-parented to the root, and the removal is queued for the server.
   *
   * PERF-02 / DATA-06: the whole cascade is planned first and committed as one
   * Dexie transaction with one outbox flush. Routing each row through
   * `applyBookmarkPatch` / `applyCollectionPatch` previously opened a
   * transaction *and* a network flush per affected row, and reloaded the stream
   * once per row; an interrupt midway left a child collection pointing at a
   * parent that no longer existed.
   */
  async function deleteCollection(id: string): Promise<void> {
    isMutating.value = true;

    try {
      const affected = bookmarks.value.filter((bookmark) => bookmark.collection_id === id);
      const children = collections.value.filter((collection) => collection.parent_id === id);
      const now = new Date().toISOString();

      await db.transaction(
        'rw',
        [db.bookmarks, db.collections, db.sync_queue],
        async () => {
          for (const bookmark of affected) {
            await db.bookmarks.update(bookmark.id, {
              collection_id: null,
              updated_at: now,
              sync_status: 'pending_update'
            });
            await stageOutboxMutation('bookmarks', bookmark.id, 'UPDATE', {
              collection_id: null,
              updated_at: now
            });
          }

          for (const child of children) {
            await db.collections.update(child.id, {
              parent_id: null,
              updated_at: now,
              sync_status: 'pending_update'
            });
            await stageOutboxMutation('collections', child.id, 'UPDATE', {
              parent_id: null,
              updated_at: now
            });
          }

          await db.collections.delete(id);
          await stageOutboxMutation('collections', id, 'DELETE', {});
        }
      );

      // One flush for the whole cascade, after the transaction has committed.
      flushOutboxIfOnline();

      collections.value = collections.value.filter((collection) => collection.id !== id);
      await loadBookmarks();
    } finally {
      isMutating.value = false;
    }
  }

  return {
    bookmarks,
    collections,
    selectedIds,
    activeScope,
    activeViewMode,
    activeSort,
    searchQuery,
    isInspecting: computed(() => inspectingBookmarkId.value !== null),
    inspectingBookmarkId,
    isLoading,
    isMutating,
    loadError,
    counts,
    filteredBookmarks,
    inspectingBookmark,
    visibleIds,
    hasActiveSearch,
    isSelectionActive,
    allVisibleSelected,
    loadAll,
    loadBookmarks,
    findById,
    findByUrl,
    setScope,
    setViewMode,
    setSort,
    setSearchQuery,
    openInspector,
    closeInspector,
    addBookmark,
    updateBookmark,
    updateBookmarkAndTags,
    setFavorite,
    toggleFavorite,
    setArchiveState,
    setTrashState,
    deleteForever,
    setBookmarkTags,
    toggleSelection,
    isSelected,
    selectAllVisible,
    invertSelection,
    clearSelection,
    bulkFavorite,
    bulkArchive,
    bulkTrash,
    bulkRestore,
    bulkMoveToCollection,
    bulkAddTags,
    createCollection,
    renameCollection,
    updateCollectionAppearance,
    deleteCollection
  };
});
