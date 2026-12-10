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

// The HTTP status for every refusal the service can return, per doc 13's
// registry and doc 35 section 12 (401 UNAUTHENTICATED, 403 for "you may not",
// 409 for state conflicts, 422 for domain-validation-shaped codes, 503 for an
// outage the caller may retry).
//
// THIS LIST IS MEANT TO BE COMPLETE. It is every code
// validateRedemptionAsStaff produces: its own gates (token, membership,
// suspension, dependency) plus every message validate_redemption_as raises
// (0082). A refusal missing from it is answered as a 500, which tells a
// cashier the system is broken when the truth is "this customer cancelled" -
// and that is what happened to the three marked below. When the service or
// the RPC gains a refusal, it gains a line here and in route.test.ts's table.
const STATUS_BY_CODE: Record<string, number> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  // The actor is the claim's own consumer (0082). Was a 500.
  SELF_REDEMPTION_FORBIDDEN: 403,
  CUSTOMER_BLACKLISTED: 403,
  // Doc 30 section 2.8's registered code for a suspended tenant
  // (src/lib/auth/suspension.ts's businessSuspension gate in
  // rewards/server/service.ts's validateRedemption).
  BUSINESS_SUSPENDED: 403,
  // Same section, the claiming consumer's own suspension. Was a 500.
  ACCOUNT_SUSPENDED: 403,
  CLAIM_ALREADY_REDEEMED: 409,
  // The customer cancelled the claim before it was scanned. Was a 500.
  CLAIM_ALREADY_CANCELLED: 409,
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
      const status = result.code === undefined ? undefined : STATUS_BY_CODE[result.code];
      if (result.code === undefined || status === undefined) {
        // Not a refusal the service could name: mapValidateError's "UNKNOWN"
        // (an RPC error that is none of its raised messages, i.e. a database
        // fault, or a result of the wrong shape). That is a server fault, so
        // it goes out under the registered INTERNAL code and is thrown as a
        // plain Error so defineHandler logs it with the request and user ids.
        throw new Error(
          `validateRedemptionAsStaff returned an unmapped failure: ${result.code ?? "(no code)"}`,
        );
      }
      throw new ApiError(status, result.code, result.message);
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
