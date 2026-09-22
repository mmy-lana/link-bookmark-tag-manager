-- ============================================================================
-- Link Bookmark & Tag Manager — initial schema
-- Target: self-hosted Supabase (Docker) or Supabase Cloud.
--
-- Apply with:  supabase db reset        (local Docker stack)
--              psql "$DATABASE_URL" -f supabase/migrations/0001_init.sql
--
-- The script is re-runnable: every object is created with an existence guard
-- and policies are dropped before being recreated.
-- ============================================================================

-- Extensions -----------------------------------------------------------------
create extension if not exists "uuid-ossp";

-- Enum definitions -----------------------------------------------------------
do $$
begin
    if not exists (select 1 from pg_type where typname = 'view_mode_enum') then
        create type view_mode_enum as enum ('grid', 'list', 'headline');
    end if;

    if not exists (select 1 from pg_type where typname = 'sync_action_enum') then
        create type sync_action_enum as enum ('INSERT', 'UPDATE', 'DELETE');
    end if;
end
$$;

-- Collections ----------------------------------------------------------------
create table if not exists public.collections (
    id uuid primary key default uuid_generate_v4(),
    user_id uuid not null references auth.users (id) on delete cascade,
    name text not null check (char_length(name) >= 1 and char_length(name) <= 60),
    icon text not null default 'folder',
    color text not null default '#71717a',
    parent_id uuid references public.collections (id) on delete set null,
    is_system boolean not null default false,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

-- A folder cannot be its own parent, directly or transitively, and its parent
-- must belong to the same tenant.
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

    -- SEC-02: reject cross-tenant hierarchy references (IDOR).
    --
    -- The insert/update is guarded by the RLS policy on the row being written,
    -- but that policy cannot see the *referenced* row: a caller who guesses a
    -- valid uuid could nest a folder under another user's collection and leak
    -- the parent's existence, name and placement through their own tree.
    -- Ownership is therefore asserted on the parent itself. `is distinct from`
    -- is used instead of `=` so a missing parent row also fails closed rather
    -- than sliding through a NULL comparison.
    --
    -- This function runs as the invoking role, so the lookup below is itself
    -- filtered by the owner policy: a parent the caller may not read is
    -- invisible, yields NULL and is rejected — the same outcome and the same
    -- message as a foreign parent, so the check is not an existence oracle for
    -- guessed identifiers. Nesting inside the caller's own tree stays visible
    -- and therefore keeps working.
    if (
        select c.user_id
        from public.collections c
        where c.id = new.parent_id
    ) is distinct from new.user_id then
        raise exception 'Parent collection must belong to the same user';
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

drop trigger if exists tr_collections_cycle_guard on public.collections;
create trigger tr_collections_cycle_guard
    before insert or update on public.collections
    for each row execute function public.check_collection_cycle();

-- Bookmarks ------------------------------------------------------------------
create table if not exists public.bookmarks (
    id uuid primary key default uuid_generate_v4(),
    user_id uuid not null references auth.users (id) on delete cascade,
    collection_id uuid references public.collections (id) on delete set null,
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

-- Tags -----------------------------------------------------------------------
create table if not exists public.tags (
    id uuid primary key default uuid_generate_v4(),
    user_id uuid not null references auth.users (id) on delete cascade,
    name text not null check (char_length(name) >= 1 and char_length(name) <= 40),
    color text not null default '#71717a',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

-- Tag names are unique per user, case-insensitively.
create unique index if not exists idx_tags_user_lower_name
    on public.tags (user_id, lower(name));

-- Bookmark ↔ Tag junction ----------------------------------------------------
create table if not exists public.bookmark_tags (
    bookmark_id uuid not null references public.bookmarks (id) on delete cascade,
    tag_id uuid not null references public.tags (id) on delete cascade,
    user_id uuid not null references auth.users (id) on delete cascade,
    created_at timestamptz not null default now(),
    primary key (bookmark_id, tag_id)
);

-- Indexes for fast local replication and filtering ---------------------------
create index if not exists idx_bookmarks_user_updated
    on public.bookmarks (user_id, updated_at desc);
create index if not exists idx_bookmarks_collection
    on public.bookmarks (collection_id) where is_trash = false;
create index if not exists idx_bookmarks_domain on public.bookmarks (domain);
create index if not exists idx_tags_user on public.tags (user_id);
create index if not exists idx_bookmark_tags_tag on public.bookmark_tags (tag_id);

-- Maintain updated_at automatically -----------------------------------------
create or replace function public.set_updated_at()
returns trigger as $$
begin
    new.updated_at = now();
    return new;
end;
$$ language plpgsql;

drop trigger if exists tr_collections_updated on public.collections;
create trigger tr_collections_updated
    before update on public.collections
    for each row execute function public.set_updated_at();

drop trigger if exists tr_bookmarks_updated on public.bookmarks;
create trigger tr_bookmarks_updated
    before update on public.bookmarks
    for each row execute function public.set_updated_at();

drop trigger if exists tr_tags_updated on public.tags;
create trigger tr_tags_updated
    before update on public.tags
    for each row execute function public.set_updated_at();

-- Row Level Security ---------------------------------------------------------
alter table public.collections enable row level security;
alter table public.bookmarks enable row level security;
alter table public.tags enable row level security;
alter table public.bookmark_tags enable row level security;

drop policy if exists "Users manage own collections" on public.collections;
create policy "Users manage own collections" on public.collections
    for all
    using (auth.uid() = user_id)
    with check (auth.uid() = user_id);

drop policy if exists "Users manage own bookmarks" on public.bookmarks;
create policy "Users manage own bookmarks" on public.bookmarks
    for all
    using (auth.uid() = user_id)
    with check (auth.uid() = user_id);

drop policy if exists "Users manage own tags" on public.tags;
create policy "Users manage own tags" on public.tags
    for all
    using (auth.uid() = user_id)
    with check (auth.uid() = user_id);

drop policy if exists "Users manage own bookmark tags" on public.bookmark_tags;
create policy "Users manage own bookmark tags" on public.bookmark_tags
    for all
    using (auth.uid() = user_id)
    with check (auth.uid() = user_id);

-- Cross-tenant reference guards (SEC-06) --------------------------------------
--
-- The policies above constrain the row being written, never the rows it points
-- at. A caller who guesses a valid uuid can therefore attach their own bookmark
-- to another tenant's collection, or their own tag assignment to another
-- tenant's bookmark or tag: the foreign key proves the target exists, not that
-- the caller owns it. Both triggers assert ownership on the referenced row.
--
-- Like `check_collection_cycle`, these functions run as the invoking role, so
-- the lookups below are filtered by the owner policies: a row the caller may not
-- read is invisible, yields NULL and fails the `is distinct from` test with the
-- same message as a foreign row. The check is therefore not an existence oracle
-- for guessed identifiers, while references inside the caller's own tenant stay
-- visible and keep working.
create or replace function public.check_bookmark_collection_ownership()
returns trigger as $$
begin
    if new.collection_id is not null then
        if (
            select c.user_id
            from public.collections c
            where c.id = new.collection_id
        ) is distinct from new.user_id then
            raise exception 'Referenced collection must belong to the same user';
        end if;
    end if;
    return new;
end;
$$ language plpgsql;

drop trigger if exists tr_bookmarks_collection_ownership on public.bookmarks;
create trigger tr_bookmarks_collection_ownership
    before insert or update on public.bookmarks
    for each row execute function public.check_bookmark_collection_ownership();

create or replace function public.check_bookmark_tag_ownership()
returns trigger as $$
begin
    if (
        select b.user_id
        from public.bookmarks b
        where b.id = new.bookmark_id
    ) is distinct from new.user_id then
        raise exception 'Referenced bookmark must belong to the same user';
    end if;

    if (
        select t.user_id
        from public.tags t
        where t.id = new.tag_id
    ) is distinct from new.user_id then
        raise exception 'Referenced tag must belong to the same user';
    end if;

    return new;
end;
$$ language plpgsql;

drop trigger if exists tr_bookmark_tags_ownership on public.bookmark_tags;
create trigger tr_bookmark_tags_ownership
    before insert or update on public.bookmark_tags
    for each row execute function public.check_bookmark_tag_ownership();

-- Deletion tombstones (DATA-08) -----------------------------------------------
--
-- A delta pull can only see rows that still exist, so a bookmark deleted on
-- another device simply drops out of the delta and the local copy lives on
-- forever. Every delete is recorded here instead, and each client replays the
-- tombstones it has not seen yet.
--
-- Tombstones are deliberately retained rather than purged once delivered: the
-- pull is a watermark query, not a per-device acknowledgement, so a device that
-- has not pulled yet still needs them. Retention is bounded server-side by
-- `deleted_at` instead.
create table if not exists public.tombstones (
    id uuid primary key default uuid_generate_v4(),
    user_id uuid not null references auth.users (id) on delete cascade,
    table_name text not null,
    record_id text not null,
    deleted_at timestamptz not null default now()
);

create index if not exists idx_tombstones_user_deleted
    on public.tombstones (user_id, deleted_at desc);

alter table public.tombstones enable row level security;
drop policy if exists "Users manage own tombstones" on public.tombstones;
create policy "Users manage own tombstones" on public.tombstones
    for all
    using (auth.uid() = user_id)
    with check (auth.uid() = user_id);

-- `old.user_id` is not a valid `auth.users` id while that account is itself
-- being deleted: the cascade removes the bookmarks, and this trigger would then
-- insert a tombstone whose owner no longer exists, so `tombstones_user_id_fkey`
-- would abort the whole account deletion. Account teardown is not a replication
-- event anyway — every device is signed out and wiped — so the insert is
-- skipped when the owner is gone.
--
-- The guard has to read `auth.users`, which `authenticated` may not do, and the
-- insert must also survive a teardown performed by a role with no end-user
-- session (`auth.uid()` is NULL, so the tombstones `with check` would reject
-- it). The function is therefore `security definer` and runs as its owner. That
-- grants no new reach to a caller: it can only fire by deleting a row it already
-- owns under RLS, and `old.user_id` is then its own id — a tombstone it could
-- insert directly. `search_path` is pinned and every object is schema-qualified
-- so the definer rights cannot be redirected through a caller-controlled schema.
create or replace function public.record_tombstone()
returns trigger
security definer
set search_path = ''
as $$
begin
    if not exists (select 1 from auth.users u where u.id = old.user_id) then
        return old;
    end if;

    if tg_table_name = 'bookmark_tags' then
        insert into public.tombstones (user_id, table_name, record_id, deleted_at)
        values (old.user_id, tg_table_name, old.bookmark_id || ':' || old.tag_id, now());
    else
        insert into public.tombstones (user_id, table_name, record_id, deleted_at)
        values (old.user_id, tg_table_name, old.id::text, now());
    end if;
    return old;
end;
$$ language plpgsql;

drop trigger if exists tr_bookmarks_tombstone on public.bookmarks;
create trigger tr_bookmarks_tombstone
    after delete on public.bookmarks
    for each row execute function public.record_tombstone();

drop trigger if exists tr_tags_tombstone on public.tags;
create trigger tr_tags_tombstone
    after delete on public.tags
    for each row execute function public.record_tombstone();

drop trigger if exists tr_collections_tombstone on public.collections;
create trigger tr_collections_tombstone
    after delete on public.collections
    for each row execute function public.record_tombstone();

drop trigger if exists tr_bookmark_tags_tombstone on public.bookmark_tags;
create trigger tr_bookmark_tags_tombstone
    after delete on public.bookmark_tags
    for each row execute function public.record_tombstone();
