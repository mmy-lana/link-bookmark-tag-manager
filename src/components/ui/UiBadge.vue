<script setup lang="ts">
/**
 * UiBadge — Raindrop-style pill used for tags, filters and counters.
 *
 * - `dotColor` renders the tag color token as a leading dot.
 * - `removable` adds an accessible remove affordance whose hit area stays
 *   tappable on mobile without inflating the visual pill.
 * - `interactive` marks the pill as clickable (tag filtering) and adds the
 *   corresponding keyboard/pointer affordances.
 */
import { computed } from 'vue';
import { X } from '@lucide/vue';
import type { BadgeSize, BadgeVariant } from '@/types/ui';

interface Props {
  variant?: BadgeVariant;
  size?: BadgeSize;
  /** Hex color token rendered as a leading dot. */
  dotColor?: string;
  /** Shows the remove button. */
  removable?: boolean;
  /** Accessible name of the remove button. */
  removeLabel?: string;
  /** Renders the badge as a button-like control (e.g. tag filtering). */
  interactive?: boolean;
  /** Optional tooltip text. */
  title?: string;
}

const props = withDefaults(defineProps<Props>(), {
  variant: 'default',
  size: 'md',
  dotColor: undefined,
  removable: false,
  removeLabel: 'Remove',
  interactive: false,
  title: undefined
});

const emit = defineEmits<{
  remove: [];
  click: [event: MouseEvent];
}>();

const VARIANT_CLASSES: Record<BadgeVariant, string> = {
  default:
    'bg-zinc-100 text-zinc-700 border border-zinc-200 dark:bg-zinc-800 dark:text-zinc-200 dark:border-zinc-700',
  neutral:
    'bg-zinc-200/60 text-zinc-600 border border-transparent dark:bg-zinc-800/60 dark:text-zinc-400',
  accent:
    'bg-blue-50 text-blue-700 border border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-900',
  outline:
    'bg-transparent text-zinc-700 border border-zinc-300 dark:text-zinc-300 dark:border-zinc-700'
};

const SIZE_CLASSES: Record<BadgeSize, string> = {
  sm: 'text-[10px] px-1.5 py-0.5 gap-1 rounded',
  md: 'text-xs px-2 py-0.5 gap-1.5 rounded-md'
};

const badgeClasses = computed<string[]>(() => [
  'inline-flex items-center max-w-full font-medium select-none transition-colors',
  VARIANT_CLASSES[props.variant],
  SIZE_CLASSES[props.size],
  props.interactive
    ? 'cursor-pointer hover:brightness-95 dark:hover:brightness-125 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600'
    : ''
]);

/** Truncated labels keep long tag names from breaking dense rows. */
const labelClasses = 'truncate';

/**
 * A removable badge cannot be a `<button>` itself (nested buttons are invalid
 * HTML), so it degrades to a focusable span that keeps the same semantics.
 */
const rootTag = computed<string>(() =>
  props.interactive && !props.removable ? 'button' : 'span'
);

const isFocusableSpan = computed<boolean>(() => props.interactive && props.removable);

function handleClick(event: MouseEvent): void {
  if (props.interactive) {
    emit('click', event);
  }
}

function handleKeydown(event: KeyboardEvent): void {
  if (!isFocusableSpan.value) return;
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    emit('click', event as unknown as MouseEvent);
  }
}
</script>

<template>
  <component
    :is="rootTag"
    :type="rootTag === 'button' ? 'button' : undefined"
    :role="isFocusableSpan ? 'button' : undefined"
    :tabindex="isFocusableSpan ? 0 : undefined"
    :class="badgeClasses"
    :title="props.title"
    @click="handleClick"
    @keydown="handleKeydown"
  >
    <span
      v-if="props.dotColor"
      class="shrink-0 rounded-full"
      :class="props.size === 'sm' ? 'w-1 h-1' : 'w-1.5 h-1.5'"
      :style="{ backgroundColor: props.dotColor }"
      aria-hidden="true"
    />

    <span :class="labelClasses"><slot /></span>

    <button
      v-if="props.removable"
      type="button"
      class="-mr-1 ml-0.5 inline-flex items-center justify-center min-w-6 min-h-6 md:min-w-4 md:min-h-4 rounded text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600"
      :aria-label="props.removeLabel"
      @click.stop="emit('remove')"
    >
      <X class="w-3 h-3" aria-hidden="true" />
    </button>
  </component>
</template>
