<script setup lang="ts">
/**
 * BookmarkHeadline — editorial, text-first layout.
 *
 * Prioritises the title and the user's own note over previews: a large headline,
 * a two-line excerpt (note when present, otherwise the scraped description), and
 * a quiet metadata line. Ideal for reading-oriented collections.
 */
import { computed } from 'vue';
import { ExternalLink, MoreVertical, Star, StickyNote } from '@lucide/vue';
import UiBadge from '@/components/ui/UiBadge.vue';
import UiDropdown from '@/components/ui/UiDropdown.vue';
import FaviconImage from '@/components/compound/FaviconImage.vue';
import {
  buildBookmarkActionItems,
  isBookmarkActionId,
  openBookmarkInNewTab,
  resolveSafeHref
} from '@/composables/useBookmarkActions';
import type { BookmarkWithDetails } from '@/types/bookmark';

interface Props {
  bookmark: BookmarkWithDetails;
  isSelected: boolean;
  hideSelection?: boolean;
}

const props = withDefaults(defineProps<Props>(), { hideSelection: false });

const emit = defineEmits<{
  select: [id: string];
  inspect: [id: string];
  'toggle-favorite': [id: string];
  'toggle-archive': [id: string];
  'move-to-trash': [id: string];
  restore: [id: string];
  'delete-forever': [id: string];
  'copy-link': [url: string];
  'tag-click': [tagName: string];
}>();

/** Distinguishes a personal note from the scraped description in the UI. */
const hasNote = computed<boolean>(() => props.bookmark.note.trim().length > 0);
const excerpt = computed<string>(() => props.bookmark.note || props.bookmark.description);

const formattedDate = computed<string>(() =>
  new Date(props.bookmark.created_at).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  })
);

const actionItems = computed(() => buildBookmarkActionItems(props.bookmark));

function handleAction(actionId: string): void {
  if (!isBookmarkActionId(actionId)) return;

  switch (actionId) {
    case 'open-link':
      openBookmarkInNewTab(props.bookmark.url);
      break;
    case 'copy-link':
      emit('copy-link', props.bookmark.url);
      break;
    case 'toggle-favorite':
      emit('toggle-favorite', props.bookmark.id);
      break;
    case 'toggle-archive':
      emit('toggle-archive', props.bookmark.id);
      break;
    case 'move-to-trash':
      emit('move-to-trash', props.bookmark.id);
      break;
    case 'restore':
      emit('restore', props.bookmark.id);
      break;
    case 'delete-forever':
      emit('delete-forever', props.bookmark.id);
      break;
  }
}
</script>

<template>
  <article
    class="group grid grid-cols-[auto_1fr_auto] gap-x-3 gap-y-1 py-3.5 px-3 border-b border-zinc-100 dark:border-zinc-800/80 transition-colors cursor-pointer"
    :class="
      props.isSelected ? 'bg-blue-50/70 dark:bg-blue-950/20' : 'hover:bg-zinc-50 dark:hover:bg-zinc-900/60'
    "
    @click="emit('inspect', props.bookmark.id)"
  >
    <!-- Selection -->
    <div v-if="!props.hideSelection" class="row-span-2 self-start" @click.stop>
      <button
        type="button"
        class="min-w-11 min-h-11 md:min-w-9 md:min-h-9 inline-flex items-center justify-center rounded-lg"
        :class="
          props.isSelected
            ? 'opacity-100'
            : 'opacity-90 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100'
        "
        :aria-label="
          props.isSelected ? `Deselect ${props.bookmark.title}` : `Select ${props.bookmark.title}`
        "
        :aria-pressed="props.isSelected"
        @click="emit('select', props.bookmark.id)"
      >
        <span
          class="w-5 h-5 rounded border inline-flex items-center justify-center"
          :class="
            props.isSelected
              ? 'bg-blue-600 border-blue-600 text-white'
              : 'bg-white dark:bg-zinc-900 border-zinc-300 dark:border-zinc-600 text-transparent'
          "
        >
          <svg class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              stroke-width="3.5"
              d="M5 13l4 4L19 7"
            />
          </svg>
        </span>
      </button>
    </div>

    <!-- Headline -->
    <div class="col-start-2 min-w-0">
      <div class="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400 mb-1">
        <FaviconImage :src="props.bookmark.favicon_url" :domain="props.bookmark.domain" size="xs" />
        <span class="truncate">{{ props.bookmark.domain }}</span>
        <span class="text-zinc-300 dark:text-zinc-600" aria-hidden="true">·</span>
        <time class="shrink-0" :datetime="props.bookmark.created_at">{{ formattedDate }}</time>
        <span
          v-if="props.bookmark.is_archived"
          class="shrink-0 px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 text-[10px] uppercase tracking-wide"
        >
          Archived
        </span>
      </div>

      <h3
        class="text-base font-semibold text-zinc-900 dark:text-zinc-100 leading-snug line-clamp-2 mb-1"
        :title="props.bookmark.title"
      >
        {{ props.bookmark.title }}
      </h3>

      <p
        v-if="excerpt"
        class="text-sm text-zinc-600 dark:text-zinc-400 leading-relaxed line-clamp-2"
        :class="hasNote ? 'border-l-2 border-amber-300 dark:border-amber-700 pl-2.5 italic' : ''"
      >
        <StickyNote
          v-if="hasNote"
          class="w-3.5 h-3.5 inline-block mr-1 -mt-0.5 text-amber-500"
          aria-hidden="true"
        />
        {{ excerpt }}
      </p>

      <div v-if="props.bookmark.tags.length > 0" class="mt-2 flex flex-wrap items-center gap-1.5">
        <UiBadge
          v-for="tag in props.bookmark.tags"
          :key="tag.id"
          size="sm"
          :dot-color="tag.color"
          interactive
          :title="`Filter by #${tag.name}`"
          @click.stop="emit('tag-click', tag.name)"
        >
          {{ tag.name }}
        </UiBadge>
      </div>
    </div>

    <!-- Row controls -->
    <div class="col-start-3 row-span-2 self-start flex items-center gap-0.5" @click.stop>
      <button
        type="button"
        class="min-w-11 min-h-11 md:min-w-9 md:min-h-9 inline-flex items-center justify-center rounded-lg"
        :class="
          props.bookmark.is_favorite
            ? 'text-amber-500'
            : 'text-zinc-300 dark:text-zinc-600 hover:text-amber-500'
        "
        :aria-label="
          props.bookmark.is_favorite
            ? `Remove ${props.bookmark.title} from favorites`
            : `Add ${props.bookmark.title} to favorites`
        "
        :aria-pressed="props.bookmark.is_favorite"
        @click="emit('toggle-favorite', props.bookmark.id)"
      >
        <Star
          class="w-4 h-4"
          :class="{ 'fill-current': props.bookmark.is_favorite }"
          aria-hidden="true"
        />
      </button>

      <a
        :href="resolveSafeHref(props.bookmark.url)"
        target="_blank"
        rel="noopener noreferrer"
        class="min-w-11 min-h-11 md:min-w-9 md:min-h-9 inline-flex items-center justify-center rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100"
        :aria-label="`Visit ${props.bookmark.title}`"
      >
        <ExternalLink class="w-4 h-4" aria-hidden="true" />
      </a>

      <UiDropdown
        :items="actionItems"
        :label="`Actions for ${props.bookmark.title}`"
        @select="handleAction"
      >
        <template #trigger>
          <span class="min-w-11 min-h-11 md:min-w-9 md:min-h-9 inline-flex items-center justify-center">
            <MoreVertical class="w-4 h-4" aria-hidden="true" />
          </span>
        </template>
      </UiDropdown>
    </div>
  </article>
</template>
