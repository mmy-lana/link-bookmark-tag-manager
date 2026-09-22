-- ============================================================================
-- Behavioral tests for the SEC-06 cross-tenant reference guards and the DATA-08
-- deletion tombstones introduced in `supabase/migrations/0001_init.sql`.
--
-- These objects are enforced by PostgreSQL, not by the client, so the JS
-- verification suites cannot exercise them: they only assert that the SQL is
-- present. Run this file against a database that has the migration applied.
--
--   # self-hosted Supabase / any Postgres with an `auth` schema
--   psql "$DATABASE_URL" -f supabase/tests/tenant_isolation.sql
--
--   # or, with the Supabase CLI running locally
--   docker exec -i supabase_db_<project> \
--       psql -U postgres -f - < supabase/tests/tenant_isolation.sql
--
-- Everything runs inside one transaction that is rolled back, so the file is
-- non-destructive and re-runnable against a live database. Every assertion
-- raises on failure, and `ON_ERROR_STOP` makes psql exit non-zero.
-- ============================================================================
\set ON_ERROR_STOP on

begin;

/* ------------------------------- assertions ------------------------------ */

create function pg_temp.expect_rejection(label text, stmt text, needle text)
returns void as $$
begin
    begin
        execute stmt;
    exception when others then
        if position(needle in sqlerrm) = 0 then
            raise exception 'FAIL [%]: wrong error: %', label, sqlerrm;
        end if;
        raise notice 'ok  [%]', label;
        return;
    end;
    raise exception 'FAIL [%]: statement was accepted', label;
end;
$$ language plpgsql;

create function pg_temp.expect_accepted(label text, stmt text)
returns void as $$
begin
    begin
        execute stmt;
    exception when others then
        raise exception 'FAIL [%]: rejected with %', label, sqlerrm;
    end;
    raise notice 'ok  [%]', label;
end;
$$ language plpgsql;

create function pg_temp.expect_true(label text, condition boolean)
returns void as $$
begin
    if condition is not true then
        raise exception 'FAIL [%]: condition not met', label;
    end if;
    raise notice 'ok  [%]', label;
end;
$$ language plpgsql;

/* --------------------------------- fixtures ------------------------------ */

insert into auth.users (id, email) values
    ('11111111-1111-1111-1111-111111111111', 'u1@example.com'),
    ('22222222-2222-2222-2222-222222222222', 'u2@example.com');

grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;

-- Act as the first tenant. `authenticated` is not the table owner and has no
-- BYPASSRLS, so the owner policies and the invoker-role lookups inside the
-- guards are exercised exactly as they are in production.
set role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);

select pg_temp.expect_accepted('u1 creates its own collection',
    $$insert into public.collections (id, user_id, name) values
      ('aaaaaaaa-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'Mine')$$);

select pg_temp.expect_accepted('u1 creates its own tag',
    $$insert into public.tags (id, user_id, name) values
      ('cccccccc-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', 'vue')$$);

select pg_temp.expect_accepted('u1 references its own collection',
    $$insert into public.bookmarks (id, user_id, collection_id, url, title, domain) values
      ('bbbbbbbb-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111',
       'aaaaaaaa-0000-0000-0000-000000000001', 'https://a.test/x', 'A', 'a.test')$$);

-- A second bookmark that stays in the collection, so the `on delete set null`
-- cascade has something to un-file when the collection is removed below.
select pg_temp.expect_accepted('u1 files a second bookmark in its own collection',
    $$insert into public.bookmarks (id, user_id, collection_id, url, title, domain) values
      ('bbbbbbbb-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111',
       'aaaaaaaa-0000-0000-0000-000000000001', 'https://a.test/z', 'C', 'a.test')$$);

select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);

select pg_temp.expect_accepted('u2 creates its own collection',
    $$insert into public.collections (id, user_id, name) values
      ('aaaaaaaa-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 'Theirs')$$);

select pg_temp.expect_accepted('u2 creates its own tag',
    $$insert into public.tags (id, user_id, name) values
      ('cccccccc-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 'react')$$);

select pg_temp.expect_accepted('u2 creates its own bookmark',
    $$insert into public.bookmarks (id, user_id, url, title, domain) values
      ('bbbbbbbb-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222',
       'https://b.test/y', 'B', 'b.test')$$);

/* ------------------- SEC-06: cross-tenant references (IDOR) -------------- */

select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);

select pg_temp.expect_rejection('u1 cannot file a bookmark in u2''s collection',
    $$insert into public.bookmarks (user_id, collection_id, url, title, domain) values
      ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-0000-0000-0000-000000000002',
       'https://a.test/idor', 'IDOR', 'a.test')$$,
    'Referenced collection must belong to the same user');

select pg_temp.expect_rejection('u1 cannot move an existing bookmark into u2''s collection',
    $$update public.bookmarks set collection_id = 'aaaaaaaa-0000-0000-0000-000000000002'
      where id = 'bbbbbbbb-0000-0000-0000-000000000001'$$,
    'Referenced collection must belong to the same user');

-- The guard runs as the invoking role, so a row the caller may not read is
-- invisible and yields the same message as a foreign row. A guessed id must
-- therefore be indistinguishable from a real one the caller does not own.
select pg_temp.expect_rejection('a guessed collection id fails identically',
    $$insert into public.bookmarks (user_id, collection_id, url, title, domain) values
      ('11111111-1111-1111-1111-111111111111', 'dddddddd-0000-0000-0000-0000000000ff',
       'https://a.test/guess', 'Guess', 'a.test')$$,
    'Referenced collection must belong to the same user');

select pg_temp.expect_rejection('u1 cannot tag u2''s bookmark',
    $$insert into public.bookmark_tags (bookmark_id, tag_id, user_id) values
      ('bbbbbbbb-0000-0000-0000-000000000002', 'cccccccc-0000-0000-0000-000000000001',
       '11111111-1111-1111-1111-111111111111')$$,
    'Referenced bookmark must belong to the same user');

select pg_temp.expect_rejection('u1 cannot attach u2''s tag to its own bookmark',
    $$insert into public.bookmark_tags (bookmark_id, tag_id, user_id) values
      ('bbbbbbbb-0000-0000-0000-000000000001', 'cccccccc-0000-0000-0000-000000000002',
       '11111111-1111-1111-1111-111111111111')$$,
    'Referenced tag must belong to the same user');

select pg_temp.expect_accepted('u1 can still tag its own bookmark',
    $$insert into public.bookmark_tags (bookmark_id, tag_id, user_id) values
      ('bbbbbbbb-0000-0000-0000-000000000001', 'cccccccc-0000-0000-0000-000000000001',
       '11111111-1111-1111-1111-111111111111')$$);

/* --------------------- DATA-08: deletion tombstones ---------------------- */

delete from public.bookmark_tags
 where bookmark_id = 'bbbbbbbb-0000-0000-0000-000000000001'
   and tag_id = 'cccccccc-0000-0000-0000-000000000001';

select pg_temp.expect_true('a pivot delete records a composite tombstone',
    (select count(*) from public.tombstones
      where table_name = 'bookmark_tags'
        and record_id = 'bbbbbbbb-0000-0000-0000-000000000001:cccccccc-0000-0000-0000-000000000001'
        and user_id = '11111111-1111-1111-1111-111111111111') = 1);

delete from public.bookmarks where id = 'bbbbbbbb-0000-0000-0000-000000000001';

select pg_temp.expect_true('a bookmark delete records a tombstone',
    (select count(*) from public.tombstones
      where table_name = 'bookmarks'
        and record_id = 'bbbbbbbb-0000-0000-0000-000000000001') = 1);

delete from public.tags where id = 'cccccccc-0000-0000-0000-000000000001';

select pg_temp.expect_true('a tag delete records a tombstone',
    (select count(*) from public.tombstones
      where table_name = 'tags'
        and record_id = 'cccccccc-0000-0000-0000-000000000001') = 1);

delete from public.collections where id = 'aaaaaaaa-0000-0000-0000-000000000001';

select pg_temp.expect_true('a collection delete records a tombstone',
    (select count(*) from public.tombstones
      where table_name = 'collections'
        and record_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 1);

-- The `on delete set null` cascade is an UPDATE on `bookmarks`, so the new
-- BEFORE UPDATE guard has to let it through. It does, because the guard only
-- asserts ownership when a collection is actually referenced.
select pg_temp.expect_true('deleting a collection still unsorts its bookmarks',
    (select collection_id from public.bookmarks
      where id = 'bbbbbbbb-0000-0000-0000-000000000003') is null);

select pg_temp.expect_true('every tombstone belongs to the deleting tenant',
    (select count(*) from public.tombstones
      where user_id <> '11111111-1111-1111-1111-111111111111') = 0);

select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);

select pg_temp.expect_true('the tombstones policy hides another tenant''s deletions',
    (select count(*) from public.tombstones) = 0);

/* ---------------- Account teardown must survive the tombstones ----------- */

reset role;

-- Deleting an `auth.users` row cascades into the four content tables, so every
-- delete trigger fires while its owner is already gone. `record_tombstone()`
-- must not abort the teardown with a foreign-key failure.
select pg_temp.expect_accepted('deleting an account cascades without a tombstone FK failure',
    $$delete from auth.users where id = '22222222-2222-2222-2222-222222222222'$$);

select pg_temp.expect_true('the deleted account''s tombstones were cascaded away',
    (select count(*) from public.tombstones
      where user_id = '22222222-2222-2222-2222-222222222222') = 0);

-- Exactly the four deletes u1 performed: the pivot, the bookmark, the tag and
-- the collection. Nothing was recorded for the account that was torn down.
select pg_temp.expect_true('the surviving tenant''s tombstones are intact',
    (select count(*) from public.tombstones
      where user_id = '11111111-1111-1111-1111-111111111111') = 4);

rollback;
