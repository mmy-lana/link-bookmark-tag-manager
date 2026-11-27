<script setup lang="ts">
/**
 * DashboardView — the application shell.
 *
 * Layout contract (see the responsive matrix in the plan):
 *  - **< 768px (360/390/430)**: no permanent rail; the sidebar is an off-canvas
 *    sheet opened from the header, the stream is a single column, a bottom
 *    navigation bar and the floating bulk bar clear the home indicator.
 *  - **768px (tablet)**: two-column grid, sidebar still off-canvas.
 *  - **>= 1024px**: fixed 240px navigation rail, 3–5 column responsive grid,
 *    right-hand inspection drawer.
 *
 * Behaviour contract:
 *  - keyboard: `/` focuses search, `Esc` closes overlays, `Cmd/Ctrl+A` selects
 *    the visible stream, `n` opens the capture modal;
 *  - empty states: no bookmarks at all, no matches for the active query, and a
 *    local storage quota warning;
 *  - the stream renders grid, dense list or editorial headline layouts from one
 *    shared event contract.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import {
  Archive,
  ArrowUpDown,
  CircleUser,
  CloudOff,
  HardDrive,
  Inbox,
  Link2,
  Menu,
  Plus,
  RefreshCw,
  SearchX,
  Star,
  Trash,
  X
} from '@lucide/vue';
import UiBadge from '@/components/ui/UiBadge.vue';
import UiButton from '@/components/ui/UiButton.vue';
import UiDropdown from '@/components/ui/UiDropdown.vue';
import UiModal from '@/components/ui/UiModal.vue';
import UiSkeleton from '@/components/ui/UiSkeleton.vue';
import SearchTokenBar from '@/components/compound/SearchTokenBar.vue';
import ViewSwitcher from '@/components/compound/ViewSwitcher.vue';
import NetworkSyncPill from '@/components/compound/NetworkSyncPill.vue';
import BulkActionBar from '@/components/compound/BulkActionBar.vue';
import TagSelector from '@/components/compound/TagSelector.vue';
import SidebarCollections from '@/components/features/bookmarks/SidebarCollections.vue';
import SidebarTagCloud from '@/components/features/bookmarks/SidebarTagCloud.vue';
import BookmarkGridCard from '@/components/features/bookmarks/BookmarkGridCard.vue';
import BookmarkListRow from '@/components/features/bookmarks/BookmarkListRow.vue';
import BookmarkHeadline from '@/components/features/bookmarks/BookmarkHeadline.vue';
import BookmarkDrawer from '@/components/features/bookmarks/BookmarkDrawer.vue';
import UrlAddModal from '@/components/features/bookmarks/UrlAddModal.vue';
import { useBookmarkStore, type CollectionScope } from '@/stores/useBookmarkStore';
import { useTagStore, InvalidTagNameError } from '@/stores/useTagStore';
import { useSyncStore } from '@/stores/useSyncStore';
import { estimateLocalStorage, type StorageEstimate } from '@/composables/useDexieStore';
import { parseSearchQuery, summarizeSearchQuery } from '@/composables/useSearchEngine';
import { useResponsiveLayout } from '@/composables/useResponsiveLayout';
import { toastError, toastSuccess } from '@/composables/useToast';
import type { SortOption } from '@/types/bookmark';
import type { DropdownAction } from '@/types/ui';

const bookmarkStore = useBookmarkStore();
const tagStore = useTagStore();
const syncStore = useSyncStore();
const { isMobile } = useResponsiveLayout();

const searchBarRef = ref<InstanceType<typeof SearchTokenBar> | null>(null);

const isSidebarOpen = ref<boolean>(false);
const isAddModalOpen = ref<boolean>(false);
const isBulkTagModalOpen = ref<boolean>(false);
const bulkTagIds = ref<string[]>([]);
const storage = ref<StorageEstimate>({ usage: null, quota: null, ratio: null, isCritical: false });
const isStorageWarningDismissed = ref<boolean>(false);

/* ------------------------------- Data loading ------------------------------ */

onMounted(async () => {
  await bookmarkStore.loadAll();
  await syncStore.initialize();

  if (syncStore.isOnline && syncStore.isConfigured) {
    await syncStore.syncNow();
    await bookmarkStore.loadAll();
  }

  storage.value = await estimateLocalStorage();
});

/** Re-reads the quota after every write so the warning can appear/disappear. */
watch(
  () => bookmarkStore.bookmarks.length,
  async () => {
    storage.value = await estimateLocalStorage();
  }
);

/* --------------------------------- Sorting -------------------------------- */

const SORT_OPTIONS: { id: SortOption; label: string }[] = [
  { id: 'created_desc', label: 'Newest first' },
  { id: 'created_asc', label: 'Oldest first' },
  { id: 'title_asc', label: 'Title A–Z' },
  { id: 'domain_asc', label: 'Site A–Z' }
];

const sortActions = computed<DropdownAction[]>(() =>
  SORT_OPTIONS.map((option) => ({
    id: option.id,
    label: option.label,
    icon: bookmarkStore.activeSort === option.id ? Star : undefined
  }))
);

function handleSort(actionId: string): void {
  if (SORT_OPTIONS.some((option) => option.id === actionId)) {
    bookmarkStore.setSort(actionId as SortOption);
  }
}

/* ------------------------------ Scope heading ----------------------------- */

const scopeTitle = computed<string>(() => {
  const scope = bookmarkStore.activeScope;

  switch (scope.kind) {
    case 'favorites':
      return 'Favorites';
    case 'trash':
      return 'Trash';
    case 'archived':
      return 'Archived';
    case 'unsorted':
      return 'Unsorted';
    case 'collection':
      return (
        bookmarkStore.collections.find((collection) => collection.id === scope.id)?.name ??
        'Collection'
      );
    case 'all':
    default:
      return 'All bookmarks';
  }
});

/** A collection that disappeared while selected falls back to the full stream. */
watch(
  () => bookmarkStore.collections.length,
  () => {
    const scope = bookmarkStore.activeScope;
    if (
      scope.kind === 'collection' &&
      !bookmarkStore.collections.some((collection) => collection.id === scope.id)
    ) {
      bookmarkStore.setScope({ kind: 'all' });
    }
  }
);

const emptyState = computed<{ title: string; description: string; kind: 'library' | 'filter' }>(
  () => {
    if (bookmarkStore.hasActiveSearch) {
      const summary = summarizeSearchQuery(parseSearchQuery(bookmarkStore.searchQuery));
      return {
        kind: 'filter',
        title: 'No matches',
        description:
          summary.length > 0
            ? `Nothing matches ${summary}. Try removing a filter.`
            : 'No bookmark matches the current filters.'
      };
    }

    const scope = bookmarkStore.activeScope;
    if (scope.kind === 'trash') {
      return { kind: 'filter', title: 'Trash is empty', description: 'Deleted bookmarks appear here before being purged.' };
    }
    if (scope.kind === 'favorites') {
      return { kind: 'filter', title: 'No favorites yet', description: 'Star a bookmark to keep it here.' };
    }
    if (scope.kind === 'archived') {
      return { kind: 'filter', title: 'Nothing archived', description: 'Archived bookmarks are hidden from the main stream.' };
    }
    if (scope.kind === 'collection') {
      return { kind: 'filter', title: 'This collection is empty', description: 'Move bookmarks here or capture a new link.' };
    }

    return {
      kind: 'library',
      title: 'No bookmarks yet',
      description: 'Paste any link to save it. Titles, favicons and previews are fetched for you.'
    };
  }
);

/** Resets every filter and returns to the full library. */
function clearFilters(): void {
  bookmarkStore.setSearchQuery('');
  bookmarkStore.setScope({ kind: 'all' });
}

/* --------------------------- Keyboard shortcuts --------------------------- */

/** True when focus is inside a text field, so shortcuts must not hijack keys. */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function handleGlobalKeydown(event: KeyboardEvent): void {
  // `/` focuses search, matching the desktop keyboard model in the plan.
  if (event.key === '/' && !isTypingTarget(event.target)) {
    event.preventDefault();
    searchBarRef.value?.focusSearch();
    return;
  }

  // `n` opens the capture modal.
  if (event.key === 'n' && !isTypingTarget(event.target) && !event.metaKey && !event.ctrlKey) {
    event.preventDefault();
    isAddModalOpen.value = true;
    return;
  }

  // Cmd/Ctrl+A selects the visible stream instead of the whole document.
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a' && !isTypingTarget(event.target)) {
    event.preventDefault();
    bookmarkStore.selectAllVisible();
    return;
  }

  if (event.key === 'Escape') {
    if (isAddModalOpen.value) {
      isAddModalOpen.value = false;
      return;
    }
    if (isBulkTagModalOpen.value) {
      isBulkTagModalOpen.value = false;
      return;
    }
    if (isSidebarOpen.value) {
      isSidebarOpen.value = false;
      return;
    }
    bookmarkStore.clearSelection();
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleGlobalKeydown);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleGlobalKeydown);
});

/* ----------------------------- Shared handlers ---------------------------- */

/** Copies a link from any layout's menu and confirms with a toast. */
async function handleCopyLink(url: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(url);
    toastSuccess('Link copied to clipboard');
  } catch {
    toastError('Could not copy the link', 'Your browser blocked clipboard access.');
  }
}

function handleTagClick(tagName: string): void {
  if (tagName.length === 0) return;
  bookmarkStore.setSearchQuery(`#${tagName}`);
  isSidebarOpen.value = false;
}

async function handleMoveToCollection(collectionId: string | null): Promise<void> {
  await bookmarkStore.bulkMoveToCollection(collectionId);
}

/** Applies the batch tag selection chosen in the bulk modal. */
async function confirmBulkTags(): Promise<void> {
  if (bulkTagIds.value.length === 0) {
    isBulkTagModalOpen.value = false;
    return;
  }

  await bookmarkStore.bulkAddTags(bulkTagIds.value);
  bulkTagIds.value = [];
  isBulkTagModalOpen.value = false;
}

async function handleBulkTagCreate(name: string): Promise<void> {
  try {
    const tag = await tagStore.createTag(name);
    if (!bulkTagIds.value.includes(tag.id)) {
      bulkTagIds.value = [...bulkTagIds.value, tag.id];
    }
  } catch (error: unknown) {
    toastError(
      'Tag not created',
      error instanceof InvalidTagNameError || error instanceof Error
        ? error.message
        : 'Unable to create the tag.'
    );
  }
}

/* --------------------------- Mobile bottom nav ---------------------------- */

interface BottomNavItem {
  label: string;
  icon: typeof Inbox;
  scope: CollectionScope;
  count: number;
}

const bottomNavItems = computed<BottomNavItem[]>(() => [
  { label: 'All', icon: Inbox, scope: { kind: 'all' }, count: bookmarkStore.counts.all },
  { label: 'Favorites', icon: Star, scope: { kind: 'favorites' }, count: bookmarkStore.counts.favorites },
  { label: 'Archived', icon: Archive, scope: { kind: 'archived' }, count: bookmarkStore.counts.archived },
  { label: 'Trash', icon: Trash, scope: { kind: 'trash' }, count: bookmarkStore.counts.trash }
]);

/** A bottom-nav entry is active when its scope kind matches the active scope. */
function isNavActive(item: BottomNavItem): boolean {
  return bookmarkStore.activeScope.kind === item.scope.kind;
}

function handleBottomNav(item: BottomNavItem): void {
  bookmarkStore.setScope(item.scope);
}

/**
 * Phones show exactly one bottom surface: the navigation bar, or the bulk action
 * bar while a selection is active (which is why the bar needs no offset).
 */
const isBottomNavVisible = computed<boolean>(() => isMobile.value && !bookmarkStore.isSelectionActive);

/** Human-readable storage usage for the quota warning. */
const storageLabel = computed<string>(() => {
  const { usage, quota } = storage.value;
  if (usage === null || quota === null) return '';
  const toMb = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${toMb(usage)} of ${toMb(quota)} used`;
});
</script>

<template>
  <div class="flex h-dvh w-full overflow-hidden bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100">
    <!-- Desktop navigation rail (>= 1024px) -->
    <aside
      class="hidden lg:flex flex-col w-60 shrink-0 border-r border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/40 pt-safe"
      aria-label="Main navigation"
    >
      <div class="flex items-center gap-2 px-4 py-3.5 border-b border-zinc-100 dark:border-zinc-800">
        <div
          class="w-6 h-6 rounded-md bg-blue-600 text-white grid place-items-center text-xs font-bold"
          aria-hidden="true"
        >
          L
        </div>
        <span class="font-semibold text-sm tracking-tight flex-1">Linkbook</span>
        <RouterLink
          to="/auth"
          class="min-w-11 min-h-11 md:min-w-8 md:min-h-8 inline-flex items-center justify-center rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:text-zinc-100 dark:hover:bg-zinc-800"
          aria-label="Account and synchronization"
        >
          <CircleUser class="w-4 h-4" aria-hidden="true" />
        </RouterLink>
        <NetworkSyncPill variant="icon" />
      </div>

      <SidebarCollections @navigate="isSidebarOpen = false" />
      <SidebarTagCloud max-height-class="max-h-72" @navigate="isSidebarOpen = false" />
    </aside>

    <!-- Mobile off-canvas navigation -->
    <Teleport to="body">
      <Transition enter-active-class="animate-fade-in" leave-active-class="animate-fade-out">
        <div
          v-if="isSidebarOpen"
          class="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs lg:hidden"
          aria-hidden="true"
          @click="isSidebarOpen = false"
        />
      </Transition>

      <Transition enter-active-class="animate-drawer-left-in" leave-active-class="animate-drawer-left-out">
        <aside
          v-if="isSidebarOpen"
          class="fixed inset-y-0 left-0 z-50 flex flex-col w-[85%] max-w-xs bg-white dark:bg-zinc-900 border-r border-zinc-200 dark:border-zinc-800 shadow-2xl lg:hidden pt-safe"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation"
        >
          <div class="flex items-center gap-2 px-4 py-3 border-b border-zinc-100 dark:border-zinc-800">
            <span class="font-semibold text-sm flex-1">Navigation</span>
            <RouterLink
              to="/auth"
              class="min-w-11 min-h-11 inline-flex items-center justify-center rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:text-zinc-100 dark:hover:bg-zinc-800"
              aria-label="Account and synchronization"
              @click="isSidebarOpen = false"
            >
              <CircleUser class="w-5 h-5" aria-hidden="true" />
            </RouterLink>
            <UiButton size="icon" variant="ghost" aria-label="Close navigation" @click="isSidebarOpen = false">
              <X class="w-5 h-5" aria-hidden="true" />
            </UiButton>
          </div>

          <div class="flex-1 min-h-0 overflow-y-auto">
            <SidebarCollections @navigate="isSidebarOpen = false" />
            <SidebarTagCloud max-height-class="max-h-80" @navigate="isSidebarOpen = false" />
          </div>
        </aside>
      </Transition>
    </Teleport>

    <!-- Main column -->
    <div class="flex-1 flex flex-col min-w-0">
      <header
        class="shrink-0 border-b border-zinc-200 dark:border-zinc-800 bg-white/85 dark:bg-zinc-900/85 backdrop-blur-md pt-safe"
      >
        <div class="flex items-center gap-2 px-3 sm:px-4 py-2.5">
          <UiButton
            size="icon"
            variant="ghost"
            class="lg:hidden shrink-0"
            aria-label="Open navigation"
            @click="isSidebarOpen = true"
          >
            <Menu class="w-5 h-5" aria-hidden="true" />
          </UiButton>

          <div class="flex-1 min-w-0 max-w-3xl">
            <SearchTokenBar
              ref="searchBarRef"
              :model-value="bookmarkStore.searchQuery"
              @update:model-value="bookmarkStore.setSearchQuery"
            />
          </div>

          <div class="flex items-center gap-1.5 ml-auto shrink-0">
            <ViewSwitcher
              :model-value="bookmarkStore.activeViewMode"
              show-labels
              class="hidden sm:inline-flex"
              @update:model-value="bookmarkStore.setViewMode"
            />

            <UiDropdown :items="sortActions" label="Sort bookmarks" @select="handleSort">
              <template #trigger>
                <span
                  class="min-w-11 min-h-11 md:min-w-9 md:min-h-9 inline-flex items-center justify-center gap-1.5 px-1.5 rounded-lg text-zinc-500 dark:text-zinc-400"
                >
                  <ArrowUpDown class="w-4 h-4" aria-hidden="true" />
                </span>
              </template>
            </UiDropdown>

            <UiButton
              variant="primary"
              class="shrink-0"
              aria-label="Add bookmark"
              @click="isAddModalOpen = true"
            >
              <template #leading>
                <Plus class="w-4 h-4" aria-hidden="true" />
              </template>
              <span class="hidden sm:inline">Add</span>
            </UiButton>
          </div>
        </div>

        <!-- Offline banner -->
        <div
          v-if="!syncStore.isOnline"
          class="flex items-center gap-2 px-3 sm:px-4 py-2 bg-amber-50 dark:bg-amber-950/40 border-t border-amber-200 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-200"
          role="status"
        >
          <CloudOff class="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span class="flex-1">
            You are offline. Bookmarks are saved on this device and uploaded automatically later.
          </span>
        </div>

        <!-- Local storage quota warning -->
        <div
          v-if="storage.isCritical && !isStorageWarningDismissed"
          class="flex items-center gap-2 px-3 sm:px-4 py-2 bg-red-50 dark:bg-red-950/40 border-t border-red-200 dark:border-red-900 text-xs text-red-800 dark:text-red-200"
          role="alert"
        >
          <HardDrive class="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span class="flex-1">
            Local storage is almost full ({{ storageLabel }}). Delete bookmarks or empty the trash to
            keep saving offline.
          </span>
          <UiButton
            size="sm"
            variant="ghost"
            class="text-inherit"
            aria-label="Dismiss storage warning"
            @click="isStorageWarningDismissed = true"
          >
            Dismiss
          </UiButton>
        </div>
      </header>

      <!--
        Stream. UI-01: the bottom padding is fixed on phones instead of toggling
        with the bottom navigation. Selecting a bookmark swaps that bar for the
        bulk bar, and a padding swap in the same frame moved every row under the
        user's finger; the reserved space is therefore permanent below lg.
      -->
      <!-- tabindex: the scrollable region must stay keyboard-scrollable even
           when its content holds no focusable elements (axe scrollable-region-focusable). -->
      <main class="flex-1 min-h-0 overflow-y-auto px-3 sm:px-4 lg:px-6 pt-4 pb-24 lg:pb-6" tabindex="0">
        <div class="flex items-center justify-between gap-3 mb-3">
          <div class="flex items-center gap-2 min-w-0">
            <h1 class="text-sm font-semibold truncate">{{ scopeTitle }}</h1>
            <UiBadge variant="neutral" size="sm">{{ bookmarkStore.filteredBookmarks.length }}</UiBadge>
            <UiBadge v-if="bookmarkStore.hasActiveSearch" variant="accent" size="sm">filtered</UiBadge>
          </div>

          <div class="flex items-center gap-2 shrink-0">
            <NetworkSyncPill class="lg:hidden" variant="compact" />
            <UiButton
              size="sm"
              variant="ghost"
              :loading="syncStore.isSyncing"
              :disabled="!syncStore.isConfigured"
              @click="syncStore.syncNow"
            >
              <template #leading>
                <RefreshCw class="w-3.5 h-3.5" aria-hidden="true" />
              </template>
              Sync
            </UiButton>
          </div>
        </div>

        <!-- Loading -->
        <div v-if="bookmarkStore.isLoading" class="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <UiSkeleton variant="card" :count="6" label="Loading bookmarks" />
        </div>

        <!-- Empty states -->
        <div
          v-else-if="bookmarkStore.filteredBookmarks.length === 0"
          class="flex flex-col items-center justify-center text-center py-16 px-4"
        >
          <div class="w-12 h-12 rounded-full bg-zinc-100 dark:bg-zinc-800 grid place-items-center text-zinc-400 mb-3">
            <SearchX v-if="emptyState.kind === 'filter'" class="w-6 h-6" aria-hidden="true" />
            <Link2 v-else class="w-6 h-6" aria-hidden="true" />
          </div>
          <h2 class="text-sm font-semibold">{{ emptyState.title }}</h2>
          <p class="text-xs text-zinc-500 dark:text-zinc-400 mt-1 max-w-sm">{{ emptyState.description }}</p>

          <div class="mt-4 flex items-center gap-2">
            <UiButton v-if="emptyState.kind === 'filter'" variant="outline" @click="clearFilters">
              Clear filters
            </UiButton>
            <UiButton v-else variant="primary" @click="isAddModalOpen = true">
              <template #leading>
                <Plus class="w-4 h-4" aria-hidden="true" />
              </template>
              Add your first bookmark
            </UiButton>
          </div>
        </div>

        <!-- Grid -->
        <div
          v-else-if="bookmarkStore.activeViewMode === 'grid'"
          class="grid gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4"
        >
          <BookmarkGridCard
            v-for="item in bookmarkStore.filteredBookmarks"
            :key="item.id"
            :bookmark="item"
            :is-selected="bookmarkStore.isSelected(item.id)"
            @select="bookmarkStore.toggleSelection"
            @inspect="bookmarkStore.openInspector"
            @toggle-favorite="bookmarkStore.toggleFavorite"
            @toggle-archive="(id) => bookmarkStore.setArchiveState(id, true)"
            @move-to-trash="(id) => bookmarkStore.setTrashState(id, true)"
            @restore="(id) => bookmarkStore.setTrashState(id, false)"
            @delete-forever="bookmarkStore.deleteForever"
            @copy-link="handleCopyLink"
            @tag-click="handleTagClick"
          />
        </div>

        <!-- Dense list -->
        <div
          v-else-if="bookmarkStore.activeViewMode === 'list'"
          class="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden"
        >
          <BookmarkListRow
            v-for="item in bookmarkStore.filteredBookmarks"
            :key="item.id"
            :bookmark="item"
            :is-selected="bookmarkStore.isSelected(item.id)"
            @select="bookmarkStore.toggleSelection"
            @inspect="bookmarkStore.openInspector"
            @toggle-favorite="bookmarkStore.toggleFavorite"
            @toggle-archive="(id) => bookmarkStore.setArchiveState(id, true)"
            @move-to-trash="(id) => bookmarkStore.setTrashState(id, true)"
            @restore="(id) => bookmarkStore.setTrashState(id, false)"
            @delete-forever="bookmarkStore.deleteForever"
            @copy-link="handleCopyLink"
            @tag-click="handleTagClick"
          />
        </div>

        <!-- Editorial headline -->
        <div v-else class="max-w-3xl">
          <BookmarkHeadline
            v-for="item in bookmarkStore.filteredBookmarks"
            :key="item.id"
            :bookmark="item"
            :is-selected="bookmarkStore.isSelected(item.id)"
            @select="bookmarkStore.toggleSelection"
            @inspect="bookmarkStore.openInspector"
            @toggle-favorite="bookmarkStore.toggleFavorite"
            @toggle-archive="(id) => bookmarkStore.setArchiveState(id, true)"
            @move-to-trash="(id) => bookmarkStore.setTrashState(id, true)"
            @restore="(id) => bookmarkStore.setTrashState(id, false)"
            @delete-forever="bookmarkStore.deleteForever"
            @copy-link="handleCopyLink"
            @tag-click="handleTagClick"
          />
        </div>
      </main>
    </div>

    <!-- Bulk action bar -->
    <BulkActionBar
      v-if="bookmarkStore.isSelectionActive"
      :selected-count="bookmarkStore.selectedIds.size"
      :visible-count="bookmarkStore.visibleIds.length"
      :collections="bookmarkStore.collections.map((c) => ({ id: c.id, name: c.name }))"
      :busy="bookmarkStore.isMutating"
      @select-all="bookmarkStore.selectAllVisible"
      @invert-selection="bookmarkStore.invertSelection"
      @clear="bookmarkStore.clearSelection"
      @favorite="bookmarkStore.bulkFavorite"
      @archive="bookmarkStore.bulkArchive"
      @trash="bookmarkStore.bulkTrash"
      @request-tags="isBulkTagModalOpen = true"
      @move-to="handleMoveToCollection"
    />

    <!-- Mobile bottom navigation -->
    <nav
      v-if="isBottomNavVisible"
      class="lg:hidden fixed inset-x-0 bottom-0 z-30 flex items-stretch bg-white/95 dark:bg-zinc-900/95 backdrop-blur-md border-t border-zinc-200 dark:border-zinc-800 pb-safe"
      aria-label="Primary"
    >
      <button
        v-for="item in bottomNavItems"
        :key="item.label"
        type="button"
        class="flex-1 min-h-14 flex flex-col items-center justify-center gap-0.5 text-[11px] transition-colors"
        :class="
          isNavActive(item)
            ? 'text-blue-600 dark:text-blue-400 font-medium'
            : 'text-zinc-500 dark:text-zinc-400'
        "
        :aria-current="isNavActive(item) ? 'page' : undefined"
        @click="handleBottomNav(item)"
      >
        <component :is="item.icon" class="w-5 h-5" aria-hidden="true" />
        <span>{{ item.label }}</span>
      </button>
    </nav>

    <!-- Inspection drawer -->
    <BookmarkDrawer
      :bookmark="bookmarkStore.inspectingBookmark"
      :is-open="bookmarkStore.isInspecting"
      @close="bookmarkStore.closeInspector"
      @tag-click="handleTagClick"
    />

    <!-- Capture modal -->
    <UrlAddModal v-model:open="isAddModalOpen" />

    <!-- Batch tag modal -->
    <UiModal
      :open="isBulkTagModalOpen"
      title="Tag selection"
      :description="`Add tags to ${bookmarkStore.selectedIds.size} bookmark(s).`"
      size="sm"
      @update:open="isBulkTagModalOpen = $event"
    >
      <TagSelector
        v-model="bulkTagIds"
        :available-tags="tagStore.sortedTags"
        label="Tags to add"
        placeholder="Search or create a tag…"
        @create="handleBulkTagCreate"
      />

      <template #footer>
        <div class="flex items-center justify-end gap-2">
          <UiButton variant="ghost" @click="isBulkTagModalOpen = false">Cancel</UiButton>
          <UiButton
            variant="primary"
            :disabled="bulkTagIds.length === 0"
            :loading="bookmarkStore.isMutating"
            @click="confirmBulkTags"
          >
            Apply tags
          </UiButton>
        </div>
      </template>
    </UiModal>
  </div>
</template>
