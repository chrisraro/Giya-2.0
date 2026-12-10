"use server";

import { randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { resolveAdminContext } from "./access";
import { MAX_REASON_LENGTH } from "./presenter";
import { moderateReview, REVIEW_MODERATION_ACTIONS } from "./reviews";
import type { ReviewModerationAction, ReviewModerationErrorCode } from "./reviews";

// ===========================================================================
// The review moderation server action. THIN, like ./points-adjust-actions.ts:
// the reason rule, the actor's live role, the state check and the audit row
// all live in ./reviews.ts and the 0090 RPC.
//
// What this layer owns: the session resolved to an actor id the client cannot
// supply, a shape check so a hostile payload never reaches the service, and
// the sentence the admin reads afterwards.
// ===========================================================================

const REVIEWS_PATH = "/admin/reviews";

export type ReviewModerationActionResult =
  | { ok: true; message: string }
  | { ok: false; code: ReviewModerationErrorCode | "NOT_ALLOWED"; message: string };

const inputSchema = z.object({
  reviewId: z.string().uuid(),
  action: z.enum(REVIEW_MODERATION_ACTIONS as [ReviewModerationAction, ...ReviewModerationAction[]]),
  reason: z.string().min(1).max(MAX_REASON_LENGTH),
});

const DONE: Record<ReviewModerationAction, string> = {
  hide: "The review is hidden. It no longer shows on the shop's page or counts in its rating.",
  restore: "The review is visible again and counts in the shop's rating.",
  dismiss_report: "The report is closed. The review stays visible.",
};

export async function moderateReviewAction(input: unknown): Promise<ReviewModerationActionResult> {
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

  const outcome = await moderateReview({
    reviewId: parsed.data.reviewId,
    action: parsed.data.action,
    reason: parsed.data.reason,
    actorId: admin.userId,
    requestId: randomUUID(),
  });
  if (!outcome.ok) return outcome;

  revalidatePath(REVIEWS_PATH);
  // The shop's public page and its average changed with the same commit.
  revalidatePath("/b/[slug]", "page");

  return { ok: true, message: DONE[parsed.data.action] };
}
