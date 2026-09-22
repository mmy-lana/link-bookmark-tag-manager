<script setup lang="ts">
/**
 * BookmarkGridCard — the visual Raindrop-style card.
 *
 * Layout: 16:9 cover (or a domain plate when no preview exists), favicon +
 * domain + date header, two-line title, description/note excerpt and tag pills.
 *
 * Touch contract: the selection and favorite controls are permanent 44px targets
 * on touch devices and only fade in on hover from the `md` breakpoint upward, so
 * no action ever requires a hover.
 */
import { computed, ref } from 'vue';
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
  /** Whether the card is part of the current bulk selection. */
  isSelected: boolean;
  /** Hides the selection checkbox (used inside read-only panels). */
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

/** A broken preview image falls back to the domain plate. */
const coverFailed = ref<boolean>(false);

const hasCover = computed<boolean>(
  () => Boolean(props.bookmark.cover_image_url) && !coverFailed.value
);

const formattedDate = computed<string>(() =>
  new Date(props.bookmark.created_at).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric'
  })
);

/** Full timestamp for the date tooltip. */
const fullDate = computed<string>(() => new Date(props.bookmark.created_at).toLocaleString());

const excerpt = computed<string>(() => props.bookmark.note || props.bookmark.description);

const actionItems = computed(() => buildBookmarkActionItems(props.bookmark));

/** Maps the shared menu ids onto this component's typed events. */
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
    class="group relative flex flex-col bg-white dark:bg-zinc-900 border rounded-xl overflow-hidden transition-colors cursor-pointer"
    :class="
      props.isSelected
        ? 'border-blue-500 ring-2 ring-blue-500/20'
        : 'border-zinc-200 dark:border-zinc-800 hover:border-zinc-300 dark:hover:border-zinc-700'
    "
    :aria-label="props.bookmark.title"
    @click="emit('inspect', props.bookmark.id)"
  >
    <!-- Cover preview / domain plate -->
    <div class="relative w-full aspect-video bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
      <img
        v-if="hasCover"
        :src="props.bookmark.cover_image_url ?? ''"
        :alt="props.bookmark.title"
        loading="lazy"
        decoding="async"
        referrerpolicy="no-referrer"
        class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
        @error="coverFailed = true"
      />
      <div
        v-else
        class="w-full h-full flex items-center justify-center px-3 text-center text-zinc-400 dark:text-zinc-600 font-medium text-xs tracking-wider uppercase select-none break-all"
      >
        {{ props.bookmark.domain }}
      </div>

      <!-- Selection toggle: 44px on touch, hover-revealed on desktop. -->
      <div v-if="!props.hideSelection" class="absolute top-0.5 left-0.5 z-10" @click.stop>
        <button
          type="button"
          class="min-w-11 min-h-11 inline-flex items-center justify-center rounded-lg transition-opacity"
          :class="
            props.isSelected
              ? 'opacity-100'
              : 'opacity-90 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100'
          "
          :aria-label="
            props.isSelected
              ? `Deselect ${props.bookmark.title}`
              : `Select ${props.bookmark.title}`
          "
          :aria-pressed="props.isSelected"
          @click="emit('select', props.bookmark.id)"
        >
          <span
            class="w-7 h-7 rounded-lg inline-flex items-center justify-center border"
            :class="
              props.isSelected
                ? 'bg-blue-600 border-blue-600 text-white'
                : 'bg-white/90 dark:bg-zinc-900/90 border-zinc-300 dark:border-zinc-600 text-transparent'
            "
          >
            <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="3"
                d="M5 13l4 4L19 7"
              />
            </svg>
          </span>
        </button>
      </div>

      <!-- Favorite toggle: same 44px guarantee. -->
      <div class="absolute top-0.5 right-0.5 z-10">
        <button
          type="button"
          class="min-w-11 min-h-11 inline-flex items-center justify-center rounded-lg"
          :aria-label="
            props.bookmark.is_favorite
              ? `Remove ${props.bookmark.title} from favorites`
              : `Add ${props.bookmark.title} to favorites`
          "
          :aria-pressed="props.bookmark.is_favorite"
          @click.stop="emit('toggle-favorite', props.bookmark.id)"
        >
          <span
            class="w-7 h-7 rounded-lg inline-flex items-center justify-center backdrop-blur-xs"
            :class="
              props.bookmark.is_favorite
                ? 'bg-amber-500/90 text-white'
                : 'bg-white/85 dark:bg-zinc-900/85 text-zinc-500 dark:text-zinc-400'
            "
          >
            <Star
              class="w-4 h-4"
              :class="{ 'fill-current': props.bookmark.is_favorite }"
              aria-hidden="true"
            />
          </span>
        </button>
      </div>
    </div>

    <!-- Metadata block -->
    <div class="flex flex-col flex-1 p-3.5">
      <div
        class="flex items-center justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400 mb-1.5"
      >
        <div class="flex items-center gap-1.5 min-w-0">
          <FaviconImage :src="props.bookmark.favicon_url" :domain="props.bookmark.domain" size="xs" />
          <span class="truncate font-medium text-zinc-600 dark:text-zinc-300">
            {{ props.bookmark.domain }}
          </span>
        </div>
        <time
          class="shrink-0 text-[11px] text-zinc-400"
          :datetime="props.bookmark.created_at"
          :title="fullDate"
        >
          {{ formattedDate }}
        </time>
      </div>

      <h3
        class="text-sm font-semibold text-zinc-900 dark:text-zinc-100 line-clamp-2 leading-snug mb-1"
        :title="props.bookmark.title"
      >
        {{ props.bookmark.title }}
      </h3>

      <p
        v-if="excerpt"
        class="text-xs text-zinc-500 dark:text-zinc-400 line-clamp-2 leading-relaxed mb-2"
      >
        {{ excerpt }}
      </p>

      <div
        v-if="props.bookmark.tags.length > 0"
        class="mt-auto pt-2 flex flex-wrap items-center gap-1.5"
      >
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

    <!-- Action ribbon -->
    <div
      class="border-t border-zinc-100 dark:border-zinc-800 px-1.5 flex items-center justify-between bg-zinc-50/60 dark:bg-zinc-900/60"
    >
      <a
        :href="resolveSafeHref(props.bookmark.url)"
        target="_blank"
        rel="noopener noreferrer"
        class="min-h-11 min-w-11 inline-flex items-center justify-center gap-1.5 px-2 rounded-lg text-xs text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 transition-colors"
        :aria-label="`Visit ${props.bookmark.title} on ${props.bookmark.domain}`"
        @click.stop
      >
        <ExternalLink class="w-3.5 h-3.5" aria-hidden="true" />
        <span class="text-[11px]">Visit</span>
      </a>

      <div @click.stop>
        <UiDropdown
          :items="actionItems"
          :label="`Actions for ${props.bookmark.title}`"
          @select="handleAction"
        >
          <template #trigger>
            <span class="min-w-11 min-h-11 inline-flex items-center justify-center">
              <MoreVertical class="w-4 h-4" aria-hidden="true" />
            </span>
          </template>
        </UiDropdown>
      </div>
    </div>
  </article>
</template>
