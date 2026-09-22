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
 *  - **Pagination (DATA-02)**: a delta larger than `PAGE_SIZE` is fetched in
 *    ordered, page-sized windows and merged without truncation.
 *  - **Guest migration (DATA-03)**: `reassignAnonymousUserId()` re-owns every
 *    guest-mode row and queued payload, and leaves other tenants alone.
 *  - **Clock skew (DATA-05)**: an empty delta never advances the watermark, so a
 *    client clock running ahead of the server cannot lock the device out of rows
 *    the server has already committed.
 *  - **Serialization (RACE-01)**: the guest migration waits for an in-flight
 *    flush instead of rewriting payloads underneath it.
 *  - **Error hygiene (CODE-01)**: driver messages quoting schema internals are
 *    replaced before they are rendered or stored in the outbox.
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

/* -------------------------------------------------------------------------- */
/* DATA-02: paginated delta pull                                              */
/* -------------------------------------------------------------------------- */

check('the delta pull declares a 500-row page size', syncModule.PAGE_SIZE === 500);

// Two full pages plus a short one: the previous unbounded select would have
// returned only whatever single response the backend was willing to send.
const pagedTotal = syncModule.PAGE_SIZE * 2 + 137;
const pagedRows = Array.from({ length: pagedTotal }, (_, index) => ({
  ...remoteNewerBase(`bm-paged-${index}`),
  updated_at: new Date(Date.now() + 10_000 + index).toISOString()
}));

forcedError = null;
remoteRows = { bookmarks: pagedRows, tags: [], collections: [], bookmark_tags: [] };

const requestMark = requests.length;
await sync.pullRemoteChanges();
const pullRequests = requests.slice(requestMark);

const bookmarkWindows = pullRequests
  .filter((request) => request.op === 'select:range' && request.table === 'bookmarks')
  .map((request) => [request.from, request.to]);

eq('a large delta is fetched in page-sized windows', bookmarkWindows, [
  [0, 499],
  [500, 999],
  [1000, 1499]
]);
check(
  'each page is ordered by its watermark column',
  pullRequests.some(
    (request) =>
      request.op === 'select:order' &&
      request.table === 'bookmarks' &&
      request.column === 'updated_at' &&
      request.options?.ascending === true
  )
);
check(
  'junction rows are paged by created_at',
  pullRequests.some(
    (request) =>
      request.op === 'select:order' &&
      request.table === 'bookmark_tags' &&
      request.column === 'created_at'
  )
);

const pagedPulled = await db.bookmarks.bulkGet(pagedRows.map((row) => row.id));
eq(
  'every row of a large delta is merged locally',
  pagedPulled.filter((row) => row !== undefined).length,
  pagedTotal
);

// The watermark must land on the newest merged row, never on "now": storing the
// client clock would mark rows another device commits during the pull as
// already seen whenever the two clocks disagree.
const olderStamp = new Date(Date.now() - 3_600_000).toISOString();
const newestStamp = new Date(Date.now() - 1_800_000).toISOString();

remoteRows = {
  bookmarks: [
    { ...remoteNewerBase('bm-historic-older'), updated_at: olderStamp },
    { ...remoteNewerBase('bm-historic-newest'), updated_at: newestStamp }
  ],
  tags: [],
  collections: [],
  bookmark_tags: []
};

await sync.pullRemoteChanges();
eq('the watermark stops at the newest merged row', sync.lastSyncedAt.value, newestStamp);
check(
  'the watermark never runs ahead of the merged delta',
  sync.lastSyncedAt.value < new Date().toISOString()
);
check('the historic delta is merged', (await db.bookmarks.get('bm-historic-newest')) !== undefined);

/* -------------------------------------------------------------------------- */
/* DATA-03: guest-mode records are re-owned on sign-in                        */
/* -------------------------------------------------------------------------- */

const GUEST = syncModule.OFFLINE_ANONYMOUS_USER_ID;
const guestStamp = new Date().toISOString();

await db.bookmarks.add(localBookmark({ id: 'bm-guest', user_id: GUEST }));
await db.tags.add({
  id: 'tag-guest',
  user_id: GUEST,
  name: 'guest tag',
  color: '#71717a',
  created_at: guestStamp,
  updated_at: guestStamp,
  sync_status: 'pending_insert',
  last_synced_at: null
});
await db.collections.add({
  id: 'col-guest',
  user_id: GUEST,
  name: 'Guest folder',
  icon: 'folder',
  color: '#71717a',
  parent_id: null,
  is_system: false,
  created_at: guestStamp,
  updated_at: guestStamp,
  sync_status: 'pending_insert',
  last_synced_at: null
});
await db.bookmark_tags.add({
  bookmark_id: 'bm-guest',
  tag_id: 'tag-guest',
  user_id: GUEST,
  created_at: guestStamp,
  sync_status: 'pending_insert',
  last_synced_at: null
});

// Written straight to the outbox: `stageMutation` would flush it immediately.
await db.sync_queue.add({
  id: 'queue-guest',
  table_name: 'bookmarks',
  record_id: 'bm-guest',
  action: 'INSERT',
  payload: { id: 'bm-guest', user_id: GUEST, title: 'Guest capture' },
  created_at: guestStamp,
  attempts: 0
});
await db.sync_queue.add({
  id: 'queue-other',
  table_name: 'bookmarks',
  record_id: 'bm-1',
  action: 'UPDATE',
  payload: { user_id: 'someone-else', title: 'Not mine to migrate' },
  created_at: guestStamp,
  attempts: 0
});

const migrated = await syncModule.reassignAnonymousUserId('verify-user');
eq('every guest row and payload is re-owned', migrated, 5);

eq('guest bookmark changes owner', (await db.bookmarks.get('bm-guest')).user_id, 'verify-user');
eq('guest tag changes owner', (await db.tags.get('tag-guest')).user_id, 'verify-user');
eq('guest collection changes owner', (await db.collections.get('col-guest')).user_id, 'verify-user');
eq(
  'guest pivot changes owner',
  (await db.bookmark_tags.get(['bm-guest', 'tag-guest'])).user_id,
  'verify-user'
);
eq(
  'queued payload changes owner',
  (await db.sync_queue.get('queue-guest')).payload.user_id,
  'verify-user'
);
eq(
  'another tenant payload inside the outbox is untouched',
  (await db.sync_queue.get('queue-other')).payload.user_id,
  'someone-else'
);
eq('already-owned rows are left alone', (await db.bookmarks.get('bm-1')).user_id, 'verify-user');

eq('the guest sentinel is never a transfer target', await syncModule.reassignAnonymousUserId(GUEST), 0);
eq('a blank target is rejected', await syncModule.reassignAnonymousUserId('   '), 0);
eq('the composable exposes the migration', typeof sync.reassignAnonymousRecords, 'function');

/* -------------------------------------------------------------------------- */
/* CODE-01: remote failures are sanitized before they are shown or stored     */
/* -------------------------------------------------------------------------- */

const sanitize = syncModule.sanitizeRemoteError;

eq('benign transport errors are surfaced verbatim', sanitize('connection refused'), 'connection refused');
eq(
  'tenant-agnostic permission errors are surfaced verbatim',
  sanitize('permission denied'),
  'permission denied'
);
check(
  'relation names never reach the UI',
  !sanitize('relation "public.bookmarks" does not exist').includes('bookmarks')
);
check(
  'RLS policy names never reach the UI',
  !sanitize('new row violates row-level security policy for table "bookmarks"').includes('policy')
);
check(
  'constraint names never reach the UI',
  !sanitize('duplicate key value violates unique constraint "idx_tags_user_lower_name"').includes(
    'idx_tags'
  )
);
check(
  'table-qualified permission errors are replaced',
  sanitize('permission denied for table bookmarks').toLowerCase().includes('server rejected')
);
check('very long driver dumps are replaced', !sanitize('x'.repeat(400)).includes('x'));

// The sanitizer must also sit on the outbox path, not only on rendered errors.
forcedError = 'permission denied for table bookmarks';
await db.bookmarks.add(localBookmark({ id: 'bm-fingerprint' }));
await db.sync_queue.add({
  id: 'queue-fingerprint',
  table_name: 'bookmarks',
  record_id: 'bm-fingerprint',
  action: 'INSERT',
  payload: { id: 'bm-fingerprint', user_id: 'verify-user', title: 'Fingerprint probe' },
  created_at: new Date().toISOString(),
  attempts: 0
});

await sync.processSyncQueue();
const fingerprintEntry = await db.sync_queue.get('queue-fingerprint');
check('a rejected delivery is recorded', fingerprintEntry !== undefined);
check('the recorded failure is sanitized', !fingerprintEntry.last_error.includes('bookmarks'));
check(
  'the recorded failure still explains itself',
  fingerprintEntry.last_error.toLowerCase().includes('server rejected')
);

// Remote failures surface without throwing.
forcedError = 'permission denied';
await sync.pullRemoteChanges();
check('pull failures are surfaced, not thrown', sync.syncError.value === 'permission denied');

/* -------------------------------------------------------------------------- */
/* DATA-05: clock skew must not lock the device out of the delta              */
/* -------------------------------------------------------------------------- */

// The watermark round-trips through `localStorage`, which the harness does not
// provide. A minimal shim makes the persisted watermark observable, so the
// lockout can be reproduced end to end rather than only in memory.
const watermarkStore = new Map();
Object.defineProperty(globalThis, 'window', {
  value: {
    localStorage: {
      getItem: (key) => (watermarkStore.has(key) ? watermarkStore.get(key) : null),
      setItem: (key, value) => watermarkStore.set(key, String(value))
    }
  },
  configurable: true
});

forcedError = null;

// The server commits a row three hours ago; the client clock is an hour ahead of
// the server's, which is exactly the condition the old code mishandled.
const skewServerStamp = new Date(Date.now() - 10_800_000).toISOString();
const skewMissedStamp = new Date(Date.now() - 5_400_000).toISOString();

remoteRows = {
  bookmarks: [{ ...localBookmark({ id: 'bm-skew-anchor' }), updated_at: skewServerStamp }],
  tags: [],
  collections: [],
  bookmark_tags: []
};

await sync.pullRemoteChanges();
eq('the watermark lands on the merged row', sync.lastSyncedAt.value, skewServerStamp);

// An empty delta: nothing was merged, so nothing may be recorded as synced.
// The mock does not filter on `.gt()`, so the emptiness is stated explicitly.
remoteRows = { bookmarks: [], tags: [], collections: [], bookmark_tags: [] };
await sync.pullRemoteChanges();
eq('an empty delta leaves the watermark untouched', sync.lastSyncedAt.value, skewServerStamp);
eq(
  'an empty delta does not persist the client clock',
  watermarkStore.get('app_last_sync_timestamp'),
  skewServerStamp
);

// The decisive assertion: the next pull must still ask for rows newer than the
// merged row, so a commit the client never saw is fetched instead of skipped.
const resumeMark = requests.length;
remoteRows = {
  bookmarks: [{ ...localBookmark({ id: 'bm-skew-missed' }), updated_at: skewMissedStamp }],
  tags: [],
  collections: [],
  bookmark_tags: []
};

await sync.pullRemoteChanges();
const resumeGt = requests
  .slice(resumeMark)
  .find((request) => request.op === 'select:gt' && request.table === 'bookmarks');

eq('the next pull resumes from the merged watermark', resumeGt?.value, skewServerStamp);
check(
  'a row committed after the last merged row is still fetched',
  (await db.bookmarks.get('bm-skew-missed')) !== undefined
);
eq('the watermark advances to the newly merged row', sync.lastSyncedAt.value, skewMissedStamp);
check(
  'no empty delta ever pushed the watermark into the future',
  sync.lastSyncedAt.value < new Date().toISOString()
);

// An empty delta after the shim is in place must not have written "now" either.
const beforeFinalEmpty = sync.lastSyncedAt.value;
remoteRows = { bookmarks: [], tags: [], collections: [], bookmark_tags: [] };
await sync.pullRemoteChanges();
eq('repeated empty deltas are inert', sync.lastSyncedAt.value, beforeFinalEmpty);

/* -------------------------------------------------------------------------- */
/* RACE-01: the guest migration is serialized behind an in-flight flush       */
/* -------------------------------------------------------------------------- */

const GUEST_ID = syncModule.OFFLINE_ANONYMOUS_USER_ID;

// A delivery that stays in flight until the test releases it, so the migration
// is forced to contend with a running flush instead of racing it.
let releaseDelivery = () => {};
const deliveryGate = new Promise((resolve) => {
  releaseDelivery = resolve;
});

supabase.from = (table) => {
  const query = buildQuery(table);
  return {
    ...query,
    upsert: async (payload, options) => {
      await deliveryGate;
      return query.upsert(payload, options);
    }
  };
};

const raceStamp = new Date().toISOString();
await db.bookmarks.add(localBookmark({ id: 'bm-race', user_id: GUEST_ID }));
await db.sync_queue.add({
  id: 'queue-race',
  table_name: 'bookmarks',
  record_id: 'bm-race',
  action: 'INSERT',
  payload: { id: 'bm-race', user_id: GUEST_ID, title: 'Race probe' },
  created_at: raceStamp,
  attempts: 0
});

const blockedFlush = sync.processSyncQueue();

// A guest payload the running flush will skip (it is parked past the retry
// ceiling), so it is still in the outbox when the migration gets the mutex. Its
// owner is therefore only correct if the rewrite ran to completion.
await db.sync_queue.add({
  id: 'queue-race-parked',
  table_name: 'bookmarks',
  record_id: 'bm-race-parked',
  action: 'INSERT',
  payload: { id: 'bm-race-parked', user_id: GUEST_ID, title: 'Parked guest capture' },
  created_at: new Date(Date.now() + 1_000).toISOString(),
  attempts: MAX_RETRY_ATTEMPTS
});

let migrationSettled = false;
const migration = syncModule.reassignAnonymousUserId('verify-user').then((count) => {
  migrationSettled = true;
  return count;
});

// Ample time for an unsynchronized migration to commit underneath the flush.
await new Promise((resolve) => setTimeout(resolve, 25));
check('the migration waits for the in-flight flush', migrationSettled === false);

releaseDelivery();
const raceMigrated = await migration;
await blockedFlush;

check('the migration completes once the flush drains', migrationSettled === true);
check('the guest replica was re-owned after the flush', raceMigrated >= 2);
eq('the migrated row carries the new owner', (await db.bookmarks.get('bm-race'))?.user_id, 'verify-user');
eq(
  'a payload still queued for delivery is re-owned too',
  (await db.sync_queue.get('queue-race-parked'))?.payload.user_id,
  'verify-user'
);

supabase.from = (table) => buildQuery(table);

/* -------------------------------------------------------------------------- */

await server.close();
Object.defineProperty(globalThis, 'navigator', originalNavigator);
supabase.from = originalFrom;

console.log(`verify-sync: ${passed} checks passed, ${failures.length} failed`);
if (failures.length > 0) {
  failures.forEach((failure) => console.error(`  FAIL: ${failure}`));
  process.exit(1);
}
