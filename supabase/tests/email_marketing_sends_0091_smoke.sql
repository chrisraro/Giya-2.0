-- ============================================================================
-- email_marketing_sends_0091_smoke.sql (pgTAP)
-- Smoke tests for 0091: the consent record, email_campaigns, the per-recipient
-- idempotency key on notifications, and the four RPCs.
--
-- THE ASSERTIONS THIS SUITE EXISTS FOR:
--   * who is in the audience (opted in AND confirmed AND not suspended), and
--     that the merchant-facing count and the send agree;
--   * one campaign cannot hold two rows for one recipient (23505);
--   * the third send in seven days is refused in the database;
--   * the kill switch refuses the send and writes nothing;
--   * unsubscribe is idempotent and leaves a timestamped record.
--
-- Runs entirely inside one transaction and rolls back. Execute as a privileged
-- role (postgres) against a database with migrations 0001-0091 applied. pgTAP
-- lives in the extensions schema.
--
-- Every fixture id is fixed or captured off the call that created it, and
-- every count is scoped to a fixture id. This database holds live tenants.
-- The flag row is set explicitly below and restored by the rollback.
-- ============================================================================

begin;

set local search_path = public, extensions;

select plan(65);

-- ---------------------------------------------------------------- grants
-- All three roles for every public function (scripts/sdd/check-grants.sh).
select is(has_function_privilege('anon', 'public.send_email_campaign(uuid,text,text,text)', 'execute'),
  false, 'send_email_campaign is not executable by anon');
select is(has_function_privilege('authenticated', 'public.send_email_campaign(uuid,text,text,text)', 'execute'),
  true, 'send_email_campaign is executable by authenticated (it authorizes inside)');
select is(has_function_privilege('service_role', 'public.send_email_campaign(uuid,text,text,text)', 'execute'),
  false, 'send_email_campaign is not executable by service_role (it needs a real actor)');

select is(has_function_privilege('anon', 'public.email_campaign_audience_count(uuid)', 'execute'),
  false, 'email_campaign_audience_count is not executable by anon');
select is(has_function_privilege('authenticated', 'public.email_campaign_audience_count(uuid)', 'execute'),
  true, 'email_campaign_audience_count is executable by authenticated');
select is(has_function_privilege('service_role', 'public.email_campaign_audience_count(uuid)', 'execute'),
  false, 'email_campaign_audience_count is not executable by service_role');

select is(has_function_privilege('anon', 'public.email_campaign_summaries(uuid)', 'execute'),
  false, 'email_campaign_summaries is not executable by anon');
select is(has_function_privilege('authenticated', 'public.email_campaign_summaries(uuid)', 'execute'),
  true, 'email_campaign_summaries is executable by authenticated');
select is(has_function_privilege('service_role', 'public.email_campaign_summaries(uuid)', 'execute'),
  false, 'email_campaign_summaries is not executable by service_role');

select is(has_function_privilege('anon', 'public.unsubscribe_marketing(uuid)', 'execute'),
  false, 'unsubscribe_marketing is not executable by anon');
select is(has_function_privilege('authenticated', 'public.unsubscribe_marketing(uuid)', 'execute'),
  false, 'unsubscribe_marketing is not executable by authenticated');
select is(has_function_privilege('service_role', 'public.unsubscribe_marketing(uuid)', 'execute'),
  true, 'unsubscribe_marketing is executable by service_role only');

-- The audience returns account ids: no client role and not even service_role.
select is(has_function_privilege('authenticated', 'private.email_campaign_audience(uuid)', 'execute'),
  false, 'the audience helper is not executable by authenticated');
select is(has_function_privilege('service_role', 'private.email_campaign_audience(uuid)', 'execute'),
  false, 'the audience helper is not executable by service_role');

select is((select proconfig from pg_proc where oid = 'public.send_email_campaign(uuid,text,text,text)'::regprocedure),
  array['search_path=""'], 'send_email_campaign pins search_path');
select is((select proconfig from pg_proc where oid = 'public.email_campaign_audience_count(uuid)'::regprocedure),
  array['search_path=""'], 'email_campaign_audience_count pins search_path');
select is((select proconfig from pg_proc where oid = 'public.email_campaign_summaries(uuid)'::regprocedure),
  array['search_path=""'], 'email_campaign_summaries pins search_path');
select is((select proconfig from pg_proc where oid = 'public.unsubscribe_marketing(uuid)'::regprocedure),
  array['search_path=""'], 'unsubscribe_marketing pins search_path');
select is((select proconfig from pg_proc where oid = 'private.email_campaign_audience(uuid)'::regprocedure),
  array['search_path=""'], 'the audience helper pins search_path');
select is((select proconfig from pg_proc where oid = 'private.record_marketing_consent()'::regprocedure),
  array['search_path=""'], 'the consent trigger function pins search_path');

-- ---------------------------------------------------------------- tables
select is((select relrowsecurity from pg_class where oid = 'public.email_campaigns'::regclass),
  true, 'email_campaigns has RLS enabled');
select is((select relrowsecurity from pg_class where oid = 'public.marketing_consent_events'::regclass),
  true, 'marketing_consent_events has RLS enabled');
select is(has_table_privilege('authenticated', 'public.email_campaigns', 'insert'),
  false, 'a client cannot insert an email campaign directly');
select is(has_table_privilege('anon', 'public.email_campaigns', 'select'),
  false, 'anon cannot read email campaigns');
select is(has_table_privilege('authenticated', 'public.marketing_consent_events', 'insert'),
  false, 'a client cannot write its own consent record');
select is(has_table_privilege('service_role', 'public.marketing_consent_events', 'update'),
  false, 'not even service_role can edit the consent record');
select ok(exists (select 1 from public.feature_flags where key = 'email_marketing'),
  'the email_marketing flag row exists');

-- ---------------------------------------------------------------- fixtures
-- An owner, a cashier, and four customers of one shop:
--   a  opted in, confirmed address            -> the only recipient
--   b  opted in, address never confirmed      -> excluded
--   c  confirmed, never opted in              -> excluded
--   d  opted in, confirmed, suspended         -> excluded
insert into auth.users (id, aud, role, email, email_confirmed_at, raw_user_meta_data)
values
  ('91000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated',
   'giya-0091-owner@example.com', now(), '{"full_name": "0091 Owner"}'::jsonb),
  ('91000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated',
   'giya-0091-cashier@example.com', now(), '{"full_name": "0091 Cashier"}'::jsonb),
  ('91000000-0000-4000-8000-00000000000a', 'authenticated', 'authenticated',
   'giya-0091-a@example.com', now(), '{"full_name": "0091 A"}'::jsonb),
  ('91000000-0000-4000-8000-00000000000b', 'authenticated', 'authenticated',
   'giya-0091-b@example.com', null, '{"full_name": "0091 B"}'::jsonb),
  ('91000000-0000-4000-8000-00000000000c', 'authenticated', 'authenticated',
   'giya-0091-c@example.com', now(), '{"full_name": "0091 C"}'::jsonb),
  ('91000000-0000-4000-8000-00000000000d', 'authenticated', 'authenticated',
   'giya-0091-d@example.com', now(), '{"full_name": "0091 D"}'::jsonb);

-- auth.uid() reads this setting whatever the session role is, so the suite
-- stays on the privileged role and only changes who the caller claims to be.
select set_config('request.jwt.claims',
  '{"sub": "91000000-0000-4000-8000-000000000001", "role": "authenticated"}', true);
select set_config('test.biz',
  (select public.register_business('Mail Suite Cafe 0091', 'cafe', 'cebu', '1 Mail Row')::text), true);

insert into public.business_staff (business_id, user_id, role, status)
values (current_setting('test.biz')::uuid, '91000000-0000-4000-8000-000000000002', 'staff', 'active');

insert into public.business_customers (business_id, consumer_id)
values
  (current_setting('test.biz')::uuid, '91000000-0000-4000-8000-00000000000a'),
  (current_setting('test.biz')::uuid, '91000000-0000-4000-8000-00000000000b'),
  (current_setting('test.biz')::uuid, '91000000-0000-4000-8000-00000000000c'),
  (current_setting('test.biz')::uuid, '91000000-0000-4000-8000-00000000000d');

-- ============================================================ consent record
select is(
  (select count(*)::int from public.marketing_consent_events
    where user_id = '91000000-0000-4000-8000-00000000000a'),
  0, 'a new account has no consent event (the opt-in is off by default)');

update public.consumers set marketing_opt_in = true
 where id in ('91000000-0000-4000-8000-00000000000a',
              '91000000-0000-4000-8000-00000000000b',
              '91000000-0000-4000-8000-00000000000d');
update public.profiles set is_suspended = true
 where id = '91000000-0000-4000-8000-00000000000d';

select is(
  (select count(*)::int from public.marketing_consent_events
    where user_id = '91000000-0000-4000-8000-00000000000a'
      and opted_in and source = 'settings' and created_at is not null),
  1, 'turning the preference on records one timestamped opt-in event');

select throws_ok(
  $$update public.marketing_consent_events set opted_in = false
     where user_id = '91000000-0000-4000-8000-00000000000a'$$,
  'P0001', 'marketing_consent_events is append-only (consent record)',
  'the consent record cannot be edited');

-- ============================================================ send: guards
update public.feature_flags set is_enabled = false where key = 'email_marketing';
update public.businesses set status = 'active' where id = current_setting('test.biz')::uuid;

select throws_ok(
  format($$select public.send_email_campaign(%L::uuid, 'Hello', 'Come by this week.', 'req-0091-guard')$$,
         current_setting('test.biz')),
  'P0001', 'EMAIL_MARKETING_DISABLED',
  'with the kill switch off the send is refused');

update public.feature_flags set is_enabled = true where key = 'email_marketing';

select set_config('request.jwt.claims',
  '{"sub": "91000000-0000-4000-8000-000000000002", "role": "authenticated"}', true);
select throws_ok(
  format($$select public.send_email_campaign(%L::uuid, 'Hello', 'Come by this week.', 'req-0091-guard')$$,
         current_setting('test.biz')),
  '42501', 'FORBIDDEN', 'a cashier cannot send');
select throws_ok(
  format($$select public.email_campaign_audience_count(%L::uuid)$$, current_setting('test.biz')),
  '42501', 'FORBIDDEN', 'a cashier cannot read the audience size');
select throws_ok(
  format($$select * from public.email_campaign_summaries(%L::uuid)$$, current_setting('test.biz')),
  '42501', 'FORBIDDEN', 'a cashier cannot read the sent list');

select set_config('request.jwt.claims',
  '{"sub": "91000000-0000-4000-8000-000000000001", "role": "authenticated"}', true);

update public.businesses set status = 'draft' where id = current_setting('test.biz')::uuid;
select throws_ok(
  format($$select public.send_email_campaign(%L::uuid, 'Hello', 'Come by this week.', 'req-0091-guard')$$,
         current_setting('test.biz')),
  'P0001', 'BUSINESS_NOT_ACTIVE', 'a business that is not active cannot send');
update public.businesses set status = 'active' where id = current_setting('test.biz')::uuid;

select throws_ok(
  format($$select public.send_email_campaign(%L::uuid, %L, 'Come by this week.', 'req-0091-guard')$$,
         current_setting('test.biz'), repeat('x', 121)),
  'P0001', 'INVALID_SUBJECT', 'a subject over 120 characters is refused');
select throws_ok(
  format($$select public.send_email_campaign(%L::uuid, 'Hello', %L, 'req-0091-guard')$$,
         current_setting('test.biz'), repeat('x', 2001)),
  'P0001', 'INVALID_BODY', 'a body over 2000 characters is refused');

select is(
  (select count(*)::int from public.email_campaigns where business_id = current_setting('test.biz')::uuid),
  0, 'none of the refusals created a campaign');

-- ============================================================ send: audience
select is(
  public.email_campaign_audience_count(current_setting('test.biz')::uuid),
  1, 'the audience is the one opted-in, confirmed, unsuspended customer');

select set_config('test.c1',
  (public.send_email_campaign(current_setting('test.biz')::uuid, '  Hello  ', 'Come by this week.',
     'req-0091-send-1'))->>'campaign_id', true);

select is(
  (select recipient_count from public.email_campaigns where id = current_setting('test.c1')::uuid),
  1, 'the campaign records one recipient');
select is(
  (select subject from public.email_campaigns where id = current_setting('test.c1')::uuid),
  'Hello', 'the subject is stored trimmed');
select is(
  (select array_agg(user_id::text) from public.notifications
    where email_campaign_id = current_setting('test.c1')::uuid),
  array['91000000-0000-4000-8000-00000000000a'],
  'exactly one recipient row, and it is the opted-in customer');
select is(
  (select kind || '/' || channel || '/' || status from public.notifications
    where email_campaign_id = current_setting('test.c1')::uuid),
  'campaign_push/email/pending', 'the row is a pending marketing email');
select is(
  (select count(*)::int from public.audit_logs
    where entity_type = 'email_campaign' and entity_id = current_setting('test.c1')::uuid
      and action = 'email_campaign.sent'
      and actor_id = '91000000-0000-4000-8000-000000000001'
      and business_id = current_setting('test.biz')::uuid
      and (after->>'recipient_count')::int = 1),
  1, 'the send wrote one audit row: who, which business, how many');

-- THE idempotency key: a second row for the same campaign and recipient.
select throws_ok(
  format($$insert into public.notifications
             (user_id, business_id, kind, channel, status, title, body, email_campaign_id)
           values ('91000000-0000-4000-8000-00000000000a', %L::uuid, 'campaign_push', 'email',
                   'pending', 'Hello', 'Again', %L::uuid)$$,
         current_setting('test.biz'), current_setting('test.c1')),
  '23505', null, 'one campaign cannot hold two rows for one recipient');

select throws_ok(
  $$insert into public.notifications (user_id, kind, channel, status, title, body)
    values ('91000000-0000-4000-8000-00000000000a', 'campaign_push', 'email', 'pending', 'x', 'y')$$,
  '23514', null, 'a marketing row without a campaign is refused');

select is(
  (select queued from public.email_campaign_summaries(current_setting('test.biz')::uuid)
    where id = current_setting('test.c1')::uuid),
  1, 'the sent list shows one queued email');

select throws_ok(
  format($$update public.email_campaigns set body = 'Edited' where id = %L::uuid$$,
         current_setting('test.c1')),
  'P0001', 'email_campaigns is immutable (the message is what was sent)',
  'a sent campaign cannot be edited');

-- ============================================================ send: replay
-- A double click: the same request id again. One campaign, one email each.
select is(
  (public.send_email_campaign(current_setting('test.biz')::uuid, 'Hello', 'Come by this week.',
     'req-0091-send-1'))->>'campaign_id',
  current_setting('test.c1'),
  'the same request id returns the first campaign');
select is(
  (public.send_email_campaign(current_setting('test.biz')::uuid, 'Hello', 'Come by this week.',
     'req-0091-send-1'))->>'replay',
  'true', 'and says it is a replay');
select is(
  (select count(*)::int from public.email_campaigns where business_id = current_setting('test.biz')::uuid),
  1, 'the replays created no second campaign');
select is(
  (select count(*)::int from public.notifications
    where email_campaign_id = current_setting('test.c1')::uuid),
  1, 'the replays created no second recipient row');
select is(
  (select count(*)::int from public.audit_logs
    where entity_type = 'email_campaign' and business_id = current_setting('test.biz')::uuid),
  1, 'the replays wrote no second audit row');
select throws_ok(
  format($$select public.send_email_campaign(%L::uuid, 'Hello', 'Come by this week.', '  ')$$,
         current_setting('test.biz')),
  'P0001', 'INVALID_REQUEST_ID', 'a send without a request id is refused');
select throws_ok(
  format($$insert into public.email_campaigns (business_id, subject, body, recipient_count, request_id)
           values (%L::uuid, 'Dup', 'Dup', 1, 'req-0091-send-1')$$, current_setting('test.biz')),
  '23505', null, 'the database itself refuses a second campaign for one request id');

-- ============================================================ send: weekly limit
select lives_ok(
  format($$select public.send_email_campaign(%L::uuid, 'Second', 'Second this week.', 'req-0091-send-2')$$,
         current_setting('test.biz')),
  'a second send in the same week is allowed');
select throws_ok(
  format($$select public.send_email_campaign(%L::uuid, 'Third', 'Third this week.', 'req-0091-send-3')$$,
         current_setting('test.biz')),
  'P0001', 'EMAIL_CAMPAIGN_LIMIT', 'the third send in seven days is refused');
select is(
  (select count(*)::int from public.email_campaigns where business_id = current_setting('test.biz')::uuid),
  2, 'the refused send created nothing');

-- ============================================================ unsubscribe
select lives_ok(
  $$select public.unsubscribe_marketing('91000000-0000-4000-8000-00000000000a'::uuid)$$,
  'unsubscribe runs');
select is(
  (select marketing_opt_in from public.consumers where id = '91000000-0000-4000-8000-00000000000a'),
  false, 'unsubscribe turns the marketing preference off');
select lives_ok(
  $$select public.unsubscribe_marketing('91000000-0000-4000-8000-00000000000a'::uuid)$$,
  'unsubscribing twice is not an error');
select is(
  (select count(*)::int from public.marketing_consent_events
    where user_id = '91000000-0000-4000-8000-00000000000a'
      and not opted_in and source = 'unsubscribe_link'),
  1, 'the two unsubscribes left exactly one opt-out event, sourced to the link');
select throws_ok(
  $$insert into public.marketing_consent_events (user_id, opted_in, source)
    values ('91000000-0000-4000-8000-00000000000a', true, 'signup')$$,
  '23514', null, 'there is no signup consent source, because nothing could write one');
select lives_ok(
  $$select public.unsubscribe_marketing('00000000-0000-4000-8000-000000000091'::uuid)$$,
  'an id that matches no account behaves the same as one that does');
select is(
  public.email_campaign_audience_count(current_setting('test.biz')::uuid),
  0, 'after unsubscribing, the customer is out of the audience');

select * from finish();
rollback;
