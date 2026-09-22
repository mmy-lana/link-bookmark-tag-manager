<script setup lang="ts">
/**
 * UiButton — the single button primitive of the app.
 *
 * Accessibility contract:
 *  - every size keeps a >= 44x44px hit area on touch viewports and only
 *    compacts from the `md` breakpoint upward (WCAG 2.5.5);
 *  - `loading` sets `aria-busy`, keeps the label readable and blocks clicks;
 *  - `icon-only` usage requires `ariaLabel` so the control always has a name.
 *
 * Native attributes (including `@click`) are forwarded to the `<button>`
 * element, so consumers keep the browser's own event semantics.
 */
import { computed } from 'vue';
import { Loader2 } from '@lucide/vue';
import type { ButtonSize, ButtonVariant } from '@/types/ui';

interface Props {
  /** Visual weight. */
  variant?: ButtonVariant;
  /** Height/padding scale. */
  size?: ButtonSize;
  /** Native button type; defaults to `button` to avoid accidental submits. */
  type?: 'button' | 'submit' | 'reset';
  /** Prevents interaction. */
  disabled?: boolean;
  /** Shows a spinner, sets `aria-busy` and blocks interaction. */
  loading?: boolean;
  /** Stretches the button to the full width of its container. */
  block?: boolean;
  /** Accessible name; required when no visible text is rendered. */
  ariaLabel?: string;
}

const props = withDefaults(defineProps<Props>(), {
  variant: 'secondary',
  size: 'md',
  type: 'button',
  disabled: false,
  loading: false,
  block: false,
  ariaLabel: undefined
});

defineOptions({ inheritAttrs: false });

const isInteractiveDisabled = computed<boolean>(() => props.disabled || props.loading);

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-blue-600 text-white hover:bg-blue-700 active:bg-blue-800 border border-transparent shadow-xs',
  secondary:
    'bg-zinc-900 text-white hover:bg-zinc-800 active:bg-zinc-950 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-white border border-transparent shadow-xs',
  outline:
    'bg-white text-zinc-700 hover:bg-zinc-50 active:bg-zinc-100 border border-zinc-200 dark:bg-zinc-900 dark:text-zinc-200 dark:border-zinc-700 dark:hover:bg-zinc-800',
  ghost:
    'bg-transparent text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 active:bg-zinc-200 border border-transparent dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100',
  danger:
    'bg-red-600 text-white hover:bg-red-700 active:bg-red-800 border border-transparent shadow-xs',
  'danger-ghost':
    'bg-transparent text-red-600 hover:bg-red-50 active:bg-red-100 border border-transparent dark:text-red-400 dark:hover:bg-red-950/40',
  inverse:
    'bg-transparent text-zinc-100 hover:bg-white/10 active:bg-white/15 border border-transparent dark:text-zinc-900 dark:hover:bg-zinc-900/10',
  'danger-inverse':
    'bg-transparent text-red-300 hover:bg-red-500/20 active:bg-red-500/25 border border-transparent dark:text-red-600 dark:hover:bg-red-50'
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  // Touch viewports keep 44px height; desktop compacts to the dense Raindrop scale.
  sm: 'min-h-11 md:min-h-8 px-3 text-xs gap-1.5',
  md: 'min-h-11 md:min-h-9 px-3.5 text-sm gap-2',
  lg: 'min-h-12 px-5 text-sm gap-2',
  icon: 'min-h-11 min-w-11 p-0 text-sm'
};

const computedClasses = computed<string[]>(() => [
  'inline-flex items-center justify-center rounded-lg font-medium select-none',
  'transition-colors duration-150',
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600',
  'disabled:opacity-50 disabled:pointer-events-none',
  VARIANT_CLASSES[props.variant],
  SIZE_CLASSES[props.size],
  props.block ? 'w-full' : ''
]);
</script>

<template>
  <button
    v-bind="$attrs"
    :type="props.type"
    :class="computedClasses"
    :disabled="isInteractiveDisabled"
    :aria-busy="props.loading ? 'true' : undefined"
    :aria-label="props.ariaLabel"
  >
    <Loader2 v-if="props.loading" class="w-4 h-4 shrink-0 animate-spin" aria-hidden="true" />
    <slot v-else name="leading" />

    <slot />

    <slot name="trailing" />
  </button>
</template>
