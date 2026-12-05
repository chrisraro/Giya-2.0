-- ============================================================================
-- 0084_refuse_suspended_claims.sql
-- Audit 2026-12-05. WRITTEN, NOT APPLIED: MCP writes are disabled, so the owner
-- runs this in the Supabase SQL Editor. Idempotent.
--
-- BLOCK 1  public.claim_reward (0078) is SECURITY DEFINER and granted to
--   authenticated, but never reads profiles.is_suspended; only the TS wrapper
--   (rewards/server/service.ts) does. A suspended consumer could call
--   /rest/v1/rpc/claim_reward directly and spend points + limited stock.
--   Fixed with a BEFORE INSERT trigger on reward_claims rather than a rewrite
--   of the 4 KB money-path function: write_reward_claim is the only writer, a
--   raise here aborts the whole claim transaction (points deduction included),
--   and it also covers any future writer.
--
-- BLOCK 3  pt_consumer_created_idx for the wallet ledger (see block comment).
--
-- BLOCK 2  advisor function_search_path_mutable: private.is_admin, is_staff_of,
--   jwt_biz_role. SECURITY INVOKER and fully qualified, so low risk; pinned so
--   the advisor is clean and a future edit cannot regress.
-- ============================================================================

-- ============================================================ 1. suspended claims
create or replace function private.refuse_suspended_claim()
returns trigger
language plpgsql
set search_path = ''
as $fn$
begin
  if exists (
    select 1 from public.profiles
     where id = new.consumer_id and is_suspended
  ) then
    raise exception using errcode = '42501', message = 'ACCOUNT_SUSPENDED';
  end if;
  return new;
end
$fn$;

revoke all on function private.refuse_suspended_claim() from public, anon, authenticated;

drop trigger if exists reward_claims_refuse_suspended on public.reward_claims;
create trigger reward_claims_refuse_suspended
  before insert on public.reward_claims
  for each row execute function private.refuse_suspended_claim();

-- ============================================================ 2. search_path
alter function private.is_admin() set search_path = '';
alter function private.is_staff_of(uuid, text[]) set search_path = '';
alter function private.jwt_biz_role(uuid) set search_path = '';

-- ============================================================ 3. wallet ledger index
-- listMyLedger (rewards/server/repo.ts) filters consumer_id and sorts by
-- created_at desc with no business filter; pt_consumer_biz_idx (0012) leads
-- with business_id after consumer_id, so it cannot serve that sort.
create index if not exists pt_consumer_created_idx
  on public.points_transactions (consumer_id, created_at desc);
