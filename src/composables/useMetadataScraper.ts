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

function resolveMetadataEndpoint(): string {
  const configured = (import.meta.env.VITE_METADATA_ENDPOINT ?? '').trim();
  return configured.length > 0 ? configured : DEFAULT_METADATA_ENDPOINT;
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
    return { ok: false, reason: 'Enter a link to save.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, reason: 'That does not look like a valid link.' };
  }

  if (!ALLOWED_PROTOCOLS.includes(parsed.protocol)) {
    return { ok: false, reason: 'Only http and https links can be saved.' };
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
      return { ok: false, reason: 'The link is missing a valid domain name.' };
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
    getHighResFavicon,
    buildFallbackTitle,
    inspectUrl
  };
}
