<script setup lang="ts">
/**
 * BookmarkListRow — ultra-compact single-row layout for dense scanning.
 *
 * One line per bookmark: selection, favicon, title (flexible), domain, up to two
 * tag pills plus an overflow counter, date and the action menu. Every control
 * keeps a 44px hit area on touch viewports; the desktop grid compacts to 40px
 * rows without shrinking the targets below the minimum.
 */
import { computed } from 'vue';
import { ExternalLink, MoreVertical, Star } from '@lucide/vue';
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
  /** Hides the selection checkbox. */
  hideSelection?: boolean;
  /** Number of tag pills rendered before collapsing into a counter. */
  maxTags?: number;
}

const props = withDefaults(defineProps<Props>(), { hideSelection: false, maxTags: 2 });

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

const visibleTags = computed(() => props.bookmark.tags.slice(0, props.maxTags));
const hiddenTagCount = computed<number>(() =>
  Math.max(0, props.bookmark.tags.length - visibleTags.value.length)
);

const formattedDate = computed<string>(() =>
  new Date(props.bookmark.created_at).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric'
  })
);

const fullDate = computed<string>(() => new Date(props.bookmark.created_at).toLocaleString());

const tooltip = computed<string>(() =>
  props.bookmark.note || props.bookmark.description || props.bookmark.url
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
  <div
    class="group flex items-center gap-2 px-2 md:px-3 border-b border-zinc-100 dark:border-zinc-800/80 transition-colors cursor-pointer"
    :class="
      props.isSelected
        ? 'bg-blue-50/70 dark:bg-blue-950/20'
        : 'hover:bg-zinc-50 dark:hover:bg-zinc-900/60'
    "
    @click="emit('inspect', props.bookmark.id)"
  >
    <!-- Selection -->
    <div v-if="!props.hideSelection" class="shrink-0" @click.stop>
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

    <!-- Favorite -->
    <button
      type="button"
      class="shrink-0 min-w-11 min-h-11 md:min-w-7 md:min-h-7 inline-flex items-center justify-center rounded-lg"
      :class="
        props.bookmark.is_favorite
          ? 'text-amber-500'
          : 'text-zinc-300 dark:text-zinc-600 md:opacity-0 md:group-hover:opacity-100 hover:text-amber-500'
      "
      :aria-label="
        props.bookmark.is_favorite
          ? `Remove ${props.bookmark.title} from favorites`
          : `Add ${props.bookmark.title} to favorites`
      "
      :aria-pressed="props.bookmark.is_favorite"
      @click.stop="emit('toggle-favorite', props.bookmark.id)"
    >
      <Star class="w-4 h-4" :class="{ 'fill-current': props.bookmark.is_favorite }" aria-hidden="true" />
    </button>

    <FaviconImage :src="props.bookmark.favicon_url" :domain="props.bookmark.domain" size="sm" />

    <!-- Title -->
    <span class="flex-1 min-w-0 truncate text-sm text-zinc-800 dark:text-zinc-200" :title="tooltip">
      {{ props.bookmark.title }}
    </span>

    <!-- Tags (desktop only to protect the title on narrow screens) -->
    <div class="hidden lg:flex items-center gap-1 shrink-0 max-w-56 overflow-hidden" @click.stop>
      <UiBadge
        v-for="tag in visibleTags"
        :key="tag.id"
        size="sm"
        :dot-color="tag.color"
        interactive
        :title="`Filter by #${tag.name}`"
        @click="emit('tag-click', tag.name)"
      >
        {{ tag.name }}
      </UiBadge>
      <span v-if="hiddenTagCount > 0" class="text-[10px] text-zinc-400 shrink-0">
        +{{ hiddenTagCount }}
      </span>
    </div>

    <!-- Domain -->
    <span
      class="hidden md:inline shrink-0 w-32 truncate text-xs text-zinc-500 dark:text-zinc-400 text-right"
      :title="props.bookmark.domain"
    >
      {{ props.bookmark.domain }}
    </span>

    <!-- Date -->
    <time
      class="hidden xl:inline shrink-0 w-16 text-right text-[11px] text-zinc-400"
      :datetime="props.bookmark.created_at"
      :title="fullDate"
    >
      {{ formattedDate }}
    </time>

    <!-- Open + actions -->
    <a
      :href="resolveSafeHref(props.bookmark.url)"
      target="_blank"
      rel="noopener noreferrer"
      class="shrink-0 min-w-11 min-h-11 md:min-w-7 md:min-h-7 inline-flex items-center justify-center rounded-lg text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100"
      :aria-label="`Visit ${props.bookmark.title}`"
      @click.stop
    >
      <ExternalLink class="w-3.5 h-3.5" aria-hidden="true" />
    </a>

    <div class="shrink-0" @click.stop>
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
  </div>
</template>
