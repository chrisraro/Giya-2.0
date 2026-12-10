-- ============================================================================
-- account_deletion_identity_scrub_0088_smoke.sql (pgTAP)
-- public.anonymize_auth_user (0088). Runs in one transaction and rolls back:
-- the two auth users below exist only inside it, and no real user is read or
-- touched (every statement is pinned to a fixture id).
--
-- Covers the three properties the migration header claims:
--   * grants: service_role only, search_path pinned
--   * the fence: a LIVE account is refused and left exactly as it was
--   * the scrub: identities, sessions, refresh tokens and one-time tokens go,
--     the personal columns on auth.users are blanked, and the auth.users row,
--     its email and its ban STAY (the ledger hangs off that row)
-- ============================================================================

begin;

set local search_path = public, extensions;

select plan(22);

-- ------------------------------------------------------------ grants
select is(
  (select prosecdef from pg_proc where oid = 'public.anonymize_auth_user(uuid)'::regprocedure),
  true, 'anonymize_auth_user is security definer');

select is(
  (select proconfig from pg_proc where oid = 'public.anonymize_auth_user(uuid)'::regprocedure),
  array['search_path=""'], 'anonymize_auth_user pins search_path');

select ok(
  not has_function_privilege('anon', 'public.anonymize_auth_user(uuid)', 'execute'),
  'anon cannot execute anonymize_auth_user');

select ok(
  not has_function_privilege('authenticated', 'public.anonymize_auth_user(uuid)', 'execute'),
  'authenticated cannot execute anonymize_auth_user');

select ok(
  has_function_privilege('service_role', 'public.anonymize_auth_user(uuid)', 'execute'),
  'service_role can execute anonymize_auth_user');

-- ------------------------------------------------------------ fixtures
-- on_auth_user_created (0003) creates the profiles and consumers rows.
insert into auth.users (id, aud, role, email, raw_user_meta_data, phone, encrypted_password,
                        recovery_token, email_change, banned_until)
values
  ('d0880001-0000-4000-8000-000000000001', 'authenticated', 'authenticated',
   'deleted-d0880001-0000-4000-8000-000000000001@deleted.giya.invalid',
   '{"full_name": "0088 Deleted", "avatar_url": "https://example.com/a.jpg"}'::jsonb,
   '+639170880001', 'not-a-real-hash', 'tok-0088-recovery', 'new-0088@example.com',
   now() + interval '100 years'),
  ('d0880002-0000-4000-8000-000000000002', 'authenticated', 'authenticated',
   'giya-0088-live@example.com', '{"full_name": "0088 Live"}'::jsonb,
   null, 'not-a-real-hash', '', '', null);

insert into auth.identities (provider_id, user_id, identity_data, provider)
values
  ('google-sub-0088-1', 'd0880001-0000-4000-8000-000000000001',
   '{"sub": "google-sub-0088-1", "email": "real-0088@example.com", "name": "0088 Real Name"}'::jsonb,
   'google'),
  ('google-sub-0088-2', 'd0880002-0000-4000-8000-000000000002',
   '{"sub": "google-sub-0088-2", "email": "giya-0088-live@example.com"}'::jsonb, 'google');

insert into auth.sessions (id, user_id)
values
  ('d0880011-0000-4000-8000-000000000011', 'd0880001-0000-4000-8000-000000000001'),
  ('d0880012-0000-4000-8000-000000000012', 'd0880002-0000-4000-8000-000000000002');

insert into auth.refresh_tokens (token, user_id, session_id)
values
  ('rt-0088-deleted', 'd0880001-0000-4000-8000-000000000001', 'd0880011-0000-4000-8000-000000000011'),
  ('rt-0088-live', 'd0880002-0000-4000-8000-000000000002', 'd0880012-0000-4000-8000-000000000012');

insert into auth.one_time_tokens (id, user_id, token_type, token_hash, relates_to)
values
  ('d0880021-0000-4000-8000-000000000021', 'd0880001-0000-4000-8000-000000000001',
   'recovery_token', 'hash-0088-recovery', 'real-0088@example.com');

-- What the deletion flow does before it calls the function.
update public.profiles
   set deleted_at = now(), display_name = 'Deleted user'
 where id = 'd0880001-0000-4000-8000-000000000001';

-- ------------------------------------------------------------ the fence
select throws_ok(
  $$select public.anonymize_auth_user('d0880002-0000-4000-8000-000000000002')$$,
  'P0001', 'ACCOUNT_NOT_DELETED',
  'a live account is refused');

select throws_ok(
  $$select public.anonymize_auth_user('d0880099-0000-4000-8000-000000000099')$$,
  'P0001', 'ACCOUNT_NOT_DELETED',
  'an unknown id is refused');

select throws_ok(
  $$select public.anonymize_auth_user(null)$$,
  '22004', 'USER_ID_REQUIRED',
  'a null id is refused');

select is(
  (select count(*)::int from auth.identities where user_id = 'd0880002-0000-4000-8000-000000000002'),
  1, 'the refused live account keeps its identity');

select is(
  (select count(*)::int from auth.sessions where user_id = 'd0880002-0000-4000-8000-000000000002'),
  1, 'the refused live account keeps its session');

-- ------------------------------------------------------------ the scrub
select is(
  public.anonymize_auth_user('d0880001-0000-4000-8000-000000000001'),
  '{"identities_deleted": 1, "sessions_deleted": 1, "refresh_tokens_deleted": 1, "users_scrubbed": 1}'::jsonb,
  'the scrub reports what it removed');

select is(
  (select count(*)::int from auth.identities where user_id = 'd0880001-0000-4000-8000-000000000001'),
  0, 'identities are gone');

select is(
  (select count(*)::int from auth.sessions where user_id = 'd0880001-0000-4000-8000-000000000001'),
  0, 'sessions are gone');

select is(
  (select count(*)::int from auth.refresh_tokens where user_id = 'd0880001-0000-4000-8000-000000000001'),
  0, 'refresh tokens are gone');

select is(
  (select count(*)::int from auth.one_time_tokens where user_id = 'd0880001-0000-4000-8000-000000000001'),
  0, 'one-time tokens, which name an email address, are gone');

select is(
  (select count(*)::int from auth.users where id = 'd0880001-0000-4000-8000-000000000001'),
  1, 'CRITICAL: the auth.users row stays - the ledger hangs off it');

select is(
  (select count(*)::int from public.profiles where id = 'd0880001-0000-4000-8000-000000000001'),
  1, 'CRITICAL: the profile row stays');

select is(
  (select row(phone, encrypted_password, raw_user_meta_data, recovery_token, email_change)::text
     from auth.users where id = 'd0880001-0000-4000-8000-000000000001'),
  row(null::text, null::text, '{}'::jsonb, ''::text, ''::text)::text,
  'phone, password hash, metadata, tokens and the pending email change are blanked');

select is(
  (select email::text from auth.users where id = 'd0880001-0000-4000-8000-000000000001'),
  'deleted-d0880001-0000-4000-8000-000000000001@deleted.giya.invalid',
  'the placeholder email the admin API step set is left alone');

select ok(
  (select banned_until > now() from auth.users where id = 'd0880001-0000-4000-8000-000000000001'),
  'the ban the admin API step set is left alone');

select lives_ok(
  $$select public.anonymize_auth_user('d0880001-0000-4000-8000-000000000001')$$,
  'running it again is harmless');

select is(
  (select count(*)::int from auth.identities where user_id = 'd0880002-0000-4000-8000-000000000002'),
  1, 'scrubbing one account never touches another');

select * from finish();
rollback;
