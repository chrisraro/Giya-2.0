-- ============================================================================
-- admin_roster_and_business_create_0089_smoke.sql (pgTAP)
-- Checks for 0089: the last-super_admin trigger on platform_admins and the
-- admin_create_business RPC. Runs in one transaction and rolls back. Execute as
-- a privileged role (postgres) with migrations up to 0089 applied.
--
-- WHAT THIS CANNOT SHOW. Both halves of 0089 exist for two requests at the same
-- instant, and one session cannot race itself. What is asserted here is the
-- decision each one makes once it holds its lock (refuse when nobody would be
-- left; refuse a repeat inside two minutes). That the lock serialises two
-- sessions is the property of pg_advisory_xact_lock, not of this file. To see
-- it by hand: open two SQL Editor tabs, `begin;` in both, demote a different
-- super_admin in each, and watch the second wait and then raise.
--
-- THE THREE "nobody left" ASSERTIONS TOUCH EVERY super_admin ROW, live ones
-- included, because "the last one" is a platform-wide fact and cannot be
-- scoped to a fixture. Each runs inside throws_ok's own savepoint and is
-- refused, and the whole file rolls back. Everything else is scoped to a
-- fixture id.
-- ============================================================================

begin;

set local search_path = public, extensions;

select plan(27);

-- ---------------------------------------------------------------- fixtures
-- The on_auth_user_created trigger creates the profiles rows these need.
insert into auth.users (id, aud, role, email, raw_user_meta_data)
values
  ('c0890001-0000-4000-8000-000000000001', 'authenticated', 'authenticated',
   'giya-0089-super@example.com', '{"full_name": "0089 Super"}'::jsonb),
  ('c0890002-0000-4000-8000-000000000002', 'authenticated', 'authenticated',
   'giya-0089-admin@example.com', '{"full_name": "0089 Admin"}'::jsonb),
  ('c0890003-0000-4000-8000-000000000003', 'authenticated', 'authenticated',
   'giya-0089-support@example.com', '{"full_name": "0089 Support"}'::jsonb),
  ('c0890004-0000-4000-8000-000000000004', 'authenticated', 'authenticated',
   'giya-0089-former@example.com', '{"full_name": "0089 Former Admin"}'::jsonb);

select set_config('test.btype',
  (select id::text from public.ref_business_types where is_active order by sort limit 1), true);

-- ================================================================ 1. structure
select has_trigger('public', 'platform_admins', 'platform_admins_guard_last_super_admin',
  'platform_admins guards its last active super_admin');

select is(
  (select proconfig from pg_proc where oid = 'private.guard_last_super_admin()'::regprocedure),
  array['search_path=""'],
  'trigger function pins search_path');

select ok(
  not has_function_privilege('anon', 'private.guard_last_super_admin()', 'execute'),
  'anon cannot call the trigger function directly');
select ok(
  not has_function_privilege('authenticated', 'private.guard_last_super_admin()', 'execute'),
  'authenticated cannot call the trigger function directly');

select ok(
  (select prosecdef from pg_proc
    where oid = 'public.admin_create_business(uuid, text, text, uuid, text, uuid)'::regprocedure),
  'admin_create_business is security definer');
select is(
  (select proconfig from pg_proc
    where oid = 'public.admin_create_business(uuid, text, text, uuid, text, uuid)'::regprocedure),
  array['search_path=""'],
  'admin_create_business pins search_path');

select ok(
  not has_function_privilege('anon',
    'public.admin_create_business(uuid, text, text, uuid, text, uuid)', 'execute'),
  'anon cannot execute admin_create_business');
select ok(
  not has_function_privilege('authenticated',
    'public.admin_create_business(uuid, text, text, uuid, text, uuid)', 'execute'),
  'authenticated cannot execute admin_create_business');
select ok(
  has_function_privilege('service_role',
    'public.admin_create_business(uuid, text, text, uuid, text, uuid)', 'execute'),
  'service_role can execute admin_create_business');

-- ================================================================ 2. the ordinary cases are not blocked
select lives_ok($$
  insert into public.platform_admins (user_id, role, is_active) values
    ('c0890001-0000-4000-8000-000000000001', 'super_admin', true),
    ('c0890002-0000-4000-8000-000000000002', 'admin', true),
    ('c0890003-0000-4000-8000-000000000003', 'support', true),
    ('c0890004-0000-4000-8000-000000000004', 'support', true)
$$, 'adding admins, a super_admin among them, is not guarded');

-- ...0004 ends these two as an INACTIVE admin, which section 4a relies on.
select lives_ok($$
  update public.platform_admins set role = 'admin'
   where user_id = 'c0890004-0000-4000-8000-000000000004'
$$, 'changing a support admin''s role is not guarded');

select lives_ok($$
  update public.platform_admins set is_active = false
   where user_id = 'c0890004-0000-4000-8000-000000000004'
$$, 'deactivating a non-super admin is not guarded');

select lives_ok($$
  update public.platform_admins set role = 'super_admin'
   where user_id = 'c0890002-0000-4000-8000-000000000002'
$$, 'promoting an admin to super_admin is not guarded');

-- Another active super_admin remains (the fixture one at least), so this goes.
select lives_ok($$
  update public.platform_admins set role = 'admin'
   where user_id = 'c0890002-0000-4000-8000-000000000002'
$$, 'demoting a super_admin while another active one remains is allowed');

-- ================================================================ 3. nobody left
select throws_ok($$
  update public.platform_admins set is_active = false
   where role = 'super_admin' and is_active
$$, 'P0001', 'LAST_SUPER_ADMIN',
  'deactivating every active super_admin is refused');

select throws_ok($$
  update public.platform_admins set role = 'admin'
   where role = 'super_admin' and is_active
$$, 'P0001', 'LAST_SUPER_ADMIN',
  'demoting every active super_admin is refused');

select throws_ok($$
  delete from public.platform_admins where role = 'super_admin' and is_active
$$, 'P0001', 'LAST_SUPER_ADMIN',
  'deleting every active super_admin is refused');

select is(
  (select role || ':' || is_active::text from public.platform_admins
    where user_id = 'c0890001-0000-4000-8000-000000000001'),
  'super_admin:true',
  'a refused statement leaves the roster as it was');

-- ================================================================ 4. admin_create_business
-- 4a. Refusals that must write nothing.
select throws_ok($$
  select * from public.admin_create_business(
    'c0890003-0000-4000-8000-000000000003', 'Smoke 0089 Refused', 'smoke-0089-refused-aaa111',
    current_setting('test.btype')::uuid, 'owner-0089@example.com')
$$, '42501', 'CREATE_FORBIDDEN',
  'an active support admin cannot create a business (doc 01: read-only)');

select throws_ok($$
  select * from public.admin_create_business(
    'c0890004-0000-4000-8000-000000000004', 'Smoke 0089 Refused', 'smoke-0089-refused-bbb222',
    current_setting('test.btype')::uuid, 'owner-0089@example.com')
$$, '42501', 'CREATE_FORBIDDEN',
  'a deactivated admin cannot create a business');

select is(
  (select count(*)::int from public.businesses where name = 'Smoke 0089 Refused'
      and created_by in ('c0890003-0000-4000-8000-000000000003', 'c0890004-0000-4000-8000-000000000004')),
  0, 'a refused create writes no business');

-- 4b. The create, and its audit row in the same transaction.
select set_config('test.biz',
  (select business_id::text from public.admin_create_business(
     'c0890002-0000-4000-8000-000000000002', 'Smoke 0089 Cafe', 'smoke-0089-cafe-aaa111',
     current_setting('test.btype')::uuid, 'owner-0089@example.com')),
  true);

select is(
  (select status || ':' || (created_by = 'c0890002-0000-4000-8000-000000000002')::text
            || ':' || (city_id is null)::text
     from public.businesses where id = current_setting('test.biz')::uuid),
  'draft:true:true',
  'the business is a draft created by the actor, with no city when none was passed');

select is(
  (select count(*)::int from public.audit_logs
    where entity_id = current_setting('test.biz')::uuid
      and business_id = current_setting('test.biz')::uuid
      and action = 'business.created'
      and actor_kind = 'admin'
      and actor_role = 'admin'
      and actor_id = 'c0890002-0000-4000-8000-000000000002'
      and btrim(reason) <> ''),
  1, 'exactly one admin audit row with a reason was written with it');

-- 4c. The repeat. A different slug, as two submits of one form would have.
select throws_ok($$
  select * from public.admin_create_business(
    'c0890002-0000-4000-8000-000000000002', 'Smoke 0089 Cafe', 'smoke-0089-cafe-bbb222',
    current_setting('test.btype')::uuid, 'owner-0089@example.com')
$$, 'P0001', 'DUPLICATE',
  'the same actor creating the same name again inside two minutes is refused');

select lives_ok($$
  select * from public.admin_create_business(
    'c0890001-0000-4000-8000-000000000001', 'Smoke 0089 Cafe', 'smoke-0089-cafe-ccc333',
    current_setting('test.btype')::uuid, 'owner-0089@example.com')
$$, 'another admin creating a business of the same name is not a repeat');

-- 4d. The slug.
select throws_ok($$
  select * from public.admin_create_business(
    'c0890002-0000-4000-8000-000000000002', 'Smoke 0089 Other', 'smoke-0089-cafe-aaa111',
    current_setting('test.btype')::uuid, 'owner-0089@example.com')
$$, 'P0001', 'SLUG_TAKEN',
  'a taken slug surfaces as SLUG_TAKEN, not a raw 23505');

select is(
  (select count(*)::int from public.audit_logs al
     join public.businesses b on b.id = al.entity_id
    where b.name in ('Smoke 0089 Cafe', 'Smoke 0089 Other')
      and b.created_by in ('c0890001-0000-4000-8000-000000000001', 'c0890002-0000-4000-8000-000000000002')
      and al.action = 'business.created'),
  2, 'refused creates left no audit row: two businesses, two rows');

select * from finish();
rollback;
