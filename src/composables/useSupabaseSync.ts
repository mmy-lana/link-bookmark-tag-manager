/**
 * Offline-first two-way synchronization engine.
 *
 * Pattern: **local-first outbox with last-write-wins reconciliation**.
 *
 *  1. Every mutation is written to Dexie immediately and marked
 *     `pending_insert` / `pending_update` / `pending_delete`.
 *  2. A mutation record is appended to the `sync_queue` table (the outbox).
 *  3. When the browser reports connectivity, the outbox is flushed in
 *     chronological order against Supabase, with per-entry retry accounting.
 *  4. A delta pull then fetches remote rows changed since the last successful
 *     pull and merges them locally; the newer `updated_at` wins.
 *
 * All network work is serialized through a promise mutex so concurrent triggers
 * (reconnect event, interval tick, explicit user action) can never double-send.
 */
import { ref, type Ref } from 'vue';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { db } from './useDexieStore';
import { createUuid } from '@/utils/id';
import type {
  Bookmark,
  BookmarkTagPivot,
  Collection,
  SyncAction,
  SyncMutationRecord,
  SyncQueueStats,
  SyncStatus,
  SyncTableName,
  Tag
} from '@/types/bookmark';

/* -------------------------------------------------------------------------- */
/* Configuration                                                              */
/* -------------------------------------------------------------------------- */

/** Self-hosted Supabase Docker default; override through `VITE_SUPABASE_URL`. */
export const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL ?? '').trim() || 'http://localhost:54321';

/** Anonymous key; required for any network call to succeed. */
export const SUPABASE_ANON_KEY = (import.meta.env.VITE_SUPABASE_ANON_KEY ?? '').trim();

/**
 * `createClient` rejects an empty key, so an unconfigured build gets a
 * syntactically valid placeholder. `isSupabaseConfigured` gates every network
 * call, which keeps the app fully functional offline-only instead of throwing
 * at module evaluation time.
 */
const PLACEHOLDER_ANON_KEY = 'unconfigured-anon-key';

/** True when both environment variables are present. */
export const isSupabaseConfigured = SUPABASE_ANON_KEY.length > 0;

/** Owner id used for writes made while unauthenticated (offline guest mode). */
export const OFFLINE_ANONYMOUS_USER_ID = 'offline-anonymous-user';

/** Maximum delivery attempts before an outbox entry is parked for manual retry. */
export const MAX_RETRY_ATTEMPTS = 5;

/** First retry delay; doubled on every subsequent failed attempt. */
const RETRY_BASE_DELAY_MS = 2_000;

/** Upper bound for the exponential backoff window. */
const RETRY_MAX_DELAY_MS = 5 * 60_000;

/** Background flush cadence while mutations are pending. */
const AUTO_FLUSH_INTERVAL_MS = 30_000;

/** Rows requested per delta-pull round trip (DATA-02). */
export const PAGE_SIZE = 500;

/**
 * Upper bound on pages fetched per table per pull (500 x 100 = 50,000 rows).
 * Guards against an endless loop if a backend keeps returning full pages.
 */
const MAX_DELTA_PAGES = 100;

/** `localStorage` key holding the watermark of the last successful delta pull. */
const LAST_SYNC_STORAGE_KEY = 'app_last_sync_timestamp';

/** Lower bound used before the first successful pull. */
const EPOCH_TIMESTAMP = '1970-01-01T00:00:00.000Z';

/** Columns that exist only in IndexedDB and must never be sent to Postgres. */
const LOCAL_ONLY_COLUMNS = ['sync_status', 'last_synced_at'] as const;

/** Supabase client shared by the auth view, the stores and this engine. */
export const supabase: SupabaseClient = createClient(
  SUPABASE_URL,
  isSupabaseConfigured ? SUPABASE_ANON_KEY : PLACEHOLDER_ANON_KEY,
  {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      storageKey: 'link-bookmark-auth'
    }
  }
);

/* -------------------------------------------------------------------------- */
/* Module-level reactive state (single instance per tab)                      */
/* -------------------------------------------------------------------------- */

function readLastSyncTimestamp(): string | null {
  try {
    return window.localStorage.getItem(LAST_SYNC_STORAGE_KEY);
  } catch {
    // Private browsing or a blocked storage partition.
    return null;
  }
}

function writeLastSyncTimestamp(value: string): void {
  try {
    window.localStorage.setItem(LAST_SYNC_STORAGE_KEY, value);
  } catch {
    // Non-fatal: the next session simply performs a wider delta pull.
  }
}

const isOnline = ref<boolean>(typeof navigator === 'undefined' ? true : navigator.onLine);
const isSyncing = ref<boolean>(false);
const syncError = ref<string | null>(null);
const lastSyncedAt = ref<string | null>(readLastSyncTimestamp());

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

/** Generic description shown when a remote failure would expose schema internals. */
const REMOTE_REJECTED_MESSAGE = 'The server rejected the request. Try again in a moment.';

/**
 * Signatures of a raw PostgreSQL / PostgREST driver error.
 *
 * A driver message quotes schema objects — relation, column, constraint and RLS
 * policy names — and sometimes echoes the offending statement. Rendering those
 * in the UI, or storing them as the outbox `last_error`, fingerprints the
 * backend for anyone who can trigger an error on demand, so any match is
 * replaced by a generic description (CODE-01).
 */
const REMOTE_FINGERPRINT_PATTERNS: readonly RegExp[] = [
  /\brelation\b/i,
  /\bcolumn\b/i,
  /\bconstraint\b/i,
  /\bpolicy\b/i,
  /\brow-level security\b/i,
  /\bpermission denied for\b/i,
  /\bduplicate key value\b/i,
  /\bviolates\b/i,
  /\bdoes not exist\b/i,
  /\bsqlstate\b/i,
  /\bpg_catalog\b/i,
  /\bpostgrest\b/i,
  /\bpublic\.[a-z_]/i,
  /\bselect\b[\s\S]*\bfrom\b/i,
  /\bstack trace\b/i
];

/** Driver dumps longer than this carry more detail than a user can act on. */
const REMOTE_ERROR_MAX_LENGTH = 240;

/**
 * Normalizes a failure that came back from the database into a string that is
 * safe to render and to store in the outbox (CODE-01).
 *
 * Messages quoting schema internals, echoing SQL, or exceeding a sane length
 * are replaced by `fallback`. Diagnostics produced by this module itself (for
 * example a malformed composite key) never reach this function: only messages
 * that originated on the server do.
 */
export function sanitizeRemoteError(
  message: string,
  fallback: string = REMOTE_REJECTED_MESSAGE
): string {
  const trimmed = message.trim();

  if (trimmed.length === 0) return fallback;
  if (trimmed.length > REMOTE_ERROR_MAX_LENGTH) return fallback;

  const leaksInternals = REMOTE_FINGERPRINT_PATTERNS.some((pattern) => pattern.test(trimmed));
  return leaksInternals ? fallback : trimmed;
}

/** Normalizes anything thrown by the Supabase client into a display string. */
function toErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error) return sanitizeRemoteError(error.message, fallback);
  if (typeof error === 'string' && error.length > 0) return sanitizeRemoteError(error, fallback);
  return fallback;
}

/** Splits the `bookmark_id:tag_id` composite key used by junction mutations. */
function splitCompositeKey(recordId: string): { bookmarkId: string; tagId: string } | null {
  const separatorIndex = recordId.indexOf(':');
  if (separatorIndex <= 0 || separatorIndex === recordId.length - 1) return null;
  return {
    bookmarkId: recordId.slice(0, separatorIndex),
    tagId: recordId.slice(separatorIndex + 1)
  };
}

/**
 * Removes IndexedDB-only columns before a payload is sent to Postgres.
 * Exported because it is the contract boundary between the local replica and the
 * remote schema, and is asserted directly by `pnpm run verify:stores`.
 */
export function prepareRemotePayload(payload: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if ((LOCAL_ONLY_COLUMNS as readonly string[]).includes(key)) continue;
    clean[key] = value;
  }
  return clean;
}

/** Marks a local row as successfully replicated. */
async function markRecordSynced(table: SyncTableName, recordId: string): Promise<void> {
  const patch = { sync_status: 'synced' as const, last_synced_at: new Date().toISOString() };

  switch (table) {
    case 'bookmarks':
      await db.bookmarks.update(recordId, patch);
      break;
    case 'tags':
      await db.tags.update(recordId, patch);
      break;
    case 'collections':
      await db.collections.update(recordId, patch);
      break;
    case 'bookmark_tags': {
      const key = splitCompositeKey(recordId);
      if (key) {
        await db.bookmark_tags.update([key.bookmarkId, key.tagId], patch);
      }
      break;
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Concurrency mutex                                                          */
/* -------------------------------------------------------------------------- */

let syncMutexPromise: Promise<void> = Promise.resolve();

/** Serializes sync operations; failures never poison the chain. */
function runWithMutex<T>(operation: () => Promise<T>): Promise<T> {
  const result = syncMutexPromise.then(() => operation());
  syncMutexPromise = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}

/* -------------------------------------------------------------------------- */
/* Outbox flush                                                               */
/* -------------------------------------------------------------------------- */

/** Sends one queued mutation to Supabase and reports the failure message. */
async function deliverMutation(item: SyncMutationRecord): Promise<string | null> {
  const payload = prepareRemotePayload(item.payload);

  if (item.action === 'DELETE') {
    if (item.table_name === 'bookmark_tags') {
      const key = splitCompositeKey(item.record_id);
      if (!key) return 'Malformed bookmark_tags composite key';
      const { error } = await supabase
        .from('bookmark_tags')
        .delete()
        .match({ bookmark_id: key.bookmarkId, tag_id: key.tagId });
      return error ? sanitizeRemoteError(error.message) : null;
    }

    const { error } = await supabase.from(item.table_name).delete().eq('id', item.record_id);
    return error ? sanitizeRemoteError(error.message) : null;
  }

  if (item.action === 'UPDATE') {
    if (item.table_name === 'bookmark_tags') {
      const key = splitCompositeKey(item.record_id);
      if (!key) return 'Malformed bookmark_tags composite key';
      const { error } = await supabase
        .from('bookmark_tags')
        .update(payload)
        .match({ bookmark_id: key.bookmarkId, tag_id: key.tagId });
      return error ? sanitizeRemoteError(error.message) : null;
    }

    const { error } = await supabase.from(item.table_name).update(payload).eq('id', item.record_id);
    return error ? sanitizeRemoteError(error.message) : null;
  }

  // INSERT: upsert keeps replays idempotent when a previous attempt actually
  // reached the server but the response was lost.
  const conflictTarget =
    item.table_name === 'bookmark_tags' ? { onConflict: 'bookmark_id,tag_id' } : undefined;
  const { error } = await supabase.from(item.table_name).upsert(payload, conflictTarget);
  return error ? sanitizeRemoteError(error.message) : null;
}

/** True when an entry's backoff window has elapsed and it may be retried. */
export function isReadyForRetry(item: SyncMutationRecord, now: number = Date.now()): boolean {
  if (!item.next_attempt_at) return true;
  return new Date(item.next_attempt_at).getTime() <= now;
}

/**
 * Exponential backoff with full jitter: `base * 2^attempts`, capped, then
 * randomized so a fleet of clients does not retry in lockstep.
 */
export function computeBackoffMs(attempts: number): number {
  const exponential = Math.min(RETRY_BASE_DELAY_MS * 2 ** attempts, RETRY_MAX_DELAY_MS);
  return Math.round(exponential / 2 + Math.random() * (exponential / 2));
}

/** Drains the outbox in chronological order. Never throws. */
async function processSyncQueueInternal(): Promise<void> {
  if (!navigator.onLine || isSyncing.value) return;

  if (!isSupabaseConfigured) {
    syncError.value =
      'Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to enable synchronization.';
    return;
  }

  isSyncing.value = true;

  try {
    const pendingMutations = await db.sync_queue.orderBy('created_at').toArray();
    let failuresThisRun = 0;

    for (const item of pendingMutations) {
      // Parked entries wait for an explicit retry; backing-off entries wait out
      // their window, while later entries are still eligible for delivery.
      if (item.attempts >= MAX_RETRY_ATTEMPTS) continue;
      if (!isReadyForRetry(item)) continue;
      if (!navigator.onLine) break;

      let failure: string | null = null;

      try {
        failure = await deliverMutation(item);
      } catch (error: unknown) {
        failure = toErrorMessage(error, 'Network request failed');
      }

      if (failure) {
        const attempts = item.attempts + 1;
        failuresThisRun += 1;
        await db.sync_queue.update(item.id, {
          attempts,
          last_error: failure,
          next_attempt_at: new Date(Date.now() + computeBackoffMs(attempts)).toISOString()
        });
        syncError.value = failure;
        continue;
      }

      await db.sync_queue.delete(item.id);
      if (item.action !== 'DELETE') {
        await markRecordSynced(item.table_name, item.record_id);
      }
    }

    // The error banner must mirror the outbox, not just this run: a flush that
    // only skips entries inside their backoff window keeps reporting the last
    // recorded failure, and clears the message once everything is delivered.
    if (failuresThisRun === 0) {
      const stillFailing = (await db.sync_queue.toArray()).find(
        (item) => typeof item.last_error === 'string' && item.last_error.length > 0
      );
      syncError.value = stillFailing?.last_error ?? null;
    }
  } catch (error: unknown) {
    syncError.value = toErrorMessage(error, 'Unknown synchronization failure');
  } finally {
    isSyncing.value = false;
  }
}

/** Earliest scheduled retry across the outbox, used by the status pill. */
async function readNextRetryAt(): Promise<string | null> {
  if (!db.sync_queue.schema.indexes.some((index) => index.name === 'next_attempt_at')) {
    return null;
  }

  const scheduled = await db.sync_queue.orderBy('next_attempt_at').first();
  return scheduled?.next_attempt_at ?? null;
}

/* -------------------------------------------------------------------------- */
/* Delta pull                                                                 */
/* -------------------------------------------------------------------------- */

/** Reads the replication metadata of a local row, if it exists. */
async function readLocalSyncMeta(
  table: 'bookmarks' | 'tags' | 'collections',
  id: string
): Promise<{ sync_status: SyncStatus; updated_at: string } | undefined> {
  switch (table) {
    case 'bookmarks':
      return db.bookmarks.get(id);
    case 'tags':
      return db.tags.get(id);
    case 'collections':
      return db.collections.get(id);
  }
}

/** Persists a merged remote row into its concrete Dexie table. */
async function putRemoteRow(
  table: 'bookmarks' | 'tags' | 'collections',
  remote: Bookmark | Tag | Collection,
  pulledAt: string
): Promise<void> {
  const syncMeta = { sync_status: 'synced' as const, last_synced_at: pulledAt };

  switch (table) {
    case 'bookmarks':
      await db.bookmarks.put({ ...(remote as Bookmark), ...syncMeta });
      break;
    case 'tags':
      await db.tags.put({ ...(remote as Tag), ...syncMeta });
      break;
    case 'collections':
      await db.collections.put({ ...(remote as Collection), ...syncMeta });
      break;
  }
}

/** Merges a remote row unless a newer or still-unsynced local edit exists. */
async function mergeRemoteRow(
  table: 'bookmarks' | 'tags' | 'collections',
  remote: Bookmark | Tag | Collection,
  pulledAt: string
): Promise<void> {
  const local = await readLocalSyncMeta(table, remote.id);

  const localIsDirty = local !== undefined && local.sync_status !== 'synced';
  const localIsNewer =
    local !== undefined &&
    new Date(local.updated_at).getTime() > new Date(remote.updated_at).getTime();

  // Last-write-wins: an unsynced local edit or a strictly newer local row wins.
  if (localIsDirty || localIsNewer) return;

  await putRemoteRow(table, remote, pulledAt);
}

/**
 * One page-set of a delta pull.
 *
 * `watermark` is the newest watermark value actually merged, or `null` when the
 * table contributed no rows to this delta.
 */
type DeltaPage<T> =
  | { ok: true; rows: T[]; watermark: string | null }
  | { ok: false; message: string };

/** Reads the watermark column of a remote row, when it holds a usable value. */
function readWatermark(row: unknown, column: string): string | null {
  const value = (row as Record<string, unknown> | null)?.[column];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * The narrowest of the per-table watermarks (DATA-05).
 *
 * Callers only invoke this with at least one watermark, so the fallback is only
 * reached defensively. An empty delta must never be turned into a watermark:
 * doing so would store the client clock as "everything up to here is synced".
 */
function earliestWatermark(values: readonly string[], fallback: string): string {
  if (values.length === 0) return fallback;

  let earliest = values[0] ?? fallback;

  for (const value of values) {
    // ISO-8601 UTC strings compare chronologically, so string order is time order.
    if (value < earliest) earliest = value;
  }

  return earliest;
}

/**
 * Reads every remote row of one table changed since `lastSync`, in `PAGE_SIZE`
 * chunks (DATA-02).
 *
 * A single unbounded `.gt()` select is capped by PostgREST's own row limit (1000
 * rows by default), so an account with more modified records than that limit
 * silently loses the rest of its delta and never converges. Paging with
 * `.range()` over a deterministic `.order()` on the watermark column makes the
 * pull total: without a stable order, consecutive windows could repeat or skip
 * rows, so the ordering is part of the correctness contract, not an
 * optimization. The loop stops only when a page shorter than `PAGE_SIZE` proves
 * the table is exhausted for this delta, or when the page guard is reached — in
 * which case the returned watermark lets the next pull resume where this one
 * stopped instead of skipping the tail.
 */
async function fetchChangedRows<T>(
  table: SyncTableName,
  watermarkColumn: 'updated_at' | 'created_at',
  lastSync: string
): Promise<DeltaPage<T>> {
  const rows: T[] = [];
  let offset = 0;
  let watermark: string | null = null;

  for (let page = 0; page < MAX_DELTA_PAGES; page += 1) {
    const { data, error } = await supabase
      .from(table)
      .select('*')
      .gt(watermarkColumn, lastSync)
      .order(watermarkColumn, { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);

    if (error) return { ok: false, message: error.message };

    const batch = (data ?? []) as T[];
    for (const row of batch) rows.push(row);

    // Rows arrive ordered ascending, so the last one is the page's ceiling.
    const pageCeiling = readWatermark(batch[batch.length - 1], watermarkColumn);
    if (pageCeiling !== null) watermark = pageCeiling;

    if (batch.length < PAGE_SIZE) break;

    offset += PAGE_SIZE;
  }

  return { ok: true, rows, watermark };
}

/** One remote deletion recorded by the `record_tombstone()` trigger (DATA-08). */
interface RemoteTombstone {
  table_name: string;
  record_id: string;
  deleted_at: string;
}

/**
 * Replays remote deletions into the local replica, inside one transaction.
 *
 * A deletion is applied unconditionally: the remote row is gone, so any local
 * copy — including one with a pending edit — is a ghost that would otherwise be
 * re-uploaded and re-created on the server. Deletes win over concurrent edits.
 */
async function applyRemoteTombstones(tombstones: readonly RemoteTombstone[]): Promise<void> {
  await db.transaction(
    'rw',
    [db.bookmarks, db.tags, db.collections, db.bookmark_tags],
    async () => {
      for (const item of tombstones) {
        switch (item.table_name) {
          case 'bookmarks':
            // Assignments first: the remote cascade removed them with the
            // bookmark, and orphans would keep the tag counters alive.
            await db.bookmark_tags.where('bookmark_id').equals(item.record_id).delete();
            await db.bookmarks.delete(item.record_id);
            break;
          case 'tags':
            await db.bookmark_tags.where('tag_id').equals(item.record_id).delete();
            await db.tags.delete(item.record_id);
            break;
          case 'collections':
            await db.collections.delete(item.record_id);
            break;
          case 'bookmark_tags': {
            const key = splitCompositeKey(item.record_id);
            if (key) {
              await db.bookmark_tags.delete([key.bookmarkId, key.tagId]);
            }
            break;
          }
          default:
            // A tombstone for a table this client does not replicate. Ignoring
            // it keeps a future server-side table from stalling the pull.
            break;
        }
      }
    }
  );
}

/**
 * Reads the deletions the server recorded since `lastSync`, oldest first.
 *
 * Only one page is requested: the newest tombstone actually applied becomes part
 * of the pull watermark, so a backlog larger than `PAGE_SIZE` is drained by the
 * following pulls rather than skipped, and replaying a tombstone is idempotent.
 *
 * A failure is tolerated instead of surfaced. A deployment that has not applied
 * the tombstones migration must keep synchronizing its content, and the only
 * consequence of a missed tombstone is that a deletion lands one pull later.
 */
async function fetchTombstones(lastSync: string): Promise<RemoteTombstone[]> {
  const { data, error } = await supabase
    .from('tombstones')
    .select('table_name, record_id, deleted_at')
    .gt('deleted_at', lastSync)
    .order('deleted_at', { ascending: true })
    .range(0, PAGE_SIZE - 1);

  if (error || !Array.isArray(data)) return [];
  return data as RemoteTombstone[];
}

/** Pulls remote changes since the stored watermark. Never throws. */
async function pullRemoteChangesInternal(): Promise<void> {
  if (!navigator.onLine) return;

  if (!isSupabaseConfigured) {
    syncError.value =
      'Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to enable synchronization.';
    return;
  }

  const lastSync = readLastSyncTimestamp() ?? EPOCH_TIMESTAMP;
  const clientTimestamp = new Date().toISOString();

  /**
   * Per-table watermarks merged by this pull. The stored watermark is the
   * narrowest of them, never simply "now": if a table needs more pages than the
   * guard allows, the remainder is re-read by the next pull (merging is
   * idempotent) instead of being skipped as already-synced. It also removes any
   * dependency on the client clock agreeing with the server clock.
   */
  const watermarks: string[] = [];

  try {
    const bookmarksPage = await fetchChangedRows<Bookmark>('bookmarks', 'updated_at', lastSync);

    if (!bookmarksPage.ok) {
      syncError.value = sanitizeRemoteError(bookmarksPage.message);
      return;
    }

    for (const remote of bookmarksPage.rows) {
      await mergeRemoteRow('bookmarks', remote, clientTimestamp);
    }
    if (bookmarksPage.watermark !== null) watermarks.push(bookmarksPage.watermark);

    const tagsPage = await fetchChangedRows<Tag>('tags', 'updated_at', lastSync);

    if (!tagsPage.ok) {
      syncError.value = sanitizeRemoteError(tagsPage.message);
      return;
    }

    for (const remote of tagsPage.rows) {
      await mergeRemoteRow('tags', remote, clientTimestamp);
    }
    if (tagsPage.watermark !== null) watermarks.push(tagsPage.watermark);

    const collectionsPage = await fetchChangedRows<Collection>(
      'collections',
      'updated_at',
      lastSync
    );

    if (!collectionsPage.ok) {
      syncError.value = sanitizeRemoteError(collectionsPage.message);
      return;
    }

    for (const remote of collectionsPage.rows) {
      await mergeRemoteRow('collections', remote, clientTimestamp);
    }
    if (collectionsPage.watermark !== null) watermarks.push(collectionsPage.watermark);

    // Junction rows are immutable, so `created_at` is the watermark column.
    const pivotsPage = await fetchChangedRows<BookmarkTagPivot>(
      'bookmark_tags',
      'created_at',
      lastSync
    );

    if (!pivotsPage.ok) {
      syncError.value = sanitizeRemoteError(pivotsPage.message);
      return;
    }

    for (const remote of pivotsPage.rows) {
      const localPivot = await db.bookmark_tags.get([remote.bookmark_id, remote.tag_id]);
      if (localPivot && localPivot.sync_status !== 'synced') continue;
      await db.bookmark_tags.put({
        ...remote,
        sync_status: 'synced',
        last_synced_at: clientTimestamp
      });
    }
    if (pivotsPage.watermark !== null) watermarks.push(pivotsPage.watermark);

    // DATA-08: replay the deletions the server recorded. A delta pull can only
    // see rows that still exist, so without this a bookmark deleted on another
    // device simply drops out of the delta and the local copy outlives it
    // forever. This runs *after* the merges above on purpose: a row that was
    // updated and then deleted between two pulls is present in the delta, and
    // applying the tombstone last is what keeps the delete the winner.
    const tombstones = await fetchTombstones(lastSync);

    if (tombstones.length > 0) {
      await applyRemoteTombstones(tombstones);

      const latestTombstone = tombstones[tombstones.length - 1];
      if (latestTombstone?.deleted_at) {
        watermarks.push(latestTombstone.deleted_at);
      }
    }

    // DATA-05: the watermark only advances when this pull actually merged remote
    // rows. Writing `clientTimestamp` for an empty delta let a client clock that
    // runs ahead of the server's persist a future watermark, after which every
    // row the server had already committed fell below it and was never pulled
    // again — the device stayed silently out of sync until the clock caught up.
    if (watermarks.length > 0) {
      const nextWatermark = earliestWatermark(watermarks, lastSync);
      writeLastSyncTimestamp(nextWatermark);
      lastSyncedAt.value = nextWatermark;
    }
    syncError.value = null;
  } catch (error: unknown) {
    syncError.value = toErrorMessage(error, 'Delta sync failed');
  }
}

/* -------------------------------------------------------------------------- */
/* Engine lifecycle                                                           */
/* -------------------------------------------------------------------------- */

let autoFlushTimer: ReturnType<typeof setInterval> | null = null;
let isEngineStarted = false;

function handleOnline(): void {
  isOnline.value = true;
  void runWithMutex(async () => {
    await processSyncQueueInternal();
    await pullRemoteChangesInternal();
  });
}

function handleOffline(): void {
  isOnline.value = false;
}

function handleVisibilityChange(): void {
  if (document.visibilityState !== 'visible' || !navigator.onLine) return;
  void runWithMutex(async () => {
    await processSyncQueueInternal();
    await pullRemoteChangesInternal();
  });
}

/**
 * Attaches connectivity listeners and the background flush interval. Safe to
 * call repeatedly; only the first call has an effect.
 */
export function startSyncEngine(): void {
  if (isEngineStarted || typeof window === 'undefined') return;
  isEngineStarted = true;

  window.addEventListener('online', handleOnline);
  window.addEventListener('offline', handleOffline);
  document.addEventListener('visibilitychange', handleVisibilityChange);

  autoFlushTimer = setInterval(() => {
    void runWithMutex(async () => {
      const pending = await db.sync_queue.count();
      if (pending > 0) {
        await processSyncQueueInternal();
      }
    });
  }, AUTO_FLUSH_INTERVAL_MS);

  void runWithMutex(async () => {
    await processSyncQueueInternal();
    await pullRemoteChangesInternal();
  });
}

/** Detaches listeners and stops the background interval. */
export function stopSyncEngine(): void {
  if (!isEngineStarted) return;
  isEngineStarted = false;

  window.removeEventListener('online', handleOnline);
  window.removeEventListener('offline', handleOffline);
  document.removeEventListener('visibilitychange', handleVisibilityChange);

  if (autoFlushTimer !== null) {
    clearInterval(autoFlushTimer);
    autoFlushTimer = null;
  }
}

/* -------------------------------------------------------------------------- */
/* Public API                                                                 */
/* -------------------------------------------------------------------------- */

/** Resolves the owner id for new rows, falling back to guest mode offline. */
export async function resolveActiveUserId(): Promise<string> {
  if (!isSupabaseConfigured) return OFFLINE_ANONYMOUS_USER_ID;

  try {
    const { data } = await supabase.auth.getUser();
    return data.user?.id ?? OFFLINE_ANONYMOUS_USER_ID;
  } catch {
    return OFFLINE_ANONYMOUS_USER_ID;
  }
}

/**
 * Re-owns every record captured in guest mode by the account that just signed
 * in (DATA-03).
 *
 * Guest-mode writes are stamped `offline-anonymous-user`, which is not a valid
 * `auth.users` id. Once a session exists, every queued mutation whose payload
 * still carries that id is rejected forever by the RLS owner check
 * (`with check (auth.uid() = user_id)`), so the outbox would never drain and the
 * offline captures would be stranded on the device.
 *
 * The rewrite covers both the local replica and the payloads already staged in
 * the outbox, inside one Dexie transaction across all five stores: either every
 * reference is re-owned, or none is. A partial migration would be worse than
 * none, because it would leave rows the user can see but the server will never
 * accept.
 *
 * RACE-01: the whole transaction also runs inside the sync mutex, so no outbox
 * flush or delta pull can observe the replica while it is being re-owned.
 *
 * @param authenticatedUserId `auth.users.id` of the freshly established session.
 * @returns How many local rows and outbox payloads were re-owned.
 */
export async function reassignAnonymousUserId(authenticatedUserId: string): Promise<number> {
  const target = authenticatedUserId.trim();

  // A missing target, or the guest sentinel itself, means there is nothing to
  // transfer — and rewriting towards the sentinel would be a no-op anyway.
  if (target.length === 0 || target === OFFLINE_ANONYMOUS_USER_ID) return 0;

  // RACE-01: the re-ownership is serialized through the same mutex as the flush
  // and the delta pull. An unsynchronized migration could commit while a flush
  // was already delivering a payload that still carried the guest sentinel, so
  // that entry was rejected by the RLS owner check and the local row was then
  // rewritten to the real owner — the mutation would never be re-staged.
  return runWithMutex(() =>
    db.transaction(
      'rw',
      [db.bookmarks, db.tags, db.collections, db.bookmark_tags, db.sync_queue],
      async () => {
        let migrated = 0;

        const guestBookmarks = await db.bookmarks
          .where('user_id')
          .equals(OFFLINE_ANONYMOUS_USER_ID)
          .toArray();
        if (guestBookmarks.length > 0) {
          await db.bookmarks.bulkUpdate(
            guestBookmarks.map((row) => ({ key: row.id, changes: { user_id: target } }))
          );
          migrated += guestBookmarks.length;
        }

        const guestTags = await db.tags.where('user_id').equals(OFFLINE_ANONYMOUS_USER_ID).toArray();
        if (guestTags.length > 0) {
          await db.tags.bulkUpdate(
            guestTags.map((row) => ({ key: row.id, changes: { user_id: target } }))
          );
          migrated += guestTags.length;
        }

        const guestCollections = await db.collections
          .where('user_id')
          .equals(OFFLINE_ANONYMOUS_USER_ID)
          .toArray();
        if (guestCollections.length > 0) {
          await db.collections.bulkUpdate(
            guestCollections.map((row) => ({ key: row.id, changes: { user_id: target } }))
          );
          migrated += guestCollections.length;
        }

        const guestPivots = await db.bookmark_tags
          .where('user_id')
          .equals(OFFLINE_ANONYMOUS_USER_ID)
          .toArray();
        if (guestPivots.length > 0) {
          await db.bookmark_tags.bulkUpdate(
            guestPivots.map((row) => ({
              key: [row.bookmark_id, row.tag_id] as [string, string],
              changes: { user_id: target }
            }))
          );
          migrated += guestPivots.length;
        }

        // Outbox payloads are opaque JSON documents, so the owner id inside them
        // cannot be reached through an index; the rows are filtered and rewritten
        // in place, inside this same transaction.
        const guestMutations = await db.sync_queue
          .filter((item) => item.payload?.user_id === OFFLINE_ANONYMOUS_USER_ID)
          .toArray();

        for (const item of guestMutations) {
          await db.sync_queue.update(item.id, { payload: { ...item.payload, user_id: target } });
        }

        migrated += guestMutations.length;

        return migrated;
      }
    )
  );
}

/** Aggregates outbox counters for the sync status pill and settings panel. */
export async function getSyncQueueStats(): Promise<SyncQueueStats> {
  const [pendingCount, failedCount, oldest, nextRetryAt] = await Promise.all([
    db.sync_queue.where('attempts').below(MAX_RETRY_ATTEMPTS).count(),
    db.sync_queue.where('attempts').aboveOrEqual(MAX_RETRY_ATTEMPTS).count(),
    db.sync_queue.orderBy('created_at').first(),
    readNextRetryAt()
  ]);

  return {
    pendingCount,
    failedCount,
    oldestPendingAt: oldest?.created_at ?? null,
    nextRetryAt,
    lastSyncedAt: lastSyncedAt.value
  };
}

/**
 * Clears the retry ceiling and backoff windows so parked mutations are
 * attempted again immediately.
 */
export async function retryFailedMutations(): Promise<number> {
  const now = new Date().toISOString();

  const revivable = await db.sync_queue
    .filter((item) => item.attempts >= MAX_RETRY_ATTEMPTS || !isReadyForRetry(item))
    .toArray();

  await db.sync_queue.bulkUpdate(
    revivable.map((item) => ({
      key: item.id,
      changes: { attempts: 0, last_error: undefined, next_attempt_at: undefined, created_at: now }
    }))
  );

  return revivable.length;
}

export interface SupabaseSyncApi {
  isOnline: Ref<boolean>;
  isSyncing: Ref<boolean>;
  syncError: Ref<string | null>;
  lastSyncedAt: Ref<string | null>;
  stageMutation: (
    table: SyncTableName,
    recordId: string,
    action: SyncAction,
    payload: Record<string, unknown>
  ) => Promise<void>;
  processSyncQueue: () => Promise<void>;
  pullRemoteChanges: () => Promise<void>;
  syncNow: () => Promise<void>;
  getQueueStats: () => Promise<SyncQueueStats>;
  retryFailedMutations: () => Promise<number>;
  clearSyncError: () => void;
  resolveActiveUserId: () => Promise<string>;
  reassignAnonymousRecords: (authenticatedUserId: string) => Promise<number>;
}

/**
 * Composable facade over the module-level singleton engine, so every caller
 * shares one queue, one mutex and one connectivity state.
 */
export function useSupabaseSync(): SupabaseSyncApi {
  /**
   * Persists a mutation in the outbox and opportunistically flushes it when the
   * browser is online. The local write itself is the caller's responsibility.
   */
  async function stageMutation(
    table: SyncTableName,
    recordId: string,
    action: SyncAction,
    payload: Record<string, unknown>
  ): Promise<void> {
    const queueItem: SyncMutationRecord = {
      id: createUuid(),
      table_name: table,
      record_id: recordId,
      action,
      payload,
      created_at: new Date().toISOString(),
      attempts: 0
    };

    await db.sync_queue.add(queueItem);

    if (navigator.onLine) {
      void runWithMutex(() => processSyncQueueInternal());
    }
  }

  function processSyncQueue(): Promise<void> {
    return runWithMutex(() => processSyncQueueInternal());
  }

  function pullRemoteChanges(): Promise<void> {
    return runWithMutex(() => pullRemoteChangesInternal());
  }

  /** Flushes the outbox, then reconciles remote changes. */
  async function syncNow(): Promise<void> {
    await processSyncQueue();
    await pullRemoteChanges();
  }

  return {
    isOnline,
    isSyncing,
    syncError,
    lastSyncedAt,
    stageMutation,
    processSyncQueue,
    pullRemoteChanges,
    syncNow,
    getQueueStats: getSyncQueueStats,
    retryFailedMutations,
    clearSyncError: () => {
      syncError.value = null;
    },
    resolveActiveUserId,
    reassignAnonymousRecords: reassignAnonymousUserId
  };
}
