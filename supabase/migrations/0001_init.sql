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
