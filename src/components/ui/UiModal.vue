<script setup lang="ts">
/**
 * UiModal — accessible overlay surface.
 *
 * Responsive contract (see the plan's breakpoint matrix):
 *  - below 768px it renders as a bottom sheet anchored to the viewport edge,
 *    animated upward and padded for the home indicator/bottom safe area;
 *  - from 768px upward it renders as a centered dialog.
 *
 * Accessibility contract:
 *  - `role="dialog"` + `aria-modal`, labelled by the title and described by the
 *    optional description;
 *  - focus moves into the panel on open, is trapped while open (Tab/Shift+Tab),
 *    and returns to the previously focused element on close;
 *  - Escape and backdrop clicks close the modal when allowed;
 *  - body scrolling is locked through a reference-counted lock.
 */
import { computed, nextTick, ref, useId, watch } from 'vue';
import { X } from '@lucide/vue';
import UiButton from './UiButton.vue';
import type { ModalSize } from '@/types/ui';
import { useFocusTrap } from '@/composables/useFocusTrap';

interface Props {
  /** Two-way open state. */
  open: boolean;
  title: string;
  /** Secondary line under the title, wired to `aria-describedby`. */
  description?: string;
  size?: ModalSize;
  /** Close when the backdrop is tapped (default `true`). */
  closeOnBackdrop?: boolean;
  /** Close on Escape (default `true`). */
  closeOnEscape?: boolean;
  /** Render the header close button (default `true`). */
  showClose?: boolean;
  /** Hides the drag handle of the mobile bottom sheet. */
  hideSheetHandle?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  description: undefined,
  size: 'md',
  closeOnBackdrop: true,
  closeOnEscape: true,
  showClose: true,
  hideSheetHandle: false
});

const emit = defineEmits<{
  'update:open': [value: boolean];
  close: [];
  /** Emitted after the panel is mounted and focus has been placed. */
  opened: [];
}>();

const panelRef = ref<HTMLElement | null>(null);
const titleId = `ui-modal-title-${useId()}`;
const descriptionId = `ui-modal-description-${useId()}`;

const SIZE_CLASSES: Record<ModalSize, string> = {
  sm: 'md:max-w-sm',
  md: 'md:max-w-lg',
  lg: 'md:max-w-2xl'
};

function close(): void {
  emit('update:open', false);
  emit('close');
}

function handleBackdropClick(): void {
  if (props.closeOnBackdrop) {
    close();
  }
}

/**
 * Focus trapping, Escape handling, scroll locking and focus restoration are
 * shared with the inspection drawer through `useFocusTrap`, so both overlays
 * behave identically and the DOM logic exists in exactly one place.
 */
useFocusTrap({
  isOpen: computed(() => props.open),
  container: panelRef,
  onEscape: () => {
    if (props.closeOnEscape) close();
  }
});

// Reported once the panel is mounted and focus has been placed.
watch(
  () => props.open,
  async (isOpen) => {
    if (!isOpen) return;
    await nextTick();
    emit('opened');
  },
  { immediate: true }
);
</script>

<template>
  <Teleport to="body">
    <Transition
      enter-active-class="animate-fade-in"
      leave-active-class="animate-fade-out"
      appear
    >
      <div
        v-if="props.open"
        class="fixed inset-0 bg-black/45 backdrop-blur-xs z-50"
        aria-hidden="true"
        @click="handleBackdropClick"
      />
    </Transition>

    <Transition
      enter-active-class="max-md:animate-sheet-up md:animate-pop-in"
      leave-active-class="max-md:animate-sheet-down md:animate-pop-out"
      appear
    >
      <div
        v-if="props.open"
        class="fixed inset-0 z-50 flex items-end justify-center md:items-center md:p-4 pointer-events-none"
      >
        <section
          ref="panelRef"
          role="dialog"
          aria-modal="true"
          tabindex="-1"
          :aria-labelledby="titleId"
          :aria-describedby="props.description ? descriptionId : undefined"
          class="pointer-events-auto flex flex-col w-full max-h-[92vh] md:max-h-[85vh] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-t-2xl md:rounded-2xl shadow-2xl outline-none"
          :class="SIZE_CLASSES[props.size]"
        >
          <!-- Mobile drag handle (visual affordance for the sheet). -->
          <div
            v-if="!props.hideSheetHandle"
            class="md:hidden flex justify-center pt-2.5 shrink-0"
            aria-hidden="true"
          >
            <span class="w-9 h-1 rounded-full bg-zinc-300 dark:bg-zinc-700" />
          </div>

          <!-- div, not header: a <header> here teleports to body level and
               duplicates the app bar's banner landmark (axe landmark-unique). -->
          <div
            class="flex items-start justify-between gap-3 px-4 md:px-5 pt-3 md:pt-5 pb-3 shrink-0"
          >
            <div class="min-w-0">
              <h2
                :id="titleId"
                class="text-base font-semibold text-zinc-900 dark:text-zinc-100 truncate"
              >
                {{ props.title }}
              </h2>
              <p
                v-if="props.description"
                :id="descriptionId"
                class="mt-1 text-xs text-zinc-500 dark:text-zinc-400"
              >
                {{ props.description }}
              </p>
            </div>

            <UiButton
              v-if="props.showClose"
              size="icon"
              variant="ghost"
              aria-label="Close dialog"
              class="shrink-0 -mt-1 -mr-1"
              @click="close"
            >
              <X class="w-5 h-5" aria-hidden="true" />
            </UiButton>
          </div>

          <div class="flex-1 overflow-y-auto px-4 md:px-5 pb-4">
            <slot />
          </div>

          <footer
            v-if="$slots.footer"
            class="shrink-0 px-4 md:px-5 py-3.5 border-t border-zinc-200 dark:border-zinc-800 pb-safe"
          >
            <slot name="footer" />
          </footer>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>
