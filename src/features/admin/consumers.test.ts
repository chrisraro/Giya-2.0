// @vitest-environment node
//
// The `/admin/consumers` reader. What is pinned here: the search is server-side
// and bounded (2-character floor, 50 rows, newest first), a typed `%` cannot
// widen it, and an email is matched EXACTLY through the 0063 RPC because
// `profiles` has no email column to search.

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
      items: [
        {
          profileId: ANA,
          displayName: "Ana Reyes",
          email: "ana@example.com",
          cityName: "Naga City",
          joinedAt: "2026-07-02T00:00:00.000Z",
          isSuspended: true,
          suspendedReason: "ring of duplicate receipts",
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

  it("matches an email exactly through find_auth_user_by_email and puts that account first", async () => {
    let profileReads = 0;
    const { fake, deps } = world(
      {
        profiles: () => {
          profileReads += 1;
          // First read: the name search finds nobody called "ben@example.com".
          // Second read: the account the RPC resolved.
          return { data: profileReads === 1 ? [] : [PROFILES[1]], error: null };
        },
      },
      { rpc: () => ({ data: [{ id: BEN, email: "ben@example.com" }], error: null }) },
    );

    const result = await searchConsumers("Ben@Example.com", deps);

    expect(fake.rpcs).toEqual([
      { name: "find_auth_user_by_email", args: { p_email: "ben@example.com" } },
    ]);
    expect(result?.items.map((item) => [item.profileId, item.email])).toEqual([
      [BEN, "ben@example.com"],
    ]);
  });

  it("does not call the email RPC for a query that is not an email", async () => {
    const { fake, deps } = world();

    await searchConsumers("ana", deps);

    expect(fake.rpcs).toEqual([]);
  });

  it("returns null, not an empty list, when the profile read fails", async () => {
    const { deps } = world({ profiles: () => ({ data: null, error: { message: "boom" } }) });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await searchConsumers(undefined, deps)).toBeNull();

    spy.mockRestore();
  });
});
