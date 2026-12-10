-- ============================================================================
-- 0092_push_subscriptions.sql
-- Web Push subscriptions (roadmap MVP "push"; doc 41 section 5 as amended
-- 2026-12-10; doc 39 `notify.push`; schema amendment A21.5 in doc 26).
-- WRITTEN, NOT APPLIED: MCP writes are disabled, so the owner runs this in the
-- Supabase SQL Editor after 0084-0091. The app is built to run WITHOUT it: the
-- settings control probes this table and says "not available yet" when the
-- probe fails, the notification fan-out skips the push channel, and the
-- in-app notification is unaffected.
--
-- WHY A NEW TABLE AND NOT user_devices.fcm_token
--   The docs chose Firebase Cloud Messaging and 0002 left `user_devices.
--   fcm_token` for it. No Firebase project exists, and standard Web Push
--   (RFC 8030 + VAPID, RFC 8292) needs none: the browser hands the app a
--   subscription (an endpoint URL on the browser vendor's push service plus two
--   keys), and the server signs each request with its own VAPID key pair. A
--   subscription is three values, not one token, and it is NOT a device/session
--   row: `user_devices` is keyed on a user agent string and feeds the
--   "your devices" list and session revocation. Bolting three push columns onto
--   it would tie push state to that identity. `user_devices.fcm_token` is left
--   in place, unused, so a later move to FCM (or native apps) needs no undo.
--
-- WHAT THIS ADDS
--   1. push_subscriptions: one row per browser subscription. `endpoint` is
--      globally unique - it IS the subscription - and carries the ownership:
--      on a shared phone the same endpoint can be re-registered by the next
--      account, and the server then MOVES the row (upsert on endpoint, service
--      role) so the previous owner's notifications can never reach the device.
--      That move is why clients get no INSERT/UPDATE grant: RLS cannot let one
--      user take over another user's row, and it must not.
--   2. push_deliveries: the idempotency ledger doc 39 asks for, in the
--      database. One row per (notification, subscription), claimed BEFORE the
--      send, so a replayed `notify.push` job cannot notify a device twice.
--
-- HARD DELETE, deliberately (golden rule 7's exception). A subscription is a
-- credential for a delivery channel, not business data: once the user turns
-- push off, logs out or the push service reports it gone (404/410), the row is
-- useless and keeping it would be keeping keys for nothing. No `deleted_at`.
-- ============================================================================

create table public.push_subscriptions (
  id           uuid primary key default private.uuid_generate_v7(),
  user_id      uuid not null references public.profiles(id) on delete cascade,
  -- https only, and bounded: this URL is fetched by the server on every send.
  endpoint     text not null
                 check (endpoint ~ '^https://' and char_length(endpoint) <= 2048),
  -- The subscription's public key and auth secret (RFC 8291), base64url.
  p256dh       text not null check (char_length(p256dh) between 20 and 256),
  auth         text not null check (char_length(auth) between 8 and 128),
  -- A label for the user ("Chrome on Android"), never used for matching.
  user_agent   text check (user_agent is null or char_length(user_agent) <= 400),
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  constraint push_subscriptions_endpoint_key unique (endpoint)
);

create index push_subscriptions_user_idx on public.push_subscriptions (user_id);

alter table public.push_subscriptions enable row level security;

-- A user reads and removes only their own subscriptions. Registration is a
-- server write under the service role (see header, point 1).
create policy push_subscriptions_owner_select on public.push_subscriptions
  for select to authenticated
  using (user_id = (select auth.uid()));

create policy push_subscriptions_owner_delete on public.push_subscriptions
  for delete to authenticated
  using (user_id = (select auth.uid()));

-- `revoke all` then grant back, so the grants are a statement and not whatever
-- the project's default privileges happened to hand a new table. The two keys
-- are never readable by a client role: only the sender needs them.
revoke all on table public.push_subscriptions from public, anon, authenticated, service_role;
grant select (id, user_id, endpoint, user_agent, created_at, last_seen_at)
  on table public.push_subscriptions to authenticated;
grant delete on table public.push_subscriptions to authenticated;
grant select, insert, update, delete on table public.push_subscriptions to service_role;

-- ---------------------------------------------------------------------------
-- push_deliveries: one row per (notification, subscription) the worker has
-- taken responsibility for. Server-only: RLS on, no policies, no client grants.
-- Both foreign keys cascade, so deleting a subscription or an account's
-- notifications takes its ledger rows with it.
-- ---------------------------------------------------------------------------
create table public.push_deliveries (
  notification_id uuid not null references public.notifications(id) on delete cascade,
  subscription_id uuid not null references public.push_subscriptions(id) on delete cascade,
  created_at      timestamptz not null default now(),
  primary key (notification_id, subscription_id)
);

create index push_deliveries_subscription_idx on public.push_deliveries (subscription_id);

alter table public.push_deliveries enable row level security;

revoke all on table public.push_deliveries from public, anon, authenticated, service_role;
grant select, insert, delete on table public.push_deliveries to service_role;
