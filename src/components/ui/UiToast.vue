<script setup lang="ts">
/**
 * UiToast — host that renders the shared notification queue.
 *
 * Mounted once in the app shell. Notifications are pushed from anywhere through
 * `useToast()`. Sizing follows the responsive matrix: full-width, top-anchored
 * banners on phones (clear of the status bar via safe-area padding) and a
 * bottom-right stack on tablet/desktop.
 *
 * `error` notifications are announced assertively, everything else politely, so
 * a screen reader interrupts for failures but not for confirmations.
 */
import { computed } from 'vue';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from '@lucide/vue';
import UiButton from './UiButton.vue';
import { useToast, type ToastMessage, type ToastTone } from '@/composables/useToast';

const { toasts, dismissToast } = useToast();

/** Tone → icon, color and semantics. */
const TONE_CONFIG: Record<
  ToastTone,
  { icon: typeof Info; iconClass: string; role: 'status' | 'alert'; live: 'polite' | 'assertive' }
> = {
  info: { icon: Info, iconClass: 'text-blue-500', role: 'status', live: 'polite' },
  success: { icon: CheckCircle2, iconClass: 'text-emerald-500', role: 'status', live: 'polite' },
  warning: { icon: AlertTriangle, iconClass: 'text-amber-500', role: 'status', live: 'polite' },
  error: { icon: AlertCircle, iconClass: 'text-red-500', role: 'alert', live: 'assertive' }
};

const visibleToasts = computed<readonly ToastMessage[]>(() => toasts.value);

function configFor(tone: ToastTone): (typeof TONE_CONFIG)[ToastTone] {
  return TONE_CONFIG[tone];
}

/** Runs a toast action and dismisses the notification afterwards. */
function runAction(toast: ToastMessage): void {
  toast.action?.handler();
  dismissToast(toast.id);
}
</script>

<template>
  <div
    class="fixed inset-x-0 top-0 z-[60] flex flex-col items-stretch gap-2 px-3 pt-3 pointer-events-none sm:inset-x-auto sm:right-4 sm:bottom-4 sm:top-auto sm:items-end sm:px-0 sm:pt-0 pt-safe"
  >
    <TransitionGroup
      enter-active-class="animate-toast-in"
      leave-active-class="animate-fade-out"
      move-class="transition-transform duration-200"
    >
      <div
        v-for="toast in visibleToasts"
        :key="toast.id"
        :role="configFor(toast.tone).role"
        :aria-live="configFor(toast.tone).live"
        class="pointer-events-auto flex items-start gap-2.5 w-full sm:w-[22rem] px-3.5 py-3 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 shadow-lg"
      >
        <component
          :is="configFor(toast.tone).icon"
          class="w-4 h-4 mt-0.5 shrink-0"
          :class="configFor(toast.tone).iconClass"
          aria-hidden="true"
        />

        <div class="flex-1 min-w-0">
          <p class="text-sm font-medium text-zinc-900 dark:text-zinc-100">
            {{ toast.title }}
          </p>
          <p
            v-if="toast.description"
            class="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400 break-words"
          >
            {{ toast.description }}
          </p>

          <div v-if="toast.action" class="mt-2">
            <UiButton size="sm" variant="outline" @click="runAction(toast)">
              {{ toast.action.label }}
            </UiButton>
          </div>
        </div>

        <UiButton
          size="icon"
          variant="ghost"
          aria-label="Dismiss notification"
          class="-mt-1 -mr-1 shrink-0"
          @click="dismissToast(toast.id)"
        >
          <X class="w-4 h-4" aria-hidden="true" />
        </UiButton>
      </div>
    </TransitionGroup>
  </div>
</template>
