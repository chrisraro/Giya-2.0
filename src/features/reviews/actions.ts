"use server";

import { revalidatePath } from "next/cache";

import {
  BUSINESS_SUSPENDED_MESSAGE,
  resolveStaffAccess,
} from "@/features/businesses/server/resolve-owner-business";

import { REVIEWS_PORTAL_ROLES } from "./roles";
import { deleteMyReview, replyToReview, reportReview, submitReview } from "./server/service";
import type { ReviewActionResult } from "./types";

// Server actions for reviews. THIN: input shape, rate limit and wording are
// the service's; eligibility, the edit window and tenancy are the database's
// (migration 0090). Nothing here takes an identity from the client: the RPCs
// read auth.uid() from the caller's own session.
//
// The two business actions add ONE thing, the portal's membership gate. It is
// not the tenancy check (reply_to_review and report_review look the caller up
// in business_staff for the review's own business); it is what refuses a
// SUSPENDED business, which only `resolveStaffAccess` knows about.

const PORTAL_PATH = "/business/reviews";

function refreshShopPage(result: ReviewActionResult): ReviewActionResult {
  // The shop page and every card that shows its average. Route pattern, not a
  // slug from the client: nothing a browser sends decides what is revalidated.
  if (result.ok) revalidatePath("/b/[slug]", "page");
  return result;
}

export async function submitReviewAction(input: unknown): Promise<ReviewActionResult> {
  return refreshShopPage(await submitReview(input));
}

export async function deleteReviewAction(input: unknown): Promise<ReviewActionResult> {
  return refreshShopPage(await deleteMyReview(input));
}

async function portalRefusal(): Promise<ReviewActionResult | null> {
  const access = await resolveStaffAccess(REVIEWS_PORTAL_ROLES);
  if (access.ok) return null;
  return {
    ok: false,
    code: "FORBIDDEN",
    message:
      access.reason === "suspended"
        ? BUSINESS_SUSPENDED_MESSAGE
        : "Only the owner or a manager can do that.",
  };
}

export async function replyToReviewAction(input: unknown): Promise<ReviewActionResult> {
  const refused = await portalRefusal();
  if (refused !== null) return refused;

  const result = await replyToReview(input);
  if (result.ok) {
    revalidatePath(PORTAL_PATH);
    revalidatePath("/b/[slug]", "page");
  }
  return result;
}

export async function reportReviewAction(input: unknown): Promise<ReviewActionResult> {
  const refused = await portalRefusal();
  if (refused !== null) return refused;

  const result = await reportReview(input);
  if (result.ok) revalidatePath(PORTAL_PATH);
  return result;
}
