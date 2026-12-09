// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

// The "recently visited" band of the /scan chooser.
//
// Regression fenced here: the business_customers read relied on RLS alone to
// mean "the caller's own rows". RLS on that table is a UNION of the consumer
// policy and business_customers_staff_select, so a staff member using the
// consumer app got every customer row of their own shop back, and the band
// rendered that one shop once per customer.

vi.mock("server-only", () => ({}));

const USER_ID = "11111111-1111-4111-8111-111111111111";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  eq: [] as [string, unknown][],
  rows: { data: [] as unknown, error: null as unknown },
  listActiveBusinesses: vi.fn(),
}));

vi.mock("@/features/businesses/server/public-repo", () => ({
  listActiveBusinesses: mocks.listActiveBusinesses,
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: { getUser: mocks.getUser },
    from: () => {
      const b: Record<string, unknown> = {};
      for (const m of ["select", "order", "limit"]) b[m] = () => b;
      b.eq = (column: string, value: unknown) => {
        mocks.eq.push([column, value]);
        return b;
      };
      b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
        Promise.resolve(mocks.rows).then(res, rej);
      return b;
    },
  })),
}));

const { loadScanTargets } = await import("./scan-targets");

const SHOP = { id: "biz-1", name: "Kape Diaria", slug: "kape-diaria" };

beforeEach(() => {
  mocks.eq.length = 0;
  mocks.rows = { data: [{ business_id: "biz-1", last_visit_at: null }], error: null };
  mocks.getUser.mockResolvedValue({ data: { user: { id: USER_ID } } });
  mocks.listActiveBusinesses.mockReset();
  mocks.listActiveBusinesses.mockResolvedValue([SHOP]);
});

describe("loadScanTargets recently visited", () => {
  it("CRITICAL: filters business_customers on the caller, not on RLS alone", async () => {
    const targets = await loadScanTargets();

    expect(mocks.eq).toContainEqual(["consumer_id", USER_ID]);
    expect(targets.recent).toEqual([SHOP]);
  });

  it("degrades to no recent shops when there is no session to scope the read to", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });

    const targets = await loadScanTargets();

    expect(targets.recent).toEqual([]);
    expect(mocks.eq).toEqual([]);
  });
});
