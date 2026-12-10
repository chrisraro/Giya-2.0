import "server-only";

import { cache } from "react";

import { resolveStaffContext } from "@/features/businesses/server/resolve-owner-business";

// ===========================================================================
// The tenancy anchor for every review surface.
//
// READ THIS BEFORE TOUCHING ANYTHING IN `queue.ts`.
//
// Spec section 2 and the plan's Risks section: the review screens read
// `receipts` through the SERVICE ROLE, which bypasses RLS entirely, because
// 0017's column-level grant withholds `parse_meta` and both confidences from
// `authenticated` and column privileges are role-wide (staff are the same
// `authenticated` role as consumers, so no grant can give staff more columns).
//
// The consequence is that RLS stops being the tenancy fence for these reads
// and CODE becomes the fence. This function is that fence's only anchor. It
// resolves the caller's business the way `resolveOwnerBusiness` does, from
// TABLE TRUTH under the caller's own session (RLS-scoped, `user_id =
// auth.uid()`), never from a URL segment, a query parameter, a form field or a
// JWT claim. Everything downstream takes the business id it returns and
// applies it as an explicit predicate.
//
// It is deliberately NOT `resolveOwnerBusiness` itself: that helper returns no
// role, and the review surfaces are owner/manager only (doc 32 section 13's
// matrix, mirrored by 0017's `receipts_staff_select` and by guard 2 of
// `server/review.ts`). A `marketing` or `staff` member reaching this screen
// must resolve to null here, not to a business whose queue they can read.
//
// It IS the same membership, though: the role gate is applied to the one row
// `resolve-owner-business.ts` picks for the request, never used to find a
// different one.
// ===========================================================================

/**
 * Doc 32 section 13: receipt review is owner and manager only. A module-level
 * constant, passed by identity to `resolveStaffContext` (React `cache` keys on
 * it).
 */
export const REVIEWER_ROLES = ["owner", "manager"] as const;

export type ReviewerRole = (typeof REVIEWER_ROLES)[number];

export interface ReviewerContext {
  /** `profiles.id` of the signed-in reviewer; the actor id every audit row carries. */
  userId: string;
  businessId: string;
  businessName: string;
  role: ReviewerRole;
}

/**
 * The signed-in caller's reviewing business, or null when there is no session,
 * no active membership, or a membership whose role cannot review receipts.
 *
 * Null is the only failure shape on purpose. A page turns it into a redirect
 * and a server action turns it into a refusal; neither ever needs to
 * distinguish "not signed in" from "not allowed", and distinguishing them here
 * would only tempt a caller to leak the difference.
 *
 * Wrapped in React's `cache` so the portal layout (which needs it for the
 * sidebar badge) and the page beneath it (which needs it for the queue) share
 * one resolution per request instead of each paying for an `auth.getUser()`
 * round trip. The cache is per-request, so it can never carry one caller's
 * tenant into another caller's render.
 */
export const resolveReviewerContext = cache(async function resolveReviewerContext(): Promise<ReviewerContext | null> {
  // The membership is NOT queried here any more. This function used to run its
  // own `business_staff` read filtered to the reviewer roles, which for a
  // person active in two businesses could pick a different one than the rest
  // of the portal: a cashier at shop A who owns shop B saw shop B's review
  // badge and queue under shop A's name. `resolveStaffContext` asks the role
  // question of the one membership every portal surface shares (session-scoped
  // read, `user_id` pinned, highest role then oldest), so a reviewer context can only
  // ever be for the business the layout is showing.
  //
  // It also carries the refusal this function owes its callers. Doc 30 section
  // 2.8: a suspended business resolves to null here, not only at the portal
  // layout's redirect. The layout is a courtesy screen; THIS is the control
  // approveReceiptAction/rejectReceiptAction actually depend on - both mint
  // points (doc 35), and calling either directly, bypassing the portal
  // entirely, must not succeed for a suspended tenant. Same fail shape as
  // every other refusal here ("null is the only failure shape on purpose"): a
  // caller cannot distinguish "suspended" from "no membership".
  let context;
  try {
    context = await resolveStaffContext(REVIEWER_ROLES);
  } catch (error) {
    // A failed read still fails closed (nothing is granted) but is NOT "no
    // membership": a null here is read as "not a reviewer" by the portal and
    // as a refusal by the actions, so an outage must surface as an error.
    throw new Error(
      `resolveReviewerContext: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (context === null) return null;

  return {
    userId: context.userId,
    businessId: context.businessId,
    businessName: context.businessName,
    // Safe: `resolveStaffContext` only answers for a role in REVIEWER_ROLES.
    role: context.role as ReviewerRole,
  };
});
