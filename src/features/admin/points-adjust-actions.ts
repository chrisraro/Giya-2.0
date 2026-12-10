"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { resolveAdminContext } from "./access";
import { adjustPoints, POINTS_ADJUST_MAX } from "./points-adjust";
import type { PointsAdjustErrorCode } from "./points-adjust";
import { MAX_REASON_LENGTH } from "./presenter";

// ===========================================================================
// The points adjustment server action. THIN, like ./actions.ts: the reason
// rule, the actor's live role, the balance floor and the audit row all live in
// ./points-adjust.ts and the 0086 RPC.
//
// What this layer owns: the session resolved to an actor id the client cannot
// supply, a shape check so a hostile payload never reaches the service, and
// the sentence the admin reads afterwards.
//
// THE REQUEST ID COMES FROM THE CLIENT HERE, unlike ./actions.ts where the
// server mints one. That is the point: it is the idempotency key. A key minted
// per server call would be new on every retry and would make the RPC's replay
// guard useless against the double submit it exists for. It is a uuid or the
// request is refused, so it cannot carry anything else into the audit log.
// ===========================================================================

const CONSUMERS_PATH = "/admin/consumers";

export type PointsAdjustActionResult =
  | { ok: true; message: string }
  | { ok: false; code: PointsAdjustErrorCode | "NOT_ALLOWED"; message: string };

const inputSchema = z.object({
  consumerId: z.string().uuid(),
  businessId: z.string().uuid(),
  delta: z
    .number()
    .int()
    .min(-POINTS_ADJUST_MAX)
    .max(POINTS_ADJUST_MAX)
    .refine((value) => value !== 0),
  reason: z.string().min(1).max(MAX_REASON_LENGTH),
  idempotencyKey: z.string().uuid(),
});

function points(count: number): string {
  return `${count.toLocaleString("en-PH")} ${count === 1 ? "point" : "points"}`;
}

/**
 * THIS IS A MONEY ACTION. A successful call appends one `adjust` ledger row and
 * moves a consumer's balance at one business.
 */
export async function adjustPointsAction(input: unknown): Promise<PointsAdjustActionResult> {
  const admin = await resolveAdminContext();
  if (admin === null) {
    return { ok: false, code: "NOT_ALLOWED", message: "You do not have permission to take this action." };
  }

  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      code: "INVALID_INPUT",
      message: "That request could not be read. Refresh and try again.",
    };
  }

  const outcome = await adjustPoints({
    consumerId: parsed.data.consumerId,
    businessId: parsed.data.businessId,
    delta: parsed.data.delta,
    reason: parsed.data.reason,
    actorId: admin.userId,
    requestId: parsed.data.idempotencyKey,
  });

  if (!outcome.ok) return outcome;

  revalidatePath(CONSUMERS_PATH);

  const { delta, balanceAfter, replayed } = outcome.detail;
  const after = balanceAfter.toLocaleString("en-PH");
  if (replayed) {
    // The stored result is the balance right after the FIRST call; something
    // else may have moved it since, so it is not reported as the balance now.
    return {
      ok: true,
      message: `This adjustment was already applied, so nothing new was written. The balance right after it was ${after}.`,
    };
  }
  return {
    ok: true,
    message: `${delta > 0 ? "Added" : "Removed"} ${points(Math.abs(delta))}. The balance is now ${after}.`,
  };
}
