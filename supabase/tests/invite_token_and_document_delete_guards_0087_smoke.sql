-- ============================================================================
-- invite_token_and_document_delete_guards_0087_smoke.sql (pgTAP)
-- Smoke tests for 0087. Runs in one transaction and rolls back. Execute as a
-- privileged role (postgres) with migrations up to 0087 applied. pgTAP lives in
-- the extensions schema.
--
-- Fixtures follow rls_business_documents_storage_smoke.sql: ids are captured
-- off the RPC or insert that created them, sessions carry only a `sub` (no biz
-- claim), and storage deletes are measured only after `storage.allow_delete_query`
-- is on, because storage's own protect_objects_delete trigger fires above RLS
-- and would otherwise be the thing under test.
--
-- The delete assertions are on ROW COUNTS. A DELETE the policy refuses does not
-- raise, it removes nothing, so "did not throw" proves nothing either way.
-- ============================================================================

begin;

set local search_path = public, extensions;

select plan(27);

-- ---------------------------------------------------------------- fixtures
insert into auth.users (id, aud, role, email, raw_user_meta_data)
values
  ('f1111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated',
   'giya-0087-owner@example.com', '{"full_name": "Guard Owner"}'::jsonb),
  ('f2222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated',
   'giya-0087-cashier@example.com', '{"full_name": "Guard Cashier"}'::jsonb),
  ('f3333333-3333-4333-8333-333333333333', 'authenticated', 'authenticated',
   'giya-0087-invitee@example.com', '{"full_name": "Guard Invitee"}'::jsonb);

select set_config('request.jwt.claims',
  '{"sub": "f1111111-1111-4111-8111-111111111111", "role": "authenticated"}', true);
set local role authenticated;
select set_config('test.biz',
  (select public.register_business('Guard Suite Cafe', 'cafe', 'naga', '87 Guard Street')::text),
  true);
reset role;

-- An active cashier, and a PENDING MANAGER INVITE whose token the cashier must
-- not be able to read.
insert into public.business_staff
  (business_id, user_id, role, status, invited_email, invite_token, invite_expires_at,
   created_by, updated_by)
values
  (current_setting('test.biz')::uuid, 'f2222222-2222-4222-8222-222222222222',
   'staff', 'active', null, null, null,
   'f1111111-1111-4111-8111-111111111111', 'f1111111-1111-4111-8111-111111111111'),
  (current_setting('test.biz')::uuid, 'f3333333-3333-4333-8333-333333333333',
   'manager', 'invited', 'giya-0087-invitee@example.com',
   'tok-0087-smoke-secret', now() + interval '7 days',
   'f1111111-1111-4111-8111-111111111111', 'f1111111-1111-4111-8111-111111111111');

-- Four objects under the tenant: three that a business_documents row points at
-- (one per status the suite walks through) and one that nothing points at.
insert into storage.objects (bucket_id, name, metadata)
select 'business-documents', current_setting('test.biz') || '/' || f,
       '{"mimetype": "application/pdf", "size": 8192}'::jsonb
  from unnest(array[
    'aaaaaaaa-0087-4111-8111-111111111111.pdf',
    'bbbbbbbb-0087-4111-8111-111111111111.pdf',
    'cccccccc-0087-4111-8111-111111111111.pdf',
    'dddddddd-0087-4111-8111-111111111111.pdf']) as f;

insert into public.business_documents
  (business_id, doc_type, storage_path, file_name, mime_type, size_bytes, created_by, updated_by)
select current_setting('test.biz')::uuid, 'business_permit',
       current_setting('test.biz') || '/' || f, 'permit.pdf', 'application/pdf', 8192,
       'f1111111-1111-4111-8111-111111111111', 'f1111111-1111-4111-8111-111111111111'
  from unnest(array[
    'aaaaaaaa-0087-4111-8111-111111111111.pdf',
    'bbbbbbbb-0087-4111-8111-111111111111.pdf',
    'cccccccc-0087-4111-8111-111111111111.pdf']) as f;

select set_config('test.obj_a', current_setting('test.biz') || '/aaaaaaaa-0087-4111-8111-111111111111.pdf', true);
select set_config('test.obj_b', current_setting('test.biz') || '/bbbbbbbb-0087-4111-8111-111111111111.pdf', true);
select set_config('test.obj_c', current_setting('test.biz') || '/cccccccc-0087-4111-8111-111111111111.pdf', true);
select set_config('test.obj_orphan', current_setting('test.biz') || '/dddddddd-0087-4111-8111-111111111111.pdf', true);

-- ================================================================ BLOCK 1
-- ---------------------------------------------------------------- privileges
-- 1/2. the finding itself: no client role may read the token column
select ok(
  not has_column_privilege('authenticated', 'public.business_staff', 'invite_token', 'select'),
  'authenticated cannot SELECT business_staff.invite_token');

select ok(
  not has_column_privilege('anon', 'public.business_staff', 'invite_token', 'select'),
  'anon cannot SELECT business_staff.invite_token');

-- 3. and it is a column grant, not a table grant. A table-level SELECT would
--    bring the token (and every future column) back.
select ok(
  not has_table_privilege('authenticated', 'public.business_staff', 'select')
  and not has_table_privilege('anon', 'public.business_staff', 'select'),
  'neither client role holds table-level SELECT on business_staff');

-- 4. every OTHER column is still readable, or the portal's membership reads
--    (resolve-owner-business.ts, the roster, the businesses policy subquery)
--    stop working. Listed as a string so a failure names the missing column.
select is(
  (select string_agg(attname, ',' order by attname)
     from pg_attribute
    where attrelid = 'public.business_staff'::regclass
      and attnum > 0 and not attisdropped
      and not has_column_privilege('authenticated', 'public.business_staff', attname::text, 'select')),
  'invite_token',
  'invite_token is the ONLY business_staff column authenticated cannot read');

-- 5/6. the server paths keep theirs: every invite read and write runs on the
--      service role, and the access token hook reads as supabase_auth_admin
select ok(
  has_column_privilege('service_role', 'public.business_staff', 'invite_token', 'select'),
  'service_role still reads invite_token (preview and accept run on it)');

select ok(
  has_table_privilege('supabase_auth_admin', 'public.business_staff', 'select'),
  'supabase_auth_admin still reads business_staff (custom access token hook)');

-- ---------------------------------------------------------------- behaviour
-- The cashier: an active `staff` member, which business_staff_tenant_select admits.
select set_config('request.jwt.claims',
  '{"sub": "f2222222-2222-4222-8222-222222222222", "role": "authenticated"}', true);
set local role authenticated;

-- 7. the paired positive. Without it, 8 and 9 would also pass for a role that
--    could read nothing at all.
select is(
  (select count(*)::int from public.business_staff
    where business_id = current_setting('test.biz')::uuid and status = 'invited'),
  1,
  'a cashier still SEES the pending invite row (RLS unchanged)');

-- 8. THE ASSERTION THIS BLOCK EXISTS FOR
select throws_ok(
  $$select invite_token from public.business_staff
     where business_id = current_setting('test.biz')::uuid$$,
  '42501',
  null,
  'a cashier cannot read invite_token for the business pending invites');

-- 9. filtering on the secret is a read of it too (an oracle otherwise)
select throws_ok(
  $$select id from public.business_staff where invite_token = 'tok-0087-smoke-secret'$$,
  '42501',
  null,
  'a cashier cannot filter on invite_token either');

-- 10. the known cost, stated so nobody is surprised by it
select throws_ok(
  $$select * from public.business_staff$$,
  '42501',
  null,
  'select * on business_staff is refused for a client session (name the columns)');

-- 11. the membership read every portal request makes
select lives_ok(
  $$select business_id, role from public.business_staff
     where user_id = 'f2222222-2222-4222-8222-222222222222' and status = 'active'$$,
  'the membership read (business_id, role) still works');

-- 12. businesses_staff_table_select subqueries business_staff as the caller
select is(
  (select count(*)::int from public.businesses where id = current_setting('test.biz')::uuid),
  1,
  'a member still reads their own draft business through the business_staff subquery policy');

reset role;

-- The invitee reads their own row (business_staff_self_select) but not the
-- token: it reaches them by email only.
select set_config('request.jwt.claims',
  '{"sub": "f3333333-3333-4333-8333-333333333333", "role": "authenticated"}', true);
set local role authenticated;

-- 13.
select throws_ok(
  $$select invite_token from public.business_staff
     where user_id = 'f3333333-3333-4333-8333-333333333333'$$,
  '42501',
  null,
  'even the invitee cannot read the token off their own row');

reset role;

-- ================================================================ BLOCK 2
-- ---------------------------------------------------------------- structure
-- 14/15. the helper is definer with a pinned search_path
select ok(
  (select prosecdef from pg_proc
    where oid = 'private.business_document_object_deletable(text)'::regprocedure),
  'business_document_object_deletable is SECURITY DEFINER (table truth, not caller RLS)');

select is(
  (select proconfig from pg_proc
    where oid = 'private.business_document_object_deletable(text)'::regprocedure),
  array['search_path=""'],
  'business_document_object_deletable pins search_path');

-- 16/17/18. grant matrix. authenticated needs execute because the policy runs
--           as the caller; service_role bypasses RLS and never calls it.
select ok(
  not has_function_privilege('anon', 'private.business_document_object_deletable(text)', 'execute'),
  'anon cannot execute private.business_document_object_deletable');

select ok(
  has_function_privilege('authenticated', 'private.business_document_object_deletable(text)', 'execute'),
  'authenticated CAN execute private.business_document_object_deletable (the policy needs it)');

select ok(
  not has_function_privilege('service_role', 'private.business_document_object_deletable(text)', 'execute'),
  'service_role holds no execute on private.business_document_object_deletable');

-- 19. the DELETE policy keeps 0079's tenant fence AND asks the lock
select is(
  (select count(*)::int from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and policyname = 'business_docs_objects_staff_delete' and cmd = 'DELETE'
      and roles::text = '{authenticated}'
      and qual like '%is_active_staff%'
      and qual like '%business_document_object_deletable%'),
  1,
  'the delete policy checks membership (is_active_staff) and the review lock');

-- 20. the ROW side, which 0087 relies on and does not change: a client can
--     neither delete nor update a business_documents row, so it cannot detach
--     a row from its object to unlock it.
select is(
  (select string_agg(p, ',' order by p)
     from unnest(array['INSERT','SELECT','UPDATE','DELETE']) as p
    where has_table_privilege('authenticated', 'public.business_documents', p)),
  'INSERT,SELECT',
  'authenticated holds only INSERT and SELECT on business_documents (no row delete or replace)');

-- 21. and no replace-in-place on the object either
select is(
  (select count(*)::int from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and policyname like 'business_docs_%' and cmd = 'UPDATE'),
  0,
  'no UPDATE policy exists for business-documents objects');

-- ---------------------------------------------------------------- behaviour
select set_config('request.jwt.claims',
  '{"sub": "f1111111-1111-4111-8111-111111111111", "role": "authenticated"}', true);
select set_config('storage.allow_delete_query', 'true', true);

-- 22. DRAFT: the owner is still preparing, removal works. Paired positive for
--     23 and 26: this session CAN delete a referenced object when allowed.
set local role authenticated;
with del as (
  delete from storage.objects
   where bucket_id = 'business-documents' and name = current_setting('test.obj_a')
  returning 1)
select set_config('test.rows', (select count(*)::text from del), true);
reset role;

select is(current_setting('test.rows')::int, 1,
  'DRAFT: an owner deletes a submitted document object');

update public.businesses set status = 'pending_verification'
 where id = current_setting('test.biz')::uuid;

-- 23. THE ASSERTION THIS BLOCK EXISTS FOR
set local role authenticated;
with del as (
  delete from storage.objects
   where bucket_id = 'business-documents' and name = current_setting('test.obj_b')
  returning 1)
select set_config('test.rows', (select count(*)::text from del), true);
reset role;

select is(current_setting('test.rows')::int, 0,
  'PENDING_VERIFICATION: an owner delete of a submitted document removes nothing');

-- 24. "reported zero rows" and "the object survived" are different claims
select is(
  (select count(*)::int from storage.objects
    where bucket_id = 'business-documents' and name = current_setting('test.obj_b')),
  1,
  'the document object under review still EXISTS');

-- 25. the upload action's compensating cleanup: an object no row points at is
--     still removable during review, on the merchant's own session
set local role authenticated;
with del as (
  delete from storage.objects
   where bucket_id = 'business-documents' and name = current_setting('test.obj_orphan')
  returning 1)
select set_config('test.rows', (select count(*)::text from del), true);
reset role;

select is(current_setting('test.rows')::int, 1,
  'PENDING_VERIFICATION: an object with no business_documents row is still deletable (orphan cleanup)');

update public.businesses set status = 'active'
 where id = current_setting('test.biz')::uuid;

-- 26. the documented decision for an approved business
set local role authenticated;
with del as (
  delete from storage.objects
   where bucket_id = 'business-documents' and name = current_setting('test.obj_c')
  returning 1)
select set_config('test.rows', (select count(*)::text from del), true);

select is(current_setting('test.rows')::int, 0,
  'ACTIVE: an owner delete of an approved document removes nothing');

-- 27. the row half, behaviourally: no grant, so this raises rather than filters
select throws_ok(
  $$delete from public.business_documents
     where business_id = current_setting('test.biz')::uuid$$,
  '42501',
  null,
  'an owner cannot DELETE business_documents rows in any status');

reset role;

select * from finish();

rollback;
