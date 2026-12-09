// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

// service.validateRedemptionAsStaff: the ORDER of the checks is the fix.
//
// The redemption token is single-use (Redis GETDEL). The route used to consume
// it before anything established that the caller works at the business the
// token is for, so any signed-in account that saw a customer's QR could POST it
// and burn it: the customer's redemption was denied and nothing was redeemed.
// These tests pin "read the token, check the caller, THEN consume".

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  readRedemptionToken: vi.fn(),
  consumeRedemptionToken: vi.fn(),
  createServiceRoleClient: vi.fn(),
  staffResult: vi.fn(),
  staffFilters: [] as Array<[string, string, unknown]>,
  serviceRpc: vi.fn(),
  getUser: vi.fn(),
}));

class MockRedemptionTokenError extends Error {
  readonly code = "REDEMPTION_TOKEN_INVALID";
}

vi.mock("./token", () => ({
  readRedemptionToken: mocks.readRedemptionToken,
  consumeRedemptionToken: mocks.consumeRedemptionToken,
  RedemptionTokenError: MockRedemptionTokenError,
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({ auth: { getUser: mocks.getUser } })),
}));

vi.mock("@/lib/supabase/service", () => ({
  createServiceRoleClient: mocks.createServiceRoleClient,
}));

const service = await import("./service");

const STAFF_ID = "11111111-1111-4111-8111-111111111111";
const PAYLOAD = { claimId: "claim-1", businessId: "biz-1", jti: "jti-1" };

// A thenable chain that records every filter, so a test can assert the
// membership read is scoped to the TOKEN's business and the SESSION's user.
function staffQuery() {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "in", "limit"]) {
    chain[method] = (...args: unknown[]) => {
      if (method === "eq" || method === "in") {
        mocks.staffFilters.push([method, String(args[0]), args[1]]);
      }
      return chain;
    };
  }
  chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
    Promise.resolve(mocks.staffResult()).then(resolve, reject);
  return chain;
}

function serviceClient() {
  return {
    from: (table: string) => {
      if (table === "business_staff") return staffQuery();
      if (table === "reward_claims") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { business_id: "biz-1", consumer_id: "consumer-1" },
                error: null,
              }),
            }),
          }),
        };
      }
      // businesses.status / profiles.is_suspended, both healthy.
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { status: "active", is_suspended: false },
              error: null,
            }),
          }),
        }),
      };
    },
    rpc: mocks.serviceRpc,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.staffFilters.length = 0;
  mocks.readRedemptionToken.mockResolvedValue(PAYLOAD);
  mocks.consumeRedemptionToken.mockResolvedValue(PAYLOAD);
  mocks.staffResult.mockReturnValue({ data: [{ role: "staff" }], error: null });
  mocks.createServiceRoleClient.mockReturnValue(serviceClient());
  mocks.getUser.mockResolvedValue({ data: { user: { id: STAFF_ID } } });
  mocks.serviceRpc.mockResolvedValue({
    data: {
      claim_id: "claim-1",
      reward_name: "Free Coffee",
      consumer_name: "Juan",
      redeemed_at: "2026-07-25T12:00:00.000Z",
    },
    error: null,
  });
});

describe("service.validateRedemptionAsStaff: nothing is consumed until the caller is cleared", () => {
  it("CRITICAL: a caller who is not staff of the token's business leaves the token UNCONSUMED", async () => {
    mocks.staffResult.mockReturnValue({ data: [], error: null });

    const result = await service.validateRedemptionAsStaff("signed.jwt.token", "qr", STAFF_ID);

    expect(result).toMatchObject({ ok: false, code: "FORBIDDEN" });
    // The whole point: the customer's code still works for the real cashier.
    expect(mocks.consumeRedemptionToken).not.toHaveBeenCalled();
    expect(mocks.serviceRpc).not.toHaveBeenCalled();
  });

  it("asks about the TOKEN's business and the SESSION's user, active, in a redeeming role", async () => {
    await service.validateRedemptionAsStaff("signed.jwt.token", "qr", STAFF_ID);

    expect(mocks.staffFilters).toEqual(
      expect.arrayContaining([
        ["eq", "business_id", "biz-1"],
        ["eq", "user_id", STAFF_ID],
        ["eq", "status", "active"],
        // Doc 01 matrix "Validate redemption (QR)": marketing is excluded.
        ["in", "role", ["owner", "manager", "staff"]],
      ]),
    );
  });

  it("a forged or expired token is refused without touching Redis or the roster", async () => {
    mocks.readRedemptionToken.mockRejectedValue(new MockRedemptionTokenError());

    const result = await service.validateRedemptionAsStaff("garbage", "qr", STAFF_ID);

    expect(result).toMatchObject({ ok: false, code: "REDEMPTION_TOKEN_INVALID" });
    expect(mocks.staffResult).not.toHaveBeenCalled();
    expect(mocks.consumeRedemptionToken).not.toHaveBeenCalled();
  });

  it("fails CLOSED and leaves the token unconsumed when the membership read errors", async () => {
    mocks.staffResult.mockReturnValue({ data: null, error: { message: "boom" } });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await service.validateRedemptionAsStaff("signed.jwt.token", "qr", STAFF_ID);

    expect(result).toMatchObject({ ok: false, code: "DEPENDENCY_UNAVAILABLE" });
    expect(mocks.consumeRedemptionToken).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("fails CLOSED and leaves the token unconsumed when there is no service-role client", async () => {
    mocks.createServiceRoleClient.mockReturnValue(null);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await service.validateRedemptionAsStaff("signed.jwt.token", "qr", STAFF_ID);

    expect(result).toMatchObject({ ok: false, code: "DEPENDENCY_UNAVAILABLE" });
    expect(mocks.consumeRedemptionToken).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("active staff: the token is consumed exactly once, after the membership read, then redeemed", async () => {
    const result = await service.validateRedemptionAsStaff("signed.jwt.token", "qr", STAFF_ID);

    expect(result).toMatchObject({ ok: true, data: { claimId: "claim-1" } });
    expect(mocks.consumeRedemptionToken).toHaveBeenCalledTimes(1);
    expect(mocks.consumeRedemptionToken).toHaveBeenCalledWith("signed.jwt.token");
    const staffRead = mocks.staffResult.mock.invocationCallOrder[0] ?? Infinity;
    const consumed = mocks.consumeRedemptionToken.mock.invocationCallOrder[0] ?? -Infinity;
    expect(staffRead).toBeLessThan(consumed);
    expect(mocks.serviceRpc).toHaveBeenCalledWith(
      "validate_redemption_as",
      expect.objectContaining({ p_claim_id: "claim-1", p_actor_id: STAFF_ID, p_method: "qr" }),
    );
  });
});
