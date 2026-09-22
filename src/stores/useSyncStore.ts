/**
 * Reactive projection of the synchronization engine.
 *
 * The engine in `useSupabaseSync` owns the queue, the mutex and the network
 * calls; this store exposes that state to the UI and keeps the outbox counters
 * live by subscribing to Dexie write hooks instead of polling.
 */
import { computed, ref, type ComputedRef, type Ref } from 'vue';
import { defineStore } from 'pinia';
import { liveQuery, type Subscription } from 'dexie';
import { db } from '@/composables/useDexieStore';
import {
  MAX_RETRY_ATTEMPTS,
  isSupabaseConfigured,
  startSyncEngine,
  stopSyncEngine,
  useSupabaseSync,
  type SupabaseSyncApi
} from '@/composables/useSupabaseSync';

/** Coarse connection/sync state driving the status pill. */
export type SyncEngineStatus =
  | 'unconfigured'
  | 'offline'
  | 'syncing'
  | 'error'
  | 'pending'
  | 'synced';

export interface SyncStoreState {
  isOnline: Ref<boolean>;
  isSyncing: Ref<boolean>;
  syncError: Ref<string | null>;
  lastSyncedAt: Ref<string | null>;
  pendingCount: Ref<number>;
  failedCount: Ref<number>;
  oldestPendingAt: Ref<string | null>;
  isInitialized: Ref<boolean>;
  isConfigured: ComputedRef<boolean>;
  status: ComputedRef<SyncEngineStatus>;
  hasFailedMutations: ComputedRef<boolean>;
  initialize: () => Promise<void>;
  dispose: () => void;
  refreshStats: () => Promise<void>;
  syncNow: () => Promise<void>;
  retryFailed: () => Promise<number>;
  reassignAnonymousRecords: (authenticatedUserId: string) => Promise<number>;
  clearError: () => void;
}

export const useSyncStore = defineStore('sync', (): SyncStoreState => {
  const engine: SupabaseSyncApi = useSupabaseSync();

  // Engine-owned refs are shared by reference: one source of truth per tab.
  const isOnline = engine.isOnline;
  const isSyncing = engine.isSyncing;
  const syncError = engine.syncError;
  const lastSyncedAt = engine.lastSyncedAt;

  const pendingCount = ref<number>(0);
  const failedCount = ref<number>(0);
  const oldestPendingAt = ref<string | null>(null);
  const isInitialized = ref<boolean>(false);

  let statsSubscription: Subscription | null = null;

  const isConfigured = computed<boolean>(() => isSupabaseConfigured);
  const hasFailedMutations = computed<boolean>(() => failedCount.value > 0);

  const status = computed<SyncEngineStatus>(() => {
    if (!isConfigured.value) return 'unconfigured';
    if (!isOnline.value) return 'offline';
    if (isSyncing.value) return 'syncing';
    if (failedCount.value > 0) return 'error';
    if (pendingCount.value > 0) return 'pending';
    return 'synced';
  });

  /** Recomputes the outbox counters from IndexedDB. */
  async function refreshStats(): Promise<void> {
    try {
      const [pending, failed, oldest] = await Promise.all([
        db.sync_queue.where('attempts').below(MAX_RETRY_ATTEMPTS).count(),
        db.sync_queue.where('attempts').aboveOrEqual(MAX_RETRY_ATTEMPTS).count(),
        db.sync_queue.orderBy('created_at').first()
      ]);

      pendingCount.value = pending;
      failedCount.value = failed;
      oldestPendingAt.value = oldest?.created_at ?? null;
    } catch (error: unknown) {
      syncError.value =
        error instanceof Error ? error.message : 'Unable to read the local outbox.';
    }
  }

  /**
   * Keeps the outbox counters live: `liveQuery` re-runs the aggregations
   * whenever `sync_queue` changes, so no polling or manual invalidation is
   * needed after a mutation is staged or delivered.
   */
  function subscribeToOutbox(): void {
    if (statsSubscription !== null) return;

    statsSubscription = liveQuery(async () => {
      const [pending, failed, oldest] = await Promise.all([
        db.sync_queue.where('attempts').below(MAX_RETRY_ATTEMPTS).count(),
        db.sync_queue.where('attempts').aboveOrEqual(MAX_RETRY_ATTEMPTS).count(),
        db.sync_queue.orderBy('created_at').first()
      ]);

      return { pending, failed, oldestCreatedAt: oldest?.created_at ?? null };
    }).subscribe({
      next: (value) => {
        pendingCount.value = value.pending;
        failedCount.value = value.failed;
        oldestPendingAt.value = value.oldestCreatedAt;
      },
      error: (error: unknown) => {
        syncError.value =
          error instanceof Error ? error.message : 'Unable to read the local outbox.';
      }
    });
  }

  /**
   * Starts the background engine and subscribes to outbox changes. Safe to call
   * more than once; subsequent calls only refresh the counters.
   */
  async function initialize(): Promise<void> {
    if (!isInitialized.value) {
      isInitialized.value = true;
      subscribeToOutbox();
      startSyncEngine();
    }

    await refreshStats();
  }

  /** Tears down listeners, timers and subscriptions (sign-out, unmount). */
  function dispose(): void {
    stopSyncEngine();

    if (statsSubscription !== null) {
      statsSubscription.unsubscribe();
      statsSubscription = null;
    }

    isInitialized.value = false;
  }

  /** Flushes the outbox then reconciles remote changes. */
  async function syncNow(): Promise<void> {
    await engine.syncNow();
    await refreshStats();
  }

  /** Clears the retry ceiling on parked mutations and retries immediately. */
  async function retryFailed(): Promise<number> {
    const revived = await engine.retryFailedMutations();
    await syncNow();
    return revived;
  }

  /**
   * Transfers guest-mode ownership to the account that just signed in (DATA-03).
   *
   * RACE-01: must run *before* `initialize()` — and therefore before the first
   * `syncNow()`. Initializing first would attach the connectivity listeners and
   * the background flush interval, so a flush could deliver a payload still
   * carrying the `offline-anonymous-user` owner id while the rewrite was in
   * flight; the RLS owner check rejects it, and the entry is then re-owned
   * locally without ever being re-staged. Running the rewrite first keeps the
   * engine idle until every queued payload belongs to the new session.
   */
  async function reassignAnonymousRecords(authenticatedUserId: string): Promise<number> {
    const migrated = await engine.reassignAnonymousRecords(authenticatedUserId);

    // The rewrite changes queue payloads only, not the entry count, but the
    // counters are refreshed anyway so a rejected-then-reowned entry is visible.
    if (migrated > 0) await refreshStats();

    return migrated;
  }

  function clearError(): void {
    engine.clearSyncError();
  }

  return {
    isOnline,
    isSyncing,
    syncError,
    lastSyncedAt,
    pendingCount,
    failedCount,
    oldestPendingAt,
    isInitialized,
    isConfigured,
    status,
    hasFailedMutations,
    initialize,
    dispose,
    refreshStats,
    syncNow,
    retryFailed,
    reassignAnonymousRecords,
    clearError
  };
});
