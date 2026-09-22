/**
 * Toast notifications.
 *
 * A single module-level queue is rendered by the `UiToast` host, which is
 * mounted once in the app shell. Any store or component can push a toast
 * without knowing where the host lives.
 */
import { computed, readonly, ref, type ComputedRef, type Ref } from 'vue';

/** Semantic tone of a toast; drives color and the default icon. */
export type ToastTone = 'info' | 'success' | 'warning' | 'error';

/** A queued notification. */
export interface ToastMessage {
  id: string;
  tone: ToastTone;
  title: string;
  /** Optional second line with detail, e.g. the failure reason. */
  description?: string;
  /** Auto-dismiss delay in ms; `0` keeps the toast until dismissed. */
  duration: number;
  /** Optional action rendered as a button, e.g. "Retry". */
  action?: { label: string; handler: () => void };
  created_at: number;
}

/** Shape accepted by `pushToast`; the id and timestamp are generated. */
export interface ToastInput {
  tone?: ToastTone;
  title: string;
  description?: string;
  duration?: number;
  action?: { label: string; handler: () => void };
}

/** Default auto-dismiss delays per tone. Errors stay longer and can be retried. */
const DEFAULT_DURATIONS: Record<ToastTone, number> = {
  info: 4_000,
  success: 3_000,
  warning: 5_000,
  error: 7_000
};

/** Upper bound on simultaneously visible toasts, oldest dropped first. */
const MAX_VISIBLE_TOASTS = 4;

const toasts = ref<ToastMessage[]>([]);
const timers = new Map<string, ReturnType<typeof setTimeout>>();

function clearTimer(id: string): void {
  const timer = timers.get(id);
  if (timer !== undefined) {
    clearTimeout(timer);
    timers.delete(id);
  }
}

/** Removes one toast and cancels its dismissal timer. */
export function dismissToast(id: string): void {
  clearTimer(id);
  toasts.value = toasts.value.filter((toast) => toast.id !== id);
}

/** Removes every toast, e.g. on sign-out. */
export function clearToasts(): void {
  timers.forEach((timer) => clearTimeout(timer));
  timers.clear();
  toasts.value = [];
}

/** Queues a toast and returns its id. */
export function pushToast(input: ToastInput): string {
  const tone: ToastTone = input.tone ?? 'info';
  const duration = input.duration ?? DEFAULT_DURATIONS[tone];

  const toast: ToastMessage = {
    id: crypto.randomUUID(),
    tone,
    title: input.title,
    description: input.description,
    duration,
    action: input.action,
    created_at: Date.now()
  };

  toasts.value = [...toasts.value, toast].slice(-MAX_VISIBLE_TOASTS);

  if (duration > 0) {
    const timer = setTimeout(() => dismissToast(toast.id), duration);
    timers.set(toast.id, timer);
  }

  return toast.id;
}

/** Convenience helpers for the four tones. */
export function toastInfo(title: string, description?: string): string {
  return pushToast({ tone: 'info', title, description });
}

export function toastSuccess(title: string, description?: string): string {
  return pushToast({ tone: 'success', title, description });
}

export function toastWarning(title: string, description?: string): string {
  return pushToast({ tone: 'warning', title, description });
}

export function toastError(title: string, description?: string): string {
  return pushToast({ tone: 'error', title, description });
}

export interface ToastApi {
  /** Live toast list, read-only for consumers. */
  toasts: Readonly<Ref<readonly ToastMessage[]>>;
  hasToasts: ComputedRef<boolean>;
  pushToast: typeof pushToast;
  dismissToast: typeof dismissToast;
  clearToasts: typeof clearToasts;
  toastInfo: typeof toastInfo;
  toastSuccess: typeof toastSuccess;
  toastWarning: typeof toastWarning;
  toastError: typeof toastError;
}

/** Composable facade over the shared toast queue. */
export function useToast(): ToastApi {
  return {
    toasts: readonly(toasts),
    hasToasts: computed(() => toasts.value.length > 0),
    pushToast,
    dismissToast,
    clearToasts,
    toastInfo,
    toastSuccess,
    toastWarning,
    toastError
  };
}
