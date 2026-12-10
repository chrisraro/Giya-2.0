import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// Doc 30 section 2.8 + review finding I2: a suspended business's staff must
// not be able to reach the review money paths (approveReceiptAction /
// rejectReceiptAction both mint points) by calling them directly, bypassing
// the portal layout's redirect. resolveReviewerContext is the ONE tenancy
// anchor those actions use (its own header: "review/access.ts ... is that
// fence's only anchor"), so the suspension gate lives here.

const mocks = vi.hoisted(() => {
  const state = {
    user: { id: "reviewer-1" } as { id: string } | null,
    membership: { business_id: "biz-1", role: "owner" } as
      | { business_id: string; role: string }
      | null,
    membershipError: null as unknown,
    businessError: null as unknown,
    business: { id: "biz-1", name: "Kape Diaria", status: "active" } as
      | { id: string; name: string; status: string }
      | null,
  };
  return { state, getUser: vi.fn(async () => ({ data: { user: state.user } })) };
});

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: { getUser: mocks.getUser },
    from(table: string) {
      if (table === "business_staff") {
        return {
          select: () => ({
            // The membership read is the shared resolver's now
            // (resolve-owner-business.ts): no role filter in the query,
            // created_at then id as the order, and a LIST of the caller's
            // active rows that the resolver picks from.
            eq: () => ({
              eq: () => ({
                order: () => ({
                  order: () => ({
                    limit: async () => ({
                      data: mocks.state.membership === null ? [] : [mocks.state.membership],
                      error: mocks.state.membershipError,
                    }),
                  }),
                }),
              }),
            }),
          }),
        };
      }
      if (table === "businesses") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: mocks.state.business, error: mocks.state.businessError }),
            }),
          }),
        };
      }
      throw new Error(`unexpected table read: ${table}`);
    },
  })),
}));

const { resolveReviewerContext } = await import("./access");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.state.user = { id: "reviewer-1" };
  mocks.state.membership = { business_id: "biz-1", role: "owner" };
  mocks.state.membershipError = null;
  mocks.state.businessError = null;
  mocks.state.business = { id: "biz-1", name: "Kape Diaria", status: "active" };
});

describe("resolveReviewerContext: suspension gate (doc 30 section 2.8)", () => {
  it("CRITICAL: returns null for a suspended business's reviewer", async () => {
    mocks.state.business = { id: "biz-1", name: "Kape Diaria", status: "suspended" };
    await expect(resolveReviewerContext()).resolves.toBeNull();
  });

  it("does not affect an active business's reviewer (the negative case)", async () => {
    mocks.state.business = { id: "biz-1", name: "Kape Diaria", status: "active" };
    const context = await resolveReviewerContext();
    expect(context).not.toBeNull();
    expect(context?.businessId).toBe("biz-1");
  });

  it("does not affect a pending_verification business's reviewer", async () => {
    mocks.state.business = { id: "biz-1", name: "Kape Diaria", status: "pending_verification" };
    const context = await resolveReviewerContext();
    expect(context).not.toBeNull();
  });
});

// A failed read is an error, not "no access": null is read by the portal as
// "not a reviewer" and by actions as a refusal, so an outage would lie.
describe("resolveReviewerContext: read failures", () => {
  it("throws when the membership read errors", async () => {
    mocks.state.membership = null;
    mocks.state.membershipError = { message: "connection reset" };
    await expect(resolveReviewerContext()).rejects.toThrow("resolveReviewerContext");
  });

  it("throws when the business read errors", async () => {
    mocks.state.business = null;
    mocks.state.businessError = { message: "connection reset" };
    await expect(resolveReviewerContext()).rejects.toThrow("resolveReviewerContext");
  });

  it("still returns null for a genuine no-membership", async () => {
    mocks.state.membership = null;
    await expect(resolveReviewerContext()).resolves.toBeNull();
  });
});

// The role filter used to be in the query; it is a check on the one resolved
// membership now, so it needs its own proof that it still refuses.
describe("resolveReviewerContext: role gate (doc 32 section 13)", () => {
  for (const role of ["marketing", "staff"]) {
    it(`CRITICAL: returns null for a ${role} member`, async () => {
      mocks.state.membership = { business_id: "biz-1", role };
      await expect(resolveReviewerContext()).resolves.toBeNull();
    });
  }

  it("answers for a manager, with the role it holds", async () => {
    mocks.state.membership = { business_id: "biz-1", role: "manager" };
    await expect(resolveReviewerContext()).resolves.toEqual({
      userId: "reviewer-1",
      businessId: "biz-1",
      businessName: "Kape Diaria",
      role: "manager",
    });
  });
});
