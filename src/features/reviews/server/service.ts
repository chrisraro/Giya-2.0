import "server-only";

import type { z } from "zod";

import { decodeCursor, encodeCursor } from "@/lib/api/cursor";
import { checkRateLimit, type CheckRateLimitParams, type RateLimitResult } from "@/lib/rate-limit";
import { redisKey } from "@/lib/redis";
import { createClient } from "@/lib/supabase/server";

import { BLOCK_REASON_MESSAGES } from "../messages";
import {
  deleteReviewSchema,
  replyToReviewSchema,
  reportReviewSchema,
  REVIEW_COMMENT_MAX,
  REVIEW_EDIT_WINDOW_DAYS,
  REVIEWS_PAGE_SIZE,
  submitReviewSchema,
} from "../schemas";
import {
  EMPTY_REVIEWS_PAGE,
  type BusinessRating,
  type MyReviewState,
  type PortalReviewsPage,
  type PublicReview,
  type ReviewActionResult,
  type ReviewErrorCode,
  type ReviewsPage,
} from "../types";
import {
  callDeleteMyReview,
  callReplyToReview,
  callReportReview,
  callSubmitReview,
  isReviewsSchemaMissing,
  readBusinessRatings,
  readMyReviewState,
  readPortalReviews,
  readPublicReviews,
  type PublicReviewRow,
  type ReviewsClient,
  type WriteOutcome,
} from "./repo";

// Reviews, the rules that are not the database's.
//
// WHAT IS NOT HERE, ON PURPOSE. Who may review (a consumer with points from a
// receipt at that shop, not suspended, not on the shop's team), one review per
// consumer per business, the 30-day edit window, who may reply or report, and
// the average are all enforced inside migration 0090's functions and trigger.
// A copy of those rules in TypeScript would be a second answer that can
// disagree with the first, and the first is the one that holds when somebody
// calls the RPC directly.
//
// What this layer owns: input shape, the rate limit on every write, the opaque
// cursor, the sentence a person reads for each refusal, and the rule that a
// database without 0090 reads as "no reviews yet" (see ./repo.ts).

export interface ReviewsDeps {
  /** The CALLER'S session client. Identity inside the RPCs is auth.uid(). */
  supabase: ReviewsClient;
  /** From the verified session; null when signed out. */
  userId: string | null;
  rateLimit: (params: CheckRateLimitParams) => Promise<RateLimitResult>;
}

/**
 * Deps for a caller that already holds the session client and the verified
 * user (the business page), so the reads do not each repeat the auth check.
 */
export function reviewsDepsFor(supabase: ReviewsClient, userId: string | null): ReviewsDeps {
  return { supabase, userId, rateLimit: checkRateLimit };
}

export async function defaultReviewsDeps(): Promise<ReviewsDeps> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return { supabase, userId: user?.id ?? null, rateLimit: checkRateLimit };
}

// Throttles, not controls: the database refuses what must be refused, so a
// Redis blip lets writes through (failMode "open") rather than taking reviews
// down. Sized for a person, per hour.
const WRITE_LIMITS = {
  submit: { limit: 10, windowSeconds: 3600 },
  delete: { limit: 10, windowSeconds: 3600 },
  reply: { limit: 60, windowSeconds: 3600 },
  report: { limit: 20, windowSeconds: 3600 },
} as const;

const MESSAGES: Record<ReviewErrorCode, string> = {
  UNAUTHENTICATED: "Please sign in to continue.",
  INVALID_INPUT: `Choose 1 to 5 stars and keep the comment under ${REVIEW_COMMENT_MAX.toLocaleString("en-PH")} characters.`,
  NOT_ELIGIBLE: BLOCK_REASON_MESSAGES.NO_RECEIPT,
  EDIT_WINDOW_CLOSED: `A review can be changed for ${REVIEW_EDIT_WINDOW_DAYS} days after it is first posted, and that time has passed.`,
  NOT_FOUND: "That review no longer exists.",
  NOT_PUBLISHED: "This review is hidden, so it cannot be replied to or reported.",
  FORBIDDEN: "You do not have permission to do that.",
  RATE_LIMITED: "You are doing that too often. Please wait a few minutes and try again.",
  NOT_AVAILABLE: "Reviews are not available yet. Please try again later.",
  FAILED: "That did not go through. Please try again.",
};

function fail(code: ReviewErrorCode, message: string = MESSAGES[code]): ReviewActionResult {
  return { ok: false, code, message };
}

/** The function's stable string, to the code and sentence a person gets. */
function refusal(raised: string): ReviewActionResult {
  if (raised.includes("REVIEW_UNAUTHENTICATED")) return fail("UNAUTHENTICATED");
  if (raised.includes("REVIEW_INPUT_INVALID")) return fail("INVALID_INPUT");
  if (raised.includes("REVIEW_NO_RECEIPT")) return fail("NOT_ELIGIBLE");
  // Before REVIEW_SUSPENDED is tested: this is the shop's owner or manager, and
  // the consumer sentence ("cannot post or edit a review") is not theirs.
  if (raised.includes("REVIEW_ACTOR_SUSPENDED")) {
    return fail("FORBIDDEN", "Your account is suspended, so you cannot reply to or report reviews.");
  }
  if (raised.includes("REVIEW_SUSPENDED")) return fail("NOT_ELIGIBLE", BLOCK_REASON_MESSAGES.SUSPENDED);
  if (raised.includes("REVIEW_OWN_BUSINESS")) return fail("NOT_ELIGIBLE", BLOCK_REASON_MESSAGES.OWN_BUSINESS);
  if (raised.includes("REVIEW_NOT_A_CONSUMER")) return fail("NOT_ELIGIBLE", BLOCK_REASON_MESSAGES.NOT_A_CONSUMER);
  if (raised.includes("REVIEW_BUSINESS_NOT_FOUND")) {
    return fail("NOT_ELIGIBLE", BLOCK_REASON_MESSAGES.BUSINESS_NOT_FOUND);
  }
  if (raised.includes("REVIEW_EDIT_WINDOW_CLOSED")) return fail("EDIT_WINDOW_CLOSED");
  if (raised.includes("REVIEW_NOT_PUBLISHED")) return fail("NOT_PUBLISHED");
  if (raised.includes("REVIEW_NOT_FOUND")) return fail("NOT_FOUND");
  if (raised.includes("REVIEW_FORBIDDEN")) return fail("FORBIDDEN");
  // Never the raw message: it can name a constraint or a column.
  return fail("FAILED");
}

function toResult(outcome: WriteOutcome, success: string): ReviewActionResult {
  if (outcome.ok) return { ok: true, message: success };
  if (outcome.unavailable) return fail("NOT_AVAILABLE");
  return refusal(outcome.raised);
}

/**
 * The shared front half of every write: shape, session, rate limit, in that
 * order, so a malformed or anonymous request costs no Redis call and a
 * throttled one costs no database call.
 */
async function guardWrite<Schema extends z.ZodType>(
  kind: keyof typeof WRITE_LIMITS,
  schema: Schema,
  input: unknown,
  deps: ReviewsDeps,
  invalidMessage: string = MESSAGES.INVALID_INPUT,
): Promise<{ ok: true; data: z.output<Schema> } | { ok: false; result: ReviewActionResult }> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { ok: false, result: fail("INVALID_INPUT", invalidMessage) };
  if (deps.userId === null) return { ok: false, result: fail("UNAUTHENTICATED") };

  const limited = await deps.rateLimit({
    key: redisKey("rl", `reviews.${kind}`, `user:${deps.userId}`),
    ...WRITE_LIMITS[kind],
  });
  if (!limited.ok) return { ok: false, result: fail("RATE_LIMITED") };

  return { ok: true, data: parsed.data };
}

function toPublicReview(row: PublicReviewRow): PublicReview {
  return {
    id: row.id,
    rating: row.rating,
    comment: row.comment,
    reviewerName: row.reviewer_name,
    createdAt: row.created_at,
    edited: row.edited,
    replyText: row.reply_text,
    repliedAt: row.replied_at,
  };
}

function nextCursorOf(rows: readonly PublicReviewRow[], hasMore: boolean): string | null {
  const last = rows[rows.length - 1];
  return hasMore && last !== undefined ? encodeCursor({ sortKey: last.created_at, id: last.id }) : null;
}

/**
 * The average, the count and one page of published reviews for a business.
 * Runs under whatever session `deps` carries, including none: the RPC is
 * granted to anon and returns public fields only.
 */
export async function getPublicReviews(
  args: { businessId: string; limit?: number; cursor?: string | null },
  deps?: ReviewsDeps,
): Promise<ReviewsPage> {
  const { supabase } = deps ?? (await defaultReviewsDeps());
  const read = await readPublicReviews(supabase, {
    businessId: args.businessId,
    limit: args.limit ?? REVIEWS_PAGE_SIZE,
    // A cursor that does not decode restarts from the head (doc 13).
    cursor: decodeCursor(args.cursor),
  });
  if (!read.available) return EMPTY_REVIEWS_PAGE;

  return {
    available: true,
    ratingAverage: read.data.rating_avg,
    ratingCount: read.data.rating_count,
    items: read.data.items.map(toPublicReview),
    nextCursor: nextCursorOf(read.data.items, read.data.has_more),
  };
}

/**
 * What the signed-in caller may do on this business's page. Null means "show
 * no write control at all": signed out, or 0090 not applied.
 */
export async function getMyReviewState(businessId: string, deps?: ReviewsDeps): Promise<MyReviewState | null> {
  const resolved = deps ?? (await defaultReviewsDeps());
  if (resolved.userId === null) return null;

  const read = await readMyReviewState(resolved.supabase, businessId);
  if (!read.available) return null;

  const review = read.data.review;
  return {
    blockReason: read.data.block_reason,
    review:
      review === null
        ? null
        : {
            id: review.id,
            rating: review.rating,
            comment: review.comment,
            status: review.status,
            canEdit: review.can_edit,
          },
  };
}

export async function submitReview(input: unknown, deps?: ReviewsDeps): Promise<ReviewActionResult> {
  const resolved = deps ?? (await defaultReviewsDeps());
  const guard = await guardWrite("submit", submitReviewSchema, input, resolved);
  if (!guard.ok) return guard.result;

  return toResult(await callSubmitReview(resolved.supabase, guard.data), "Your review is saved.");
}

export async function deleteMyReview(input: unknown, deps?: ReviewsDeps): Promise<ReviewActionResult> {
  const resolved = deps ?? (await defaultReviewsDeps());
  const guard = await guardWrite("delete", deleteReviewSchema, input, resolved);
  if (!guard.ok) return guard.result;

  return toResult(await callDeleteMyReview(resolved.supabase, guard.data.businessId), "Your review is deleted.");
}

export async function replyToReview(input: unknown, deps?: ReviewsDeps): Promise<ReviewActionResult> {
  const resolved = deps ?? (await defaultReviewsDeps());
  const guard = await guardWrite(
    "reply",
    replyToReviewSchema,
    input,
    resolved,
    "Write a reply of up to 1,000 characters.",
  );
  if (!guard.ok) return guard.result;

  return toResult(await callReplyToReview(resolved.supabase, guard.data), "Your reply is posted.");
}

export async function reportReview(input: unknown, deps?: ReviewsDeps): Promise<ReviewActionResult> {
  const resolved = deps ?? (await defaultReviewsDeps());
  const guard = await guardWrite(
    "report",
    reportReviewSchema,
    input,
    resolved,
    "Say why you are reporting this review, in up to 1,000 characters.",
  );
  if (!guard.ok) return guard.result;

  return toResult(
    await callReportReview(resolved.supabase, guard.data),
    "Reported to Giya. The review stays visible until Giya has looked at it.",
  );
}

/** Portal page size. The portal pages with a link, so one size serves. */
export const PORTAL_REVIEWS_PAGE_SIZE = 20;

/**
 * The caller's business's reviews, for owner and manager. `businessId` must
 * come from `resolveStaffContext`, never from the request; the RPC re-checks
 * the membership against `business_staff` either way.
 */
export async function getPortalReviews(
  args: { businessId: string; cursor?: string | null },
  deps?: ReviewsDeps,
): Promise<PortalReviewsPage> {
  const { supabase } = deps ?? (await defaultReviewsDeps());
  const read = await readPortalReviews(supabase, {
    businessId: args.businessId,
    limit: PORTAL_REVIEWS_PAGE_SIZE,
    cursor: decodeCursor(args.cursor),
  });
  if (!read.available) return { available: false, items: [], nextCursor: null };

  return {
    available: true,
    items: read.data.items.map((row) => ({
      ...toPublicReview(row),
      status: row.status,
      reportReason: row.flagged_reason,
      reportedAt: row.flagged_at,
    })),
    nextCursor: nextCursorOf(read.data.items, read.data.has_more),
  };
}

/**
 * Ratings for a list of businesses in one query, for cards. NEVER throws and
 * never blocks a listing: a rating is decoration on a card, so a missing
 * column (0090 not applied) or a failed read is simply no rating.
 */
export async function getBusinessRatings(
  businessIds: readonly string[],
  deps?: ReviewsDeps,
): Promise<Map<string, BusinessRating>> {
  const ratings = new Map<string, BusinessRating>();
  if (businessIds.length === 0) return ratings;

  try {
    const { supabase } = deps ?? (await defaultReviewsDeps());
    const { rows, error } = await readBusinessRatings(supabase, businessIds);
    if (error !== null) {
      if (!isReviewsSchemaMissing(error)) {
        console.error("[reviews] ratings read failed; rendering cards without them", error);
      }
      return ratings;
    }
    for (const row of rows) {
      if (row.rating_avg !== null && row.rating_count > 0) {
        ratings.set(row.id, { average: Number(row.rating_avg), count: row.rating_count });
      }
    }
  } catch (error: unknown) {
    console.error("[reviews] ratings read threw; rendering cards without them", error);
  }
  return ratings;
}
