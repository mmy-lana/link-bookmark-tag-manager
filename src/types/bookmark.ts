/**
 * Domain contracts for the Link Bookmark & Tag Manager.
 *
 * These types are the single source of truth shared by:
 *  - the Supabase PostgreSQL schema (`supabase/migrations/0001_init.sql`),
 *  - the local Dexie (IndexedDB) replica,
 *  - the Pinia stores and the presentation layer.
 *
 * Remote rows mirror the Postgres columns exactly. Local rows extend the remote
 * shape with client-only synchronization metadata (`sync_status`,
 * `last_synced_at`) so the outbox engine can reconcile both sides.
 */

/** Local replication state of a single record. */
export type SyncStatus = 'synced' | 'pending_insert' | 'pending_update' | 'pending_delete';

/** Layout mode of the bookmark stream. */
export type ViewMode = 'grid' | 'list' | 'headline';

/** Ordering strategies offered by the stream toolbar. */
export type SortOption = 'created_desc' | 'created_asc' | 'title_asc' | 'domain_asc';

/** Tables participating in two-way synchronization. */
export type SyncTableName = 'bookmarks' | 'tags' | 'collections' | 'bookmark_tags';

/** Outbox action verbs, matching the Postgres `sync_action_enum`. */
export type SyncAction = 'INSERT' | 'UPDATE' | 'DELETE';

/** Columns present on every synchronized row. */
export interface BaseEntity {
  /** UUID primary key (generated client-side for offline-first writes). */
  id: string;
  /** Owner of the row; enforced remotely through Row Level Security. */
  user_id: string;
  /** ISO-8601 creation timestamp. */
  created_at: string;
  /** ISO-8601 last modification timestamp (maintained by a Postgres trigger). */
  updated_at: string;
}

/** A user-owned folder that groups bookmarks; may nest through `parent_id`. */
export interface Collection extends BaseEntity {
  name: string;
  /** Lucide icon name rendered in the sidebar. */
  icon: string;
  /** Hex color token used for the folder accent. */
  color: string;
  /** Parent collection for nesting; `null` for a root folder. */
  parent_id: string | null;
  /** System folders (Unsorted, Starred, Trash) cannot be renamed or deleted. */
  is_system: boolean;
}

/** A case-insensitively unique label attached to bookmarks. */
export interface Tag extends BaseEntity {
  name: string;
  /** Hex color token used for the tag dot. */
  color: string;
}

/** A saved link with scraped metadata, ownership and lifecycle flags. */
export interface Bookmark extends BaseEntity {
  collection_id: string | null;
  url: string;
  title: string;
  description: string;
  note: string;
  cover_image_url: string | null;
  favicon_url: string | null;
  /** Normalized hostname without the `www.` prefix. */
  domain: string;
  is_favorite: boolean;
  is_archived: boolean;
  is_trash: boolean;
}

/** Many-to-many junction row between bookmarks and tags. */
export interface BookmarkTagPivot {
  bookmark_id: string;
  tag_id: string;
  user_id: string;
  created_at: string;
}

/** IndexedDB `bookmarks` row: remote shape plus replication metadata. */
export interface LocalBookmark extends Bookmark {
  sync_status: SyncStatus;
  last_synced_at: string | null;
}

/** IndexedDB `tags` row: remote shape plus replication metadata. */
export interface LocalTag extends Tag {
  sync_status: SyncStatus;
  last_synced_at: string | null;
}

/** IndexedDB `collections` row: remote shape plus replication metadata. */
export interface LocalCollection extends Collection {
  sync_status: SyncStatus;
  last_synced_at: string | null;
}

/** IndexedDB `bookmark_tags` row: remote shape plus replication metadata. */
export interface LocalBookmarkTagPivot extends BookmarkTagPivot {
  sync_status: SyncStatus;
  last_synced_at: string | null;
}

/** A bookmark joined with its tags and owning collection, ready for rendering. */
export interface BookmarkWithDetails extends LocalBookmark {
  tags: LocalTag[];
  collection: LocalCollection | null;
}

/** A queued offline mutation awaiting delivery to Supabase. */
export interface SyncMutationRecord {
  /** UUID primary key of the outbox entry. */
  id: string;
  table_name: SyncTableName;
  /**
   * Primary key of the affected row. Composite tables use the
   * `bookmark_id:tag_id` form.
   */
  record_id: string;
  action: SyncAction;
  /** Column payload sent to Supabase (`INSERT` / `UPDATE`). */
  payload: Record<string, unknown>;
  created_at: string;
  attempts: number;
  last_error?: string;
  /**
   * ISO-8601 timestamp before which the entry must not be retried. Set by the
   * exponential backoff after a failed delivery attempt.
   */
  next_attempt_at?: string;
}

/** Aggregate outbox counters surfaced by `useSyncStore`. */
export interface SyncQueueStats {
  /** Mutations still waiting for delivery (below the retry ceiling). */
  pendingCount: number;
  /** Mutations that exhausted the retry ceiling and need a manual retry. */
  failedCount: number;
  /** ISO-8601 timestamp of the oldest queued mutation, if any. */
  oldestPendingAt: string | null;
  /** ISO-8601 timestamp of the next scheduled retry, if any. */
  nextRetryAt: string | null;
  /** ISO-8601 timestamp of the last successful delta pull, if any. */
  lastSyncedAt: string | null;
}

/** Result of tokenizing a search input into operators and free terms. */
export interface ParsedSearchQuery {
  /** The untouched user input. */
  raw: string;
  /** Free-text terms; every term must match the haystack. */
  terms: string[];
  /** Lower-cased tag names from `#tag` tokens. */
  tags: string[];
  /** Domain fragment from a `site:domain.tld` token. */
  domain?: string;
  /** Set by `is:favorite`. */
  isFavorite?: boolean;
  /** Set by `is:archived`. */
  isArchived?: boolean;
  /** Set by `is:trash`. */
  isTrash?: boolean;
  /** Collection scope applied by the sidebar navigation. */
  collectionId?: string;
}

/** Input contract for creating a bookmark from the add modal. */
export interface NewBookmarkInput {
  url: string;
  title: string;
  description: string;
  domain: string;
  favicon_url: string | null;
  cover_image_url: string | null;
  collection_id: string | null;
  tag_ids: string[];
}

/** Mutable bookmark columns exposed by the inspection drawer. */
export type BookmarkMetadataPatch = Partial<
  Pick<LocalBookmark, 'title' | 'description' | 'note' | 'collection_id'>
>;
