-- ============================================================================
-- push_subscriptions_0092_smoke.sql (pgTAP)
-- Structural checks for 0092. Runs in one transaction and rolls back.
-- Structural only: RLS on, the two owner policies, the grants (in particular
-- that no client role can insert, update or read the keys) and the constraints
-- the sender relies on. Row-level behaviour under a user JWT is covered by the
-- policies' shape, which is the same `user_id = auth.uid()` as user_devices.
-- ============================================================================

begin;

set local search_path = public, extensions;

select plan(22);

select has_table('public', 'push_subscriptions', 'push_subscriptions exists');
select has_table('public', 'push_deliveries', 'push_deliveries exists');

select ok((select relrowsecurity from pg_class where oid = 'public.push_subscriptions'::regclass),
  'RLS is enabled on push_subscriptions');
select ok((select relrowsecurity from pg_class where oid = 'public.push_deliveries'::regclass),
  'RLS is enabled on push_deliveries');

select policies_are('public', 'push_subscriptions',
  array['push_subscriptions_owner_select', 'push_subscriptions_owner_delete'],
  'a user can only read and delete their own subscriptions');
select policies_are('public', 'push_deliveries', array[]::text[],
  'push_deliveries has no client policy at all');

select col_is_unique('public', 'push_subscriptions', 'endpoint', 'an endpoint is registered once');
select fk_ok('public', 'push_subscriptions', 'user_id', 'public', 'profiles', 'id');
select col_is_pk('public', 'push_deliveries', array['notification_id', 'subscription_id'],
  'one ledger row per notification and subscription');

-- Grants: anon gets nothing.
select ok(not has_table_privilege('anon', 'public.push_subscriptions', 'select'),
  'anon cannot read subscriptions');
select ok(not has_table_privilege('anon', 'public.push_subscriptions', 'insert'),
  'anon cannot insert subscriptions');

-- authenticated: delete own, read the non-secret columns, nothing else.
select ok(has_table_privilege('authenticated', 'public.push_subscriptions', 'delete'),
  'authenticated may delete (RLS narrows it to their own)');
select ok(not has_table_privilege('authenticated', 'public.push_subscriptions', 'insert'),
  'authenticated cannot insert: registration is a server write');
select ok(not has_table_privilege('authenticated', 'public.push_subscriptions', 'update'),
  'authenticated cannot update: an endpoint changes owner only on the server');
select ok(has_column_privilege('authenticated', 'public.push_subscriptions', 'endpoint', 'select'),
  'authenticated may read the endpoint column');
select ok(not has_column_privilege('authenticated', 'public.push_subscriptions', 'p256dh', 'select'),
  'authenticated cannot read the p256dh key');
select ok(not has_column_privilege('authenticated', 'public.push_subscriptions', 'auth', 'select'),
  'authenticated cannot read the auth secret');

select ok(not has_table_privilege('authenticated', 'public.push_deliveries', 'select'),
  'authenticated cannot read the delivery ledger');
select ok(not has_table_privilege('anon', 'public.push_deliveries', 'select'),
  'anon cannot read the delivery ledger');

select ok(has_table_privilege('service_role', 'public.push_subscriptions', 'insert'),
  'service_role registers subscriptions');
select ok(has_table_privilege('service_role', 'public.push_deliveries', 'insert'),
  'service_role writes the delivery ledger');

-- The endpoint check: https only. Read from the catalog rather than by a
-- failing insert, which would need a profiles row to exist.
select ok(
  exists (
    select 1 from pg_constraint
     where conrelid = 'public.push_subscriptions'::regclass
       and contype = 'c'
       and pg_get_constraintdef(oid) like '%^https://%'
  ),
  'the endpoint must be https');

select * from finish();
rollback;
