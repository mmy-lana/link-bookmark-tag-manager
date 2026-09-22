/**
 * Identifier generation.
 *
 * Primary keys are generated on the client so records can be created offline and
 * later upserted idempotently. `crypto.randomUUID()` is only exposed in secure
 * contexts, and the deployment this app targets (a self-hosted Supabase stack
 * reached over plain HTTP on a LAN address) is *not* one — so the fallback chain
 * below keeps writes working there instead of throwing on the first capture.
 */

/** Formats 16 random bytes as a canonical RFC 4122 version 4 UUID. */
function uuidFromRandomBytes(): string | null {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi || typeof cryptoApi.getRandomValues !== 'function') return null;

  const bytes = cryptoApi.getRandomValues(new Uint8Array(16));

  // Set the version (4) and variant (10xx) nibbles.
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;

  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20)
  ].join('-');
}

/**
 * Returns a UUID v4 (or a session-unique identifier as a last resort).
 *
 * Used for every locally created primary key: bookmarks, collections, tags,
 * outbox entries, DOM ids and toasts.
 */
export function createUuid(): string {
  const cryptoApi = globalThis.crypto;

  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }

  const fromBytes = uuidFromRandomBytes();
  if (fromBytes !== null) return fromBytes;

  // No WebCrypto at all: timestamps plus entropy are still unique in practice.
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}
