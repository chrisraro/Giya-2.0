import { validateRedemptionBodySchema } from "@/features/rewards/schemas";
import * as service from "@/features/rewards/server/service";
import { ApiError, API_ERROR_CODES } from "@/lib/api/errors";
import { defineHandler } from "@/lib/api/handler";

// POST /api/v1/redemptions/validate
// Staff-facing: consumes a customer's one-time redemption token and marks
// the claim it names as redeemed via the validate_redemption_as RPC. Doc 13
// envelope: { data, meta } | { error: { code, message, request_id } }, always
// with an X-Request-Id header. The success payload passes the RPC's own
// (snake_case) field names through, per this endpoint's binding spec.
//
// Built on defineHandler (it used to be hand-rolled, with no limiter). The
// order that matters, top to bottom:
//
//   session -> rate limit -> body -> [service] read token, check the caller is
//   active staff of the token's business -> consume the token -> RPC
//
// Nothing in that list before "consume" touches the single-use token, so a
// signed-out caller, a throttled caller and a caller who is not staff of that
// business all leave the customer's code usable. The staff check cannot be the
// handler's `authorize` step: it needs the business id from the token, and the
// token is in the body, which defineHandler parses after authorize. It lives
// in service.validateRedemptionAsStaff instead, where the rule belongs anyway.

// A cashier scans one customer at a time; even a queue at the counter is a
// redemption every few seconds. 30 a minute is far above that and far below
// what guessing or hammering needs.
const VALIDATE_RATE_LIMIT = 30;
const VALIDATE_RATE_LIMIT_WINDOW_SECONDS = 60;

// Maps service.mapValidateError's codes to HTTP status per doc 13's error
// code registry (401 UNAUTHENTICATED, 403 FORBIDDEN, 409 CONFLICT for state
// conflicts, 422 for domain-validation-shaped codes). Codes not in this map
// (an "UNKNOWN" mapped error, or a genuinely unexpected one) fall through to
// 500 below, keeping the service's own code and its already-safe message.
const STATUS_BY_CODE: Record<string, number> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  CUSTOMER_BLACKLISTED: 403,
  // Doc 30 section 2.8's registered code for a suspended tenant
  // (src/lib/auth/suspension.ts's businessSuspension gate in
  // rewards/server/service.ts's validateRedemption).
  BUSINESS_SUSPENDED: 403,
  CLAIM_ALREADY_REDEEMED: 409,
  CLAIM_INVALID_STATE: 409,
  CLAIM_EXPIRED: 422,
  REDEMPTION_TOKEN_INVALID: 422,
  REDEMPTION_METHOD_INVALID: 422,
  DEPENDENCY_UNAVAILABLE: 503,
};

export const POST = defineHandler({
  route: "redemptions.validate",
  requireSession: true,
  schema: validateRedemptionBodySchema,
  rateLimit: {
    limit: VALIDATE_RATE_LIMIT,
    windowSeconds: VALIDATE_RATE_LIMIT_WINDOW_SECONDS,
    keyBy: "user",
    // Redemption hands over goods for points: with the limiter down the cap
    // must hold, not vanish. defineHandler answers 503, not 429.
    failMode: "closed",
  },
  handler: async ({ body, user }) => {
    const result = await service.validateRedemptionAsStaff(body.token, body.method ?? "qr", user.id);

    if (!result.ok) {
      const code = result.code ?? API_ERROR_CODES.INTERNAL;
      throw new ApiError(STATUS_BY_CODE[code] ?? 500, code, result.message);
    }

    if (!result.data) {
      throw new ApiError(500, API_ERROR_CODES.INTERNAL, "Something went wrong. Please try again.");
    }

    return {
      data: {
        claim_id: result.data.claimId,
        reward_name: result.data.rewardName,
        consumer_name: result.data.consumerName,
        redeemed_at: result.data.redeemedAt,
      },
    };
  },
});
