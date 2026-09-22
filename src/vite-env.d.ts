/// <reference types="vite/client" />

/**
 * Environment contract for the build. Keeping these declared (rather than
 * reading `import.meta.env` untyped) makes a missing variable a compile error
 * instead of a silent runtime fallback.
 */
interface ImportMetaEnv {
  /** Base URL of the Supabase project (self-hosted Docker or cloud). */
  readonly VITE_SUPABASE_URL?: string;
  /** Supabase anonymous key; its absence disables all synchronization. */
  readonly VITE_SUPABASE_ANON_KEY?: string;
  /** Optional microlink-compatible metadata endpoint used when adding links. */
  readonly VITE_METADATA_ENDPOINT?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

// Note: no `declare module '*.vue'` shim on purpose. vue-tsc resolves Single
// File Components natively, which keeps prop and emit types checked across
// components instead of degrading every SFC import to `any`.
