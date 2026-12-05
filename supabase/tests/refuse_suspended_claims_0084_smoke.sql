-- ============================================================================
-- refuse_suspended_claims_0084_smoke.sql (pgTAP)
-- Structural checks for 0084. Runs in one transaction and rolls back.
-- ponytail: structural only (trigger attached, search_path pinned, no client
-- execute). A behavioural claim-by-suspended-consumer case needs the full
-- campaign/reward fixture from rpc_loyalty_progression_smoke.sql; add it there
-- if this trigger ever changes.
-- ============================================================================

begin;

set local search_path = public, extensions;

select plan(6);

select has_trigger('public', 'reward_claims', 'reward_claims_refuse_suspended',
  'reward_claims refuses inserts for suspended consumers');

select is(
  (select proconfig from pg_proc where oid = 'private.refuse_suspended_claim()'::regprocedure),
  array['search_path=""'],
  'trigger function pins search_path');

select ok(
  not has_function_privilege('authenticated', 'private.refuse_suspended_claim()', 'execute'),
  'authenticated cannot call the trigger function directly');

select is((select proconfig from pg_proc where oid = 'private.is_admin()'::regprocedure),
  array['search_path=""'], 'is_admin pins search_path');
select is((select proconfig from pg_proc where oid = 'private.is_staff_of(uuid, text[])'::regprocedure),
  array['search_path=""'], 'is_staff_of pins search_path');
select is((select proconfig from pg_proc where oid = 'private.jwt_biz_role(uuid)'::regprocedure),
  array['search_path=""'], 'jwt_biz_role pins search_path');

select * from finish();
rollback;
