<script setup lang="ts">
/**
 * SidebarCollections — navigation tree for the bookmark stream.
 *
 * Two groups: fixed system scopes (All, Unsorted, Favorites, Archived, Trash)
 * and the user's own collections, rendered as a nested tree by `parent_id`.
 * Every row shows a live counter sourced from the store, and user folders expose
 * an inline context menu for rename, recolour and delete.
 *
 * The component drives navigation through the store, so the same instance works
 * as a permanent desktop rail and as the mobile slide-out panel; it emits
 * `navigate` so the mobile shell can close the panel after a selection.
 */
import { computed, nextTick, ref } from 'vue';
import {
  Archive,
  Check,
  Folder,
  FolderPlus,
  Inbox,
  Palette,
  Pencil,
  Star,
  Trash,
  X
} from '@lucide/vue';
import UiDropdown from '@/components/ui/UiDropdown.vue';
import UiButton from '@/components/ui/UiButton.vue';
import { COLLECTION_COLOR_PALETTE, useBookmarkStore, type CollectionScope } from '@/stores/useBookmarkStore';
import type { LocalCollection } from '@/types/bookmark';
import type { DropdownAction } from '@/types/ui';

const emit = defineEmits<{
  /** A scope was selected; the mobile shell closes its panel. */
  navigate: [];
}>();

const bookmarkStore = useBookmarkStore();

/* -------------------------------- Tree model ------------------------------ */

interface CollectionNode {
  collection: LocalCollection;
  depth: number;
}

/**
 * Flattens the collection tree depth-first. A visited set guards against a
 * corrupted parent chain creating an infinite walk.
 */
const collectionTree = computed<CollectionNode[]>(() => {
  const byParent = new Map<string | null, LocalCollection[]>();

  for (const collection of bookmarkStore.collections) {
    const key = collection.parent_id;
    const bucket = byParent.get(key);
    if (bucket) {
      bucket.push(collection);
    } else {
      byParent.set(key, [collection]);
    }
  }

  const sortByName = (items: LocalCollection[]): LocalCollection[] =>
    [...items].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

  const nodes: CollectionNode[] = [];
  const visited = new Set<string>();

  const walk = (parentId: string | null, depth: number): void => {
    for (const collection of sortByName(byParent.get(parentId) ?? [])) {
      if (visited.has(collection.id)) continue;
      visited.add(collection.id);
      nodes.push({ collection, depth });
      walk(collection.id, depth + 1);
    }
  };

  walk(null, 0);
  return nodes;
});

/** Scopes are compared by identity of their kind (and id for collections). */
function isScopeActive(scope: CollectionScope): boolean {
  const active = bookmarkStore.activeScope;
  if (active.kind !== scope.kind) return false;
  if (active.kind === 'collection' && scope.kind === 'collection') {
    return active.id === scope.id;
  }
  return true;
}

function selectScope(scope: CollectionScope): void {
  bookmarkStore.setScope(scope);
  emit('navigate');
}

/* ------------------------------ System scopes ----------------------------- */

interface SystemScope {
  scope: CollectionScope;
  label: string;
  icon: typeof Folder;
  count: number;
  iconClass: string;
}

const systemScopes = computed<SystemScope[]>(() => [
  {
    scope: { kind: 'all' },
    label: 'All bookmarks',
    icon: Inbox,
    count: bookmarkStore.counts.all,
    iconClass: 'text-zinc-500'
  },
  {
    scope: { kind: 'unsorted' },
    label: 'Unsorted',
    icon: Folder,
    count: bookmarkStore.counts.unsorted,
    iconClass: 'text-zinc-500'
  },
  {
    scope: { kind: 'favorites' },
    label: 'Favorites',
    icon: Star,
    count: bookmarkStore.counts.favorites,
    iconClass: 'text-amber-500'
  },
  {
    scope: { kind: 'archived' },
    label: 'Archived',
    icon: Archive,
    count: bookmarkStore.counts.archived,
    iconClass: 'text-zinc-400'
  },
  {
    scope: { kind: 'trash' },
    label: 'Trash',
    icon: Trash,
    count: bookmarkStore.counts.trash,
    iconClass: 'text-zinc-400'
  }
]);

/* ----------------------------- Collection CRUD ---------------------------- */

const isCreating = ref<boolean>(false);
const newCollectionName = ref<string>('');
const createError = ref<string | null>(null);
const newCollectionInput = ref<HTMLInputElement | null>(null);

const renamingId = ref<string | null>(null);
const renameDraft = ref<string>('');
const renameError = ref<string | null>(null);
const renameInput = ref<HTMLInputElement | null>(null);

/** Which collection currently shows its colour palette. */
const paletteId = ref<string | null>(null);

async function beginCreate(): Promise<void> {
  isCreating.value = true;
  createError.value = null;
  newCollectionName.value = '';
  await nextTick();
  newCollectionInput.value?.focus();
}

async function submitCreate(): Promise<void> {
  const name = newCollectionName.value.trim();
  if (name.length === 0) {
    isCreating.value = false;
    return;
  }

  try {
    const created = await bookmarkStore.createCollection(name);
    isCreating.value = false;
    newCollectionName.value = '';
    createError.value = null;
    selectScope({ kind: 'collection', id: created.id });
  } catch (error: unknown) {
    createError.value = error instanceof Error ? error.message : 'Unable to create the collection.';
  }
}

async function beginRename(collection: LocalCollection): Promise<void> {
  renamingId.value = collection.id;
  renameDraft.value = collection.name;
  renameError.value = null;
  await nextTick();
  renameInput.value?.focus();
  renameInput.value?.select();
}

async function submitRename(): Promise<void> {
  const id = renamingId.value;
  if (!id) return;

  const name = renameDraft.value.trim();
  if (name.length === 0) {
    renamingId.value = null;
    return;
  }

  try {
    await bookmarkStore.renameCollection(id, name);
    renamingId.value = null;
    renameError.value = null;
  } catch (error: unknown) {
    renameError.value = error instanceof Error ? error.message : 'Unable to rename the collection.';
  }
}

const pendingDeletion = ref<LocalCollection | null>(null);

async function confirmDelete(): Promise<void> {
  const target = pendingDeletion.value;
  if (!target) return;

  await bookmarkStore.deleteCollection(target.id);
  pendingDeletion.value = null;

  if (isScopeActive({ kind: 'collection', id: target.id })) {
    selectScope({ kind: 'all' });
  }
}

async function applyColor(id: string, color: string): Promise<void> {
  await bookmarkStore.updateCollectionAppearance(id, { color });
  paletteId.value = null;
}

function collectionActions(collection: LocalCollection): DropdownAction[] {
  return [
    { id: 'rename', label: 'Rename', icon: Pencil },
    { id: 'color', label: 'Change color', icon: Palette },
    { id: 'delete', label: 'Delete collection', icon: Trash, tone: 'danger', separated: true }
  ];
}

function handleCollectionAction(collection: LocalCollection, actionId: string): void {
  switch (actionId) {
    case 'rename':
      void beginRename(collection);
      break;
    case 'color':
      paletteId.value = paletteId.value === collection.id ? null : collection.id;
      break;
    case 'delete':
      pendingDeletion.value = collection;
      break;
    default:
      break;
  }
}

/** Number of bookmarks in one collection, from the store's counters. */
function collectionCount(id: string): number {
  return bookmarkStore.counts.byCollection[id] ?? 0;
}
</script>

<template>
  <nav class="flex flex-col h-full min-h-0" aria-label="Collections">
    <!-- System scopes -->
    <ul class="px-2 py-2 space-y-0.5">
      <li v-for="entry in systemScopes" :key="entry.label">
        <button
          type="button"
          class="w-full flex items-center gap-2.5 min-h-11 md:min-h-9 px-2.5 rounded-lg text-sm text-left transition-colors"
          :class="
            isScopeActive(entry.scope)
              ? 'bg-zinc-100 dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 font-medium'
              : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-50 dark:hover:bg-zinc-800/60'
          "
          :aria-current="isScopeActive(entry.scope) ? 'true' : undefined"
          @click="selectScope(entry.scope)"
        >
          <component :is="entry.icon" class="w-4 h-4 shrink-0" :class="entry.iconClass" aria-hidden="true" />
          <span class="flex-1 truncate">{{ entry.label }}</span>
          <span class="text-[11px] tabular-nums text-zinc-400">{{ entry.count }}</span>
        </button>
      </li>
    </ul>

    <!-- User collections -->
    <div class="flex items-center justify-between px-4 pt-3 pb-1">
      <h2 class="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">Collections</h2>
      <UiButton size="icon" variant="ghost" aria-label="New collection" @click="beginCreate">
        <FolderPlus class="w-4 h-4" aria-hidden="true" />
      </UiButton>
    </div>

    <div class="flex-1 min-h-0 overflow-y-auto px-2 pb-3">
      <!-- Create form / error -->
      <form v-if="isCreating" class="px-1 py-1.5 space-y-1.5" @submit.prevent="submitCreate">
        <input
          ref="newCollectionInput"
          v-model="newCollectionName"
          type="text"
          maxlength="60"
          placeholder="Collection name"
          aria-label="New collection name"
          class="w-full min-h-11 px-2.5 py-1.5 text-sm rounded-lg border border-zinc-300 dark:border-zinc-600 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
          @keydown.escape="isCreating = false"
        />
        <p v-if="createError" class="text-[11px] text-red-600 dark:text-red-400" role="alert">
          {{ createError }}
        </p>
        <div class="flex items-center gap-1.5">
          <UiButton size="sm" variant="primary" class="flex-1" @click="submitCreate">
            <template #leading>
              <Check class="w-3.5 h-3.5" aria-hidden="true" />
            </template>
            Create
          </UiButton>
          <UiButton size="sm" variant="ghost" aria-label="Cancel new collection" @click="isCreating = false">
            <X class="w-4 h-4" aria-hidden="true" />
          </UiButton>
        </div>
      </form>

      <!-- Empty state -->
      <p
        v-if="collectionTree.length === 0 && !isCreating"
        class="px-3 py-2 text-xs text-zinc-500 dark:text-zinc-400"
      >
        No collections yet — create one to group your bookmarks.
      </p>

      <ul class="space-y-0.5">
        <li v-for="node in collectionTree" :key="node.collection.id" class="relative">
          <!-- Inline rename -->
          <form
            v-if="renamingId === node.collection.id"
            class="px-1 py-1 space-y-1"
            @submit.prevent="submitRename"
          >
            <input
              ref="renameInput"
              v-model="renameDraft"
              type="text"
              maxlength="60"
              :aria-label="`Rename ${node.collection.name}`"
              class="w-full min-h-11 px-2.5 py-1.5 text-sm rounded-lg border border-zinc-300 dark:border-zinc-600 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
              @keydown.escape="renamingId = null"
            />
            <p v-if="renameError" class="text-[11px] text-red-600 dark:text-red-400" role="alert">
              {{ renameError }}
            </p>
            <div class="flex items-center gap-1.5">
              <UiButton size="sm" variant="primary" class="flex-1" @click="submitRename">Save</UiButton>
              <UiButton
                size="sm"
                variant="ghost"
                aria-label="Cancel rename"
                @click="renamingId = null"
              >
                <X class="w-4 h-4" aria-hidden="true" />
              </UiButton>
            </div>
          </form>

          <div v-else class="group flex items-center gap-1">
            <button
              type="button"
              class="flex-1 flex items-center gap-2 min-h-11 md:min-h-9 px-2.5 rounded-lg text-sm text-left transition-colors"
              :class="
                isScopeActive({ kind: 'collection', id: node.collection.id })
                  ? 'bg-zinc-100 dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 font-medium'
                  : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-50 dark:hover:bg-zinc-800/60'
              "
              :style="{ paddingLeft: `${0.625 + node.depth * 0.75}rem` }"
              :aria-current="
                isScopeActive({ kind: 'collection', id: node.collection.id }) ? 'true' : undefined
              "
              @click="selectScope({ kind: 'collection', id: node.collection.id })"
            >
              <Folder
                class="w-4 h-4 shrink-0"
                :style="{ color: node.collection.color }"
                aria-hidden="true"
              />
              <span class="flex-1 truncate">{{ node.collection.name }}</span>
              <span class="text-[11px] tabular-nums text-zinc-400">
                {{ collectionCount(node.collection.id) }}
              </span>
            </button>

            <div class="shrink-0">
              <UiDropdown
                :items="collectionActions(node.collection)"
                :label="`Actions for ${node.collection.name}`"
                @select="(actionId) => handleCollectionAction(node.collection, actionId)"
              >
                <template #trigger>
                  <span
                    class="min-w-11 min-h-11 md:min-w-7 md:min-h-7 inline-flex items-center justify-center text-zinc-400"
                  >
                    <Palette class="w-3.5 h-3.5" aria-hidden="true" />
                  </span>
                </template>
              </UiDropdown>
            </div>
          </div>

          <!-- Colour palette -->
          <div
            v-if="paletteId === node.collection.id"
            class="absolute right-2 z-40 mt-1 p-1.5 flex flex-wrap gap-1.5 w-40 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 shadow-lg animate-pop-in"
          >
            <button
              v-for="color in COLLECTION_COLOR_PALETTE"
              :key="color"
              type="button"
              class="w-6 h-6 rounded-full border border-black/10 dark:border-white/20"
              :style="{ backgroundColor: color }"
              :aria-label="`Use color ${color}`"
              :aria-pressed="node.collection.color === color"
              @click="applyColor(node.collection.id, color)"
            />
          </div>
        </li>
      </ul>
    </div>

  </nav>

  <!-- Delete confirmation -->
  <Teleport to="body">
    <div
      v-if="pendingDeletion"
      class="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/45 backdrop-blur-xs"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="delete-collection-title"
      @click.self="pendingDeletion = null"
    >
      <div class="w-full max-w-sm p-5 rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 shadow-2xl">
        <h2 id="delete-collection-title" class="text-base font-semibold text-zinc-900 dark:text-zinc-100">
          Delete “{{ pendingDeletion.name }}”?
        </h2>
        <p class="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
          Its bookmarks are kept and become unsorted. Sub-collections move to the top level. This
          cannot be undone.
        </p>
        <div class="mt-4 flex items-center justify-end gap-2">
          <UiButton variant="ghost" @click="pendingDeletion = null">Cancel</UiButton>
          <UiButton variant="danger" @click="confirmDelete">Delete collection</UiButton>
        </div>
      </div>
    </div>
  </Teleport>
</template>
