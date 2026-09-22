/**
 * Client-side search engine.
 *
 * Bookmarks live in IndexedDB, so searching never touches the network: the raw
 * query string is tokenized into operators and free terms, then applied to the
 * in-memory bookmark list by `filterBookmarks()`.
 *
 * Supported syntax (composable with each other):
 *  - `#tag`               → every listed tag must be attached to the bookmark
 *  - `site:github.com`    → host or partial-domain match
 *  - `is:favorite`        → only favorites
 *  - `is:archived`        → only archived bookmarks
 *  - `is:trash`           → only trashed bookmarks
 *  - anything else        → free term matched against title, description, note
 *                           and url
 */
import type {
  BookmarkWithDetails,
  LocalBookmark,
  ParsedSearchQuery,
  SortOption
} from '@/types/bookmark';

/** Status flags accepted by the `is:` operator. */
const STATUS_OPERATORS = ['favorite', 'archived', 'trash'] as const;
type StatusOperator = (typeof STATUS_OPERATORS)[number];

/**
 * RFC 1123 hostname syntax (SEC-07).
 *
 * `site:` is a domain operator, so anything that is not a hostname is not a
 * domain. Without this check a token like `site:<script>` or `site:../../etc`
 * was stored as the domain filter and substring-matched against every row's
 * domain, and the raw value was echoed back through the empty-state summary —
 * an arbitrary user-controlled string travelling through the search state as if
 * it were a hostname. Rejecting non-hostnames keeps the filter a filter.
 */
const RFC1123_DOMAIN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

/**
 * Splits a raw query into tokens on whitespace, preserving the original casing
 * of free terms for display while matching case-insensitively downstream.
 */
function tokenize(query: string): string[] {
  return query.trim().split(/\s+/).filter((token) => token.length > 0);
}

/** Returns the status flag of an `is:` token, or `null` when unrecognized. */
function readStatusOperator(token: string): StatusOperator | null {
  const value = token.slice(3).trim().toLowerCase();
  return (STATUS_OPERATORS as readonly string[]).includes(value)
    ? (value as StatusOperator)
    : null;
}

/**
 * Parses a raw search string into a structured query.
 *
 * Unknown `is:` values are kept as free terms so a typo degrades into a normal
 * text search instead of silently returning everything. Repeated tags are
 * de-duplicated; repeated `site:` tokens keep the last value.
 */
export function parseSearchQuery(query: string): ParsedSearchQuery {
  const result: ParsedSearchQuery = {
    raw: query,
    terms: [],
    tags: []
  };

  const tags = new Set<string>();

  for (const token of tokenize(query)) {
    if (token.startsWith('#')) {
      const tag = token.slice(1).trim().toLowerCase();
      if (tag) {
        tags.add(tag);
      }
      continue;
    }

    const lower = token.toLowerCase();

    if (lower.startsWith('site:')) {
      const domain = token.slice(5).trim().toLowerCase();
      // A hostname-shaped value filters by domain; anything else degrades to a
      // free term, exactly like an unknown `is:` value does (SEC-07).
      if (domain && RFC1123_DOMAIN.test(domain)) {
        result.domain = domain;
      } else if (domain) {
        result.terms.push(lower);
      }
      continue;
    }

    if (lower.startsWith('is:')) {
      const status = readStatusOperator(lower);
      if (status === 'favorite') {
        result.isFavorite = true;
        continue;
      }
      if (status === 'archived') {
        result.isArchived = true;
        continue;
      }
      if (status === 'trash') {
        result.isTrash = true;
        continue;
      }
    }

    result.terms.push(lower);
  }

  result.tags = [...tags];
  return result;
}

/**
 * Applies a parsed query to a bookmark list.
 *
 * Default scoping: trashed bookmarks are hidden unless `is:trash` is present,
 * and archived bookmarks are hidden unless `is:archived` (or `is:trash`) is
 * present — mirroring the Raindrop information architecture.
 */
export function filterBookmarks(
  bookmarks: BookmarkWithDetails[],
  parsedQuery: ParsedSearchQuery
): BookmarkWithDetails[] {
  return bookmarks.filter((item) => {
    // Trash scope.
    if (parsedQuery.isTrash !== undefined) {
      if (item.is_trash !== parsedQuery.isTrash) return false;
    } else if (item.is_trash) {
      return false;
    }

    // Archive scope.
    if (parsedQuery.isArchived !== undefined) {
      if (item.is_archived !== parsedQuery.isArchived) return false;
    } else if (item.is_archived && parsedQuery.isTrash === undefined) {
      return false;
    }

    // Favorite scope.
    if (parsedQuery.isFavorite !== undefined && item.is_favorite !== parsedQuery.isFavorite) {
      return false;
    }

    // Domain scope.
    if (parsedQuery.domain && !item.domain.toLowerCase().includes(parsedQuery.domain)) {
      return false;
    }

    // Collection scope applied by the sidebar.
    if (parsedQuery.collectionId && item.collection_id !== parsedQuery.collectionId) {
      return false;
    }

    // Every searched tag must be attached.
    if (parsedQuery.tags.length > 0) {
      const itemTagNames = item.tags.map((tag) => tag.name.toLowerCase());
      if (!parsedQuery.tags.every((tag) => itemTagNames.includes(tag))) {
        return false;
      }
    }

    // Every free term must appear in the searchable haystack.
    if (parsedQuery.terms.length > 0) {
      const haystack = `${item.title} ${item.description} ${item.note} ${item.url}`.toLowerCase();
      if (!parsedQuery.terms.every((term) => haystack.includes(term))) {
        return false;
      }
    }

    return true;
  });
}

/**
 * Sorts a bookmark list in place-safe fashion (returns a new array).
 * `created_desc` is the Raindrop default, so it also breaks sort ties.
 */
export function sortBookmarks<T extends Pick<LocalBookmark, 'created_at' | 'title' | 'domain'>>(
  bookmarks: T[],
  sort: SortOption
): T[] {
  const sorted = [...bookmarks];

  sorted.sort((a, b) => {
    switch (sort) {
      case 'created_asc':
        return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
      case 'title_asc':
        return a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
      case 'domain_asc':
        return a.domain.localeCompare(b.domain, undefined, { sensitivity: 'base' });
      case 'created_desc':
      default:
        return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    }
  });

  return sorted;
}

/**
 * Human-readable summary of the active query, used by empty states so the user
 * understands *why* nothing matched.
 */
export function summarizeSearchQuery(parsedQuery: ParsedSearchQuery): string {
  const parts: string[] = [];
  parsedQuery.terms.forEach((term) => parts.push(`“${term}”`));
  parsedQuery.tags.forEach((tag) => parts.push(`#${tag}`));
  if (parsedQuery.domain) parts.push(`site:${parsedQuery.domain}`);
  if (parsedQuery.isFavorite) parts.push('favorites');
  if (parsedQuery.isArchived) parts.push('archived');
  if (parsedQuery.isTrash) parts.push('trash');
  return parts.join(' · ');
}

/** True when the query carries at least one constraint. */
export function isSearchActive(parsedQuery: ParsedSearchQuery): boolean {
  return (
    parsedQuery.terms.length > 0 ||
    parsedQuery.tags.length > 0 ||
    Boolean(parsedQuery.domain) ||
    parsedQuery.isFavorite === true ||
    parsedQuery.isArchived === true ||
    parsedQuery.isTrash === true ||
    Boolean(parsedQuery.collectionId)
  );
}

/**
 * Composable entry point; the parser itself is stateless so the returned object
 * is safe to destructure in any component.
 */
export function useSearchEngine(): {
  parseSearchQuery: typeof parseSearchQuery;
  filterBookmarks: typeof filterBookmarks;
  sortBookmarks: typeof sortBookmarks;
  summarizeSearchQuery: typeof summarizeSearchQuery;
  isSearchActive: typeof isSearchActive;
} {
  return {
    parseSearchQuery,
    filterBookmarks,
    sortBookmarks,
    summarizeSearchQuery,
    isSearchActive
  };
}
