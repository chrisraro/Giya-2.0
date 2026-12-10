import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// POST /api/v1/redemptions/validate. Two contracts are pinned here:
//
//   1. Doc 13 error envelope + doc 30 section 2.8: a domain refusal raised by
//      the service (BUSINESS_SUSPENDED and friends) reaches the client with its
//      registered code and status, not a generic 500.
//   2. The route is a money path built on defineHandler: session, then a
//      per-user rate limit that fails CLOSED, then the body, then the service.
//      Before this, the route had no limiter at all and could be hammered.
//
// The "non-staff caller leaves the token unconsumed" ordering lives one layer
// down, in src/features/rewards/server/service.validate-order.test.ts, because
// that rule is the service's, not the handler's.

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  checkRateLimit: vi.fn(),
  validateRedemptionAsStaff: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: { getUser: mocks.getUser },
  })),
}));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: mocks.checkRateLimit }));
vi.mock("@/lib/redis", () => ({
  redisKey: (...parts: string[]) => `test:${parts.join(":")}`,
  setNx: vi.fn(),
  get: vi.fn(),
  set: vi.fn(),
  del: vi.fn(async () => 1),
}));

vi.mock("@/features/rewards/server/service", () => ({
  validateRedemptionAsStaff: mocks.validateRedemptionAsStaff,
}));

const { POST } = await import("./route");

const USER_ID = "11111111-1111-4111-8111-111111111111";
const LIMIT_OK = { ok: true, remaining: 29, resetSeconds: 60 };

function mockAuthed() {
  mocks.getUser.mockResolvedValue({ data: { user: { id: USER_ID } } });
}

async function callRoute(body: unknown = { token: "signed.jwt.token" }) {
  const request = new NextRequest("http://localhost/api/v1/redemptions/validate", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return POST(request);
}

const REDEEMED = {
  ok: true,
  data: {
    claimId: "claim-1",
    rewardName: "Free Coffee",
    consumerName: "Juan",
    redeemedAt: "2026-07-25T12:00:00.000Z",
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  mockAuthed();
  mocks.checkRateLimit.mockResolvedValue(LIMIT_OK);
  mocks.validateRedemptionAsStaff.mockResolvedValue(REDEEMED);
});

describe("POST /api/v1/redemptions/validate - suspension envelope", () => {
  it("CRITICAL: maps BUSINESS_SUSPENDED to 403 with the registered code, not a generic 500", async () => {
    mocks.validateRedemptionAsStaff.mockResolvedValue({
      ok: false,
      code: "BUSINESS_SUSPENDED",
      message: "Redemptions are paused for this business account.",
    });

    const response = await callRoute();
    const json = await response.json();

    expect(response.status).toBe(403);
    expect(json.error.code).toBe("BUSINESS_SUSPENDED");
    expect(json.error.message).toBe("Redemptions are paused for this business account.");
    expect(typeof json.error.request_id).toBe("string");
  });

  it("maps DEPENDENCY_UNAVAILABLE to 503 (the suspension read-failure case)", async () => {
    mocks.validateRedemptionAsStaff.mockResolvedValue({
      ok: false,
      code: "DEPENDENCY_UNAVAILABLE",
      message: "Something went wrong. Please try again.",
    });

    const response = await callRoute();

    expect(response.status).toBe(503);
  });

  it("still returns 200 for a successful, unsuspended redemption (the negative case)", async () => {
    const response = await callRoute();
    const json = await response.json();

    expect(response.status).toBe(200);
    // The scanner (redeem-scanner.tsx) reads exactly these snake_case keys.
    expect(json.data).toEqual({
      claim_id: "claim-1",
      reward_name: "Free Coffee",
      consumer_name: "Juan",
      redeemed_at: "2026-07-25T12:00:00.000Z",
    });
  });
});

// Every refusal validateRedemptionAsStaff can return, with the status doc 35
// section 12 registers for it. Written out as literals rather than imported
// from the route: this is a transcription of the service's outcomes (its own
// gates plus every message validate_redemption_as raises in 0082), so a code
// the route forgets shows up here as a 500 instead of passing by construction.
// ACCOUNT_SUSPENDED, SELF_REDEMPTION_FORBIDDEN and CLAIM_ALREADY_CANCELLED all
// did exactly that before this table existed.
const DOMAIN_REFUSALS: ReadonlyArray<[code: string, status: number]> = [
  ["UNAUTHENTICATED", 401],
  ["FORBIDDEN", 403],
  ["SELF_REDEMPTION_FORBIDDEN", 403],
  ["CUSTOMER_BLACKLISTED", 403],
  ["BUSINESS_SUSPENDED", 403],
  ["ACCOUNT_SUSPENDED", 403],
  ["CLAIM_ALREADY_REDEEMED", 409],
  ["CLAIM_ALREADY_CANCELLED", 409],
  ["CLAIM_INVALID_STATE", 409],
  ["CLAIM_EXPIRED", 422],
  ["REDEMPTION_TOKEN_INVALID", 422],
  ["REDEMPTION_METHOD_INVALID", 422],
  ["DEPENDENCY_UNAVAILABLE", 503],
];

describe("POST /api/v1/redemptions/validate - every domain refusal has a status", () => {
  for (const [code, status] of DOMAIN_REFUSALS) {
    it(`answers ${status} ${code}, with the service's own message`, async () => {
      mocks.validateRedemptionAsStaff.mockResolvedValue({
        ok: false,
        code,
        message: `copy for ${code}`,
      });

      const response = await callRoute();
      const json = await response.json();

      expect(response.status).toBe(status);
      expect(json.error.code).toBe(code);
      expect(json.error.message).toBe(`copy for ${code}`);
    });
  }

  it("keeps 500 INTERNAL for an outcome the service could not name", async () => {
    // mapValidateError's fallback: an RPC error that is not one of its raised
    // messages (a real database fault) or a result of the wrong shape.
    mocks.validateRedemptionAsStaff.mockResolvedValue({
      ok: false,
      code: "UNKNOWN",
      message: "Something went wrong. Please try again.",
    });

    const response = await callRoute();
    const json = await response.json();

    expect(response.status).toBe(500);
    // "UNKNOWN" is not a registered code (doc 13); the registered one is INTERNAL.
    expect(json.error.code).toBe("INTERNAL");
  });

  it("answers 500 INTERNAL, without the fault's text, when the service throws", async () => {
    mocks.validateRedemptionAsStaff.mockRejectedValue(new Error("relation does not exist"));

    const response = await callRoute();
    const json = await response.json();

    expect(response.status).toBe(500);
    expect(json.error.code).toBe("INTERNAL");
    expect(JSON.stringify(json)).not.toContain("relation does not exist");
  });
});

describe("POST /api/v1/redemptions/validate - who is asking, and how often", () => {
  it("names the SESSION user as the actor and defaults the method to qr", async () => {
    await callRoute({ token: "signed.jwt.token" });

    expect(mocks.validateRedemptionAsStaff).toHaveBeenCalledWith("signed.jwt.token", "qr", USER_ID);
  });

  it("refuses a signed-out caller with 401 before the limiter or the service run", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });

    const response = await callRoute();

    expect(response.status).toBe(401);
    expect(mocks.checkRateLimit).not.toHaveBeenCalled();
    expect(mocks.validateRedemptionAsStaff).not.toHaveBeenCalled();
  });

  it("rate-limits per user and fails CLOSED (the limit is the control on a money path)", async () => {
    await callRoute();

    expect(mocks.checkRateLimit).toHaveBeenCalledTimes(1);
    expect(mocks.checkRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({
        key: `test:rl:redemptions.validate:user:${USER_ID}`,
        failMode: "closed",
      }),
    );
  });

  it("answers 429 with Retry-After and never reaches the service when over the limit", async () => {
    mocks.checkRateLimit.mockResolvedValue({ ok: false, remaining: 0, resetSeconds: 17 });

    const response = await callRoute();
    const json = await response.json();

    expect(response.status).toBe(429);
    expect(json.error.code).toBe("RATE_LIMITED");
    expect(response.headers.get("Retry-After")).toBe("17");
    // Mutant: checking the limit AFTER the service would burn the token first.
    expect(mocks.validateRedemptionAsStaff).not.toHaveBeenCalled();
  });

  it("answers 503, not 429, and never reaches the service when the limiter is down", async () => {
    mocks.checkRateLimit.mockResolvedValue({
      ok: false,
      remaining: 0,
      resetSeconds: 60,
      unavailable: true,
    });

    const response = await callRoute();
    const json = await response.json();

    expect(response.status).toBe(503);
    expect(json.error.code).toBe("DEPENDENCY_UNAVAILABLE");
    expect(mocks.validateRedemptionAsStaff).not.toHaveBeenCalled();
  });

  it("maps FORBIDDEN (not staff of the token's business) to 403", async () => {
    mocks.validateRedemptionAsStaff.mockResolvedValue({
      ok: false,
      code: "FORBIDDEN",
      message: "You do not have permission to validate for this business.",
    });

    const response = await callRoute();
    const json = await response.json();

    expect(response.status).toBe(403);
    expect(json.error.code).toBe("FORBIDDEN");
  });

  it("rejects a body with no token as 422 without calling the service", async () => {
    const response = await callRoute({});
    const json = await response.json();

    expect(response.status).toBe(422);
    expect(json.error.code).toBe("VALIDATION_FAILED");
    expect(mocks.validateRedemptionAsStaff).not.toHaveBeenCalled();
  });
});
