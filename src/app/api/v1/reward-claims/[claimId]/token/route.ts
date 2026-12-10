import { claimTokenParamsSchema } from "@/features/rewards/schemas";
import { mintTokenForOwnClaim } from "@/features/rewards/server/mint-claim-token";
import { ApiError, dependencyUnavailable, unauthenticated } from "@/lib/api/errors";
import { defineHandler } from "@/lib/api/handler";
import { ACCOUNT_SUSPENDED, readConsumerSuspension } from "@/lib/auth/suspension";

// POST /api/v1/reward-claims/{claimId}/token
// Mints a short-lived, single-use redemption token for the CALLER'S OWN claim
// only (doc 35 s12: consumer / claim owner). Doc 13 envelope: { data, meta } |
// { error: { code, message, request_id } }, always with an X-Request-Id header.
//
// Built on defineHandler (it used to be hand-rolled: its own request id, its
// own envelope, an unvalidated path segment). The order, top to bottom:
//
//   session -> claimId is a UUID -> suspension gate -> rate limit ->
//   [service] the claim exists, is the caller's and is redeemable -> mint
//
// which is the order the hand-rolled version ran in, with the params check
// added in front. The ownership and claim-state rules are in
// features/rewards/server/mint-claim-token.ts; this file holds none.

// A customer legitimately refreshes the QR at most a few times; 5 mints
// per minute per (user, claim) is generous headroom above that while still
// stopping refresh-spam from piling up Redis keys and load.
const MINT_RATE_LIMIT = 5;
const MINT_RATE_LIMIT_WINDOW_SECONDS = 60;

export const POST = defineHandler({
  route: "reward-claims.token",
  requireSession: true,
  paramsSchema: claimTokenParamsSchema,
  // SUSPENSION GATE (doc 30 section 2.8) + review finding C1: a suspended
  // consumer must not be able to keep minting fresh redemption codes for
  // rewards they claimed before being suspended. It is the `authorize` step,
  // ahead of the rate limit and the claim lookup, because it is about the
  // CALLER, not the claim - a suspended user gets the same answer for every
  // claim id, so checking first creates no new oracle (the service's "not
  // found" vs "not yours" rule is unaffected). This is the companion half of
  // validateRedemption's own consumer-suspension check
  // (rewards/server/service.ts): that one stops an ALREADY-minted token from
  // being redeemed after suspension; this one stops a NEW one from being
  // minted at all. Together they bound the exposure window to, at most, one
  // token's remaining TTL (5 minutes, server/token.ts).
  authorize: async ({ user, supabase }) => {
    // requireSession already answered 401 for a missing user; this keeps the
    // gate closed, rather than skipped, if that ever stops being true.
    if (!user) throw unauthenticated();

    const suspension = await readConsumerSuspension(supabase, user.id);
    if (suspension === "suspended") {
      throw new ApiError(
        403,
        ACCOUNT_SUSPENDED,
        "Your account is suspended. Please contact support.",
      );
    }
    // Fails CLOSED: a standing that cannot be read mints nothing.
    if (suspension === "unknown") {
      throw dependencyUnavailable();
    }
  },
  rateLimit: {
    limit: MINT_RATE_LIMIT,
    windowSeconds: MINT_RATE_LIMIT_WINDOW_SECONDS,
    // Per (user, claim), as before: one claim's refreshes do not spend another
    // claim's budget. `claimId` has passed the UUID check by the time this
    // runs, so the key cannot be steered by the path.
    keyBy: ({ userId, params }) => `${userId ?? "anonymous"}:${String(params.claimId)}`,
    // Minting guards single-use redemption; an outage must not lift the cap.
    // defineHandler answers 503, not 429.
    failMode: "closed",
  },
  handler: async ({ params, user }) => {
    const minted = await mintTokenForOwnClaim(params.claimId, user.id);

    // snake_case JSON keys per doc 13 ("Timestamps ISO-8601 UTC ...
    // snake_case JSON keys"). Internal TS/DTO naming (minted.expiresAt) stays
    // camelCase; only the HTTP body is snake_case. The jti stays server-side.
    return { data: { token: minted.token, expires_at: minted.expiresAt } };
  },
});
