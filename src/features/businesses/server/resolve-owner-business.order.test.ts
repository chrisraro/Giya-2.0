// A user active in two businesses must resolve to the SAME one on every call.
// `.limit(1)` with no ORDER BY leaves the pick to the planner, so the portal
// layout and the page under it could each land on a different tenant inside
// one request. The rule is "oldest membership first" (created_at asc, then id
// as the tie-break for two rows stamped in the same instant), the same order
// receipts/review/access.ts uses, so the resolvers agree.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  /** Every chained call on the business_staff builder, in order. */
  calls: [] as Array<[string, ...unknown[]]>,
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) },
    from: (table: string) => {
      const b: Record<string, unknown> = {};
      for (const m of ["select", "eq", "in", "order", "limit"]) {
        b[m] = (...args: unknown[]) => {
          if (table === "business_staff") mocks.calls.push([m, ...args]);
          return b;
        };
      }
      b.maybeSingle = async () =>
        table === "business_staff"
          ? { data: { business_id: "b1", role: "owner" }, error: null }
          : { data: { id: "b1", slug: "s", name: "N", status: "active" }, error: null };
      return b;
    },
  })),
}));

const { resolveOwnerBusiness, resolveStaffAccess } = await import("./resolve-owner-business");

beforeEach(() => {
  mocks.calls = [];
});

function expectOldestFirst(): void {
  const names = mocks.calls.map(([name]) => name);
  const orders = mocks.calls.filter(([name]) => name === "order");

  expect(orders).toEqual([
    ["order", "created_at", { ascending: true }],
    ["order", "id", { ascending: true }],
  ]);
  // An ORDER BY applied after the LIMIT would order one arbitrary row.
  expect(names.lastIndexOf("order")).toBeLessThan(names.indexOf("limit"));
}

describe("which membership is picked when the caller has more than one", () => {
  it("the role-agnostic resolver picks the oldest membership, ties broken by id", async () => {
    await resolveOwnerBusiness();
    expectOldestFirst();
  });

  it("the role-gated resolver uses the same order", async () => {
    await resolveStaffAccess(["owner", "manager"]);
    expectOldestFirst();
  });
});
