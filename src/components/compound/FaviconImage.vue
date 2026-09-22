<script setup lang="ts">
/**
 * FaviconImage — favicon renderer with a graceful letter-badge fallback.
 *
 * Remote favicons fail often (offline, blocked by the host, 404). Instead of a
 * broken image, the component renders a deterministic colored initial derived
 * from the domain, so the same site always gets the same color and the layout
 * never shifts.
 */
import { computed, ref, watch } from 'vue';
import { Globe } from '@lucide/vue';

interface Props {
  /** Favicon URL; `null` renders the fallback immediately. */
  src: string | null;
  /** Domain used for the fallback letter and its color. */
  domain: string;
  /** Rendered size. */
  size?: 'xs' | 'sm' | 'md' | 'lg';
  /** Rounded shape; `square` suits list rows, `rounded` suits cards. */
  shape?: 'rounded' | 'square' | 'circle';
  /** Accessible label; empty string marks the image as decorative. */
  alt?: string;
}

const props = withDefaults(defineProps<Props>(), {
  size: 'sm',
  shape: 'rounded',
  alt: ''
});

/** Tracks a failed network load so the fallback can take over. */
const hasFailed = ref<boolean>(false);

watch(
  () => props.src,
  () => {
    hasFailed.value = false;
  }
);

const SIZE_CLASSES: Record<NonNullable<Props['size']>, string> = {
  xs: 'w-3.5 h-3.5 text-[8px]',
  sm: 'w-4 h-4 text-[9px]',
  md: 'w-6 h-6 text-[10px]',
  lg: 'w-8 h-8 text-xs'
};

const SHAPE_CLASSES: Record<NonNullable<Props['shape']>, string> = {
  rounded: 'rounded',
  square: 'rounded-xs',
  circle: 'rounded-full'
};

/** First alphanumeric character of the domain, or a globe fallback. */
const fallbackLetter = computed<string>(() => {
  const cleaned = props.domain.replace(/^www\./i, '').trim();
  const match = cleaned.match(/[a-z0-9]/i);
  return match ? match[0].toUpperCase() : '';
});

/**
 * Stable hue per domain (FNV-1a style hash). Colors stay in a legible range:
 * saturated mid-lightness backgrounds with white text.
 */
const fallbackStyle = computed<Record<string, string>>(() => {
  const source = props.domain.toLowerCase().replace(/^www\./, '');
  let hash = 0;
  for (let index = 0; index < source.length; index += 1) {
    hash = (hash * 31 + source.charCodeAt(index)) % 360;
  }
  return {
    backgroundColor: `hsl(${hash} 52% 42%)`,
    color: '#ffffff'
  };
});

const showImage = computed<boolean>(() => Boolean(props.src) && !hasFailed.value);
</script>

<template>
  <img
    v-if="showImage"
    :src="props.src ?? ''"
    :alt="props.alt"
    :aria-hidden="props.alt === '' ? 'true' : undefined"
    loading="lazy"
    decoding="async"
    referrerpolicy="no-referrer"
    class="shrink-0 object-contain bg-zinc-100 dark:bg-zinc-800"
    :class="[SIZE_CLASSES[props.size], SHAPE_CLASSES[props.shape]]"
    @error="hasFailed = true"
  />

  <span
    v-else
    class="shrink-0 inline-flex items-center justify-center font-semibold uppercase select-none"
    :class="[SIZE_CLASSES[props.size], SHAPE_CLASSES[props.shape]]"
    :style="fallbackStyle"
    :role="props.alt === '' ? undefined : 'img'"
    :aria-label="props.alt === '' ? undefined : props.alt"
    :aria-hidden="props.alt === '' ? 'true' : undefined"
  >
    <template v-if="fallbackLetter">{{ fallbackLetter }}</template>
    <Globe v-else class="w-3 h-3" aria-hidden="true" />
  </span>
</template>
