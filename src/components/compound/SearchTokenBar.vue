<script setup lang="ts">
/**
 * SearchTokenBar — tokenized search input.
 *
 * Every whitespace-separated token of the query is rendered as a dismissible
 * chip (`#tag`, `site:domain`, `is:favorite`, or a free-text word), matching
 * Raindrop's search affordance. The native input only ever holds the token
 * currently being typed:
 *
 *  - `Enter`, `Space` or `,` commits the pending token as a chip;
 *  - `Backspace` on an empty input removes the last chip;
 *  - `Escape` clears the input, and clears the whole query when already empty;
 *  - clicking anywhere in the bar focuses the input.
 */
import { computed, nextTick, ref, useId } from 'vue';
import { Search, X } from '@lucide/vue';
import UiBadge from '@/components/ui/UiBadge.vue';

interface Props {
  /** Raw query string, e.g. `#vue site:github.com is:favorite docs`. */
  modelValue: string;
  placeholder?: string;
  /** Disables the clear button and input. */
  disabled?: boolean;
  /** Autofocuses the field when mounted (used by the `/` shortcut flow). */
  autofocus?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  placeholder: 'Search bookmarks, #tags, site:domain, is:favorite…',
  disabled: false,
  autofocus: false
});

const emit = defineEmits<{
  'update:modelValue': [value: string];
  /** Emitted on Enter with no pending token — lets the parent run the search. */
  submit: [value: string];
}>();

const inputRef = ref<HTMLInputElement | null>(null);
const pendingToken = ref<string>('');
const hintId = `search-token-hint-${useId()}`;

/** Tokens already committed to the query. */
const committedTokens = computed<string[]>(() =>
  props.modelValue.split(/\s+/).filter((token) => token.length > 0)
);

interface TokenVisual {
  kind: 'tag' | 'site' | 'status' | 'term';
  label: string;
}

function classify(token: string): TokenVisual {
  if (token.startsWith('#')) return { kind: 'tag', label: token };
  const lower = token.toLowerCase();
  if (lower.startsWith('site:')) return { kind: 'site', label: token };
  if (lower === 'is:favorite' || lower === 'is:archived' || lower === 'is:trash') {
    return { kind: 'status', label: token };
  }
  return { kind: 'term', label: token };
}

/**
 * Chips rendered before the rest collapse into a counter (PERF-03).
 *
 * The bar re-renders on every keystroke, and a pathological query (a pasted
 * document, a script that appends tokens) previously produced one removable
 * badge per token — each with its own label, remove handler and 44px target.
 * Capping the rendered set bounds that work without hiding the fact that more
 * filters are active.
 */
const MAX_VISIBLE_CHIPS = 8;

const tokenVisuals = computed<TokenVisual[]>(() => committedTokens.value.map(classify));

/**
 * The chips actually rendered. This is a *prefix* of `tokenVisuals`, so the
 * index handed to `removeToken()` still addresses the right committed token.
 */
const visibleTokens = computed<TokenVisual[]>(() => tokenVisuals.value.slice(0, MAX_VISIBLE_CHIPS));

const overflowCount = computed<number>(() =>
  Math.max(0, tokenVisuals.value.length - MAX_VISIBLE_CHIPS)
);

/** Writes the query back, normalizing whitespace. */
function writeQuery(tokens: string[]): void {
  emit('update:modelValue', tokens.filter((token) => token.length > 0).join(' '));
}

function appendToken(token: string): void {
  const trimmed = token.trim();
  if (trimmed.length === 0) return;
  if (committedTokens.value.includes(trimmed)) {
    pendingToken.value = '';
    return;
  }
  writeQuery([...committedTokens.value, trimmed]);
  pendingToken.value = '';
}

function removeToken(index: number): void {
  const tokens = [...committedTokens.value];
  tokens.splice(index, 1);
  writeQuery(tokens);
  void nextTick(() => inputRef.value?.focus());
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter') {
    event.preventDefault();
    if (pendingToken.value.trim().length > 0) {
      appendToken(pendingToken.value);
      return;
    }
    emit('submit', props.modelValue);
    return;
  }

  if (event.key === ' ' || event.key === ',') {
    if (pendingToken.value.trim().length > 0) {
      event.preventDefault();
      appendToken(pendingToken.value);
    }
    return;
  }

  if (event.key === 'Backspace' && pendingToken.value.length === 0) {
    if (committedTokens.value.length > 0) {
      event.preventDefault();
      removeToken(committedTokens.value.length - 1);
    }
    return;
  }

  if (event.key === 'Escape') {
    event.preventDefault();
    if (pendingToken.value.length > 0) {
      pendingToken.value = '';
      return;
    }
    clearAll();
  }
}

/** Commits a half-typed token so blur cannot silently drop user input. */
function commitPendingOnBlur(): void {
  if (pendingToken.value.trim().length > 0) {
    appendToken(pendingToken.value);
  }
}

function clearAll(): void {
  pendingToken.value = '';
  writeQuery([]);
  void nextTick(() => inputRef.value?.focus());
}

const hasQuery = computed<boolean>(
  () => props.modelValue.length > 0 || pendingToken.value.length > 0
);

/** Exposed for the global `/` shortcut and the mobile search expansion. */
function focusSearch(): void {
  inputRef.value?.focus();
}

defineExpose({ focusSearch });
</script>

<template>
  <div
    class="flex items-center flex-wrap gap-1.5 w-full bg-zinc-100 dark:bg-zinc-800/80 border border-zinc-200 dark:border-zinc-700/80 rounded-xl px-2.5 py-1.5 transition-all focus-within:border-zinc-400 dark:focus-within:border-zinc-500 focus-within:ring-2 focus-within:ring-zinc-400/20"
    :class="props.disabled ? 'opacity-60' : ''"
    role="search"
    @click="inputRef?.focus()"
  >
    <Search class="w-4 h-4 text-zinc-400 shrink-0" aria-hidden="true" />

    <UiBadge
      v-for="(token, index) in visibleTokens"
      :key="`${token.kind}-${token.label}-${index}`"
      :variant="token.kind === 'term' ? 'neutral' : 'default'"
      size="sm"
      removable
      :remove-label="`Remove filter ${token.label}`"
      class="shrink-0 max-w-52"
      @remove="removeToken(index)"
    >
      {{ token.label }}
    </UiBadge>

    <UiBadge v-if="overflowCount > 0" variant="neutral" size="sm" class="shrink-0">
      +{{ overflowCount }} more
    </UiBadge>

    <input
      ref="inputRef"
      v-model="pendingToken"
      type="text"
      :placeholder="committedTokens.length === 0 ? props.placeholder : ''"
      :disabled="props.disabled"
      :autofocus="props.autofocus"
      aria-label="Search bookmarks"
      :aria-describedby="hintId"
      class="flex-1 min-w-28 min-h-11 md:min-h-6 bg-transparent text-sm text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 focus:outline-none disabled:cursor-not-allowed"
      @keydown="handleKeydown"
      @blur="commitPendingOnBlur"
    />

    <p :id="hintId" class="sr-only">
      Type a word and press Enter to add a filter chip. Use #tag for tags, site:domain for a
      website, is:favorite, is:archived or is:trash for status filters.
    </p>

    <button
      v-if="hasQuery && !props.disabled"
      type="button"
      class="shrink-0 inline-flex items-center justify-center min-w-11 min-h-11 md:min-w-6 md:min-h-6 rounded-md text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
      aria-label="Clear search"
      @click.stop="clearAll"
    >
      <X class="w-4 h-4" aria-hidden="true" />
    </button>
  </div>
</template>
