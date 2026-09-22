/**
 * Local-first persistence layer (IndexedDB via Dexie.js).
 *
 * The local database is the primary source of truth for the UI: every read
 * happens against Dexie so the interface stays fully interactive while offline.
 * Writes land here first and are queued in `sync_queue` by
 * `useSupabaseSync.stageMutation()` for later delivery to Supabase.
 */
import Dexie, { type Table } from 'dexie';
import type {
  LocalBookmark,
  LocalBookmarkTagPivot,
  LocalCollection,
  LocalTag,
  SyncMutationRecord,
  SyncStatus
} from '@/types/bookmark';

/** Database name; bump with the schema version when the shape changes. */
export const LOCAL_DB_NAME = 'RaindropCloneDB';

/** Snapshot of the browser storage budget, used by the quota warning UI. */
export interface StorageEstimate {
  /** Bytes currently used by this origin, or `null` when unavailable. */
  usage: number | null;
  /** Bytes granted to this origin, or `null` when unavailable. */
  quota: number | null;
  /** Usage expressed as a 0..1 ratio, or `null` when unavailable. */
  ratio: number | null;
  /** True when the origin exceeded ~90% of its quota. */
  isCritical: boolean;
}

/** Threshold at which the UI warns the user that local storage is nearly full. */
const STORAGE_CRITICAL_RATIO = 0.9;

export class BookmarkDatabase extends Dexie {
  bookmarks!: Table<LocalBookmark, string>;
  tags!: Table<LocalTag, string>;
  collections!: Table<LocalCollection, string>;
  bookmark_tags!: Table<LocalBookmarkTagPivot, [string, string]>;
  sync_queue!: Table<SyncMutationRecord, string>;

  constructor() {
    super(LOCAL_DB_NAME);

    this.version(1).stores({
      bookmarks:
        'id, user_id, collection_id, domain, is_favorite, is_archived, is_trash, sync_status, updated_at',
      tags: 'id, user_id, name, sync_status, updated_at',
      collections: 'id, user_id, parent_id, is_system, sync_status, updated_at',
      bookmark_tags: '[bookmark_id+tag_id], bookmark_id, tag_id, user_id, sync_status',
      sync_queue: 'id, table_name, record_id, action, created_at, attempts'
    });

    // v2 adds exponential-retry scheduling to the outbox. Only the changed table
    // is restated; the other stores keep their v1 schema.
    this.version(2).stores({
      sync_queue: 'id, table_name, record_id, action, created_at, attempts, next_attempt_at'
    });
  }
}

/** Singleton database handle shared by every composable and store. */
export const db = new BookmarkDatabase();

// A second tab requesting a schema upgrade must not be blocked by this one.
db.on('versionchange', () => {
  db.close();
});

/**
 * Deletes every local row and recreates the schema. Used on sign-out so one
 * account never observes another account's cached bookmarks.
 */
export async function resetLocalDatabase(): Promise<void> {
  await db.transaction(
    'rw',
    [db.bookmarks, db.tags, db.collections, db.bookmark_tags, db.sync_queue],
    async () => {
      await Promise.all([
        db.bookmarks.clear(),
        db.tags.clear(),
        db.collections.clear(),
        db.bookmark_tags.clear(),
        db.sync_queue.clear()
      ]);
    }
  );
}

/**
 * Reads the origin storage budget. Browsers without the Storage API (or with a
 * blocked quota manager) resolve to `null` fields instead of throwing.
 */
export async function estimateLocalStorage(): Promise<StorageEstimate> {
  const empty: StorageEstimate = { usage: null, quota: null, ratio: null, isCritical: false };

  if (typeof navigator === 'undefined' || !navigator.storage?.estimate) {
    return empty;
  }

  try {
    const { usage, quota } = await navigator.storage.estimate();
    if (typeof usage !== 'number' || typeof quota !== 'number' || quota <= 0) {
      return empty;
    }
    const ratio = usage / quota;
    return { usage, quota, ratio, isCritical: ratio >= STORAGE_CRITICAL_RATIO };
  } catch {
    return empty;
  }
}

/**
 * Counts rows by replication state, optionally scoped to one table. Powers the
 * outbox badge without loading whole tables into memory.
 */
export async function countBySyncStatus(
  status: SyncStatus,
  table: 'bookmarks' | 'tags' | 'collections' | 'bookmark_tags'
): Promise<number> {
  return db[table].where('sync_status').equals(status).count();
}
