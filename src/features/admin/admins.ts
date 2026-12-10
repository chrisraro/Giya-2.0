import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { createServiceRoleClient } from "@/lib/supabase/service";
import type { Database, Json } from "@/lib/supabase/types";

import type { AdminRole } from "./access";
import { loadEmails } from "./auth-emails";
import { reasonProblem } from "./presenter";
import type { PlatformAdminItem } from "./types";

// ===========================================================================
// Platform admin management (doc 31 section 4.1): who is on the roster, and
// the only code that changes it.
//
// ---------------------------------------------------------------------------
// THIS FILE DECIDES WHO HOLDS THE KEYS TO EVERYTHING ELSE IN THIS TREE.
// ---------------------------------------------------------------------------
// Every other admin surface asks `platform_admins` whether its caller may act.
// This is the surface that writes that table, so a hole here is a hole in all
// of them. `platform_admins` has no client write policy at all (0002, RLS P4:
// "service role only"), so these are service-role writes and the fences are
// the ones written below, in this order - the same normative order
// `consequences.ts` documents, with one guard added:
//
//   1. A non-blank reason                              -> REASON_REQUIRED
//   2. The actor is an ACTIVE super_admin, by TABLE
//      TRUTH and not by the claim they arrived with    -> FORBIDDEN
//   3. The subject exists                              -> NOT_FOUND
//   4. The action changes something                    -> INVALID_STATE
//   5. It does not remove the last active super_admin  -> LAST_SUPER_ADMIN
//   6. Write the change
//   7. Write exactly one `actor_kind='admin'` audit row; on failure UNDO 6
//
// GUARD 2 IS SUPER_ADMIN, NOT `canActOnLadder`. Doc 01's matrix and doc 31's
// route table give `/admin/admins` to super_admin alone: an `admin` who could
// promote themselves is a super_admin with extra steps.
//
// ---------------------------------------------------------------------------
// GUARD 5, AND WHY IT IS CHECKED THREE TIMES.
// ---------------------------------------------------------------------------
// With no active super_admin, nobody can pass guard 2, so nobody can ever add
// one back from this screen: the platform is locked out of its own admin
// management until someone edits the table by hand. Doc 31 registers the
// refusal as `409 LAST_SUPER_ADMIN`.
//
// The check is two PostgREST round trips (count, then write), not one
// transaction, and this slice may not add the RPC that would make it one. So
// two super_admins demoting EACH OTHER at the same instant can both pass the
// pre-check. The post-check closes that: after the write, the active
// super_admins are counted again, and if there are none the write is undone
// and refused. Both racers see zero, both undo, and the roster is back where it
// started - which is the safe direction to fail in.
//
// That post-check is itself a read after a write, so it narrows the window
// without closing it (a racer that counts before the other's write lands sees
// one). 0089 closes it where it can be closed: a trigger on `platform_admins`
// takes a transaction-scoped advisory lock and raises `LAST_SUPER_ADMIN` when
// the statement would leave nobody. The pre-check stays first because it
// answers the ordinary case without a failed write in the logs; the post-check
// stays because this code runs before the migration is applied; the trigger is
// the backstop that holds whoever the writer is.
//
// AUDIT. Doc 31 names `admin.role_changed` and `admin.deactivated`. Adding and
// reactivating need verbs too; `admin.added` and `admin.reactivated` follow the
// same shape, and 0022 constrains the shape of `action` rather than its
// vocabulary so a new verb needs no migration. `before`/`after` carry role and
// active state only - never the email (doc 15: PII-minimised diffs).
//
// Docs: docs/30-modules/31-admin-portal.md section 4.1 and section 11,
// docs/00-product/01-personas-roles.md, supabase/migrations/0002_identity.sql,
// 0022_audit_logs.sql, 0063_find_auth_user_by_email.sql,
// 0089_admin_roster_and_business_create_atomicity.sql.
// ===========================================================================

const ENTITY_ADMIN = "platform_admins";

const ACTION_ADDED = "admin.added";
const ACTION_ROLE_CHANGED = "admin.role_changed";
const ACTION_DEACTIVATED = "admin.deactivated";
const ACTION_REACTIVATED = "admin.reactivated";

export type AdminManageErrorCode =
  | "REASON_REQUIRED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID_STATE"
  | "LAST_SUPER_ADMIN"
  | "WRITE_FAILED"
  | "AUDIT_WRITE_FAILED"
  | "DEPENDENCY_UNAVAILABLE";

export interface AdminManageFailure {
  ok: false;
  code: AdminManageErrorCode;
  message: string;
}

export type AdminManageOutcome = { ok: true } | AdminManageFailure;

function fail(code: AdminManageErrorCode, message: string): AdminManageFailure {
  return { ok: false, code, message };
}

export interface AdminManageDeps {
  /** MUST be the service-role client: `platform_admins` has no client write policy. */
  supabase: SupabaseClient<Database>;
}

export function defaultAdminManageDeps(): AdminManageDeps | null {
  const supabase = createServiceRoleClient();
  if (supabase === null) {
    console.error(
      "[admin/admins] SUPABASE_SERVICE_ROLE_KEY is not configured; the admin roster cannot be read or changed",
    );
    return null;
  }
  return { supabase };
}

const UNAVAILABLE = "This is not available right now. Nothing was changed.";
const LAST_SUPER_ADMIN =
  "This is the last active super admin. Make someone else a super admin first, or nobody will be able to manage admins.";

/** The actor, resolved by the server action from the session. Never a role: see guard 2. */
export interface AdminManageActor {
  actorId: string;
  /** Correlates the audit row with the request log line (doc 25). */
  requestId: string;
}

interface AdminRow {
  user_id: string;
  role: string;
  is_active: boolean;
}

// ---------------------------------------------------------------------------
// The read
// ---------------------------------------------------------------------------

/**
 * Every platform admin, active first, then by when they were added. Null means
 * the roster could not be read; the screen must not show that as an empty one.
 *
 * Read through the service role because `platform_admins_select` (0002) shows
 * a caller only their own row unless a super_admin CLAIM is present, and the
 * claim hook is not enabled on this project. The page's gate is the fence, and
 * doc 31 lets every admin role see who the admins are.
 */
export async function listPlatformAdmins(
  deps: AdminManageDeps | null = defaultAdminManageDeps(),
): Promise<PlatformAdminItem[] | null> {
  if (deps === null) return null;

  const { data, error } = await deps.supabase
    .from("platform_admins")
    .select("user_id, role, is_active, created_at")
    .order("is_active", { ascending: false })
    .order("created_at", { ascending: true });

  if (error !== null) {
    console.error("[admin/admins] roster read failed", error);
    return null;
  }

  const rows = (data ?? []) as Array<AdminRow & { created_at: string }>;
  if (rows.length === 0) return [];

  const ids = rows.map((row) => row.user_id);
  const [names, emails] = await Promise.all([
    loadNames(deps, ids),
    loadEmails(deps.supabase, ids),
  ]);

  return rows.map((row) => ({
    userId: row.user_id,
    displayName: names.get(row.user_id) ?? null,
    email: emails.get(row.user_id) ?? null,
    role: row.role,
    isActive: row.is_active,
    addedAt: row.created_at,
  }));
}

async function loadNames(
  deps: AdminManageDeps,
  userIds: readonly string[],
): Promise<Map<string, string>> {
  const { data, error } = await deps.supabase
    .from("profiles")
    .select("id, display_name")
    .in("id", userIds);

  if (error !== null) {
    console.error("[admin/admins] admin name read failed", error);
    return new Map();
  }
  return new Map(
    ((data ?? []) as Array<{ id: string; display_name: string }>).map((row) => [
      row.id,
      row.display_name,
    ]),
  );
}

// ---------------------------------------------------------------------------
// Guards
// ---------------------------------------------------------------------------

/** Guard 1. Same predicate the client island runs, so both refuse identically. */
function checkReason(reason: string): { ok: true; reason: string } | AdminManageFailure {
  const problem = reasonProblem(reason);
  if (problem !== null) return fail("REASON_REQUIRED", problem);
  return { ok: true, reason: reason.trim() };
}

/**
 * Guard 2, by table truth. The action layer already resolved the session and
 * saw a super_admin; this re-reads because that read gated a page and this one
 * gates a write to the table every other gate depends on (doc 12: "revocation
 * must be immediate ... also verify against the table server-side").
 */
async function assertSuperAdmin(
  deps: AdminManageDeps,
  actorId: string,
): Promise<{ ok: true; role: AdminRole } | AdminManageFailure> {
  const { data, error } = await deps.supabase
    .from("platform_admins")
    .select("user_id, role, is_active")
    .eq("user_id", actorId)
    .eq("is_active", true)
    .maybeSingle<AdminRow>();

  if (error !== null) {
    console.error("[admin/admins] actor verification failed", error);
    return fail("FORBIDDEN", "Your admin access could not be confirmed. Sign in again.");
  }
  if (data === null || data.role !== "super_admin") {
    return fail("FORBIDDEN", "Only a super admin can manage platform admins.");
  }
  return { ok: true, role: "super_admin" };
}

/** Guard 3. */
async function readSubject(
  deps: AdminManageDeps,
  userId: string,
): Promise<{ ok: true; row: AdminRow | null } | AdminManageFailure> {
  const { data, error } = await deps.supabase
    .from("platform_admins")
    .select("user_id, role, is_active")
    .eq("user_id", userId)
    .maybeSingle<AdminRow>();

  if (error !== null) {
    console.error("[admin/admins] subject read failed", error);
    return fail("WRITE_FAILED", "That admin could not be read. Try again.");
  }
  return { ok: true, row: data };
}

/**
 * The ids of every ACTIVE super_admin, or null when they could not be counted.
 * Null FAILS CLOSED at both call sites: a guard that cannot count must refuse.
 */
async function activeSuperAdminIds(deps: AdminManageDeps): Promise<string[] | null> {
  const { data, error } = await deps.supabase
    .from("platform_admins")
    .select("user_id")
    .eq("role", "super_admin")
    .eq("is_active", true);

  if (error !== null) {
    console.error("[admin/admins] super admin count failed", error);
    return null;
  }
  return ((data ?? []) as Array<{ user_id: string }>).map((row) => row.user_id);
}

/**
 * Guard 5, pre-write. Only a change that takes an ACTIVE super_admin out of
 * that set can trip it; every other change returns null without a read.
 */
async function lastSuperAdminProblem(
  deps: AdminManageDeps,
  subject: AdminRow,
  next: { role: string; isActive: boolean },
): Promise<AdminManageFailure | null> {
  const isNow = subject.role === "super_admin" && subject.is_active;
  const willBe = next.role === "super_admin" && next.isActive;
  if (!isNow || willBe) return null;

  const ids = await activeSuperAdminIds(deps);
  if (ids === null) return fail("WRITE_FAILED", "The roster could not be checked. Nothing was changed.");
  if (ids.every((id) => id === subject.user_id)) return fail("LAST_SUPER_ADMIN", LAST_SUPER_ADMIN);
  return null;
}

// ---------------------------------------------------------------------------
// The write, the audit row and the undo
// ---------------------------------------------------------------------------

async function writeAuditRow(
  deps: AdminManageDeps,
  input: {
    actor: AdminManageActor;
    actorRole: AdminRole;
    action: string;
    subjectId: string;
    before: Json;
    after: Json;
    reason: string;
  },
): Promise<boolean> {
  const { error } = await deps.supabase.from("audit_logs").insert({
    actor_id: input.actor.actorId,
    // "admin" is what makes 0022 refuse a blank reason at the database.
    actor_kind: "admin",
    actor_role: input.actorRole,
    // Platform-level: the roster belongs to no tenant (doc 25 permits null).
    business_id: null,
    action: input.action,
    entity_type: ENTITY_ADMIN,
    entity_id: input.subjectId,
    before: input.before,
    after: input.after,
    reason: input.reason,
    request_id: input.actor.requestId,
  });

  if (error !== null) {
    console.error("[admin/admins] audit write failed", error);
    return false;
  }
  return true;
}

/**
 * `refused` is 0089's trigger saying this statement would leave no active
 * super_admin. It is told apart from `failed` so the admin gets the sentence
 * that tells them what to do, not "could not be saved".
 */
type RosterWrite = "ok" | "refused" | "failed";

async function updateAdmin(
  deps: AdminManageDeps,
  userId: string,
  values: { role?: string; is_active?: boolean },
  actorId: string,
): Promise<RosterWrite> {
  const { error } = await deps.supabase
    .from("platform_admins")
    .update({ ...values, updated_by: actorId })
    .eq("user_id", userId);

  if (error === null) return "ok";
  // The trigger raises the bare token as its message (0089), the same way
  // 0084 raises ACCOUNT_SUSPENDED.
  if (error.message.includes("LAST_SUPER_ADMIN")) return "refused";
  console.error("[admin/admins] roster write failed", error);
  return "failed";
}

/**
 * Put a row back after its audit row failed, or after the post-write guard
 * found no super_admin left. Best effort, and loud when it fails: an admin
 * roster change standing with no audit row is exactly what doc 15 forbids, so
 * the one thing left to do is make it findable.
 */
async function revert(
  deps: AdminManageDeps,
  userId: string,
  values: { role?: string; is_active?: boolean },
  actorId: string,
  label: string,
): Promise<void> {
  const restored = await updateAdmin(deps, userId, values, actorId);
  if (restored !== "ok") {
    console.error(
      `[admin/admins] UNAUDITED CHANGE: the ${label} on platform_admins.${userId} could not be recorded and could not be reverted`,
      { values, actorId },
    );
    return;
  }
  console.warn(`[admin/admins] the ${label} on platform_admins.${userId} was reverted`);
}

/**
 * Steps 5 (post-check) to 7 for the two in-place changes, which differ only in
 * which column moves and which verb records it.
 */
async function applyChange(
  deps: AdminManageDeps,
  input: {
    actor: AdminManageActor;
    actorRole: AdminRole;
    subject: AdminRow;
    next: { role?: string; is_active?: boolean };
    previous: { role?: string; is_active?: boolean };
    action: string;
    reason: string;
    label: string;
  },
): Promise<AdminManageOutcome> {
  const { actor, subject } = input;

  const blocked = await lastSuperAdminProblem(deps, subject, {
    role: input.next.role ?? subject.role,
    isActive: input.next.is_active ?? subject.is_active,
  });
  if (blocked !== null) return blocked;

  const written = await updateAdmin(deps, subject.user_id, input.next, actor.actorId);
  // Guard 5, in the database: the statement was refused, so there is nothing
  // to undo and nothing to audit.
  if (written === "refused") return fail("LAST_SUPER_ADMIN", LAST_SUPER_ADMIN);
  if (written === "failed") {
    return fail("WRITE_FAILED", "The change could not be saved. Nothing was changed.");
  }

  // Guard 5, post-write: the only thing closing the race until 0089 is
  // applied, and harmless after it. See the header.
  const remaining = await activeSuperAdminIds(deps);
  if (remaining === null || remaining.length === 0) {
    await revert(deps, subject.user_id, input.previous, actor.actorId, input.label);
    return remaining === null
      ? fail("WRITE_FAILED", "The roster could not be checked. Nothing was changed.")
      : fail("LAST_SUPER_ADMIN", LAST_SUPER_ADMIN);
  }

  const audited = await writeAuditRow(deps, {
    actor,
    actorRole: input.actorRole,
    action: input.action,
    subjectId: subject.user_id,
    before: input.previous,
    after: input.next,
    reason: input.reason,
  });
  if (!audited) {
    await revert(deps, subject.user_id, input.previous, actor.actorId, input.label);
    return fail("AUDIT_WRITE_FAILED", "Nothing was changed, because the change could not be recorded.");
  }

  return { ok: true };
}

// ---------------------------------------------------------------------------
// Add
// ---------------------------------------------------------------------------

export interface AddAdminInput extends AdminManageActor {
  email: string;
  role: AdminRole;
  reason: string;
}

/**
 * Put an EXISTING Giya account on the roster.
 *
 * Existing only, and that is a decision: this never mints an account or sends
 * an invite. An admin is someone who already signed in with an address they
 * control; granting platform-wide authority to an address nobody has proven
 * they own is how an admin seat ends up belonging to a typo.
 *
 * The lookup is 0063's `find_auth_user_by_email`, which is granted to
 * service_role only and returns `(id, email)` and nothing else from
 * `auth.users`.
 */
export async function addPlatformAdmin(
  input: AddAdminInput,
  deps: AdminManageDeps | null = defaultAdminManageDeps(),
): Promise<AdminManageOutcome> {
  if (deps === null) return fail("DEPENDENCY_UNAVAILABLE", UNAVAILABLE);

  const reason = checkReason(input.reason);
  if (!reason.ok) return reason;

  const actor = await assertSuperAdmin(deps, input.actorId);
  if (!actor.ok) return actor;

  const { data: found, error: lookupError } = await deps.supabase.rpc("find_auth_user_by_email", {
    p_email: input.email,
  });
  if (lookupError !== null) {
    // The address is not logged.
    console.error("[admin/admins] find_auth_user_by_email failed", lookupError);
    return fail("WRITE_FAILED", "That email could not be looked up. Try again.");
  }
  const user = (found ?? [])[0];
  if (user === undefined) {
    return fail(
      "NOT_FOUND",
      "No Giya account uses that email. They need to sign up first; this screen does not create accounts.",
    );
  }

  const subject = await readSubject(deps, user.id);
  if (!subject.ok) return subject;
  if (subject.row !== null) {
    return fail(
      "INVALID_STATE",
      subject.row.is_active
        ? "That person is already a platform admin. Change their role instead."
        : "That person is on the roster but deactivated. Reactivate them instead.",
    );
  }

  const { error: insertError } = await deps.supabase.from("platform_admins").insert({
    user_id: user.id,
    role: input.role,
    is_active: true,
    created_by: input.actorId,
    updated_by: input.actorId,
  });
  if (insertError !== null) {
    console.error("[admin/admins] roster insert failed", insertError);
    return fail("WRITE_FAILED", "The admin could not be added. Nothing was changed.");
  }

  const audited = await writeAuditRow(deps, {
    actor: input,
    actorRole: actor.role,
    action: ACTION_ADDED,
    subjectId: user.id,
    before: null,
    after: { role: input.role, is_active: true },
    reason: reason.reason,
  });
  if (!audited) {
    // The row was created a moment ago and nothing refers to it, so the undo is
    // a delete - the same reasoning `business-create.ts` gives for its own.
    const { error: deleteError } = await deps.supabase
      .from("platform_admins")
      .delete()
      .eq("user_id", user.id);
    if (deleteError !== null) {
      console.error(
        `[admin/admins] UNAUDITED CHANGE: platform_admins.${user.id} was added, could not be recorded and could not be removed`,
        { actorId: input.actorId, role: input.role, deleteError },
      );
    }
    return fail("AUDIT_WRITE_FAILED", "Nobody was added, because the change could not be recorded.");
  }

  return { ok: true };
}

// ---------------------------------------------------------------------------
// Change role
// ---------------------------------------------------------------------------

export interface ChangeRoleInput extends AdminManageActor {
  userId: string;
  role: AdminRole;
  reason: string;
}

export async function changeAdminRole(
  input: ChangeRoleInput,
  deps: AdminManageDeps | null = defaultAdminManageDeps(),
): Promise<AdminManageOutcome> {
  if (deps === null) return fail("DEPENDENCY_UNAVAILABLE", UNAVAILABLE);

  const reason = checkReason(input.reason);
  if (!reason.ok) return reason;

  const actor = await assertSuperAdmin(deps, input.actorId);
  if (!actor.ok) return actor;

  const subject = await readSubject(deps, input.userId);
  if (!subject.ok) return subject;
  if (subject.row === null) return fail("NOT_FOUND", "That person is not on the admin roster.");
  if (subject.row.role === input.role) {
    return fail("INVALID_STATE", "That is already their role.");
  }

  return applyChange(deps, {
    actor: input,
    actorRole: actor.role,
    subject: subject.row,
    next: { role: input.role },
    previous: { role: subject.row.role },
    action: ACTION_ROLE_CHANGED,
    reason: reason.reason,
    label: "role change",
  });
}

// ---------------------------------------------------------------------------
// Deactivate / reactivate
// ---------------------------------------------------------------------------

export interface SetActiveInput extends AdminManageActor {
  userId: string;
  active: boolean;
  reason: string;
}

/**
 * Deactivation is the removal: the row stays (golden rule 7, and the audit
 * trail's `actor_id` keeps resolving to someone), `is_active` goes false, and
 * `resolveAdminContext` stops returning a context for them on their very next
 * request - table truth, not the hour-stale claim.
 */
export async function setAdminActive(
  input: SetActiveInput,
  deps: AdminManageDeps | null = defaultAdminManageDeps(),
): Promise<AdminManageOutcome> {
  if (deps === null) return fail("DEPENDENCY_UNAVAILABLE", UNAVAILABLE);

  const reason = checkReason(input.reason);
  if (!reason.ok) return reason;

  const actor = await assertSuperAdmin(deps, input.actorId);
  if (!actor.ok) return actor;

  const subject = await readSubject(deps, input.userId);
  if (!subject.ok) return subject;
  if (subject.row === null) return fail("NOT_FOUND", "That person is not on the admin roster.");
  if (subject.row.is_active === input.active) {
    return fail(
      "INVALID_STATE",
      input.active ? "That admin is already active." : "That admin is already deactivated.",
    );
  }

  return applyChange(deps, {
    actor: input,
    actorRole: actor.role,
    subject: subject.row,
    next: { is_active: input.active },
    previous: { is_active: subject.row.is_active },
    action: input.active ? ACTION_REACTIVATED : ACTION_DEACTIVATED,
    reason: reason.reason,
    label: input.active ? "reactivation" : "deactivation",
  });
}
