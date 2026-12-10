"use server";

import { randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { canActOnLadder, resolveAdminContext, type AdminContext } from "./access";
import {
  activateBusiness,
  closeBusiness,
  purgeAllBusinesses,
  purgeBusiness,
  rejectBusinessVerification,
} from "./business-decisions";
import type { BusinessDecisionErrorCode } from "./business-decisions";
import { createBusinessWithOwner } from "./business-create";
import { MAX_REASON_LENGTH } from "./presenter";

// ===========================================================================
// The two go-live server actions.
//
// THIN BY DESIGN, exactly like ./actions.ts, and separate from it for one
// reason: that file is doc 37's consequences ladder, which acts on CONSUMERS
// and whose header says so. These act on TENANTS. Merging them would give the
// ladder a verb that has nothing to do with fraud and make its own header a
// lie.
//
// What this layer owns: the session resolved to an actor id the client cannot
// supply, a `request_id` for the audit row, and revalidating the paths each
// decision changes. Every guard that matters is in the RPC.
//
// BOTH ACTIONS TAKE A REASON AND NEITHER WILL RUN WITHOUT ONE.
// ===========================================================================

const QUEUE_PATH = "/admin/businesses";
const OVERVIEW_PATH = "/admin";

export type BusinessActionErrorCode =
  | BusinessDecisionErrorCode
  | "NOT_ALLOWED"
  | "INVALID_INPUT"
  | "UNAVAILABLE"
  | "WRITE_FAILED"
  | "INVITE_FAILED"
  // createBusinessAction only: the same admin created this name moments ago.
  | "DUPLICATE";

export type BusinessActionResult =
  | { ok: true; message: string }
  | { ok: false; code: BusinessActionErrorCode; message: string };

const decisionSchema = z.object({
  businessId: z.string().uuid(),
  reason: z.string().min(1).max(MAX_REASON_LENGTH),
});

function fail(code: BusinessActionErrorCode, message: string): BusinessActionResult {
  return { ok: false, code, message };
}

/**
 * Both queues and the overview count change on every decision, so both are
 * revalidated whichever way the decision went.
 */
/**
 * Doc 01's matrix: `support` is read-only everywhere, so the go-live decisions
 * use the consequence ladder's predicate (admin or super_admin).
 */
async function resolveDecider(): Promise<AdminContext | null> {
  const admin = await resolveAdminContext();
  return admin !== null && canActOnLadder(admin.role) ? admin : null;
}

/**
 * Purging is the most destructive action on the platform - it deletes ledger
 * and audit history - so it is super_admin only. 0081 re-checks the same rule
 * in SQL against platform_admins, so this guard is not the last word.
 */
async function resolvePurger(): Promise<AdminContext | null> {
  const admin = await resolveAdminContext();
  return admin !== null && admin.role === "super_admin" ? admin : null;
}

function revalidateQueue(): void {
  revalidatePath(OVERVIEW_PATH);
  revalidatePath(QUEUE_PATH);
}

/**
 * THIS IS THE ACTION THAT PUTS A MERCHANT IN FRONT OF CONSUMERS. A successful
 * call is the only thing on this platform that sets `businesses.status` to
 * 'active', which is the predicate every consumer-facing read filters on.
 */
export async function approveBusinessAction(input: unknown): Promise<BusinessActionResult> {
  const admin = await resolveDecider();
  if (admin === null) return fail("NOT_ALLOWED", "You do not have permission to take this action.");

  const parsed = decisionSchema.safeParse(input);
  if (!parsed.success) return fail("INVALID_INPUT", "That request could not be read. Refresh and try again.");

  const outcome = await activateBusiness({
    businessId: parsed.data.businessId,
    reason: parsed.data.reason,
    actorId: admin.userId,
    requestId: randomUUID(),
  });

  if (!outcome.ok) return fail(outcome.code, outcome.message);

  revalidateQueue();
  return {
    ok: true,
    message: "Approved. This business is now listed to customers and can start earning points for them.",
  };
}

export async function sendBusinessBackAction(input: unknown): Promise<BusinessActionResult> {
  const admin = await resolveDecider();
  if (admin === null) return fail("NOT_ALLOWED", "You do not have permission to take this action.");

  const parsed = decisionSchema.safeParse(input);
  if (!parsed.success) return fail("INVALID_INPUT", "That request could not be read. Refresh and try again.");

  const outcome = await rejectBusinessVerification({
    businessId: parsed.data.businessId,
    reason: parsed.data.reason,
    actorId: admin.userId,
    requestId: randomUUID(),
  });

  if (!outcome.ok) return fail(outcome.code, outcome.message);

  revalidateQueue();
  return {
    ok: true,
    message: "Sent back. The owner sees your reason on their dashboard and can fix it and resubmit.",
  };
}

/**
 * Closes an active business (0085, `admin_close_business`). The shop stops
 * being shown to customers at once because every consumer read filters
 * `status = 'active'`; nothing is deleted, and there is no reopen. Same decider
 * rule as approval: this is a listing decision, not the data erasure that
 * `deleteBusinessAction` reserves for super_admin.
 */
export async function closeBusinessAction(input: unknown): Promise<BusinessActionResult> {
  const admin = await resolveDecider();
  if (admin === null) return fail("NOT_ALLOWED", "You do not have permission to take this action.");

  const parsed = decisionSchema.safeParse(input);
  if (!parsed.success) return fail("INVALID_INPUT", "That request could not be read. Refresh and try again.");

  const outcome = await closeBusiness({
    businessId: parsed.data.businessId,
    reason: parsed.data.reason,
    actorId: admin.userId,
    requestId: randomUUID(),
  });

  if (!outcome.ok) return fail(outcome.code, outcome.message);

  revalidateQueue();
  return {
    ok: true,
    message:
      "Closed. This business is no longer shown to customers. Point balances and history were kept, and nothing was deleted.",
  };
}

export async function deleteBusinessAction(input: unknown): Promise<BusinessActionResult> {
  const admin = await resolvePurger();
  if (admin === null) return fail("NOT_ALLOWED", "You do not have permission to take this action.");

  const parsed = decisionSchema.safeParse(input);
  if (!parsed.success) return fail("INVALID_INPUT", "That request could not be read. Refresh and try again.");

  const outcome = await purgeBusiness({
    businessId: parsed.data.businessId,
    reason: parsed.data.reason,
    actorId: admin.userId,
    requestId: randomUUID(),
  });

  if (!outcome.ok) return fail(outcome.code, outcome.message);

  revalidateQueue();
  return {
    ok: true,
    message: "Business and all related data were permanently purged.",
  };
}

export async function purgeAllBusinessesAction(input: unknown): Promise<BusinessActionResult> {
  const admin = await resolvePurger();
  if (admin === null) return fail("NOT_ALLOWED", "You do not have permission to take this action.");

  const schema = z.object({ reason: z.string().min(1).max(MAX_REASON_LENGTH) });
  const parsed = schema.safeParse(input);
  if (!parsed.success) return fail("INVALID_INPUT", "Please enter a valid reason for clearing all data.");

  const outcome = await purgeAllBusinesses({
    actorId: admin.userId,
    reason: parsed.data.reason,
  });

  if (!outcome.ok) return fail(outcome.code, outcome.message);

  revalidateQueue();
  return {
    ok: true,
    message: "All businesses and platform transaction data have been permanently cleared.",
  };
}

const createSchema = z.object({
  name: z.string().trim().min(2).max(120),
  businessTypeId: z.string().uuid(),
  cityId: z.string().uuid().nullable(),
  ownerEmail: z.string().trim().toLowerCase().email().max(255),
});

/**
 * Route A of business signup (onboarding spec 2026-11-10, section 3): an admin
 * creates a business and its owner is invited by email. Same decider rule as
 * the go-live decisions (admin or super_admin; support is read-only).
 *
 * The business is created as a draft. It is NOT live: the owner still has to
 * accept the invite and set it up, and an admin still has to approve it.
 */
export async function createBusinessAction(input: unknown): Promise<BusinessActionResult> {
  const admin = await resolveDecider();
  if (admin === null) return fail("NOT_ALLOWED", "You do not have permission to take this action.");

  const parsed = createSchema.safeParse(input);
  if (!parsed.success) {
    return fail("INVALID_INPUT", "Check the business name, type and owner email, then try again.");
  }

  const outcome = await createBusinessWithOwner({
    ...parsed.data,
    actorId: admin.userId,
    actorRole: admin.role,
  });

  if (!outcome.ok) return fail(outcome.code, outcome.message);

  revalidateQueue();

  // The business and its owner invite exist either way; only the email is in
  // doubt. Saying "on its way" for a send the provider refused left the admin
  // waiting on an owner who had been told nothing. There is no resend control
  // in the admin console yet, and creating the business again would make a
  // second one, so the message says what is true and what not to do.
  if (!outcome.inviteEmailSent) {
    return {
      ok: true,
      message:
        "Invite created, but the email could not be sent to " +
        parsed.data.ownerEmail +
        ". The business was created and stays hidden from customers until you approve it. " +
        "Do not create it again: the owner has not been told yet, so check the email setup and get the invite re-sent.",
    };
  }

  return {
    ok: true,
    message:
      "Created. An invite is on its way to " +
      parsed.data.ownerEmail +
      ". The business stays hidden from customers until you approve it.",
  };
}
