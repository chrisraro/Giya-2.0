-- ============================================================================
-- 0088_account_deletion_identity_scrub.sql
-- Finishes "delete my account" (doc 15 "Privacy (RA 10173)") on the Auth side.
-- WRITTEN, NOT APPLIED: MCP writes are disabled, so the owner runs this in the
-- Supabase SQL Editor. Idempotent. The app works before it is applied (see the
-- last paragraph).
--
-- WHAT WAS LEFT BEHIND. Account deletion (src/features/account/server/
-- delete-account.ts) anonymizes public.profiles, then calls the Auth admin API
-- to replace the email with a placeholder, ban the user and null the keys of
-- raw_user_meta_data. It cannot delete the auth.users row: profiles cascades
-- from it and the append-only points ledger hangs off profiles (0002, 0012).
-- Everything else in the auth schema survived, and for a Google or Facebook
-- account that is the personal part:
--   * auth.identities    the provider's user id, the provider's email, and
--                        identity_data (name, picture URL, email again).
--   * auth.users         phone and the pending phone/email change values, the
--                        password hash, the one-time tokens.
--   * auth.one_time_tokens.relates_to   an email address or phone number.
--   * auth.flow_state    the provider's access and refresh tokens.
--   * auth.sessions / auth.refresh_tokens   live logins. The ban refuses a
--                        refresh, and the app signs the caller out, but that
--                        sign-out is best effort and covers one browser's view.
--
-- BLOCK 1  public.anonymize_auth_user(p_user_id). SECURITY DEFINER because the
--   auth schema is not reachable through PostgREST at all, service_role
--   included. Checked on the live database before writing this: the role that
--   will own the function (the SQL Editor runs as `postgres`, which owns every
--   other definer function here) has DELETE on auth.identities, auth.sessions,
--   auth.refresh_tokens, auth.mfa_factors, auth.one_time_tokens and
--   auth.flow_state, and UPDATE on auth.users.
--
--   The alternative was the admin API's deleteUser(id, shouldSoftDelete=true).
--   Rejected: it is GoTrue's own soft delete, which rewrites the email this
--   flow has just set to a placeholder and stamps auth.users.deleted_at, and
--   what it does to identities is GoTrue's decision per version rather than
--   something this repo can pin with a test. Unlinking identities one by one
--   through the admin API refuses to remove a user's last identity.
--
--   IT REFUSES A LIVE ACCOUNT. The function only acts when
--   profiles.deleted_at is set, which only the deletion flow writes. A wrong id
--   passed by a future caller raises ACCOUNT_NOT_DELETED instead of logging a
--   real person out and unlinking their Google account.
--
--   The auth.users ROW STAYS, and so do email, banned_until and
--   raw_app_meta_data: the first two are what the admin API step just set, and
--   app metadata holds provider names and authorization claims, not personal
--   data.
--
--   Text columns are set to '' and not NULL. GoTrue scans them into Go strings
--   and fails on NULL; '' is also what its own defaults use, and the partial
--   unique indexes on the token columns ignore it.
--
-- BLOCK 2  backfill. Any account deleted BEFORE this migration was applied
--   went through the app's fallback, which completes the deletion and logs
--   that the identity scrub was skipped. This scrubs them. Zero such accounts
--   existed on 2026-12-10. It only touches accounts that are both soft-deleted
--   and banned, which is exactly the state the deletion flow leaves.
--
-- BEFORE THIS IS APPLIED the app's call gets PGRST202 (function not found),
-- finishes the deletion without the scrub, and logs it at error level
-- (delete-account-deps.ts, `anonymizeAuthUser`).
-- ============================================================================

-- ============================================================ 1. the scrub
create or replace function public.anonymize_auth_user(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_identities integer;
  v_sessions integer;
  v_refresh_tokens integer;
  v_users integer;
  v_table text;
begin
  if p_user_id is null then
    raise exception using errcode = '22004', message = 'USER_ID_REQUIRED';
  end if;

  -- The fence. See the header: only an account the deletion flow has already
  -- soft-deleted may be scrubbed.
  if not exists (
    select 1 from public.profiles
     where id = p_user_id and deleted_at is not null
  ) then
    raise exception using errcode = 'P0001', message = 'ACCOUNT_NOT_DELETED';
  end if;

  delete from auth.identities where user_id = p_user_id;
  get diagnostics v_identities = row_count;

  -- refresh_tokens.user_id is varchar, not uuid. Deleted before sessions so the
  -- count is this statement's own rather than whatever a cascade left.
  delete from auth.refresh_tokens where user_id = p_user_id::text;
  get diagnostics v_refresh_tokens = row_count;

  delete from auth.sessions where user_id = p_user_id;
  get diagnostics v_sessions = row_count;

  delete from auth.mfa_factors where user_id = p_user_id;
  delete from auth.one_time_tokens where user_id = p_user_id;
  delete from auth.flow_state where user_id = p_user_id;

  -- The newer user-keyed auth tables (passkeys, OAuth-server grants, MFA
  -- recovery codes). All empty on 2026-12-10, but a feature switched on in the
  -- dashboard later would start filling them. Guarded with to_regclass because
  -- which of them exist depends on the GoTrue version; every one is keyed on a
  -- uuid user_id (live-verified).
  for v_table in
    select unnest(array['webauthn_credentials', 'webauthn_challenges',
                        'oauth_consents', 'oauth_authorizations',
                        'mfa_recovery_code_sets'])
  loop
    if to_regclass('auth.' || v_table) is not null then
      execute format('delete from auth.%I where user_id = $1', v_table) using p_user_id;
    end if;
  end loop;

  update auth.users
     set phone = null,
         phone_confirmed_at = null,
         phone_change = '',
         phone_change_token = '',
         phone_change_sent_at = null,
         email_change = '',
         email_change_token_new = '',
         email_change_token_current = '',
         email_change_confirm_status = 0,
         email_change_sent_at = null,
         confirmation_token = '',
         recovery_token = '',
         reauthentication_token = '',
         -- Nothing can sign in as a banned user, so the hash is only a
         -- derivative of something the person chose. Gone with the rest.
         encrypted_password = null,
         -- The admin API step nulls the keys it can see; this is the guarantee,
         -- and it covers a key written between that read and this statement.
         raw_user_meta_data = '{}'::jsonb,
         updated_at = now()
   where id = p_user_id;
  get diagnostics v_users = row_count;

  return jsonb_build_object(
    'identities_deleted', v_identities,
    'sessions_deleted', v_sessions,
    'refresh_tokens_deleted', v_refresh_tokens,
    'users_scrubbed', v_users
  );
end
$fn$;

-- create or replace re-applies Supabase's default PUBLIC and service_role
-- execute grants (0081 block 3 is the incident), so both are restated.
revoke all on function public.anonymize_auth_user(uuid) from public, anon, authenticated;
grant execute on function public.anonymize_auth_user(uuid) to service_role;

-- ============================================================ 2. backfill
-- A DO block, so it runs once at migrate time. Re-running the migration is
-- harmless: the scrub of an already-scrubbed account changes nothing.
do $backfill$
declare
  v_user record;
begin
  for v_user in
    select p.id
      from public.profiles p
      join auth.users u on u.id = p.id
     where p.deleted_at is not null
       and u.banned_until is not null
       and u.banned_until > now()
  loop
    perform public.anonymize_auth_user(v_user.id);
  end loop;
end
$backfill$;
