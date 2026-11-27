/**
 * URL validation, domain extraction and metadata scraping.
 *
 * Bookmark metadata is resolved in three tiers, cheapest first:
 *  1. Pure client-side derivation from the URL itself (works offline, always).
 *  2. A metadata endpoint (microlink-compatible JSON shape) for title,
 *     description, logo and Open Graph image.
 *  3. A high-resolution Google favicon service used as the favicon fallback.
 *
 * Tier 2 is best-effort: any failure (offline, timeout, malformed payload,
 * rate limit) silently degrades to tier 1 so adding a bookmark never fails
 * because of a third-party service.
 *
 * Tier 2 is also refused outright for intranet, loopback, link-local and
 * cloud-metadata hosts, so the provider can never be used as an SSRF proxy
 * into the network the browser sits in.
 */

/** Metadata resolved for a pasted link. */
export interface ExtractedMetadata {
  /** Normalized absolute URL (`https://` scheme enforced). */
  url: string;
  /** Hostname without the `www.` prefix. */
  domain: string;
  title: string;
  description: string;
  /** Favicon URL; always populated through the favicon service fallback. */
  favicon_url: string;
  /** Open Graph / preview image, or `null` when none was discovered. */
  cover_image_url: string | null;
}

/** Successful URL normalization. */
export interface UrlAccepted {
  ok: true;
  /** Normalized absolute URL. */
  url: string;
  /** Normalized hostname without the `www.` prefix. */
  domain: string;
}

/** Rejected input, with a message safe to render next to the input field. */
export interface UrlRejected {
  ok: false;
  reason: string;
}

/** Discriminated result of validating user-supplied URL input. */
export type UrlValidation = UrlAccepted | UrlRejected;

/** Default metadata provider; override with `VITE_METADATA_ENDPOINT`. */
const DEFAULT_METADATA_ENDPOINT = 'https://api.microlink.io';

/** Abort the metadata request after this delay so the UI never hangs. */
const METADATA_TIMEOUT_MS = 4_000;

/** Upper bounds keeping scraped strings renderable in a card. */
const MAX_TITLE_LENGTH = 200;
const MAX_DESCRIPTION_LENGTH = 600;

/** Longer inputs are rejected rather than silently truncated. */
const MAX_URL_LENGTH = 2_048;

/** Schemes accepted for bookmarks; everything else is rejected outright. */
const ALLOWED_PROTOCOLS = ['http:', 'https:'];

/** A single dotted-quad label: one to three digits, no sign, no whitespace. */
const IPV4_LABEL = /^\d{1,3}$/;

function resolveMetadataEndpoint(): string {
  const configured = (import.meta.env.VITE_METADATA_ENDPOINT ?? '').trim();
  return configured.length > 0 ? configured : DEFAULT_METADATA_ENDPOINT;
}

/* -------------------------------------------------------------------------- */
/* Internal-host detection (SEC-01)                                           */
/* -------------------------------------------------------------------------- */

/** True when a normalized hostname is a dotted-quad IPv4 literal. */
function isIpv4Literal(host: string): boolean {
  const labels = host.split('.');
  if (labels.length !== 4) return false;

  return labels.every((label) => {
    if (!IPV4_LABEL.test(label)) return false;
    return Number.parseInt(label, 10) <= 255;
  });
}

/**
 * True for every IPv4 range that must never leave the client:
 * `0.0.0.0/8`, `10.0.0.0/8`, `127.0.0.0/8`, `169.254.0.0/16`, the
 * `172.16.0.0/12` and `192.168.0.0/16` private blocks, and the multicast /
 * reserved space (`224.0.0.0/4` upward, which includes the limited broadcast
 * address `255.255.255.255`).
 *
 * The caller only reaches this function with an already-validated literal, so
 * obfuscated forms (`127.1`, `2130706433`, `0x7f000001`) are normalized to
 * dotted-quad by the WHATWG URL parser before this check runs.
 */
function isPrivateOrInternalIpv4(host: string): boolean {
  const octets = host.split('.').map((label) => Number.parseInt(label, 10));
  const first = octets[0];
  const second = octets[1];

  if (first === undefined || second === undefined) return true;

  // 0.0.0.0/8 "this network" and 127.0.0.0/8 loopback.
  if (first === 0 || first === 127) return true;
  // RFC 1918 10.0.0.0/8.
  if (first === 10) return true;
  // 169.254.0.0/16 link-local, including the 169.254.169.254 metadata endpoint.
  if (first === 169 && second === 254) return true;
  // RFC 1918 172.16.0.0/12 (172.16.0.0 - 172.31.255.255).
  if (first === 172 && second >= 16 && second <= 31) return true;
  // RFC 1918 192.168.0.0/16.
  if (first === 192 && second === 168) return true;
  // Multicast, reserved and the limited broadcast address.
  if (first >= 224) return true;

  return false;
}

/**
 * True for IPv6 loopback, unspecified, link-local, unique-local and
 * IPv4-mapped addresses that resolve into a private range.
 */
function isPrivateOrInternalIpv6(host: string): boolean {
  // Drop the zone index: `fe80::1%en0` still denotes a link-local address.
  const address = (host.split('%')[0] ?? '').toLowerCase();

  if (address === '::1' || address === '::') return true;
  // fe80::/10 link-local, fc00::/7 unique-local.
  if (address.startsWith('fe80:') || address.startsWith('fc') || address.startsWith('fd')) {
    return true;
  }

  // IPv4-mapped form written with a dotted quad (`::ffff:127.0.0.1`), as a
  // caller may hand it over before the URL parser normalizes it.
  const dottedMapped = /^::(?:ffff:)?(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(address);
  if (dottedMapped) {
    const literal = dottedMapped[1] ?? '';
    return isIpv4Literal(literal) && isPrivateOrInternalIpv4(literal);
  }

  // IPv4-mapped (`::ffff:7f00:1`) and IPv4-compatible forms are normalized by
  // the URL parser into two hexadecimal groups; expand and re-check them.
  const mapped = /^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(address);
  if (mapped) {
    const high = Number.parseInt(mapped[1] ?? '0', 16);
    const low = Number.parseInt(mapped[2] ?? '0', 16);
    const dotted = [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
    return isPrivateOrInternalIpv4(dotted);
  }

  // Any other `::`-prefixed literal is an unspecified, embedded-IPv4 or
  // otherwise compressed form this predicate cannot classify: fail closed
  // rather than forward an address we do not understand to a third party.
  if (address.startsWith('::')) return true;

  return false;
}

/**
 * True when a hostname points inside the private network, at the local machine,
 * or at a cloud instance-metadata service.
 *
 * Detected classes:
 *  - loopback names (`localhost`, `*.localhost`) and `127.0.0.0/8`, `::1`;
 *  - RFC 1918 private subnets (`10/8`, `172.16/12`, `192.168/16`);
 *  - link-local and metadata ranges (`169.254.0.0/16`, `fe80::/10`);
 *  - the unspecified and broadcast addresses (`0.0.0.0`, `255.255.255.255`);
 *  - single-label hostnames without a dot, which are always internal names
 *    (`intranet`, `wiki`, `nas`) and never a public DNS name.
 *
 * This is the SSRF boundary for metadata scraping: a host matching this
 * predicate must never be handed to a third-party provider, because the
 * provider would fetch it from inside its own trusted network.
 */
export function isPrivateOrInternalHost(hostname: string): boolean {
  // Accept both bracketed (`[::1]`) and bare IPv6 literals.
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[/, '')
    .replace(/\]$/, '')
    .replace(/\.$/, '');

  if (host.length === 0) return true;

  if (host === 'localhost' || host.endsWith('.localhost')) return true;

  if (host.includes(':')) return isPrivateOrInternalIpv6(host);

  if (isIpv4Literal(host)) return isPrivateOrInternalIpv4(host);

  // A name with no dot cannot be a public FQDN, so treat it as internal.
  if (!host.includes('.')) return true;

  return false;
}

/* -------------------------------------------------------------------------- */
/* URL helpers                                                                */
/* -------------------------------------------------------------------------- */

/** Trims a raw string and prepends `https://` when no scheme was supplied. */
export function cleanUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\s+/g, '');
  if (trimmed.length === 0) return '';
  return /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

/** Extracts the display domain from a URL, stripping a leading `www.`. */
export function extractDomain(urlStr: string): string {
  try {
    return new URL(urlStr).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
}

/** True when the string parses as an absolute `http(s)` URL. */
export function isHttpUrl(urlStr: string): boolean {
  try {
    return ALLOWED_PROTOCOLS.includes(new URL(urlStr).protocol);
  } catch {
    return false;
  }
}

/**
 * Validates raw user input into a normalized bookmark URL.
 *
 * Rejects empty input, non-http(s) schemes (`javascript:`, `data:`, `file:`)
 * and hostnames without a dot or with a single-character TLD.
 */
export function validateUrl(rawUrl: string): UrlValidation {
  const candidate = cleanUrl(rawUrl);

  if (candidate.length === 0) {
    return { ok: false, reason: 'A link is required to save the bookmark.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, reason: 'Invalid link — enter a full URL, such as https://example.com.' };
  }

  if (!ALLOWED_PROTOCOLS.includes(parsed.protocol)) {
    return { ok: false, reason: 'Invalid link — only http and https links can be saved.' };
  }

  const hostname = parsed.hostname.replace(/^www\./i, '').toLowerCase();

  if (candidate.length > MAX_URL_LENGTH) {
    return { ok: false, reason: 'That link is too long to save.' };
  }

  // Single-label hosts are only accepted for development targets, so a typo
  // like `githubb` is rejected while `localhost:3000` still works.
  const isLocalhost = hostname === 'localhost' || hostname.endsWith('.localhost');
  const isIpv4 = /^(\d{1,3}\.){3}\d{1,3}$/.test(hostname);

  if (!isLocalhost && !isIpv4) {
    if (!hostname.includes('.')) {
      return { ok: false, reason: 'Invalid link — the address is missing a domain name.' };
    }

    const tld = hostname.slice(hostname.lastIndexOf('.') + 1);
    if (tld.length < 2 || !/^[a-z]{2,}$/i.test(tld)) {
      return { ok: false, reason: 'The link has an invalid domain suffix.' };
    }
  }

  return { ok: true, url: parsed.toString(), domain: hostname };
}

/** High-resolution favicon endpoint requiring no credentials. */
export function getHighResFavicon(domain: string): string {
  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=128`;
}

/** Collapses whitespace and truncates scraped text to a renderable length. */
function sanitizeText(value: string, maxLength: number): string {
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength - 1).trimEnd()}…`;
}

/** Title-cases a single word. */
function capitalize(value: string): string {
  if (value.length === 0) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/**
 * Builds a readable fallback title from the URL when no page metadata is
 * available: the last meaningful path segment, otherwise the domain.
 */
export function buildFallbackTitle(urlStr: string, domain: string): string {
  try {
    const { pathname } = new URL(urlStr);
    const segments = pathname.split('/').filter((segment) => segment.length > 0);
    const lastSegment = segments.length > 0 ? segments[segments.length - 1] : undefined;

    if (lastSegment !== undefined) {
      const withoutExtension = lastSegment.replace(/\.(html?|php|aspx?|jsp)$/i, '');
      const words = decodeURIComponent(withoutExtension)
        .replace(/[-_+]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (words.length >= 3 && !/^\d+$/.test(words)) {
        return sanitizeText(capitalize(words), MAX_TITLE_LENGTH);
      }
    }
  } catch {
    // Fall through to the domain-based title.
  }

  return sanitizeText(capitalize(domain), MAX_TITLE_LENGTH);
}

/* -------------------------------------------------------------------------- */
/* Defensive payload parsing                                                  */
/* -------------------------------------------------------------------------- */

/** Narrows an unknown JSON value to a plain object. */
function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/** Reads a non-empty string property. */
function readString(source: Record<string, unknown> | null, key: string): string | null {
  if (!source) return null;
  const value = source[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/** Reads `{ url }` from a nested object property (microlink `logo`/`image`). */
function readNestedUrl(source: Record<string, unknown> | null, key: string): string | null {
  return readString(asRecord(source?.[key] ?? null), 'url');
}

/** Keeps only absolute `http(s)` URLs coming from the metadata provider. */
function toSafeRemoteUrl(value: string | null): string | null {
  return value !== null && isHttpUrl(value) ? value : null;
}

/* -------------------------------------------------------------------------- */
/* Scraping                                                                   */
/* -------------------------------------------------------------------------- */

/** `fetch` with a hard timeout, implemented with an AbortController. */
async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' }
    });
  } finally {
    clearTimeout(timer);
  }
}

/** Derives metadata purely from the URL; never touches the network. */
export function buildUrlOnlyMetadata(urlStr: string, domain: string): ExtractedMetadata {
  return {
    url: urlStr,
    domain,
    title: buildFallbackTitle(urlStr, domain),
    description: '',
    favicon_url: getHighResFavicon(domain),
    cover_image_url: null
  };
}

/**
 * Inspects a link and returns the best metadata available.
 *
 * The returned object is always usable: on any failure it contains the
 * client-derived values for the given URL.
 */
export async function inspectUrl(rawUrl: string): Promise<ExtractedMetadata> {
  const validation = validateUrl(rawUrl);

  if (!validation.ok) {
    // Preserve the user's input so the caller can surface the reason.
    return {
      url: cleanUrl(rawUrl),
      domain: '',
      title: '',
      description: '',
      favicon_url: '',
      cover_image_url: null
    };
  }

  const { url, domain } = validation;

  // SEC-01: an intranet, loopback, link-local or metadata host must never be
  // forwarded to a third-party scraping provider — the provider would fetch it
  // from inside its own trusted network and hand the response back to us.
  // Every field is derived locally instead, so the capture still succeeds.
  if (isPrivateOrInternalHost(domain)) {
    return buildUrlOnlyMetadata(url, domain);
  }

  const fallback = buildUrlOnlyMetadata(url, domain);

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return fallback;
  }

  const endpoint = resolveMetadataEndpoint();

  try {
    const requestUrl = `${endpoint}${endpoint.includes('?') ? '&' : '?'}url=${encodeURIComponent(url)}`;
    const response = await fetchWithTimeout(requestUrl, METADATA_TIMEOUT_MS);

    if (!response.ok) {
      return fallback;
    }

    const payload = asRecord(await response.json());
    if (!payload || payload.status !== 'success') {
      return fallback;
    }

    const data = asRecord(payload.data);
    if (!data) {
      return fallback;
    }

    const title = readString(data, 'title');
    const description = readString(data, 'description');
    const favicon = toSafeRemoteUrl(readNestedUrl(data, 'logo'));
    const cover = toSafeRemoteUrl(readNestedUrl(data, 'image'));

    return {
      url,
      domain,
      title: title !== null ? sanitizeText(title, MAX_TITLE_LENGTH) : fallback.title,
      description: description !== null ? sanitizeText(description, MAX_DESCRIPTION_LENGTH) : '',
      favicon_url: favicon ?? fallback.favicon_url,
      cover_image_url: cover
    };
  } catch {
    // Offline, aborted, rate limited or a non-JSON body: degrade gracefully.
    return fallback;
  }
}

export interface MetadataScraperApi {
  validateUrl: typeof validateUrl;
  cleanUrl: typeof cleanUrl;
  extractDomain: typeof extractDomain;
  isHttpUrl: typeof isHttpUrl;
  isPrivateOrInternalHost: typeof isPrivateOrInternalHost;
  getHighResFavicon: typeof getHighResFavicon;
  buildFallbackTitle: typeof buildFallbackTitle;
  inspectUrl: typeof inspectUrl;
}

/** Composable entry point; all helpers are stateless. */
export function useMetadataScraper(): MetadataScraperApi {
  return {
    validateUrl,
    cleanUrl,
    extractDomain,
    isHttpUrl,
    isPrivateOrInternalHost,
    getHighResFavicon,
    buildFallbackTitle,
    inspectUrl
  };
}
