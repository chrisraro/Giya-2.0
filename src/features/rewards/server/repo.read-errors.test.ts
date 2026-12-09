// @vitest-environment node
// listClaimableRewards and listMyClaims: a failed read is an error, empty only
// when genuinely empty. Both catalogue reads (rewards, campaigns) are covered.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rewards: { data: [], error: null } as { data: unknown; error: unknown },
  campaigns: { data: [], error: null } as { data: unknown; error: unknown },
  claims: { data: [], error: null } as { data: unknown; error: unknown },
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "user-1" } } }) },
    from: (table: string) => {
      const b: Record<string, unknown> = {};
      for (const m of ["select", "eq", "in", "is", "order"]) b[m] = () => b;
      const result = () =>
        table === "rewards" ? mocks.rewards : table === "reward_claims" ? mocks.claims : mocks.campaigns;
      b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
        Promise.resolve(result()).then(res, rej);
      return b;
    },
  })),
}));

const { listClaimableRewards, listMyClaims } = await import("./repo");

beforeEach(() => {
  mocks.rewards = { data: [], error: null };
  mocks.campaigns = { data: [], error: null };
  mocks.claims = { data: [], error: null };
});

describe("listClaimableRewards read failures", () => {
  it("throws when the rewards read errors", async () => {
    mocks.rewards = { data: null, error: { message: "connection reset" } };
    await expect(listClaimableRewards()).rejects.toThrow("rewards read failed");
  });

  it("throws when the campaigns read errors, rather than filtering every reward out", async () => {
    mocks.rewards = {
      data: [{ id: "r1", campaign_id: "c1", business_id: "b1", businesses: { name: "N", slug: "n", status: "active" } }],
      error: null,
    };
    mocks.campaigns = { data: null, error: { message: "connection reset" } };
    await expect(listClaimableRewards()).rejects.toThrow("campaigns read failed");
  });

  it("returns [] when there are genuinely no rewards", async () => {
    await expect(listClaimableRewards()).resolves.toEqual([]);
  });
});

describe("listMyClaims read failures", () => {
  // Regression: this returned [] on a query error while its siblings threw, so
  // a dropped connection rendered "Nothing claimed yet" to somebody holding a
  // live claim.
  it("throws when the claims read errors, rather than reporting no claims", async () => {
    mocks.claims = { data: null, error: { message: "connection reset" } };
    await expect(listMyClaims()).rejects.toThrow("claims read failed");
  });

  it("returns [] when there are genuinely no claims", async () => {
    await expect(listMyClaims()).resolves.toEqual([]);
  });
});
