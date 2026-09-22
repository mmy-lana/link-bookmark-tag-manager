<script setup lang="ts">
/**
 * UiSkeleton — shimmer placeholder for loading states.
 *
 * Variants mirror the real components they stand in for, so swapping a skeleton
 * for loaded content does not shift the layout:
 *  - `card`     → BookmarkGridCard (16:9 cover + metadata lines)
 *  - `row`      → BookmarkListRow (favicon + single dense line)
 *  - `headline` → BookmarkHeadline (title + note excerpt)
 *  - `text` / `block` / `circle` are the generic building blocks.
 *
 * `count` repeats the placeholder for lists. The whole group is hidden from
 * assistive technology and replaced with a single polite status message.
 */
import { computed } from 'vue';
import type { SkeletonVariant } from '@/types/ui';

interface Props {
  variant?: SkeletonVariant;
  /** Number of repetitions (list/grid loading states). */
  count?: number;
  /** Number of text lines for `text` and `headline`. */
  lines?: number;
  /** Screen-reader announcement rendered once per group. */
  label?: string;
}

const props = withDefaults(defineProps<Props>(), {
  variant: 'text',
  count: 1,
  lines: 3,
  label: 'Loading content'
});

const repetitions = computed<number[]>(() =>
  Array.from({ length: Math.max(1, props.count) }, (_unused, index) => index)
);

const textLineWidths = ['w-full', 'w-11/12', 'w-4/6', 'w-3/4', 'w-2/3'];
</script>

<template>
  <div role="status" :aria-label="props.label">
    <span class="sr-only">{{ props.label }}</span>

    <div
      v-for="index in repetitions"
      :key="index"
      :class="props.variant === 'row' ? '' : 'w-full'"
      aria-hidden="true"
    >
      <!-- Grid card placeholder: mirrors BookmarkGridCard proportions. -->
      <article
        v-if="props.variant === 'card'"
        class="flex flex-col overflow-hidden rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900"
      >
        <div class="skeleton w-full aspect-video" />
        <div class="flex flex-col gap-2 p-3.5">
          <div class="skeleton h-3 w-24 rounded" />
          <div class="skeleton h-4 w-full rounded" />
          <div class="skeleton h-4 w-3/5 rounded" />
          <div class="flex gap-1.5 pt-1">
            <div class="skeleton h-4 w-12 rounded-md" />
            <div class="skeleton h-4 w-16 rounded-md" />
          </div>
        </div>
      </article>

      <!-- Dense list row placeholder. -->
      <div
        v-else-if="props.variant === 'row'"
        class="flex items-center gap-3 px-3 py-2.5 border-b border-zinc-100 dark:border-zinc-800/80"
      >
        <div class="skeleton w-4 h-4 rounded shrink-0" />
        <div class="skeleton h-3.5 w-20 rounded shrink-0" />
        <div class="skeleton h-3.5 flex-1 rounded" />
        <div class="skeleton h-4 w-14 rounded-md shrink-0" />
        <div class="skeleton w-8 h-8 rounded-lg shrink-0" />
      </div>

      <!-- Editorial headline placeholder. -->
      <div v-else-if="props.variant === 'headline'" class="py-3 border-b border-zinc-100 dark:border-zinc-800/80">
        <div class="skeleton h-4 w-2/5 rounded mb-2" />
        <div class="skeleton h-3 w-full rounded mb-1.5" />
        <div class="skeleton h-3 w-4/6 rounded mb-3" />
        <div class="flex gap-1.5">
          <div class="skeleton h-4 w-14 rounded-md" />
          <div class="skeleton h-4 w-10 rounded-md" />
        </div>
      </div>

      <!-- Generic circle (avatar / favicon). -->
      <div v-else-if="props.variant === 'circle'" class="skeleton w-10 h-10 rounded-full" />

      <!-- Generic block. -->
      <div v-else-if="props.variant === 'block'" class="skeleton w-full h-24 rounded-xl" />

      <!-- Multi-line text. -->
      <div v-else class="flex flex-col gap-2">
        <div
          v-for="line in Math.max(1, props.lines)"
          :key="line"
          class="skeleton h-3 rounded"
          :class="textLineWidths[(line - 1) % textLineWidths.length]"
        />
      </div>
    </div>
  </div>
</template>
