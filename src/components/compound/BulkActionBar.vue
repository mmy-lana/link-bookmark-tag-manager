<script setup lang="ts">
/**
 * BulkActionBar — floating toolbar for multi-selection.
 *
 * Sits above the bottom safe area on phones and is centered at the bottom on
 * desktop. Presentational by design: it reports the requested bulk operation and
 * lets the shell (backed by the bookmark store) perform it, so the same bar
 * works for local-only and synced data.
 */
import { computed } from 'vue';
import {
  Archive,
  CheckSquare,
  FolderInput,
  Star,
  Tag as TagIcon,
  Trash2,
  X,
  XSquare
} from '@lucide/vue';
import UiButton from '@/components/ui/UiButton.vue';
import UiDropdown from '@/components/ui/UiDropdown.vue';
import type { DropdownAction } from '@/types/ui';

interface Props {
  /** Number of selected bookmarks. */
  selectedCount: number;
  /** Number of bookmarks currently visible (selection scope). */
  visibleCount: number;
  /** Collections offered by the "Move to" menu. */
  collections?: { id: string; name: string }[];
  /** Disables destructive/every action, e.g. while a bulk write is running. */
  busy?: boolean;
}

const props = withDefaults(defineProps<Props>(), { collections: () => [], busy: false });

const emit = defineEmits<{
  'select-all': [];
  'invert-selection': [];
  clear: [];
  favorite: [];
  archive: [];
  trash: [];
  'request-tags': [];
  'move-to': [collectionId: string | null];
}>();

const allSelected = computed<boolean>(
  () => props.visibleCount > 0 && props.selectedCount >= props.visibleCount
);

/** "Move to" menu: every collection plus an explicit unsorted target. */
const moveItems = computed<DropdownAction[]>(() => [
  { id: '__unsorted__', label: 'Unsorted', icon: FolderInput },
  ...props.collections.map((collection) => ({
    id: collection.id,
    label: collection.name,
    icon: FolderInput
  }))
]);

function handleMove(actionId: string): void {
  emit('move-to', actionId === '__unsorted__' ? null : actionId);
}
</script>

<template>
  <div
    class="fixed left-1/2 -translate-x-1/2 z-40 w-[min(44rem,calc(100vw-1rem))] bottom-safe"
    role="toolbar"
    aria-label="Bulk actions"
    aria-orientation="horizontal"
  >
    <div
      class="flex flex-wrap items-center gap-1 px-2 py-1.5 rounded-2xl border border-zinc-700/60 bg-zinc-900 text-zinc-100 shadow-xl dark:border-zinc-300/20 dark:bg-white dark:text-zinc-900 animate-toast-in"
    >
      <span class="px-2 text-xs font-semibold whitespace-nowrap" aria-live="polite">
        {{ props.selectedCount }} selected
      </span>

      <span class="hidden sm:block h-5 w-px bg-zinc-700 dark:bg-zinc-300" aria-hidden="true" />

      <UiButton
        v-if="!allSelected"
        size="sm"
        variant="inverse"
        :disabled="props.busy || props.visibleCount === 0"
        @click="emit('select-all')"
      >
        <template #leading>
          <CheckSquare class="w-4 h-4" aria-hidden="true" />
        </template>
        <span class="hidden md:inline">Select all</span>
      </UiButton>

      <UiButton
        size="sm"
        variant="inverse"
        :disabled="props.busy || props.visibleCount === 0"
        @click="emit('invert-selection')"
      >
        <template #leading>
          <XSquare class="w-4 h-4" aria-hidden="true" />
        </template>
        <span class="hidden md:inline">Invert</span>
      </UiButton>

      <UiButton
        size="sm"
        variant="inverse"
        :disabled="props.busy"
        aria-label="Add tags to selection"
        @click="emit('request-tags')"
      >
        <template #leading>
          <TagIcon class="w-4 h-4" aria-hidden="true" />
        </template>
        <span class="hidden md:inline">Tag</span>
      </UiButton>

      <div class="inline-flex">
        <UiDropdown
          :items="moveItems"
          placement="top"
          label="Move selection to a collection"
          :disabled="props.busy"
          @select="handleMove"
        >
          <template #trigger>
            <span
              class="min-h-11 min-w-11 md:min-h-9 px-2 inline-flex items-center justify-center gap-1.5 rounded-lg text-sm font-medium hover:bg-zinc-800 dark:hover:bg-zinc-100"
            >
              <FolderInput class="w-4 h-4" aria-hidden="true" />
              <span class="hidden md:inline">Move</span>
            </span>
          </template>
        </UiDropdown>
      </div>

      <UiButton
        size="sm"
        variant="inverse"
        :disabled="props.busy"
        aria-label="Mark selection as favorite"
        @click="emit('favorite')"
      >
        <template #leading>
          <Star class="w-4 h-4" aria-hidden="true" />
        </template>
        <span class="hidden md:inline">Favorite</span>
      </UiButton>

      <UiButton
        size="sm"
        variant="inverse"
        :disabled="props.busy"
        aria-label="Archive selection"
        @click="emit('archive')"
      >
        <template #leading>
          <Archive class="w-4 h-4" aria-hidden="true" />
        </template>
        <span class="hidden md:inline">Archive</span>
      </UiButton>

      <UiButton
        size="sm"
        variant="danger-inverse"
        :disabled="props.busy"
        aria-label="Move selection to trash"
        @click="emit('trash')"
      >
        <template #leading>
          <Trash2 class="w-4 h-4" aria-hidden="true" />
        </template>
        <span class="hidden md:inline">Trash</span>
      </UiButton>

      <span class="flex-1" aria-hidden="true" />

      <UiButton
        size="icon"
        variant="inverse"
        :disabled="props.busy"
        aria-label="Clear selection"
        @click="emit('clear')"
      >
        <X class="w-4 h-4" aria-hidden="true" />
      </UiButton>
    </div>
  </div>
</template>
