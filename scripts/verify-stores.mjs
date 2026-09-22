/**
 * Store + persistence verification — `pnpm run verify:stores`.
 *
 * Boots the real Dexie schema and the real Pinia stores against a spec-compliant
 * in-memory IndexedDB (`fake-indexeddb`), then drives them through the flows the
 * UI performs: capture, tag, favorite, archive, trash, restore, permanent delete,
 * batch operations, collections and the search scopes.
 *
 * Two invariants are asserted throughout:
 *  1. every local mutation is reflected in Dexie *and* queued in the outbox with
 *     the correct action, table and payload;
 *  2. nothing local-only ever leaks into a payload destined for Postgres.
 *
 * The suite never touches the network: with no Supabase credentials configured,
 * the sync engine stays in local-only mode and never flushes the outbox.
 */
import { createServer } from 'vite';
import { createPinia, setActivePinia } from 'pinia';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';

// Must be installed before Dexie is imported anywhere.
globalThis.indexedDB = new IDBFactory();
globalThis.IDBKeyRange = IDBKeyRange;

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

setActivePinia(createPinia());

const { db } = await server.ssrLoadModule('/src/composables/useDexieStore.ts');
const { useBookmarkStore } = await server.ssrLoadModule('/src/stores/useBookmarkStore.ts');
const { useTagStore, InvalidTagNameError } = await server.ssrLoadModule('/src/stores/useTagStore.ts');
const { prepareRemotePayload } = await server.ssrLoadModule('/src/composables/useSupabaseSync.ts');

const originalGetRandomValues = globalThis.crypto.getRandomValues.bind(globalThis.crypto);

const bookmarks = useBookmarkStore();
const tags = useTagStore();

/** Collects outbox entries for one record. */
async function outboxFor(recordId) {
  return db.sync_queue.where('record_id').equals(recordId).toArray();
}

async function outboxActions() {
  const items = await db.sync_queue.toArray();
  return items.map((item) => `${item.table_name}:${item.action}`).sort();
}

async function pivotIdsFor(bookmarkId) {
  const pivots = await db.bookmark_tags.where('bookmark_id').equals(bookmarkId).toArray();
  return pivots.map((pivot) => pivot.tag_id).sort();
}

/* ------------------------------ Schema shape ------------------------------ */

const queueSchema = db.sync_queue.schema.indexes.map((index) => index.name);
check(
  'outbox primary key is the mutation id',
  db.sync_queue.schema.primKey.name === 'id' || String(db.sync_queue.schema.primKey.keyPath) === 'id'
);
check('outbox indexes attempts for retry queries', queueSchema.includes('attempts'));
check('v2 migration added the backoff index', queueSchema.includes('next_attempt_at'));

await db.open();
check('database opens with the declared schema', db.isOpen());

/* ------------------------------ Empty library ---------------------------- */

await bookmarks.loadAll();
eq('empty library loads', bookmarks.bookmarks.length, 0);
eq('empty library has no collections', bookmarks.collections.length, 0);
eq('empty counts', bookmarks.counts, {
  all: 0,
  favorites: 0,
  trash: 0,
  archived: 0,
  unsorted: 0,
  byCollection: {}
});
check('no load error on an empty library', bookmarks.loadError === null);

/* --------------------------------- Tags ---------------------------------- */

const vueTag = await tags.createTag('Vue');
eq('tag name is stored as given', vueTag.name, 'Vue');
check('tag receives a palette color', vueTag.color.startsWith('#'));

const sameTag = await tags.createTag('  #vue  ');
eq('tag creation is case-insensitive and idempotent', sameTag.id, vueTag.id);
eq('tag list holds one tag', tags.tags.length, 1);

const tsTag = await tags.createTag('typescript');
eq('second tag is distinct', tsTag.id !== vueTag.id, true);
eq('tags are sorted alphabetically', tags.sortedTags.map((tag) => tag.name), ['typescript', 'Vue']);

let invalidNameError = null;
try {
  await tags.createTag('   ');
} catch (error) {
  invalidNameError = error;
}
check('blank tag names are rejected', invalidNameError instanceof InvalidTagNameError);

let tooLongError = null;
try {
  await tags.createTag('x'.repeat(41));
} catch (error) {
  tooLongError = error;
}
check('over-long tag names are rejected', tooLongError instanceof InvalidTagNameError);

let duplicateError = null;
try {
  await tags.renameTag(tsTag.id, 'vue');
} catch (error) {
  duplicateError = error;
}
check('renaming onto an existing tag is rejected', duplicateError instanceof InvalidTagNameError);

/* ------------------------------ Add bookmark ----------------------------- */

const firstId = await bookmarks.addBookmark({
  url: 'https://github.com/vuejs/core',
  title: 'vuejs/core',
  description: 'The progressive framework',
  domain: 'github.com',
  favicon_url: 'https://www.google.com/s2/favicons?domain=github.com&sz=128',
  cover_image_url: null,
  collection_id: null,
  tag_ids: [vueTag.id]
});

eq('bookmark count', bookmarks.bookmarks.length, 1);
eq('new bookmark is marked pending insert', bookmarks.bookmarks[0].sync_status, 'pending_insert');
eq('new bookmark joins its tags', bookmarks.findById(firstId).tags.map((tag) => tag.name), ['Vue']);
check('new bookmark resolves its collection to null', bookmarks.findById(firstId).collection === null);

const actionsAfterCapture = await outboxActions();
check('bookmark insert is queued', actionsAfterCapture.includes('bookmarks:INSERT'));
check('tag assignment insert is queued', actionsAfterCapture.includes('bookmark_tags:INSERT'));

const storedBookmark = await db.bookmarks.get(firstId);
check('bookmark is persisted in IndexedDB', storedBookmark !== undefined);
await tags.refreshUsage();
eq('tag usage counts the bookmark', tags.usage[vueTag.id], 1);

/* ------------------------- Payload boundary hygiene ---------------------- */

const dirtyPayload = prepareRemotePayload({
  id: 'x',
  title: 'kept',
  sync_status: 'pending_insert',
  last_synced_at: '2026-01-01T00:00:00.000Z'
});
eq('local-only columns are stripped from remote payloads', Object.keys(dirtyPayload).sort(), ['id', 'title']);

/* ------------------------------ State changes ---------------------------- */

await bookmarks.toggleFavorite(firstId);
check('favorite toggles on', bookmarks.findById(firstId).is_favorite === true);
await bookmarks.toggleFavorite(firstId);
check('favorite toggles off', bookmarks.findById(firstId).is_favorite === false);
await bookmarks.toggleFavorite(firstId);

const favoriteUpdates = (await outboxFor(firstId)).filter((item) => item.action === 'UPDATE');
const favoritePayloads = favoriteUpdates.map((item) => item.payload);
check('each favorite toggle is queued', favoriteUpdates.length === 3);
check(
  'update payloads record both favourite states',
  favoritePayloads.some((payload) => payload.is_favorite === true) &&
    favoritePayloads.some((payload) => payload.is_favorite === false)
);
check(
  'every update payload is timestamped',
  favoritePayloads.every((payload) => typeof payload.updated_at === 'string')
);
check(
  'update payloads omit unrelated columns',
  favoritePayloads.every((payload) => payload.title === undefined)
);

await bookmarks.updateBookmark(firstId, {
  title: 'Vue core repository',
  description: 'Updated description',
  note: 'Read the reactivity guide',
  collection_id: null
});
check('metadata patch is applied', bookmarks.findById(firstId).title === 'Vue core repository');
check('note is stored', bookmarks.findById(firstId).note === 'Read the reactivity guide');

/* -------------------------------- Tag diff ------------------------------- */

await bookmarks.setBookmarkTags(firstId, [tsTag.id]);
eq('tags are replaced, not merged', await pivotIdsFor(firstId), [tsTag.id]);
eq(
  'pivot removal and insertion are queued',
  (await outboxActions()).filter((action) => action.startsWith('bookmark_tags')).length,
  3
);

await tags.refreshUsage();
eq('usage moves to the new tag', tags.usage[tsTag.id], 1);
check('old tag usage dropped', tags.usage[vueTag.id] === undefined);

/* --------------------------------- Trash --------------------------------- */

await bookmarks.setTrashState(firstId, true);
check('bookmark is in the trash', bookmarks.findById(firstId).is_trash === true);
eq('trashing preserves tag associations', await pivotIdsFor(firstId), [tsTag.id]);
eq('trash count reflects it', bookmarks.counts.trash, 1);
eq('all count excludes trash', bookmarks.counts.all, 0);

await tags.refreshUsage();
check('trashed bookmarks stop counting toward tag usage', tags.usage[tsTag.id] === undefined);

await bookmarks.setTrashState(firstId, false);
check('restoring brings the bookmark back', bookmarks.findById(firstId).is_trash === false);
eq('restored tags survive', bookmarks.findById(firstId).tags.map((tag) => tag.name), ['typescript']);

await bookmarks.setArchiveState(firstId, true);
check('archive flag is set', bookmarks.findById(firstId).is_archived === true);
eq('archived items leave the default scope', bookmarks.filteredBookmarks.length, 0);
await bookmarks.setArchiveState(firstId, false);

/* ----------------------------- Search scopes ----------------------------- */

await bookmarks.addBookmark({
  url: 'https://svelte.dev/docs',
  title: 'Svelte docs',
  description: 'Cybernetically enhanced web apps',
  domain: 'svelte.dev',
  favicon_url: null,
  cover_image_url: null,
  collection_id: null,
  tag_ids: [vueTag.id]
});

eq('two live bookmarks', bookmarks.counts.all, 2);

bookmarks.setScope({ kind: 'favorites' });
eq('favorites scope keeps only favorites', bookmarks.filteredBookmarks.map((b) => b.id), [firstId]);

bookmarks.setScope({ kind: 'trash' });
eq('trash scope is empty again', bookmarks.filteredBookmarks.length, 0);

bookmarks.setScope({ kind: 'all' });
eq('all scope ignores archived and trashed', bookmarks.filteredBookmarks.length, 2);

bookmarks.setSearchQuery('#typescript');
eq('tag operator filters the stream', bookmarks.filteredBookmarks.map((b) => b.id), [firstId]);
bookmarks.setSearchQuery('site:svelte');
eq('site operator filters by domain', bookmarks.filteredBookmarks.map((b) => b.domain), ['svelte.dev']);
bookmarks.setSearchQuery('reactivity');
eq('free text matches the note', bookmarks.filteredBookmarks.map((b) => b.id), [firstId]);
bookmarks.setSearchQuery('is:nonsense');
eq('unknown operator degrades to text search', bookmarks.filteredBookmarks.length, 0);
bookmarks.setSearchQuery('');
check('hasActiveSearch is false when idle', bookmarks.hasActiveSearch === false);

/* -------------------------------- Sorting -------------------------------- */

bookmarks.setSort('title_asc');
eq(
  'title sort is applied',
  bookmarks.filteredBookmarks.map((b) => b.title),
  ['Svelte docs', 'Vue core repository']
);
bookmarks.setSort('domain_asc');
eq('domain sort is applied', bookmarks.filteredBookmarks.map((b) => b.domain), ['github.com', 'svelte.dev']);
bookmarks.setSort('created_desc');

/* ------------------------------ Collections ------------------------------ */

const collection = await bookmarks.createCollection('Reading list');
check('collection is created', bookmarks.collections.some((item) => item.id === collection.id));
eq('collection insert is queued', (await outboxFor(collection.id)).map((i) => i.action), ['INSERT']);

let duplicateCollectionError = null;
try {
  await bookmarks.createCollection('reading LIST');
} catch (error) {
  duplicateCollectionError = error;
}
check('duplicate collection names are rejected', duplicateCollectionError instanceof Error);

await bookmarks.renameCollection(collection.id, 'Deep reading');
check('collection rename is applied', bookmarks.collections.find((c) => c.id === collection.id).name === 'Deep reading');

await bookmarks.updateCollectionAppearance(collection.id, { color: '#3b82f6', icon: 'book' });
const recolored = bookmarks.collections.find((c) => c.id === collection.id);
check('collection appearance is applied', recolored.color === '#3b82f6' && recolored.icon === 'book');

await bookmarks.updateBookmark(firstId, { collection_id: collection.id });
eq('bookmark moves into the collection', bookmarks.counts.byCollection[collection.id], 1);

bookmarks.setScope({ kind: 'collection', id: collection.id });
eq('collection scope shows its bookmarks', bookmarks.filteredBookmarks.map((b) => b.id), [firstId]);
bookmarks.setScope({ kind: 'unsorted' });
eq('unsorted scope shows uncollected bookmarks', bookmarks.filteredBookmarks.map((b) => b.domain), ['svelte.dev']);
bookmarks.setScope({ kind: 'all' });

/* ------------------------------ Batch engine ----------------------------- */

bookmarks.selectAllVisible();
eq('select all selects the visible stream', bookmarks.selectedIds.size, 2);
check('all visible selected flag', bookmarks.allVisibleSelected === true);

bookmarks.invertSelection();
eq('invert clears a full selection', bookmarks.selectedIds.size, 0);

bookmarks.selectAllVisible();
await bookmarks.bulkAddTags([vueTag.id]);
eq('bulk tagging clears the selection', bookmarks.selectedIds.size, 0);
await bookmarks.loadBookmarks();
check(
  'bulk tagging applied to every bookmark',
  bookmarks.bookmarks.every((bookmark) => bookmark.tags.some((tag) => tag.name === 'Vue'))
);

bookmarks.selectAllVisible();
await bookmarks.bulkFavorite();
check('bulk favorite applied', bookmarks.bookmarks.every((bookmark) => bookmark.is_favorite));

bookmarks.selectAllVisible();
await bookmarks.bulkArchive();
check('bulk archive applied', bookmarks.bookmarks.every((bookmark) => bookmark.is_archived));
eq('archived items are hidden from the default stream', bookmarks.filteredBookmarks.length, 0);

// Archived items are outside the default scope, so trash them from their own scope.
bookmarks.setScope({ kind: 'archived' });
bookmarks.selectAllVisible();
eq('archived scope exposes every archived bookmark', bookmarks.selectedIds.size, 2);
await bookmarks.bulkTrash();
check('bulk trash applied', bookmarks.bookmarks.every((bookmark) => bookmark.is_trash));
eq('everything is in the trash', bookmarks.counts.trash, 2);
eq('trashing empties the archived scope', bookmarks.counts.archived, 0);

bookmarks.setScope({ kind: 'trash' });
bookmarks.selectAllVisible();
await bookmarks.bulkRestore();
check('bulk restore applied', bookmarks.bookmarks.every((bookmark) => !bookmark.is_trash));
bookmarks.setScope({ kind: 'all' });
eq('restored bookmarks return to the default stream', bookmarks.filteredBookmarks.length, 2);

/* --------------------------- Collections removal ------------------------- */

await bookmarks.deleteCollection(collection.id);
check('collection is deleted', !bookmarks.collections.some((c) => c.id === collection.id));
check(
  'bookmarks of a deleted collection become unsorted',
  bookmarks.bookmarks.every((bookmark) => bookmark.collection_id === null)
);
const collectionActions = (await outboxFor(collection.id)).map((item) => item.action);
check('collection insert was queued', collectionActions.includes('INSERT'));
check('collection delete is queued', collectionActions.includes('DELETE'));

/* ---------------------------- Permanent delete --------------------------- */

const secondBookmark = bookmarks.bookmarks.find((bookmark) => bookmark.id !== firstId);
await bookmarks.deleteForever(secondBookmark.id);
check('permanently deleted bookmark is gone', bookmarks.findById(secondBookmark.id) === undefined);
eq('its tag pivots are purged', await pivotIdsFor(secondBookmark.id), []);
const deleteQueue = await db.sync_queue.toArray();
check(
  'permanent delete queues the remote bookmark delete',
  deleteQueue.some(
    (item) =>
      item.table_name === 'bookmarks' &&
      item.record_id === secondBookmark.id &&
      item.action === 'DELETE'
  )
);
check(
  'permanent delete queues the remote pivot deletes',
  deleteQueue.some(
    (item) =>
      item.table_name === 'bookmark_tags' &&
      item.record_id.startsWith(`${secondBookmark.id}:`) &&
      item.action === 'DELETE'
  )
);

/* ------------------------------ Tag deletion ----------------------------- */

await tags.deleteTag(tsTag.id);
check('tag is deleted', !tags.tags.some((tag) => tag.id === tsTag.id));
eq('only the deleted tag associations are purged', await pivotIdsFor(firstId), [vueTag.id].sort());
check(
  'no surviving association references the deleted tag',
  (await db.bookmark_tags.toArray()).every((pivot) => pivot.tag_id !== tsTag.id)
);
const tagActions = (await outboxFor(tsTag.id)).map((item) => item.action);
check('tag insert was queued', tagActions.includes('INSERT'));
check('tag delete is queued', tagActions.includes('DELETE'));
check(
  'tag deletion also queues its association removals',
  (await db.sync_queue.toArray()).some(
    (item) => item.table_name === 'bookmark_tags' && item.action === 'DELETE'
  )
);

/* ------------------------------ Reload fidelity -------------------------- */

await bookmarks.loadBookmarks();
eq('reloaded stream matches the database', bookmarks.bookmarks.length, await db.bookmarks.count());

const persisted = await db.bookmarks.get(firstId);
check('persisted rows carry replication metadata', typeof persisted.sync_status === 'string');
check('pending rows have no sync timestamp yet', persisted.last_synced_at === null);

/* ---------------------- Atomic capture and batching (DATA-04) ------------ */

const atomicId = await bookmarks.addBookmark({
  url: 'https://example.com/atomic',
  title: 'Atomic capture',
  description: '',
  domain: 'example.com',
  favicon_url: null,
  cover_image_url: null,
  collection_id: null,
  // A repeated tag id would collide on the composite pivot key.
  tag_ids: [vueTag.id, vueTag.id, vueTag.id]
});

eq('repeated tag ids collapse into one assignment', await pivotIdsFor(atomicId), [vueTag.id].sort());

const atomicQueue = await outboxFor(atomicId);
eq(
  'a capture stages exactly one bookmark insert',
  atomicQueue.filter((item) => item.table_name === 'bookmarks' && item.action === 'INSERT').length,
  1
);
// Pivot entries are keyed `bookmarkId:tagId`, so they are matched by prefix.
const atomicPivotInserts = (await db.sync_queue.toArray()).filter(
  (item) =>
    item.table_name === 'bookmark_tags' &&
    item.action === 'INSERT' &&
    item.record_id.startsWith(`${atomicId}:`)
);
eq('a capture stages exactly one insert per distinct tag', atomicPivotInserts.length, 1);
check(
  'the bookmark row and its assignments are committed together',
  (await db.bookmarks.get(atomicId)) !== undefined && (await pivotIdsFor(atomicId)).length === 1
);

bookmarks.setScope({ kind: 'all' });
bookmarks.selectAllVisible();
const bulkTargets = bookmarks.selectedIds.size;
const queueBeforeBulk = await db.sync_queue.count();
await bookmarks.bulkFavorite();
const queueAfterBulk = await db.sync_queue.count();

check('a bulk action covers the whole selection', bulkTargets >= 2, String(bulkTargets));
eq(
  'a bulk action stages exactly one mutation per bookmark',
  queueAfterBulk - queueBeforeBulk,
  bulkTargets
);
check('a bulk action clears its selection', bookmarks.selectedIds.size === 0);

/* -------------------- DATA-06: deletion staging is atomic ---------------- */

/**
 * Runs `operation` with outbox staging forced to fail.
 *
 * This is what proves the staging happens *inside* the delete's transaction: if
 * the outbox write were still a follow-up step, the local rows would already be
 * gone when it failed and nothing could bring them back.
 */
async function withFailingOutbox(operation) {
  const table = db.sync_queue;
  table.add = () => Promise.reject(new Error('outbox unavailable (simulated)'));

  let thrown = null;
  try {
    await operation();
  } catch (error) {
    thrown = error;
  } finally {
    delete table.add;
  }

  return thrown;
}

/** Captures a throwaway bookmark owned by `collectionId`, tagged with `tagIds`. */
async function captureProbe(label, collectionId, tagIds) {
  return bookmarks.addBookmark({
    url: `https://example.com/${label}`,
    title: `Probe ${label}`,
    description: '',
    domain: 'example.com',
    favicon_url: null,
    cover_image_url: null,
    collection_id: collectionId,
    tag_ids: tagIds
  });
}

const deleteTag = await tags.createTag('delete-probe');
const deleteProbeId = await captureProbe('delete-probe', null, [deleteTag.id]);

await bookmarks.deleteForever(deleteProbeId);
check('permanently deleted rows are gone from Dexie', (await db.bookmarks.get(deleteProbeId)) === undefined);
eq('its assignments are purged', await pivotIdsFor(deleteProbeId), []);
const deleteProbeOutbox = await db.sync_queue.toArray();
check(
  'the bookmark delete and its assignment deletes are staged together',
  deleteProbeOutbox.some(
    (item) =>
      item.table_name === 'bookmarks' &&
      item.record_id === deleteProbeId &&
      item.action === 'DELETE'
  ) &&
    deleteProbeOutbox.some(
      (item) =>
        item.table_name === 'bookmark_tags' &&
        item.record_id.startsWith(`${deleteProbeId}:`) &&
        item.action === 'DELETE'
    )
);

// Failure path: a staging failure must roll the local removal back.
const rollbackId = await captureProbe('rollback', null, [deleteTag.id]);
const deleteFailure = await withFailingOutbox(() => bookmarks.deleteForever(rollbackId));
check('a failed delete staging surfaces the failure', deleteFailure !== null);
check('the bookmark survives a failed staging', (await db.bookmarks.get(rollbackId)) !== undefined);
eq('its assignments survive too', await pivotIdsFor(rollbackId), [deleteTag.id]);

const rollbackTag = await tags.createTag('rollback-tag');
await bookmarks.setBookmarkTags(rollbackId, [deleteTag.id, rollbackTag.id]);
const tagFailure = await withFailingOutbox(() => tags.deleteTag(rollbackTag.id));
check('a failed tag staging surfaces the failure', tagFailure !== null);
check('the tag survives a failed staging', (await db.tags.get(rollbackTag.id)) !== undefined);
check(
  'its associations survive too',
  (await db.bookmark_tags.toArray()).some((pivot) => pivot.tag_id === rollbackTag.id)
);

const rollbackCollection = await bookmarks.createCollection('Rollback probe');
const rollbackChild = await bookmarks.createCollection('Rollback child', rollbackCollection.id);
await bookmarks.updateBookmark(rollbackId, { collection_id: rollbackCollection.id });

const collectionFailure = await withFailingOutbox(() => bookmarks.deleteCollection(rollbackCollection.id));
check('a failed collection staging surfaces the failure', collectionFailure !== null);
check(
  'the collection survives a failed staging',
  (await db.collections.get(rollbackCollection.id)) !== undefined
);
const survivor = await db.bookmarks.get(rollbackId);
check('its bookmarks keep their collection', survivor?.collection_id === rollbackCollection.id);
const childSurvivor = await db.collections.get(rollbackChild.id);
check('its child collections keep their parent', childSurvivor?.parent_id === rollbackCollection.id);

/* --------------------- CODE-02: prototype-safe counters ------------------ */

// Collection ids are client-minted UUIDs today, but the counter is keyed by
// whatever the replica holds. A stored id spelling an `Object.prototype` member
// must still count as data instead of colliding with an inherited key.
const protoId = await captureProbe('proto-key', '__proto__', []);
const ctorId = await captureProbe('ctor-key', 'constructor', []);
await bookmarks.loadBookmarks();

check(
  'collection counters are prototype-less',
  Object.getPrototypeOf(bookmarks.counts.byCollection) === null
);
eq('a __proto__ collection id is counted', bookmarks.counts.byCollection['__proto__'], 1);
eq('a constructor collection id is counted', bookmarks.counts.byCollection['constructor'], 1);
check(
  'the counter is a number, not an inherited member',
  typeof bookmarks.counts.byCollection['constructor'] === 'number'
);
eq(
  'the unsorted counter is unaffected',
  bookmarks.counts.unsorted,
  (await db.bookmarks.toArray()).filter((row) => row.collection_id === null && !row.is_trash && !row.is_archived).length
);

await db.bookmarks.bulkDelete([protoId, ctorId]);
await bookmarks.loadBookmarks();

/* ------------- DATA-09: metadata + tags commit as one unit ---------------- */

// Assignment mutations are keyed `bookmarkId:tagId`, so they are matched by
// prefix rather than through `outboxFor()`.
async function pivotOutboxFor(bookmarkId) {
  const items = await db.sync_queue.toArray();
  return items.filter(
    (item) => item.table_name === 'bookmark_tags' && item.record_id.startsWith(`${bookmarkId}:`)
  );
}

const compositeTagA = await tags.createTag('composite-a');
const compositeTagB = await tags.createTag('composite-b');
const compositeId = await captureProbe('composite', null, [compositeTagA.id]);

// The drawer save path: title/description/note/collection plus a tag-set
// replacement, all in one call. The capture already staged one assignment
// insert for `compositeTagA`, so the counts below are deltas.
const compositeBefore = (await outboxFor(compositeId)).length;
const pivotInsertsBefore = (await pivotOutboxFor(compositeId)).filter(
  (item) => item.action === 'INSERT'
).length;

await bookmarks.updateBookmarkAndTags(
  compositeId,
  { title: 'Composite title', description: 'Composite description', note: 'note', collection_id: null },
  [compositeTagA.id, compositeTagB.id]
);

const compositeRow = await db.bookmarks.get(compositeId);
eq('the metadata patch is applied', compositeRow.title, 'Composite title');
eq('the note is applied', compositeRow.note, 'note');
eq('the added tag is attached', await pivotIdsFor(compositeId), [compositeTagA.id, compositeTagB.id].sort());

const compositeQueue = await outboxFor(compositeId);
eq(
  'one save stages exactly one bookmark update',
  compositeQueue.filter((item) => item.table_name === 'bookmarks' && item.action === 'UPDATE').length,
  1
);
eq(
  'one save stages exactly one insert for the added tag',
  (await pivotOutboxFor(compositeId)).filter((item) => item.action === 'INSERT').length -
    pivotInsertsBefore,
  1
);
check(
  'the bookmark update and the assignment insert share one timestamp',
  compositeRow.updated_at ===
    compositeQueue.find((item) => item.table_name === 'bookmarks' && item.action === 'UPDATE')?.payload
      ?.updated_at
);
check('the save staged more than nothing', compositeQueue.length > compositeBefore);

// Removing a tag in the same call stages exactly one delete.
await bookmarks.updateBookmarkAndTags(compositeId, { title: 'Composite title 2' }, [compositeTagB.id]);
eq('the removed tag is detached', await pivotIdsFor(compositeId), [compositeTagB.id]);
eq(
  'the removal staged exactly one assignment delete',
  (await pivotOutboxFor(compositeId)).filter((item) => item.action === 'DELETE').length,
  1
);

// Saving the same state twice must not restage the unchanged assignments.
const assignmentMutationsBefore = (await pivotOutboxFor(compositeId)).length;
const stableQueue = (await outboxFor(compositeId)).length;
await bookmarks.updateBookmarkAndTags(compositeId, { title: 'Composite title 2' }, [compositeTagB.id]);
const assignmentMutationsAfter = (await pivotOutboxFor(compositeId)).length;
eq('an unchanged tag set stages no assignment mutations', assignmentMutationsAfter, assignmentMutationsBefore);
check('a repeated save still records its metadata update', (await outboxFor(compositeId)).length > stableQueue);

// Atomicity: a staging failure must roll back both halves of the save.
const atomicSaveId = await captureProbe('atomic-save', null, [compositeTagA.id]);
await bookmarks.loadBookmarks();
const atomicTitleBefore = (await db.bookmarks.get(atomicSaveId)).title;

const saveFailure = await withFailingOutbox(() =>
  bookmarks.updateBookmarkAndTags(atomicSaveId, { title: 'Never persisted' }, [compositeTagB.id])
);
check('a failed composite save surfaces the failure', saveFailure !== null);
eq(
  'the metadata change is rolled back',
  (await db.bookmarks.get(atomicSaveId)).title,
  atomicTitleBefore
);
eq('the tag change is rolled back too', await pivotIdsFor(atomicSaveId), [compositeTagA.id]);

// A save for a bookmark that no longer exists is a no-op, not an error.
const missingSave = await bookmarks.updateBookmarkAndTags('bm-does-not-exist', { title: 'x' }, []);
eq('saving a vanished bookmark is a no-op', missingSave, undefined);

/* ---------- CODE-03: bulk operations are scoped to the visible stream ----- */

// `setScope` and `setSearchQuery` drop the selection, so a bulk action cannot
// outlive the view it was made in.
await bookmarks.loadBookmarks();
bookmarks.setScope({ kind: 'all' });
bookmarks.selectAllVisible();
check('a scope change starts from a selection', bookmarks.selectedIds.size > 0);
bookmarks.setScope({ kind: 'favorites' });
eq('changing the scope clears the selection', bookmarks.selectedIds.size, 0);

bookmarks.setScope({ kind: 'all' });
bookmarks.selectAllVisible();
bookmarks.setSearchQuery('composite');
eq('changing the query clears the selection', bookmarks.selectedIds.size, 0);
bookmarks.setSearchQuery('');

// Defence in depth: even a selection that bypasses those two guards (a stale
// id, a programmatic toggle) cannot reach a row the stream is not rendering.
bookmarks.setScope({ kind: 'all' });
await bookmarks.loadBookmarks();
const visibleProbe = await captureProbe('visible-probe', null, []);
const hiddenProbe = await captureProbe('hidden-probe', null, []);
await bookmarks.loadBookmarks();
await bookmarks.setArchiveState(hiddenProbe, true);
await bookmarks.loadBookmarks();

bookmarks.setScope({ kind: 'all' });
const visibleIdsNow = bookmarks.visibleIds;
check('the archived probe is outside the default stream', !visibleIdsNow.includes(hiddenProbe));
check('the live probe is inside the default stream', visibleIdsNow.includes(visibleProbe));

bookmarks.toggleSelection(visibleProbe);
bookmarks.toggleSelection(hiddenProbe);
eq('both ids are selected', bookmarks.selectedIds.size, 2);

await bookmarks.bulkFavorite();
await bookmarks.loadBookmarks();
check(
  'a bulk action applies to the visible selection',
  (await db.bookmarks.get(visibleProbe)).is_favorite === true
);
check(
  'a bulk action never touches an id outside the stream',
  (await db.bookmarks.get(hiddenProbe)).is_favorite === false
);

// Selecting nothing visible is a no-op rather than an error.
bookmarks.setScope({ kind: 'all' });
bookmarks.clearSelection();
bookmarks.toggleSelection(hiddenProbe);
const queueBeforeNoop = await db.sync_queue.count();
await bookmarks.bulkFavorite();
eq('an entirely hidden selection stages nothing', await db.sync_queue.count(), queueBeforeNoop);

/* --------------------------- Identifier generation ----------------------- */

const { createUuid } = await server.ssrLoadModule('/src/utils/id.ts');
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

check('identifiers are version 4 UUIDs', UUID_V4.test(createUuid()));
check(
  'identifiers are unique across calls',
  new Set(Array.from({ length: 500 }, () => createUuid())).size === 500
);

// Plain HTTP deployments (self-hosted Supabase over a LAN address) have no
// `crypto.randomUUID`; the helper must still produce valid identifiers.
const cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
Object.defineProperty(globalThis, 'crypto', {
  value: { getRandomValues: (array) => originalGetRandomValues(array) },
  configurable: true
});
check('identifiers fall back to random bytes without randomUUID', UUID_V4.test(createUuid()));

Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
const lastResort = createUuid();
// DATA-01: the no-WebCrypto branch must still produce a canonical RFC 4122 v4
// UUID. The previous `id-<time>-<random>` shape was not valid `uuid` syntax, so
// Postgres rejected every row that used it during the very sync it was minted
// for — stranding the capture in the outbox forever.
check('identifiers stay v4 UUIDs without WebCrypto', UUID_V4.test(lastResort));
check(
  'fallback identifiers set the v4 version and variant nibbles',
  lastResort.charAt(14) === '4' && '89ab'.includes(lastResort.charAt(19)),
  lastResort
);
check('fallback identifiers are unique', lastResort !== createUuid());

if (cryptoDescriptor) {
  Object.defineProperty(globalThis, 'crypto', cryptoDescriptor);
}

/* --------------------------------- Report -------------------------------- */

await server.close();

console.log(`verify-stores: ${passed} checks passed, ${failures.length} failed`);
if (failures.length > 0) {
  failures.forEach((failure) => console.error(`  FAIL: ${failure}`));
  process.exit(1);
}
