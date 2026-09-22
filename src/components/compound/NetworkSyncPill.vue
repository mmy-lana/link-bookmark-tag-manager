<script setup lang="ts">
/**
 * NetworkSyncPill — connectivity and outbox status indicator.
 *
 * Reads the shared `useSyncStore`, so the pill reflects the real queue depth,
 * retry failures and the last successful pull time. It is also the manual
 * recovery surface: when deliveries are parked, the pill offers a retry that
 * clears the retry ceiling and re-flushes immediately.
 */
import { computed } from 'vue';
import { AlertCircle, Check, CloudOff, Loader2, RefreshCw, Settings2 } from '@lucide/vue';
import UiButton from '@/components/ui/UiButton.vue';
import { useSyncStore, type SyncEngineStatus } from '@/stores/useSyncStore';

interface Props {
  /** `icon` renders a square badge only (used in dense headers). */
  variant?: 'full' | 'compact' | 'icon';
}

const props = withDefaults(defineProps<Props>(), { variant: 'full' });

const syncStore = useSyncStore();

interface StatusVisual {
  label: string;
  icon: typeof Check;
  classes: string;
  iconClasses: string;
  spinning: boolean;
}

/** Tone, icon and copy per engine status. */
const VISUALS: Record<SyncEngineStatus, StatusVisual> = {
  unconfigured: {
    label: 'Local only',
    icon: Settings2,
    classes: 'bg-zinc-100 text-zinc-600 border-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:border-zinc-700',
    iconClasses: 'text-zinc-500',
    spinning: false
  },
  offline: {
    label: 'Offline',
    icon: CloudOff,
    classes: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900',
    iconClasses: 'text-amber-500',
    spinning: false
  },
  syncing: {
    label: 'Syncing',
    icon: Loader2,
    classes: 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-900',
    iconClasses: 'text-blue-500',
    spinning: true
  },
  error: {
    label: 'Sync failed',
    icon: AlertCircle,
    classes: 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-900',
    iconClasses: 'text-red-500',
    spinning: false
  },
  pending: {
    label: 'Pending',
    icon: RefreshCw,
    classes: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900',
    iconClasses: 'text-amber-500',
    spinning: false
  },
  synced: {
    label: 'Saved',
    icon: Check,
    classes: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900',
    iconClasses: 'text-emerald-500',
    spinning: false
  }
};

const visual = computed<StatusVisual>(() => VISUALS[syncStore.status]);

/** Status text, with the pending count when mutations are waiting. */
const label = computed<string>(() => {
  if (syncStore.status === 'pending') {
    const count = syncStore.pendingCount;
    return `${count} pending`;
  }
  if (syncStore.status === 'error') {
    return `${syncStore.failedCount} failed`;
  }
  return visual.value.label;
});

/** Tooltip explaining the current state in one sentence. */
const description = computed<string>(() => {
  const lastSynced = syncStore.lastSyncedAt;
  const lastSyncedText = lastSynced
    ? `Last synced ${new Date(lastSynced).toLocaleString()}`
    : 'Never synced on this device';

  switch (syncStore.status) {
    case 'unconfigured':
      return 'Supabase credentials are missing: everything stays on this device.';
    case 'offline':
      return `Working offline. Changes are queued locally. ${lastSyncedText}.`;
    case 'syncing':
      return 'Uploading queued changes and pulling remote updates.';
    case 'error':
      return `${syncStore.failedCount} change(s) could not be delivered. Select to retry.`;
    case 'pending':
      return `${syncStore.pendingCount} change(s) waiting to upload. ${lastSyncedText}.`;
    case 'synced':
    default:
      return `All changes are saved. ${lastSyncedText}.`;
  }
});

const canRetry = computed<boolean>(
  () => syncStore.hasFailedMutations || (syncStore.status === 'pending' && syncStore.isOnline)
);

async function handleRetry(): Promise<void> {
  if (syncStore.hasFailedMutations) {
    await syncStore.retryFailed();
    return;
  }
  await syncStore.syncNow();
}

const showLabel = computed<boolean>(() => props.variant === 'full');
</script>

<template>
  <div class="inline-flex items-center gap-1">
    <button
      type="button"
      class="inline-flex items-center gap-1.5 min-h-11 md:min-h-7 px-2 rounded-full border text-[11px] font-medium transition-colors"
      :class="[visual.classes, props.variant === 'icon' ? 'min-w-11 md:min-w-7 justify-center px-0' : '']"
      :title="description"
      :aria-label="`Sync status: ${label}. ${description}`"
      @click="canRetry ? handleRetry() : undefined"
    >
      <component
        :is="visual.icon"
        class="w-3.5 h-3.5 shrink-0"
        :class="[visual.iconClasses, visual.spinning ? 'animate-spin' : '']"
        aria-hidden="true"
      />
      <span v-if="showLabel" class="truncate max-w-32">{{ label }}</span>
    </button>

    <UiButton
      v-if="syncStore.hasFailedMutations && props.variant !== 'icon'"
      size="sm"
      variant="ghost"
      aria-label="Retry failed synchronization"
      @click="handleRetry"
    >
      Retry
    </UiButton>
  </div>
</template>
