-- ============================================================================
-- 0087_invite_token_and_document_delete_guards.sql
-- Two access-control holes from the 2026-12 audit. WRITTEN, NOT APPLIED: the
-- owner runs this in the Supabase SQL Editor. Forward-only, idempotent (revoke /
-- grant, create or replace, drop policy if exists, create index if not exists).
-- Both findings were confirmed against the live catalog (zlfxfzlnklqhajacngxf)
-- on 2026-12-10 before this was written.
--
-- BLOCK 1  business_staff.invite_token (0002). FINDING: anon and authenticated
--   hold Supabase's default table-level SELECT, and business_staff_tenant_select
--   admits every ACTIVE member of a tenant (owner, manager, marketing, staff).
--   So a cashier's own session can read invite_token for every pending invite
--   in the business, a manager or founding-owner invite included. The token is
--   the whole credential on /invite/[token]: it stands in for a session the way
--   a password-reset token does. Today the accept action also requires the
--   signed-in account to BE the invited user_id, so a stolen token does not by
--   itself grant the role, but that is one application check standing between
--   a cashier and an owner seat, and the token also unlocks the invite preview
--   (business, role, invited email) for anyone holding it.
--   FIX: column privileges. Table-level SELECT is revoked and re-granted on
--   every column EXCEPT invite_token. No client role can read the token at all;
--   RLS is unchanged. service_role (every invite write, preview and accept in
--   businesses/staff/server/service.ts) and supabase_auth_admin (the access
--   token hook) keep their own grants and are untouched.
--   anon gets the same token-less column list rather than nothing: it has no
--   policy on this table and sees zero rows either way, and a narrower change
--   cannot turn a quiet empty result somewhere into a permission error.
--   CONSEQUENCES:
--   (a) `select *` on business_staff through a client session is a 42501 from
--       now on. The one session read that named the token, loadRoster, was
--       changed to an explicit token-less list before this migration; every
--       other session read in src/ already names its columns.
--   (b) A column added to business_staff later is NOT readable by clients until
--       a migration grants it. That is the safe default for this table; add the
--       grant in the same migration as the column.
--   (c) Nothing in the UI shows or copies an invite link (the email is the only
--       carrier), so no owner/manager read path is needed.
--
-- BLOCK 2  business-documents objects (0079). FINDING:
--   business_docs_objects_staff_delete lets an owner or manager delete any
--   object under their tenant prefix at any time. Once the business is
--   pending_verification that leaves the admin reviewing an application whose
--   business_documents rows point at files that are gone. The ROW side is
--   already closed and stays closed: authenticated holds only INSERT and SELECT
--   on public.business_documents (0083 revoked UPDATE, DELETE was never
--   granted) and there is no UPDATE or DELETE policy; storage.objects has no
--   UPDATE policy for this bucket, so replace-in-place does not exist either.
--   The smoke test pins all of that.
--   FIX: the DELETE policy additionally asks
--   private.business_document_object_deletable(name), which refuses an object
--   that a business_documents row points at unless that row's business is
--   still 'draft'.
--     draft                 deletable. The owner is still preparing, or the
--                           round was rejected and sent back.
--     pending_verification  locked. An admin is reading these files.
--     active, suspended,    locked. They are the record the approval was made
--     closed                on. A merchant can still ADD a newer document in
--                           any status (insert is untouched); taking one down
--                           is a service-role action (purge_business, support).
--   An object NO row points at stays deletable in every status. That is the
--   upload action's compensating cleanup (object first, row second, object
--   removed if the row write fails, see onboarding/actions.ts), which runs on
--   the merchant's session and must keep working during review. It cannot be
--   used to unlock a submitted document: a client can neither delete nor
--   update the row that references it.
--   The helper is SECURITY DEFINER so the answer is table truth and does not
--   depend on which business_documents / businesses rows the caller's own RLS
--   happens to show (a soft-deleted row still locks its object).
-- ============================================================================

-- ============================================================ 1. invite_token
-- A table-level revoke also clears any column-level SELECT grants, so the
-- column list below is the complete client audience afterwards.
revoke select on public.business_staff from anon, authenticated;

grant select (
  id, business_id, user_id, role, status, invited_email, invite_expires_at,
  created_at, updated_at, created_by, updated_by
) on public.business_staff to anon, authenticated;

-- ============================================================ 2. document delete
-- Serves the lookup below: one probe per object a client tries to delete.
create index if not exists bd_storage_path_idx
  on public.business_documents (storage_path);

create or replace function private.business_document_object_deletable(object_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $fn$
  select not exists (
    select 1
      from public.business_documents d
      join public.businesses b on b.id = d.business_id
     where d.storage_path = object_name
       and b.status <> 'draft'
  )
$fn$;

-- private has no default grants, so this is the whole audience: the policy
-- below is evaluated as the caller and needs execute. Same shape as
-- private.is_active_staff (0010).
revoke all on function private.business_document_object_deletable(text) from public, anon;
grant execute on function private.business_document_object_deletable(text) to authenticated;

-- 0079's predicate, unchanged, plus the lock. See 0079 for why the tenant
-- segment goes through CASE before the uuid cast.
drop policy if exists business_docs_objects_staff_delete on storage.objects;
create policy business_docs_objects_staff_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'business-documents'
    and private.is_active_staff(
      case
        when (storage.foldername(name))[1] ~
             '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        then ((storage.foldername(name))[1])::uuid
      end,
      array['owner', 'manager']
    )
    and private.business_document_object_deletable(name)
  );
