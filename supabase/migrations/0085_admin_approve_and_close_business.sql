-- ============================================================================
-- 0085_admin_approve_and_close_business.sql
-- WRITTEN, NOT APPLIED: MCP writes are disabled, so the owner runs this in the
-- Supabase SQL Editor. Idempotent (create or replace + restated grants). Adds
-- two functions and changes no table, no existing function and no data.
--
-- BLOCK 1  public.admin_approve_business
--   activate_business (0033) accepts only 'pending_verification' and refuses a
--   tenant with no usable base rule. The admin console needed to approve a
--   draft an admin had created themselves (onboarding route A) and a merchant
--   who had not set a rule yet, so src/features/admin/business-decisions.ts
--   grew a fallback AROUND the RPC: it moved businesses.status through
--   PostgREST (draft -> pending_verification -> active) and inserted a default
--   points_rules row. None of those writes had an audit row and none shared a
--   transaction, so an approval could leave a half-moved tenant and the audit
--   log could not say who put a business in front of customers, or that its
--   earning rule was Giya's default rather than the merchant's choice. That
--   breaks golden rules 3 (audited state changes) and 6 (one transaction).
--
--   This function is the whole approval in one transaction: actor check, row
--   lock, state check, default rule, verification round, status, audit row.
--   activate_business is left exactly as it is: the app keeps calling it until
--   this migration is applied (PGRST202 on the new name is the app's cue), and
--   rpc_activation_smoke.sql still pins its stricter contract.
--
-- BLOCK 2  public.admin_close_business
--   businesses_status_check has allowed 'closed' since 0002 and nothing could
--   set it; 0033 listed it under "what is NOT here". The portal layout already
--   treats 'closed' as the merchant's own end state (portal stays open) and
--   every consumer read filters status = 'active', so the status write IS the
--   feature: the shop disappears from customers and nothing is deleted.
--   Allowed from 'active' only, matching BUSINESS_TRANSITIONS in
--   src/features/businesses/activation/status.ts:
--     * not from 'suspended': closing would hand a sanctioned tenant its portal
--       access back. Reinstate first, then close.
--     * not from 'draft' / 'pending_verification': those were never listed, so
--       there is nothing to take down. Send back or purge instead.
--   There is NO edge out of 'closed' and this migration adds none.
--
-- BLOCK 3  grants. service_role only, restated explicitly: create or replace
--   re-applies Supabase's default EXECUTE grants, which is how 0076 shipped
--   exposed (see 0080 / 0081).
-- ============================================================================

-- ============================================================ 1. approve
create or replace function public.admin_approve_business(
  p_business_id uuid,
  p_actor_id    uuid,
  p_reason      text,
  p_request_id  text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_business      record;
  v_reason        text;
  v_admin_role    text;
  v_round_id      uuid;
  v_rule_id       uuid;
  v_fast_tracked  boolean;
  v_verified_at   timestamptz;
begin
  v_reason := nullif(btrim(coalesce(p_reason, '')), '');
  if v_reason is null then
    raise exception using errcode = 'P0001', message = 'APPROVAL_REASON_REQUIRED';
  end if;
  if p_business_id is null or p_actor_id is null then
    raise exception using errcode = 'P0001', message = 'APPROVAL_INPUT_INVALID';
  end if;

  -- Table truth, as in 0033 and 0081: p_actor_id comes from the service-role
  -- caller, and this is what keeps a future grant mistake survivable. Written
  -- as an allow-list rather than 0033's "<> 'support'" so a role added to
  -- platform_admins_role_check later is refused until someone decides.
  select pa.role into v_admin_role
    from public.platform_admins pa
   where pa.user_id = p_actor_id and pa.is_active = true;
  if v_admin_role is null or v_admin_role not in ('admin', 'super_admin') then
    raise exception using errcode = 'P0001', message = 'APPROVAL_FORBIDDEN';
  end if;

  select b.id, b.status, b.verified_at, b.deleted_at
    into v_business
    from public.businesses b
   where b.id = p_business_id
     for update;
  if not found or v_business.deleted_at is not null then
    raise exception using errcode = 'P0001', message = 'BUSINESS_NOT_FOUND';
  end if;

  -- 'active' is refused, not treated as success: a second approval would write
  -- a second audit row and restamp verified_at. 'suspended' and 'closed' are
  -- refused because approval is not reinstatement.
  if v_business.status not in ('draft', 'pending_verification') then
    raise exception using errcode = 'P0001', message = 'APPROVAL_INVALID_STATE';
  end if;
  v_fast_tracked := (v_business.status = 'draft');

  -- The default the app inserted before this migration: 1 point per PHP 100.
  -- Provisioned ONLY when the tenant has no active base rule at all. Under the
  -- business row lock this cannot race another approval. If a merchant's own
  -- rule commits in between, points_rules_one_base raises unique_violation and
  -- this whole call aborts with nothing written; the admin presses approve
  -- again and the merchant's rule is the one that stands.
  if not exists (
    select 1
      from public.points_rules pr
     where pr.business_id = p_business_id
       and pr.kind = 'base'
       and pr.is_active = true
       and pr.deleted_at is null
  ) then
    insert into public.points_rules
      (business_id, kind, rule_type, rate_centavos_per_point, is_active,
       created_by, updated_by)
    values
      (p_business_id, 'base', 'amount_rate', 10000, true,
       p_actor_id, p_actor_id)
    returning id into v_rule_id;
  end if;

  -- Still unusable means the merchant HAS an active base rule that awards
  -- nothing (0033's "silent-zero shape": amount_rate with a null rate). That is
  -- their configuration; an admin approval does not overwrite it.
  if not private.has_usable_base_rule(p_business_id) then
    raise exception using errcode = 'P0001', message = 'APPROVAL_NO_EARNING_RULE';
  end if;

  v_verified_at := now();

  -- The round, exactly as activate_business (0033) settles it: the newest
  -- pending one is approved. A fast-tracked draft has no pending round, and
  -- none is invented: a business_verifications row is the merchant's own
  -- submission (their note, their registration details) and the owner can read
  -- it. v_round_id stays null and the audit row says 'fast_tracked'.
  update public.business_verifications bv
     set status          = 'approved',
         decision_reason = v_reason,
         decided_by      = p_actor_id,
         decided_at      = v_verified_at,
         updated_by      = p_actor_id
   where bv.id = (
     select bv2.id
       from public.business_verifications bv2
      where bv2.business_id = p_business_id
        and bv2.status = 'pending'
      order by bv2.created_at desc
      limit 1
   )
  returning bv.id into v_round_id;

  update public.businesses b
     set status      = 'active',
         verified_at = v_verified_at,
         updated_by  = p_actor_id
   where b.id = p_business_id;

  -- Same action as 0033 so the audit screen and any report keyed on
  -- 'business.activated' see one kind of event; the two flags are what this
  -- function adds.
  insert into public.audit_logs
    (actor_id, actor_kind, actor_role, business_id, action,
     entity_type, entity_id, before, after, reason, request_id)
  values
    (p_actor_id, 'admin', v_admin_role, p_business_id,
     'business.activated', 'business', p_business_id,
     jsonb_build_object('status', v_business.status, 'verified_at', v_business.verified_at),
     jsonb_build_object('status', 'active', 'verified_at', v_verified_at,
                        'verification_id', v_round_id,
                        'fast_tracked', v_fast_tracked,
                        'rule_provisioned', v_rule_id is not null,
                        'provisioned_rule_id', v_rule_id),
     v_reason, p_request_id);

  return jsonb_build_object(
    'business_id',      p_business_id,
    'status',           'active',
    'verified_at',      v_verified_at,
    'verification_id',  v_round_id,
    'fast_tracked',     v_fast_tracked,
    'rule_provisioned', v_rule_id is not null
  );
end
$fn$;

-- ============================================================ 2. close
create or replace function public.admin_close_business(
  p_business_id uuid,
  p_actor_id    uuid,
  p_reason      text,
  p_request_id  text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_business   record;
  v_reason     text;
  v_admin_role text;
begin
  v_reason := nullif(btrim(coalesce(p_reason, '')), '');
  if v_reason is null then
    raise exception using errcode = 'P0001', message = 'CLOSURE_REASON_REQUIRED';
  end if;
  if p_business_id is null or p_actor_id is null then
    raise exception using errcode = 'P0001', message = 'CLOSURE_INPUT_INVALID';
  end if;

  select pa.role into v_admin_role
    from public.platform_admins pa
   where pa.user_id = p_actor_id and pa.is_active = true;
  if v_admin_role is null or v_admin_role not in ('admin', 'super_admin') then
    raise exception using errcode = 'P0001', message = 'CLOSURE_FORBIDDEN';
  end if;

  select b.id, b.status, b.deleted_at
    into v_business
    from public.businesses b
   where b.id = p_business_id
     for update;
  if not found or v_business.deleted_at is not null then
    raise exception using errcode = 'P0001', message = 'BUSINESS_NOT_FOUND';
  end if;

  -- See the header for why 'suspended', 'draft' and 'pending_verification' are
  -- not sources. An already-closed tenant is refused too, so a double click
  -- cannot write a second 'business.closed' row.
  if v_business.status <> 'active' then
    raise exception using errcode = 'P0001', message = 'CLOSURE_INVALID_STATE';
  end if;

  -- The status and nothing else. verified_at stays (it records that the tenant
  -- WAS verified), deleted_at stays null (closed is not soft-deleted: the owner
  -- still reads their portal), and no ledger, campaign or reward row is touched.
  update public.businesses b
     set status     = 'closed',
         updated_by = p_actor_id
   where b.id = p_business_id;

  insert into public.audit_logs
    (actor_id, actor_kind, actor_role, business_id, action,
     entity_type, entity_id, before, after, reason, request_id)
  values
    (p_actor_id, 'admin', v_admin_role, p_business_id,
     'business.closed', 'business', p_business_id,
     jsonb_build_object('status', v_business.status),
     jsonb_build_object('status', 'closed'),
     v_reason, p_request_id);

  return jsonb_build_object(
    'business_id', p_business_id,
    'status',      'closed'
  );
end
$fn$;

-- ============================================================ 3. grants
revoke all on function public.admin_approve_business(uuid, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.admin_approve_business(uuid, uuid, text, text)
  to service_role;

revoke all on function public.admin_close_business(uuid, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.admin_close_business(uuid, uuid, text, text)
  to service_role;
