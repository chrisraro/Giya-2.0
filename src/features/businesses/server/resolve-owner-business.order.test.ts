// A user active in two businesses must resolve to the SAME one on every call.
// The pick (highest role, then oldest) is made in code over the rows the query
// returns, and "oldest" there means "first returned", so the query has to
// return them oldest first: created_at asc, then id as the tie-break for two
// rows stamped in the same instant. Without the ORDER BY the tie-break is the
// planner's, and the portal layout and the page under it could each land on a
// different tenant inside one request. Which role wins is pinned in
// resolve-owner-business.two-memberships.test.ts.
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
      // The membership read is a list (the builder is awaited); the business
      // read is still a single row.
      b.then = (resolve: (value: unknown) => unknown) =>
        Promise.resolve({ data: [{ business_id: "b1", role: "owner" }], error: null }).then(resolve);
      b.maybeSingle = async () => {
        if (table === "business_staff") mocks.calls.push(["maybeSingle"]);
        return { data: { id: "b1", slug: "s", name: "N", status: "active" }, error: null };
      };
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
  // An ORDER BY applied after the LIMIT would order an arbitrary subset.
  expect(names.lastIndexOf("order")).toBeLessThan(names.indexOf("limit"));
  // Every active row is a candidate: the read is bounded, but it is not the
  // old `.limit(1).maybeSingle()`, which let the database pick before the
  // role ranking ever saw the rows.
  const limit = mocks.calls.find(([name]) => name === "limit");
  expect(limit?.[1]).toBeGreaterThan(1);
  expect(names).not.toContain("maybeSingle");
  // And the role is never a filter in the query.
  expect(names).not.toContain("in");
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
