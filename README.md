# Linkbook — Link Bookmark & Tag Manager

An offline-first bookmark manager with collections, tags and two-way Supabase
synchronization. The interface follows a Raindrop.io-style minimal grid in neutral
zinc tones: compact spacing, three stream layouts, tag pills, a unified metadata
drawer and touch-first responsive controls.

**Stack:** Vue 3 (`<script setup lang="ts">`) · Pinia · Vite · Tailwind CSS v4 ·
Dexie (IndexedDB) · Supabase JS · Lucide icons · TypeScript (strict).

---

## Quick start

```bash
pnpm install
cp .env.example .env          # optional: only needed for synchronization
pnpm dev                      # http://localhost:5173
```

The app runs **without any configuration**: bookmarks live in IndexedDB and the
sync engine reports *Local only*. Providing Supabase credentials switches on the
outbox and delta sync.

| Script | Purpose |
| :--- | :--- |
| `pnpm dev` | Vite dev server |
| `pnpm build` | `vue-tsc` type check + production build |
| `pnpm preview` | Serve the production build |
| `pnpm verify` | build + all three verification suites (584 checks) |
| `pnpm verify:ui` | renders every component and asserts the a11y/responsive contract |
| `pnpm verify:stores` | drives the real stores against an in-memory IndexedDB |
| `pnpm verify:sync` | drives the outbox engine against a mocked Supabase client |

## Environment

| Variable | Required | Description |
| :--- | :--- | :--- |
| `VITE_SUPABASE_URL` | for sync | Self-hosted Docker default `http://localhost:54321`, or your cloud project URL |
| `VITE_SUPABASE_ANON_KEY` | for sync | Anonymous key; its absence disables all network traffic |
| `VITE_METADATA_ENDPOINT` | no | Microlink-compatible endpoint used when adding a link (default `https://api.microlink.io`) |

With credentials set, TypeScript no longer accepts a typo: the variables are
declared in `src/vite-env.d.ts`.

## Supabase setup

```bash
# Apply once against your database (Docker stack or cloud project).
psql "$DATABASE_URL" -f supabase/migrations/0001_init.sql
# Alternatively paste the same file into the Supabase SQL editor.
```

`supabase/migrations/0001_init.sql` creates five tables (`collections`,
`bookmarks`, `tags`, `bookmark_tags`, `tombstones`), the case-insensitive tag
index, the `updated_at` triggers, the collection cycle guard, the cross-tenant
reference guards on `bookmarks.collection_id` and `bookmark_tags`, the deletion
tombstone triggers, and the Row Level Security policies that restrict every row
to `auth.uid() = user_id`. The script is re-runnable.

The guards and the tombstone triggers are enforced by PostgreSQL, so the JS
suites can only assert that the SQL is present. To exercise their actual
behavior, run the SQL suite against a database with the migration applied:

```bash
psql "$DATABASE_URL" -f supabase/tests/tenant_isolation.sql
```

It covers cross-tenant reference rejection (including that a guessed id gives
the same error as a foreign one), tombstone recording for all four tables,
tombstone tenant isolation, and that deleting an `auth.users` row still
cascades. It runs in a transaction that is rolled back, so it is safe to re-run.

## Architecture

```
src/
├── types/            domain contracts (bookmark.ts) + UI contracts (ui.ts)
├── composables/
│   ├── useDexieStore.ts         IndexedDB schema, joins, quota estimation
│   ├── useSupabaseSync.ts       outbox engine, backoff, delta pull, auth handle
│   ├── useSearchEngine.ts       tokenizer + filters + sorting
│   ├── useMetadataScraper.ts    URL validation, metadata extraction, favicons
│   ├── useResponsiveLayout.ts   breakpoints, scroll lock
│   ├── useFocusTrap.ts          shared overlay focus management
│   ├── useToast.ts              notification queue
│   └── useBookmarkActions.ts    shared bookmark context menu
├── stores/           useBookmarkStore · useTagStore · useSyncStore
├── components/
│   ├── ui/           Button, Input, Badge, Modal, Dropdown, Skeleton, Toast
│   ├── compound/     SearchTokenBar, ViewSwitcher, TagSelector, FaviconImage,
│   │                 NetworkSyncPill, BulkActionBar
│   └── features/bookmarks/
│                     GridCard, ListRow, Headline, Drawer, UrlAddModal,
│                     SidebarCollections, SidebarTagCloud
└── views/            DashboardView (shell) · AuthView
```

### Offline-first data flow

1. **Write locally first.** A mutation is written to Dexie immediately, marked
   `pending_insert` / `pending_update` / `pending_delete`, and reflected in Pinia
   state — the UI never waits for the network.
2. **Queue it.** One record per mutation is appended to the `sync_queue` outbox
   (`bookmark_tags` uses the composite `bookmark_id:tag_id` key).
3. **Flush when online.** The engine drains the outbox in chronological order,
   serialized through a promise mutex, with payloads stripped of local-only
   columns (`sync_status`, `last_synced_at`).
4. **Back off, don't spin.** A failed delivery increments `attempts`, stores the
   reason and schedules `next_attempt_at` using exponential backoff with full
   jitter (2s → 5min cap). After 5 attempts the entry is parked; the status pill
   offers a manual retry that clears the ceiling.
5. **Pull deltas.** Rows changed since the stored watermark are merged locally
   with last-write-wins: a strictly newer or still-unsynced local row always wins.

### Search syntax

| Token | Effect |
| :--- | :--- |
| `#vue` | every listed tag must be attached (`#vue #docs` = AND) |
| `site:github.com` | host or partial-domain match |
| `is:favorite` / `is:archived` / `is:trash` | status scopes (trash and archive are hidden by default) |
| anything else | free text over title, description, note and URL |

Tokens render as dismissible chips; unknown operators degrade into text search
instead of silently matching everything.

### Responsive matrix

| Viewport | Layout | Navigation | Touch |
| :--- | :--- | :--- | :--- |
| 360px | 1 column | Off-canvas sheet + bottom bar | ≥44px targets, always-visible selection |
| 390 / 430px | 1 column | Off-canvas sheet + bottom bar | `env(safe-area-inset-*)` padding |
| 768px | 2 columns | Off-canvas sheet | Checkbox or long-press multi-select |
| 1024px+ | 3–4 columns | Fixed 240px rail + 420px drawer | `/` search, `n` capture, `Esc` dismiss, `Cmd/Ctrl+A` select visible |

Keyboard shortcuts: `/` focus search, `n` new bookmark, `Cmd/Ctrl+A` select the
visible stream, `Esc` close overlays or clear the selection.

## Verification

`pnpm verify` runs a type check, a production build and three suites (584 checks):

- **`verify:ui` (320 checks)** — loads the real SFCs through Vite's SSR graph,
  renders them with `@vue/server-renderer` and asserts the accessibility and
  responsive contracts (ARIA wiring, 44px targets, safe-area padding, empty
  states, breakpoint classes, every layout).
- **`verify:stores` (152 checks)** — boots the real Dexie schema and Pinia stores
  against `fake-indexeddb` and drives capture → tag → favourite → archive →
  trash → restore → permanent delete, batch operations, collections, search
  scopes, outbox staging, payload hygiene and the v2 migration.
- **`verify:sync` (112 checks)** — drives the outbox engine against a mocked
  Supabase client: delivery, backoff scheduling, retry ceiling and revival,
  last-write-wins delta pulls, paginated deltas, tombstone replay, and error
  surfacing.

The SQL objects (`supabase/tests/tenant_isolation.sql`) are exercised separately,
because they need a live PostgreSQL — see *Supabase setup*.

## Known limitations

- **Remote deletions** are propagated through the `tombstones` table: the delete
  triggers record every removal and the delta pull replays the ones it has not
  seen, so a row deleted on another device disappears here too. Tombstones are
  retained rather than purged on delivery, because the pull is a watermark query
  and not a per-device acknowledgement — bound their retention server-side if
  the table grows.
- **Guest mode** writes rows owned by the literal `offline-anonymous-user` id.
  They stay on the device until you sign in; RLS then rejects rows whose
  `user_id` does not match the session, and the outbox reports the failure.
- **Metadata extraction** depends on a third-party endpoint. Offline, rate-limited
  or blocked, it silently degrades to URL-derived title, domain and favicon.
- **Plain-HTTP hosting** (a LAN address rather than localhost/HTTPS) has no
  `crypto.randomUUID`; identifiers fall back to WebCrypto random bytes, and
  clipboard copy falls back to an error toast.
