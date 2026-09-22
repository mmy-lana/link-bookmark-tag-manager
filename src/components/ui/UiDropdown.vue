<script setup lang="ts">
/**
 * UiDropdown — contextual action menu opened by click or tap.
 *
 * Accessibility contract:
 *  - the trigger carries `aria-haspopup="menu"` and `aria-expanded`;
 *  - the menu is a `role="menu"` with `role="menuitem"` entries and roving
 *    `tabindex`, navigable with ArrowUp/ArrowDown/Home/End/Enter/Space;
 *  - Escape closes the menu and returns focus to the trigger;
 *  - a click outside (pointerdown) closes it without stealing the click.
 *
 * The menu content is rendered through a slot so callers can compose arbitrary
 * rows; `close()` is exposed to slot content for items that must dismiss it.
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import type { DropdownAction } from '@/types/ui';
import { createUuid } from '@/utils/id';

interface Props {
  /** Menu entries rendered top to bottom. */
  items: DropdownAction[];
  /** Horizontal anchoring relative to the trigger. */
  align?: 'start' | 'end';
  /** Accessible name of the trigger. */
  label?: string;
  /** Disables opening the menu. */
  disabled?: boolean;
  /** Renders the menu above the trigger instead of below. */
  placement?: 'bottom' | 'top';
}

const props = withDefaults(defineProps<Props>(), {
  align: 'end',
  label: 'Open actions menu',
  disabled: false,
  placement: 'bottom'
});

const emit = defineEmits<{
  select: [actionId: string];
  open: [];
  close: [];
}>();

const rootRef = ref<HTMLElement | null>(null);
const menuRef = ref<HTMLElement | null>(null);
const triggerRef = ref<HTMLButtonElement | null>(null);
const isOpen = ref<boolean>(false);
const activeIndex = ref<number>(-1);

const menuId = `ui-dropdown-${createUuid()}`;

/** Indices of entries that can actually receive focus. */
const enabledIndexes = computed<number[]>(() =>
  props.items.reduce<number[]>((accumulator, item, index) => {
    if (!item.disabled) accumulator.push(index);
    return accumulator;
  }, [])
);

const menuPositionClasses = computed<string[]>(() => [
  'absolute z-50 min-w-48 max-w-[min(20rem,calc(100vw-1.5rem))] p-1',
  'rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 shadow-lg',
  props.align === 'end' ? 'right-0' : 'left-0',
  props.placement === 'bottom' ? 'top-full mt-1' : 'bottom-full mb-1'
]);

function openMenu(): void {
  if (props.disabled || isOpen.value) return;
  isOpen.value = true;
  activeIndex.value = enabledIndexes.value[0] ?? -1;
  emit('open');

  void nextTick(() => {
    focusItem(activeIndex.value);
  });
}

function closeMenu(restoreFocus = false): void {
  if (!isOpen.value) return;
  isOpen.value = false;
  activeIndex.value = -1;
  emit('close');

  if (restoreFocus) {
    triggerRef.value?.focus();
  }
}

function toggleMenu(): void {
  if (isOpen.value) {
    closeMenu();
  } else {
    openMenu();
  }
}

function focusItem(index: number): void {
  if (index < 0) return;
  const buttons = menuRef.value?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
  // preventScroll keeps the popover anchored to its trigger on small screens.
  buttons?.[index]?.focus({ preventScroll: true });
}

/** Moves the roving focus by `step` entries, wrapping at both ends. */
function moveActive(step: number): void {
  const indexes = enabledIndexes.value;
  if (indexes.length === 0) return;

  const currentPosition = indexes.indexOf(activeIndex.value);
  const nextPosition =
    currentPosition === -1
      ? step > 0
        ? 0
        : indexes.length - 1
      : (currentPosition + step + indexes.length) % indexes.length;

  const nextIndex = indexes[nextPosition];
  if (nextIndex === undefined) return;

  activeIndex.value = nextIndex;
  focusItem(nextIndex);
}

function selectItem(item: DropdownAction): void {
  if (item.disabled) return;
  emit('select', item.id);
  closeMenu(true);
}

function handleTriggerKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    openMenu();
  }
}

function handleMenuKeydown(event: KeyboardEvent): void {
  switch (event.key) {
    case 'ArrowDown':
      event.preventDefault();
      moveActive(1);
      break;
    case 'ArrowUp':
      event.preventDefault();
      moveActive(-1);
      break;
    case 'Home': {
      event.preventDefault();
      const first = enabledIndexes.value[0];
      if (first !== undefined) {
        activeIndex.value = first;
        focusItem(first);
      }
      break;
    }
    case 'End': {
      event.preventDefault();
      const last = enabledIndexes.value[enabledIndexes.value.length - 1];
      if (last !== undefined) {
        activeIndex.value = last;
        focusItem(last);
      }
      break;
    }
    case 'Escape':
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      break;
    case 'Tab':
      closeMenu();
      break;
    default:
      break;
  }
}

/** Closes on any pointer press outside the component subtree. */
function handleDocumentPointerDown(event: PointerEvent): void {
  const target = event.target;
  if (!(target instanceof Node)) return;
  if (rootRef.value?.contains(target)) return;
  closeMenu();
}

watch(isOpen, (open) => {
  if (open) {
    document.addEventListener('pointerdown', handleDocumentPointerDown, true);
    window.addEventListener('resize', closeMenuOnResize);
    window.addEventListener('scroll', closeMenuOnResize, true);
  } else {
    document.removeEventListener('pointerdown', handleDocumentPointerDown, true);
    window.removeEventListener('resize', closeMenuOnResize);
    window.removeEventListener('scroll', closeMenuOnResize, true);
  }
});

/** A detached popover would float over unrelated content after layout changes. */
function closeMenuOnResize(): void {
  closeMenu();
}

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', handleDocumentPointerDown, true);
  window.removeEventListener('resize', closeMenuOnResize);
  window.removeEventListener('scroll', closeMenuOnResize, true);
});

defineExpose({ openMenu, closeMenu, isOpen });
</script>

<template>
  <div ref="rootRef" class="relative inline-flex">
    <button
      ref="triggerRef"
      type="button"
      class="inline-flex items-center justify-center rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:text-zinc-100 dark:hover:bg-zinc-800 transition-colors disabled:opacity-50 disabled:pointer-events-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
      :aria-label="props.label"
      :aria-haspopup="'menu'"
      :aria-expanded="isOpen ? 'true' : 'false'"
      :aria-controls="isOpen ? menuId : undefined"
      :disabled="props.disabled"
      @click="toggleMenu"
      @keydown="handleTriggerKeydown"
    >
      <slot name="trigger" />
    </button>

    <Transition enter-active-class="animate-pop-in" leave-active-class="animate-pop-out">
      <div
        v-if="isOpen"
        :id="menuId"
        ref="menuRef"
        role="menu"
        :aria-label="props.label"
        :class="menuPositionClasses"
        tabindex="-1"
        @keydown="handleMenuKeydown"
      >
        <template v-for="item in props.items" :key="item.id">
          <div
            v-if="item.separated"
            class="my-1 h-px bg-zinc-200 dark:bg-zinc-700"
            role="separator"
            aria-hidden="true"
          />
          <button
            type="button"
            role="menuitem"
            class="w-full flex items-center gap-2.5 min-h-11 md:min-h-9 px-3 py-2 rounded-lg text-left text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-blue-600 disabled:opacity-45 disabled:pointer-events-none"
            :class="
              item.tone === 'danger'
                ? 'text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40'
                : 'text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800'
            "
            :disabled="item.disabled"
            :tabindex="activeIndex === props.items.indexOf(item) ? 0 : -1"
            @click="selectItem(item)"
          >
            <component
              :is="item.icon"
              v-if="item.icon"
              class="w-4 h-4 shrink-0"
              aria-hidden="true"
            />
            <span class="flex-1 truncate">{{ item.label }}</span>
            <span v-if="item.hint" class="text-[11px] text-zinc-400 shrink-0">{{ item.hint }}</span>
          </button>
        </template>

        <p
          v-if="props.items.length === 0"
          class="px-3 py-2 text-xs text-zinc-400 dark:text-zinc-500"
        >
          No actions available
        </p>

        <slot :close="() => closeMenu(true)" />
      </div>
    </Transition>
  </div>
</template>
