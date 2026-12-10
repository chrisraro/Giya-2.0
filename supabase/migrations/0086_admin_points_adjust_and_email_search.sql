-- ============================================================================
-- 0086_admin_points_adjust_and_email_search.sql
-- WRITTEN, NOT APPLIED: MCP writes are disabled, so the owner runs this in the
-- Supabase SQL Editor. Re-runnable (create or replace, create index if not
-- exists). The app deployed alongside it works before this is applied: the
-- adjustment action answers "not available yet" and the consumer search falls
-- back to 0063's exact email match.
--
-- BLOCK 1  public.admin_adjust_points - a platform admin corrects a consumer's
--   points at one business (doc 35 section 8). Until now the only admin ledger
--   writer was the clawback (0031), which can only reverse one receipt's earn.
--
--   NO NEW LEDGER TYPE. `points_transactions.type` has carried 'adjust' since
--   0012, with `adjust_reason` and `actor_id` beside it, and every function
--   that branches on type already treats it correctly (live-verified against
--   the deployed bodies, not just the migration files):
--     * private.points_lot_remainders (0045): a positive adjust is a lot, a
--       negative adjust is a debit drained FIFO by expiry. expire_points and
--       points_expiry_warn read lots through it.
--     * public.balance_check (0059): sum(points) over every type.
--     * private.fixed_per_visit_already_paid (0039), campaign_points_awarded
--       and campaign_customer_earn_count (0041): type = 'earn' only, so an
--       adjustment never counts as a visit or spends a campaign budget.
--   So this migration adds a writer, not a type, and changes none of them.
--
--   RULES
--     * Actor: an ACTIVE platform admin with role admin or super_admin, by
--       table truth (allow-list, so a future role is refused by default).
--     * p_delta: a non-zero integer within +/- 100000. The bound is a typo
--       guard, not a policy: a correction larger than that can still be made,
--       as several calls that each leave their own ledger and audit row.
--     * ONE ledger row per call. A debit that would take the balance below
--       zero is REFUSED (ADJUST_INSUFFICIENT_BALANCE), not clamped: an admin
--       typed an exact figure, and silently writing a different one is worse
--       than asking again. (Clawback clamps because its amount is not typed.)
--     * A credit is stamped expires_at = now() + 12 months, the same flat
--       platform rule 0042 made authoritative inside award_receipt_points.
--       A debit carries no expiry, like every other negative row.
--     * lifetime_points is NOT touched. It counts what a consumer earned by
--       buying; a correction changes what they can spend, not what they earned.
--     * Serialised on the business_customers row lock (for update), the same
--       lock award, claim, clawback and expire take, so a concurrent spend and
--       a debit cannot both read the same balance.
--     * The pair must already exist in business_customers. This function never
--       creates a customer record: an admin corrects a relationship, it does
--       not invent one. ADJUST_CUSTOMER_NOT_FOUND otherwise.
--     * One audit_logs row (actor_kind 'admin', action 'points.adjusted', doc
--       35 section 8) with the balance before and after, in this transaction.
--
--   IDEMPOTENCY. p_request_id is required and is stored on the ledger row
--   (rule_snapshot.request_id). A repeat with the same id returns the first
--   result with "replayed": true and writes nothing. A repeat whose consumer,
--   business or delta differ is refused (ADJUST_REQUEST_MISMATCH) rather than
--   answered with a result for a different request. Two guards, because this
--   is the money path: an advisory lock on the id makes concurrent repeats
--   queue, and the unique index pt_adjust_request_once makes a second row
--   impossible even if the lock is ever removed.
--
--   Errors (P0001, stable strings the service maps to sentences):
--     ADJUST_REASON_REQUIRED, ADJUST_INPUT_INVALID, ADJUST_DELTA_INVALID,
--     ADJUST_FORBIDDEN, ADJUST_REQUEST_MISMATCH, ADJUST_CUSTOMER_NOT_FOUND,
--     ADJUST_INSUFFICIENT_BALANCE.
--
-- BLOCK 2  public.admin_search_consumers_by_email - /admin/consumers could only
--   match an email when the whole address was typed, because 0063's
--   find_auth_user_by_email is an exact match and profiles has no email column.
--   This is the contains match: case-insensitive, with %, _ and backslash in
--   the query escaped so they match themselves, a 3-character floor (shorter
--   returns no rows, so it cannot be used to page through every address) and a
--   limit capped at 50. Returns id and email only. The function owner
--   (postgres) can select from auth.users; live-verified.
--   A sequential scan of auth.users. Fine at this size; if it ever is not,
--   the fix is a trigram index, which belongs to a migration that measures it.
--
-- Both functions: SECURITY DEFINER, search_path pinned to '', service_role
-- only. Grants restated after create or replace, which re-applies Supabase's
-- default PUBLIC execute grant (how 0076 shipped exposed).
--
-- Docs: docs/30-modules/35-points-engine.md section 8,
-- docs/30-modules/31-admin-portal.md section 4.2,
-- docs/20-data/23-schema-campaigns.md (points_transactions).
-- ============================================================================

-- ============================================================ 1. admin_adjust_points

-- The structural half of the idempotency guarantee. Partial, so it costs
-- nothing for the earn/redeem rows that never carry a request id.
create unique index if not exists pt_adjust_request_once
  on public.points_transactions ((rule_snapshot ->> 'request_id'))
  where type = 'adjust' and rule_snapshot ? 'request_id';

create or replace function public.admin_adjust_points(
  p_consumer_id uuid,
  p_business_id uuid,
  p_delta       integer,
  p_reason      text,
  p_actor_id    uuid,
  p_request_id  text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason     text;
  v_request_id text;
  v_role       text;
  v_prior      record;
  v_balance    integer;
  v_after      integer;
  v_expires_at timestamptz;
  v_txn_id     uuid;
begin
  -- Guard order matches consequences.ts: reason, input, actor, then subject.
  v_reason := nullif(btrim(coalesce(p_reason, '')), '');
  if v_reason is null then
    raise exception using errcode = 'P0001', message = 'ADJUST_REASON_REQUIRED';
  end if;

  v_request_id := nullif(btrim(coalesce(p_request_id, '')), '');
  if p_consumer_id is null or p_business_id is null or p_actor_id is null
     or v_request_id is null or length(v_request_id) > 200 then
    raise exception using errcode = 'P0001', message = 'ADJUST_INPUT_INVALID';
  end if;

  if p_delta is null or p_delta = 0 or p_delta > 100000 or p_delta < -100000 then
    raise exception using errcode = 'P0001', message = 'ADJUST_DELTA_INVALID';
  end if;

  -- Table truth, before anything about the subject is read: a caller probing
  -- ids learns "forbidden", not "that pair exists".
  select pa.role into v_role
    from public.platform_admins pa
   where pa.user_id = p_actor_id and pa.is_active = true;
  if v_role is null or v_role not in ('admin', 'super_admin') then
    raise exception using errcode = 'P0001', message = 'ADJUST_FORBIDDEN';
  end if;

  -- Concurrent repeats of one request queue here. The second one then finds
  -- the first one's committed row below (read committed: a new statement, a
  -- new snapshot) instead of racing it to the unique index.
  perform pg_advisory_xact_lock(hashtextextended('admin_adjust_points:' || v_request_id, 0));

  -- The predicate restates pt_adjust_request_once so this is an index probe.
  select pt.id, pt.business_id, pt.consumer_id, pt.points, pt.balance_after, pt.expires_at
    into v_prior
    from public.points_transactions pt
   where pt.type = 'adjust'
     and pt.rule_snapshot ? 'request_id'
     and pt.rule_snapshot ->> 'request_id' = v_request_id;
  if found then
    if v_prior.business_id <> p_business_id
       or v_prior.consumer_id <> p_consumer_id
       or v_prior.points <> p_delta then
      raise exception using errcode = 'P0001', message = 'ADJUST_REQUEST_MISMATCH';
    end if;
    return jsonb_build_object(
      'transaction_id', v_prior.id,
      'delta',          v_prior.points,
      'balance_before', v_prior.balance_after - v_prior.points,
      'balance_after',  v_prior.balance_after,
      'expires_at',     v_prior.expires_at,
      'replayed',       true
    );
  end if;

  select bc.points_balance into v_balance
    from public.business_customers bc
   where bc.business_id = p_business_id
     and bc.consumer_id = p_consumer_id
     for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'ADJUST_CUSTOMER_NOT_FOUND';
  end if;

  v_after := v_balance + p_delta;
  if v_after < 0 then
    raise exception using errcode = 'P0001', message = 'ADJUST_INSUFFICIENT_BALANCE';
  end if;

  -- 0042's flat rule, from this insert's own clock (created_at defaults to the
  -- same now()). Only a credit is a lot that can expire.
  if p_delta > 0 then
    v_expires_at := now() + interval '12 months';
  end if;

  insert into public.points_transactions
    (business_id, consumer_id, type, points, balance_after,
     rule_snapshot, adjust_reason, actor_id, expires_at)
  values
    (p_business_id, p_consumer_id, 'adjust', p_delta, v_after,
     -- doc 35 ("Snapshots for other types"): adjust stores {actor_role, cap_state}.
     -- A platform admin has no daily cap; request_id is the idempotency key.
     jsonb_build_object(
       'engine',     'points/v1',
       'source',     'admin',
       'actor_role', v_role,
       'cap_state',  'uncapped',
       'request_id', v_request_id
     ),
     v_reason, p_actor_id, v_expires_at)
  returning id into v_txn_id;

  update public.business_customers bc
     set points_balance = v_after
   where bc.business_id = p_business_id
     and bc.consumer_id = p_consumer_id;

  -- The subject is the consumer, as for the other consumer-level admin actions
  -- (fraud.cooldown_applied); the business is in business_id and the ledger
  -- row is named in `after`, the shape fraud.clawback_applied uses.
  insert into public.audit_logs
    (actor_id, actor_kind, actor_role, business_id, action,
     entity_type, entity_id, before, after, reason, request_id)
  values
    (p_actor_id, 'admin', v_role, p_business_id,
     'points.adjusted', 'consumer', p_consumer_id,
     jsonb_build_object('points_balance', v_balance),
     jsonb_build_object(
       'points_balance', v_after,
       'delta',          p_delta,
       'transaction_id', v_txn_id,
       'expires_at',     v_expires_at
     ),
     v_reason, v_request_id);

  return jsonb_build_object(
    'transaction_id', v_txn_id,
    'delta',          p_delta,
    'balance_before', v_balance,
    'balance_after',  v_after,
    'expires_at',     v_expires_at,
    'replayed',       false
  );
end
$$;

revoke all on function public.admin_adjust_points(uuid, uuid, integer, text, uuid, text)
  from public, anon, authenticated;
grant execute on function public.admin_adjust_points(uuid, uuid, integer, text, uuid, text)
  to service_role;

-- ============================================================ 2. partial email search

create or replace function public.admin_search_consumers_by_email(
  p_query text,
  p_limit integer default 20
)
returns table (id uuid, email text)
language sql
stable
security definer
set search_path = ''
as $$
  select u.id, u.email::text
    from auth.users u
   where length(btrim(coalesce(p_query, ''))) >= 3
     -- Backslash first, so the escapes added for % and _ are not re-escaped.
     and u.email ilike
           '%' || replace(replace(replace(btrim(p_query), '\', '\\'), '%', '\%'), '_', '\_') || '%'
           escape '\'
   order by u.email, u.id
   limit least(greatest(coalesce(p_limit, 20), 1), 50)
$$;

revoke all on function public.admin_search_consumers_by_email(text, integer)
  from public, anon, authenticated;
grant execute on function public.admin_search_consumers_by_email(text, integer)
  to service_role;
