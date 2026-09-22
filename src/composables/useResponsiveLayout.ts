/**
 * Responsive layout primitives.
 *
 * Breakpoints mirror the responsive matrix in the plan:
 *  360 / 390 / 430px → mobile, 768px → tablet, 1024px+ → desktop.
 *
 * Values are exposed as reactive refs backed by a single `matchMedia` listener
 * per query, so any number of components can consume them without registering
 * listeners of their own.
 */
import { computed, readonly, ref, type ComputedRef, type Ref } from 'vue';

/** Breakpoint boundaries in CSS pixels, kept in sync with Tailwind defaults. */
export const BREAKPOINTS = {
  /** Smallest supported phone (Galaxy S8 / A-series). */
  mobileSmall: 360,
  /** iPhone 12–16 portrait. */
  mobile: 390,
  /** iPhone Pro Max / Plus portrait. */
  mobileLarge: 430,
  /** Tablet portrait (iPad). */
  tablet: 768,
  /** Desktop where the sidebar becomes permanent. */
  desktop: 1024
} as const;

/** `md` breakpoint: below it, modal surfaces render as bottom sheets. */
const TABLET_QUERY = '(min-width: 768px)';
/** `lg` breakpoint: at and above it, the sidebar is a fixed rail. */
const DESKTOP_QUERY = '(min-width: 1024px)';
/** Coarse pointer detection: hover-only affordances are unsafe here. */
const TOUCH_QUERY = '(hover: none), (pointer: coarse)';

/**
 * Creates a document-lifetime reactive media query.
 *
 * These are app singletons created at module evaluation, outside any effect
 * scope, so `onScopeDispose` cannot be used here (it would warn in the browser).
 * The listeners intentionally live for the lifetime of the document instead.
 */
function createMediaQuery(query: string): Ref<boolean> {
  const matches = ref<boolean>(false);

  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return matches;
  }

  const list = window.matchMedia(query);
  matches.value = list.matches;

  list.addEventListener('change', (event: MediaQueryListEvent) => {
    matches.value = event.matches;
  });

  return matches;
}

/**
 * Reference-counted body scroll lock. Overlays may nest (a dropdown inside a
 * modal): the page only unlocks once every holder released it.
 */
let scrollLockCount = 0;

/** Prevents the page behind an overlay from scrolling. */
export function lockBodyScroll(): void {
  if (typeof document === 'undefined') return;
  scrollLockCount += 1;
  if (scrollLockCount === 1) {
    document.body.classList.add('scroll-locked');
  }
}

/** Releases one scroll lock; the last holder unlocks the body. */
export function unlockBodyScroll(): void {
  if (typeof document === 'undefined') return;
  scrollLockCount = Math.max(0, scrollLockCount - 1);
  if (scrollLockCount === 0) {
    document.body.classList.remove('scroll-locked');
  }
}

/**
 * Module-level singletons: created once, shared by every consumer, and disposed
 * with whatever scope created them first.
 */
const isTabletUp = createMediaQuery(TABLET_QUERY);
const isDesktopUp = createMediaQuery(DESKTOP_QUERY);
const isTouchDevice = createMediaQuery(TOUCH_QUERY);

export interface ResponsiveLayout {
  /** `true` from 768px upward. */
  isTabletUp: Readonly<Ref<boolean>>;
  /** `true` from 1024px upward. */
  isDesktopUp: Readonly<Ref<boolean>>;
  /** `true` below 768px: the phone layout. */
  isMobile: ComputedRef<boolean>;
  /** `true` from 768px to 1023px inclusive. */
  isTablet: ComputedRef<boolean>;
  /** `true` from 1024px upward. */
  isDesktop: ComputedRef<boolean>;
  /** Coarse pointer / no-hover device: keep actions permanently visible. */
  isTouchDevice: Readonly<Ref<boolean>>;
  lockBodyScroll: typeof lockBodyScroll;
  unlockBodyScroll: typeof unlockBodyScroll;
}

/** Reads the current responsive layout without registering new listeners. */
export function useResponsiveLayout(): ResponsiveLayout {
  return {
    isTabletUp: readonly(isTabletUp),
    isDesktopUp: readonly(isDesktopUp),
    isMobile: computed(() => !isTabletUp.value),
    isTablet: computed(() => isTabletUp.value && !isDesktopUp.value),
    isDesktop: computed(() => isDesktopUp.value),
    isTouchDevice: readonly(isTouchDevice),
    lockBodyScroll,
    unlockBodyScroll
  };
}
