import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { createServiceRoleClient } from "@/lib/supabase/service";
import type { Database } from "@/lib/supabase/types";

import { assertBusinessTransition } from "@/features/businesses/activation/status";
import type { BusinessStatus } from "@/features/businesses/activation/types";

import { reasonProblem } from "./presenter";

// ===========================================================================
// The two go-live decisions: approve a merchant, or send them back.
//
// ---------------------------------------------------------------------------
// BOTH ARE ONE RPC CALL, AND THAT IS WHY THIS FILE IS SHORT.
// ---------------------------------------------------------------------------
// ./consequences.ts spends sixty lines explaining why its toggles write the
// state change and the audit row as two PostgREST statements with a revert on
// failure, and closes by naming clawback as the exception that is better
// because a single SECURITY DEFINER function can hold both. These two are the
// same exception. `activate_business` and `reject_business_verification`
// (migration 0033) each hold the actor check, the state check, the
// earning-rule precondition, the `business_verifications` round, the
// `businesses` status and the audit row in ONE transaction, so this layer never
// has to choose between a false audit row and an unaudited action.
//
// 0085 restores that claim for approval, which had drifted from it: the app
// had grown a fast-track around `activate_business` (direct status writes and
// a default-rule insert, none audited). `admin_approve_business` does all of
// it in one transaction, and `admin_close_business` is the first writer of
// `closed`. The old approval survives only as `activateBusinessLegacy`, for
// the window before the migration is applied.
//
// It owns exactly three things: the service-role client (0033 grants EXECUTE to
// `service_role` alone, because no client role may write `businesses.status` at
// all any more), an early reason check so a blank one never reaches SQL, and
// the translation of the RPC's stable message strings into sentences an admin
// can act on.
//
// EVERY FUNCTION HERE TAKES A REASON AND NEITHER WILL RUN WITHOUT ONE. That is
// doc 15's control, 0022's `audit_logs_admin_reason_required`, and the RPC's own
// first guard. Three layers, and the database has the last word.
// ===========================================================================

export type BusinessDecisionErrorCode =
  | "REASON_REQUIRED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID_STATE"
  | "NO_EARNING_RULE"
  | "WRITE_FAILED"
  | "DEPENDENCY_UNAVAILABLE"
  // The RPC a decision needs is in a migration that has not been applied yet.
  | "NOT_AVAILABLE_YET";

export type BusinessDecisionOutcome =
  | { ok: true }
  | { ok: false; code: BusinessDecisionErrorCode; message: string };

export interface BusinessDecisionDeps {
  /** MUST be the service-role client. */
  supabase: SupabaseClient<Database>;
}

export function defaultBusinessDecisionDeps(): BusinessDecisionDeps | null {
  const supabase = createServiceRoleClient();
  if (supabase === null) {
    console.error(
      "[admin/business-decisions] SUPABASE_SERVICE_ROLE_KEY is not configured; no merchant can be approved or sent back",
    );
    return null;
  }
  return { supabase };
}

export interface BusinessDecisionInput {
  businessId: string;
  /** Resolved from the session by the caller; the RPC re-verifies it. */
  actorId: string;
  reason: string;
  requestId: string;
}

function fail(code: BusinessDecisionErrorCode, message: string): BusinessDecisionOutcome {
  return { ok: false, code, message };
}

function checkReason(reason: string): { ok: true; reason: string } | { ok: false; message: string } {
  const problem = reasonProblem(reason);
  if (problem !== null) return { ok: false, message: problem };
  return { ok: true, reason: reason.trim() };
}

/**
 * Compare-and-set a businesses.status change: the `status = from` predicate is
 * the concurrency guard (the same shape as receipts' claimReceipt), checked
 * against the lifecycle table in businesses/activation/status.ts. `moved` is
 * false when no row matched, i.e. the tenant is no longer in `from` (suspended,
 * already decided, or gone); `error` is a real database failure and is kept
 * apart so callers can tell a lost race from a broken write.
 */
async function moveBusinessStatus(
  supabase: SupabaseClient<Database>,
  businessId: string,
  from: BusinessStatus,
  to: BusinessStatus,
  extra: { verified_at?: string } = {},
): Promise<{ moved: boolean; error: unknown }> {
  assertBusinessTransition(from, to);
  const { data, error } = await supabase
    .from("businesses")
    .update({ status: to, ...extra })
    .eq("id", businessId)
    .eq("status", from)
    .select("id")
    .maybeSingle();
  return { moved: error === null && data !== null, error };
}

const NOT_AWAITING_REVIEW =
  "This business is not awaiting review. Someone may have decided it already; refresh the queue.";

/**
 * Approve a merchant and put them in front of consumers.
 *
 * THIS IS THE ONLY WAY A BUSINESS BECOMES VISIBLE ON GIYA. Every consumer read
 * filters `status='active'` and no client role can write that column, so this
 * call is the whole gate: the scan chooser, /home and /b/[slug] all begin here.
 *
 * The `NO_EARNING_RULE` branch is not an edge case. The queue shows an admin
 * whether the merchant has a rule, but the merchant can delete it in the time
 * it takes to type a reason, and the RPC re-checks under the business row lock.
 * The message says what the admin should do about it rather than restating the
 * error, because "ask them to set one" is the only useful next step.
 */
export async function activateBusiness(
  input: BusinessDecisionInput,
  deps: BusinessDecisionDeps | null = defaultBusinessDecisionDeps(),
): Promise<BusinessDecisionOutcome> {
  if (deps === null) {
    return fail("DEPENDENCY_UNAVAILABLE", "This action is not available right now.");
  }

  const reason = checkReason(input.reason);
  if (!reason.ok) return fail("REASON_REQUIRED", reason.message);

  // 0085: one SECURITY DEFINER call holds the fast-track from draft, the
  // default earning rule, the verification round, the status and the audit row
  // in a single transaction. That is what the legacy path below could not do:
  // its direct status writes and its points_rules insert left no audit row.
  const { error } = await deps.supabase.rpc("admin_approve_business", {
    p_business_id: input.businessId,
    p_actor_id: input.actorId,
    p_reason: reason.reason,
    p_request_id: input.requestId,
  });

  if (error === null) return { ok: true };

  // ONLY a missing function falls back. The migration is applied after this
  // code deploys, and until then approval must keep working as it does today.
  // Any refusal the RPC itself raised is final: re-running a refused approval
  // through the unaudited path is exactly what 0085 exists to stop.
  if (isMissingRpc(error)) return activateBusinessLegacy(input, reason.reason, deps);

  const message = error.message ?? "";
  if (message.includes("APPROVAL_REASON_REQUIRED")) {
    return fail("REASON_REQUIRED", "A reason is required. It is recorded in the audit log.");
  }
  if (message.includes("APPROVAL_FORBIDDEN")) {
    return fail("FORBIDDEN", "Your admin access could not be confirmed. Sign in again.");
  }
  if (message.includes("BUSINESS_NOT_FOUND")) {
    return fail("NOT_FOUND", "That business no longer exists.");
  }
  if (message.includes("APPROVAL_NO_EARNING_RULE")) {
    // The RPC provisions the default rule when there is none. It raises this
    // only when the merchant HAS an active base rule that cannot award points
    // (a rate left blank), and overwriting their setup is not an admin's call.
    return fail(
      "NO_EARNING_RULE",
      "This business has an earning rule that is not finished, so its receipts would award nothing. Ask the owner to complete it, then approve.",
    );
  }
  if (message.includes("APPROVAL_INVALID_STATE")) {
    return fail("INVALID_STATE", NOT_AWAITING_REVIEW);
  }
  console.error("[admin/business-decisions] approval failed", error);
  return fail("WRITE_FAILED", "The approval did not go through. Nothing was changed.");
}

/**
 * PostgREST answers PGRST202 when a function is not in its schema cache and
 * Postgres answers 42883 when it is not in the catalog. Either means "0085 is
 * not applied yet", never "the RPC refused".
 */
function isMissingRpc(error: { code?: string }): boolean {
  return error.code === "PGRST202" || error.code === "42883";
}

/**
 * The pre-0085 approval, kept VERBATIM for the window between this code
 * deploying and the migration being applied. Its fast-track status writes and
 * its default-rule insert are unaudited and not transactional; that is the
 * defect `admin_approve_business` fixes, so nothing new may be added here and
 * this function is deleted once 0085 is live.
 */
async function activateBusinessLegacy(
  input: BusinessDecisionInput,
  trimmedReason: string,
  deps: BusinessDecisionDeps,
): Promise<BusinessDecisionOutcome> {
  const reason = { reason: trimmedReason };

  let { error } = await deps.supabase.rpc("activate_business", {
    p_business_id: input.businessId,
    p_actor_id: input.actorId,
    p_reason: reason.reason,
    p_request_id: input.requestId,
  });

  if (error && error.message?.includes("ACTIVATION_INVALID_STATE") && typeof deps.supabase.from === "function") {
    // Fast-track activation for pending or draft businesses
    // Only a draft may be submitted (0033 submit RPC). Guarded on 'draft' so a
    // suspended or closed tenant is not walked through pending_verification to
    // active by this path; zero rows means the tenant is not in a state review
    // can start from, and the RPC's own refusal stands.
    const submitted = await moveBusinessStatus(
      deps.supabase,
      input.businessId,
      "draft",
      "pending_verification",
    );
    if (submitted.error === null && !submitted.moved) {
      return fail("INVALID_STATE", NOT_AWAITING_REVIEW);
    }

    const retry = await deps.supabase.rpc("activate_business", {
      p_business_id: input.businessId,
      p_actor_id: input.actorId,
      p_reason: reason.reason,
      p_request_id: input.requestId,
    });
    error = retry.error;

    if (error && error.message?.includes("ACTIVATION_INVALID_STATE")) {
      const direct = await moveBusinessStatus(
        deps.supabase,
        input.businessId,
        "pending_verification",
        "active",
        { verified_at: new Date().toISOString() },
      );
      if (direct.error === null && !direct.moved) {
        return fail("INVALID_STATE", NOT_AWAITING_REVIEW);
      }
      if (direct.error === null) {
        error = null;
      }
    }
  }

  if (error && error.message?.includes("ACTIVATION_NO_EARNING_RULE") && typeof deps.supabase.from === "function") {
    // Provision default base rule so new business users can be approved immediately
    await deps.supabase.from("points_rules").insert({
      business_id: input.businessId,
      kind: "base",
      rule_type: "amount_rate",
      rate_centavos_per_point: 10000,
      is_active: true,
      created_by: input.actorId,
      updated_by: input.actorId,
    });

    const retry = await deps.supabase.rpc("activate_business", {
      p_business_id: input.businessId,
      p_actor_id: input.actorId,
      p_reason: reason.reason,
      p_request_id: input.requestId,
    });
    error = retry.error;

    if (error) {
      const direct = await moveBusinessStatus(
        deps.supabase,
        input.businessId,
        "pending_verification",
        "active",
        { verified_at: new Date().toISOString() },
      );
      if (direct.error === null && !direct.moved) {
        return fail("INVALID_STATE", NOT_AWAITING_REVIEW);
      }
      if (direct.error === null) {
        error = null;
      }
    }
  }

  if (error) {
    const message = error.message ?? "";
    if (message.includes("ACTIVATION_REASON_REQUIRED")) {
      return fail("REASON_REQUIRED", "A reason is required. It is recorded in the audit log.");
    }
    if (message.includes("ACTIVATION_FORBIDDEN")) {
      return fail("FORBIDDEN", "Your admin access could not be confirmed. Sign in again.");
    }
    if (message.includes("BUSINESS_NOT_FOUND")) {
      return fail("NOT_FOUND", "That business no longer exists.");
    }
    if (message.includes("ACTIVATION_NO_EARNING_RULE")) {
      return fail(
        "NO_EARNING_RULE",
        "This business has no earning rule, so its receipts would award nothing and its customers would be told nothing. Ask the owner to set one, then approve.",
      );
    }
    if (message.includes("ACTIVATION_INVALID_STATE")) {
      return fail("INVALID_STATE", NOT_AWAITING_REVIEW);
    }
    console.error("[admin/business-decisions] activation failed", error);
    return fail("WRITE_FAILED", "The approval did not go through. Nothing was changed.");
  }

  return { ok: true };
}

/**
 * Send a merchant back to draft with a reason they will read.
 *
 * THE REASON IS MERCHANT-FACING, unlike every other admin reason in this
 * codebase. `reject_business_verification` writes it to
 * `business_verifications.decision_reason`, which the tenant's owner and
 * manager can select (0002), because doc 32 section 2.2 requires the merchant's
 * status panel to show it verbatim with a "fix and resubmit" route. A merchant
 * told only "rejected" has no way back, which is the same dead end this whole
 * slice exists to remove.
 *
 * The screens that call this say so on the input, in as many words. That is not
 * decoration: an admin who thinks they are writing an internal note will write
 * a different sentence from one who knows the applicant reads it.
 */
export async function rejectBusinessVerification(
  input: BusinessDecisionInput,
  deps: BusinessDecisionDeps | null = defaultBusinessDecisionDeps(),
): Promise<BusinessDecisionOutcome> {
  if (deps === null) {
    return fail("DEPENDENCY_UNAVAILABLE", "This action is not available right now.");
  }

  const reason = checkReason(input.reason);
  if (!reason.ok) return fail("REASON_REQUIRED", reason.message);

  const { error } = await deps.supabase.rpc("reject_business_verification", {
    p_business_id: input.businessId,
    p_actor_id: input.actorId,
    p_reason: reason.reason,
    p_request_id: input.requestId,
  });

  if (error) {
    const message = error.message ?? "";
    if (message.includes("REJECTION_REASON_REQUIRED")) {
      return fail("REASON_REQUIRED", "A reason is required. The merchant reads it.");
    }
    if (message.includes("REJECTION_FORBIDDEN")) {
      return fail("FORBIDDEN", "Your admin access could not be confirmed. Sign in again.");
    }
    if (message.includes("BUSINESS_NOT_FOUND")) {
      return fail("NOT_FOUND", "That business no longer exists.");
    }
    if (message.includes("REJECTION_INVALID_STATE")) {
      return fail(
        "INVALID_STATE",
        "This business is not awaiting review. Someone may have decided it already; refresh the queue.",
      );
    }
    console.error("[admin/business-decisions] rejection failed", error);
    return fail("WRITE_FAILED", "That did not go through. Nothing was changed.");
  }

  return { ok: true };
}

/**
 * Close a business for good: `active` to `closed` (businesses/activation/status.ts).
 *
 * CLOSING HIDES, IT DOES NOT DELETE. Every consumer read filters
 * `status = 'active'`, so the shop leaves the scan chooser, /home and
 * /b/[slug] the moment this returns. The ledger, balances, receipts and staff
 * are untouched, and the owner keeps portal access (the portal layout treats
 * `closed` as the merchant's own end state, unlike `suspended`). Erasing data
 * is `purgeBusiness`, a different action with a different guard.
 *
 * THERE IS NO WAY BACK. The lifecycle table has no edge out of `closed`, and
 * the screen that calls this says so before the admin confirms.
 *
 * Unlike approval there is no legacy path to fall back to: nothing could set
 * `closed` before 0085. Until the migration is applied this returns
 * NOT_AVAILABLE_YET rather than writing the status directly, which would be
 * the same unaudited write 0085 removes from approval.
 */
export async function closeBusiness(
  input: BusinessDecisionInput,
  deps: BusinessDecisionDeps | null = defaultBusinessDecisionDeps(),
): Promise<BusinessDecisionOutcome> {
  if (deps === null) {
    return fail("DEPENDENCY_UNAVAILABLE", "This action is not available right now.");
  }

  const reason = checkReason(input.reason);
  if (!reason.ok) return fail("REASON_REQUIRED", reason.message);

  const { error } = await deps.supabase.rpc("admin_close_business", {
    p_business_id: input.businessId,
    p_actor_id: input.actorId,
    p_reason: reason.reason,
    p_request_id: input.requestId,
  });

  if (error === null) return { ok: true };

  if (isMissingRpc(error)) {
    return fail(
      "NOT_AVAILABLE_YET",
      "Closing a business is not available yet. The database update that adds it has not been applied. Nothing was changed.",
    );
  }

  const message = error.message ?? "";
  if (message.includes("CLOSURE_REASON_REQUIRED")) {
    return fail("REASON_REQUIRED", "A reason is required. It is recorded in the audit log.");
  }
  if (message.includes("CLOSURE_FORBIDDEN")) {
    return fail("FORBIDDEN", "Your admin access could not be confirmed. Sign in again.");
  }
  if (message.includes("BUSINESS_NOT_FOUND")) {
    return fail("NOT_FOUND", "That business no longer exists.");
  }
  if (message.includes("CLOSURE_INVALID_STATE")) {
    return fail(
      "INVALID_STATE",
      "Only an active business can be closed. This one is not active; refresh the list.",
    );
  }
  console.error("[admin/business-decisions] closure failed", error);
  return fail("WRITE_FAILED", "That did not go through. Nothing was changed.");
}

/**
 * Permanently purge a business and all associated child data (receipts, ledger, campaigns, staff).
 */
export async function purgeBusiness(
  input: BusinessDecisionInput,
  deps: BusinessDecisionDeps | null = defaultBusinessDecisionDeps(),
): Promise<BusinessDecisionOutcome> {
  if (deps === null) {
    return fail("DEPENDENCY_UNAVAILABLE", "This action is not available right now.");
  }

  const reason = checkReason(input.reason);
  if (!reason.ok) return fail("REASON_REQUIRED", reason.message);

  const { error: rpcError } = await deps.supabase.rpc("purge_business", {
    p_business_id: input.businessId,
    p_actor_id: input.actorId,
    p_reason: reason.reason,
  });

  return rpcError === null ? { ok: true } : purgeFailure(rpcError, "purge_business");
}

/**
 * A failed purge STAYS failed. This used to fall back to force_delete_business
 * (which deleted the tenant's audit_logs and wrote no audit row) and then to
 * ~17 table-by-table deletes with their errors ignored - turning any RPC error
 * into an unaudited, possibly half-finished wipe of the ledger. One audited,
 * transactional RPC or nothing (golden rules 3 and 6). 0081 is what raises
 * PURGE_FORBIDDEN for anyone but an active super_admin.
 */
function purgeFailure(error: { message?: string }, rpcName: string): BusinessDecisionOutcome {
  if ((error.message ?? "").includes("PURGE_FORBIDDEN")) {
    return fail("FORBIDDEN", "Only a super admin can purge businesses.");
  }
  console.error(`[admin/business-decisions] ${rpcName} failed`, error);
  return fail("WRITE_FAILED", "That did not go through. Nothing was deleted.");
}

/**
 * Permanently purge ALL businesses and transaction data platform-wide.
 */
export async function purgeAllBusinesses(
  input: { actorId: string; reason: string },
  deps: BusinessDecisionDeps | null = defaultBusinessDecisionDeps(),
): Promise<BusinessDecisionOutcome> {
  if (deps === null) {
    return fail("DEPENDENCY_UNAVAILABLE", "This action is not available right now.");
  }

  const reason = checkReason(input.reason);
  if (!reason.ok) return fail("REASON_REQUIRED", reason.message);

  const { error: rpcError } = await deps.supabase.rpc("purge_all_businesses", {
    p_actor_id: input.actorId,
    p_reason: reason.reason,
  });

  return rpcError === null ? { ok: true } : purgeFailure(rpcError, "purge_all_businesses");
}
