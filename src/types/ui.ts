/**
 * Shared presentation-layer contracts.
 *
 * These types are intentionally framework-light: they describe the props that
 * several feature components exchange (dropdown actions, tone variants) so a
 * single definition stays in sync across the atomic primitives and the feature
 * layer built on top of them.
 */
import type { Component } from 'vue';

/**
 * Visual weight of a button.
 *
 * `inverse` and `danger-inverse` target coloured surfaces: the bulk action bar
 * is a dark bar in light mode and a light bar in dark mode.
 */
export type ButtonVariant =
  | 'primary'
  | 'secondary'
  | 'outline'
  | 'ghost'
  | 'danger'
  | 'danger-ghost'
  | 'inverse'
  | 'danger-inverse';

/** Height/padding scale of a button. Every size keeps a 44px target on touch. */
export type ButtonSize = 'sm' | 'md' | 'lg' | 'icon';

/** Visual weight of a badge or pill. */
export type BadgeVariant = 'default' | 'neutral' | 'accent' | 'outline';

/** Size scale shared by badges and compact pills. */
export type BadgeSize = 'sm' | 'md';

/** Width presets for modal panels. */
export type ModalSize = 'sm' | 'md' | 'lg';

/** Tone of an action inside a dropdown menu. */
export type ActionTone = 'default' | 'danger';

/** One entry of a contextual `UiDropdown` menu. */
export interface DropdownAction {
  /** Stable identifier emitted on selection. */
  id: string;
  /** Visible label. */
  label: string;
  /** Optional leading icon component (any Lucide icon). */
  icon?: Component;
  /** `danger` renders the action in red for destructive operations. */
  tone?: ActionTone;
  /** Prevents selection while keeping the entry visible. */
  disabled?: boolean;
  /** Renders a separator line above this entry. */
  separated?: boolean;
  /** Optional right-aligned hint, e.g. a keyboard shortcut. */
  hint?: string;
}

/** Layout preset of the placeholder skeleton. */
export type SkeletonVariant = 'text' | 'block' | 'circle' | 'card' | 'row' | 'headline';
