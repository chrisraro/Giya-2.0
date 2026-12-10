// @vitest-environment node
//
// The `/admin/consumers` reader. What is pinned here: the search is server-side
// and bounded (2-character floor, 50 rows, newest first), a typed `%` cannot
// widen it, an email is matched on any part through 0086's RPC, and a database
// without 0086 falls back to the EXACT match of 0063 instead of failing. Each
// row also carries the businesses the consumer holds points at, for the
// adjustment control.

import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ env: {}, getServerEnv: () => ({}) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceRoleClient: () => null }));

import type { Database } from "@/lib/supabase/types";

import { searchConsumers } from "./consumers";
import { createFakeClient } from "./fake-supabase";
import type { FakeClientOptions, FakeOp, FakeResult } from "./fake-supabase";

const ANA = "11111111-1111-4111-8111-111111111111";
const BEN = "22222222-2222-4222-8222-222222222222";
const NAGA = "33333333-3333-4333-8333-333333333333";
const CAFE = "44444444-4444-4444-8444-444444444444";
const DINER = "55555555-5555-4555-8555-555555555555";

const MISSING_RPC = {
  data: null,
  error: { code: "PGRST202", message: "Could not find the function in the schema cache" },
};

const PROFILES = [
  {
    id: ANA,
    display_name: "Ana Reyes",
    is_suspended: true,
    suspended_reason: "ring of duplicate receipts",
    created_at: "2026-07-02T00:00:00.000Z",
  },
  {
    id: BEN,
    display_name: "Ben Cruz",
    is_suspended: false,
    suspended_reason: null,
    created_at: "2026-07-01T00:00:00.000Z",
  },
];

function world(
  overrides: Partial<Record<string, (op: FakeOp) => FakeResult>> = {},
  options: FakeClientOptions = {},
) {
  const fake = createFakeClient(
    (op) => {
      const override = overrides[op.table];
      if (override !== undefined) return override(op);
      if (op.table === "profiles") return { data: PROFILES, error: null };
      if (op.table === "consumers") {
        return { data: [{ id: ANA, city_id: NAGA }, { id: BEN, city_id: null }], error: null };
      }
      if (op.table === "ref_cities") return { data: [{ id: NAGA, name: "Naga City" }], error: null };
      return { data: [], error: null };
    },
    { emails: { [ANA]: "ana@example.com" }, ...options },
  );
  return { fake, deps: { supabase: fake.client as SupabaseClient<Database> } };
}

describe("searchConsumers", () => {
  it("returns null when there is no service-role client", async () => {
    expect(await searchConsumers("ana")).toBeNull();
  });

  it("lists the newest 50 consumers when nothing is typed", async () => {
    const { fake, deps } = world();

    const result = await searchConsumers(undefined, deps);

    const [read] = fake.opsOn("profiles", "select");
    expect(read).toBeDefined();
    expect(fake.filterArgs(read as FakeOp, "limit")).toEqual([50]);
    expect(fake.filterArgs(read as FakeOp, "order")).toEqual(["created_at", { ascending: false }]);
    expect(fake.filterArgs(read as FakeOp, "ilike")).toBeUndefined();
    expect(result).toEqual({
      query: null,
      tooShort: false,
      partialEmail: false,
      items: [
        {
          profileId: ANA,
          displayName: "Ana Reyes",
          email: "ana@example.com",
          cityName: "Naga City",
          joinedAt: "2026-07-02T00:00:00.000Z",
          isSuspended: true,
          suspendedReason: "ring of duplicate receipts",
          pointsBusinesses: [],
        },
        {
          profileId: BEN,
          displayName: "Ben Cruz",
          // The address could not be read: null, never an invented value.
          email: null,
          cityName: null,
          joinedAt: "2026-07-01T00:00:00.000Z",
          isSuspended: false,
          suspendedReason: null,
          pointsBusinesses: [],
        },
      ],
    });
  });

  it("searches display names server-side once two characters are typed", async () => {
    const { fake, deps } = world();

    const result = await searchConsumers("  an ", deps);

    const [read] = fake.opsOn("profiles", "select");
    expect(fake.filterArgs(read as FakeOp, "ilike")).toEqual(["display_name", "%an%"]);
    expect(fake.filterArgs(read as FakeOp, "limit")).toEqual([50]);
    expect(result?.query).toBe("an");
  });

  it("does not search on a single character, and says so", async () => {
    const { fake, deps } = world();

    const result = await searchConsumers("a", deps);

    const [read] = fake.opsOn("profiles", "select");
    expect(fake.filterArgs(read as FakeOp, "ilike")).toBeUndefined();
    expect(result).toMatchObject({ query: null, tooShort: true });
  });

  it("escapes LIKE wildcards so a typed % matches a literal percent sign", async () => {
    const { fake, deps } = world();

    await searchConsumers("50%_off", deps);

    const [read] = fake.opsOn("profiles", "select");
    expect(fake.filterArgs(read as FakeOp, "ilike")).toEqual(["display_name", "%50\\%\\_off%"]);
  });

  it("leaves soft-deleted profiles out", async () => {
    const { fake, deps } = world();

    await searchConsumers(undefined, deps);

    const [read] = fake.opsOn("profiles", "select");
    expect(fake.filterArgs(read as FakeOp, "is")).toEqual(["deleted_at", null]);
  });

  it("matches an email on any part through admin_search_consumers_by_email", async () => {
    const { fake, deps } = world(
      {
        // The name search finds nobody called "example.co"; the second read is
        // the accounts the RPC resolved, fetched by id.
        profiles: (op) => ({
          data: fake.filterArgs(op, "in") === undefined ? [] : PROFILES,
          error: null,
        }),
      },
      {
        rpc: () => ({
          data: [
            { id: ANA, email: "ana@example.com" },
            { id: BEN, email: "ben@example.com" },
          ],
          error: null,
        }),
      },
    );

    const result = await searchConsumers(" Example.co ", deps);

    expect(fake.rpcs).toEqual([
      { name: "admin_search_consumers_by_email", args: { p_query: "Example.co", p_limit: 50 } },
    ]);
    const [, byId] = fake.opsOn("profiles", "select");
    expect(fake.filterArgs(byId as FakeOp, "in")).toEqual(["id", [ANA, BEN]]);
    expect(fake.filterArgs(byId as FakeOp, "is")).toEqual(["deleted_at", null]);
    expect(result?.partialEmail).toBe(true);
    // Newest first, and the address comes from the RPC: no second lookup.
    expect(result?.items.map((item) => [item.profileId, item.email])).toEqual([
      [ANA, "ana@example.com"],
      [BEN, "ben@example.com"],
    ]);
  });

  it("lists an account once when both its name and its email match", async () => {
    const { deps } = world(
      {},
      { rpc: () => ({ data: [{ id: ANA, email: "ana@example.com" }], error: null }) },
    );

    const result = await searchConsumers("ana", deps);

    expect(result?.items.map((item) => item.profileId)).toEqual([ANA, BEN]);
  });

  it("does not search emails under three characters", async () => {
    const { fake, deps } = world();

    const result = await searchConsumers("an", deps);

    expect(fake.rpcs).toEqual([]);
    expect(result?.partialEmail).toBe(false);
  });

  it("falls back to the exact match of 0063 when migration 0086 is not applied", async () => {
    let profileReads = 0;
    const { fake, deps } = world(
      {
        profiles: () => {
          profileReads += 1;
          // First read: the name search. Second: the account 0063 resolved.
          return { data: profileReads === 1 ? [] : [PROFILES[1]], error: null };
        },
      },
      {
        rpc: (name) =>
          name === "admin_search_consumers_by_email"
            ? MISSING_RPC
            : { data: [{ id: BEN, email: "ben@example.com" }], error: null },
      },
    );

    const result = await searchConsumers("Ben@Example.com", deps);

    expect(fake.rpcs.map((call) => call.name)).toEqual([
      "admin_search_consumers_by_email",
      "find_auth_user_by_email",
    ]);
    expect(fake.rpcs[1]?.args).toEqual({ p_email: "ben@example.com" });
    expect(result?.partialEmail).toBe(false);
    expect(result?.items.map((item) => [item.profileId, item.email])).toEqual([
      [BEN, "ben@example.com"],
    ]);
  });

  it("keeps the name search standing when 0086 is missing and the query is not an email", async () => {
    const { fake, deps } = world({}, { rpc: () => MISSING_RPC });

    const result = await searchConsumers("ana", deps);

    // Half an address cannot be matched exactly, so 0063 is not asked.
    expect(fake.rpcs.map((call) => call.name)).toEqual(["admin_search_consumers_by_email"]);
    expect(result?.partialEmail).toBe(false);
    expect(result?.items.map((item) => item.profileId)).toEqual([ANA, BEN]);
  });

  it("lists the businesses each consumer holds points at, with the balance", async () => {
    const { fake, deps } = world({
      business_customers: () => ({
        data: [
          { consumer_id: ANA, business_id: DINER, points_balance: 40 },
          { consumer_id: ANA, business_id: CAFE, points_balance: 350 },
        ],
        error: null,
      }),
      businesses: () => ({
        data: [
          { id: CAFE, name: "Cafe Uno" },
          { id: DINER, name: "Diner Dos" },
        ],
        error: null,
      }),
    });

    const result = await searchConsumers(undefined, deps);

    const [read] = fake.opsOn("business_customers", "select");
    expect(fake.filterArgs(read as FakeOp, "in")).toEqual(["consumer_id", [ANA, BEN]]);
    expect(result?.items[0]?.pointsBusinesses).toEqual([
      { businessId: CAFE, businessName: "Cafe Uno", pointsBalance: 350 },
      { businessId: DINER, businessName: "Diner Dos", pointsBalance: 40 },
    ]);
    expect(result?.items[1]?.pointsBusinesses).toEqual([]);
  });

  it("marks balances unread, not empty, when they could not be loaded", async () => {
    const { deps } = world({
      business_customers: () => ({ data: null, error: { message: "boom" } }),
    });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await searchConsumers(undefined, deps);

    expect(result?.items.map((item) => item.pointsBusinesses)).toEqual([null, null]);
    spy.mockRestore();
  });

  it("returns null, not an empty list, when the profile read fails", async () => {
    const { deps } = world({ profiles: () => ({ data: null, error: { message: "boom" } }) });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await searchConsumers(undefined, deps)).toBeNull();

    spy.mockRestore();
  });
});
