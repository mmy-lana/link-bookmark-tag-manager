<script setup lang="ts">
/**
 * BookmarkDrawer — slide-out inspection and editing surface.
 *
 * Covers the full viewport width on phones (with a sheet-style footer clearing
 * the home indicator) and a 420px rail from the `sm` breakpoint upward. All
 * edits are drafts until saved, so a mis-tap never writes to IndexedDB; the
 * drawer warns before discarding unsaved work.
 *
 * It talks to the stores directly (rather than emitting a dozen events) because
 * every field maps onto a domain action: metadata patch, tag diff, lifecycle
 * change and permanent deletion.
 */
import { computed, ref, watch } from 'vue';
import {
  Archive,
  ArchiveRestore,
  Bookmark as BookmarkIcon,
  ExternalLink,
  MoreVertical,
  Star,
  Trash2,
  Upload,
  X
} from '@lucide/vue';
import UiBadge from '@/components/ui/UiBadge.vue';
import UiButton from '@/components/ui/UiButton.vue';
import UiDropdown from '@/components/ui/UiDropdown.vue';
import TagSelector from '@/components/compound/TagSelector.vue';
import FaviconImage from '@/components/compound/FaviconImage.vue';
import { useBookmarkStore } from '@/stores/useBookmarkStore';
import { useTagStore, InvalidTagNameError } from '@/stores/useTagStore';
import { useFocusTrap } from '@/composables/useFocusTrap';
import { toastError, toastSuccess } from '@/composables/useToast';
import { resolveSafeHref } from '@/composables/useBookmarkActions';
import type { BookmarkWithDetails } from '@/types/bookmark';
import type { DropdownAction } from '@/types/ui';

interface Props {
  /** Bookmark being inspected; `null` renders an empty shell. */
  bookmark: BookmarkWithDetails | null;
  isOpen: boolean;
}

const props = defineProps<Props>();

const emit = defineEmits<{
  close: [];
  /** Emitted after a successful save, with the changed bookmark id. */
  saved: [id: string];
  /** Asks the shell to filter the stream by a tag. */
  'tag-click': [tagName: string];
}>();

const bookmarkStore = useBookmarkStore();
const tagStore = useTagStore();

const panelRef = ref<HTMLElement | null>(null);

/**
 * Upper bound on a personal note, matching the `note` column contract.
 *
 * Declared once and shared by the textarea and the save path so the two cannot
 * drift: a limit only in the markup is bypassed by any draft set in code.
 */
const MAX_NOTE_LENGTH = 2000;

/* ------------------------------- Draft state ------------------------------ */

const draftTitle = ref<string>('');
const draftDescription = ref<string>('');
const draftNote = ref<string>('');
const draftCollectionId = ref<string | null>(null);
const draftTagIds = ref<string[]>([]);

/** True once the stored cover preview failed to load; hides the frame. */
const coverFailed = ref<boolean>(false);

/** True once the user asked to close while the draft differs from the record. */
const isDiscardPending = ref<boolean>(false);
const isSaving = ref<boolean>(false);

const isTrashed = computed<boolean>(() => props.bookmark?.is_trash === true);

const collectionOptions = computed(() =>
  [...bookmarkStore.collections].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  )
);

/** Field-level signal that the draft would change the stored bookmark. */
const isDirty = computed<boolean>(() => {
  const bookmark = props.bookmark;
  if (!bookmark) return false;

  const storedTagIds = [...bookmark.tags.map((tag) => tag.id)].sort().join('|');
  const draftTags = [...draftTagIds.value].sort().join('|');

  return (
    draftTitle.value.trim() !== bookmark.title ||
    draftDescription.value !== bookmark.description ||
    draftNote.value !== bookmark.note ||
    draftCollectionId.value !== bookmark.collection_id ||
    draftTags !== storedTagIds
  );
});

/** Copies the record into the draft whenever a different bookmark is opened. */
watch(
  () => props.bookmark,
  (bookmark) => {
    isDiscardPending.value = false;

    if (!bookmark) return;

    draftTitle.value = bookmark.title;
    draftDescription.value = bookmark.description;
    draftNote.value = bookmark.note;
    draftCollectionId.value = bookmark.collection_id;
    draftTagIds.value = bookmark.tags.map((tag) => tag.id);
  },
  { immediate: true }
);

watch(
  () => props.isOpen,
  (open) => {
    if (!open) isDiscardPending.value = false;
  }
);

/**
 * UI-02: a dead preview URL must not leave a broken image in the drawer. The
 * flag resets per bookmark, so opening another record retries its own cover
 * instead of inheriting the failure.
 */
watch(
  () => props.bookmark?.id ?? null,
  () => {
    coverFailed.value = false;
  },
  { immediate: true }
);

/* ------------------------------ Focus handling ---------------------------- */

/** Closing with unsaved work asks once instead of silently dropping it. */
function requestClose(): void {
  if (isDirty.value) {
    isDiscardPending.value = true;
    return;
  }
  emit('close');
}

function discardAndClose(): void {
  isDiscardPending.value = false;

  if (props.bookmark) {
    draftTitle.value = props.bookmark.title;
    draftDescription.value = props.bookmark.description;
    draftNote.value = props.bookmark.note;
    draftCollectionId.value = props.bookmark.collection_id;
    draftTagIds.value = props.bookmark.tags.map((tag) => tag.id);
  }

  emit('close');
}

useFocusTrap({
  isOpen: computed(() => props.isOpen),
  container: panelRef,
  onEscape: requestClose
});

/* --------------------------------- Actions -------------------------------- */

/** Persists metadata, collection and tag changes in a single user action. */
async function handleSave(): Promise<void> {
  const bookmark = props.bookmark;
  if (!bookmark || isSaving.value) return;

  isSaving.value = true;

  try {
    const title = draftTitle.value.trim().length > 0 ? draftTitle.value.trim() : bookmark.domain;

    // DATA-09: metadata and tag assignments commit together, so a save can never
    // land half-applied. `note` is clamped to the column's contract here as well
    // as in the textarea, because a draft can also be restored programmatically.
    await bookmarkStore.updateBookmarkAndTags(
      bookmark.id,
      {
        title,
        description: draftDescription.value.trim(),
        note: draftNote.value.trim().slice(0, MAX_NOTE_LENGTH),
        collection_id: draftCollectionId.value
      },
      draftTagIds.value
    );

    toastSuccess('Bookmark updated');
    emit('saved', bookmark.id);
    emit('close');
  } catch (error: unknown) {
    toastError(
      'Changes not saved',
      error instanceof Error ? error.message : 'Unable to update the bookmark.'
    );
  } finally {
    isSaving.value = false;
  }
}

/** Creates a tag from the selector and attaches it to the draft. */
async function handleCreateTag(name: string): Promise<void> {
  try {
    const tag = await tagStore.createTag(name);
    if (!draftTagIds.value.includes(tag.id)) {
      draftTagIds.value = [...draftTagIds.value, tag.id];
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

async function handleToggleFavorite(): Promise<void> {
  if (!props.bookmark) return;
  await bookmarkStore.toggleFavorite(props.bookmark.id);
}

async function handleSetArchive(value: boolean): Promise<void> {
  if (!props.bookmark) return;
  await bookmarkStore.setArchiveState(props.bookmark.id, value);
  toastSuccess(value ? 'Bookmark archived' : 'Bookmark removed from archive');
}

async function handleSetTrash(value: boolean): Promise<void> {
  if (!props.bookmark) return;
  await bookmarkStore.setTrashState(props.bookmark.id, value);
  toastSuccess(value ? 'Bookmark moved to trash' : 'Bookmark restored');
  emit('close');
}

async function handleDeleteForever(): Promise<void> {
  if (!props.bookmark) return;
  const title = props.bookmark.title;
  await bookmarkStore.deleteForever(props.bookmark.id);
  toastSuccess('Bookmark deleted permanently', title);
  emit('close');
}

/** Lifecycle actions offered by the header menu. */
const lifecycleActions = computed<DropdownAction[]>(() => {
  const bookmark = props.bookmark;
  if (!bookmark) return [];

  if (isTrashed.value) {
    return [
      { id: 'restore', label: 'Restore from trash', icon: ArchiveRestore },
      { id: 'delete-forever', label: 'Delete permanently', icon: Trash2, tone: 'danger', separated: true }
    ];
  }

  return [
    { id: 'copy-url', label: 'Copy link', icon: ExternalLink },
    {
      id: 'toggle-archive',
      label: bookmark.is_archived ? 'Remove from archive' : 'Archive',
      icon: Archive,
      separated: true
    },
    { id: 'trash', label: 'Move to trash', icon: Trash2, tone: 'danger', separated: true }
  ];
});

async function handleLifecycleAction(actionId: string): Promise<void> {
  switch (actionId) {
    case 'restore':
      await handleSetTrash(false);
      break;
    case 'delete-forever':
      await handleDeleteForever();
      break;
    case 'copy-url':
      await copyUrl();
      break;
    case 'toggle-archive':
      await handleSetArchive(!(props.bookmark?.is_archived ?? false));
      break;
    case 'trash':
      await handleSetTrash(true);
      break;
    default:
      break;
  }
}

/** Clipboard write with a graceful fallback for older/insecure contexts. */
async function copyUrl(): Promise<void> {
  const url = props.bookmark?.url;
  if (!url) return;

  try {
    await navigator.clipboard.writeText(url);
    toastSuccess('Link copied to clipboard');
  } catch {
    toastError('Could not copy the link', 'Your browser blocked clipboard access.');
  }
}

/** Human-readable replication state of this row. */
const syncStateLabel = computed<string>(() => {
  switch (props.bookmark?.sync_status) {
    case 'pending_insert':
      return 'Waiting to upload';
    case 'pending_update':
      return 'Changes queued';
    case 'pending_delete':
      return 'Deletion queued';
    case 'synced':
    default:
      return 'Synced';
  }
});

const syncStateTone = computed<'accent' | 'neutral'>(() =>
  props.bookmark?.sync_status === 'synced' ? 'neutral' : 'accent'
);

const formattedCreated = computed<string>(() =>
  props.bookmark ? new Date(props.bookmark.created_at).toLocaleString() : ''
);

const formattedUpdated = computed<string>(() =>
  props.bookmark ? new Date(props.bookmark.updated_at).toLocaleString() : ''
);
</script>

<template>
  <Teleport to="body">
    <Transition enter-active-class="animate-fade-in" leave-active-class="animate-fade-out">
      <div
        v-if="props.isOpen"
        class="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs"
        aria-hidden="true"
        @click="requestClose"
      />
    </Transition>

    <Transition enter-active-class="animate-drawer-in" leave-active-class="animate-drawer-out">
      <aside
        v-if="props.isOpen"
        ref="panelRef"
        role="dialog"
        aria-modal="true"
        aria-label="Bookmark details"
        tabindex="-1"
        class="fixed top-0 right-0 z-50 flex flex-col h-full w-full sm:w-[420px] bg-white dark:bg-zinc-900 border-l border-zinc-200 dark:border-zinc-800 shadow-2xl outline-none"
      >
        <!-- Header -->
        <header
          class="shrink-0 flex items-center justify-between gap-2 px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 pt-safe"
        >
          <div class="flex items-center gap-2 min-w-0 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            <BookmarkIcon class="w-4 h-4 text-zinc-500 shrink-0" aria-hidden="true" />
            <span class="truncate">Bookmark details</span>
          </div>

          <div class="flex items-center gap-0.5 shrink-0">
            <UiButton
              v-if="props.bookmark"
              size="icon"
              variant="ghost"
              :aria-label="props.bookmark.is_favorite ? 'Remove from favorites' : 'Add to favorites'"
              @click="handleToggleFavorite"
            >
              <Star
                class="w-4 h-4"
                :class="props.bookmark.is_favorite ? 'text-amber-500 fill-current' : ''"
                aria-hidden="true"
              />
            </UiButton>

            <UiDropdown
              v-if="props.bookmark"
              :items="lifecycleActions"
              :label="`More actions for ${props.bookmark.title}`"
              @select="handleLifecycleAction"
            >
              <template #trigger>
                <span class="min-w-11 min-h-11 inline-flex items-center justify-center">
                  <MoreVertical class="w-4 h-4" aria-hidden="true" />
                </span>
              </template>
            </UiDropdown>

            <UiButton size="icon" variant="ghost" aria-label="Close details" @click="requestClose">
              <X class="w-5 h-5" aria-hidden="true" />
            </UiButton>
          </div>
        </header>

        <!-- Unsaved-changes guard -->
        <div
          v-if="isDiscardPending"
          class="shrink-0 flex flex-wrap items-center gap-2 px-4 py-2.5 bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-200"
          role="alert"
        >
          <span class="flex-1 min-w-40">You have unsaved changes.</span>
          <UiButton size="sm" variant="outline" @click="isDiscardPending = false">Keep editing</UiButton>
          <UiButton size="sm" variant="danger" @click="discardAndClose">Discard</UiButton>
        </div>

        <!-- Body -->
        <div v-if="props.bookmark" class="flex-1 overflow-y-auto p-4 space-y-5">
          <div
            v-if="props.bookmark.cover_image_url && !coverFailed"
            class="w-full aspect-video rounded-lg overflow-hidden bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700"
          >
            <img
              :src="props.bookmark.cover_image_url"
              :alt="props.bookmark.title"
              loading="lazy"
              decoding="async"
              referrerpolicy="no-referrer"
              class="w-full h-full object-cover"
              @error="coverFailed = true"
            />
          </div>

          <!-- Target link -->
          <section>
            <h3 class="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 mb-1.5">
              Target link
            </h3>
            <div class="flex items-center gap-2">
              <FaviconImage :src="props.bookmark.favicon_url" :domain="props.bookmark.domain" size="md" />
              <a
                :href="resolveSafeHref(props.bookmark.url)"
                target="_blank"
                rel="noopener noreferrer"
                class="flex-1 min-w-0 flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800/50 text-xs text-blue-600 dark:text-blue-400 hover:underline"
              >
                <span class="truncate">{{ props.bookmark.url }}</span>
                <ExternalLink class="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              </a>
            </div>
          </section>

          <!-- Title -->
          <section>
            <label
              for="drawer-title"
              class="block text-[11px] font-semibold uppercase tracking-wider text-zinc-500 mb-1.5"
            >
              Title
            </label>
            <input
              id="drawer-title"
              v-model="draftTitle"
              type="text"
              maxlength="200"
              class="w-full min-h-11 px-3 py-2 text-sm rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
            />
          </section>

          <!-- Description -->
          <section>
            <label
              for="drawer-description"
              class="block text-[11px] font-semibold uppercase tracking-wider text-zinc-500 mb-1.5"
            >
              Description
            </label>
            <textarea
              id="drawer-description"
              v-model="draftDescription"
              rows="3"
              maxlength="600"
              class="w-full px-3 py-2 text-sm rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
            />
          </section>

          <!-- Personal note -->
          <section>
            <label
              for="drawer-note"
              class="block text-[11px] font-semibold uppercase tracking-wider text-zinc-500 mb-1.5"
            >
              Personal note
            </label>
            <textarea
              id="drawer-note"
              v-model="draftNote"
              rows="3"
              :maxlength="MAX_NOTE_LENGTH"
              placeholder="Why did you save this? Key takeaways, quotes, next steps…"
              class="w-full px-3 py-2 text-sm rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
            />
          </section>

          <!-- Collection -->
          <section>
            <label
              for="drawer-collection"
              class="block text-[11px] font-semibold uppercase tracking-wider text-zinc-500 mb-1.5"
            >
              Collection
            </label>
            <select
              id="drawer-collection"
              :value="draftCollectionId ?? ''"
              class="w-full min-h-11 px-3 py-2 text-sm rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
              @change="
                draftCollectionId =
                  ($event.target as HTMLSelectElement).value === ''
                    ? null
                    : ($event.target as HTMLSelectElement).value
              "
            >
              <option value="">Unsorted</option>
              <option v-for="collection in collectionOptions" :key="collection.id" :value="collection.id">
                {{ collection.name }}
              </option>
            </select>
          </section>

          <!-- Tags -->
          <section>
            <TagSelector
              v-model="draftTagIds"
              :available-tags="tagStore.sortedTags"
              label="Tags"
              placeholder="Search or create a tag…"
              @create="handleCreateTag"
            />
          </section>

          <!-- Metadata -->
          <section class="pt-1 border-t border-zinc-100 dark:border-zinc-800">
            <h3 class="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 mt-3 mb-2">
              Details
            </h3>
            <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs">
              <dt class="text-zinc-500">Domain</dt>
              <dd class="text-zinc-800 dark:text-zinc-200 truncate">{{ props.bookmark.domain }}</dd>

              <dt class="text-zinc-500">Saved</dt>
              <dd class="text-zinc-800 dark:text-zinc-200">{{ formattedCreated }}</dd>

              <dt class="text-zinc-500">Updated</dt>
              <dd class="text-zinc-800 dark:text-zinc-200">{{ formattedUpdated }}</dd>

              <dt class="text-zinc-500">Status</dt>
              <dd class="flex flex-wrap items-center gap-1.5">
                <UiBadge :variant="syncStateTone" size="sm">
                  <Upload v-if="props.bookmark.sync_status !== 'synced'" class="w-3 h-3 mr-1" aria-hidden="true" />
                  {{ syncStateLabel }}
                </UiBadge>
                <UiBadge v-if="props.bookmark.is_archived" variant="outline" size="sm">Archived</UiBadge>
                <UiBadge v-if="props.bookmark.is_trash" variant="outline" size="sm">In trash</UiBadge>
              </dd>

              <dt v-if="props.bookmark.tags.length > 0" class="text-zinc-500">Tags</dt>
              <dd v-if="props.bookmark.tags.length > 0" class="flex flex-wrap gap-1.5">
                <UiBadge
                  v-for="tag in props.bookmark.tags"
                  :key="tag.id"
                  size="sm"
                  :dot-color="tag.color"
                  interactive
                  :title="`Filter by #${tag.name}`"
                  @click="emit('tag-click', tag.name)"
                >
                  {{ tag.name }}
                </UiBadge>
              </dd>
            </dl>
          </section>
        </div>

        <!-- Empty state (no bookmark selected) -->
        <div v-else class="flex-1 flex flex-col items-center justify-center gap-2 px-6 text-center">
          <BookmarkIcon class="w-8 h-8 text-zinc-300 dark:text-zinc-700" aria-hidden="true" />
          <p class="text-sm font-medium text-zinc-700 dark:text-zinc-300">Nothing selected</p>
          <p class="text-xs text-zinc-500">Pick a bookmark from the stream to inspect it.</p>
        </div>

        <!-- Footer -->
        <footer
          v-if="props.bookmark"
          class="shrink-0 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2 p-4 border-t border-zinc-200 dark:border-zinc-800 pb-safe"
        >
          <UiButton
            v-if="isTrashed"
            variant="danger-ghost"
            aria-label="Delete bookmark permanently"
            @click="handleDeleteForever"
          >
            <template #leading>
              <Trash2 class="w-4 h-4" aria-hidden="true" />
            </template>
            Delete forever
          </UiButton>

          <UiButton
            v-else
            variant="danger-ghost"
            aria-label="Move bookmark to trash"
            @click="handleSetTrash(true)"
          >
            <template #leading>
              <Trash2 class="w-4 h-4" aria-hidden="true" />
            </template>
            Move to trash
          </UiButton>

          <div class="flex items-center gap-2">
            <UiButton variant="ghost" class="flex-1 sm:flex-none" @click="requestClose">Cancel</UiButton>
            <UiButton
              variant="primary"
              class="flex-1 sm:flex-none"
              :loading="isSaving"
              :disabled="!isDirty"
              @click="handleSave"
            >
              Save changes
            </UiButton>
          </div>
        </footer>
      </aside>
    </Transition>
  </Teleport>
</template>
