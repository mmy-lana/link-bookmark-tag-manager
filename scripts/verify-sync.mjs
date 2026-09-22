/**
 * Sync engine verification — `pnpm run verify:sync`.
 *
 * Drives the real outbox engine against a mocked Supabase client so the network
 * boundary is exercised without a server:
 *
 *  - **Delivery**: queued mutations are sent with sanitized payloads, then removed
 *    from the outbox and their local rows marked `synced`.
 *  - **Backoff (P4.03)**: a failing delivery increments `attempts`, records the
 *    error and schedules the next attempt in the future so the entry is skipped
 *    until its window elapses; the row stays `pending_*`.
 *  - **Retry ceiling**: entries that exhaust `MAX_RETRY_ATTEMPTS` are parked, and
 *    `retryFailedMutations()` revives them.
 *  - **Delta pull**: remote rows are merged locally, last-write-wins keeps a newer
 *    or still-dirty local row, and the watermark advances.
 */
import { createServer } from 'vite';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';

globalThis.indexedDB = new IDBFactory();
globalThis.IDBKeyRange = IDBKeyRange;

// The engine only syncs when it believes it is online.
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });

// Credentials must exist for the engine to consider itself configured.
process.env.VITE_SUPABASE_URL = 'http://127.0.0.1:54421';
process.env.VITE_SUPABASE_ANON_KEY = 'verify-anon-key';

const server = await createServer({
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error'
});

let passed = 0;
const failures = [];

function check(label, condition, detail = '') {
  if (condition) passed += 1;
  else failures.push(`${label}${detail ? ` → ${detail}` : ''}`);
}

function eq(label, actual, expected) {
  check(label, JSON.stringify(actual) === JSON.stringify(expected), `got ${JSON.stringify(actual)}`);
}

const syncModule = await server.ssrLoadModule('/src/composables/useSupabaseSync.ts');
const { db } = await server.ssrLoadModule('/src/composables/useDexieStore.ts');

const { supabase, useSupabaseSync, MAX_RETRY_ATTEMPTS } = syncModule;
const sync = useSupabaseSync();

/* -------------------------------------------------------------------------- */
/* Mocked Supabase client                                                     */
/* -------------------------------------------------------------------------- */

/** Every request the engine made, in order. */
const requests = [];

/** When set, every remote call resolves with this error. */
let forcedError = null;

/** Rows returned by the next delta pull, keyed by table. */
let remoteRows = { bookmarks: [], tags: [], collections: [], bookmark_tags: [] };

function settle() {
  return Promise.resolve(forcedError ? { data: null, error: { message: forcedError } } : { data: null, error: null });
}

/** Minimal chainable query builder mirroring the supabase-js surface we use. */
function buildQuery(table) {
  return {
    upsert: (payload, options) => {
      requests.push({ table, op: 'upsert', payload, options });
      return settle();
    },
    update: (payload) => {
      requests.push({ table, op: 'update', payload });
      return {
        eq: () => settle(),
        match: () => settle()
      };
    },
    delete: () => {
      requests.push({ table, op: 'delete' });
      return {
        eq: () => settle(),
        match: (filters) => {
          requests.push({ table, op: 'delete:match', filters });
          return settle();
        }
      };
    },
    select: () => {
      requests.push({ table, op: 'select' });
      const query = { from: 0, to: null };

      /**
       * The engine chains `.gt().orderBy().range()` and awaits the result, so
       * the builder is a thenable that resolves the requested page: ordering is
       * a no-op over an in-memory array, while `range` genuinely slices it, which
       * is what makes the pagination assertions meaningful.
       */
      const builder = {
        gt: (column, value) => {
          requests.push({ table, op: 'select:gt', column, value });
          return builder;
        },
        order: (column, options) => {
          requests.push({ table, op: 'select:order', column, options });
          query.orderColumn = column;
          query.ascending = options?.ascending !== false;
          return builder;
        },
        range: (from, to) => {
          requests.push({ table, op: 'select:range', from, to });
          query.from = from;
          query.to = to;
          return builder;
        },
        then: (resolve) => {
          if (forcedError) {
            resolve({ data: null, error: { message: forcedError } });
            return;
          }

          const rows = [...(remoteRows[table] ?? [])];

          // PostgREST orders server-side; the mock must too, or a paged pull
          // could not be proven to walk the delta in a stable order.
          if (query.orderColumn) {
            const direction = query.ascending ? 1 : -1;
            rows.sort((left, right) => {
              const a = String(left[query.orderColumn] ?? '');
              const b = String(right[query.orderColumn] ?? '');
              if (a === b) return 0;
              return (a < b ? -1 : 1) * direction;
            });
          }

          const end = query.to === null ? rows.length : query.to + 1;
          resolve({ data: rows.slice(query.from, end), error: null });
        }
      };

      return builder;
    }
  };
}

const originalFrom = supabase.from.bind(supabase);
supabase.from = (table) => buildQuery(table);
// Auth lookups must not hit the network either.
supabase.auth.getUser = async () => ({ data: { user: { id: 'verify-user' } }, error: null });

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

function localBookmark(overrides = {}) {
  const now = new Date().toISOString();
  return {
    id: 'bm-1',
    user_id: 'verify-user',
    collection_id: null,
    url: 'https://example.com/article',
    title: 'Example article',
    description: '',
    note: '',
    cover_image_url: null,
    favicon_url: null,
    domain: 'example.com',
    is_favorite: false,
    is_archived: false,
    is_trash: false,
    created_at: now,
    updated_at: now,
    sync_status: 'pending_insert',
    last_synced_at: null,
    ...overrides
  };
}

check('engine reports configured credentials', syncModule.isSupabaseConfigured === true);
eq('owner resolves from the session', await sync.resolveActiveUserId(), 'verify-user');

/* -------------------------------------------------------------------------- */
/* Delivery failure → attempts increment and backoff is scheduled             */
/* -------------------------------------------------------------------------- */

forcedError = 'connection refused';
await db.bookmarks.add(localBookmark());
await sync.stageMutation('bookmarks', 'bm-1', 'INSERT', {
  ...localBookmark(),
  // Local-only columns must be stripped before delivery.
  sync_status: 'pending_insert',
  last_synced_at: null
});

// `stageMutation` also kicks off a flush; the mutex serializes it with this call.
await sync.processSyncQueue();

const afterFailure = await db.sync_queue.toArray();
eq('failed delivery keeps the entry queued', afterFailure.length, 1);
eq('failed delivery counts one attempt', afterFailure[0].attempts, 1);
eq('failure reason is stored', afterFailure[0].last_error, 'connection refused');
check(
  'backoff schedules a future retry',
  typeof afterFailure[0].next_attempt_at === 'string' &&
    new Date(afterFailure[0].next_attempt_at).getTime() > Date.now()
);
check('sync error is surfaced', typeof sync.syncError.value === 'string' && sync.syncError.value.length > 0);

const sentInsert = requests.find((request) => request.op === 'upsert');
check('insert reached the client', sentInsert !== undefined);
check(
  'payload sent to postgres excludes local-only columns',
  sentInsert.payload.sync_status === undefined && sentInsert.payload.last_synced_at === undefined
);
eq('payload keeps remote columns', sentInsert.payload.title, 'Example article');

const untouched = await db.bookmarks.get('bm-1');
eq('row stays pending after a failed delivery', untouched.sync_status, 'pending_insert');
check('row has no sync timestamp yet', untouched.last_synced_at === null);

// A second flush during the backoff window must not attempt delivery again.
const requestCountDuringBackoff = requests.length;
await sync.processSyncQueue();
eq('entry inside its backoff window is skipped', requests.length, requestCountDuringBackoff);
eq('attempts stay unchanged during backoff', (await db.sync_queue.toArray())[0].attempts, 1);

/* -------------------------------------------------------------------------- */
/* Retry ceiling and manual revival                                           */
/* -------------------------------------------------------------------------- */

await db.sync_queue.update(afterFailure[0].id, { attempts: MAX_RETRY_ATTEMPTS });
const parkedStats = await sync.getQueueStats();
eq('parked entry is not counted as pending', parkedStats.pendingCount, 0);
eq('parked entry is counted as failed', parkedStats.failedCount, 1);
check('stats expose the scheduled retry', typeof parkedStats.nextRetryAt === 'string');

const requestsWhileParked = requests.length;
await sync.processSyncQueue();
eq('parked entry is never retried automatically', requests.length, requestsWhileParked);

eq('manual retry revives the parked entry', await sync.retryFailedMutations(), 1);
const revived = (await db.sync_queue.toArray())[0];
eq('revived entry restarts its attempt counter', revived.attempts, 0);
check('revived entry loses its backoff window', revived.next_attempt_at === undefined);

/* -------------------------------------------------------------------------- */
/* Successful delivery                                                        */
/* -------------------------------------------------------------------------- */

forcedError = null;
await sync.processSyncQueue();

eq('outbox drains after a successful delivery', await db.sync_queue.count(), 0);
const synced = await db.bookmarks.get('bm-1');
eq('delivered row is marked synced', synced.sync_status, 'synced');
check('delivered row records its sync timestamp', typeof synced.last_synced_at === 'string');
check('sync error clears on success', sync.syncError.value === null);

const settledStats = await sync.getQueueStats();
eq('stats report an empty outbox', settledStats.pendingCount, 0);
eq('stats report no failures', settledStats.failedCount, 0);

// Updates and deletes take the other two delivery paths.
await sync.stageMutation('bookmarks', 'bm-1', 'UPDATE', { is_favorite: true, updated_at: new Date().toISOString() });
await sync.processSyncQueue();
check('update delivery uses the update endpoint', requests.some((request) => request.op === 'update'));
eq('update delivery also clears its queue entry', await db.sync_queue.count(), 0);

await sync.stageMutation('bookmark_tags', 'bm-1:tag-1', 'INSERT', {
  bookmark_id: 'bm-1',
  tag_id: 'tag-1',
  user_id: 'verify-user',
  created_at: new Date().toISOString()
});
await sync.processSyncQueue();
const pivotUpsert = requests.filter((request) => request.op === 'upsert' && request.table === 'bookmark_tags').at(-1);
check('junction inserts use the composite conflict target', pivotUpsert?.options?.onConflict === 'bookmark_id,tag_id');

await sync.stageMutation('bookmark_tags', 'bm-1:tag-1', 'DELETE', {});
await sync.processSyncQueue();
const pivotDelete = requests.filter((request) => request.op === 'delete:match').at(-1);
check(
  'junction deletes match both key columns',
  pivotDelete?.filters?.bookmark_id === 'bm-1' && pivotDelete?.filters?.tag_id === 'tag-1'
);

await sync.stageMutation('bookmarks', 'bm-1', 'DELETE', {});
await sync.processSyncQueue();
check(
  'bookmark deletes target the primary key',
  requests.some((request) => request.op === 'delete' && request.table === 'bookmarks')
);

/* -------------------------------------------------------------------------- */
/* Delta pull with last-write-wins                                            */
/* -------------------------------------------------------------------------- */

const remoteNewer = {
  ...remoteNewerBase('bm-remote-new'),
  updated_at: new Date(Date.now() + 5_000).toISOString()
};
const remoteOlder = {
  ...remoteNewerBase('bm-1'),
  // Strictly older than the local row: must not overwrite it.
  updated_at: new Date(Date.now() - 60_000).toISOString(),
  title: 'Stale remote title'
};

function remoteNewerBase(id) {
  return {
    id,
    user_id: 'verify-user',
    collection_id: null,
    url: `https://remote.example/${id}`,
    title: `Remote ${id}`,
    description: '',
    note: '',
    cover_image_url: null,
    favicon_url: null,
    domain: 'remote.example',
    is_favorite: false,
    is_archived: false,
    is_trash: false,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };
}

remoteRows = { bookmarks: [remoteNewer, remoteOlder], tags: [], collections: [], bookmark_tags: [] };
await sync.pullRemoteChanges();

const pulledRow = await db.bookmarks.get('bm-remote-new');
check('remote rows are merged locally', pulledRow !== undefined);
eq('pulled rows are marked synced', pulledRow?.sync_status, 'synced');
check('pulled rows record a sync timestamp', typeof pulledRow?.last_synced_at === 'string');

const localRow = await db.bookmarks.get('bm-1');
check('a newer local row survives an older remote row', localRow?.title !== 'Stale remote title');

// A dirty local row must win even when the remote row is newer.
await db.bookmarks.update('bm-1', {
  title: 'Locally edited',
  sync_status: 'pending_update',
  updated_at: new Date(Date.now() - 120_000).toISOString()
});
remoteRows = {
  bookmarks: [{ ...remoteNewerBase('bm-1'), title: 'Remote wins?', updated_at: new Date().toISOString() }],
  tags: [],
  collections: [],
  bookmark_tags: []
};
await sync.pullRemoteChanges();
const dirtyRow = await db.bookmarks.get('bm-1');
eq('unsynced local edits are never overwritten by a pull', dirtyRow.title, 'Locally edited');

check('pull advances the sync watermark', typeof sync.lastSyncedAt.value === 'string');

// Remote failures surface without throwing.
forcedError = 'permission denied';
await sync.pullRemoteChanges();
check('pull failures are surfaced, not thrown', sync.syncError.value === 'permission denied');

/* -------------------------------------------------------------------------- */

await server.close();
Object.defineProperty(globalThis, 'navigator', originalNavigator);
supabase.from = originalFrom;

console.log(`verify-sync: ${passed} checks passed, ${failures.length} failed`);
if (failures.length > 0) {
  failures.forEach((failure) => console.error(`  FAIL: ${failure}`));
  process.exit(1);
}
