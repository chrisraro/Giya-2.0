-- ============================================================================
-- 0089_admin_roster_and_business_create_atomicity.sql
-- Two race windows in the admin console, both of the same shape: a guard that
-- is a read followed by a write through PostgREST, so two requests at the same
-- instant both pass it. WRITTEN, NOT APPLIED: the owner runs this in the
-- Supabase SQL Editor, some time after the code that calls it has deployed.
-- Safe to re-run.
--
-- BLOCK 1  The last active super_admin. src/features/admin/admins.ts refuses a
--   demotion or deactivation that would leave nobody able to manage admins, by
--   counting and then writing. Two super_admins demoting EACH OTHER both count
--   two, both write, and the roster is locked out of itself until someone
--   edits the table by hand. The app's post-write recount narrows that and
--   cannot close it. A BEFORE UPDATE OR DELETE trigger can: it takes a
--   transaction-scoped advisory lock, so the second writer waits for the first
--   to commit, and then counts.
--
--   It only does any of that for a row that IS an active super_admin and is
--   about to stop being one. Adding an admin, promoting one, reactivating one
--   and every change to an admin or support row return on the first test, with
--   no lock taken.
--
--   READ COMMITTED is what makes the count correct: each statement in a
--   volatile plpgsql function takes a fresh snapshot, so the count after the
--   lock sees what the first writer committed. PostgREST and the SQL Editor
--   both run READ COMMITTED. The count deliberately takes no row locks: the
--   executor has already locked the subject row before a BEFORE ROW trigger
--   fires, so two racers each hold the row the other would need, and a
--   `for update` here would turn a clean refusal into a deadlock.
--
--   The trigger also fires on the ON DELETE CASCADE from profiles, so deleting
--   the profile of the last active super_admin is refused too. That is
--   intended: it is the same lockout by another route.
--
-- BLOCK 2  Admin-created businesses. src/features/admin/business-create.ts
--   inserted the business, then the audit row (deleting the business when that
--   failed), and guarded against a double submit by reading for a recent
--   business of the same name and then inserting. Two same-instant submits both
--   read nothing and both insert: two draft businesses, two owner invites.
--   admin_create_business holds an advisory lock on (actor, name) across the
--   check and the insert, and writes the business and its audit row in one
--   transaction, so there is no state in which one exists without the other.
--
--   The owner invite stays in app code: it sends an email and calls Supabase
--   Auth, which SQL cannot do. public.register_business (0003) is not reused
--   because it creates the business for auth.uid(), which would make the admin
--   the owner.
-- ============================================================================

-- ============================================================ 1. last super_admin
-- SECURITY DEFINER so the count is the table's truth whoever the writer is:
-- platform_admins_select (0002) shows a non-admin caller only their own row,
-- and a count taken under that policy would refuse everything.
create or replace function private.guard_last_super_admin()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  -- Only a row leaving the set of active super_admins can empty it.
  if not (old.role = 'super_admin' and old.is_active) then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if tg_op = 'UPDATE' and new.role = 'super_admin' and new.is_active then
    return new;
  end if;

  -- One key for the whole roster: these changes are rare, and serialising all
  -- of them is the point.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('giya.platform_admins.last_super_admin', 0));

  -- Rows already changed earlier in this same statement are visible here, so
  -- `update ... set is_active = false` over every row is refused at the last.
  if not exists (
    select 1 from public.platform_admins pa
     where pa.user_id <> old.user_id
       and pa.role = 'super_admin'
       and pa.is_active
  ) then
    raise exception using errcode = 'P0001', message = 'LAST_SUPER_ADMIN';
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end
$fn$;

revoke all on function private.guard_last_super_admin() from public, anon, authenticated;

drop trigger if exists platform_admins_guard_last_super_admin on public.platform_admins;
create trigger platform_admins_guard_last_super_admin
  before update or delete on public.platform_admins
  for each row execute function private.guard_last_super_admin();

-- ============================================================ 2. admin_create_business
-- Raises, all with a bare token as the message so the app can match it:
--   CREATE_FORBIDDEN (42501)  p_actor_id is not an ACTIVE admin or super_admin
--   DUPLICATE        (P0001)  this actor created this name under 2 minutes ago
--   SLUG_TAKEN       (P0001)  businesses_slug_key; the app retries once
-- p_city_id is last and defaulted because it is the only optional input.
create or replace function public.admin_create_business(
  p_actor_id uuid,
  p_name text,
  p_slug text,
  p_business_type_id uuid,
  p_owner_email text,
  p_city_id uuid default null
)
returns table (business_id uuid, business_name text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text;
  v_id uuid;
  v_name text;
  v_constraint text;
begin
  -- The actor, by table truth, before anything about the business is looked
  -- at: the same order consequences.ts gives its guards. p_actor_id comes from
  -- the service-role caller (the session admin's own id), and re-checking it
  -- here is what makes a future grant mistake survivable (0081). 'support' is
  -- read-only everywhere (doc 01).
  select pa.role into v_role
    from public.platform_admins pa
   where pa.user_id = p_actor_id and pa.is_active = true;
  if v_role is null or v_role not in ('admin', 'super_admin') then
    raise exception using errcode = '42501', message = 'CREATE_FORBIDDEN';
  end if;

  if p_owner_email is null or btrim(p_owner_email) = '' then
    raise exception using errcode = '22023', message = 'OWNER_EMAIL_REQUIRED';
  end if;

  -- Held to the end of the transaction, so a second submit of the same form
  -- waits here until the first has committed and then finds its row below.
  -- Keyed on the actor as well as the name: another admin's shop of the same
  -- name is not a repeat and must not queue behind this one.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'giya.admin_create_business:' || p_actor_id::text || ':' || coalesce(p_name, ''), 0));

  -- The same window the app used (REPEAT_WINDOW_MS in business-create.ts):
  -- long enough for a double-click or a retry after a slow response, short
  -- enough that a real second shop of one name only has to wait a moment.
  if exists (
    select 1 from public.businesses b
     where b.created_by = p_actor_id
       and b.name = p_name
       and b.created_at >= now() - interval '2 minutes'
  ) then
    raise exception using errcode = 'P0001', message = 'DUPLICATE';
  end if;

  begin
    insert into public.businesses as b
      (name, slug, status, business_type_id, city_id, created_by, updated_by)
    values
      (p_name, p_slug, 'draft', p_business_type_id, p_city_id, p_actor_id, p_actor_id)
    returning b.id, b.name into v_id, v_name;
  exception when unique_violation then
    -- Only the slug: any other unique violation is a different problem and
    -- must not be retried as though a new suffix would fix it.
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'businesses_slug_key' then
      raise exception using errcode = 'P0001', message = 'SLUG_TAKEN';
    end if;
    raise;
  end;

  -- Golden rule 6, in the same transaction as the row it describes. The row
  -- is the one business-create.ts wrote, except that actor_role is the role
  -- the table holds rather than the one the session claimed.
  insert into public.audit_logs
    (actor_id, actor_kind, actor_role, business_id, action, entity_type, entity_id, before, after, reason)
  values
    (p_actor_id, 'admin', v_role, v_id, 'business.created', 'business', v_id, null,
     pg_catalog.jsonb_build_object('name', v_name, 'status', 'draft', 'ownerEmail', p_owner_email),
     'Created by an admin on behalf of ' || p_owner_email);

  business_id := v_id;
  business_name := v_name;
  return next;
end
$$;

-- create or replace re-applies Supabase's default execute grants, which is how
-- 0076 shipped exposed; restated on every run.
revoke all on function public.admin_create_business(uuid, text, text, uuid, text, uuid)
  from public, anon, authenticated;
grant execute on function public.admin_create_business(uuid, text, text, uuid, text, uuid)
  to service_role;
