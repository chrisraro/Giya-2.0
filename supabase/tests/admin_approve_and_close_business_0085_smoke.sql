-- ============================================================================
-- admin_approve_and_close_business_0085_smoke.sql (pgTAP)
-- Smoke tests for 0085: public.admin_approve_business and
-- public.admin_close_business.
--
-- THE ASSERTIONS THIS SUITE EXISTS FOR are the audit counts. 0085 replaced an
-- approval that could move a tenant to 'active' and insert its earning rule
-- with no audit row at all, so every success below is followed by "exactly one
-- row, and it says what happened", and every refusal by "and wrote nothing".
--
-- Runs entirely inside one transaction and rolls back. Execute as a privileged
-- role (postgres) against a database with migrations 0001-0085 applied. pgTAP
-- lives in the extensions schema.
--
-- HARD RULE, inherited from rpc_activation_smoke.sql: every fixture id is
-- captured off the RPC that created it, and every count is scoped to a fixture
-- id. This database holds live tenants.
-- ============================================================================

begin;

set local search_path = public, extensions;

select plan(45);

-- ---------------------------------------------------------------- grants
-- All three roles for both functions: Supabase grants service_role EXECUTE by
-- default privilege at CREATE time, and anon/authenticated through PUBLIC, so
-- each row is a separate fact (scripts/sdd/check-grants.sh checks for all six).
select is(
  has_function_privilege('anon', 'public.admin_approve_business(uuid,uuid,text,text)', 'execute'),
  false, 'admin_approve_business is not executable by anon');
select is(
  has_function_privilege('authenticated', 'public.admin_approve_business(uuid,uuid,text,text)', 'execute'),
  false, 'admin_approve_business is not executable by authenticated');
select is(
  has_function_privilege('service_role', 'public.admin_approve_business(uuid,uuid,text,text)', 'execute'),
  true, 'admin_approve_business is executable by service_role');
select is(
  has_function_privilege('anon', 'public.admin_close_business(uuid,uuid,text,text)', 'execute'),
  false, 'admin_close_business is not executable by anon');
select is(
  has_function_privilege('authenticated', 'public.admin_close_business(uuid,uuid,text,text)', 'execute'),
  false, 'admin_close_business is not executable by authenticated');
select is(
  has_function_privilege('service_role', 'public.admin_close_business(uuid,uuid,text,text)', 'execute'),
  true, 'admin_close_business is executable by service_role');

select is(
  (select proconfig from pg_proc
    where oid = 'public.admin_approve_business(uuid,uuid,text,text)'::regprocedure),
  array['search_path=""'], 'admin_approve_business pins search_path');
select is(
  (select proconfig from pg_proc
    where oid = 'public.admin_close_business(uuid,uuid,text,text)'::regprocedure),
  array['search_path=""'], 'admin_close_business pins search_path');

-- ---------------------------------------------------------------- fixtures
-- An admin, a support-role admin (doc 01: read-only everywhere), and one owner
-- of three tenants:
--   biz1  draft, no earning rule at all      -> the fast-track + default rule
--   biz2  submitted for review with a rule   -> the ordinary approval
--   biz3  draft with a half-filled rule      -> the refusal
insert into auth.users (id, aud, role, email, raw_user_meta_data)
values
  ('e1111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated',
   'giya-0085-admin@example.com', '{"full_name": "0085 Admin"}'::jsonb),
  ('e2222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated',
   'giya-0085-support@example.com', '{"full_name": "0085 Support"}'::jsonb),
  ('e3333333-3333-4333-8333-333333333333', 'authenticated', 'authenticated',
   'giya-0085-owner@example.com', '{"full_name": "0085 Owner"}'::jsonb);

insert into public.platform_admins (user_id, role, is_active)
values
  ('e1111111-1111-4111-8111-111111111111', 'admin', true),
  ('e2222222-2222-4222-8222-222222222222', 'support', true);

select set_config('request.jwt.claims',
  '{"sub": "e3333333-3333-4333-8333-333333333333", "role": "authenticated"}', true);
set local role authenticated;
select set_config('test.biz1',
  (select public.register_business('Approve Suite Draft', 'cafe', 'cebu', '1 Audit Row')::text), true);
select set_config('test.biz2',
  (select public.register_business('Approve Suite Pending', 'cafe', 'cebu', '2 Audit Row')::text), true);
select set_config('test.biz3',
  (select public.register_business('Approve Suite Half Rule', 'cafe', 'cebu', '3 Audit Row')::text), true);
reset role;

insert into public.points_rules
  (business_id, campaign_id, kind, rule_type, rate_centavos_per_point, rounding, is_active)
values
  (current_setting('test.biz2')::uuid, null, 'base', 'amount_rate', 5000, 'floor', true),
  -- 0033's "silent-zero shape": passes every table constraint, awards nothing.
  (current_setting('test.biz3')::uuid, null, 'base', 'amount_rate', null, 'floor', true);

select set_config('test.sub2',
  (public.submit_business_for_review(
     current_setting('test.biz2')::uuid,
     'e3333333-3333-4333-8333-333333333333',
     'Permits attached.', 'req-0085-submit'))::text, true);

-- ============================================================ approve: guards
select throws_ok(
  format($$select public.admin_approve_business(%L::uuid, %L::uuid, '   ')$$,
         current_setting('test.biz1'), 'e1111111-1111-4111-8111-111111111111'),
  'P0001', 'APPROVAL_REASON_REQUIRED',
  'a blank reason is refused before anything is read');

select throws_ok(
  format($$select public.admin_approve_business(%L::uuid, %L::uuid, 'looks fine')$$,
         current_setting('test.biz1'), 'e2222222-2222-4222-8222-222222222222'),
  'P0001', 'APPROVAL_FORBIDDEN',
  'the support role is refused (doc 01: support never mutates)');

select throws_ok(
  format($$select public.admin_approve_business(%L::uuid, %L::uuid, 'looks fine')$$,
         current_setting('test.biz1'), 'e3333333-3333-4333-8333-333333333333'),
  'P0001', 'APPROVAL_FORBIDDEN',
  'the tenant''s own owner is not a platform admin and is refused');

select throws_ok(
  $$select public.admin_approve_business('00000000-0000-4000-8000-000000000085'::uuid,
      'e1111111-1111-4111-8111-111111111111'::uuid, 'looks fine')$$,
  'P0001', 'BUSINESS_NOT_FOUND',
  'an unknown business is refused by name, not by a null dereference');

select is(
  (select status from public.businesses where id = current_setting('test.biz1')::uuid),
  'draft', 'none of the refusals moved the tenant');

-- ============================================================ approve: fast-track
select set_config('test.app1',
  (public.admin_approve_business(
     current_setting('test.biz1')::uuid,
     'e1111111-1111-4111-8111-111111111111',
     '  Admin-created shop, owner verified by phone.  ',
     'req-0085-approve-1'))::text, true);

select is(
  (select status from public.businesses where id = current_setting('test.biz1')::uuid),
  'active', 'A DRAFT IS APPROVED IN ONE CALL: the tenant is live');
select ok(
  (select verified_at is not null from public.businesses
    where id = current_setting('test.biz1')::uuid),
  'verified_at is stamped');

select is(
  (select count(*)::int from public.points_rules
    where business_id = current_setting('test.biz1')::uuid
      and kind = 'base' and rule_type = 'amount_rate'
      and rate_centavos_per_point = 10000
      and is_active and deleted_at is null
      and created_by = 'e1111111-1111-4111-8111-111111111111'),
  1, 'the default rule (1 point per PHP 100) was provisioned, attributed to the admin');
select ok(
  private.has_usable_base_rule(current_setting('test.biz1')::uuid),
  'and it is a rule the points engine can use');

select is(
  (select count(*)::int from public.business_verifications
    where business_id = current_setting('test.biz1')::uuid),
  0, 'no verification round is invented for a tenant that never submitted one');

select is(
  (select count(*)::int from public.audit_logs
    where entity_id = current_setting('test.biz1')::uuid
      and action = 'business.activated'),
  1, 'EXACTLY ONE audit row for the approval');
select is(
  (select jsonb_build_object(
            'actor_kind', actor_kind, 'actor_role', actor_role,
            'actor', actor_id, 'reason', reason, 'request_id', request_id,
            'before_status', before->>'status',
            'fast_tracked', after->'fast_tracked',
            'rule_provisioned', after->'rule_provisioned',
            'has_rule_id', (after->>'provisioned_rule_id') is not null,
            'round', after->'verification_id')
     from public.audit_logs
    where entity_id = current_setting('test.biz1')::uuid
      and action = 'business.activated'),
  jsonb_build_object(
    'actor_kind', 'admin', 'actor_role', 'admin',
    'actor', 'e1111111-1111-4111-8111-111111111111',
    'reason', 'Admin-created shop, owner verified by phone.',
    'request_id', 'req-0085-approve-1',
    'before_status', 'draft',
    'fast_tracked', true, 'rule_provisioned', true, 'has_rule_id', true,
    'round', null),
  'and it records the admin, the trimmed reason, the fast-track and the provisioned rule');

select is(
  (current_setting('test.app1')::jsonb) - 'verified_at' - 'business_id',
  jsonb_build_object('status', 'active', 'verification_id', null,
                     'fast_tracked', true, 'rule_provisioned', true),
  'the return value carries the same two flags');

select throws_ok(
  format($$select public.admin_approve_business(%L::uuid, %L::uuid, 'approving again')$$,
         current_setting('test.biz1'), 'e1111111-1111-4111-8111-111111111111'),
  'P0001', 'APPROVAL_INVALID_STATE',
  'an already-active tenant is refused rather than approved twice');
select is(
  (select count(*)::int from public.audit_logs
    where entity_id = current_setting('test.biz1')::uuid
      and action = 'business.activated'),
  1, 'and the refusal wrote no second audit row');

-- ============================================================ approve: ordinary
select lives_ok(
  format($$select public.admin_approve_business(%L::uuid, %L::uuid, 'Permit matches the registry.', 'req-0085-approve-2')$$,
         current_setting('test.biz2'), 'e1111111-1111-4111-8111-111111111111'),
  'a tenant awaiting review is approved');

select is(
  (select status from public.businesses where id = current_setting('test.biz2')::uuid),
  'active', 'and is live');
select is(
  (select jsonb_build_object('status', status, 'reason', decision_reason, 'by', decided_by)
     from public.business_verifications
    where id = (current_setting('test.sub2')::jsonb->>'verification_id')::uuid),
  jsonb_build_object('status', 'approved', 'reason', 'Permit matches the registry.',
                     'by', 'e1111111-1111-4111-8111-111111111111'),
  'its pending round is settled exactly as activate_business (0033) settles it');
select is(
  (select array_agg(rate_centavos_per_point) from public.points_rules
    where business_id = current_setting('test.biz2')::uuid and deleted_at is null),
  array[5000], 'the merchant''s own rule is left alone: no default is added beside it');
select is(
  (select jsonb_build_object('fast_tracked', after->'fast_tracked',
                             'rule_provisioned', after->'rule_provisioned',
                             'round', after->>'verification_id',
                             'before_status', before->>'status')
     from public.audit_logs
    where entity_id = current_setting('test.biz2')::uuid
      and action = 'business.activated'),
  jsonb_build_object('fast_tracked', false, 'rule_provisioned', false,
                     'round', current_setting('test.sub2')::jsonb->>'verification_id',
                     'before_status', 'pending_verification'),
  'one audit row, saying this was neither fast-tracked nor given a default rule');

-- ============================================================ approve: half-filled rule
select throws_ok(
  format($$select public.admin_approve_business(%L::uuid, %L::uuid, 'approving')$$,
         current_setting('test.biz3'), 'e1111111-1111-4111-8111-111111111111'),
  'P0001', 'APPROVAL_NO_EARNING_RULE',
  'a tenant whose own active base rule awards nothing is refused, not overwritten');
select is(
  (select status from public.businesses where id = current_setting('test.biz3')::uuid),
  'draft', 'the refusal left the tenant in draft');
select is(
  (select count(*)::int from public.points_rules
    where business_id = current_setting('test.biz3')::uuid),
  1, 'left its one rule as the merchant wrote it');
select is(
  (select count(*)::int from public.audit_logs
    where entity_id = current_setting('test.biz3')::uuid
      and action = 'business.activated'),
  0, 'and wrote no audit row for an approval that did not happen');

-- ============================================================ close: guards
select throws_ok(
  format($$select public.admin_close_business(%L::uuid, %L::uuid, '')$$,
         current_setting('test.biz1'), 'e1111111-1111-4111-8111-111111111111'),
  'P0001', 'CLOSURE_REASON_REQUIRED',
  'closing needs a reason');

select throws_ok(
  format($$select public.admin_close_business(%L::uuid, %L::uuid, 'shop shut')$$,
         current_setting('test.biz1'), 'e2222222-2222-4222-8222-222222222222'),
  'P0001', 'CLOSURE_FORBIDDEN',
  'the support role cannot close a business');

select throws_ok(
  $$select public.admin_close_business('00000000-0000-4000-8000-000000000085'::uuid,
      'e1111111-1111-4111-8111-111111111111'::uuid, 'shop shut')$$,
  'P0001', 'BUSINESS_NOT_FOUND',
  'an unknown business cannot be closed');

select throws_ok(
  format($$select public.admin_close_business(%L::uuid, %L::uuid, 'shop shut')$$,
         current_setting('test.biz3'), 'e1111111-1111-4111-8111-111111111111'),
  'P0001', 'CLOSURE_INVALID_STATE',
  'a draft was never listed, so there is nothing to close');

-- A suspended tenant: closing would restore the owner's portal access. There is
-- no suspension RPC yet, so the fixture is written directly (postgres).
update public.businesses set status = 'suspended'
 where id = current_setting('test.biz2')::uuid;
select throws_ok(
  format($$select public.admin_close_business(%L::uuid, %L::uuid, 'shop shut')$$,
         current_setting('test.biz2'), 'e1111111-1111-4111-8111-111111111111'),
  'P0001', 'CLOSURE_INVALID_STATE',
  'a suspended tenant cannot be closed out of its sanction');
select throws_ok(
  format($$select public.admin_approve_business(%L::uuid, %L::uuid, 'approving')$$,
         current_setting('test.biz2'), 'e1111111-1111-4111-8111-111111111111'),
  'P0001', 'APPROVAL_INVALID_STATE',
  'and approval is not a way to reinstate it either');

-- ============================================================ close: success
select set_config('test.cls1',
  (public.admin_close_business(
     current_setting('test.biz1')::uuid,
     'e1111111-1111-4111-8111-111111111111',
     'Owner confirmed the shop has shut.',
     'req-0085-close-1'))::text, true);

select is(
  (select jsonb_build_object('status', status, 'verified', verified_at is not null,
                             'deleted', deleted_at is not null)
     from public.businesses where id = current_setting('test.biz1')::uuid),
  jsonb_build_object('status', 'closed', 'verified', true, 'deleted', false),
  'AN ACTIVE TENANT IS CLOSED: status only, still verified, not soft-deleted');

select is(
  (select count(*)::int from public.points_rules
    where business_id = current_setting('test.biz1')::uuid and deleted_at is null),
  1, 'closing deletes nothing: the earning rule is still there');

select is(
  (select jsonb_build_object('n', count(*), 'kind', min(actor_kind), 'role', min(actor_role),
                             'reason', min(reason), 'request_id', min(request_id),
                             'before', min(before->>'status'), 'after', min(after->>'status'))
     from public.audit_logs
    where entity_id = current_setting('test.biz1')::uuid
      and action = 'business.closed'),
  jsonb_build_object('n', 1, 'kind', 'admin', 'role', 'admin',
                     'reason', 'Owner confirmed the shop has shut.',
                     'request_id', 'req-0085-close-1',
                     'before', 'active', 'after', 'closed'),
  'EXACTLY ONE business.closed audit row, with the admin, the reason and both states');

select is(
  current_setting('test.cls1')::jsonb->>'status', 'closed',
  'the return value reports the new status');

-- ============================================================ closed is terminal
select throws_ok(
  format($$select public.admin_close_business(%L::uuid, %L::uuid, 'closing again')$$,
         current_setting('test.biz1'), 'e1111111-1111-4111-8111-111111111111'),
  'P0001', 'CLOSURE_INVALID_STATE',
  'a closed tenant cannot be closed twice');
select throws_ok(
  format($$select public.admin_approve_business(%L::uuid, %L::uuid, 'reopening')$$,
         current_setting('test.biz1'), 'e1111111-1111-4111-8111-111111111111'),
  'P0001', 'APPROVAL_INVALID_STATE',
  'and cannot be reopened by approving it: there is no edge out of closed');
select is(
  (select count(*)::int from public.audit_logs
    where entity_id = current_setting('test.biz1')::uuid
      and action in ('business.activated', 'business.closed')),
  2, 'the refused repeats wrote nothing: one activation and one closure on record');

select * from finish();
rollback;
