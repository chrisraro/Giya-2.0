-- ============================================================================
-- 0091_email_marketing_sends.sql
-- Email marketing sends (roadmap "email marketing sends", doc 32 section 11.1
-- "Email campaigns", doc 39 `notify.email` [V1 marketing], doc 42 "Resend").
-- WRITTEN, NOT APPLIED: MCP writes are disabled, so the owner runs this in the
-- Supabase SQL Editor after 0084-0090. The app is built to run WITHOUT it: the
-- merchant screen reads the `email_marketing` flag this file seeds, and a
-- missing row reads as off ("not available yet", nothing queued).
--
-- WHAT THIS ADDS
--   1. feature flag `email_marketing`, seeded OFF. The kill switch. The send
--      RPC re-reads it inside its own transaction, so the 30s flag cache in
--      src/lib/flags.ts is a convenience and never the control.
--   2. marketing_consent_events: an append-only, timestamped record of every
--      change to consumers.marketing_opt_in, written by a trigger so no code
--      path (settings screen, unsubscribe link, a future one) can change the
--      preference without leaving the record. Same shape as user_consents
--      (0002, A21.2): owner reads, nobody edits.
--   3. email_campaigns: one row per send. Subject and body are stored ONCE
--      here and are immutable; the business reads its own rows.
--   4. notifications.email_campaign_id + a unique (campaign, recipient) index.
--      THE IDEMPOTENCY KEY doc 39 asks for, in the database: one campaign can
--      hold one row per recipient, and the worker sends only rows still
--      `pending`, so a replayed job cannot email anyone twice.
--   5. notifications.kind gains `campaign_push` (doc 30 section 5.3's name for
--      the marketing kind).
--   6. Four RPCs. send_email_campaign is the whole write in one transaction:
--      authorization, kill switch, the 2-per-rolling-7-days limit (serialized
--      by a row lock on the business), the audience, the per-recipient rows
--      and the audit row. Either all of it lands or none of it does.
--      IT IS IDEMPOTENT ON THE REQUEST ID: the composer mints one id per form,
--      it is stored on the campaign under a unique (business, request) index,
--      and a second call with the same id (a double click, a retried request)
--      returns the first campaign and writes nothing. Without that, the second
--      click would pass the weekly limit (1 is under 2) and email everyone
--      twice.
--
-- DEVIATIONS FROM THE DOCS, recorded in docs/20-data/26-schema-amendments.md:
--   * doc 25 sketches `notifications.campaign_id -> campaigns`. A send is not a
--     `campaigns` row here: that table is the public offer model with a
--     lifecycle and earning semantics, and an email is a message. The link
--     column is therefore `email_campaign_id -> email_campaigns`.
--   * the audience is the opted-in customers of ONE business, capped at 2,000
--     per send (most recent visitors first). Segments are out of scope.
--
-- WHO IS IN THE AUDIENCE (private.email_campaign_audience), all required:
--   a business_customers row for this business, not segment 'blacklisted';
--   consumers.marketing_opt_in AND consumers.email_enabled (doc 30 section 5.5);
--   at least one recorded opt-in event (a preference with no timestamp on
--   record is not a recorded consent - see block 2);
--   profile not suspended, not soft-deleted; auth user not deleted, not
--   banned, with a CONFIRMED email address.
-- The business is never shown the list, only its size.
-- ============================================================================

-- ============================================================ 1. kill switch
insert into public.feature_flags (key, description, is_enabled) values
  ('email_marketing',
   'Email marketing sends from the business portal (doc 32 section 11.1). Off (or unreadable) means merchants see "not available yet", the send is refused in the database, and queued marketing emails are not delivered.',
   false)
on conflict (key) do nothing;

-- ============================================================ 2. consent record
create table public.marketing_consent_events (
  id          uuid primary key default private.uuid_generate_v7(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  opted_in    boolean not null,
  -- Where the change came from. 'settings' is the consumer's own preferences
  -- screen; 'unsubscribe_link' is the signed link in a marketing email. There
  -- is no 'signup' value: private.handle_new_user creates every consumers row
  -- opted OUT, and sign-up has no marketing checkbox, so nothing could write
  -- it. A sign-up opt-in, if one is ever built, adds its value with its writer.
  source      text not null check (source in ('settings', 'unsubscribe_link')),
  created_at  timestamptz not null default now()
);
alter table public.marketing_consent_events enable row level security;

create index marketing_consent_events_user_idx
  on public.marketing_consent_events (user_id, created_at desc);

-- P2: a person reads their own consent history (it is in their data export).
create policy marketing_consent_events_owner_select on public.marketing_consent_events
  for select to authenticated
  using (user_id = (select auth.uid()));

-- No client write of any kind: the trigger below is the only writer. Deletion
-- happens only through the profiles cascade.
-- `revoke all` then grant back the one read, rather than listing the write
-- privileges: every write and the bulk wipe go for every role, and a client
-- write fails loudly with 42501 instead of matching zero rows.
revoke all on public.marketing_consent_events from anon, authenticated, service_role;
grant select on public.marketing_consent_events to authenticated, service_role;

create or replace function private.marketing_consent_events_append_only()
returns trigger
language plpgsql
set search_path = ''
as $fn$
begin
  raise exception 'marketing_consent_events is append-only (consent record)';
end
$fn$;

revoke all on function private.marketing_consent_events_append_only() from public, anon, authenticated;

create trigger marketing_consent_events_append_only
  before update on public.marketing_consent_events
  for each row execute function private.marketing_consent_events_append_only();

-- SECURITY DEFINER because the consumer who flips the preference holds no
-- insert privilege on the record, on purpose. The source is 'settings' unless
-- the unsubscribe RPC below marked this transaction.
create or replace function private.record_marketing_consent()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  if new.marketing_opt_in is distinct from old.marketing_opt_in then
    insert into public.marketing_consent_events (user_id, opted_in, source)
    values (
      new.id,
      new.marketing_opt_in,
      case when current_setting('giya.consent_source', true) = 'unsubscribe_link'
           then 'unsubscribe_link' else 'settings' end
    );
  end if;
  return new;
end
$fn$;

revoke all on function private.record_marketing_consent() from public, anon, authenticated;

create trigger consumers_record_marketing_consent
  after update of marketing_opt_in on public.consumers
  for each row execute function private.record_marketing_consent();

-- ============================================================ 3. email_campaigns
create table public.email_campaigns (
  id               uuid primary key default private.uuid_generate_v7(),
  business_id      uuid not null references public.businesses(id) on delete cascade,
  -- One line: a line break in a subject is how a header gets injected.
  subject          text not null check (
                     btrim(subject) <> '' and char_length(subject) <= 120 and subject !~ '[\r\n]'),
  -- Plain text. The renderer escapes it; nothing here is ever treated as HTML.
  body             text not null check (btrim(body) <> '' and char_length(body) <= 2000),
  -- How many recipient rows the send created. 2,000 is the per-send cap.
  recipient_count  integer not null check (recipient_count between 1 and 2000),
  -- SET NULL so a staff member deleting their own account is not blocked by a
  -- send they made; audit_logs keeps who it was.
  created_by       uuid references auth.users(id) on delete set null,
  -- The composer's id for THIS send, minted once per form. The unique index
  -- below is what makes a double click one campaign instead of two.
  request_id       text not null check (btrim(request_id) <> '' and char_length(request_id) <= 100),
  created_at       timestamptz not null default now()
);
alter table public.email_campaigns enable row level security;

create unique index email_campaigns_business_request_key
  on public.email_campaigns (business_id, request_id);

-- The list read AND the rolling-7-day limit count.
create index email_campaigns_business_idx
  on public.email_campaigns (business_id, created_at desc);

-- Owner and manager of the business read its sends. Not marketing, not the
-- counter seat: the same two roles that may send.
create policy email_campaigns_staff_select on public.email_campaigns
  for select to authenticated
  using (private.is_active_staff(business_id, array['owner', 'manager']));

-- No client write: public.send_email_campaign is the only writer.
-- `revoke all` then grant back the one read, rather than listing the write
-- privileges: every write and the bulk wipe go for every role, and a client
-- write fails loudly with 42501 instead of matching zero rows.
revoke all on public.email_campaigns from anon, authenticated, service_role;
grant select on public.email_campaigns to authenticated, service_role;

-- A send says what it said. The worker renders from this row, so an editable
-- body would let a queued email change after the merchant confirmed it.
create or replace function private.email_campaigns_immutable()
returns trigger
language plpgsql
set search_path = ''
as $fn$
begin
  -- created_by going null is the auth.users cascade, the one permitted change.
  if new.id is distinct from old.id
     or new.business_id is distinct from old.business_id
     or new.subject is distinct from old.subject
     or new.body is distinct from old.body
     or new.recipient_count is distinct from old.recipient_count
     or new.request_id is distinct from old.request_id
     or new.created_at is distinct from old.created_at
     or (new.created_by is not null and new.created_by is distinct from old.created_by) then
    raise exception 'email_campaigns is immutable (the message is what was sent)';
  end if;
  return new;
end
$fn$;

revoke all on function private.email_campaigns_immutable() from public, anon, authenticated;

create trigger email_campaigns_immutable
  before update on public.email_campaigns
  for each row execute function private.email_campaigns_immutable();

-- ============================================================ 4. notifications
alter table public.notifications
  add column email_campaign_id uuid references public.email_campaigns(id) on delete cascade;

-- One row per recipient per campaign. Also the FK index and the stats rollup.
create unique index notifications_email_campaign_recipient_key
  on public.notifications (email_campaign_id, user_id)
  where email_campaign_id is not null;

-- 5. `campaign_push` joins the kind list (0026 + 0040 + 0044 hold the rest).
alter table public.notifications
  drop constraint notifications_kind_check,
  add constraint notifications_kind_check check (kind in (
    'points_awarded',
    'receipt_rejected',
    'receipt_in_review',
    'reward_claimed',
    'reward_expiring',
    'campaign_budget_exhausted',
    'points_expiring',
    'campaign_push'
  )),
  -- A marketing row always names its campaign and is always an email row, and
  -- nothing else may carry a campaign id.
  add constraint notifications_campaign_push_shape check (
    (kind = 'campaign_push') = (email_campaign_id is not null)
    and (kind <> 'campaign_push' or channel = 'email')
  );

-- 0030's fence 3 with one more immutable column: a row cannot be re-pointed at
-- another campaign after the fact.
create or replace function private.notifications_read_at_only()
returns trigger
language plpgsql
set search_path = ''
as $fn$
begin
  if new.id is distinct from old.id
     or new.user_id is distinct from old.user_id
     or new.business_id is distinct from old.business_id
     or new.kind is distinct from old.kind
     or new.channel is distinct from old.channel
     or new.title is distinct from old.title
     or new.body is distinct from old.body
     or new.data is distinct from old.data
     or new.email_campaign_id is distinct from old.email_campaign_id
     or new.created_at is distinct from old.created_at then
    raise exception
      'notifications is immutable except read_at and delivery state (the message is what was sent)';
  end if;
  return new;
end
$fn$;

-- ============================================================ 6. audience
-- The one definition of "who may be emailed", shared by the count the merchant
-- sees and the send itself so the two cannot disagree. See the header for the
-- rules. Never callable by a client: it returns account ids.
create or replace function private.email_campaign_audience(p_business_id uuid)
returns table (user_id uuid)
language sql
stable
security definer
set search_path = ''
as $fn$
  select bc.consumer_id
    from public.business_customers bc
    join public.consumers c on c.id = bc.consumer_id
    join public.profiles p on p.id = c.id
    join auth.users u on u.id = p.id
   where bc.business_id = p_business_id
     and bc.segment <> 'blacklisted'
     and c.marketing_opt_in
     and c.email_enabled
     and not p.is_suspended
     and p.deleted_at is null
     and u.deleted_at is null
     and (u.banned_until is null or u.banned_until <= now())
     and u.email is not null
     and u.email_confirmed_at is not null
     and exists (
       select 1 from public.marketing_consent_events e
        where e.user_id = c.id and e.opted_in
     )
   order by bc.last_visit_at desc nulls last, bc.consumer_id
   limit 2000
$fn$;

revoke all on function private.email_campaign_audience(uuid) from public, anon, authenticated, service_role;

-- The number the merchant sees before sending. A count, never a list.
create or replace function public.email_campaign_audience_count(p_business_id uuid)
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $fn$
begin
  if not private.is_active_staff(p_business_id, array['owner', 'manager']) then
    raise exception using errcode = '42501', message = 'FORBIDDEN';
  end if;
  return (select count(*)::integer from private.email_campaign_audience(p_business_id));
end
$fn$;

revoke all on function public.email_campaign_audience_count(uuid) from public, anon, authenticated, service_role;
grant execute on function public.email_campaign_audience_count(uuid) to authenticated;

-- ============================================================ 7. the send
create or replace function public.send_email_campaign(
  p_business_id uuid,
  p_subject     text,
  p_body        text,
  p_request_id  text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_actor    uuid := auth.uid();
  v_role     text;
  v_status   text;
  v_slug     text;
  v_subject  text := btrim(coalesce(p_subject, ''));
  v_body     text := btrim(coalesce(p_body, ''));
  v_request  text := btrim(coalesce(p_request_id, ''));
  v_users    uuid[];
  v_count    integer;
  v_id       uuid := private.uuid_generate_v7();
begin
  if v_actor is null then
    raise exception using errcode = '42501', message = 'FORBIDDEN';
  end if;

  select bs.role into v_role
    from public.business_staff bs
   where bs.business_id = p_business_id
     and bs.user_id = v_actor
     and bs.status = 'active'
     and bs.role in ('owner', 'manager');
  if v_role is null then
    raise exception using errcode = '42501', message = 'FORBIDDEN';
  end if;

  if exists (select 1 from public.profiles p where p.id = v_actor and p.is_suspended) then
    raise exception using errcode = '42501', message = 'FORBIDDEN';
  end if;

  if v_request = '' or char_length(v_request) > 100 then
    raise exception using errcode = 'P0001', message = 'INVALID_REQUEST_ID';
  end if;

  -- The row lock serializes two sends for the same shop, so neither the replay
  -- check nor the limit count below can be raced by a double click or a second
  -- manager. FOR NO KEY UPDATE, not FOR UPDATE: it still excludes another
  -- sender, but it does not conflict with the FOR KEY SHARE lock every
  -- foreign-key insert takes on this row, so receipts and points for this shop
  -- keep flowing while up to 2,000 recipient rows are written.
  select b.status, b.slug into v_status, v_slug
    from public.businesses b
   where b.id = p_business_id and b.deleted_at is null
     for no key update;

  -- THE REPLAY. Checked under the lock and before every rule below, because a
  -- repeat of a send that already happened is not a new send: it must not be
  -- refused by the weekly limit it itself used up, and it must not write.
  select e.id, e.recipient_count into v_id, v_count
    from public.email_campaigns e
   where e.business_id = p_business_id and e.request_id = v_request;
  if found then
    return jsonb_build_object('campaign_id', v_id, 'recipient_count', v_count, 'replay', true);
  end if;
  v_id := private.uuid_generate_v7();

  if v_status is distinct from 'active' then
    raise exception using errcode = 'P0001', message = 'BUSINESS_NOT_ACTIVE';
  end if;

  if not exists (
    select 1 from public.feature_flags f where f.key = 'email_marketing' and f.is_enabled
  ) then
    raise exception using errcode = 'P0001', message = 'EMAIL_MARKETING_DISABLED';
  end if;

  if v_subject = '' or char_length(v_subject) > 120 or v_subject ~ '[\r\n]' then
    raise exception using errcode = 'P0001', message = 'INVALID_SUBJECT';
  end if;
  if v_body = '' or char_length(v_body) > 2000 then
    raise exception using errcode = 'P0001', message = 'INVALID_BODY';
  end if;

  -- 2 per rolling 7 days, counted from what was actually sent.
  if (select count(*) from public.email_campaigns e
       where e.business_id = p_business_id
         and e.created_at > now() - interval '7 days') >= 2 then
    raise exception using errcode = 'P0001', message = 'EMAIL_CAMPAIGN_LIMIT';
  end if;

  select array_agg(a.user_id) into v_users
    from private.email_campaign_audience(p_business_id) a;
  v_count := coalesce(array_length(v_users, 1), 0);
  if v_count = 0 then
    -- Refused BEFORE the campaign row, so an empty send does not use up one of
    -- the two the shop gets this week.
    raise exception using errcode = 'P0001', message = 'NO_RECIPIENTS';
  end if;

  insert into public.email_campaigns
    (id, business_id, subject, body, recipient_count, created_by, request_id)
  values (v_id, p_business_id, v_subject, v_body, v_count, v_actor, v_request);

  -- `body` here is the inbox-sized excerpt (0026 caps it at 600); the email
  -- itself is rendered from email_campaigns.body.
  insert into public.notifications
    (user_id, business_id, kind, channel, status, title, body, data, email_campaign_id)
  select r.user_id,
         p_business_id,
         'campaign_push',
         'email',
         'pending',
         v_subject,
         left(v_body, 600),
         jsonb_build_object(
           'route', '/b/' || v_slug,
           'params', jsonb_build_object('email_campaign_id', v_id, 'business_id', p_business_id)
         ),
         v_id
    from unnest(v_users) as r(user_id);

  insert into public.audit_logs
    (actor_id, actor_kind, actor_role, business_id, action, entity_type, entity_id, after, request_id)
  values (
    v_actor, 'user', v_role, p_business_id, 'email_campaign.sent', 'email_campaign', v_id,
    jsonb_build_object('recipient_count', v_count, 'subject', v_subject),
    v_request
  );

  return jsonb_build_object('campaign_id', v_id, 'recipient_count', v_count, 'replay', false);
end
$fn$;

revoke all on function public.send_email_campaign(uuid, text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.send_email_campaign(uuid, text, text, text) to authenticated;

-- ============================================================ 8. sent list
-- A business's recent sends with per-status counts. `notifications` has no
-- staff policy (0026: a merchant is a sender, never a reader of an inbox), so
-- the counts come through here and the recipients never do.
create or replace function public.email_campaign_summaries(p_business_id uuid)
returns table (
  id              uuid,
  subject         text,
  created_at      timestamptz,
  recipient_count integer,
  queued          integer,
  sent            integer,
  failed          integer
)
language plpgsql
stable
security definer
set search_path = ''
as $fn$
begin
  if not private.is_active_staff(p_business_id, array['owner', 'manager']) then
    raise exception using errcode = '42501', message = 'FORBIDDEN';
  end if;

  return query
    select e.id,
           e.subject,
           e.created_at,
           e.recipient_count,
           (count(n.id) filter (where n.status = 'pending'))::integer,
           (count(n.id) filter (where n.status in ('sent', 'delivered')))::integer,
           (count(n.id) filter (where n.status = 'failed'))::integer
      from public.email_campaigns e
      left join public.notifications n on n.email_campaign_id = e.id
     where e.business_id = p_business_id
     group by e.id
     order by e.created_at desc
     limit 20;
end
$fn$;

revoke all on function public.email_campaign_summaries(uuid) from public, anon, authenticated, service_role;
grant execute on function public.email_campaign_summaries(uuid) to authenticated;

-- ============================================================ 9. unsubscribe
-- Called by /api/unsubscribe under the service role AFTER it has verified the
-- link's signature. Global: it turns off marketing email from every shop.
-- Idempotent, returns nothing, and behaves the same for an id that matches no
-- row, so it cannot be used to learn whether an account exists.
create or replace function public.unsubscribe_marketing(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  -- Transaction-local: read by private.record_marketing_consent for `source`.
  perform set_config('giya.consent_source', 'unsubscribe_link', true);

  update public.consumers
     set marketing_opt_in = false
   where id = p_user_id
     and marketing_opt_in;

  -- Cleared again so a caller that does more work in the same transaction
  -- does not have its later changes recorded as coming from a link.
  perform set_config('giya.consent_source', '', true);
end
$fn$;

revoke all on function public.unsubscribe_marketing(uuid) from public, anon, authenticated, service_role;
grant execute on function public.unsubscribe_marketing(uuid) to service_role;
