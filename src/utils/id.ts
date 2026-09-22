/**
 * Identifier generation.
 *
 * Primary keys are generated on the client so records can be created offline and
 * later upserted idempotently. `crypto.randomUUID()` is only exposed in secure
 * contexts, and the deployment this app targets (a self-hosted Supabase stack
 * reached over plain HTTP on a LAN address) is *not* one — so the fallback chain
 * below keeps writes working there instead of throwing on the first capture.
 *
 * Every branch of that chain returns a canonical RFC 4122 version 4 UUID,
 * because the same value is sent to a PostgreSQL `uuid` column: a non-UUID
 * shape would be rejected by Postgres during the very sync the identifier was
 * generated for, stranding the row in the outbox forever.
 */

/** Formats 16 bytes as a canonical RFC 4122 version 4 UUID string. */
function formatUuidV4(bytes: Uint8Array): string {
  // Set the version (4) and variant (10xx) nibbles, per RFC 4122 section 4.4.
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;

  let hex = '';
  for (let index = 0; index < 16; index += 1) {
    hex += (bytes[index] ?? 0).toString(16).padStart(2, '0');
  }

  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20)
  ].join('-');
}

/** Formats 16 cryptographically random bytes; `null` without WebCrypto. */
function uuidFromRandomBytes(): string | null {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi || typeof cryptoApi.getRandomValues !== 'function') return null;

  return formatUuidV4(cryptoApi.getRandomValues(new Uint8Array(16)));
}

/**
 * Builds an RFC 4122 version 4 UUID from `Math.random()`.
 *
 * Used only when neither `crypto.randomUUID` nor `crypto.getRandomValues`
 * exists. `Math.random()` is not a cryptographic source, so this trades entropy
 * for availability: the identifier keeps the exact
 * `xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx` shape with the `4` version nibble and
 * a `8`/`9`/`a`/`b` variant nibble, which is what the `uuid` columns, the
 * outbox composite keys and the RLS owner checks require.
 */
function uuidFromMathRandom(): string {
  const bytes = new Uint8Array(16);

  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Math.floor(Math.random() * 0x100);
  }

  return formatUuidV4(bytes);
}

/**
 * Returns a canonical RFC 4122 version 4 UUID.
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

  return uuidFromMathRandom();
}
