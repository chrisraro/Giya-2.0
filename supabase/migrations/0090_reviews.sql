-- ============================================================================
-- 0090_reviews.sql
-- WRITTEN, NOT APPLIED: MCP writes are disabled, so the owner runs this in the
-- Supabase SQL Editor, after 0084-0089. NOT re-runnable as a whole (it creates
-- a table and two columns; `create table if not exists` would hide drift and
-- the migration-safety gate refuses it). The app deployed alongside it works
-- before this is applied: every reviews read answers "no reviews yet" and the
-- write controls are hidden (src/features/reviews/server/repo.ts).
--
-- WHY. Doc 00 lists reviews beside favorites as discovery tools ("not a
-- social network"), doc 33 specifies them for V1, and docs/20-data/25 has
-- carried the table since v1.0. Nothing was built. This is the smallest
-- complete version: a rating and an optional comment from a customer who
-- really bought there, one public reply from the shop, and admin moderation.
--
-- BLOCK 1  public.reviews - doc 25's table, plus the columns 26 A25.10 records:
--   who reported and when, who hid it and why, and `edited_at` (updated_at
--   moves on a reply or a report too, so it cannot mean "the author edited").
--   `photos` is kept from doc 25 and never written: photos are out of scope.
--
-- BLOCK 2  businesses.rating_avg / rating_count - 26 A21.4, ratified for V1.
--   Maintained by a trigger on reviews IN THE SAME TRANSACTION as the write
--   that changed them, never by the app. The trigger takes the business row
--   lock FIRST and only then aggregates, so two concurrent writers cannot each
--   compute an average that misses the other's row (under READ COMMITTED the
--   aggregate statement that runs after the lock is granted sees the first
--   writer's commit). It RECOMPUTES from the rows, it does not increment: a
--   counter that is ever wrong stays wrong, an aggregate heals on the next
--   write. Cost: one index range scan per review write (reviews_public_idx),
--   and zero per page view, which is the side that matters: /discover reads
--   the two columns with the business rows it already fetches.
--   Only `published`, not-deleted reviews count.
--
-- BLOCK 3  who may review (private.review_block_reason). The anti-fake rule
--   lives HERE, not in the UI: the caller must be a consumer whose account is
--   live and not suspended, must not be on the shop's team, and must hold at
--   least one `earn` ledger row at that business that came from a receipt and
--   has not been clawed back or reversed (0031 / 0039: one clawback per
--   reverses_id). The ledger is the evidence because it is append-only and is
--   exactly "a human or the pipeline approved this receipt and points moved".
--   `is_verified_customer` (doc 25) is therefore always true on write; the
--   column stays so the rule can be relaxed later without a schema change.
--
-- BLOCK 4  consumer RPCs (authenticated, identity from auth.uid(), never from
--   an argument): submit_review (create, edit, or re-post after a delete),
--   delete_my_review (soft), my_review_state (what the page needs to choose
--   between "Write a review", "Edit your review" and the one-sentence reason).
--   * One review per consumer per business (unique). A deleted row is REVIVED
--     by the next submit instead of replaced, and REVIVING IS AN EDIT: the
--     original created_at stands, edited_at is stamped, and the status, the
--     shop's reply and any open report are left exactly as an edit leaves
--     them. So deleting and re-posting cannot shed an admin's `removed`
--     status, cannot jump the review back to the top of the list, and cannot
--     get around the edit window.
--   * Doc 33's edit window: a review can be changed for 30 days from its
--     ORIGINAL created_at, whether it is live or deleted. Past that, a
--     consumer who deletes their review cannot post another at that shop;
--     my_review_state says so (block_reason WINDOW_CLOSED) so the page does
--     not offer a form that would be refused. Deleting is always allowed.
--   * A suspended consumer cannot post or edit, and can still delete.
--
-- BLOCK 5  public read. list_business_reviews is SECURITY DEFINER and granted
--   to anon because /b/[slug] is readable signed out and `profiles` is not.
--   It returns ONLY: rating, comment, dates, the shop's reply, and a display
--   name reduced to its first word. NEVER AN EMAIL, NOR PART OF ONE:
--   private.handle_new_user (0003) falls back to the email's local part when
--   a signup carries no name, so a display name that equals the local part of
--   the account's auth.users email, contains '@', or is blank is published as
--   "Giya member". A soft-deleted profile reads "Former member". Only for a
--   business that is `active` and not deleted. Keyset-paginated, 20 rows max.
--
-- BLOCK 6  business RPCs (authenticated; owner or manager of the review's
--   business by table truth through private.is_active_staff): list, reply
--   (one per review, editable), report (a reason for Giya). A REPORT DOES NOT
--   HIDE: doc 33 makes `flagged` invisible to the public, and wiring the
--   merchant's report to that status would let a shop take down any review it
--   dislikes by reporting it. The report is recorded on the row and the status
--   stays `published` until an admin decides. `flagged` stays in the check
--   constraint for a future automated hold; nothing writes it today.
--   A suspended or deleted account is refused in reply and report even while
--   its business_staff row is still active (REVIEW_ACTOR_SUSPENDED).
--
-- BLOCK 7  public.admin_moderate_review - hide, restore, or dismiss a report,
--   with the state change and the audit row in ONE transaction (the shape
--   src/features/admin/business-decisions.ts describes). service_role only;
--   the actor's role is re-read from platform_admins as an allow-list.
--
-- BLOCK 8  RLS and grants. No client role can INSERT, UPDATE or DELETE on
--   public.reviews at all; every write is one of the functions above.
--   Every role is revoked first, service_role included (the default ACL hands
--   it TRUNCATE, REFERENCES and TRIGGER too), then granted back by name.
--   `authenticated` gets a COLUMN-level SELECT that leaves out the report and
--   removal reasons (an author must not read the merchant's report or the
--   admin's note through PostgREST), fenced by three policies: own rows, own
--   tenant (owner / manager), platform admin.
--
-- Errors are P0001 with stable message strings the services map to sentences:
--   REVIEW_UNAUTHENTICATED, REVIEW_INPUT_INVALID, REVIEW_NOT_A_CONSUMER,
--   REVIEW_SUSPENDED, REVIEW_BUSINESS_NOT_FOUND, REVIEW_OWN_BUSINESS,
--   REVIEW_NO_RECEIPT, REVIEW_EDIT_WINDOW_CLOSED, REVIEW_NOT_FOUND,
--   REVIEW_FORBIDDEN, REVIEW_NOT_PUBLISHED, REVIEW_ACTOR_SUSPENDED,
--   MODERATION_REASON_REQUIRED,
--   MODERATION_INPUT_INVALID, MODERATION_FORBIDDEN, MODERATION_INVALID_STATE.
--
-- LOCK ORDER. Every function here that writes a review takes the BUSINESS row
-- lock first (FOR NO KEY UPDATE, the same lock the rating trigger takes at the
-- end) and the review row second. purge_business (0076/0081) deletes the
-- business row and then cascades into reviews, which is the same order, so a
-- purge and a review write queue behind each other instead of deadlocking.
-- The one writer outside this file is account deletion's service-role UPDATE
-- (review rows, then the trigger's business lock); it runs for an account that
-- has just been anonymised and a deadlock there aborts one statement, which
-- the deletion flow already records as a leftover.
-- ============================================================================

-- ============================================================ 1. table
create table public.reviews (
  id             uuid primary key default private.uuid_generate_v7(),
  business_id    uuid not null references public.businesses(id) on delete cascade,
  consumer_id    uuid not null references public.consumers(id) on delete cascade,
  rating         integer not null check (rating between 1 and 5),
  comment        text check (comment is null or char_length(comment) between 1 and 2000),
  photos         jsonb not null default '[]'::jsonb,
  status         text not null default 'published'
                   check (status in ('published', 'flagged', 'removed')),
  is_verified_customer boolean not null default false,
  reply_text     text check (reply_text is null or char_length(reply_text) between 1 and 1000),
  replied_by     uuid references public.profiles(id),
  replied_at     timestamptz,
  flagged_reason text check (flagged_reason is null or char_length(flagged_reason) between 1 and 1000),
  flagged_by     uuid references public.profiles(id),
  flagged_at     timestamptz,
  removed_reason text,
  removed_by     uuid references public.profiles(id),
  removed_at     timestamptz,
  edited_at      timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  created_by     uuid references auth.users(id),
  updated_by     uuid references auth.users(id),
  deleted_at     timestamptz,
  constraint reviews_business_consumer_unique unique (business_id, consumer_id)
);

-- Doc 25's index: the portal and admin lists (business, status, newest first).
create index reviews_biz_idx on public.reviews (business_id, status, created_at desc);
-- The public page and the rating trigger: exactly the rows the public sees.
create index reviews_public_idx on public.reviews (business_id, created_at desc, id desc)
  where status = 'published' and deleted_at is null;
-- "My review here", the data export and account deletion.
create index reviews_consumer_idx on public.reviews (consumer_id);
-- The admin screen lists open reports first.
create index reviews_flagged_idx on public.reviews (flagged_at desc)
  where flagged_at is not null and deleted_at is null;

create trigger touch_reviews before update on public.reviews
  for each row execute function private.touch_updated_at();

-- ============================================================ 2. aggregates
alter table public.businesses
  add column rating_avg   numeric(3,2) check (rating_avg between 1.00 and 5.00),
  add column rating_count integer not null default 0 check (rating_count >= 0);

create function private.refresh_business_rating()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_business_id uuid;
  v_avg         numeric(3,2);
  v_count       integer;
begin
  -- A reply, a report or a comment-only edit cannot move the average. Nested,
  -- not one AND chain: OLD is not a row on INSERT and plpgsql does not promise
  -- to stop evaluating at the first false term.
  if tg_op = 'UPDATE' then
    if new.rating = old.rating
       and new.status = old.status
       and new.deleted_at is not distinct from old.deleted_at then
      return null;
    end if;
  end if;

  if tg_op = 'DELETE' then
    v_business_id := old.business_id;
  else
    v_business_id := new.business_id;
  end if;

  -- Lock first, aggregate second. See the header, BLOCK 2. Not found is the
  -- cascade from a business being deleted: nothing left to update.
  --
  -- NO KEY UPDATE, not UPDATE. Inserting the review took FOR KEY SHARE on this
  -- business row (the foreign key check), and FOR UPDATE conflicts with that:
  -- two customers reviewing one shop at once would each hold the share lock
  -- and each wait for the other's, a deadlock. NO KEY UPDATE is the lock a
  -- plain column UPDATE takes; it queues writers behind each other and leaves
  -- every foreign key insert (receipts, ledger rows) alone.
  perform 1 from public.businesses b where b.id = v_business_id for no key update;
  if not found then
    return null;
  end if;

  select round(avg(r.rating), 2), count(*)::integer
    into v_avg, v_count
    from public.reviews r
   where r.business_id = v_business_id
     and r.status = 'published'
     and r.deleted_at is null;

  update public.businesses b
     set rating_avg   = v_avg,
         rating_count = v_count
   where b.id = v_business_id;

  return null;
end
$fn$;

create trigger reviews_refresh_business_rating
  after insert or update or delete on public.reviews
  for each row execute function private.refresh_business_rating();

-- ============================================================ 3. who may review
-- The name a review is published under: the first word of the display name, or
-- "Giya member" when the display name is blank, contains '@', or is the local
-- part of the account's own email (which is what 0003 stores when a signup
-- carries no name). p_email is auth.users.email; it never leaves this function.
create function private.review_display_name(p_display_name text, p_email text)
returns text
language sql
immutable
set search_path = ''
as $fn$
  select case
    when btrim(coalesce(p_display_name, '')) = '' then 'Giya member'
    when position('@' in p_display_name) > 0 then 'Giya member'
    when p_email is not null
         and lower(btrim(p_display_name)) = lower(split_part(btrim(p_email), '@', 1))
      then 'Giya member'
    else coalesce(
      nullif(
        left(split_part(btrim(regexp_replace(p_display_name, '\s+', ' ', 'g')), ' ', 1), 40),
        ''),
      'Giya member')
  end
$fn$;

-- NULL means "may review". Otherwise the reason, as a stable string.
create function private.review_block_reason(p_business_id uuid, p_consumer_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $fn$
declare
  v_profile record;
begin
  select p.is_suspended, p.deleted_at
    into v_profile
    from public.profiles p
    join public.consumers c on c.id = p.id
   where p.id = p_consumer_id;
  if not found or v_profile.deleted_at is not null then
    return 'NOT_A_CONSUMER';
  end if;
  if v_profile.is_suspended then
    return 'SUSPENDED';
  end if;

  if not exists (
    select 1
      from public.businesses b
     where b.id = p_business_id
       and b.status = 'active'
       and b.deleted_at is null
  ) then
    return 'BUSINESS_NOT_FOUND';
  end if;

  -- Any role, and an accepted invitation counts: a cashier reviewing the shop
  -- they work at is the fake review this rule exists for.
  if exists (
    select 1
      from public.business_staff bs
     where bs.business_id = p_business_id
       and bs.user_id = p_consumer_id
       and bs.status in ('invited', 'active')
  ) then
    return 'OWN_BUSINESS';
  end if;

  if not exists (
    select 1
      from public.points_transactions pt
     where pt.consumer_id = p_consumer_id
       and pt.business_id = p_business_id
       and pt.type = 'earn'
       and pt.receipt_id is not null
       and pt.points > 0
       and not exists (
         select 1
           from public.points_transactions rev
          where rev.reverses_id = pt.id
            and rev.type in ('clawback', 'reversal')
       )
  ) then
    return 'NO_RECEIPT';
  end if;

  return null;
end
$fn$;

-- ============================================================ 4. consumer RPCs
create function public.submit_review(
  p_business_id uuid,
  p_rating      integer,
  p_comment     text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_uid      uuid := auth.uid();
  v_comment  text;
  v_block    text;
  v_existing record;
  v_id       uuid;
  v_status   text;
  v_action   text;
  v_before   jsonb;
begin
  if v_uid is null then
    raise exception using errcode = 'P0001', message = 'REVIEW_UNAUTHENTICATED';
  end if;
  v_comment := nullif(btrim(coalesce(p_comment, '')), '');
  if p_business_id is null
     or p_rating is null
     or p_rating < 1 or p_rating > 5
     or char_length(coalesce(v_comment, '')) > 2000 then
    raise exception using errcode = 'P0001', message = 'REVIEW_INPUT_INVALID';
  end if;

  -- A double tap must not race the unique constraint into a 23505.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('giya.reviews:' || v_uid::text || ':' || p_business_id::text, 0));

  -- Business row first, review row second: the order purge_business takes them
  -- in (it deletes the business and cascades). See the header, LOCK ORDER.
  perform 1 from public.businesses b where b.id = p_business_id for no key update;

  v_block := private.review_block_reason(p_business_id, v_uid);
  if v_block is not null then
    raise exception using errcode = 'P0001', message = 'REVIEW_' || v_block;
  end if;

  select r.id, r.rating, r.comment, r.status, r.created_at, r.deleted_at
    into v_existing
    from public.reviews r
   where r.business_id = p_business_id
     and r.consumer_id = v_uid
     for update;

  if not found then
    insert into public.reviews
      (business_id, consumer_id, rating, comment, is_verified_customer, created_by, updated_by)
    values
      (p_business_id, v_uid, p_rating, v_comment, true, v_uid, v_uid)
    returning id, status into v_id, v_status;
    v_action := 'review.created';
    v_before := null;

  else
    -- An edit, or a re-post after a delete. ONE branch on purpose: re-posting
    -- is an edit of the same row, so nothing a delete-then-post could gain
    -- (a fresh created_at, a new edit window, a cleared report, a lifted
    -- `removed`) exists to be gained. The window runs from the ORIGINAL
    -- created_at for both.
    if v_existing.created_at < now() - interval '30 days' then
      raise exception using errcode = 'P0001', message = 'REVIEW_EDIT_WINDOW_CLOSED';
    end if;
    v_id := v_existing.id;
    v_status := v_existing.status;
    -- Saving the same thing twice over a live review is not an edit and
    -- leaves no trace.
    if v_existing.deleted_at is null
       and v_existing.rating = p_rating
       and v_existing.comment is not distinct from v_comment then
      return jsonb_build_object('review_id', v_id, 'status', v_status, 'created', false);
    end if;
    -- status, created_at, reply_* and flagged_* are deliberately not in this
    -- SET list: an edit leaves all of them alone, and so does a re-post.
    update public.reviews r
       set rating               = p_rating,
           comment              = v_comment,
           is_verified_customer = true,
           edited_at            = now(),
           deleted_at           = null,
           updated_by           = v_uid
     where r.id = v_existing.id;
    if v_existing.deleted_at is null then
      v_action := 'review.updated';
    else
      v_action := 'review.reposted';
    end if;
    v_before := jsonb_build_object('rating', v_existing.rating);
  end if;

  -- The rating only: the comment is the author's free text and audit rows are
  -- PII-minimised (doc 15).
  insert into public.audit_logs
    (actor_id, actor_kind, actor_role, business_id, action,
     entity_type, entity_id, before, after, reason, request_id)
  values
    (v_uid, 'user', 'consumer', p_business_id, v_action,
     'review', v_id, v_before, jsonb_build_object('rating', p_rating), null, null);

  return jsonb_build_object(
    'review_id', v_id,
    'status',    v_status,
    'created',   v_action = 'review.created'
  );
end
$fn$;

create function public.delete_my_review(p_business_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_uid uuid := auth.uid();
  v_id  uuid;
begin
  if v_uid is null then
    raise exception using errcode = 'P0001', message = 'REVIEW_UNAUTHENTICATED';
  end if;
  if p_business_id is null then
    raise exception using errcode = 'P0001', message = 'REVIEW_INPUT_INVALID';
  end if;

  -- Business row first, review row second: the order purge_business takes them
  -- in (it deletes the business and cascades). See the header, LOCK ORDER.
  perform 1 from public.businesses b where b.id = p_business_id for no key update;

  update public.reviews r
     set deleted_at = now(),
         updated_by = v_uid
   where r.business_id = p_business_id
     and r.consumer_id = v_uid
     and r.deleted_at is null
  returning r.id into v_id;
  if v_id is null then
    raise exception using errcode = 'P0001', message = 'REVIEW_NOT_FOUND';
  end if;

  insert into public.audit_logs
    (actor_id, actor_kind, actor_role, business_id, action,
     entity_type, entity_id, before, after, reason, request_id)
  values
    (v_uid, 'user', 'consumer', p_business_id, 'review.deleted',
     'review', v_id, null, null, null, null);

  return jsonb_build_object('review_id', v_id);
end
$fn$;

create function public.my_review_state(p_business_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $fn$
declare
  v_uid    uuid := auth.uid();
  v_review jsonb;
  v_block  text;
begin
  if v_uid is null then
    raise exception using errcode = 'P0001', message = 'REVIEW_UNAUTHENTICATED';
  end if;

  select jsonb_build_object(
           'id',         r.id,
           'rating',     r.rating,
           'comment',    r.comment,
           'status',     r.status,
           'created_at', r.created_at,
           'edited_at',  r.edited_at,
           'reply_text', r.reply_text,
           'replied_at', r.replied_at,
           'can_edit',   r.created_at >= now() - interval '30 days')
    into v_review
    from public.reviews r
   where r.business_id = p_business_id
     and r.consumer_id = v_uid
     and r.deleted_at is null;

  v_block := private.review_block_reason(p_business_id, v_uid);

  -- A review deleted after its edit window closed cannot be re-posted
  -- (submit_review treats a re-post as an edit). Said here so the page shows
  -- the reason instead of a form that would be refused.
  if v_block is null and v_review is null and exists (
    select 1
      from public.reviews r
     where r.business_id = p_business_id
       and r.consumer_id = v_uid
       and r.deleted_at is not null
       and r.created_at < now() - interval '30 days'
  ) then
    v_block := 'WINDOW_CLOSED';
  end if;

  return jsonb_build_object(
    'block_reason', v_block,
    'review',       v_review
  );
end
$fn$;

-- ============================================================ 5. public read
create function public.list_business_reviews(
  p_business_id uuid,
  p_limit       integer default 5,
  p_before      timestamptz default null,
  p_before_id   uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $fn$
declare
  v_limit    integer := least(greatest(coalesce(p_limit, 5), 1), 20);
  v_avg      numeric(3,2);
  v_count    integer;
  v_items    jsonb;
  v_has_more boolean;
begin
  select b.rating_avg, b.rating_count
    into v_avg, v_count
    from public.businesses b
   where b.id = p_business_id
     and b.status = 'active'
     and b.deleted_at is null;
  -- Not listed is answered exactly like "no reviews": this function is
  -- reachable by anon and must not say which business ids exist.
  if not found then
    return jsonb_build_object(
      'rating_avg', null, 'rating_count', 0, 'items', '[]'::jsonb, 'has_more', false);
  end if;

  with page as (
    select r.id,
           r.rating,
           r.comment,
           r.created_at,
           r.edited_at is not null as edited,
           r.reply_text,
           r.replied_at,
           case
             when p.deleted_at is not null then 'Former member'
             else private.review_display_name(p.display_name, u.email)
           end as reviewer_name,
           row_number() over (order by r.created_at desc, r.id desc) as rn
      from public.reviews r
      join public.profiles p on p.id = r.consumer_id
      left join auth.users u on u.id = r.consumer_id
     where r.business_id = p_business_id
       and r.status = 'published'
       and r.deleted_at is null
       and (
         p_before is null
         or r.created_at < p_before
         or (r.created_at = p_before and p_before_id is not null and r.id < p_before_id)
       )
     order by r.created_at desc, r.id desc
     limit v_limit + 1
  )
  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'id',            page.id,
               'rating',        page.rating,
               'comment',       page.comment,
               'created_at',    page.created_at,
               'edited',        page.edited,
               'reply_text',    page.reply_text,
               'replied_at',    page.replied_at,
               'reviewer_name', page.reviewer_name)
             order by page.rn)
           filter (where page.rn <= v_limit),
           '[]'::jsonb),
         count(*) > v_limit
    into v_items, v_has_more
    from page;

  return jsonb_build_object(
    'rating_avg',   v_avg,
    'rating_count', v_count,
    'items',        v_items,
    'has_more',     v_has_more
  );
end
$fn$;

-- ============================================================ 6. business RPCs
create function public.list_reviews_for_business(
  p_business_id uuid,
  p_limit       integer default 20,
  p_before      timestamptz default null,
  p_before_id   uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $fn$
declare
  v_limit    integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_items    jsonb;
  v_has_more boolean;
begin
  if auth.uid() is null
     or p_business_id is null
     or not private.is_active_staff(p_business_id, array['owner', 'manager']) then
    raise exception using errcode = 'P0001', message = 'REVIEW_FORBIDDEN';
  end if;

  with page as (
    select r.id,
           r.rating,
           r.comment,
           r.status,
           r.created_at,
           r.edited_at is not null as edited,
           r.reply_text,
           r.replied_at,
           r.flagged_reason,
           r.flagged_at,
           case
             when p.deleted_at is not null then 'Former member'
             else private.review_display_name(p.display_name, u.email)
           end as reviewer_name,
           row_number() over (order by r.created_at desc, r.id desc) as rn
      from public.reviews r
      join public.profiles p on p.id = r.consumer_id
      left join auth.users u on u.id = r.consumer_id
     where r.business_id = p_business_id
       and r.deleted_at is null
       and (
         p_before is null
         or r.created_at < p_before
         or (r.created_at = p_before and p_before_id is not null and r.id < p_before_id)
       )
     order by r.created_at desc, r.id desc
     limit v_limit + 1
  )
  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'id',             page.id,
               'rating',         page.rating,
               'comment',        page.comment,
               'status',         page.status,
               'created_at',     page.created_at,
               'edited',         page.edited,
               'reply_text',     page.reply_text,
               'replied_at',     page.replied_at,
               'flagged_reason', page.flagged_reason,
               'flagged_at',     page.flagged_at,
               'reviewer_name',  page.reviewer_name)
             order by page.rn)
           filter (where page.rn <= v_limit),
           '[]'::jsonb),
         count(*) > v_limit
    into v_items, v_has_more
    from page;

  return jsonb_build_object('items', v_items, 'has_more', v_has_more);
end
$fn$;

create function public.reply_to_review(p_review_id uuid, p_reply text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_uid         uuid := auth.uid();
  v_reply       text;
  v_review      record;
  v_role        text;
  v_business_id uuid;
begin
  if v_uid is null then
    raise exception using errcode = 'P0001', message = 'REVIEW_UNAUTHENTICATED';
  end if;
  v_reply := nullif(btrim(coalesce(p_reply, '')), '');
  if p_review_id is null or v_reply is null or char_length(v_reply) > 1000 then
    raise exception using errcode = 'P0001', message = 'REVIEW_INPUT_INVALID';
  end if;

  select r.business_id into v_business_id
    from public.reviews r
   where r.id = p_review_id;
  if not found then
    raise exception using errcode = 'P0001', message = 'REVIEW_NOT_FOUND';
  end if;
  -- Business row first, review row second: the order purge_business takes them
  -- in (it deletes the business and cascades). See the header, LOCK ORDER.
  perform 1 from public.businesses b where b.id = v_business_id for no key update;

  select r.id, r.business_id, r.status, r.reply_text, r.deleted_at
    into v_review
    from public.reviews r
   where r.id = p_review_id
     for update;
  -- Absent and somebody else's tenant are the same answer.
  if not found or v_review.deleted_at is not null then
    raise exception using errcode = 'P0001', message = 'REVIEW_NOT_FOUND';
  end if;

  select bs.role into v_role
    from public.business_staff bs
   where bs.business_id = v_review.business_id
     and bs.user_id = v_uid
     and bs.status = 'active'
     and bs.role in ('owner', 'manager');
  if v_role is null then
    raise exception using errcode = 'P0001', message = 'REVIEW_NOT_FOUND';
  end if;

  -- private.is_active_staff does not look at the account's own standing, and a
  -- suspended person must not speak for the shop in public or file reports.
  if exists (
    select 1
      from public.profiles p
     where p.id = v_uid
       and (p.is_suspended or p.deleted_at is not null)
  ) then
    raise exception using errcode = 'P0001', message = 'REVIEW_ACTOR_SUSPENDED';
  end if;

  -- A reply is public. There is nothing public to reply to on a hidden review.
  if v_review.status <> 'published' then
    raise exception using errcode = 'P0001', message = 'REVIEW_NOT_PUBLISHED';
  end if;

  update public.reviews r
     set reply_text = v_reply,
         replied_by = v_uid,
         replied_at = now(),
         updated_by = v_uid
   where r.id = v_review.id;

  insert into public.audit_logs
    (actor_id, actor_kind, actor_role, business_id, action,
     entity_type, entity_id, before, after, reason, request_id)
  values
    (v_uid, 'user', v_role, v_review.business_id,
     case when v_review.reply_text is null then 'review.replied' else 'review.reply_edited' end,
     'review', v_review.id, null, null, null, null);

  return jsonb_build_object('review_id', v_review.id);
end
$fn$;

create function public.report_review(p_review_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_uid         uuid := auth.uid();
  v_reason      text;
  v_review      record;
  v_role        text;
  v_business_id uuid;
begin
  if v_uid is null then
    raise exception using errcode = 'P0001', message = 'REVIEW_UNAUTHENTICATED';
  end if;
  v_reason := nullif(btrim(coalesce(p_reason, '')), '');
  if p_review_id is null or v_reason is null or char_length(v_reason) > 1000 then
    raise exception using errcode = 'P0001', message = 'REVIEW_INPUT_INVALID';
  end if;

  select r.business_id into v_business_id
    from public.reviews r
   where r.id = p_review_id;
  if not found then
    raise exception using errcode = 'P0001', message = 'REVIEW_NOT_FOUND';
  end if;
  -- Business row first, review row second: the order purge_business takes them
  -- in (it deletes the business and cascades). See the header, LOCK ORDER.
  perform 1 from public.businesses b where b.id = v_business_id for no key update;

  select r.id, r.business_id, r.status, r.deleted_at
    into v_review
    from public.reviews r
   where r.id = p_review_id
     for update;
  if not found or v_review.deleted_at is not null then
    raise exception using errcode = 'P0001', message = 'REVIEW_NOT_FOUND';
  end if;

  select bs.role into v_role
    from public.business_staff bs
   where bs.business_id = v_review.business_id
     and bs.user_id = v_uid
     and bs.status = 'active'
     and bs.role in ('owner', 'manager');
  if v_role is null then
    raise exception using errcode = 'P0001', message = 'REVIEW_NOT_FOUND';
  end if;

  -- private.is_active_staff does not look at the account's own standing, and a
  -- suspended person must not speak for the shop in public or file reports.
  if exists (
    select 1
      from public.profiles p
     where p.id = v_uid
       and (p.is_suspended or p.deleted_at is not null)
  ) then
    raise exception using errcode = 'P0001', message = 'REVIEW_ACTOR_SUSPENDED';
  end if;

  if v_review.status <> 'published' then
    raise exception using errcode = 'P0001', message = 'REVIEW_NOT_PUBLISHED';
  end if;

  -- The status is NOT touched. See the header, BLOCK 6.
  update public.reviews r
     set flagged_reason = v_reason,
         flagged_by     = v_uid,
         flagged_at     = now(),
         updated_by     = v_uid
   where r.id = v_review.id;

  insert into public.audit_logs
    (actor_id, actor_kind, actor_role, business_id, action,
     entity_type, entity_id, before, after, reason, request_id)
  values
    (v_uid, 'user', v_role, v_review.business_id, 'review.reported',
     'review', v_review.id, null, null, v_reason, null);

  return jsonb_build_object('review_id', v_review.id);
end
$fn$;

-- ============================================================ 7. admin
create function public.admin_moderate_review(
  p_review_id  uuid,
  p_actor_id   uuid,
  p_action     text,
  p_reason     text,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_reason      text;
  v_admin_role  text;
  v_review      record;
  v_new_status  text;
  v_audit       text;
  v_business_id uuid;
begin
  v_reason := nullif(btrim(coalesce(p_reason, '')), '');
  if v_reason is null then
    raise exception using errcode = 'P0001', message = 'MODERATION_REASON_REQUIRED';
  end if;
  if p_review_id is null or p_actor_id is null
     or p_action is null or p_action not in ('hide', 'restore', 'dismiss_report') then
    raise exception using errcode = 'P0001', message = 'MODERATION_INPUT_INVALID';
  end if;

  -- Table truth and an allow-list, as in 0085: p_actor_id comes from the
  -- service-role caller, and a role added later is refused until decided.
  select pa.role into v_admin_role
    from public.platform_admins pa
   where pa.user_id = p_actor_id and pa.is_active = true;
  if v_admin_role is null or v_admin_role not in ('admin', 'super_admin') then
    raise exception using errcode = 'P0001', message = 'MODERATION_FORBIDDEN';
  end if;

  select r.business_id into v_business_id
    from public.reviews r
   where r.id = p_review_id;
  if not found then
    raise exception using errcode = 'P0001', message = 'REVIEW_NOT_FOUND';
  end if;
  -- Business row first, review row second: the order purge_business takes them
  -- in (it deletes the business and cascades). See the header, LOCK ORDER.
  perform 1 from public.businesses b where b.id = v_business_id for no key update;

  select r.id, r.business_id, r.status, r.flagged_reason, r.flagged_at, r.deleted_at
    into v_review
    from public.reviews r
   where r.id = p_review_id
     for update;
  if not found or v_review.deleted_at is not null then
    raise exception using errcode = 'P0001', message = 'REVIEW_NOT_FOUND';
  end if;

  -- Every action leaves the states it accepts (hide: published or flagged ->
  -- removed; restore: removed -> published; dismiss_report: an open report ->
  -- none), so under the row lock a double click or two admins deciding at once
  -- finds the review already moved and is refused: one audit row per decision.
  if p_action = 'hide' and v_review.status in ('published', 'flagged') then
    v_new_status := 'removed';
    v_audit := 'review.hidden';
    update public.reviews r
       set status         = 'removed',
           removed_reason = v_reason,
           removed_by     = p_actor_id,
           removed_at     = now(),
           flagged_reason = null,
           flagged_by     = null,
           flagged_at     = null,
           updated_by     = p_actor_id
     where r.id = v_review.id;

  elsif p_action = 'restore' and v_review.status = 'removed' then
    v_new_status := 'published';
    v_audit := 'review.restored';
    update public.reviews r
       set status         = 'published',
           removed_reason = null,
           removed_by     = null,
           removed_at     = null,
           updated_by     = p_actor_id
     where r.id = v_review.id;

  elsif p_action = 'dismiss_report'
        and v_review.status = 'published'
        and v_review.flagged_at is not null then
    v_new_status := 'published';
    v_audit := 'review.report_dismissed';
    update public.reviews r
       set flagged_reason = null,
           flagged_by     = null,
           flagged_at     = null,
           updated_by     = p_actor_id
     where r.id = v_review.id;

  else
    raise exception using errcode = 'P0001', message = 'MODERATION_INVALID_STATE';
  end if;

  -- `before` keeps the merchant's report, which the row itself no longer does.
  insert into public.audit_logs
    (actor_id, actor_kind, actor_role, business_id, action,
     entity_type, entity_id, before, after, reason, request_id)
  values
    (p_actor_id, 'admin', v_admin_role, v_review.business_id, v_audit,
     'review', v_review.id,
     jsonb_build_object('status', v_review.status, 'report', v_review.flagged_reason),
     jsonb_build_object('status', v_new_status),
     v_reason, p_request_id);

  return jsonb_build_object('review_id', v_review.id, 'status', v_new_status);
end
$fn$;

-- ============================================================ 8. RLS and grants
alter table public.reviews enable row level security;

-- Supabase's default privileges hand a new table to every client role.
revoke all on table public.reviews from public, anon, authenticated, service_role;
grant select (id, business_id, consumer_id, rating, comment, status,
              is_verified_customer, reply_text, replied_at, edited_at,
              created_at, updated_at, deleted_at)
  on table public.reviews to authenticated;
grant select, insert, update, delete on table public.reviews to service_role;

create policy reviews_author_select on public.reviews
  for select to authenticated
  using (consumer_id = (select auth.uid()));

create policy reviews_staff_select on public.reviews
  for select to authenticated
  using (deleted_at is null
         and private.is_active_staff(business_id, array['owner', 'manager']));

create policy reviews_admin_select on public.reviews
  for select to authenticated
  using (private.is_admin());

-- Already covered where businesses carries a table-level SELECT; restated so
-- the two columns are readable wherever the rest of the public row is.
grant select (rating_avg, rating_count) on table public.businesses to anon, authenticated;

-- Trigger and helper functions: nobody calls these directly.
revoke all on function private.refresh_business_rating() from public, anon, authenticated;
revoke all on function private.review_display_name(text, text) from public, anon, authenticated;
revoke all on function private.review_block_reason(uuid, uuid) from public, anon, authenticated;

revoke all on function public.submit_review(uuid, integer, text)
  from public, anon, authenticated;
grant execute on function public.submit_review(uuid, integer, text)
  to authenticated;

revoke all on function public.delete_my_review(uuid)
  from public, anon, authenticated;
grant execute on function public.delete_my_review(uuid)
  to authenticated;

revoke all on function public.my_review_state(uuid)
  from public, anon, authenticated;
grant execute on function public.my_review_state(uuid)
  to authenticated;

revoke all on function public.list_business_reviews(uuid, integer, timestamptz, uuid)
  from public, anon, authenticated;
grant execute on function public.list_business_reviews(uuid, integer, timestamptz, uuid)
  to anon, authenticated, service_role;

revoke all on function public.list_reviews_for_business(uuid, integer, timestamptz, uuid)
  from public, anon, authenticated;
grant execute on function public.list_reviews_for_business(uuid, integer, timestamptz, uuid)
  to authenticated;

revoke all on function public.reply_to_review(uuid, text)
  from public, anon, authenticated;
grant execute on function public.reply_to_review(uuid, text)
  to authenticated;

revoke all on function public.report_review(uuid, text)
  from public, anon, authenticated;
grant execute on function public.report_review(uuid, text)
  to authenticated;

revoke all on function public.admin_moderate_review(uuid, uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.admin_moderate_review(uuid, uuid, text, text, text)
  to service_role;

-- These six read the caller from auth.uid(), which is null for the service
-- role, so it has no use for them (0052's hygiene rule).
revoke execute on function public.submit_review(uuid, integer, text) from service_role;
revoke execute on function public.delete_my_review(uuid) from service_role;
revoke execute on function public.my_review_state(uuid) from service_role;
revoke execute on function public.list_reviews_for_business(uuid, integer, timestamptz, uuid) from service_role;
revoke execute on function public.reply_to_review(uuid, text) from service_role;
revoke execute on function public.report_review(uuid, text) from service_role;
