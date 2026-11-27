<script setup lang="ts">
/**
 * UrlAddModal — quick capture of a new bookmark.
 *
 * Flow: paste a link → the URL is normalized and validated → metadata (title,
 * description, favicon, Open Graph cover) is fetched as a best-effort preview →
 * the user can correct anything before saving. Extraction never blocks saving:
 * offline or on a failed request, the client-derived values are used and a note
 * explains it.
 */
import { computed, nextTick, ref, watch } from 'vue';
import { AlertTriangle, Check, CloudOff, Link2, Loader2, Sparkles } from '@lucide/vue';
import UiButton from '@/components/ui/UiButton.vue';
import UiInput from '@/components/ui/UiInput.vue';
import UiModal from '@/components/ui/UiModal.vue';
import UiSkeleton from '@/components/ui/UiSkeleton.vue';
import FaviconImage from '@/components/compound/FaviconImage.vue';
import TagSelector from '@/components/compound/TagSelector.vue';
import { useBookmarkStore } from '@/stores/useBookmarkStore';
import { useTagStore, InvalidTagNameError } from '@/stores/useTagStore';
import { inspectUrl, validateUrl } from '@/composables/useMetadataScraper';
import { useToast } from '@/composables/useToast';
import type { ExtractedMetadata } from '@/composables/useMetadataScraper';

interface Props {
  /** Two-way open state, driven by the shell. */
  open: boolean;
  /** Pre-fills the URL field (e.g. from the clipboard). */
  initialUrl?: string;
}

const props = withDefaults(defineProps<Props>(), { initialUrl: '' });

const emit = defineEmits<{
  'update:open': [value: boolean];
  /** Emitted with the new bookmark id after a successful save. */
  added: [id: string];
}>();

const bookmarkStore = useBookmarkStore();
const tagStore = useTagStore();
const { toastSuccess, toastError } = useToast();

/** Debounce window before a pasted URL is inspected. */
const INSPECT_DEBOUNCE_MS = 450;

const urlInput = ref<string>('');
/** Focused after a refused save so the inline error is announced. */
const urlFieldRef = ref<InstanceType<typeof UiInput> | null>(null);
const titleInput = ref<string>('');
const descriptionInput = ref<string>('');
const selectedTagIds = ref<string[]>([]);
const selectedCollectionId = ref<string>('');
const faviconUrl = ref<string | null>(null);
const coverImageUrl = ref<string | null>(null);
const domain = ref<string>('');

const isInspecting = ref<boolean>(false);
const isSaving = ref<boolean>(false);
const extractionFailed = ref<boolean>(false);
/** Set when a save attempt was refused, so even an empty URL explains itself. */
const submitAttempted = ref<boolean>(false);
/** Set when the pasted link already exists in the library. */
const duplicateId = ref<string | null>(null);

/**
 * Last successful extraction and the URL it belongs to, so saving reuses it
 * instead of issuing a second request.
 */
const extractedMetadata = ref<ExtractedMetadata | null>(null);
const extractedForUrl = ref<string | null>(null);

let inspectTimer: ReturnType<typeof setTimeout> | null = null;

const validation = computed(() => validateUrl(urlInput.value));
const urlError = computed<string | undefined>(() => {
  if (validation.value.ok) return undefined;
  // A refused save attempt must produce visible feedback even when the field
  // is still empty; while typing, an empty field stays quiet.
  if (submitAttempted.value) return validation.value.reason;
  return urlInput.value.trim().length === 0 ? undefined : validation.value.reason;
});

const isOffline = computed<boolean>(() => typeof navigator !== 'undefined' && !navigator.onLine);

const duplicateBookmark = computed(() =>
  duplicateId.value ? bookmarkStore.findById(duplicateId.value) : undefined
);

const collectionOptions = computed(() =>
  [...bookmarkStore.collections].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  )
);

const canSubmit = computed<boolean>(
  () => validation.value.ok && !isSaving.value && !isInspecting.value
);

/** Applies extracted metadata to the draft fields. */
function applyMetadata(metadata: ExtractedMetadata): void {
  domain.value = metadata.domain;
  faviconUrl.value = metadata.favicon_url.length > 0 ? metadata.favicon_url : null;
  coverImageUrl.value = metadata.cover_image_url;

  if (metadata.title.length > 0) {
    titleInput.value = metadata.title;
  }
  if (metadata.description.length > 0) {
    descriptionInput.value = metadata.description;
  }
}

/** Resets the draft and clears any pending debounce. */
function resetDraft(): void {
  if (inspectTimer !== null) {
    clearTimeout(inspectTimer);
    inspectTimer = null;
  }

  urlInput.value = props.initialUrl;
  titleInput.value = '';
  descriptionInput.value = '';
  selectedTagIds.value = [];
  selectedCollectionId.value = '';
  faviconUrl.value = null;
  coverImageUrl.value = null;
  domain.value = '';
  extractionFailed.value = false;
  submitAttempted.value = false;
  duplicateId.value = null;
  extractedMetadata.value = null;
  extractedForUrl.value = null;
  isInspecting.value = false;
  isSaving.value = false;
}

/** Runs extraction for the current URL, honouring offline mode. */
async function inspectCurrentUrl(): Promise<void> {
  if (!validation.value.ok) return;

  const target = validation.value.url;
  isInspecting.value = true;
  extractionFailed.value = false;

  try {
    const metadata = await inspectUrl(target);

    // Ignore stale responses if the user kept typing.
    if (validation.value.ok && validation.value.url !== target) return;

    applyMetadata(metadata);
    extractedMetadata.value = metadata;
    extractedForUrl.value = target;
    extractionFailed.value = metadata.description.length === 0 && metadata.cover_image_url === null;
  } finally {
    isInspecting.value = false;
  }
}

/** Debounces extraction while the user types or pastes a link. */
function scheduleInspection(): void {
  if (inspectTimer !== null) {
    clearTimeout(inspectTimer);
  }

  duplicateId.value = null;

  if (!validation.value.ok) return;

  const accepted = validation.value;
  domain.value = accepted.domain;

  const existing = bookmarkStore.findByUrl(accepted.url);
  duplicateId.value = existing?.id ?? null;

  inspectTimer = setTimeout(() => {
    void inspectCurrentUrl();
  }, INSPECT_DEBOUNCE_MS);
}

watch(urlInput, () => {
  scheduleInspection();
});

/** Resets on open so a previous draft never leaks into a new capture. */
watch(
  () => props.open,
  async (isOpen) => {
    if (!isOpen) return;
    resetDraft();
    await nextTick();
    scheduleInspection();
  },
  { immediate: true }
);

watch(
  () => props.initialUrl,
  (value) => {
    if (props.open && value.length > 0) {
      urlInput.value = value;
    }
  }
);

/** Creates a tag from the selector and attaches it to the draft. */
async function handleCreateTag(name: string): Promise<void> {
  try {
    const tag = await tagStore.createTag(name);
    if (!selectedTagIds.value.includes(tag.id)) {
      selectedTagIds.value = [...selectedTagIds.value, tag.id];
    }
  } catch (error: unknown) {
    toastError(
      'Tag not created',
      error instanceof InvalidTagNameError || error instanceof Error
        ? error.message
        : 'Unable to create the tag.'
    );
  }
}

function close(): void {
  emit('update:open', false);
}

/** Validates, extracts a last-resort fallback and persists the bookmark. */
async function handleSubmit(): Promise<void> {
  submitAttempted.value = true;

  if (!validation.value.ok || isSaving.value) {
    // A refused save is never silent: the inline URL error names the reason
    // and the field takes focus so assistive tech announces it.
    if (!validation.value.ok) urlFieldRef.value?.focusInput();
    return;
  }

  isSaving.value = true;

  try {
    const accepted = validation.value;
    // Reuse the cached extraction when it matches, otherwise fetch once.
    const fallback =
      extractedForUrl.value === accepted.url && extractedMetadata.value
        ? extractedMetadata.value
        : await inspectUrl(accepted.url);
    const title = titleInput.value.trim().length > 0 ? titleInput.value.trim() : fallback.title;

    const id = await bookmarkStore.addBookmark({
      url: accepted.url,
      title,
      description: descriptionInput.value.trim() || fallback.description,
      domain: accepted.domain,
      favicon_url: faviconUrl.value ?? fallback.favicon_url,
      cover_image_url: coverImageUrl.value ?? fallback.cover_image_url,
      collection_id: selectedCollectionId.value.length > 0 ? selectedCollectionId.value : null,
      tag_ids: selectedTagIds.value
    });

    toastSuccess('Bookmark saved', title);
    emit('added', id);
    close();
  } catch {
    // The store already surfaced the failure through a toast; keep the modal
    // open so the user can retry without retyping.
  } finally {
    isSaving.value = false;
  }
}

/** Opens the existing duplicate instead of creating a second copy. */
function openDuplicate(): void {
  if (!duplicateId.value) return;
  bookmarkStore.openInspector(duplicateId.value);
  close();
}
</script>

<template>
  <UiModal
    :open="props.open"
    title="Add bookmark"
    description="Paste a link — title, description and preview are fetched automatically."
    size="md"
    @update:open="emit('update:open', $event)"
  >
    <form class="space-y-4" @submit.prevent="handleSubmit">
      <UiInput
        ref="urlFieldRef"
        v-model="urlInput"
        label="Link"
        type="url"
        inputmode="url"
        placeholder="https://example.com/article"
        autocomplete="off"
        required
        clearable
        :error="urlError"
        :hint="isOffline ? 'Offline: details cannot be fetched, but the link will be saved locally.' : undefined"
        autofocus
        @keydown.enter.prevent="handleSubmit"
      >
        <template #prefix>
          <Link2 class="w-4 h-4 text-zinc-400 shrink-0" aria-hidden="true" />
        </template>
      </UiInput>

      <!-- Duplicate warning -->
      <div
        v-if="duplicateBookmark"
        class="flex flex-wrap items-center gap-2 px-3 py-2.5 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 text-xs text-amber-800 dark:text-amber-200"
        role="status"
      >
        <AlertTriangle class="w-4 h-4 shrink-0" aria-hidden="true" />
        <span class="flex-1 min-w-40">
          You already saved this link as “{{ duplicateBookmark.title }}”.
        </span>
        <UiButton size="sm" variant="outline" @click="openDuplicate">Open existing</UiButton>
      </div>

      <!-- Extraction state -->
      <div
        v-if="isInspecting"
        class="p-3 rounded-xl border border-zinc-200 dark:border-zinc-800 space-y-2"
        role="status"
      >
        <div class="flex items-center gap-2 text-xs text-zinc-500">
          <Loader2 class="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
          <span>Fetching page details…</span>
        </div>
        <UiSkeleton variant="text" :lines="2" label="Fetching page details" />
      </div>

      <div
        v-else-if="validation.ok && extractionFailed && !isOffline"
        class="flex items-center gap-2 px-3 py-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-800/50 text-xs text-zinc-600 dark:text-zinc-400"
        role="status"
      >
        <AlertTriangle class="w-4 h-4 shrink-0 text-amber-500" aria-hidden="true" />
        <span>Could not read the page. Edit the details below or save as is.</span>
      </div>

      <div
        v-else-if="validation.ok && isOffline"
        class="flex items-center gap-2 px-3 py-2.5 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 text-xs text-amber-800 dark:text-amber-200"
        role="status"
      >
        <CloudOff class="w-4 h-4 shrink-0" aria-hidden="true" />
        <span>Working offline — the bookmark is saved locally and synced later.</span>
      </div>

      <!-- Preview -->
      <div
        v-else-if="validation.ok && (domain.length > 0 || titleInput.length > 0)"
        class="flex gap-3 p-3 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-800/50"
      >
        <div
          v-if="coverImageUrl"
          class="w-20 h-14 shrink-0 rounded-lg overflow-hidden bg-zinc-200 dark:bg-zinc-700"
        >
          <img
            :src="coverImageUrl"
            :alt="titleInput"
            loading="lazy"
            decoding="async"
            referrerpolicy="no-referrer"
            class="w-full h-full object-cover"
          />
        </div>

        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
            <FaviconImage :src="faviconUrl" :domain="domain" size="xs" />
            <span class="truncate">{{ domain }}</span>
            <Sparkles class="w-3 h-3 text-blue-500 shrink-0" aria-hidden="true" />
          </div>
          <p class="mt-1 text-sm font-medium text-zinc-900 dark:text-zinc-100 line-clamp-2">
            {{ titleInput || 'Untitled' }}
          </p>
          <p v-if="descriptionInput" class="mt-0.5 text-xs text-zinc-500 line-clamp-2">
            {{ descriptionInput }}
          </p>
        </div>
      </div>

      <!-- Editable metadata -->
      <UiInput v-model="titleInput" label="Title" placeholder="Page title" :maxlength="200">
        <template #prefix>
          <Check class="w-4 h-4 text-zinc-400 shrink-0" aria-hidden="true" />
        </template>
      </UiInput>

      <div>
        <label
          for="add-description"
          class="block mb-1.5 text-xs font-medium text-zinc-600 dark:text-zinc-400"
        >
          Description
        </label>
        <textarea
          id="add-description"
          v-model="descriptionInput"
          rows="2"
          maxlength="600"
          placeholder="Optional summary"
          class="w-full px-3 py-2 text-sm rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 focus:outline-none focus:ring-2 focus:ring-zinc-400/20 focus:border-zinc-400"
        />
      </div>

      <div>
        <label
          for="add-collection"
          class="block mb-1.5 text-xs font-medium text-zinc-600 dark:text-zinc-400"
        >
          Collection
        </label>
        <select
          id="add-collection"
          v-model="selectedCollectionId"
          class="w-full min-h-11 px-3 py-2 text-sm rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-zinc-400/20 focus:border-zinc-400"
        >
          <option value="">Unsorted</option>
          <option v-for="collection in collectionOptions" :key="collection.id" :value="collection.id">
            {{ collection.name }}
          </option>
        </select>
      </div>

      <TagSelector
        v-model="selectedTagIds"
        :available-tags="tagStore.sortedTags"
        label="Tags"
        placeholder="Search or create a tag…"
        @create="handleCreateTag"
      />
    </form>

    <template #footer>
      <div class="flex items-center justify-end gap-2">
        <UiButton variant="ghost" @click="close">Cancel</UiButton>
        <UiButton
          variant="primary"
          :loading="isSaving"
          :disabled="!canSubmit"
          @click="handleSubmit"
        >
          Save bookmark
        </UiButton>
      </div>
    </template>
  </UiModal>
</template>
