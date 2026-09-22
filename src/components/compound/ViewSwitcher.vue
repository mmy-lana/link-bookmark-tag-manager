<script setup lang="ts">
/**
 * ViewSwitcher — three-way layout toggle (Grid / Compact list / Headline).
 *
 * Implemented as a real segmented control: `role="group"` of toggle buttons with
 * `aria-pressed`, roving tabindex and Arrow/Home/End keyboard navigation.
 * Each option keeps a 44px hit area on touch viewports.
 */
import { computed, ref, type ComponentPublicInstance } from 'vue';
import { AlignLeft, LayoutGrid, List } from '@lucide/vue';
import type { ViewMode } from '@/types/bookmark';

interface Props {
  /** Currently active layout. */
  modelValue: ViewMode;
  /** Renders labels next to the icons (used in the desktop toolbar). */
  showLabels?: boolean;
}

const props = withDefaults(defineProps<Props>(), { showLabels: false });

const emit = defineEmits<{
  'update:modelValue': [value: ViewMode];
}>();

interface ViewOption {
  value: ViewMode;
  label: string;
  hint: string;
  icon: typeof LayoutGrid;
}

const OPTIONS: readonly ViewOption[] = [
  { value: 'grid', label: 'Grid', hint: 'Visual cards with previews', icon: LayoutGrid },
  { value: 'list', label: 'List', hint: 'Compact rows for dense scanning', icon: List },
  { value: 'headline', label: 'Headline', hint: 'Editorial text with notes', icon: AlignLeft }
];

const buttonRefs = ref<HTMLButtonElement[]>([]);

function setButtonRef(element: Element | ComponentPublicInstance | null, index: number): void {
  if (element instanceof HTMLButtonElement) {
    buttonRefs.value[index] = element;
  }
}

function select(value: ViewMode): void {
  if (value !== props.modelValue) {
    emit('update:modelValue', value);
  }
}

/** Moves selection with the arrow keys, wrapping at both ends. */
function moveSelection(step: number): void {
  const currentIndex = OPTIONS.findIndex((option) => option.value === props.modelValue);
  const nextIndex = (currentIndex + step + OPTIONS.length) % OPTIONS.length;
  const next = OPTIONS[nextIndex];
  if (!next) return;
  select(next.value);
  buttonRefs.value[nextIndex]?.focus();
}

function handleKeydown(event: KeyboardEvent, index: number): void {
  switch (event.key) {
    case 'ArrowRight':
    case 'ArrowDown':
      event.preventDefault();
      moveSelection(1);
      break;
    case 'ArrowLeft':
    case 'ArrowUp':
      event.preventDefault();
      moveSelection(-1);
      break;
    case 'Home':
      event.preventDefault();
      select(OPTIONS[0]?.value ?? 'grid');
      buttonRefs.value[0]?.focus();
      break;
    case 'End': {
      event.preventDefault();
      const lastIndex = OPTIONS.length - 1;
      const last = OPTIONS[lastIndex];
      if (last) {
        select(last.value);
        buttonRefs.value[lastIndex]?.focus();
      }
      break;
    }
    default:
      // Typing the first letter of an option selects it.
      if (event.key.length === 1) {
        const match = OPTIONS.find((option) => option.label.toLowerCase().startsWith(event.key.toLowerCase()));
        if (match) {
          event.preventDefault();
          select(match.value);
          buttonRefs.value[index]?.focus();
        }
      }
      break;
  }
}

const containerClasses = computed<string[]>(() => [
  'inline-flex items-center gap-0.5 p-0.5 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900'
]);
</script>

<template>
  <div role="group" aria-label="Layout" :class="containerClasses">
    <button
      v-for="(option, index) in OPTIONS"
      :key="option.value"
      :ref="(element) => setButtonRef(element, index)"
      type="button"
      class="inline-flex items-center justify-center gap-1.5 min-h-11 md:min-h-8 min-w-11 md:min-w-8 px-2 rounded-lg text-xs font-medium transition-colors"
      :class="
        props.modelValue === option.value
          ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
          : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200'
      "
      :aria-pressed="props.modelValue === option.value"
      :aria-label="option.label"
      :title="`${option.label} — ${option.hint}`"
      :tabindex="props.modelValue === option.value ? 0 : -1"
      @click="select(option.value)"
      @keydown="handleKeydown($event, index)"
    >
      <component :is="option.icon" class="w-4 h-4 shrink-0" aria-hidden="true" />
      <span v-if="props.showLabels" class="hidden lg:inline">{{ option.label }}</span>
    </button>
  </div>
</template>
