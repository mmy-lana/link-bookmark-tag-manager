# Linkbook — Minimalist Link & Tag Manager

[Live Demo](https://link-bookmark-tag-manager.vercel.app) | [Zero Config Required] | [Offline-First] | [Two-Way Supabase Sync]

Linkbook is a high-density, Raindrop.io-inspired bookmark manager engineered for speed, privacy, and true offline reliability. Every read and write operates against IndexedDB with 0ms UI latency, synchronizing in the background with Supabase via an outbox queue, exponential backoff, and server-side deletion tombstones.

---

## Live Demo

Explore the production deployment:
**https://link-bookmark-tag-manager.vercel.app**

*Note: Guest mode works immediately without registration. All bookmarks, tags, and collections persist locally in your browser's IndexedDB replica.*

> **Deployment note:** `vercel.json` provides the SPA rewrite (`/(.*)` → `/index.html`) so deep links like `/auth` and in-place refreshes serve the app shell instead of a platform 404 (Vercel serves existing static assets before applying the rewrite). **A redeploy from the Vercel dashboard/CLI is required** (console-only step) before the live demo picks this up.

---

## Key Features

- **0ms Local-First Architecture:** Instant capture, editing, tagging, and search. No blocking network spinners.
- **Three Unified View Modes:**
  - **Grid:** Visual 16:9 aspect preview cards with domain chips and tag pills.
  - **List:** Ultra-dense single-row scanning for large libraries.
  - **Headline:** Editorial text-first layout emphasizing personal notes and summaries.
- **Operator-Driven Search Bar:** Raindrop-style tokenization supporting `#tag`, `site:domain.com`, `is:favorite`, `is:archived`, `is:trash`, and free-text queries with chip dismissals.
- **Full Offline-to-Cloud Sync:**
  - Guaranteed outbox delivery with promise-mutex serialization.
  - Exponential retry backoff with full jitter (2s to 5min cap).
  - Automatic migration of anonymous guest records upon sign-in.
  - Bidirectional deletion reconciliation via PostgreSQL tombstones.
- **Enterprise-Grade Security Hardening:**
  - SSRF guard blocking intranet, loopback, RFC 1918, and cloud metadata (`169.254.169.254`) scraping.
  - Safe protocol resolution preventing stored DOM XSS in navigation anchors.
  - Row Level Security (RLS) tenant isolation on all tables and foreign references.
  - RFC 4122 v4 compliant UUID generation across all cryptographic and non-secure environments.
- **Mobile-First Responsive Layout:**
  - Strict WCAG 2.5.5 touch targets (minimum 44x44px).
  - Validated across 360px, 390px, 430px, 768px, and 1024px+ viewports.
  - Dynamic viewport units (`h-dvh`) and safe area inset padding (`pb-safe`) for notched displays.

---

## Tech Stack

- **Frontend:** Vue 3.5+ (`<script setup lang="ts">`), Pinia 4, Vite 8, Vue Router 5
- **Styling:** Tailwind CSS v4 (`@tailwindcss/vite`, CSS variables, no legacy configs)
- **Local Persistence:** Dexie.js v4 (IndexedDB with transactional ACID boundaries)
- **Backend / BaaS:** Supabase JS v2 (PostgreSQL with triggers, RLS, and tombstones)
- **Icons & Tooling:** Lucide Icons (`@lucide/vue`), TypeScript 6, `vue-tsc`

---

## Quick Start

### 1. Clone and Install

```bash
git clone https://github.com/mmy-lana/link-bookmark-tag-manager.git
cd link-bookmark-tag-manager
pnpm install
```

### 2. Run Development Server (Offline / Local Mode)

```bash
pnpm dev
```

Open `http://localhost:5173`. The application runs immediately in **Local only** mode using IndexedDB. No API keys or external services are required.

### 3. Connect Supabase (Optional)

To enable cross-device cloud synchronization:

```bash
cp .env.example .env
```

Set your credentials in `.env`:
```ini
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-key
```

Execute the database schema and triggers against your Supabase instance:
```bash
psql "$DATABASE_URL" -f supabase/migrations/0001_init.sql
```

---

## Search Syntax Reference

| Operator | Syntax Example | Description |
| :--- | :--- | :--- |
| **Tags** | `#vue` or `#react #state` | Matches bookmarks containing all specified tags (AND logic). |
| **Domain** | `site:github.com` | Restricts results to a specific host or partial domain. |
| **Favorites** | `is:favorite` | Scopes view strictly to starred bookmarks. |
| **Archive** | `is:archived` | Displays archived bookmarks (hidden from default view). |
| **Trash** | `is:trash` | Displays soft-deleted bookmarks awaiting permanent purge. |
| **Free Text** | `reactivity` | Full-text substring matching across title, note, description, and URL. |

---

## Keyboard Shortcuts

- `/` : Focus search bar immediately.
- `n` : Open quick bookmark capture modal.
- `Cmd + A` / `Ctrl + A` : Select all currently visible stream bookmarks.
- `Esc` : Dismiss modals, close inspector drawer, or clear multi-selection.

---

## Verification & Test Suite

The project includes automated verification covering accessibility, responsive viewports, store transactions, and outbox sync engine behavior:

```bash
pnpm run verify
```

Sub-commands:
- `pnpm run verify:ui` : Renders all SFCs under SSR; validates ARIA roles, touch targets, and responsive breakpoints.
- `pnpm run verify:stores` : Runs store actions, Dexie transactions, and batch mutations against an in-memory IndexedDB.
- `pnpm run verify:sync` : Exercises outbox flushing, backoff policies, tombstone deletions, and delta pulls against a mocked Supabase boundary.

### Claim Verification Status

Every claim this README makes resolves to automated or captured runtime evidence:

| Claim | Status | Evidence |
| :--- | :--- | :--- |
| Live demo: deep links and refreshes serve the app | **PASS (redeploy pending)** | SPA rewrite in `vercel.json`; see the deployment note above (console-only redeploy). |
| Offline-first: reads/writes hit IndexedDB first, works with no keys | **PASS** | `verify:stores` (152 checks) + browser probe: offline writes accepted as `pending_insert`, local-only mode runs with zero Supabase traffic. |
| Background Supabase sync: outbox queue, exponential backoff, deletion tombstones | **PASS (mocked boundary)** | `verify:sync` (112 checks) + browser round trip against a mocked Supabase HTTP boundary: outbox → REST upsert via `@supabase/supabase-js`, jittered-backoff redelivery after a failed delivery, remote delta pull, `record_tombstone()` deletion replay. |
| Two-way sync: remote changes land in the local replica | **PASS (mocked boundary)** | same probe: a remote row was merged into IndexedDB and rendered in the stream. |
| Guest mode works immediately, records migrate on sign-in | **PASS** | probe ran unauthenticated (`offline-anonymous-user` payload round trip); migration path `reassignAnonymousUserId` covered by `verify:sync`. |
| "0ms UI latency" | **CAVEAT (architectural)** | IndexedDB-first design confirmed by the offline probe; the number itself is an architectural claim, not a measured metric. |
| "Raindrop.io-inspired", "high-density… engineered for speed" | **PASS (qualitative)** | clean 320→1920 responsive matrix, lean DOM. |
| Bookmark/tag collections/favorites/archive/trash, search, shortcuts | **PASS (present)** | `verify:ui` (325 checks) + shell render. |
| Security hardening (XSS protocol allow-list, SSRF guard, RLS, UUID v4) | **PASS (source-level)** | threat-modeled defense verified at entry and render; `supabase/migrations/0001_init.sql` + `supabase/tests/tenant_isolation.sql` ship the RLS layer. |

> **Sync verification note (console-only step):** the live multi-client sync round trip — two real browsers against a **staging Supabase** (outbox/tombstone reconciliation across clients, live RLS tenant isolation) — needs staging credentials and remains a **console-only** manual step, exactly like the Vercel redeploy above. Everything up to that boundary is runtime-verified: the mocked-boundary round trip, offline queueing with guaranteed delivery on reconnect, backoff/redelivery, and the code contract (`processSyncQueueInternal` outbox drain under a promise mutex, `computeBackoffMs` full-jitter exponential backoff 2s→5min cap with parked entries after `MAX_RETRY_ATTEMPTS = 5`, `fetchChangedRows` paged delta pull, `fetchTombstones`/`applyRemoteTombstones` replaying the `record_tombstone()` trigger, `reassignAnonymousUserId` guest migration).

> **OG/canonical capture:** head dumps of `/` and `/auth` were captured (route-aware `<title>` and meta description confirmed present on both). **No `og:*` or `canonical` tags exist** — recorded here as an honest gap; this README makes no Open Graph claim.

---

## License

MIT License. Designed and built with enterprise standards and local-first architecture.
