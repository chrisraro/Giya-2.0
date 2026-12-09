"use server";

import { randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { ADMIN_ROLES, resolveAdminContext } from "./access";
import { addPlatformAdmin, changeAdminRole, setAdminActive } from "./admins";
import type { AdminManageErrorCode, AdminManageOutcome } from "./admins";
import { MAX_REASON_LENGTH } from "./presenter";

// ===========================================================================
// The `/admin/admins` server actions.
//
// THIN, same shape and same reasoning as `./flags-actions.ts`: every guard
// that matters - the reason, the actor's live super_admin status, the
// subject, the last-super_admin rule, the write and the audit row - lives in
// `./admins.ts` and is tested there. This layer owns the session (resolved to
// an actor id the client cannot supply), the input shape, a `request_id`, and
// revalidating the one path these actions change.
//
// The super_admin test here is the FIRST fence, not the only one. It reads the
// role `resolveAdminContext()` took from `platform_admins` under the caller's
// own session, and refuses an `admin` or `support` before the service-role
// client is even built. `./admins.ts` then re-reads the table itself, so a
// bug in this file cannot widen anyone's authority.
//
// Nothing here accepts an actor id or an actor role. The schemas name the
// fields they read, so an extra `actorId` in the payload is dropped by Zod,
// not trusted.
// ===========================================================================

const ADMINS_PATH = "/admin/admins";

export type AdminRosterActionErrorCode = AdminManageErrorCode | "NOT_ALLOWED" | "INVALID_INPUT";

export type AdminRosterActionResult =
  | { ok: true; message: string }
  | { ok: false; code: AdminRosterActionErrorCode; message: string };

const NOT_ALLOWED = "Only a super admin can manage platform admins.";
const BAD_INPUT = "That request could not be read. Refresh and try again.";

/**
 * Shape only; the rule an admin sees enforced is `reasonProblem` in the
 * service, and 0022's check constraint is the one nobody can bypass.
 */
const reasonSchema = z.string().min(1).max(MAX_REASON_LENGTH);
const roleSchema = z.enum(ADMIN_ROLES);
const idSchema = z.string().uuid();

const addSchema = z.object({
  // Trimmed and lowercased here; 0063's RPC normalises again on its side.
  email: z.string().trim().toLowerCase().email().max(255),
  role: roleSchema,
  reason: reasonSchema,
});
const changeRoleSchema = z.object({ userId: idSchema, role: roleSchema, reason: reasonSchema });
const setActiveSchema = z.object({ userId: idSchema, active: z.boolean(), reason: reasonSchema });

/** The session's actor id when the caller is a super_admin, otherwise null. */
async function superAdminId(): Promise<string | null> {
  const admin = await resolveAdminContext();
  if (admin === null || admin.role !== "super_admin") return null;
  return admin.userId;
}

function finish(outcome: AdminManageOutcome, message: string): AdminRosterActionResult {
  if (!outcome.ok) return { ok: false, code: outcome.code, message: outcome.message };
  revalidatePath(ADMINS_PATH);
  return { ok: true, message };
}

export async function addAdminAction(input: unknown): Promise<AdminRosterActionResult> {
  const actorId = await superAdminId();
  if (actorId === null) return { ok: false, code: "NOT_ALLOWED", message: NOT_ALLOWED };

  const parsed = addSchema.safeParse(input);
  if (!parsed.success) return { ok: false, code: "INVALID_INPUT", message: BAD_INPUT };

  const outcome = await addPlatformAdmin({
    email: parsed.data.email,
    role: parsed.data.role,
    reason: parsed.data.reason,
    actorId,
    requestId: randomUUID(),
  });
  return finish(outcome, `${parsed.data.email} is now a platform admin.`);
}

export async function changeAdminRoleAction(input: unknown): Promise<AdminRosterActionResult> {
  const actorId = await superAdminId();
  if (actorId === null) return { ok: false, code: "NOT_ALLOWED", message: NOT_ALLOWED };

  const parsed = changeRoleSchema.safeParse(input);
  if (!parsed.success) return { ok: false, code: "INVALID_INPUT", message: BAD_INPUT };

  const outcome = await changeAdminRole({
    userId: parsed.data.userId,
    role: parsed.data.role,
    reason: parsed.data.reason,
    actorId,
    requestId: randomUUID(),
  });
  return finish(outcome, "The role is changed. It applies on their next request.");
}

export async function setAdminActiveAction(input: unknown): Promise<AdminRosterActionResult> {
  const actorId = await superAdminId();
  if (actorId === null) return { ok: false, code: "NOT_ALLOWED", message: NOT_ALLOWED };

  const parsed = setActiveSchema.safeParse(input);
  if (!parsed.success) return { ok: false, code: "INVALID_INPUT", message: BAD_INPUT };

  const outcome = await setAdminActive({
    userId: parsed.data.userId,
    active: parsed.data.active,
    reason: parsed.data.reason,
    actorId,
    requestId: randomUUID(),
  });
  return finish(
    outcome,
    parsed.data.active
      ? "Reactivated. They have admin access again."
      : "Deactivated. They lose admin access on their next request.",
  );
}
