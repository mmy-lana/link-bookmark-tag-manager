<script setup lang="ts">
/**
 * UiInput — accessible text field with label, hint, error and clear action.
 *
 * - `prefix` / `suffix` slots host icons or inline controls (favicon, unit…).
 * - `clearable` renders a 44px clear button that emits `clear` and resets the
 *   model, so touch users never need to select-all and delete.
 * - `error` switches the field to an invalid state and wires `aria-invalid`
 *   plus `aria-describedby` to the message element.
 * - A generated id keeps label/description associations unique per instance.
 */
import { computed, ref, useId } from 'vue';
import { X } from '@lucide/vue';

interface Props {
  /** Field label rendered above the control. */
  label?: string;
  /** Helper text shown when there is no error. */
  hint?: string;
  /** Error message; also marks the field invalid. */
  error?: string;
  placeholder?: string;
  /** Native input type. */
  type?: 'text' | 'url' | 'search' | 'email' | 'password';
  disabled?: boolean;
  readonly?: boolean;
  required?: boolean;
  /** Shows a clear button while the field has a value. */
  clearable?: boolean;
  /** Autofocuses the control when it is mounted (used by the add modal). */
  autofocus?: boolean;
  autocomplete?: string;
  inputmode?: 'text' | 'url' | 'search' | 'email' | 'numeric';
  maxlength?: number;
  /** Explicit id; a generated one is used otherwise. */
  id?: string;
}

const props = withDefaults(defineProps<Props>(), {
  label: undefined,
  hint: undefined,
  error: undefined,
  placeholder: undefined,
  type: 'text',
  disabled: false,
  readonly: false,
  required: false,
  clearable: false,
  autofocus: false,
  autocomplete: 'off',
  inputmode: undefined,
  maxlength: undefined,
  id: undefined
});

const model = defineModel<string>({ required: true });

const emit = defineEmits<{
  clear: [];
  focus: [event: FocusEvent];
  blur: [event: FocusEvent];
}>();

defineOptions({ inheritAttrs: false });

const generatedId = useId();
const inputRef = ref<HTMLInputElement | null>(null);

const inputId = computed<string>(() => props.id ?? `ui-input-${generatedId}`);
const hintId = computed<string>(() => `${inputId.value}-hint`);
const errorId = computed<string>(() => `${inputId.value}-error`);
const hasError = computed<boolean>(() => Boolean(props.error && props.error.length > 0));
const canClear = computed<boolean>(
  () => props.clearable && model.value.length > 0 && !props.disabled && !props.readonly
);

/** Described-by wiring: the error message replaces the hint when present. */
const describedBy = computed<string | undefined>(() => {
  if (hasError.value) return errorId.value;
  if (props.hint) return hintId.value;
  return undefined;
});

function clearValue(): void {
  model.value = '';
  emit('clear');
  inputRef.value?.focus();
}

/** Exposed so parents (e.g. the add modal) can focus the field after opening. */
function focusInput(): void {
  inputRef.value?.focus();
}

defineExpose({ focusInput });
</script>

<template>
  <div class="w-full">
    <label
      v-if="props.label"
      :for="inputId"
      class="block mb-1.5 text-xs font-medium text-zinc-600 dark:text-zinc-400"
    >
      {{ props.label }}
      <span v-if="props.required" class="text-red-500" aria-hidden="true">*</span>
    </label>

    <div
      class="flex items-center gap-2 w-full rounded-xl border px-3 transition-colors bg-white dark:bg-zinc-900"
      :class="[
        hasError
          ? 'border-red-400 dark:border-red-500/70 focus-within:ring-2 focus-within:ring-red-500/25'
          : 'border-zinc-200 dark:border-zinc-700 focus-within:border-zinc-400 dark:focus-within:border-zinc-500 focus-within:ring-2 focus-within:ring-zinc-400/20',
        props.disabled ? 'opacity-60 cursor-not-allowed' : ''
      ]"
    >
      <slot name="prefix" />

      <input
        v-bind="$attrs"
        :id="inputId"
        ref="inputRef"
        v-model="model"
        :type="props.type"
        :placeholder="props.placeholder"
        :disabled="props.disabled"
        :readonly="props.readonly"
        :required="props.required"
        :autofocus="props.autofocus"
        :autocomplete="props.autocomplete"
        :inputmode="props.inputmode"
        :maxlength="props.maxlength"
        :aria-invalid="hasError ? 'true' : undefined"
        :aria-describedby="describedBy"
        class="flex-1 min-w-0 min-h-11 bg-transparent py-2 text-sm text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 focus:outline-none disabled:cursor-not-allowed"
        @focus="emit('focus', $event)"
        @blur="emit('blur', $event)"
      />

      <button
        v-if="canClear"
        type="button"
        class="shrink-0 inline-flex items-center justify-center min-w-11 min-h-11 md:min-w-8 md:min-h-8 rounded-md text-zinc-400 hover:text-zinc-700 hover:bg-zinc-100 dark:hover:text-zinc-200 dark:hover:bg-zinc-800 transition-colors"
        aria-label="Clear input"
        @click="clearValue"
      >
        <X class="w-4 h-4" aria-hidden="true" />
      </button>

      <slot name="suffix" />
    </div>

    <p
      v-if="hasError"
      :id="errorId"
      class="mt-1.5 text-xs text-red-600 dark:text-red-400"
      role="alert"
    >
      {{ props.error }}
    </p>
    <p v-else-if="props.hint" :id="hintId" class="mt-1.5 text-xs text-zinc-500 dark:text-zinc-400">
      {{ props.hint }}
    </p>
  </div>
</template>
