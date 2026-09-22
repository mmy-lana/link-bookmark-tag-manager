/**
 * Tag store — local-first CRUD for tags plus usage counters.
 *
 * Tags are written to Dexie immediately and queued in the outbox, so creating a
 * tag works offline. Usage counters are derived from the pivot table and the live
 * bookmark set, which lets the sidebar render "tag (12)" without a remote
 * aggregate query.
 */
import { computed, ref, type ComputedRef, type Ref } from 'vue';
import { defineStore } from 'pinia';
import { db } from '@/composables/useDexieStore';
import { useSupabaseSync } from '@/composables/useSupabaseSync';
import { createUuid } from '@/utils/id';
import type {
  LocalTag,
  SyncAction,
  SyncMutationRecord,
  SyncStatus,
  SyncTableName
} from '@/types/bookmark';

/**
 * Palette used for automatically colored tags. Colors are chosen by hashing the
 * tag name so the same tag always receives the same color across devices.
 */
export const TAG_COLOR_PALETTE = [
  '#3b82f6',
  '#8b5cf6',
  '#ec4899',
  '#ef4444',
  '#f59e0b',
  '#10b981',
  '#14b8a6',
  '#6366f1',
  '#0ea5e9',
  '#84cc16'
] as const;

/** Fallback color for tags without an assigned color. */
export const DEFAULT_TAG_COLOR = '#71717a';

/** Maximum tag name length enforced locally and by the Postgres check constraint. */
export const MAX_TAG_NAME_LENGTH = 40;

/** Picks a deterministic palette color for a tag name. */
export function pickTagColor(name: string): string {
  const normalized = name.trim().toLowerCase();
  let hash = 0;
  for (let index = 0; index < normalized.length; index += 1) {
    hash = (hash * 31 + normalized.charCodeAt(index)) % 100_000;
  }
  return TAG_COLOR_PALETTE[hash % TAG_COLOR_PALETTE.length] ?? DEFAULT_TAG_COLOR;
}

/** Thrown when a tag name cannot be used. */
export class InvalidTagNameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidTagNameError';
  }
}

export interface TagStoreState {
  tags: Ref<LocalTag[]>;
  usage: Ref<Record<string, number>>;
  isLoading: Ref<boolean>;
  isMutating: Ref<boolean>;
  loadError: Ref<string | null>;
  sortedTags: ComputedRef<LocalTag[]>;
  tagsWithUsage: ComputedRef<{ tag: LocalTag; count: number }[]>;
  tagCount: ComputedRef<number>;
  loadTags: () => Promise<void>;
  refreshUsage: () => Promise<void>;
  findByName: (name: string) => LocalTag | undefined;
  createTag: (name: string, color?: string) => Promise<LocalTag>;
  renameTag: (id: string, name: string) => Promise<void>;
  setTagColor: (id: string, color: string) => Promise<void>;
  deleteTag: (id: string) => Promise<void>;
}

export const useTagStore = defineStore('tags', (): TagStoreState => {
  const sync = useSupabaseSync();

  const tags = ref<LocalTag[]>([]);
  const usage = ref<Record<string, number>>({});
  const isLoading = ref<boolean>(false);
  const isMutating = ref<boolean>(false);
  const loadError = ref<string | null>(null);

  const sortedTags = computed<LocalTag[]>(() =>
    [...tags.value].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
  );

  /** Tags paired with their bookmark counts, alphabetically ordered. */
  const tagsWithUsage = computed<{ tag: LocalTag; count: number }[]>(() =>
    sortedTags.value.map((tag) => ({ tag, count: usage.value[tag.id] ?? 0 }))
  );

  const tagCount = computed<number>(() => tags.value.length);

  /** Reads every tag from IndexedDB. */
  async function loadTags(): Promise<void> {
    isLoading.value = true;
    loadError.value = null;

    try {
      tags.value = await db.tags.toArray();
    } catch (error: unknown) {
      loadError.value = error instanceof Error ? error.message : 'Unable to read local tags.';
    } finally {
      isLoading.value = false;
    }
  }

  /**
   * Recomputes per-tag bookmark counts. Trashed bookmarks are excluded so the
   * sidebar counter matches what the stream shows.
   */
  async function refreshUsage(): Promise<void> {
    try {
      const [pivots, bookmarks] = await Promise.all([
        db.bookmark_tags.toArray(),
        db.bookmarks.toArray()
      ]);

      const liveBookmarkIds = new Set(
        bookmarks.filter((bookmark) => !bookmark.is_trash).map((bookmark) => bookmark.id)
      );

      const counts: Record<string, number> = {};
      for (const pivot of pivots) {
        if (!liveBookmarkIds.has(pivot.bookmark_id)) continue;
        counts[pivot.tag_id] = (counts[pivot.tag_id] ?? 0) + 1;
      }

      usage.value = counts;
    } catch {
      // Counters are decorative: a failure must not break tag management.
      usage.value = {};
    }
  }

  /** Case-insensitive lookup against the in-memory tag list. */
  function findByName(name: string): LocalTag | undefined {
    const normalized = name.trim().toLowerCase();
    return tags.value.find((tag) => tag.name.toLowerCase() === normalized);
  }

  /** Validates and normalizes a user-supplied tag name. */
  function normalizeName(name: string): string {
    const trimmed = name
      .trim()
      .replace(/^#+/, '')
      .replace(/\s+/g, ' ');

    if (trimmed.length === 0) {
      throw new InvalidTagNameError('A tag name cannot be empty.');
    }
    if (trimmed.length > MAX_TAG_NAME_LENGTH) {
      throw new InvalidTagNameError(`Tag names are limited to ${MAX_TAG_NAME_LENGTH} characters.`);
    }

    return trimmed;
  }

  /**
   * Returns the existing tag with this name or creates it locally and queues the
   * remote insert. Safe to call offline and safe to call repeatedly.
   */
  async function createTag(name: string, color?: string): Promise<LocalTag> {
    const normalized = normalizeName(name);

    const existing = findByName(normalized);
    if (existing) return existing;

    isMutating.value = true;

    try {
      const userId = await sync.resolveActiveUserId();
      const now = new Date().toISOString();

      const tag: LocalTag = {
        id: createUuid(),
        user_id: userId,
        name: normalized,
        color: color ?? pickTagColor(normalized),
        created_at: now,
        updated_at: now,
        sync_status: 'pending_insert',
        last_synced_at: null
      };

      await db.tags.add(tag);
      await sync.stageMutation('tags', tag.id, 'INSERT', { ...tag });
      tags.value = [...tags.value, tag];

      return tag;
    } finally {
      isMutating.value = false;
    }
  }

  /** Writes a tag change locally and queues the remote update. */
  async function updateLocalTag(
    id: string,
    changes: Partial<Pick<LocalTag, 'name' | 'color'>>,
    syncStatus: SyncStatus
  ): Promise<void> {
    const now = new Date().toISOString();
    const payload = { ...changes, updated_at: now };

    await db.tags.update(id, { ...payload, sync_status: syncStatus });
    await sync.stageMutation('tags', id, 'UPDATE', payload);

    tags.value = tags.value.map((tag) =>
      tag.id === id ? { ...tag, ...payload, sync_status: syncStatus } : tag
    );
  }

  /** Renames a tag, rejecting duplicates that differ only by case. */
  async function renameTag(id: string, name: string): Promise<void> {
    const normalized = normalizeName(name);
    const duplicate = tags.value.find(
      (tag) => tag.id !== id && tag.name.toLowerCase() === normalized.toLowerCase()
    );

    if (duplicate) {
      throw new InvalidTagNameError(`A tag named “${normalized}” already exists.`);
    }

    isMutating.value = true;
    try {
      await updateLocalTag(id, { name: normalized }, 'pending_update');
    } finally {
      isMutating.value = false;
    }
  }

  /** Recolors a tag. */
  async function setTagColor(id: string, color: string): Promise<void> {
    isMutating.value = true;
    try {
      await updateLocalTag(id, { color }, 'pending_update');
    } finally {
      isMutating.value = false;
    }
  }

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
   * Deletes a tag and every association with it. Pivot rows are removed locally
   * and each removal is queued so the remote cascade matches.
   *
   * DATA-06: the local removals and the outbox entries that mirror them are one
   * Dexie transaction with a single flush afterwards. Staging the deletes after
   * the local transaction committed meant an interrupt in between left remote
   * rows behind, so the next delta pull re-created the tag the user had removed.
   */
  async function deleteTag(id: string): Promise<void> {
    isMutating.value = true;

    try {
      const pivots = await db.bookmark_tags.where('tag_id').equals(id).toArray();

      await db.transaction(
        'rw',
        [db.tags, db.bookmark_tags, db.sync_queue],
        async () => {
          await db.bookmark_tags.where('tag_id').equals(id).delete();
          await db.tags.delete(id);

          for (const pivot of pivots) {
            await stageOutboxMutation(
              'bookmark_tags',
              `${pivot.bookmark_id}:${pivot.tag_id}`,
              'DELETE',
              {}
            );
          }

          await stageOutboxMutation('tags', id, 'DELETE', {});
        }
      );

      // One flush for the whole cascade, after the transaction has committed.
      flushOutboxIfOnline();

      tags.value = tags.value.filter((tag) => tag.id !== id);
      const remaining = { ...usage.value };
      delete remaining[id];
      usage.value = remaining;
    } finally {
      isMutating.value = false;
    }
  }

  return {
    tags,
    usage,
    isLoading,
    isMutating,
    loadError,
    sortedTags,
    tagsWithUsage,
    tagCount,
    loadTags,
    refreshUsage,
    findByName,
    createTag,
    renameTag,
    setTagColor,
    deleteTag
  };
});
