<script setup lang="ts">
/**
 * SidebarTagCloud — alphabetical tag list with live counters.
 *
 * Selecting a tag appends a `#tag` operator to the search query, which keeps a
 * single filtering mechanism (the search engine) as the source of truth. A local
 * filter appears once the library grows past a handful of tags, and tags with no
 * bookmarks are visually de-emphasised rather than hidden so they stay reachable.
 */
import { computed, ref } from 'vue';
import { Palette, Pencil, Search, X } from '@lucide/vue';
import UiButton from '@/components/ui/UiButton.vue';
import { TAG_COLOR_PALETTE, useTagStore } from '@/stores/useTagStore';
import { useBookmarkStore } from '@/stores/useBookmarkStore';
import { toastError, toastSuccess } from '@/composables/useToast';

interface Props {
  /** Renders the list inside the mobile sheet (limits the initial height). */
  maxHeightClass?: string;
}

const props = withDefaults(defineProps<Props>(), { maxHeightClass: 'max-h-64' });

const emit = defineEmits<{
  /** A tag was selected; the mobile shell closes its panel. */
  navigate: [];
  /** The user asked to scope the stream to this tag name. */
  'tag-click': [tagName: string];
}>();

const tagStore = useTagStore();
const bookmarkStore = useBookmarkStore();

const filter = ref<string>('');
const isRenamingId = ref<string | null>(null);
const renameDraft = ref<string>('');
const renameError = ref<string | null>(null);

/** Filter threshold: a search box is only useful with a longer list. */
const SHOW_FILTER_AFTER = 8;

const visibleTags = computed(() => {
  const query = filter.value.trim().toLowerCase();
  const entries = tagStore.tagsWithUsage;

  if (query.length === 0) return entries;
  return entries.filter((entry) => entry.tag.name.toLowerCase().includes(query));
});

/** Tags currently referenced by the active query, for highlighting. */
const activeTagNames = computed<string[]>(() => {
  const matches = bookmarkStore.searchQuery.match(/#([^\s#]+)/g) ?? [];
  return matches.map((token) => token.slice(1).toLowerCase());
});

function isActive(name: string): boolean {
  return activeTagNames.value.includes(name.toLowerCase());
}

/** Appends a tag operator to the query and hands control back to the shell. */
function selectTag(name: string): void {
  const query = bookmarkStore.searchQuery;

  if (isActive(name)) {
    bookmarkStore.setSearchQuery(
      query
        .split(/\s+/)
        .filter((token) => token.toLowerCase() !== `#${name.toLowerCase()}`)
        .join(' ')
    );
  } else {
    bookmarkStore.setSearchQuery(`${query} #${name}`.trim());
  }

  emit('tag-click', name);
  emit('navigate');
}

async function beginRename(id: string, currentName: string): Promise<void> {
  isRenamingId.value = id;
  renameDraft.value = currentName;
  renameError.value = null;
}

async function submitRename(): Promise<void> {
  const id = isRenamingId.value;
  if (!id) return;

  const name = renameDraft.value.trim();
  if (name.length === 0) {
    isRenamingId.value = null;
    return;
  }

  try {
    await tagStore.renameTag(id, name);
    isRenamingId.value = null;
  } catch (error: unknown) {
    renameError.value = error instanceof Error ? error.message : 'Unable to rename the tag.';
  }
}

async function removeTag(id: string, name: string): Promise<void> {
  try {
    await tagStore.deleteTag(id);
    await bookmarkStore.loadBookmarks();
    toastSuccess('Tag deleted', `#${name}`);
  } catch (error: unknown) {
    toastError(
      'Tag not deleted',
      error instanceof Error ? error.message : 'Unable to delete the tag.'
    );
  }
}

/** Cycles through the shared palette so a tag can be recoloured in one tap. */
async function cycleColor(id: string, currentColor: string): Promise<void> {
  const colors = [...TAG_COLOR_PALETTE, '#71717a'];
  const currentIndex = colors.indexOf(currentColor.toLowerCase() as (typeof colors)[number]);
  const next = colors[(currentIndex + 1) % colors.length] ?? colors[0] ?? '#71717a';
  await tagStore.setTagColor(id, next);
}
</script>

<template>
  <section class="flex flex-col min-h-0" aria-labelledby="tag-cloud-heading">
    <div class="flex items-center justify-between px-4 pt-3 pb-1">
      <h2 id="tag-cloud-heading" class="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
        Tags
      </h2>
      <span class="text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">{{ tagStore.tagCount }}</span>
    </div>

    <div v-if="tagStore.tagCount >= SHOW_FILTER_AFTER" class="px-3 pb-1.5">
      <div
        class="flex items-center gap-1.5 px-2.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 focus-within:ring-2 focus-within:ring-zinc-400/20"
      >
        <Search class="w-3.5 h-3.5 text-zinc-400 shrink-0" aria-hidden="true" />
        <input
          v-model="filter"
          type="text"
          placeholder="Filter tags"
          aria-label="Filter tags"
          class="flex-1 min-w-0 min-h-11 md:min-h-8 bg-transparent text-sm text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 focus:outline-none"
        />
      </div>
    </div>

    <!-- Load failure -->
    <p
      v-if="tagStore.loadError"
      class="mx-3 mb-1.5 px-2.5 py-2 rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 text-[11px] text-red-700 dark:text-red-300"
      role="alert"
    >
      {{ tagStore.loadError }}
    </p>

    <!-- Empty states -->
    <p v-if="tagStore.isLoading" class="px-4 py-2 text-xs text-zinc-500 dark:text-zinc-400">
      Loading tags…
    </p>
    <p v-else-if="tagStore.tagCount === 0" class="px-4 py-2 text-xs text-zinc-500 dark:text-zinc-400">
      No tags yet. Add one while saving a bookmark.
    </p>
    <p
      v-else-if="visibleTags.length === 0"
      class="px-4 py-2 text-xs text-zinc-500 dark:text-zinc-400"
    >
      No tag matches “{{ filter }}”.
    </p>

    <ul
      v-else
      class="flex-1 min-h-0 overflow-y-auto px-2 pb-2 space-y-0.5"
      :class="props.maxHeightClass"
    >
      <li v-for="entry in visibleTags" :key="entry.tag.id" class="group">
        <!-- Inline rename -->
        <form
          v-if="isRenamingId === entry.tag.id"
          class="px-1 py-1 space-y-1"
          @submit.prevent="submitRename"
        >
          <input
            v-model="renameDraft"
            type="text"
            maxlength="40"
            :aria-label="`Rename tag ${entry.tag.name}`"
            class="w-full min-h-11 px-2.5 py-1.5 text-sm rounded-lg border border-zinc-300 dark:border-zinc-600 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
            @keydown.escape="isRenamingId = null"
          />
          <p v-if="renameError" class="text-[11px] text-red-600 dark:text-red-400" role="alert">
            {{ renameError }}
          </p>
          <div class="flex items-center gap-1.5">
            <UiButton size="sm" variant="primary" class="flex-1" @click="submitRename">Save</UiButton>
            <UiButton size="sm" variant="ghost" aria-label="Cancel tag rename" @click="isRenamingId = null">
              Cancel
            </UiButton>
          </div>
        </form>

        <div v-else class="flex items-center gap-0.5">
          <button
            type="button"
            class="flex-1 min-w-0 flex items-center gap-2 min-h-11 md:min-h-8 px-2.5 rounded-lg text-sm text-left transition-colors"
            :class="
              isActive(entry.tag.name)
                ? 'bg-zinc-100 dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 font-medium'
                : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-50 dark:hover:bg-zinc-800/60'
            "
            :aria-pressed="isActive(entry.tag.name)"
            :title="`Filter by #${entry.tag.name}`"
            @click="selectTag(entry.tag.name)"
          >
            <span
              class="w-2 h-2 rounded-full shrink-0"
              :style="{ backgroundColor: entry.tag.color }"
              aria-hidden="true"
            />
            <span class="flex-1 truncate" :class="entry.count === 0 ? 'opacity-60' : ''">
              {{ entry.tag.name }}
            </span>
            <span class="text-[11px] tabular-nums text-zinc-400">{{ entry.count }}</span>
          </button>

          <!-- Per-tag actions: recolour, rename, delete -->
          <div class="shrink-0 flex items-center md:opacity-0 md:group-hover:opacity-100 transition-opacity">
            <button
              type="button"
              class="min-w-11 min-h-11 md:min-w-7 md:min-h-7 inline-flex items-center justify-center rounded-lg text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
              :aria-label="`Change color of tag ${entry.tag.name}`"
              @click="cycleColor(entry.tag.id, entry.tag.color)"
            >
              <Palette class="w-3.5 h-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              class="min-w-11 min-h-11 md:min-w-7 md:min-h-7 inline-flex items-center justify-center rounded-lg text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
              :aria-label="`Rename tag ${entry.tag.name}`"
              @click="beginRename(entry.tag.id, entry.tag.name)"
            >
              <Pencil class="w-3.5 h-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              class="min-w-11 min-h-11 md:min-w-7 md:min-h-7 inline-flex items-center justify-center rounded-lg text-zinc-400 hover:text-red-600"
              :aria-label="`Delete tag ${entry.tag.name}`"
              @click="removeTag(entry.tag.id, entry.tag.name)"
            >
              <X class="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </li>
    </ul>
  </section>
</template>
