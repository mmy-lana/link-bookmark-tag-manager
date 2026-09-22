# Architecture & Implementation Plan: Link Bookmark Manager with Tagging System

**Aesthetic Archetype:** Raindrop.io Minimal Grid Layout (Zinc/Slate neutral tones, compact spacing, responsive visual cards/compact list toggling, tag pills, unified metadata inspection drawer, touch-first responsive controls).  
**Tech Stack:** Vue (latest, Composition API with `<script setup lang="ts">`), Pinia (latest), Vite (latest), Tailwind CSS (latest), Lucide Vue Next (latest), Dexie.js (latest, IndexedDB offline engine), Supabase JS Client (latest, Self-hosted Supabase Docker / Cloud target with Row Level Security).

---

## 1. Data Schema & Pure TypeScript Interfaces

### 1.1 Supabase PostgreSQL Schema (Target: Supabase Docker / Cloud)

```sql
-- Extensions
create extension if not exists "uuid-ossp";

-- Enum Definitions
create type view_mode_enum as enum ('grid', 'list', 'headline');
create type sync_action_enum as enum ('INSERT', 'UPDATE', 'DELETE');

-- Collections Table
create table public.collections (
    id uuid primary key default uuid_generate_v4(),
    user_id uuid not null references auth.users(id) on delete cascade,
    name text not null check (char_length(name) >= 1 and char_length(name) <= 60),
    icon text not null default 'folder',
    color text not null default '#71717a',
    parent_id uuid references public.collections(id) on delete set null,
    is_system boolean not null default false,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

-- Circular Reference Prevention Trigger for Collections
create or replace function public.check_collection_cycle()
returns trigger as $$
declare
    current_parent uuid;
begin
    if new.parent_id is null then
        return new;
    end if;

    if new.parent_id = new.id then
        raise exception 'A collection cannot be its own parent';
    end if;

    current_parent := new.parent_id;
    while current_parent is not null loop
        if current_parent = new.id then
            raise exception 'Cyclic reference detected in collection hierarchy';
        end if;
        select parent_id into current_parent from public.collections where id = current_parent;
    end loop;

    return new;
end;
$$ language plpgsql;

create trigger tr_collections_cycle_guard before insert or update on public.collections
    for each row execute function public.check_collection_cycle();

-- Bookmarks Table
create table public.bookmarks (
    id uuid primary key default uuid_generate_v4(),
    user_id uuid not null references auth.users(id) on delete cascade,
    collection_id uuid references public.collections(id) on delete set null,
    url text not null check (url ~* '^https?://[^\s/$.?#].[^\s]*$'),
    title text not null check (char_length(title) >= 1),
    description text default '',
    note text default '',
    cover_image_url text default null,
    favicon_url text default null,
    domain text not null,
    is_favorite boolean not null default false,
    is_archived boolean not null default false,
    is_trash boolean not null default false,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

-- Tags Table (Case-Insensitive Constraint)
create table public.tags (
    id uuid primary key default uuid_generate_v4(),
    user_id uuid not null references auth.users(id) on delete cascade,
    name text not null check (char_length(name) >= 1 and char_length(name) <= 40),
    color text not null default '#71717a',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create unique index idx_tags_user_lower_name on public.tags (user_id, lower(name));

-- Bookmark Tags Junction Table
create table public.bookmark_tags (
    bookmark_id uuid not null references public.bookmarks(id) on delete cascade,
    tag_id uuid not null references public.tags(id) on delete cascade,
    user_id uuid not null references auth.users(id) on delete cascade,
    created_at timestamptz not null default now(),
    primary key (bookmark_id, tag_id)
);

-- Indexes for Fast Local Replication & Filtering
create index idx_bookmarks_user_updated on public.bookmarks(user_id, updated_at desc);
create index idx_bookmarks_collection on public.bookmarks(collection_id) where is_trash = false;
create index idx_bookmarks_domain on public.bookmarks(domain);
create index idx_tags_user on public.tags(user_id);
create index idx_bookmark_tags_tag on public.bookmark_tags(tag_id);

-- Automatic updated_at trigger function
create or replace function public.set_updated_at()
returns trigger as $$
begin
    new.updated_at = now();
    return new;
end;
$$ language plpgsql;

create trigger tr_collections_updated before update on public.collections
    for each row execute function public.set_updated_at();

create trigger tr_bookmarks_updated before update on public.bookmarks
    for each row execute function public.set_updated_at();

create trigger tr_tags_updated before update on public.tags
    for each row execute function public.set_updated_at();

-- Row Level Security (RLS)
alter table public.collections enable row level security;
alter table public.bookmarks enable row level security;
alter table public.tags enable row level security;
alter table public.bookmark_tags enable row level security;

create policy "Users manage own collections" on public.collections
    for all using (auth.uid() = user_id);

create policy "Users manage own bookmarks" on public.bookmarks
    for all using (auth.uid() = user_id);

create policy "Users manage own tags" on public.tags
    for all using (auth.uid() = user_id);

create policy "Users manage own bookmark tags" on public.bookmark_tags
    for all using (auth.uid() = user_id);
```

---

### 1.2 TypeScript Domain Models & Client Synchronization Schema

```typescript
// types/bookmark.ts

export type SyncStatus = 'synced' | 'pending_insert' | 'pending_update' | 'pending_delete';
export type ViewMode = 'grid' | 'list' | 'headline';
export type SortOption = 'created_desc' | 'created_asc' | 'title_asc' | 'domain_asc';

export interface BaseEntity {
  id: string;
  user_id: string;
  created_at: string; // ISO-8601
  updated_at: string; // ISO-8601
}

export interface Collection extends BaseEntity {
  name: string;
  icon: string;
  color: string;
  parent_id: string | null;
  is_system: boolean;
}

export interface Tag extends BaseEntity {
  name: string;
  color: string;
}

export interface Bookmark extends BaseEntity {
  collection_id: string | null;
  url: string;
  title: string;
  description: string;
  note: string;
  cover_image_url: string | null;
  favicon_url: string | null;
  domain: string;
  is_favorite: boolean;
  is_archived: boolean;
  is_trash: boolean;
}

export interface BookmarkTagPivot {
  bookmark_id: string;
  tag_id: string;
  user_id: string;
  created_at: string;
}

// Client-Side IndexedDB Extends with Sync Meta
export interface LocalBookmark extends Bookmark {
  sync_status: SyncStatus;
  last_synced_at: string | null;
}

export interface LocalTag extends Tag {
  sync_status: SyncStatus;
  last_synced_at: string | null;
}

export interface LocalCollection extends Collection {
  sync_status: SyncStatus;
  last_synced_at: string | null;
}

export interface LocalBookmarkTagPivot extends BookmarkTagPivot {
  sync_status: SyncStatus;
  last_synced_at: string | null;
}

export interface BookmarkWithDetails extends LocalBookmark {
  tags: LocalTag[];
  collection: LocalCollection | null;
}

export interface SyncMutationRecord {
  id: string; // UUID primary key
  table_name: 'bookmarks' | 'tags' | 'collections' | 'bookmark_tags';
  record_id: string;
  action: 'INSERT' | 'UPDATE' | 'DELETE';
  payload: Record<string, unknown>;
  created_at: string;
  attempts: number;
  last_error?: string;
}

export interface ParsedSearchQuery {
  raw: string;
  terms: string[];
  tags: string[];
  domain?: string;
  isFavorite?: boolean;
  isArchived?: boolean;
  isTrash?: boolean;
  collectionId?: string;
}
```

---

## 2. Component Architecture

```
src/
├── assets/
│   └── styles/
│       └── main.css             # Tailwind (latest) theme, fonts, custom scrollbars
├── components/
│   ├── ui/                      # Atomic UI Primitives
│   │   ├── UiButton.vue         # Touch-target sized button (min 44px on mobile)
│   │   ├── UiInput.vue          # Accessible input field with clear action
│   │   ├── UiBadge.vue          # Raindrop-styled pill badge with color dot
│   │   ├── UiModal.vue          # Accessible backdrop + accessible focus trap
│   │   ├── UiDropdown.vue       # Contextual action menus
│   │   ├── UiSkeleton.vue       # Content placeholder skeleton
│   │   └── UiToast.vue          # Connectivity & sync status notifications
│   ├── compound/                # Reusable Composite Molecules
│   │   ├── SearchTokenBar.vue   # Tokenized search with chip tags & site filters
│   │   ├── ViewSwitcher.vue     # Grid / List / Headline layout toggle buttons
│   │   ├── TagSelector.vue      # Autocomplete multi-tag creator & selector
│   │   ├── FaviconImage.vue     # Favicon renderer with fallback letter badge
│   │   ├── BulkActionBar.vue    # Sticky bottom toolbar on multi-select
│   │   └── NetworkSyncPill.vue  # Online/Offline/Syncing status indicator
│   └── features/bookmarks/      # Domain Feature Components
│       ├── BookmarkGridCard.vue # Visual card with cover, favicon, title, tags
│       ├── BookmarkListRow.vue  # Ultra-compact single-row item for dense view
│       ├── BookmarkHeadline.vue # Headline-style text layout with note excerpt
│       ├── BookmarkDrawer.vue   # Side inspection/edit drawer (metadata & tags)
│       ├── SidebarCollections.vue # Tree navigator: Unsorted, Starred, Custom
│       ├── SidebarTagCloud.vue  # Alphabetical tag list with counter badges
│       └── UrlAddModal.vue      # Quick paste modal with metadata fetching
├── composables/
│   ├── useDexieStore.ts         # IndexedDB schema, operations & queries
│   ├── useSupabaseSync.ts       # Delta sync engine & outbox queue runner
│   ├── useSearchEngine.ts       # Tokenizer, query parser, client full-text
│   ├── useMetadataScraper.ts    # Extract URL title, domain, favicon & OG image
│   └── useResponsiveLayout.ts   # Breakpoint tracking & mobile bottom drawer state
├── stores/
│   ├── useBookmarkStore.ts      # Pinia: Reactive state, active filters, selection
│   ├── useTagStore.ts           # Pinia: Cached tags & selection
│   └── useSyncStore.ts          # Pinia: Online status, queue length, sync worker
└── views/
    ├── DashboardView.vue        # Main Shell: App Header, Responsive Sidebar, Stream
    └── AuthView.vue             # Supabase Authentication (Login, Register)
```

---

## 3. Core Feature Logic & Composables

### 3.1 Local IndexedDB Setup with Dexie.js (`composables/useDexieStore.ts`)

```typescript
import Dexie, { type Table } from 'dexie';
import type {
  LocalBookmark,
  LocalTag,
  LocalCollection,
  LocalBookmarkTagPivot,
  SyncMutationRecord
} from '@/types/bookmark';

export class BookmarkDatabase extends Dexie {
  bookmarks!: Table<LocalBookmark, string>;
  tags!: Table<LocalTag, string>;
  collections!: Table<LocalCollection, string>;
  bookmark_tags!: Table<LocalBookmarkTagPivot, [string, string]>;
  sync_queue!: Table<SyncMutationRecord, string>;

  constructor() {
    super('RaindropCloneDB');

    this.version(1).stores({
      bookmarks: 'id, user_id, collection_id, domain, is_favorite, is_archived, is_trash, sync_status, updated_at',
      tags: 'id, user_id, name, sync_status, updated_at',
      collections: 'id, user_id, parent_id, is_system, sync_status, updated_at',
      bookmark_tags: '[bookmark_id+tag_id], bookmark_id, tag_id, user_id, sync_status',
      sync_queue: 'id, table_name, record_id, action, created_at, attempts'
    });
  }
}

export const db = new BookmarkDatabase();
```

---

### 3.2 Offline-First Two-Way Synchronization Engine (`composables/useSupabaseSync.ts`)

The sync engine implements a **Local-First Outbox Pattern** with **Last-Write-Wins (LWW)** conflict resolution:
1. **Local Mutations:** Written immediately to Dexie with status `'pending_insert'`, `'pending_update'`, or `'pending_delete'`. An entry is pushed to the `sync_queue` table.
2. **Network Detection:** Listens to `window.addEventListener('online')` and `navigator.onLine`.
3. **Outbox Flush:** Processes pending operations chronologically against Supabase.
4. **Delta Pull:** Queries Supabase records where `updated_at > last_sync_timestamp`.

```typescript
import { ref } from 'vue';
import { db } from './useDexieStore';
import { createClient } from '@supabase/supabase-js';
import type {
  Bookmark,
  Tag,
  BookmarkTagPivot,
  SyncMutationRecord
} from '@/types/bookmark';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || 'http://localhost:54321';
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY || '';

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// Module-level Singleton State
const isOnline = ref<boolean>(navigator.onLine);
const isSyncing = ref<boolean>(false);
const syncError = ref<string | null>(null);
const MAX_RETRY_ATTEMPTS = 5;

// Concurrency Mutex
let syncMutexPromise: Promise<void> = Promise.resolve();

function runWithMutex<T>(operation: () => Promise<T>): Promise<T> {
  const result = syncMutexPromise.then(() => operation());
  syncMutexPromise = result.then(() => {}, () => {});
  return result;
}

// Global Event Listeners (Registered once at module initialization)
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    isOnline.value = true;
    void runWithMutex(async () => {
      await processSyncQueueInternal();
      await pullRemoteChangesInternal();
    });
  });

  window.addEventListener('offline', () => {
    isOnline.value = false;
  });
}

async function processSyncQueueInternal(): Promise<void> {
  if (!navigator.onLine || isSyncing.value) return;

  isSyncing.value = true;
  syncError.value = null;

  try {
    const pendingMutations = await db.sync_queue.orderBy('created_at').toArray();

    for (const item of pendingMutations) {
      if (item.attempts >= MAX_RETRY_ATTEMPTS) {
        continue;
      }

      let error = null;

      if (item.action === 'INSERT') {
        const { error: insErr } = await supabase
          .from(item.table_name)
          .upsert(item.payload);
        error = insErr;
      } else if (item.action === 'UPDATE') {
        const { error: updErr } = await supabase
          .from(item.table_name)
          .update(item.payload)
          .eq('id', item.record_id);
        error = updErr;
      } else if (item.action === 'DELETE') {
        if (item.table_name === 'bookmark_tags') {
          const [bId, tId] = item.record_id.split(':');
          const { error: delErr } = await supabase
            .from('bookmark_tags')
            .delete()
            .match({ bookmark_id: bId, tag_id: tId });
          error = delErr;
        } else {
          const { error: delErr } = await supabase
            .from(item.table_name)
            .delete()
            .eq('id', item.record_id);
          error = delErr;
        }
      }

      if (error) {
        await db.sync_queue.update(item.id, {
          attempts: item.attempts + 1,
          last_error: error.message
        });
        continue;
      } else {
        await db.sync_queue.delete(item.id);
        if (item.table_name === 'bookmarks' && item.action !== 'DELETE') {
          await db.bookmarks.update(item.record_id, {
            sync_status: 'synced',
            last_synced_at: new Date().toISOString()
          });
        }
      }
    }
  } catch (err: unknown) {
    syncError.value = err instanceof Error ? err.message : 'Unknown synchronization failure';
  } finally {
    isSyncing.value = false;
  }
}

async function pullRemoteChangesInternal(): Promise<void> {
  if (!navigator.onLine) return;

  const lastSync = localStorage.getItem('app_last_sync_timestamp') || '1970-01-01T00:00:00.000Z';
  const clientTimestamp = new Date().toISOString();

  try {
    const { data: remBookmarks, error: bmErr } = await supabase
      .from('bookmarks')
      .select('*')
      .gt('updated_at', lastSync);

    if (!bmErr && remBookmarks) {
      for (const remote of remBookmarks as Bookmark[]) {
        const local = await db.bookmarks.get(remote.id);
        if (!local || local.sync_status === 'synced' || new Date(remote.updated_at) > new Date(local.updated_at)) {
          await db.bookmarks.put({
            ...remote,
            sync_status: 'synced',
            last_synced_at: clientTimestamp
          });
        }
      }
    }

    const { data: remTags, error: tagErr } = await supabase
      .from('tags')
      .select('*')
      .gt('updated_at', lastSync);

    if (!tagErr && remTags) {
      for (const remote of remTags as Tag[]) {
        const local = await db.tags.get(remote.id);
        if (!local || local.sync_status === 'synced' || new Date(remote.updated_at) > new Date(local.updated_at)) {
          await db.tags.put({
            ...remote,
            sync_status: 'synced',
            last_synced_at: clientTimestamp
          });
        }
      }
    }

    const { data: remJunctions, error: jnErr } = await supabase
      .from('bookmark_tags')
      .select('*')
      .gt('created_at', lastSync);

    if (!jnErr && remJunctions) {
      for (const remote of remJunctions as BookmarkTagPivot[]) {
        await db.bookmark_tags.put({
          ...remote,
          sync_status: 'synced',
          last_synced_at: clientTimestamp
        });
      }
    }

    localStorage.setItem('app_last_sync_timestamp', clientTimestamp);
  } catch (err: unknown) {
    syncError.value = err instanceof Error ? err.message : 'Delta sync failed';
  }
}

export function useSupabaseSync() {
  async function stageMutation(
    table: SyncMutationRecord['table_name'],
    recordId: string,
    action: SyncMutationRecord['action'],
    payload: Record<string, unknown>
  ): Promise<void> {
    const queueItem: SyncMutationRecord = {
      id: crypto.randomUUID(),
      table_name: table,
      record_id: recordId,
      action,
      payload,
      created_at: new Date().toISOString(),
      attempts: 0
    };

    await db.sync_queue.add(queueItem);

    if (navigator.onLine) {
      void runWithMutex(() => processSyncQueueInternal());
    }
  }

  function processSyncQueue(): Promise<void> {
    return runWithMutex(() => processSyncQueueInternal());
  }

  function pullRemoteChanges(): Promise<void> {
    return runWithMutex(() => pullRemoteChangesInternal());
  }

  return {
    isOnline,
    isSyncing,
    syncError,
    stageMutation,
    processSyncQueue,
    pullRemoteChanges
  };
}
```

---

### 3.3 Search Parser & Client-Side Search Engine (`composables/useSearchEngine.ts`)

Supports operators:
- `#tagname`: Match exact tags.
- `site:domain.com`: Filter by host or partial domain.
- `is:favorite`, `is:archived`, `is:trash`: Status flags.
- Free text: Matches `title`, `description`, `note`, or `url`.

```typescript
import type { BookmarkWithDetails, ParsedSearchQuery } from '@/types/bookmark';

export function parseSearchQuery(query: string): ParsedSearchQuery {
  const result: ParsedSearchQuery = {
    raw: query,
    terms: [],
    tags: []
  };

  const tokens = query.trim().split(/\s+/);

  for (const token of tokens) {
    if (!token) continue;

    if (token.startsWith('#')) {
      const tag = token.slice(1).trim().toLowerCase();
      if (tag) result.tags.push(tag);
    } else if (token.toLowerCase().startsWith('site:')) {
      result.domain = token.slice(5).trim().toLowerCase();
    } else if (token.toLowerCase() === 'is:favorite') {
      result.isFavorite = true;
    } else if (token.toLowerCase() === 'is:archived') {
      result.isArchived = true;
    } else if (token.toLowerCase() === 'is:trash') {
      result.isTrash = true;
    } else {
      result.terms.push(token.toLowerCase());
    }
  }

  return result;
}

export function filterBookmarks(
  bookmarks: BookmarkWithDetails[],
  parsedQuery: ParsedSearchQuery
): BookmarkWithDetails[] {
  return bookmarks.filter((item) => {
    // Trash state filter
    if (parsedQuery.isTrash !== undefined) {
      if (item.is_trash !== parsedQuery.isTrash) return false;
    } else if (item.is_trash) {
      return false; // exclude trash by default
    }

    // Archive filter
    if (parsedQuery.isArchived !== undefined) {
      if (item.is_archived !== parsedQuery.isArchived) return false;
    } else if (item.is_archived && parsedQuery.isTrash === undefined) {
      return false; // exclude archived unless specifically requested
    }

    // Favorite filter
    if (parsedQuery.isFavorite !== undefined && item.is_favorite !== parsedQuery.isFavorite) {
      return false;
    }

    // Domain filter
    if (parsedQuery.domain && !item.domain.toLowerCase().includes(parsedQuery.domain)) {
      return false;
    }

    // Collection filter
    if (parsedQuery.collectionId && item.collection_id !== parsedQuery.collectionId) {
      return false;
    }

    // Tag filter: All searched tags must exist on the bookmark
    if (parsedQuery.tags.length > 0) {
      const itemTagNames = item.tags.map((t) => t.name.toLowerCase());
      const hasAllTags = parsedQuery.tags.every((t) => itemTagNames.includes(t));
      if (!hasAllTags) return false;
    }

    // Free text terms filter: All terms must match either title, description, note, or url
    if (parsedQuery.terms.length > 0) {
      const searchableText = `${item.title} ${item.description} ${item.note} ${item.url}`.toLowerCase();
      const hasAllTerms = parsedQuery.terms.every((term) => searchableText.includes(term));
      if (!hasAllTerms) return false;
    }

    return true;
  });
}
```

---

### 3.4 Client Metadata Extractor & Favicon Resolver (`composables/useMetadataScraper.ts`)

```typescript
export interface ExtractedMetadata {
  url: string;
  domain: string;
  title: string;
  description: string;
  favicon_url: string;
  cover_image_url: string | null;
}

export function useMetadataScraper() {
  function extractDomain(urlStr: string): string {
    try {
      const parsed = new URL(urlStr);
      return parsed.hostname.replace(/^www\./, '');
    } catch {
      return 'unknown';
    }
  }

  function getHighResFavicon(domain: string): string {
    // High-resolution Google favicon resolution with zero external credentials
    return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=128`;
  }

  function cleanUrl(rawUrl: string): string {
    let target = rawUrl.trim();
    if (!/^https?:\/\//i.test(target)) {
      target = `https://${target}`;
    }
    return target;
  }

  async function inspectUrl(rawUrl: string): Promise<ExtractedMetadata> {
    const validUrl = cleanUrl(rawUrl);
    const domain = extractDomain(validUrl);
    const faviconUrl = getHighResFavicon(domain);

    // Initial fallback values derived purely client-side
    const initialMeta: ExtractedMetadata = {
      url: validUrl,
      domain,
      title: domain.charAt(0).toUpperCase() + domain.slice(1),
      description: '',
      favicon_url: faviconUrl,
      cover_image_url: null
    };

    if (!navigator.onLine) {
      return initialMeta;
    }

    try {
      // Optional: Call local micro-service or Supabase Edge function if available
      const response = await fetch(`https://api.microlink.io?url=${encodeURIComponent(validUrl)}`, {
        signal: AbortSignal.timeout(4000)
      });
      if (response.ok) {
        const json = await response.json();
        if (json.status === 'success' && json.data) {
          return {
            url: validUrl,
            domain,
            title: json.data.title || initialMeta.title,
            description: json.data.description || '',
            favicon_url: json.data.logo?.url || faviconUrl,
            cover_image_url: json.data.image?.url || null
          };
        }
      }
    } catch {
      // Graceful degradation to purely client-derived metadata
    }

    return initialMeta;
  }

  return {
    cleanUrl,
    extractDomain,
    getHighResFavicon,
    inspectUrl
  };
}
```

---

## 4. Complete Phase-by-Phase Implementation Queue

```
================================================================================
PHASE 1: Core Foundation, Persistence & Client Infrastructure
================================================================================
  [P1.01] Initialize TypeScript interfaces and contract types in `types/bookmark.ts`.
  [P1.02] Configure Supabase client in `composables/useSupabaseSync.ts` with docker/local environment vars.
  [P1.03] Create IndexedDB schema using Dexie.js in `composables/useDexieStore.ts` with indexes.
  [P1.04] Implement URL validation, domain extraction, and favicon resolver in `useMetadataScraper.ts`.
  [P1.05] Implement search query tokenizer and multi-operator parser in `useSearchEngine.ts`.
  [P1.06] Setup Pinia root and create `stores/useSyncStore.ts` tracking online and outbox stats.

================================================================================
PHASE 2: Design Foundation & Atomic UI Primitives (Raindrop Aesthetic)
================================================================================
  [P2.01] Setup Tailwind CSS by installing the latest versions of "tailwindcss" and "@tailwindcss/vite", import tailwind via `@import "tailwindcss";` in `src/assets/styles/main.css`, bind plugin in `vite.config.ts`, ban legacy `tailwind.config.js`, and set `<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">` in `index.html` for safe area support.
  [P2.02] Build `UiButton.vue`: Mobile touch-target (44px), loading spinner, zinc variant styles.
  [P2.03] Build `UiInput.vue`: Clean minimal input with prefix/suffix slot, clear button, and focus ring.
  [P2.04] Build `UiBadge.vue`: Raindrop-style pill badges with dynamic background and border color tokens.
  [P2.05] Build `UiModal.vue`: Full mobile-sheet transition (<768px) and centered desktop modal with accessible backdrop.
  [P2.06] Build `UiDropdown.vue`: Click/touch popover menu for contextual item actions.
  [P2.07] Build `UiSkeleton.vue`: Layout shimmer boxes for bookmark card and list load states.
  [P2.08] Build `UiToast.vue`: Toast container with sliding enter/exit for offline & error states.

================================================================================
PHASE 3: Compound Molecules & Feature Components
================================================================================
  [P3.01] Build `SearchTokenBar.vue`: Interactive input parsing `#tags` into dismissible chips.
  [P3.02] Build `ViewSwitcher.vue`: Three-way toggle button group (Grid, Compact List, Headline).
  [P3.03] Build `FaviconImage.vue`: Fallback avatar showing first letter on image network failure.
  [P3.04] Build `TagSelector.vue`: Tag search autocomplete, color assignment, and create-on-enter.
  [P3.05] Build `NetworkSyncPill.vue`: Visual badge displaying Syncing/Saved/Offline status.
  [P3.06] Build `BookmarkGridCard.vue`: Raindrop card featuring cover preview, tags, domain, and touch actions.
  [P3.07] Build `BookmarkListRow.vue`: High-density single-line view with domain, title, tag pills, and menu.
  [P3.08] Build `BookmarkHeadline.vue`: Editorial text-focused view emphasizing titles and user notes.
  [P3.09] Build `BulkActionBar.vue`: Floating bottom action bar on mobile/desktop for bulk actions.

================================================================================
PHASE 4: Domain Logic, Reactive State & Sync Engine
================================================================================
  [P4.01] Build `stores/useTagStore.ts`: Local tag retrieval, tag creation, and tag filtering logic.
  [P4.02] Build `stores/useBookmarkStore.ts`: Dexie CRUD methods with reactive state and selection set.
  [P4.03] Wire bidirectional sync queue execution in `useSupabaseSync.ts` with exponential retry backoff.
  [P4.04] Build `BookmarkDrawer.vue`: Sliding sidebar drawer for editing titles, notes, collections, and tags.
  [P4.05] Build `UrlAddModal.vue`: Quick addition modal triggering automatic metadata extraction.
  [P4.06] Implement batch selection engine (Select All, Invert, Batch Tag, Batch Move, Batch Trash).

================================================================================
PHASE 5: Complete Shell Assembly & Mobile-First Responsive Validation
================================================================================
  [P5.01] Assemble `SidebarCollections.vue`: System folders (All, Starred, Trash) and user folders.
  [P5.02] Build responsive `DashboardView.vue` with mobile slide-out navigation and bottom navigation bar.
  [P5.03] Validate mobile viewport 360px (Galaxy S8/A-series layout bounds, touch targets >=44px).
  [P5.04] Validate mobile viewport 390px & 430px (iPhone standard and Pro Max safe areas).
  [P5.05] Validate tablet viewport 768px (Collapsible sidebar, 2-column card grid).
  [P5.06] Validate desktop viewport 1024px+ (Fixed 240px sidebar, 3-column / 4-column dynamic grid).
  [P5.07] Implement empty states: No bookmarks, no search results, offline storage full alert.
```

---

## 5. Concrete Component & Store Implementations

### 5.1 Pinia Bookmark Store (`stores/useBookmarkStore.ts`)

```typescript
import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import { db } from '@/composables/useDexieStore';
import { useSupabaseSync } from '@/composables/useSupabaseSync';
import { parseSearchQuery, filterBookmarks } from '@/composables/useSearchEngine';
import type {
  BookmarkWithDetails,
  LocalBookmark,
  ViewMode,
  SortOption
} from '@/types/bookmark';

export const useBookmarkStore = defineStore('bookmarks', () => {
  const sync = useSupabaseSync();

  const bookmarks = ref<BookmarkWithDetails[]>([]);
  const selectedIds = ref<Set<string>>(new Set());
  const activeViewMode = ref<ViewMode>('grid');
  const activeSort = ref<SortOption>('created_desc');
  const searchQuery = ref<string>('');
  const activeCollectionId = ref<string | null>(null);
  const isLoading = ref<boolean>(false);
  const inspectingBookmarkId = ref<string | null>(null);

  // Load all bookmarks and join tags + collection locally from Dexie
  async function loadBookmarks(): Promise<void> {
    isLoading.value = true;
    try {
      const rawBookmarks = await db.bookmarks.toArray();
      const rawTags = await db.tags.toArray();
      const rawPivots = await db.bookmark_tags.toArray();
      const rawCollections = await db.collections.toArray();

      const tagMap = new Map(rawTags.map((t) => [t.id, t]));
      const collectionMap = new Map(rawCollections.map((c) => [c.id, c]));

      const enriched: BookmarkWithDetails[] = rawBookmarks.map((bm) => {
        const associatedTagIds = rawPivots
          .filter((p) => p.bookmark_id === bm.id)
          .map((p) => p.tag_id);

        const assignedTags = associatedTagIds
          .map((tId) => tagMap.get(tId))
          .filter((t): t is LocalTag => t !== undefined);

        return {
          ...bm,
          tags: assignedTags,
          collection: bm.collection_id ? collectionMap.get(bm.collection_id) || null : null
        };
      });

      bookmarks.value = enriched;
    } finally {
      isLoading.value = false;
    }
  }

  // Filtered & Sorted Bookmark List
  const filteredBookmarks = computed(() => {
    const parsed = parseSearchQuery(searchQuery.value);
    if (activeCollectionId.value) {
      parsed.collectionId = activeCollectionId.value;
    }

    const filtered = filterBookmarks(bookmarks.value, parsed);

    return filtered.sort((a, b) => {
      if (activeSort.value === 'created_desc') {
        return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      }
      if (activeSort.value === 'created_asc') {
        return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
      }
      if (activeSort.value === 'title_asc') {
        return a.title.localeCompare(b.title);
      }
      if (activeSort.value === 'domain_asc') {
        return a.domain.localeCompare(b.domain);
      }
      return 0;
    });
  });

  const inspectingBookmark = computed(() => {
    if (!inspectingBookmarkId.value) return null;
    return bookmarks.value.find((b) => b.id === inspectingBookmarkId.value) || null;
  });

  // Action: Add new bookmark
  async function addBookmark(input: {
    url: string;
    title: string;
    description: string;
    domain: string;
    favicon_url: string | null;
    cover_image_url: string | null;
    collection_id: string | null;
    tag_ids: string[];
  }): Promise<string> {
    const { data: authData } = await supabase.auth.getUser();
    const currentUserId = authData.user?.id || 'offline-anonymous-user';
    const newId = crypto.randomUUID();
    const now = new Date().toISOString();

    const localBm: LocalBookmark = {
      id: newId,
      user_id: currentUserId,
      collection_id: input.collection_id,
      url: input.url,
      title: input.title,
      description: input.description,
      note: '',
      cover_image_url: input.cover_image_url,
      favicon_url: input.favicon_url,
      domain: input.domain,
      is_favorite: false,
      is_archived: false,
      is_trash: false,
      created_at: now,
      updated_at: now,
      sync_status: 'pending_insert',
      last_synced_at: null
    };

    await db.bookmarks.add(localBm);
    await sync.stageMutation('bookmarks', newId, 'INSERT', localBm);

    for (const tagId of input.tag_ids) {
      const pivot = {
        bookmark_id: newId,
        tag_id: tagId,
        user_id: currentUserId,
        created_at: now,
        sync_status: 'pending_insert' as const,
        last_synced_at: null
      };
      await db.bookmark_tags.add(pivot);
      await sync.stageMutation('bookmark_tags', `${newId}:${tagId}`, 'INSERT', pivot);
    }

    await loadBookmarks();
    return newId;
  }

  // Action: Toggle Favorite
  async function toggleFavorite(id: string): Promise<void> {
    const target = bookmarks.value.find((b) => b.id === id);
    if (!target) return;

    const updatedFavorite = !target.is_favorite;
    const now = new Date().toISOString();

    await db.bookmarks.update(id, {
      is_favorite: updatedFavorite,
      updated_at: now,
      sync_status: 'pending_update'
    });

    await sync.stageMutation('bookmarks', id, 'UPDATE', {
      is_favorite: updatedFavorite,
      updated_at: now
    });

    target.is_favorite = updatedFavorite;
    target.updated_at = now;
  }

  // Action: Move to Trash / Restore and Clean Local Cascades
  async function setTrashState(id: string, inTrash: boolean): Promise<void> {
    const target = bookmarks.value.find((b) => b.id === id);
    if (!target) return;

    const now = new Date().toISOString();
    await db.bookmarks.update(id, {
      is_trash: inTrash,
      updated_at: now,
      sync_status: 'pending_update'
    });

    await sync.stageMutation('bookmarks', id, 'UPDATE', {
      is_trash: inTrash,
      updated_at: now
    });

    if (inTrash) {
      // Local Dexie cascade deletion of associated tag pivots
      await db.bookmark_tags.where('bookmark_id').equals(id).delete();
    }

    target.is_trash = inTrash;
    target.updated_at = now;
    await loadBookmarks();
  }

  // Action: Update Metadata
  async function updateBookmark(
    id: string,
    updates: Partial<Pick<LocalBookmark, 'title' | 'description' | 'note' | 'collection_id'>>
  ): Promise<void> {
    const now = new Date().toISOString();
    const payload = { ...updates, updated_at: now };

    await db.bookmarks.update(id, {
      ...payload,
      sync_status: 'pending_update'
    });

    await sync.stageMutation('bookmarks', id, 'UPDATE', payload);
    await loadBookmarks();
  }

  // Action: Bulk Operations
  function toggleSelection(id: string): void {
    if (selectedIds.value.has(id)) {
      selectedIds.value.delete(id);
    } else {
      selectedIds.value.add(id);
    }
  }

  function selectAll(): void {
    filteredBookmarks.value.forEach((b) => selectedIds.value.add(b.id));
  }

  function clearSelection(): void {
    selectedIds.value.clear();
  }

  async function bulkMoveToTrash(): Promise<void> {
    for (const id of selectedIds.value) {
      await setTrashState(id, true);
    }
    clearSelection();
  }

  return {
    bookmarks,
    selectedIds,
    activeViewMode,
    activeSort,
    searchQuery,
    activeCollectionId,
    isLoading,
    inspectingBookmarkId,
    inspectingBookmark,
    filteredBookmarks,
    loadBookmarks,
    addBookmark,
    toggleFavorite,
    setTrashState,
    updateBookmark,
    toggleSelection,
    selectAll,
    clearSelection,
    bulkMoveToTrash
  };
});
```

---

### 5.2 Atomic UI Component: Badge (`components/ui/UiBadge.vue`)

```vue
<script setup lang="ts">
interface Props {
  variant?: 'default' | 'neutral' | 'accent' | 'outline';
  dotColor?: string;
  removable?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  variant: 'default',
  dotColor: undefined,
  removable: false
});

const emit = defineEmits<{
  (e: 'remove'): void;
}>();
</script>

<template>
  <span
    class="inline-flex items-center gap-1.5 px-2 py-0.5 text-xs font-medium rounded-md transition-colors select-none"
    :class="{
      'bg-zinc-100 text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200 border border-zinc-200 dark:border-zinc-700':
        props.variant === 'default',
      'bg-zinc-200/60 text-zinc-600 dark:bg-zinc-800/60 dark:text-zinc-400':
        props.variant === 'neutral',
      'border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300':
        props.variant === 'outline'
    }"
  >
    <span
      v-if="props.dotColor"
      class="w-1.5 h-1.5 rounded-full shrink-0"
      :style="{ backgroundColor: props.dotColor }"
      aria-hidden="true"
    />
    <slot />
    <button
      v-if="props.removable"
      type="button"
      class="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 p-0.5 rounded focus:outline-none"
      aria-label="Remove item"
      @click.stop="emit('remove')"
    >
      <svg class="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
      </svg>
    </button>
  </span>
</template>
```

---

### 5.3 Compound Component: Bookmark Grid Card (`components/features/bookmarks/BookmarkGridCard.vue`)

Raindrop.io visual design with zero reliance on hover-only actions. Touch devices receive permanent or tap-accessible triggers.

```vue
<script setup lang="ts">
import { computed } from 'vue';
import type { BookmarkWithDetails } from '@/types/bookmark';
import UiBadge from '@/components/ui/UiBadge.vue';
import { Star, MoreVertical, ExternalLink } from 'lucide-vue-next';

interface Props {
  bookmark: BookmarkWithDetails;
  isSelected: boolean;
}

const props = defineProps<Props>();

const emit = defineEmits<{
  (e: 'select', id: string): void;
  (e: 'toggle-favorite', id: string): void;
  (e: 'inspect', id: string): void;
  (e: 'tag-click', tagName: string): void;
}>();

const formattedDate = computed(() => {
  const d = new Date(props.bookmark.created_at);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
});

function handleImgError(event: Event): void {
  const target = event.target as HTMLElement | null;
  if (target) {
    target.style.display = 'none';
  }
}
</script>

<template>
  <article
    class="group relative flex flex-col bg-white dark:bg-zinc-900 border rounded-xl overflow-hidden shadow-xs transition-all duration-200"
    :class="[
      isSelected
        ? 'border-blue-500 ring-2 ring-blue-500/20 bg-blue-50/10'
        : 'border-zinc-200 dark:border-zinc-800 hover:border-zinc-300 dark:hover:border-zinc-700'
    ]"
    @click="emit('inspect', props.bookmark.id)"
  >
    <!-- Preview Image or Aspect Ratio Fallback -->
    <div class="relative w-full aspect-16/9 bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
      <img
        v-if="props.bookmark.cover_image_url"
        :src="props.bookmark.cover_image_url"
        :alt="props.bookmark.title"
        loading="lazy"
        class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-102"
        @error="handleImgError"
      />
      <div
        v-else
        class="w-full h-full flex items-center justify-center text-zinc-300 dark:text-zinc-600 font-medium text-xs tracking-wider uppercase select-none"
      >
        {{ props.bookmark.domain }}
      </div>

      <!-- Bulk Checkbox (Mandatory 44x44 Touch Target) -->
      <div
        class="absolute top-1 left-1 z-10 flex items-center justify-center"
        @click.stop
      >
        <button
          type="button"
          class="min-w-11 min-h-11 rounded-lg flex items-center justify-center transition-opacity"
          :class="[
            isSelected
              ? 'opacity-100 text-blue-600'
              : 'opacity-90 md:opacity-0 md:group-hover:opacity-100 text-zinc-700 dark:text-zinc-200'
          ]"
          :aria-label="isSelected ? 'Deselect bookmark' : 'Select bookmark'"
          @click="emit('select', props.bookmark.id)"
        >
          <span
            class="w-8 h-8 rounded-lg flex items-center justify-center"
            :class="[
              isSelected
                ? 'bg-blue-600 text-white'
                : 'bg-white/90 dark:bg-zinc-900/90 border border-zinc-200 dark:border-zinc-700'
            ]"
          >
            <svg
              class="w-4 h-4"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                v-if="isSelected"
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="2.5"
                d="M5 13l4 4L19 7"
              />
              <rect
                v-else
                x="4"
                y="4"
                width="16"
                height="16"
                rx="3"
                stroke-width="2"
              />
            </svg>
          </span>
        </button>
      </div>

      <!-- Favorite Action (Mandatory 44x44 Touch Target) -->
      <button
        type="button"
        class="absolute top-1 right-1 z-10 min-w-11 min-h-11 rounded-lg flex items-center justify-center transition-colors"
        :aria-label="props.bookmark.is_favorite ? 'Remove from favorites' : 'Mark as favorite'"
        @click.stop="emit('toggle-favorite', props.bookmark.id)"
      >
        <span
          class="w-8 h-8 rounded-lg flex items-center justify-center backdrop-blur-xs"
          :class="[
            props.bookmark.is_favorite
              ? 'bg-amber-500/90 text-white'
              : 'bg-white/80 dark:bg-zinc-900/80 text-zinc-500 hover:text-amber-500'
          ]"
        >
          <Star class="w-4 h-4" :class="{ 'fill-current': props.bookmark.is_favorite }" />
        </span>
      </button>
    </div>

    <!-- Content Block -->
    <div class="flex flex-col flex-1 p-3.5">
      <!-- Domain & Favicon Header -->
      <div class="flex items-center justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400 mb-1.5">
        <div class="flex items-center gap-1.5 min-w-0">
          <img
            v-if="props.bookmark.favicon_url"
            :src="props.bookmark.favicon_url"
            :alt="props.bookmark.domain"
            class="w-3.5 h-3.5 rounded-xs shrink-0"
            loading="lazy"
            @error="handleImgError"
          />
          <span class="truncate font-medium text-zinc-600 dark:text-zinc-300">
            {{ props.bookmark.domain }}
          </span>
        </div>
        <span class="shrink-0 text-[11px] text-zinc-400">{{ formattedDate }}</span>
      </div>

      <!-- Title -->
      <h3
        class="text-sm font-semibold text-zinc-900 dark:text-zinc-100 line-clamp-2 leading-snug mb-1"
        :title="props.bookmark.title"
      >
        {{ props.bookmark.title }}
      </h3>

      <!-- Description or Note snippet -->
      <p
        v-if="props.bookmark.description || props.bookmark.note"
        class="text-xs text-zinc-500 dark:text-zinc-400 line-clamp-2 mb-3 leading-relaxed"
      >
        {{ props.bookmark.note || props.bookmark.description }}
      </p>

      <!-- Tags Section -->
      <div class="mt-auto pt-2 flex flex-wrap items-center gap-1.5">
        <UiBadge
          v-for="tag in props.bookmark.tags"
          :key="tag.id"
          variant="default"
          :dot-color="tag.color"
          class="cursor-pointer text-[11px]"
          @click.stop="emit('tag-click', tag.name)"
        >
          #{{ tag.name }}
        </UiBadge>
      </div>
    </div>

    <!-- Bottom Action Ribbon (Enforced 44px Minimum Touch Targets) -->
    <div
      class="border-t border-zinc-100 dark:border-zinc-800/80 px-2 py-0.5 flex items-center justify-between bg-zinc-50/50 dark:bg-zinc-900/50"
    >
      <a
        :href="props.bookmark.url"
        target="_blank"
        rel="noopener noreferrer"
        class="min-h-11 min-w-11 inline-flex items-center justify-center gap-1 text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200 transition-colors px-2 rounded-lg"
        @click.stop
      >
        <ExternalLink class="w-3.5 h-3.5" />
        <span class="text-[11px]">Visit</span>
      </a>

      <button
        type="button"
        class="min-h-11 min-w-11 inline-flex items-center justify-center rounded-lg text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
        aria-label="Inspect bookmark"
        @click.stop="emit('inspect', props.bookmark.id)"
      >
        <MoreVertical class="w-4 h-4" />
      </button>
    </div>
  </article>
</template>
```

---

### 5.4 Tokenized Search Component (`components/compound/SearchTokenBar.vue`)

Parses tags (`#tag`), special flags (`is:favorite`), and keywords into interactive chips, identical to Raindrop's top search experience.

```vue
<script setup lang="ts">
import { ref, computed } from 'vue';
import { Search, X } from 'lucide-vue-next';
import UiBadge from '@/components/ui/UiBadge.vue';

interface Props {
  modelValue: string;
}

const props = defineProps<Props>();
const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void;
}>();

const inputRef = ref<HTMLInputElement | null>(null);
const currentInputText = ref<string>('');

// Token representation
const parsedTokens = computed(() => {
  const parts = props.modelValue.split(/\s+/).filter(Boolean);
  return parts.map((part) => {
    return {
      raw: part,
      isTag: part.startsWith('#'),
      isSite: part.toLowerCase().startsWith('site:'),
      isFilter: part.toLowerCase().startsWith('is:')
    };
  });
});

function removeToken(indexToRemove: number): void {
  const parts = props.modelValue.split(/\s+/).filter(Boolean);
  parts.splice(indexToRemove, 1);
  emit('update:modelValue', parts.join(' '));
}

function handleKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Backspace' && currentInputText.value === '' && parsedTokens.value.length > 0) {
    removeToken(parsedTokens.value.length - 1);
  } else if (event.key === 'Enter') {
    event.preventDefault();
    if (currentInputText.value.trim()) {
      const updated = `${props.modelValue} ${currentInputText.value.trim()}`.trim();
      emit('update:modelValue', updated);
      currentInputText.value = '';
    }
  }
}

function clearAll(): void {
  currentInputText.value = '';
  emit('update:modelValue', '');
  inputRef.value?.focus();
}
</script>

<template>
  <div
    class="flex items-center flex-wrap gap-1.5 w-full bg-zinc-100 dark:bg-zinc-800/80 border border-zinc-200 dark:border-zinc-700/80 rounded-xl px-3 py-1.5 focus-within:border-zinc-400 dark:focus-within:border-zinc-500 focus-within:ring-2 focus-within:ring-zinc-400/20 transition-all"
    @click="inputRef?.focus()"
  >
    <Search class="w-4 h-4 text-zinc-400 shrink-0 select-none" />

    <!-- Token Chips -->
    <template v-for="(token, idx) in parsedTokens" :key="idx">
      <UiBadge
        v-if="token.isTag || token.isSite || token.isFilter"
        variant="default"
        :removable="true"
        class="text-xs shrink-0 py-0.5"
        @remove="removeToken(idx)"
      >
        {{ token.raw }}
      </UiBadge>
    </template>

    <!-- Native Text Input for Free-Form Words -->
    <input
      ref="inputRef"
      v-model="currentInputText"
      type="text"
      placeholder="Search bookmarks, #tags, site:domain, or is:favorite..."
      class="flex-1 min-w-[140px] bg-transparent text-sm text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 focus:outline-none"
      @keydown="handleKeyDown"
      @blur="() => {
        if (currentInputText.trim()) {
          emit('update:modelValue', `${props.modelValue} ${currentInputText.trim()}`.trim());
          currentInputText = '';
        }
      }"
    />

    <!-- Clear Query Button -->
    <button
      v-if="props.modelValue || currentInputText"
      type="button"
      class="text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200 p-1"
      aria-label="Clear search"
      @click.stop="clearAll"
    >
      <X class="w-4 h-4" />
    </button>
  </div>
</template>
```

---

### 5.5 Slide-Out Detail & Inspection Drawer (`components/features/bookmarks/BookmarkDrawer.vue`)

Full inspection side sheet providing inline title, note, tags, and destination edits with zero modal clutter.

```vue
<script setup lang="ts">
import { ref, watch } from 'vue';
import type { BookmarkWithDetails } from '@/types/bookmark';
import { useBookmarkStore } from '@/stores/useBookmarkStore';
import { X, Trash2, ExternalLink, Bookmark as BookmarkIcon } from 'lucide-vue-next';

interface Props {
  bookmark: BookmarkWithDetails | null;
  isOpen: boolean;
}

const props = defineProps<Props>();
const emit = defineEmits<{
  (e: 'close'): void;
}>();

const store = useBookmarkStore();

const editTitle = ref<string>('');
const editDescription = ref<string>('');
const editNote = ref<string>('');

watch(
  () => props.bookmark,
  (bm) => {
    if (bm) {
      editTitle.value = bm.title;
      editDescription.value = bm.description;
      editNote.value = bm.note;
    }
  },
  { immediate: true }
);

async function handleSave(): Promise<void> {
  if (!props.bookmark) return;
  await store.updateBookmark(props.bookmark.id, {
    title: editTitle.value.trim() || props.bookmark.domain,
    description: editDescription.value.trim(),
    note: editNote.value.trim()
  });
  emit('close');
}

async function handleDelete(): Promise<void> {
  if (!props.bookmark) return;
  await store.setTrashState(props.bookmark.id, true);
  emit('close');
}
</script>

<template>
  <div>
    <!-- Backdrop for mobile/tablet -->
    <div
      v-if="props.isOpen"
      class="fixed inset-0 bg-black/40 z-40 transition-opacity"
      aria-hidden="true"
      @click="emit('close')"
    />

    <!-- Slide-in Drawer -->
    <aside
      class="fixed top-0 right-0 h-full w-full sm:w-[420px] bg-white dark:bg-zinc-900 border-l border-zinc-200 dark:border-zinc-800 z-50 flex flex-col shadow-2xl transition-transform duration-300 ease-in-out"
      :class="props.isOpen ? 'translate-x-0' : 'translate-x-full'"
      role="dialog"
      aria-modal="true"
      aria-label="Bookmark details"
    >
      <!-- Header -->
      <header class="flex items-center justify-between px-4 py-3.5 border-b border-zinc-200 dark:border-zinc-800">
        <div class="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          <BookmarkIcon class="w-4 h-4 text-zinc-500" />
          <span>Bookmark Info</span>
        </div>
        <button
          type="button"
          class="p-1 rounded-md text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
          aria-label="Close drawer"
          @click="emit('close')"
        >
          <X class="w-5 h-5" />
        </button>
      </header>

      <!-- Drawer Scrollable Body -->
      <div v-if="props.bookmark" class="flex-1 overflow-y-auto p-4 space-y-4">
        <!-- Cover Preview -->
        <div
          v-if="props.bookmark.cover_image_url"
          class="w-full aspect-16/9 rounded-lg overflow-hidden bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700"
        >
          <img
            :src="props.bookmark.cover_image_url"
            :alt="props.bookmark.title"
            class="w-full h-full object-cover"
          />
        </div>

        <!-- URL Info -->
        <div>
          <label class="block text-xs font-medium text-zinc-500 uppercase tracking-wider mb-1">Target Link</label>
          <a
            :href="props.bookmark.url"
            target="_blank"
            rel="noopener noreferrer"
            class="flex items-center justify-between text-xs text-blue-600 dark:text-blue-400 hover:underline break-all bg-zinc-50 dark:bg-zinc-800/50 p-2.5 rounded-lg border border-zinc-200 dark:border-zinc-700/60"
          >
            <span>{{ props.bookmark.url }}</span>
            <ExternalLink class="w-3.5 h-3.5 shrink-0 ml-1.5" />
          </a>
        </div>

        <!-- Title Input -->
        <div>
          <label for="drawer-title" class="block text-xs font-medium text-zinc-500 uppercase tracking-wider mb-1">Title</label>
          <input
            id="drawer-title"
            v-model="editTitle"
            type="text"
            class="w-full text-sm bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 rounded-lg px-3 py-2 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-zinc-400"
          />
        </div>

        <!-- Description Textarea -->
        <div>
          <label for="drawer-desc" class="block text-xs font-medium text-zinc-500 uppercase tracking-wider mb-1">Description</label>
          <textarea
            id="drawer-desc"
            v-model="editDescription"
            rows="3"
            class="w-full text-sm bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 rounded-lg px-3 py-2 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-zinc-400"
          />
        </div>

        <!-- Note Textarea -->
        <div>
          <label for="drawer-note" class="block text-xs font-medium text-zinc-500 uppercase tracking-wider mb-1">Personal Note</label>
          <textarea
            id="drawer-note"
            v-model="editNote"
            rows="3"
            placeholder="Add personal memo, markdown thoughts or excerpts..."
            class="w-full text-sm bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 rounded-lg px-3 py-2 text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 focus:outline-none focus:ring-2 focus:ring-zinc-400"
          />
        </div>

        <!-- Tags List -->
        <div>
          <label class="block text-xs font-medium text-zinc-500 uppercase tracking-wider mb-1.5">Assigned Tags</label>
          <div class="flex flex-wrap gap-1.5">
            <span
              v-for="tag in props.bookmark.tags"
              :key="tag.id"
              class="px-2 py-0.5 rounded text-xs bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-700"
            >
              #{{ tag.name }}
            </span>
            <span v-if="props.bookmark.tags.length === 0" class="text-xs text-zinc-400 italic">No tags attached.</span>
          </div>
        </div>
      </div>

      <!-- Footer Buttons (Responsive Stack & Safe Area Inset) -->
      <footer
        class="p-4 border-t border-zinc-200 dark:border-zinc-800 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5"
        style="padding-bottom: max(1rem, env(safe-area-inset-bottom, 1rem));"
      >
        <button
          type="button"
          class="min-h-11 flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 rounded-lg transition-colors"
          @click="handleDelete"
        >
          <Trash2 class="w-4 h-4" />
          <span>Delete Bookmark</span>
        </button>

        <div class="flex items-center gap-2">
          <button
            type="button"
            class="min-h-11 flex-1 sm:flex-initial px-4 py-2 text-xs font-medium text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 rounded-lg"
            @click="emit('close')"
          >
            Cancel
          </button>
          <button
            type="button"
            class="min-h-11 flex-1 sm:flex-initial px-5 py-2 text-xs font-semibold bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 rounded-lg hover:bg-zinc-800 transition-colors"
            @click="handleSave"
          >
            Save Changes
          </button>
        </div>
      </footer>
    </aside>
  </div>
</template>
```

---

### 5.6 Responsive Shell Assembly (`views/DashboardView.vue`)

Integrates the Raindrop layout: Desktop sidebar, top search & controls bar, responsive card grid/list toggling, bulk action strip, and metadata edit drawer.

```vue
<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { useBookmarkStore } from '@/stores/useBookmarkStore';
import { useSupabaseSync } from '@/composables/useSupabaseSync';
import BookmarkGridCard from '@/components/features/bookmarks/BookmarkGridCard.vue';
import SearchTokenBar from '@/components/compound/SearchTokenBar.vue';
import BookmarkDrawer from '@/components/features/bookmarks/BookmarkDrawer.vue';
import {
  Folder,
  Star,
  Trash,
  Plus,
  RefreshCw,
  LayoutGrid,
  List as ListIcon,
  WifiOff,
  CloudCheck
} from 'lucide-vue-next';

const store = useBookmarkStore();
const sync = useSupabaseSync();

const isAddModalOpen = ref<boolean>(false);
const newBookmarkUrl = ref<string>('');
const isSubmitting = ref<boolean>(false);
const isMobileSidebarOpen = ref<boolean>(false);

onMounted(async () => {
  await store.loadBookmarks();
  if (navigator.onLine) {
    await sync.pullRemoteChanges();
    await store.loadBookmarks();
  }
});

async function handleQuickAdd(): Promise<void> {
  if (!newBookmarkUrl.value.trim() || isSubmitting.value) return;

  isSubmitting.value = true;
  try {
    let url = newBookmarkUrl.value.trim();
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
    const domain = new URL(url).hostname.replace(/^www\./, '');

    await store.addBookmark({
      url,
      title: domain.charAt(0).toUpperCase() + domain.slice(1),
      description: '',
      domain,
      favicon_url: `https://www.google.com/s2/favicons?domain=${domain}&sz=128`,
      cover_image_url: null,
      collection_id: store.activeCollectionId,
      tag_ids: []
    });

    newBookmarkUrl.value = '';
    isAddModalOpen.value = false;
  } catch {
    // Handle invalid URL or storage error
  } finally {
    isSubmitting.value = false;
  }
}
</script>

<template>
  <div class="flex h-screen w-screen overflow-hidden bg-zinc-50 dark:bg-zinc-950 font-sans antialiased text-zinc-900 dark:text-zinc-100">
    <!-- Desktop Fixed Sidebar -->
    <aside class="hidden md:flex flex-col w-60 border-r border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/50 shrink-0">
      <!-- App Brand & Network Status -->
      <div class="flex items-center justify-between px-4 py-4 border-b border-zinc-100 dark:border-zinc-800">
        <div class="flex items-center gap-2">
          <div class="w-6 h-6 rounded-md bg-blue-600 flex items-center justify-center text-white font-bold text-xs">
            R
          </div>
          <span class="font-semibold text-sm tracking-tight">Raindrop Sync</span>
        </div>
        <div>
          <span
            v-if="!sync.isOnline.value"
            class="flex items-center gap-1 text-[11px] font-medium text-amber-600 bg-amber-50 dark:bg-amber-950/40 px-2 py-0.5 rounded"
          >
            <WifiOff class="w-3 h-3" /> Offline
          </span>
          <span
            v-else-if="sync.isSyncing.value"
            class="flex items-center gap-1 text-[11px] font-medium text-blue-600 bg-blue-50 dark:bg-blue-950/40 px-2 py-0.5 rounded"
          >
            <RefreshCw class="w-3 h-3 animate-spin" /> Syncing
          </span>
          <span
            v-else
            class="flex items-center gap-1 text-[11px] font-medium text-emerald-600 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 rounded"
          >
            <CloudCheck class="w-3 h-3" /> Ready
          </span>
        </div>
      </div>

      <!-- Navigation Tree -->
      <nav class="flex-1 overflow-y-auto px-2 py-3 space-y-1">
        <button
          type="button"
          class="w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-lg transition-colors"
          :class="[
            store.searchQuery === '' && !store.activeCollectionId
              ? 'bg-zinc-100 dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100'
              : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-50 dark:hover:bg-zinc-800/50'
          ]"
          @click="store.searchQuery = ''; store.activeCollectionId = null;"
        >
          <Folder class="w-4 h-4 text-zinc-500" />
          <span>All Bookmarks</span>
          <span class="ml-auto text-[11px] text-zinc-400">{{ store.bookmarks.length }}</span>
        </button>

        <button
          type="button"
          class="w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-lg transition-colors"
          :class="[
            store.searchQuery.includes('is:favorite')
              ? 'bg-zinc-100 dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100'
              : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-50 dark:hover:bg-zinc-800/50'
          ]"
          @click="store.searchQuery = 'is:favorite'"
        >
          <Star class="w-4 h-4 text-amber-500" />
          <span>Favorites</span>
        </button>

        <button
          type="button"
          class="w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-lg transition-colors"
          :class="[
            store.searchQuery.includes('is:trash')
              ? 'bg-zinc-100 dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100'
              : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-50 dark:hover:bg-zinc-800/50'
          ]"
          @click="store.searchQuery = 'is:trash'"
        >
          <Trash class="w-4 h-4 text-zinc-400" />
          <span>Trash</span>
        </button>
      </nav>
    </aside>

    <!-- Main Viewport Area -->
    <main class="flex-1 flex flex-col min-w-0 overflow-hidden">
      <!-- Top Action Bar -->
      <header class="flex items-center gap-2 px-3 sm:px-6 py-3 border-b border-zinc-200 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-md shrink-0">
        <!-- Mobile Sidebar Toggle -->
        <button
          type="button"
          class="md:hidden p-2 rounded-lg text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
          aria-label="Open navigation menu"
          @click="isMobileSidebarOpen = true"
        >
          <Folder class="w-5 h-5" />
        </button>

        <!-- Search Bar with chips -->
        <div class="flex-1 max-w-2xl">
          <SearchTokenBar v-model="store.searchQuery" />
        </div>

        <!-- View Controls & Add Bookmark Trigger -->
        <div class="flex items-center gap-1.5 ml-auto">
          <div class="hidden sm:flex items-center border border-zinc-200 dark:border-zinc-700 rounded-lg p-0.5">
            <button
              type="button"
              class="p-1.5 rounded"
              :class="store.activeViewMode === 'grid' ? 'bg-zinc-200 dark:bg-zinc-700 text-zinc-900 dark:text-zinc-100' : 'text-zinc-400'"
              aria-label="Grid View"
              @click="store.activeViewMode = 'grid'"
            >
              <LayoutGrid class="w-4 h-4" />
            </button>
            <button
              type="button"
              class="p-1.5 rounded"
              :class="store.activeViewMode === 'list' ? 'bg-zinc-200 dark:bg-zinc-700 text-zinc-900 dark:text-zinc-100' : 'text-zinc-400'"
              aria-label="List View"
              @click="store.activeViewMode = 'list'"
            >
              <ListIcon class="w-4 h-4" />
            </button>
          </div>

          <button
            type="button"
            class="flex items-center gap-1.5 px-3 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-semibold transition-colors shrink-0 shadow-xs"
            @click="isAddModalOpen = true"
          >
            <Plus class="w-4 h-4" />
            <span class="hidden sm:inline">Add Bookmark</span>
          </button>
        </div>
      </header>

      <!-- Bookmark Stream Area -->
      <section class="flex-1 overflow-y-auto px-3 sm:px-6 py-4">
        <!-- Empty State -->
        <div
          v-if="store.filteredBookmarks.length === 0 && !store.isLoading"
          class="flex flex-col items-center justify-center h-64 text-center px-4"
        >
          <div class="w-12 h-12 rounded-full bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center text-zinc-400 mb-3">
            <Folder class="w-6 h-6" />
          </div>
          <h4 class="text-sm font-semibold text-zinc-800 dark:text-zinc-200">No Bookmarks Found</h4>
          <p class="text-xs text-zinc-500 max-w-sm mt-1">
            {{ store.searchQuery ? 'No bookmarks match your search filters.' : 'Add your first link using the Add Bookmark button above.' }}
          </p>
        </div>

        <!-- Grid Layout -->
        <div
          v-else
          class="grid gap-4"
          :class="[
            store.activeViewMode === 'grid'
              ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5'
              : 'grid-cols-1'
          ]"
        >
          <BookmarkGridCard
            v-for="bm in store.filteredBookmarks"
            :key="bm.id"
            :bookmark="bm"
            :is-selected="store.selectedIds.has(bm.id)"
            @select="store.toggleSelection"
            @toggle-favorite="store.toggleFavorite"
            @inspect="(id) => (store.inspectingBookmarkId = id)"
            @tag-click="(tag) => (store.searchQuery = `#${tag}`)"
          />
        </div>
      </section>

      <!-- Floating Bulk Action Bar with Safe Area Bottom Margin -->
      <div
        v-if="store.selectedIds.size > 0"
        class="fixed left-1/2 -translate-x-1/2 z-30 flex items-center gap-3 bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 px-4 py-2.5 rounded-full shadow-xl border border-zinc-700/50"
        style="bottom: max(1.5rem, calc(0.5rem + env(safe-area-inset-bottom, 0px)));"
      >
        <span class="text-xs font-semibold">{{ store.selectedIds.size }} Selected</span>
        <div class="h-4 w-px bg-zinc-700 dark:bg-zinc-300" />
        <button
          type="button"
          class="min-h-11 px-2 flex items-center text-xs text-red-400 hover:text-red-300 dark:text-red-600 font-medium"
          @click="store.bulkMoveToTrash"
        >
          Move to Trash
        </button>
        <button
          type="button"
          class="min-h-11 px-2 flex items-center text-xs text-zinc-400 hover:text-white dark:hover:text-zinc-900"
          @click="store.clearSelection"
        >
          Deselect
        </button>
      </div>
    </main>

    <!-- Slide-in Inspector Drawer -->
    <BookmarkDrawer
      :bookmark="store.inspectingBookmark"
      :is-open="store.inspectingBookmarkId !== null"
      @close="store.inspectingBookmarkId = null"
    />

    <!-- Quick Add Modal -->
    <div
      v-if="isAddModalOpen"
      class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
    >
      <div class="w-full max-w-md bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 shadow-2xl space-y-4">
        <h3 class="text-base font-semibold text-zinc-900 dark:text-zinc-100">Add New Bookmark</h3>
        <p class="text-xs text-zinc-500">Paste any web link. Domain metadata, favicon, and tags will be auto-generated.</p>
        <input
          v-model="newBookmarkUrl"
          type="url"
          placeholder="https://example.com/article"
          class="w-full text-sm bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 rounded-xl px-3.5 py-2.5 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
          @keydown.enter="handleQuickAdd"
        />
        <div class="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            class="px-4 py-2 text-xs font-medium text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
            @click="isAddModalOpen = false"
          >
            Cancel
          </button>
          <button
            type="button"
            :disabled="!newBookmarkUrl.trim() || isSubmitting"
            class="px-4 py-2 text-xs font-semibold bg-blue-600 text-white rounded-xl hover:bg-blue-700 disabled:opacity-50 transition-colors"
            @click="handleQuickAdd"
          >
            {{ isSubmitting ? 'Extracting...' : 'Save Bookmark' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
```

---

## 6. Mobile & Cross-Breakpoint Responsive Matrix

To guarantee strict compliance with Mobile-First rules, the viewport adaptations are configured as follows:

| Viewport Breakpoint | Columns / Layout Mode | Navigation Behavior | Touch Accommodations |
| :--- | :--- | :--- | :--- |
| **360px** (Galaxy S8/A-series) | 1 Column Grid / Compact List | Hidden sidebar. Bottom action sheet for drawer. Header search compacts to icon + expand. | Tap targets $\ge$ 44px $\times$ 44px. Checkbox always visible at 80% opacity. |
| **390px** (iPhone 12/13/14/15/16) | 1 Column Grid | Drawer covers 95% viewport width. Floating bulk bar centered above bottom safe area. | Dynamic island & notch safe margins (`env(safe-area-inset-bottom)`). |
| **430px** (iPhone Pro Max / Plus) | 1 Column Grid (High preview cards) | Drawer 100% width on phone mode with swipe-down dismiss handle. | Card action menu icons permanent, no hover trigger required. |
| **768px** (Tablet Portrait / iPad) | 2 Columns Grid | Collapsible left rail (icon-only mode or off-canvas drawer). | Multi-select via card tap checkbox or long-press. |
| **1024px+** (Desktop) | 3 to 5 Columns Responsive Grid | Fixed 240px Left Navigation Tree + Right 420px slide-out inspection drawer. | Keyboard shortcuts (`/` search, `Esc` dismiss, `Cmd+A` bulk select). |

---

## 7. Verification & Offline Testing Plan

1. **Supabase Local Docker Stack Initialization:**
   - Execute migrations and verify tables (`bookmarks`, `tags`, `collections`, `bookmark_tags`) and RLS policies.
   - Verify triggers automatically populate `updated_at`.
2. **Local-First Mutations in IndexedDB:**
   - Disconnect network in DevTools (`Network -> Offline`).
   - Add, edit, favorite, and delete bookmarks. Validate immediate UI reactivity from Dexie.js cache without spinners or UI freeze.
   - Inspect IndexedDB `sync_queue` to ensure mutation payloads are safely queued.
3. **Reconnection & Conflict Resolution:**
   - Re-enable network (`Network -> Online`).
   - Observe automatic queue flushing via `useSupabaseSync.processSyncQueue()`.
   - Validate Last-Write-Wins (LWW) conflict handling when updating identical bookmarks both locally and on Supabase.
4. **Search Syntax Testing:**
   - Verify `#tag` extracts exact tag matches.
   - Verify `site:github.com` filters domains.
   - Verify `is:favorite` and `is:trash` scope constraints.
   - Verify composite queries: `#vue site:github.com is:favorite docs`.