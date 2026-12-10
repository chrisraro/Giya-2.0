import "server-only";

import { ApiError, API_ERROR_CODES } from "@/lib/api/errors";

import { assertClaimOwner } from "./claim-ownership";
import * as repo from "./repo";
import { mintRedemptionToken, type MintedRedemptionToken } from "./token";

// The rules behind POST /api/v1/reward-claims/{claimId}/token: whose claim it
// must be and what state it must be in before a redemption code exists for it.
// They used to sit inline in the route handler; they live here so the handler
// holds no business `if`s (doc 13, "handlers are thin").
//
// A module of its own rather than a function in service.ts because that file
// pulls in the service-role client and the suspension readers, none of which
// minting needs. Refusals are thrown as ApiError, the same way
// receipts/server/submit.ts reports its domain errors to a defineHandler route.

/**
 * Mints a short-lived, single-use redemption token for the CALLER'S OWN claim
 * only (doc 35 section 12: consumer / claim owner).
 *
 * `repo.getClaim` is RLS-scoped, but RLS on reward_claims is a UNION of two
 * policies - the consumer's own claims OR any staff member of the owning
 * business (0012_campaigns.sql, and claim-ownership.ts) - so RLS alone does
 * NOT enforce ownership here. Without the explicit check below, any staff
 * member of the business could mint a redemption token for a customer's claim
 * and self-redeem it.
 *
 * A failed claim read or a failed mint is left to throw: defineHandler turns
 * anything that is not an ApiError into a logged 500 INTERNAL, which is what a
 * real fault should be.
 */
export async function mintTokenForOwnClaim(
  claimId: string,
  userId: string,
): Promise<MintedRedemptionToken> {
  const claim = await repo.getClaim(claimId);

  // "Not found" and "not yours" (whether the claim genuinely doesn't exist, or
  // RLS's staff-select union let a non-owning staff member's read through)
  // both resolve to the same generic 404 - doc 13's rule: never distinguish
  // absent from outside-caller-scope.
  if (!claim || !assertClaimOwner(claim, userId)) {
    throw new ApiError(404, API_ERROR_CODES.NOT_FOUND, "This claim was not found.");
  }

  if (claim.status === "redeemed") {
    throw new ApiError(409, "CLAIM_ALREADY_REDEEMED", "This reward was already redeemed.");
  }

  if (claim.status === "expired") {
    throw new ApiError(422, "CLAIM_EXPIRED", "This claim has expired.");
  }

  if (claim.status !== "claimed") {
    throw new ApiError(
      422,
      "CLAIM_INVALID_STATE",
      "This claim cannot be used to generate a redemption code right now.",
    );
  }

  // The expiry sweep has not flipped the status yet, but the claim is past
  // its date all the same.
  if (new Date(claim.expiresAt) <= new Date()) {
    throw new ApiError(422, "CLAIM_EXPIRED", "This claim has expired.");
  }

  return mintRedemptionToken(claimId, claim.businessId);
}
