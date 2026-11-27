<script setup lang="ts">
/**
 * AuthView — Supabase email/password authentication.
 *
 * The app is offline-first, so authentication is optional by design:
 *  - without credentials the view explains that everything stays on the device
 *    and offers a direct route into the library (guest mode);
 *  - with credentials it offers sign in / sign up, reports confirmation emails,
 *    and — once a session exists — an account panel that can sign out and wipe
 *    the local replica so no other account ever sees cached data.
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import type { Session } from '@supabase/supabase-js';
import { AlertCircle, CheckCircle2, CloudOff, KeyRound, LogOut, Mail, ShieldCheck } from '@lucide/vue';
import UiButton from '@/components/ui/UiButton.vue';
import UiInput from '@/components/ui/UiInput.vue';
import { isSupabaseConfigured, supabase } from '@/composables/useSupabaseSync';
import { resetLocalDatabase } from '@/composables/useDexieStore';
import { useBookmarkStore } from '@/stores/useBookmarkStore';
import { useTagStore } from '@/stores/useTagStore';
import { useSyncStore } from '@/stores/useSyncStore';
import { toastError, toastSuccess } from '@/composables/useToast';

type AuthMode = 'sign-in' | 'sign-up';

const router = useRouter();
const bookmarkStore = useBookmarkStore();
const tagStore = useTagStore();
const syncStore = useSyncStore();

const mode = ref<AuthMode>('sign-in');
const email = ref<string>('');
const password = ref<string>('');
const isSubmitting = ref<boolean>(false);
const formError = ref<string | null>(null);
const infoMessage = ref<string | null>(null);
const session = ref<Session | null>(null);
const isRestoringSession = ref<boolean>(true);
const isSigningOut = ref<boolean>(false);

/** Minimal email shape check; Supabase performs the authoritative validation. */
const emailError = computed<string | undefined>(() => {
  const value = email.value.trim();
  if (value.length === 0) return undefined;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value) ? undefined : 'Enter a valid email address.';
});

const passwordError = computed<string | undefined>(() => {
  if (password.value.length === 0) return undefined;
  return password.value.length >= 8 ? undefined : 'Use at least 8 characters.';
});

const canSubmit = computed<boolean>(
  () =>
    !isSubmitting.value &&
    emailError.value === undefined &&
    passwordError.value === undefined &&
    email.value.trim().length > 0 &&
    password.value.length > 0
);

const heading = computed<string>(() =>
  mode.value === 'sign-in' ? 'Sign in to sync' : 'Create your account'
);

const subheading = computed<string>(() =>
  mode.value === 'sign-in'
    ? 'Your bookmarks stay on this device and sync to your account.'
    : 'Bookmarks are stored locally first, then mirrored to your account.'
);

/** Reacts to sign-in, sign-out and token refresh events. */
let unsubscribeAuth: (() => void) | null = null;

onMounted(async () => {
  if (!isSupabaseConfigured) {
    isRestoringSession.value = false;
    return;
  }

  const { data } = await supabase.auth.getSession();
  session.value = data.session;
  isRestoringSession.value = false;

  const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
    session.value = nextSession;
  });
  unsubscribeAuth = () => listener.subscription.unsubscribe();
});

onBeforeUnmount(() => {
  unsubscribeAuth?.();
});

function setMode(next: AuthMode): void {
  mode.value = next;
  formError.value = null;
  infoMessage.value = null;
}

/** Submits the form: sign in, or sign up with email confirmation handling. */
async function handleSubmit(): Promise<void> {
  if (!isSupabaseConfigured) {
    goToLibrary();
    return;
  }
  if (!canSubmit.value) return;

  isSubmitting.value = true;
  formError.value = null;
  infoMessage.value = null;

  const credentials = { email: email.value.trim(), password: password.value };

  try {
    if (mode.value === 'sign-in') {
      const { data, error } = await supabase.auth.signInWithPassword(credentials);
      if (error) {
        formError.value = error.message;
        return;
      }

      toastSuccess('Signed in', 'Synchronizing your library…');

      // DATA-03 / RACE-01: everything captured in guest mode still carries the
      // `offline-anonymous-user` owner id, which the RLS owner check would
      // reject on every delivery. The replica is re-owned *before* the engine is
      // initialized: starting the listeners and the background flush first would
      // let a flush deliver guest-stamped payloads concurrently with the rewrite.
      const authenticatedUserId = data.session?.user.id ?? data.user?.id;
      if (typeof authenticatedUserId === 'string' && authenticatedUserId.length > 0) {
        await syncStore.reassignAnonymousRecords(authenticatedUserId);
      }

      // A previous sign-out disposed the engine; bring it back before syncing.
      await syncStore.initialize();
      await syncStore.syncNow();
      await bookmarkStore.loadAll();
      await router.push({ name: 'dashboard' });
      return;
    }

    const { data, error } = await supabase.auth.signUp(credentials);
    if (error) {
      formError.value = error.message;
      return;
    }

    // Supabase returns a user with no session when confirmation is required.
    if (data.session) {
      toastSuccess('Account created');

      // DATA-03 / RACE-01: the account is brand new, but the device may already
      // hold bookmarks captured as a guest; they belong to this user now, and
      // the re-ownership must complete before any background flush starts.
      await syncStore.reassignAnonymousRecords(data.session.user.id);
      await syncStore.initialize();
      await syncStore.syncNow();
      await bookmarkStore.loadAll();
      await router.push({ name: 'dashboard' });
      return;
    }

    infoMessage.value = `Confirmation link sent to ${credentials.email}. Open it, then sign in.`;
    mode.value = 'sign-in';
  } catch (error: unknown) {
    formError.value = error instanceof Error ? error.message : 'Authentication failed. Try again.';
  } finally {
    isSubmitting.value = false;
  }
}

/**
 * Signs out and clears the local replica so no cached data is left behind.
 *
 * SEC-04: the purge is unconditional. `supabase.auth.signOut()` reaches the
 * network, so it can fail or hang while the device is offline, and the previous
 * implementation returned early on error — leaving one account's bookmarks in
 * IndexedDB for whoever opened the browser next. Every step that removes local
 * data is therefore guaranteed to run, and `syncStore.dispose()` runs even if
 * the purge itself throws, so the engine can never keep retrying with a session
 * that no longer exists.
 */
async function handleSignOut(): Promise<void> {
  isSigningOut.value = true;

  let serverError: string | null = null;
  let purgeError: string | null = null;

  try {
    const { error } = await supabase.auth.signOut();
    if (error) serverError = error.message;
  } catch (error: unknown) {
    serverError =
      error instanceof Error ? error.message : 'The server session could not be closed.';
  } finally {
    try {
      await resetLocalDatabase();
      await bookmarkStore.loadAll();
      await tagStore.loadTags();
    } catch (error: unknown) {
      purgeError = error instanceof Error ? error.message : 'The local replica could not be cleared.';
    } finally {
      // With no session the server would reject every queued write, so the
      // engine is torn down instead of retrying unauthorized requests. Signing
      // back in re-initializes it.
      syncStore.dispose();
      session.value = null;
      isSigningOut.value = false;
    }
  }

  if (purgeError !== null) {
    toastError('Sign out incomplete', `${purgeError} Close the browser to clear the remaining data.`);
    return;
  }

  if (serverError !== null) {
    toastError('Signed out on this device', `${serverError} The cached library was cleared locally.`);
    return;
  }

  toastSuccess('Signed out', 'Local data was cleared from this device.');
}

/** Continues in guest mode without an account. */
async function goToLibrary(): Promise<void> {
  await bookmarkStore.loadAll();
  await router.push({ name: 'dashboard' });
}
</script>

<template>
  <main class="min-h-dvh flex flex-col items-center justify-center gap-4 px-4 py-8 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100">
    <section
      class="w-full max-w-sm rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-sm overflow-hidden"
      aria-labelledby="auth-heading"
    >
      <header class="px-5 pt-5 pb-4 border-b border-zinc-100 dark:border-zinc-800">
        <div class="flex items-center gap-2 mb-3">
          <div
            class="w-7 h-7 rounded-lg bg-blue-600 text-white grid place-items-center text-xs font-bold"
            aria-hidden="true"
          >
            L
          </div>
          <span class="text-sm font-semibold tracking-tight">Linkbook</span>
        </div>
        <h1 id="auth-heading" class="text-lg font-semibold">{{ heading }}</h1>
        <p class="mt-1 text-xs text-zinc-500 dark:text-zinc-400">{{ subheading }}</p>
      </header>

      <!-- Local-only mode -->
      <div v-if="!isSupabaseConfigured" class="p-5 space-y-4">
        <div
          class="flex items-start gap-2.5 p-3 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800/60 text-xs text-zinc-600 dark:text-zinc-300"
          role="status"
        >
          <CloudOff class="w-4 h-4 shrink-0 mt-0.5 text-amber-500" aria-hidden="true" />
          <p>
            Synchronization is disabled because <code class="font-mono">VITE_SUPABASE_URL</code> and
            <code class="font-mono">VITE_SUPABASE_ANON_KEY</code> are not configured. Every bookmark
            is stored privately in this browser.
          </p>
        </div>

        <UiButton variant="primary" block @click="goToLibrary">Continue to my library</UiButton>
      </div>

      <!-- Signed-in account panel -->
      <div v-else-if="isRestoringSession" class="p-5 space-y-3" role="status">
        <p class="text-xs text-zinc-500">Restoring your session…</p>
      </div>

      <div v-else-if="session" class="p-5 space-y-4">
        <div class="flex items-center gap-2.5">
          <ShieldCheck class="w-4 h-4 text-emerald-500 shrink-0" aria-hidden="true" />
          <div class="min-w-0">
            <p class="text-sm font-medium truncate">{{ session.user.email ?? 'Signed in' }}</p>
            <p class="text-xs text-zinc-500">Session active — changes upload automatically.</p>
          </div>
        </div>

        <div class="flex flex-col gap-2">
          <UiButton variant="primary" block @click="goToLibrary">Open my library</UiButton>
          <UiButton variant="outline" block :loading="isSigningOut" @click="handleSignOut">
            <template #leading>
              <LogOut class="w-4 h-4" aria-hidden="true" />
            </template>
            Sign out and clear local data
          </UiButton>
        </div>
      </div>

      <!-- Credentials form -->
      <form v-else class="p-5 space-y-4" @submit.prevent="handleSubmit">
        <div class="flex items-center gap-1 p-0.5 rounded-xl bg-zinc-100 dark:bg-zinc-800" role="tablist" aria-label="Authentication mode">
          <button
            type="button"
            role="tab"
            class="flex-1 min-h-11 rounded-lg text-xs font-medium transition-colors"
            :class="mode === 'sign-in' ? 'bg-white dark:bg-zinc-900 shadow-xs' : 'text-zinc-500'"
            :aria-selected="mode === 'sign-in'"
            @click="setMode('sign-in')"
          >
            Sign in
          </button>
          <button
            type="button"
            role="tab"
            class="flex-1 min-h-11 rounded-lg text-xs font-medium transition-colors"
            :class="mode === 'sign-up' ? 'bg-white dark:bg-zinc-900 shadow-xs' : 'text-zinc-500'"
            :aria-selected="mode === 'sign-up'"
            @click="setMode('sign-up')"
          >
            Create account
          </button>
        </div>

        <UiInput
          v-model="email"
          label="Email"
          type="email"
          inputmode="email"
          autocomplete="email"
          placeholder="you@example.com"
          required
          :error="emailError"
        >
          <template #prefix>
            <Mail class="w-4 h-4 text-zinc-400 shrink-0" aria-hidden="true" />
          </template>
        </UiInput>

        <UiInput
          v-model="password"
          label="Password"
          type="password"
          :autocomplete="mode === 'sign-in' ? 'current-password' : 'new-password'"
          placeholder="At least 8 characters"
          required
          :error="passwordError"
          :hint="mode === 'sign-up' ? 'Use at least 8 characters.' : undefined"
        >
          <template #prefix>
            <KeyRound class="w-4 h-4 text-zinc-400 shrink-0" aria-hidden="true" />
          </template>
        </UiInput>

        <p
          v-if="formError"
          class="flex items-start gap-2 p-2.5 rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300"
          role="alert"
        >
          <AlertCircle class="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{{ formError }}</span>
        </p>

        <p
          v-if="infoMessage"
          class="flex items-start gap-2 p-2.5 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 text-xs text-emerald-700 dark:text-emerald-300"
          role="status"
        >
          <CheckCircle2 class="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{{ infoMessage }}</span>
        </p>

        <UiButton
          type="submit"
          variant="primary"
          block
          :loading="isSubmitting"
          :disabled="!canSubmit"
        >
          {{ mode === 'sign-in' ? 'Sign in' : 'Create account' }}
        </UiButton>

        <UiButton variant="ghost" block @click="goToLibrary">Continue without an account</UiButton>
      </form>
    </section>

    <p class="text-[11px] text-zinc-500 dark:text-zinc-400 max-w-sm text-center">
      Links are stored in IndexedDB first, so the app keeps working offline; the account only mirrors
      your library between devices.
    </p>
  </main>
</template>
