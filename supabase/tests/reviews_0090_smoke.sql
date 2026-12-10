-- ============================================================================
-- reviews_0090_smoke.sql (pgTAP)
-- Smoke tests for 0090: the reviews table and its fences, the rating columns on
-- businesses, and the grants on every function the migration adds.
--
-- Structure and grants first, then one small tenant (an owner, a consumer who
-- signed up without a name, an admin, one approved receipt with its earn row)
-- for the three behaviours a review found wrong in the first draft and that
-- must not regress: an email's local part is never published as a name, a
-- delete-then-re-post is an edit (same created_at, same window, same reply and
-- report, still hidden if it was hidden), and a suspended owner cannot reply
-- or report. The wider behaviour (the average under edit / hide / delete, the
-- audit rows) was exercised against an in-memory Postgres with stubbed tables
-- when the migration was written.
--
-- Runs in one transaction and rolls back. Execute as a privileged role
-- (postgres) with migrations 0001-0090 applied. pgTAP lives in `extensions`.
-- Every fixture row is addressed by its own id, captured off the statement
-- that created it; nothing is looked up by name.
-- ============================================================================

begin;

set local search_path = public, extensions;

select plan(69);

-- ---------------------------------------------------------------- structure
select has_table('public', 'reviews', 'reviews table exists');
select ok(
  (select relrowsecurity from pg_class where oid = 'public.reviews'::regclass),
  'RLS is enabled on reviews');
select policies_are('public', 'reviews',
  array['reviews_author_select', 'reviews_staff_select', 'reviews_admin_select'],
  'reviews has exactly the three select policies and no write policy');
select col_is_unique('public', 'reviews', array['business_id', 'consumer_id'],
  'one review per consumer per business');
select has_column('public', 'businesses', 'rating_avg', 'businesses.rating_avg exists');
select has_column('public', 'businesses', 'rating_count', 'businesses.rating_count exists');
select has_trigger('public', 'reviews', 'reviews_refresh_business_rating',
  'the rating is maintained by a trigger on reviews');
select has_trigger('public', 'reviews', 'touch_reviews', 'updated_at is maintained');

-- ---------------------------------------------------------------- table grants
select ok(not has_table_privilege('anon', 'public.reviews', 'select'),
  'anon cannot select from reviews (the public read is list_business_reviews)');
select ok(not has_table_privilege('authenticated', 'public.reviews', 'insert'),
  'authenticated cannot insert into reviews');
select ok(not has_table_privilege('authenticated', 'public.reviews', 'update'),
  'authenticated cannot update reviews');
select ok(not has_table_privilege('authenticated', 'public.reviews', 'delete'),
  'authenticated cannot delete from reviews');
select ok(has_column_privilege('authenticated', 'public.reviews', 'rating', 'select'),
  'authenticated can select the granted columns');
select ok(not has_column_privilege('authenticated', 'public.reviews', 'flagged_reason', 'select'),
  'authenticated cannot read the merchant''s report');
select ok(not has_column_privilege('authenticated', 'public.reviews', 'removed_reason', 'select'),
  'authenticated cannot read the admin''s removal note');
-- The default ACL gives service_role every table privilege; 0090 revokes all
-- and grants back the four it uses.
select ok(not has_table_privilege('service_role', 'public.reviews', 'truncate'),
  'service_role cannot truncate reviews');
select ok(not has_table_privilege('service_role', 'public.reviews', 'references'),
  'service_role holds no REFERENCES on reviews');
select ok(not has_table_privilege('service_role', 'public.reviews', 'trigger'),
  'service_role holds no TRIGGER on reviews');
select ok(has_table_privilege('service_role', 'public.reviews', 'update'),
  'service_role can update reviews (account deletion)');
select ok(has_column_privilege('anon', 'public.businesses', 'rating_avg', 'select'),
  'anon can read the average beside the rest of the public business row');

-- ---------------------------------------------------------------- search_path
select is((select proconfig from pg_proc where oid = 'private.refresh_business_rating()'::regprocedure),
  array['search_path=""'], 'refresh_business_rating pins search_path');
select is((select proconfig from pg_proc where oid = 'private.review_block_reason(uuid, uuid)'::regprocedure),
  array['search_path=""'], 'review_block_reason pins search_path');
select is((select proconfig from pg_proc where oid = 'public.submit_review(uuid, integer, text)'::regprocedure),
  array['search_path=""'], 'submit_review pins search_path');
select is((select proconfig from pg_proc where oid = 'public.delete_my_review(uuid)'::regprocedure),
  array['search_path=""'], 'delete_my_review pins search_path');
select is((select proconfig from pg_proc where oid = 'public.my_review_state(uuid)'::regprocedure),
  array['search_path=""'], 'my_review_state pins search_path');
select is((select proconfig from pg_proc where oid = 'public.list_business_reviews(uuid, integer, timestamptz, uuid)'::regprocedure),
  array['search_path=""'], 'list_business_reviews pins search_path');
select is((select proconfig from pg_proc where oid = 'public.list_reviews_for_business(uuid, integer, timestamptz, uuid)'::regprocedure),
  array['search_path=""'], 'list_reviews_for_business pins search_path');
select is((select proconfig from pg_proc where oid = 'public.reply_to_review(uuid, text)'::regprocedure),
  array['search_path=""'], 'reply_to_review pins search_path');
select is((select proconfig from pg_proc where oid = 'public.report_review(uuid, text)'::regprocedure),
  array['search_path=""'], 'report_review pins search_path');
select is((select proconfig from pg_proc where oid = 'public.admin_moderate_review(uuid, uuid, text, text, text)'::regprocedure),
  array['search_path=""'], 'admin_moderate_review pins search_path');

-- ---------------------------------------------------------------- function grants
-- Every public function, every role (scripts/sdd/check-grants.sh).
select ok(not has_function_privilege('anon', 'public.submit_review(uuid, integer, text)', 'execute'),
  'anon cannot submit a review');
select ok(has_function_privilege('authenticated', 'public.submit_review(uuid, integer, text)', 'execute'),
  'authenticated can submit a review');
select ok(not has_function_privilege('service_role', 'public.submit_review(uuid, integer, text)', 'execute'),
  'service_role has no use for submit_review');

select ok(not has_function_privilege('anon', 'public.delete_my_review(uuid)', 'execute'),
  'anon cannot delete a review');
select ok(has_function_privilege('authenticated', 'public.delete_my_review(uuid)', 'execute'),
  'authenticated can delete their own review');
select ok(not has_function_privilege('service_role', 'public.delete_my_review(uuid)', 'execute'),
  'service_role has no use for delete_my_review');

select ok(not has_function_privilege('anon', 'public.my_review_state(uuid)', 'execute'),
  'anon cannot read a review state');
select ok(has_function_privilege('authenticated', 'public.my_review_state(uuid)', 'execute'),
  'authenticated can read their own review state');
select ok(not has_function_privilege('service_role', 'public.my_review_state(uuid)', 'execute'),
  'service_role has no use for my_review_state');

select ok(has_function_privilege('anon', 'public.list_business_reviews(uuid, integer, timestamptz, uuid)', 'execute'),
  'anon can read published reviews');
select ok(has_function_privilege('authenticated', 'public.list_business_reviews(uuid, integer, timestamptz, uuid)', 'execute'),
  'authenticated can read published reviews');
select ok(has_function_privilege('service_role', 'public.list_business_reviews(uuid, integer, timestamptz, uuid)', 'execute'),
  'service_role can read published reviews');

select ok(not has_function_privilege('anon', 'public.list_reviews_for_business(uuid, integer, timestamptz, uuid)', 'execute'),
  'anon cannot read the portal list');
select ok(has_function_privilege('authenticated', 'public.list_reviews_for_business(uuid, integer, timestamptz, uuid)', 'execute'),
  'authenticated can call the portal list (membership is checked inside)');
select ok(not has_function_privilege('service_role', 'public.list_reviews_for_business(uuid, integer, timestamptz, uuid)', 'execute'),
  'service_role has no use for the portal list');

select ok(not has_function_privilege('anon', 'public.reply_to_review(uuid, text)', 'execute'),
  'anon cannot reply');
select ok(has_function_privilege('authenticated', 'public.reply_to_review(uuid, text)', 'execute'),
  'authenticated can call reply (membership is checked inside)');
select ok(not has_function_privilege('service_role', 'public.reply_to_review(uuid, text)', 'execute'),
  'service_role has no use for reply_to_review');

select ok(not has_function_privilege('anon', 'public.report_review(uuid, text)', 'execute'),
  'anon cannot report');
select ok(has_function_privilege('authenticated', 'public.report_review(uuid, text)', 'execute'),
  'authenticated can call report (membership is checked inside)');
select ok(not has_function_privilege('service_role', 'public.report_review(uuid, text)', 'execute'),
  'service_role has no use for report_review');

select ok(not has_function_privilege('anon', 'public.admin_moderate_review(uuid, uuid, text, text, text)', 'execute'),
  'anon cannot moderate');
select ok(not has_function_privilege('authenticated', 'public.admin_moderate_review(uuid, uuid, text, text, text)', 'execute'),
  'authenticated cannot moderate');
select ok(has_function_privilege('service_role', 'public.admin_moderate_review(uuid, uuid, text, text, text)', 'execute'),
  'service_role can moderate');

-- ---------------------------------------------------------------- refusals
-- A real signed-in consumer (0003's trigger creates the profile and consumer
-- rows), asking about a business id that does not exist.
insert into auth.users (id, aud, role, email, raw_user_meta_data)
values ('e9090909-9090-4090-8090-909090909090', 'authenticated', 'authenticated',
        'giya-reviews-smoke@example.com', '{"full_name": "Reviews Smoke"}'::jsonb);

select set_config('request.jwt.claims',
  '{"sub": "e9090909-9090-4090-8090-909090909090", "role": "authenticated"}', true);
set local role authenticated;

select throws_ok(
  $$ select public.submit_review('e0000000-0000-4000-8000-000000000001'::uuid, 5, 'x') $$,
  'P0001', 'REVIEW_BUSINESS_NOT_FOUND',
  'a review of a business that is not listed is refused in the database');

reset role;
set local role anon;

select is(
  public.list_business_reviews('e0000000-0000-4000-8000-000000000001'::uuid)->>'rating_count',
  '0',
  'an unknown business reads as no reviews, to a signed-out caller');

reset role;

-- ---------------------------------------------------------------- published name
select is(private.review_display_name('juan.cruz', 'Juan.Cruz@gmail.com'), 'Giya member',
  'a display name that is the email local part is never published');
select is(private.review_display_name('juan@gmail.com', 'other@example.com'), 'Giya member',
  'a display name containing @ is never published');
select is(private.review_display_name('   ', 'juan@gmail.com'), 'Giya member',
  'a blank display name reads Giya member');
select is(private.review_display_name('Juan Dela Cruz', 'juan.cruz@gmail.com'), 'Juan',
  'a real name is published as its first word');
select is(private.review_display_name('Juan', null), 'Juan',
  'an account with no email on file keeps its first word');

-- ---------------------------------------------------------------- tenant fixture
-- The consumer has NO full_name, so 0003's trigger stores the email's local
-- part as the display name: the exact row the leak came from.
insert into auth.users (id, aud, role, email, raw_user_meta_data)
values
  ('e9191919-9191-4191-8191-919191919191', 'authenticated', 'authenticated', 'giya.reviews.nameless@example.com', '{}'::jsonb),
  ('e9292929-9292-4292-8292-929292929292', 'authenticated', 'authenticated', 'giya-reviews-owner@example.com',
   '{"full_name": "Reviews Owner"}'::jsonb),
  ('e9393939-9393-4393-8393-939393939393', 'authenticated', 'authenticated', 'giya-reviews-admin@example.com',
   '{"full_name": "Reviews Admin"}'::jsonb);

insert into public.platform_admins (user_id, role, is_active)
values ('e9393939-9393-4393-8393-939393939393', 'admin', true);

select set_config('request.jwt.claims',
  '{"sub": "e9292929-9292-4292-8292-929292929292", "role": "authenticated"}', true);
set local role authenticated;
select set_config('test.rbiz',
  (select public.register_business('Reviews Smoke Cafe 0090', 'cafe', 'cebu', '90 Review Road')::text),
  true);
reset role;

-- Listed, so it can be reviewed. Written directly: this suite is not about the
-- activation lifecycle (rpc_activation_smoke.sql is).
update public.businesses set status = 'active' where id = current_setting('test.rbiz')::uuid;

with ins as (
  insert into public.receipts
    (business_id, user_id, status, image_path, image_hash, sha256,
     receipt_date, total_centavos)
  values (current_setting('test.rbiz')::uuid, 'e9191919-9191-4191-8191-919191919191', 'approved',
          'e9191919-9191-4191-8191-919191919191/reviews-1.jpg', 'e9e9e9e9e9e90090',
          'giya-reviews-smoke-sha-00000000000000000000000000000000000000001',
          now() - interval '1 day', 25000)
  returning id
)
select set_config('test.rrc', (select id::text from ins), true);

-- The evidence submit_review looks for: an earn row that came from a receipt.
insert into public.points_transactions
  (business_id, consumer_id, type, points, balance_after, receipt_id)
values (current_setting('test.rbiz')::uuid, 'e9191919-9191-4191-8191-919191919191', 'earn', 250, 250,
        current_setting('test.rrc')::uuid);

-- ---------------------------------------------------------------- name leak
select set_config('request.jwt.claims',
  '{"sub": "e9191919-9191-4191-8191-919191919191", "role": "authenticated"}', true);
set local role authenticated;
select lives_ok(
  $$ select public.submit_review(current_setting('test.rbiz')::uuid, 4, 'Masarap') $$,
  'a consumer with an earn row from a receipt can review');
reset role;

set local role anon;
select is(
  public.list_business_reviews(current_setting('test.rbiz')::uuid)->'items'->0->>'reviewer_name',
  'Giya member',
  'CRITICAL: a signup with no name is published as Giya member, not as its email local part');
reset role;

select set_config('test.rid',
  (select id::text from public.reviews
    where business_id = current_setting('test.rbiz')::uuid and consumer_id = 'e9191919-9191-4191-8191-919191919191'),
  true);
select set_config('test.rcreated',
  (select created_at::text from public.reviews where id = current_setting('test.rid')::uuid), true);

-- ---------------------------------------------------------------- suspended staff
-- The owner replies and reports while in good standing (the re-post assertion
-- below needs both on the row), then is suspended and refused.
select set_config('request.jwt.claims',
  '{"sub": "e9292929-9292-4292-8292-929292929292", "role": "authenticated"}', true);
set local role authenticated;
select public.reply_to_review(current_setting('test.rid')::uuid, 'Salamat po');
select public.report_review(current_setting('test.rid')::uuid, 'Smoke test report');
reset role;

update public.profiles set is_suspended = true where id = 'e9292929-9292-4292-8292-929292929292';
select set_config('request.jwt.claims',
  '{"sub": "e9292929-9292-4292-8292-929292929292", "role": "authenticated"}', true);
set local role authenticated;
select throws_ok(
  $$ select public.reply_to_review(current_setting('test.rid')::uuid, 'While suspended') $$,
  'P0001', 'REVIEW_ACTOR_SUSPENDED',
  'a suspended owner cannot reply, even with an active business_staff row');
select throws_ok(
  $$ select public.report_review(current_setting('test.rid')::uuid, 'While suspended') $$,
  'P0001', 'REVIEW_ACTOR_SUSPENDED',
  'a suspended owner cannot report');
reset role;
update public.profiles set is_suspended = false where id = 'e9292929-9292-4292-8292-929292929292';

-- ---------------------------------------------------------------- delete, re-post
select set_config('request.jwt.claims',
  '{"sub": "e9191919-9191-4191-8191-919191919191", "role": "authenticated"}', true);
set local role authenticated;
select public.delete_my_review(current_setting('test.rbiz')::uuid);
select public.submit_review(current_setting('test.rbiz')::uuid, 5, 'Posted again');
reset role;

select ok(
  (select r.created_at::text = current_setting('test.rcreated')
          and r.edited_at is not null
          and r.deleted_at is null
          and r.rating = 5
          and r.reply_text = 'Salamat po'
          and r.flagged_reason = 'Smoke test report'
          and r.status = 'published'
     from public.reviews r where r.id = current_setting('test.rid')::uuid),
  'CRITICAL: a re-post is an edit: same row and created_at, edited_at set, reply and open report kept');

-- Hidden by an admin, then deleted and re-posted by its author: still hidden.
select public.admin_moderate_review(
  current_setting('test.rid')::uuid, 'e9393939-9393-4393-8393-939393939393'::uuid, 'hide', 'Smoke test: hide');
select set_config('request.jwt.claims',
  '{"sub": "e9191919-9191-4191-8191-919191919191", "role": "authenticated"}', true);
set local role authenticated;
select public.delete_my_review(current_setting('test.rbiz')::uuid);
select public.submit_review(current_setting('test.rbiz')::uuid, 5, 'Trying to come back');
reset role;

select is(
  (select r.status from public.reviews r where r.id = current_setting('test.rid')::uuid),
  'removed',
  'CRITICAL: an admin-hidden review stays hidden through delete and re-post');

-- Past the window (measured from the ORIGINAL created_at), a delete then a
-- re-post is refused exactly as an edit would be.
update public.reviews set created_at = now() - interval '31 days'
 where id = current_setting('test.rid')::uuid;
select set_config('request.jwt.claims',
  '{"sub": "e9191919-9191-4191-8191-919191919191", "role": "authenticated"}', true);
set local role authenticated;
select public.delete_my_review(current_setting('test.rbiz')::uuid);
select throws_ok(
  $$ select public.submit_review(current_setting('test.rbiz')::uuid, 1, 'Past the window') $$,
  'P0001', 'REVIEW_EDIT_WINDOW_CLOSED',
  'CRITICAL: delete then re-post cannot get around the 30-day edit window');
select is(
  public.my_review_state(current_setting('test.rbiz')::uuid)->>'block_reason',
  'WINDOW_CLOSED',
  'my_review_state says the window closed, so the page offers no form');
reset role;

select * from finish();
rollback;
