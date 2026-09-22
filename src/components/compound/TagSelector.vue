<script setup lang="ts">
/**
 * TagSelector — autocomplete multi-select with inline tag creation.
 *
 * Purely controlled: it renders the tags passed in `availableTags`, reports the
 * selected ids through `v-model`, and asks the parent to create a new tag by
 * emitting `create`. That keeps it usable both against the local tag store and
 * inside the add-bookmark modal before any store write happens.
 *
 * Keyboard model: ArrowDown/ArrowUp move the highlighted suggestion,
 * Enter selects/creates it, Backspace on an empty field removes the last
 * selected tag, Escape clears the field.
 */
import { computed, nextTick, ref, useId } from 'vue';
import { Plus, Tag as TagIcon } from '@lucide/vue';
import UiBadge from '@/components/ui/UiBadge.vue';
import type { Tag } from '@/types/bookmark';

/** Minimal tag shape accepted from either a `Tag` or `LocalTag` record. */
export type SelectableTag = Pick<Tag, 'id' | 'name' | 'color'>;

interface Props {
  /** Currently selected tag ids. */
  modelValue: string[];
  /** Tags that can be picked, usually from the tag store. */
  availableTags: SelectableTag[];
  /** Offers a "create" row when the typed name does not exist yet. */
  allowCreate?: boolean;
  /** Maximum number of suggestions rendered at once. */
  maxSuggestions?: number;
  placeholder?: string;
  label?: string;
  disabled?: boolean;
  /** Rendered as a compact inline control (used inside the drawer). */
  compact?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  allowCreate: true,
  maxSuggestions: 8,
  placeholder: 'Add a tag…',
  label: undefined,
  disabled: false,
  compact: false
});

const emit = defineEmits<{
  'update:modelValue': [value: string[]];
  /** Requests creation of a new tag with this name. */
  create: [name: string];
  select: [tag: SelectableTag];
  remove: [tagId: string];
}>();

const query = ref<string>('');
const isOpen = ref<boolean>(false);
const activeIndex = ref<number>(-1);
const inputRef = ref<HTMLInputElement | null>(null);
const listboxId = `tag-selector-${useId()}`;

/** Selected tags resolved against the available list, preserving selection order. */
const selectedTags = computed<SelectableTag[]>(() =>
  props.modelValue
    .map((id) => props.availableTags.find((tag) => tag.id === id))
    .filter((tag): tag is SelectableTag => tag !== undefined)
);

const normalizedQuery = computed<string>(() => query.value.trim().toLowerCase());

/** Available tags matching the query and not already selected. */
const suggestions = computed<SelectableTag[]>(() => {
  const selected = new Set(props.modelValue);
  const candidates = props.availableTags.filter((tag) => !selected.has(tag.id));

  const filtered =
    normalizedQuery.value.length === 0
      ? candidates
      : candidates.filter((tag) => tag.name.toLowerCase().includes(normalizedQuery.value));

  return [...filtered]
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    .slice(0, props.maxSuggestions);
});

/** True when the typed name can be created (not an exact existing match). */
const canCreate = computed<boolean>(() => {
  if (!props.allowCreate) return false;
  const name = query.value.trim();
  if (name.length === 0 || name.length > 40) return false;
  return !props.availableTags.some((tag) => tag.name.toLowerCase() === name.toLowerCase());
});

/** Rows rendered in the listbox: suggestions first, then the create row. */
const optionCount = computed<number>(() => suggestions.value.length + (canCreate.value ? 1 : 0));

function openList(): void {
  if (props.disabled) return;
  isOpen.value = true;
}

function closeList(): void {
  isOpen.value = false;
  activeIndex.value = -1;
}

function addTag(tag: SelectableTag): void {
  if (props.modelValue.includes(tag.id)) return;
  emit('update:modelValue', [...props.modelValue, tag.id]);
  emit('select', tag);
  query.value = '';
  activeIndex.value = -1;
  void nextTick(() => inputRef.value?.focus());
}

function createTag(): void {
  const name = query.value.trim();
  if (!canCreate.value || name.length === 0) return;
  emit('create', name);
  query.value = '';
  activeIndex.value = -1;
  closeList();
}

function removeTag(tagId: string): void {
  emit('update:modelValue', props.modelValue.filter((id) => id !== tagId));
  emit('remove', tagId);
}

/** Commits the active row, or the first suggestion when nothing is highlighted. */
function commitActive(): void {
  const active = activeIndex.value;

  if (active >= 0 && active < suggestions.value.length) {
    const tag = suggestions.value[active];
    if (tag) addTag(tag);
    return;
  }

  if (canCreate.value && (active === suggestions.value.length || active === -1)) {
    createTag();
    return;
  }

  const first = suggestions.value[0];
  if (first) addTag(first);
}

function moveActive(step: number): void {
  if (optionCount.value === 0) return;
  const current = activeIndex.value;
  const next = current === -1 ? (step > 0 ? 0 : optionCount.value - 1) : current + step;
  // Wrap around both ends of the list.
  activeIndex.value = (next + optionCount.value) % optionCount.value;
}

function handleKeydown(event: KeyboardEvent): void {
  switch (event.key) {
    case 'ArrowDown':
      event.preventDefault();
      openList();
      moveActive(1);
      break;
    case 'ArrowUp':
      event.preventDefault();
      openList();
      moveActive(-1);
      break;
    case 'Enter':
      event.preventDefault();
      commitActive();
      break;
    case 'Escape':
      event.preventDefault();
      if (query.value.length > 0) {
        query.value = '';
      } else {
        closeList();
      }
      break;
    case 'Backspace':
      if (query.value.length === 0) {
        const last = props.modelValue[props.modelValue.length - 1];
        if (last !== undefined) {
          event.preventDefault();
          removeTag(last);
        }
      }
      break;
    case 'Tab':
      closeList();
      break;
    default:
      break;
  }
}
</script>

<template>
  <div class="w-full">
    <label
      v-if="props.label"
      :for="`${listboxId}-input`"
      class="block mb-1.5 text-xs font-medium text-zinc-600 dark:text-zinc-400"
    >
      {{ props.label }}
    </label>

    <div
      class="relative w-full rounded-xl border bg-white dark:bg-zinc-900 transition-colors"
      :class="[
        isOpen
          ? 'border-zinc-400 dark:border-zinc-500 ring-2 ring-zinc-400/20'
          : 'border-zinc-200 dark:border-zinc-700',
        props.disabled ? 'opacity-60' : ''
      ]"
    >
      <div class="flex flex-wrap items-center gap-1.5 px-2.5 py-1.5">
        <UiBadge
          v-for="tag in selectedTags"
          :key="tag.id"
          size="sm"
          removable
          :dot-color="tag.color"
          :remove-label="`Remove tag ${tag.name}`"
          class="max-w-40"
          @remove="removeTag(tag.id)"
        >
          {{ tag.name }}
        </UiBadge>

        <div class="flex-1 flex items-center gap-1.5 min-w-28">
          <TagIcon class="w-3.5 h-3.5 text-zinc-400 shrink-0" aria-hidden="true" />
          <input
            :id="`${listboxId}-input`"
            ref="inputRef"
            v-model="query"
            type="text"
            role="combobox"
            :placeholder="props.placeholder"
            :disabled="props.disabled"
            :aria-expanded="isOpen ? 'true' : 'false'"
            :aria-controls="isOpen ? listboxId : undefined"
            :aria-autocomplete="'list'"
            :aria-activedescendant="activeIndex >= 0 ? `${listboxId}-option-${activeIndex}` : undefined"
            class="flex-1 min-w-0 bg-transparent text-sm text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 focus:outline-none"
            :class="props.compact ? 'min-h-9 md:min-h-7' : 'min-h-11 md:min-h-8'"
            @focus="openList"
            @keydown="handleKeydown"
            @blur="closeList"
          />
        </div>
      </div>

      <ul
        v-if="isOpen"
        :id="listboxId"
        role="listbox"
        aria-label="Tag suggestions"
        class="absolute left-0 right-0 top-full z-40 mt-1 max-h-64 overflow-y-auto p-1 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 shadow-lg animate-pop-in"
      >
        <li
          v-for="(tag, index) in suggestions"
          :id="`${listboxId}-option-${index}`"
          :key="tag.id"
          role="option"
          :aria-selected="activeIndex === index"
          class="flex items-center gap-2 min-h-11 md:min-h-9 px-2.5 rounded-lg text-sm cursor-pointer"
          :class="
            activeIndex === index
              ? 'bg-zinc-100 dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100'
              : 'text-zinc-700 dark:text-zinc-200'
          "
          @pointerdown.prevent="addTag(tag)"
          @mousemove="activeIndex = index"
        >
          <span
            class="w-2 h-2 rounded-full shrink-0"
            :style="{ backgroundColor: tag.color }"
            aria-hidden="true"
          />
          <span class="truncate">{{ tag.name }}</span>
        </li>

        <li
          v-if="canCreate"
          :id="`${listboxId}-option-${suggestions.length}`"
          role="option"
          :aria-selected="activeIndex === suggestions.length"
          class="flex items-center gap-2 min-h-11 md:min-h-9 px-2.5 rounded-lg text-sm cursor-pointer"
          :class="
            activeIndex === suggestions.length
              ? 'bg-zinc-100 dark:bg-zinc-800 text-blue-700 dark:text-blue-300'
              : 'text-blue-600 dark:text-blue-400'
          "
          @pointerdown.prevent="createTag"
          @mousemove="activeIndex = suggestions.length"
        >
          <Plus class="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span class="truncate">Create “{{ query.trim() }}”</span>
        </li>

        <li
          v-if="optionCount === 0"
          class="px-2.5 py-2 text-xs text-zinc-400 dark:text-zinc-500"
          aria-hidden="true"
        >
          {{ props.availableTags.length === 0 ? 'No tags yet — type to create one.' : 'All tags are already attached.' }}
        </li>
      </ul>
    </div>
  </div>
</template>
