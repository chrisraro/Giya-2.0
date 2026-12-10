-- ============================================================================
-- admin_points_adjust_and_email_search_0086_smoke.sql (pgTAP)
-- Smoke tests for 0086:
--   * public.admin_adjust_points - grant matrix, every refusal (and that a
--     refusal writes nothing), a credit (ledger row, 12-month expiry stamp,
--     cached balance, lifetime_points untouched, exactly one admin audit row),
--     the idempotent replay and its mismatch guard, a debit to zero, and the
--     two invariants other functions depend on: ledger sum = cached balance
--     (0056 balance_check) and FIFO remainders (0045 points_lot_remainders).
--   * public.admin_search_consumers_by_email - grant matrix, case-insensitive
--     contains, %, _ and backslash matched literally, the 3-character floor,
--     the limit default, floor and 50 cap, and the (id, email)-only shape.
--
-- Runs entirely inside one transaction and rolls back, auth.users fixtures
-- included (the on_auth_user_created trigger creates profiles + consumers).
-- Execute as a privileged role (postgres) with migrations 0001-0086 applied.
-- Fixture emails are `*0086*@example.com` and are only ever looked up by their
-- own literals, so nothing here can collide with a real row on this project.
-- ============================================================================

begin;

set local search_path = public, extensions;

select plan(50);

-- ---------------------------------------------------------------- fixtures
insert into auth.users (id, aud, role, email, raw_user_meta_data)
values
  ('08600001-0000-4000-8000-000000000001', 'authenticated', 'authenticated',
   'giya-0086-admin@example.com', '{"full_name": "0086 Admin"}'::jsonb),
  ('08600002-0000-4000-8000-000000000002', 'authenticated', 'authenticated',
   'giya-0086-support@example.com', '{"full_name": "0086 Support"}'::jsonb),
  ('08600003-0000-4000-8000-000000000003', 'authenticated', 'authenticated',
   'giya-0086-owner@example.com', '{"full_name": "0086 Owner"}'::jsonb),
  ('08600004-0000-4000-8000-000000000004', 'authenticated', 'authenticated',
   'giya-0086-consumer@example.com', '{"full_name": "0086 Consumer"}'::jsonb),
  ('08600005-0000-4000-8000-000000000005', 'authenticated', 'authenticated',
   'giya-0086-stranger@example.com', '{"full_name": "0086 Stranger"}'::jsonb),
  ('08600006-0000-4000-8000-000000000006', 'authenticated', 'authenticated',
   'giya-0086-former-admin@example.com', '{"full_name": "0086 Former Admin"}'::jsonb),
  ('08600007-0000-4000-8000-000000000007', 'authenticated', 'authenticated',
   'giya-0086-super@example.com', '{"full_name": "0086 Super"}'::jsonb),
  -- Search fixtures. The second is stored mixed-case and differs from the
  -- first by one character exactly where the first has an underscore.
  ('08600011-0000-4000-8000-000000000011', 'authenticated', 'authenticated',
   'smoke0086.ana_reyes@example.com', '{"full_name": "0086 Underscore"}'::jsonb),
  ('08600012-0000-4000-8000-000000000012', 'authenticated', 'authenticated',
   'Smoke0086.AnaXreyes@Example.com', '{"full_name": "0086 Mixed Case"}'::jsonb),
  ('08600013-0000-4000-8000-000000000013', 'authenticated', 'authenticated',
   'smoke0086.fifty%off@example.com', '{"full_name": "0086 Percent"}'::jsonb);

-- 55 addresses sharing one fragment, to prove the 50 cap.
insert into auth.users (id, aud, role, email, raw_user_meta_data)
select gen_random_uuid(), 'authenticated', 'authenticated',
       'cap0086-' || g || '@example.com',
       jsonb_build_object('full_name', '0086 Cap ' || g)
  from generate_series(1, 55) as g;

insert into public.platform_admins (user_id, role, is_active)
values
  ('08600001-0000-4000-8000-000000000001', 'admin', true),
  ('08600002-0000-4000-8000-000000000002', 'support', true),
  ('08600006-0000-4000-8000-000000000006', 'admin', false),
  ('08600007-0000-4000-8000-000000000007', 'super_admin', true);

select set_config('request.jwt.claims',
  '{"sub": "08600003-0000-4000-8000-000000000003", "role": "authenticated"}', true);
set local role authenticated;
select set_config('test.biz',
  (select public.register_business('Adjust Cafe 0086', 'cafe', 'cebu', '86 Ledger St')::text),
  true);
reset role;

-- The consumer holds 100 points from one earn, so the ledger and the cache
-- agree before anything under test runs.
insert into public.business_customers (business_id, consumer_id, points_balance, lifetime_points)
values (current_setting('test.biz')::uuid, '08600004-0000-4000-8000-000000000004', 100, 100);

insert into public.points_transactions
  (business_id, consumer_id, type, points, balance_after, expires_at)
values (current_setting('test.biz')::uuid, '08600004-0000-4000-8000-000000000004',
        'earn', 100, 100, now() + interval '6 months');

-- ---------------------------------------------------------------- grants + shape
select ok(
  not has_function_privilege('anon', 'public.admin_adjust_points(uuid,uuid,integer,text,uuid,text)', 'execute'),
  'anon cannot execute admin_adjust_points');
select ok(
  not has_function_privilege('authenticated', 'public.admin_adjust_points(uuid,uuid,integer,text,uuid,text)', 'execute'),
  'authenticated cannot execute admin_adjust_points');
select ok(
  has_function_privilege('service_role', 'public.admin_adjust_points(uuid,uuid,integer,text,uuid,text)', 'execute'),
  'service_role can execute admin_adjust_points');

select ok(
  not has_function_privilege('anon', 'public.admin_search_consumers_by_email(text,integer)', 'execute'),
  'anon cannot execute admin_search_consumers_by_email');
select ok(
  not has_function_privilege('authenticated', 'public.admin_search_consumers_by_email(text,integer)', 'execute'),
  'authenticated cannot execute admin_search_consumers_by_email');
select ok(
  has_function_privilege('service_role', 'public.admin_search_consumers_by_email(text,integer)', 'execute'),
  'service_role can execute admin_search_consumers_by_email');

select is(
  (select proconfig from pg_proc
    where oid = 'public.admin_adjust_points(uuid,uuid,integer,text,uuid,text)'::regprocedure),
  array['search_path=""'],
  'admin_adjust_points pins search_path');
select is(
  (select proconfig from pg_proc
    where oid = 'public.admin_search_consumers_by_email(text,integer)'::regprocedure),
  array['search_path=""'],
  'admin_search_consumers_by_email pins search_path');
select is(
  (select count(*) from pg_proc
    where oid in ('public.admin_adjust_points(uuid,uuid,integer,text,uuid,text)'::regprocedure,
                  'public.admin_search_consumers_by_email(text,integer)'::regprocedure)
      and prosecdef),
  2::bigint,
  'both functions are security definer');

select ok(
  exists (
    select 1 from pg_indexes
     where schemaname = 'public' and tablename = 'points_transactions'
       and indexname = 'pt_adjust_request_once'
       and indexdef like 'CREATE UNIQUE INDEX%'),
  'the idempotency key is unique on adjust rows');

-- ---------------------------------------------------------------- refusals
select throws_ok(
  $$select public.admin_adjust_points(
      '08600004-0000-4000-8000-000000000004', current_setting('test.biz')::uuid, 50,
      '   ', '08600001-0000-4000-8000-000000000001', 'req-0086-blank-reason')$$,
  'P0001', 'ADJUST_REASON_REQUIRED', 'a blank reason is refused');

select throws_ok(
  $$select public.admin_adjust_points(
      '08600004-0000-4000-8000-000000000004', current_setting('test.biz')::uuid, 0,
      'smoke 0086 zero', '08600001-0000-4000-8000-000000000001', 'req-0086-zero')$$,
  'P0001', 'ADJUST_DELTA_INVALID', 'a zero delta is refused');

select throws_ok(
  $$select public.admin_adjust_points(
      '08600004-0000-4000-8000-000000000004', current_setting('test.biz')::uuid, 100001,
      'smoke 0086 too big', '08600001-0000-4000-8000-000000000001', 'req-0086-big')$$,
  'P0001', 'ADJUST_DELTA_INVALID', 'a delta above +100000 is refused');

select throws_ok(
  $$select public.admin_adjust_points(
      '08600004-0000-4000-8000-000000000004', current_setting('test.biz')::uuid, -100001,
      'smoke 0086 too small', '08600001-0000-4000-8000-000000000001', 'req-0086-small')$$,
  'P0001', 'ADJUST_DELTA_INVALID', 'a delta below -100000 is refused');

select throws_ok(
  $$select public.admin_adjust_points(
      '08600004-0000-4000-8000-000000000004', current_setting('test.biz')::uuid, 50,
      'smoke 0086 no key', '08600001-0000-4000-8000-000000000001', '  ')$$,
  'P0001', 'ADJUST_INPUT_INVALID', 'a blank request id is refused');

select throws_ok(
  $$select public.admin_adjust_points(
      '08600004-0000-4000-8000-000000000004', current_setting('test.biz')::uuid, 50,
      'smoke 0086 support', '08600002-0000-4000-8000-000000000002', 'req-0086-support')$$,
  'P0001', 'ADJUST_FORBIDDEN', 'a support admin is refused');

select throws_ok(
  $$select public.admin_adjust_points(
      '08600004-0000-4000-8000-000000000004', current_setting('test.biz')::uuid, 50,
      'smoke 0086 self credit', '08600004-0000-4000-8000-000000000004', 'req-0086-self')$$,
  'P0001', 'ADJUST_FORBIDDEN', 'an actor who is not a platform admin is refused');

select throws_ok(
  $$select public.admin_adjust_points(
      '08600004-0000-4000-8000-000000000004', current_setting('test.biz')::uuid, 50,
      'smoke 0086 inactive', '08600006-0000-4000-8000-000000000006', 'req-0086-inactive')$$,
  'P0001', 'ADJUST_FORBIDDEN', 'a deactivated admin is refused');

select throws_ok(
  $$select public.admin_adjust_points(
      '08600005-0000-4000-8000-000000000005', current_setting('test.biz')::uuid, 50,
      'smoke 0086 stranger', '08600001-0000-4000-8000-000000000001', 'req-0086-stranger')$$,
  'P0001', 'ADJUST_CUSTOMER_NOT_FOUND', 'a consumer with no record at the business is refused, not created');

select throws_ok(
  $$select public.admin_adjust_points(
      '08600004-0000-4000-8000-000000000004', current_setting('test.biz')::uuid, -101,
      'smoke 0086 overdraw', '08600001-0000-4000-8000-000000000001', 'req-0086-overdraw')$$,
  'P0001', 'ADJUST_INSUFFICIENT_BALANCE', 'a debit below zero is refused, not clamped');

select is(
  (select count(*) from public.points_transactions
    where business_id = current_setting('test.biz')::uuid and type = 'adjust'),
  0::bigint,
  'no refusal wrote a ledger row');
select is(
  (select count(*) from public.audit_logs
    where business_id = current_setting('test.biz')::uuid and action = 'points.adjusted'),
  0::bigint,
  'no refusal wrote an audit row');

-- ---------------------------------------------------------------- credit
select set_config('test.credit',
  public.admin_adjust_points(
    '08600004-0000-4000-8000-000000000004', current_setting('test.biz')::uuid, 50,
    '  smoke 0086 credit  ', '08600001-0000-4000-8000-000000000001', 'req-0086-credit')::text,
  true);

select is(
  current_setting('test.credit')::jsonb - 'transaction_id' - 'expires_at',
  '{"delta": 50, "balance_before": 100, "balance_after": 150, "replayed": false}'::jsonb,
  'a credit reports the balance before and after');

select is(
  (select count(*) from public.points_transactions pt
    where pt.id = (current_setting('test.credit')::jsonb ->> 'transaction_id')::uuid
      and pt.business_id = current_setting('test.biz')::uuid
      and pt.consumer_id = '08600004-0000-4000-8000-000000000004'
      and pt.type = 'adjust' and pt.points = 50 and pt.balance_after = 150
      and pt.adjust_reason = 'smoke 0086 credit'
      and pt.actor_id = '08600001-0000-4000-8000-000000000001'),
  1::bigint,
  'the credit is one adjust row with the trimmed reason and the actor');

select ok(
  (select pt.expires_at = now() + interval '12 months' from public.points_transactions pt
    where pt.id = (current_setting('test.credit')::jsonb ->> 'transaction_id')::uuid),
  'a credit is stamped with the 12-month expiry (0042)');

select ok(
  (select pt.rule_snapshot @> '{"source": "admin", "actor_role": "admin", "cap_state": "uncapped", "request_id": "req-0086-credit"}'::jsonb
     from public.points_transactions pt
    where pt.id = (current_setting('test.credit')::jsonb ->> 'transaction_id')::uuid),
  'the snapshot carries the actor role and the idempotency key');

select is(
  (select points_balance from public.business_customers
    where business_id = current_setting('test.biz')::uuid
      and consumer_id = '08600004-0000-4000-8000-000000000004'),
  150,
  'the cached balance moved with the ledger');
select is(
  (select lifetime_points from public.business_customers
    where business_id = current_setting('test.biz')::uuid
      and consumer_id = '08600004-0000-4000-8000-000000000004'),
  100,
  'lifetime_points is not touched by an adjustment');

select is(
  (select count(*) from public.audit_logs al
    where al.action = 'points.adjusted'
      and al.actor_kind = 'admin' and al.actor_role = 'admin'
      and al.actor_id = '08600001-0000-4000-8000-000000000001'
      and al.business_id = current_setting('test.biz')::uuid
      and al.entity_type = 'consumer'
      and al.entity_id = '08600004-0000-4000-8000-000000000004'
      and al.reason = 'smoke 0086 credit'
      and al.request_id = 'req-0086-credit'
      and al.before = '{"points_balance": 100}'::jsonb
      and (al.after ->> 'points_balance')::integer = 150
      and (al.after ->> 'delta')::integer = 50
      and al.after ->> 'transaction_id' = current_setting('test.credit')::jsonb ->> 'transaction_id'),
  1::bigint,
  'exactly one admin audit row records the balance before and after');

-- ---------------------------------------------------------------- replay
select is(
  public.admin_adjust_points(
    '08600004-0000-4000-8000-000000000004', current_setting('test.biz')::uuid, 50,
    'smoke 0086 credit', '08600001-0000-4000-8000-000000000001', 'req-0086-credit') - 'expires_at',
  (current_setting('test.credit')::jsonb - 'expires_at') || '{"replayed": true}'::jsonb,
  'a repeat of the same request returns the first result, marked replayed');

select is(
  (select count(*) from public.points_transactions
    where business_id = current_setting('test.biz')::uuid and type = 'adjust'),
  1::bigint,
  'the repeat wrote no second ledger row');
select is(
  (select count(*) from public.audit_logs
    where business_id = current_setting('test.biz')::uuid and action = 'points.adjusted'),
  1::bigint,
  'the repeat wrote no second audit row');

select throws_ok(
  $$select public.admin_adjust_points(
      '08600004-0000-4000-8000-000000000004', current_setting('test.biz')::uuid, 75,
      'smoke 0086 credit', '08600001-0000-4000-8000-000000000001', 'req-0086-credit')$$,
  'P0001', 'ADJUST_REQUEST_MISMATCH', 'a reused request id with a different delta is refused');

-- ---------------------------------------------------------------- debit
select set_config('test.debit',
  public.admin_adjust_points(
    '08600004-0000-4000-8000-000000000004', current_setting('test.biz')::uuid, -150,
    'smoke 0086 debit to zero', '08600007-0000-4000-8000-000000000007', 'req-0086-debit')::text,
  true);

select is(
  current_setting('test.debit')::jsonb - 'transaction_id',
  '{"delta": -150, "balance_before": 150, "balance_after": 0, "expires_at": null, "replayed": false}'::jsonb,
  'a super_admin can debit exactly to zero');

select is(
  (select count(*) from public.points_transactions pt
    where pt.id = (current_setting('test.debit')::jsonb ->> 'transaction_id')::uuid
      and pt.points = -150 and pt.balance_after = 0 and pt.expires_at is null),
  1::bigint,
  'a debit row carries no expiry');

select is(
  (select points_balance from public.business_customers
    where business_id = current_setting('test.biz')::uuid
      and consumer_id = '08600004-0000-4000-8000-000000000004'),
  0,
  'the cached balance is zero after the debit');

select is(
  (select sum(points)::integer from public.points_transactions
    where business_id = current_setting('test.biz')::uuid
      and consumer_id = '08600004-0000-4000-8000-000000000004'),
  (select points_balance from public.business_customers
    where business_id = current_setting('test.biz')::uuid
      and consumer_id = '08600004-0000-4000-8000-000000000004'),
  'the ledger sum equals the cached balance (what balance_check compares)');

select is(
  (select coalesce(sum(r.remaining), 0)::integer
     from private.points_lot_remainders(
       current_setting('test.biz')::uuid, '08600004-0000-4000-8000-000000000004') r),
  0,
  'the FIFO engine counts the credit as a lot and the debit as a drain');

-- ---------------------------------------------------------------- email search
select is(
  (select count(*) from public.admin_search_consumers_by_email('SMOKE0086.ANA')),
  2::bigint,
  'the match is contains and case-insensitive on both sides');

select is(
  (select array_agg(id) from public.admin_search_consumers_by_email('smoke0086.ana_r')),
  array['08600011-0000-4000-8000-000000000011'::uuid],
  'an underscore matches itself, not any character');

select is(
  (select array_agg(id) from public.admin_search_consumers_by_email('fifty%off')),
  array['08600013-0000-4000-8000-000000000013'::uuid],
  'a percent sign matches itself');

select is(
  (select count(*) from public.admin_search_consumers_by_email('smoke0086%example')),
  0::bigint,
  'a percent sign is not a wildcard');

select is(
  (select count(*) from public.admin_search_consumers_by_email('smoke0086\')),
  0::bigint,
  'a backslash is matched literally and does not break the pattern');

select is(
  (select count(*) from public.admin_search_consumers_by_email('  sm  ')),
  0::bigint,
  'under three characters returns nothing');

select is(
  (select count(*) from public.admin_search_consumers_by_email(null)),
  0::bigint,
  'a null query returns nothing');

select is(
  (select count(*) from public.admin_search_consumers_by_email('cap0086-', 5)),
  5::bigint,
  'the limit is honoured');

select is(
  (select count(*) from public.admin_search_consumers_by_email('cap0086-', 1000)),
  50::bigint,
  'the limit is capped at 50');

select is(
  (select count(*) from public.admin_search_consumers_by_email('cap0086-', null)),
  20::bigint,
  'a null limit means the default of 20');

select is(
  (select count(*) from public.admin_search_consumers_by_email('cap0086-', 0)),
  1::bigint,
  'a limit below one is raised to one');

select results_eq(
  $$select jsonb_object_keys(to_jsonb(t))::text
      from public.admin_search_consumers_by_email('smoke0086.fifty') t
     order by 1$$,
  $$values ('email'), ('id')$$,
  'only id and email leave auth.users');

select * from finish();
rollback;
