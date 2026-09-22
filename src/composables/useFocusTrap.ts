/**
 * Overlay focus management.
 *
 * Shared by every modal surface (the centered/sheet dialog and the inspection
 * drawer) so keyboard behaviour is implemented exactly once:
 *
 *  - on open: remember the previously focused element, optionally lock body
 *    scrolling, then move focus into the container;
 *  - while open: Tab/Shift+Tab cycle inside the container, Escape invokes the
 *    caller's close handler;
 *  - on close: release the scroll lock and restore focus to where it was.
 *
 * Every DOM access is guarded, so importing or rendering a component that uses
 * this composable is safe without a document (server render, render harness).
 */
import { nextTick, watch, type Ref } from 'vue';
import { lockBodyScroll, unlockBodyScroll } from './useResponsiveLayout';

/** Selector for elements that can receive keyboard focus. */
const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(', ');

export interface FocusTrapOptions {
  /** Reactive open state of the overlay. */
  isOpen: Ref<boolean>;
  /** Element that contains the trap. */
  container: Ref<HTMLElement | null>;
  /** Invoked when Escape is pressed inside the overlay. */
  onEscape: () => void;
  /** Prevents the page behind the overlay from scrolling (default `true`). */
  lockScroll?: boolean;
  /** Focused first when the overlay opens; falls back to the first focusable. */
  initialFocus?: Ref<HTMLElement | null>;
}

/** Visible, focusable descendants of the container, in DOM order. */
export function getFocusableElements(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];

  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => !element.hasAttribute('disabled') && element.getClientRects().length > 0
  );
}

/** Focuses an element without letting the browser scroll it into view. */
export function focusWithoutScroll(element: HTMLElement | null): void {
  element?.focus({ preventScroll: true });
}

export function useFocusTrap(options: FocusTrapOptions): void {
  const canUseDom = typeof document !== 'undefined';
  const shouldLockScroll = options.lockScroll ?? true;

  let previouslyFocused: HTMLElement | null = null;
  let scrollLocked = false;
  let listenerAttached = false;

  function releaseScrollLock(): void {
    if (scrollLocked) {
      unlockBodyScroll();
      scrollLocked = false;
    }
  }

  function handleKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.stopPropagation();
      options.onEscape();
      return;
    }

    if (event.key !== 'Tab') return;

    const focusable = getFocusableElements(options.container.value);
    const first = focusable[0];
    const last = focusable[focusable.length - 1];

    if (!first || !last) {
      // Nothing focusable inside: keep focus on the container itself.
      event.preventDefault();
      focusWithoutScroll(options.container.value);
      return;
    }

    const active = document.activeElement;

    if (event.shiftKey && (active === first || active === options.container.value)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function attachListener(): void {
    const container = options.container.value;
    if (!container || listenerAttached) return;
    container.addEventListener('keydown', handleKeydown);
    listenerAttached = true;
  }

  function detachListener(): void {
    const container = options.container.value;
    container?.removeEventListener('keydown', handleKeydown);
    listenerAttached = false;
  }

  watch(
    options.isOpen,
    async (open) => {
      if (!canUseDom) return;

      if (open) {
        previouslyFocused =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;

        if (shouldLockScroll && !scrollLocked) {
          lockBodyScroll();
          scrollLocked = true;
        }

        await nextTick();
        attachListener();
        const target = options.initialFocus?.value ?? getFocusableElements(options.container.value)[0];
        focusWithoutScroll(target ?? options.container.value);
        return;
      }

      detachListener();
      releaseScrollLock();

      if (previouslyFocused && document.contains(previouslyFocused)) {
        previouslyFocused.focus();
      }
      previouslyFocused = null;
    },
    // Covers overlays mounted already open (deep link, restored UI state).
    { immediate: true }
  );

  // Safety net: never leave the page scroll-locked if the overlay unmounts.
  if (canUseDom) {
    window.addEventListener('beforeunload', releaseScrollLock);
  }
}
