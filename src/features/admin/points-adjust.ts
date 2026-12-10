import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { createServiceRoleClient } from "@/lib/supabase/service";
import type { Database } from "@/lib/supabase/types";

import type { AdminRole } from "./access";
import { canActOnLadder } from "./access";
import { reasonProblem } from "./presenter";

// ===========================================================================
// Manual points adjustment by a platform admin (doc 35 section 8, doc 31 4.2).
//
// THIN FOR THE SAME REASON `clawbackReceipt` IS. The whole money path - actor
// re-check, pair lock, balance floor, expiry stamp, the one `adjust` ledger
// row, the CRM cache and the audit row - is `public.admin_adjust_points`
// (0086), in one transaction. A TypeScript version that read a balance and
// then wrote a row would be a second ledger writer with a race in the middle.
//
// What this layer owns: an early reason and amount check so a bad request
// never reaches SQL, the same table-truth actor check `consequences.ts` runs
// (a support admin gets the read-only sentence, not a generic refusal), and
// turning the RPC's stable strings into sentences.
//
// IDEMPOTENCY. `requestId` is the key the browser minted when the form opened.
// The RPC stores it on the ledger row and a repeat returns the first result
// with `replayed: true`, so a double click or a retry after a dropped response
// cannot credit twice.
//
// BEFORE 0086 IS APPLIED the RPC does not exist. PostgREST answers PGRST202
// (Postgres: 42883) and this returns NOT_AVAILABLE. Nothing is written by any
// other route: there is deliberately no fallback writer for a money action.
//
// Docs: docs/30-modules/35-points-engine.md section 8,
// supabase/migrations/0086_admin_points_adjust_and_email_search.sql.
// ===========================================================================

/** The RPC's own bound (0086 header). Checked here too so the form can say it. */
export const POINTS_ADJUST_MAX = 100_000;

export type PointsAdjustErrorCode =
  | "REASON_REQUIRED"
  | "INVALID_INPUT"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INSUFFICIENT_BALANCE"
  | "REQUEST_MISMATCH"
  | "NOT_AVAILABLE"
  | "WRITE_FAILED"
  | "DEPENDENCY_UNAVAILABLE";

export interface PointsAdjustFailure {
  ok: false;
  code: PointsAdjustErrorCode;
  message: string;
}

export interface PointsAdjustDetail {
  transactionId: string;
  delta: number;
  balanceBefore: number;
  balanceAfter: number;
  /** True when this request id had already been applied and nothing was written now. */
  replayed: boolean;
}

export type PointsAdjustOutcome = { ok: true; detail: PointsAdjustDetail } | PointsAdjustFailure;

function fail(code: PointsAdjustErrorCode, message: string): PointsAdjustFailure {
  return { ok: false, code, message };
}

export interface PointsAdjustDeps {
  /** MUST be the service-role client: the RPC is granted to nobody else. */
  supabase: SupabaseClient<Database>;
}

export function defaultPointsAdjustDeps(): PointsAdjustDeps | null {
  const supabase = createServiceRoleClient();
  if (supabase === null) {
    console.error(
      "[admin/points-adjust] SUPABASE_SERVICE_ROLE_KEY is not configured; points cannot be adjusted",
    );
    return null;
  }
  return { supabase };
}

export interface PointsAdjustInput {
  consumerId: string;
  businessId: string;
  /** Signed whole points. Positive credits, negative debits. */
  delta: number;
  reason: string;
  /** From the session, never from the client. The RPC re-verifies it. */
  actorId: string;
  /** The idempotency key. Also lands in `audit_logs.request_id`. */
  requestId: string;
}

export function deltaProblem(delta: number): string | null {
  if (!Number.isInteger(delta) || delta === 0) {
    return "Enter a whole number of points that is not zero. Use a minus sign to take points away.";
  }
  if (Math.abs(delta) > POINTS_ADJUST_MAX) {
    return `One adjustment can move at most ${POINTS_ADJUST_MAX.toLocaleString("en-PH")} points.`;
  }
  return null;
}

/** PostgREST's "no such function in the schema cache", or Postgres's own. */
function isMissingRpc(error: { code?: string }): boolean {
  return error.code === "PGRST202" || error.code === "42883";
}

export async function adjustPoints(
  input: PointsAdjustInput,
  deps: PointsAdjustDeps | null = defaultPointsAdjustDeps(),
): Promise<PointsAdjustOutcome> {
  if (deps === null) return fail("DEPENDENCY_UNAVAILABLE", "This action is not available right now.");

  const problem = reasonProblem(input.reason);
  if (problem !== null) return fail("REASON_REQUIRED", problem);

  const amountProblem = deltaProblem(input.delta);
  if (amountProblem !== null) return fail("INVALID_INPUT", amountProblem);

  // Table truth, the same second read `consequences.ts` makes and for the same
  // reason: the page gate ran before the admin typed anything. The RPC checks
  // again; this read exists so support is told WHY, in words.
  const { data: admin, error: adminError } = await deps.supabase
    .from("platform_admins")
    .select("role, is_active")
    .eq("user_id", input.actorId)
    .eq("is_active", true)
    .maybeSingle<{ role: string; is_active: boolean }>();

  if (adminError !== null || admin === null) {
    if (adminError !== null) console.error("[admin/points-adjust] actor verification failed", adminError);
    return fail("FORBIDDEN", "Your admin access could not be confirmed. Sign in again.");
  }
  if (!canActOnLadder(admin.role as AdminRole)) {
    return fail("FORBIDDEN", "Support accounts are read-only. Ask an admin to take this action.");
  }

  const { data, error } = await deps.supabase.rpc("admin_adjust_points", {
    p_consumer_id: input.consumerId,
    p_business_id: input.businessId,
    p_delta: input.delta,
    p_reason: input.reason.trim(),
    p_actor_id: input.actorId,
    p_request_id: input.requestId,
  });

  if (error) {
    if (isMissingRpc(error)) {
      return fail(
        "NOT_AVAILABLE",
        "Points adjustment is not available yet. The database update it needs has not been applied. Nothing was changed.",
      );
    }
    const message = error.message ?? "";
    if (message.includes("ADJUST_REASON_REQUIRED")) {
      return fail("REASON_REQUIRED", "A reason is required. It is recorded in the audit log.");
    }
    if (message.includes("ADJUST_FORBIDDEN")) {
      return fail("FORBIDDEN", "Your admin access could not be confirmed. Sign in again.");
    }
    if (message.includes("ADJUST_DELTA_INVALID") || message.includes("ADJUST_INPUT_INVALID")) {
      return fail("INVALID_INPUT", "That adjustment could not be read. Refresh and try again.");
    }
    if (message.includes("ADJUST_CUSTOMER_NOT_FOUND")) {
      return fail("NOT_FOUND", "This customer has no points record at that business.");
    }
    if (message.includes("ADJUST_INSUFFICIENT_BALANCE")) {
      return fail(
        "INSUFFICIENT_BALANCE",
        "The customer does not have that many points at this business. Nothing was changed. Refresh to see the current balance.",
      );
    }
    if (message.includes("ADJUST_REQUEST_MISMATCH")) {
      return fail(
        "REQUEST_MISMATCH",
        "This form was already submitted with different values and that adjustment stands. Refresh before making another.",
      );
    }
    console.error("[admin/points-adjust] adjustment failed", error);
    return fail("WRITE_FAILED", "The adjustment did not go through. Nothing was changed.");
  }

  const detail = readDetail(data);
  if (detail === null) {
    // Committed, but in a shape this code does not know. The ledger is right
    // (the transaction guarantees that); saying "failed" would invite a retry.
    console.error("[admin/points-adjust] adjustment returned an unreadable result", data);
    return fail(
      "WRITE_FAILED",
      "The adjustment went through but its result could not be read. Refresh to see the balance.",
    );
  }
  return { ok: true, detail };
}

function readDetail(value: unknown): PointsAdjustDetail | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.transaction_id !== "string") return null;
  for (const key of ["delta", "balance_before", "balance_after"] as const) {
    if (typeof row[key] !== "number") return null;
  }
  return {
    transactionId: row.transaction_id,
    delta: row.delta as number,
    balanceBefore: row.balance_before as number,
    balanceAfter: row.balance_after as number,
    replayed: row.replayed === true,
  };
}
