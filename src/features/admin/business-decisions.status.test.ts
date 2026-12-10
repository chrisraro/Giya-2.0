import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ env: {}, getServerEnv: () => ({}) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceRoleClient: () => null }));

import type { Database } from "@/lib/supabase/types";

import { activateBusiness } from "./business-decisions";

// THE LEGACY PATH. Since 0085 activateBusiness calls admin_approve_business
// first and only reaches the code under test here when that RPC is missing
// (migration not applied yet), which is what the fake answers below.
//
// The fast-track writes in activateBusiness are compare-and-set on
// businesses.status (businesses/activation/status.ts is the table). A tenant
// that is NOT in the expected from-state must be left alone and reported as
// INVALID_STATE, never dragged through pending_verification -> active.

const BIZ = "aaaaaaaa-1111-4111-8111-111111111111";
const ADMIN = "eeeeeeee-5555-4555-8555-555555555555";
const INPUT = {
  businessId: BIZ,
  actorId: ADMIN,
  reason: "Mayor's permit checked against the city registry.",
  requestId: "req-1",
};

interface UpdateCall {
  patch: Record<string, unknown>;
  filters: Array<[string, unknown]>;
}

/** `rows` is the live businesses.status; the fake honours `.eq("status", x)`. */
function world(opts: {
  status: string;
  rpc: Array<{ message: string } | null>;
  /** Make the first status update fail with a DB error. */
  updateError?: boolean;
}) {
  let status = opts.status;
  const updates: UpdateCall[] = [];
  const inserts: unknown[] = [];
  let rpcIndex = 0;
  let legacyCalls = 0;

  const supabase = {
    rpc: vi.fn(async (name?: string) => {
      // 0085 is not applied in this world, so the legacy path runs. This call
      // does not consume a scripted answer.
      if (name === "admin_approve_business") {
        return { data: null, error: { code: "PGRST202", message: "Could not find the function" } };
      }
      legacyCalls += 1;
      const error = opts.rpc[Math.min(rpcIndex, opts.rpc.length - 1)] ?? null;
      rpcIndex += 1;
      return { data: null, error };
    }),
    from: (table: string) => {
      if (table === "points_rules") {
        return { insert: async (row: unknown) => (inserts.push(row), { error: null }) };
      }
      return {
        update: (patch: Record<string, unknown>) => {
          const call: UpdateCall = { patch, filters: [] };
          updates.push(call);
          const chain = {
            eq(column: string, value: unknown) {
              call.filters.push([column, value]);
              return chain;
            },
            select: () => chain,
            maybeSingle: async () => {
              if (opts.updateError) return { data: null, error: { message: "db down" } };
              const matches = call.filters.every(([c, v]) => c !== "status" || v === status);
              if (matches && typeof call.patch.status === "string") status = call.patch.status;
              return { data: matches ? { id: BIZ } : null, error: null };
            },
          };
          return chain;
        },
      };
    },
  };
  return {
    deps: { supabase: supabase as unknown as SupabaseClient<Database> },
    updates,
    inserts,
    rpc: supabase.rpc,
    /** Calls to activate_business only; the missing-RPC probe is not counted. */
    legacyCalls: () => legacyCalls,
    status: () => status,
    setStatus: (next: string) => {
      status = next;
    },
  };
}

const INVALID = { message: "ACTIVATION_INVALID_STATE" };

describe("activateBusiness fast-track is compare-and-set", () => {
  it("happy path: a draft is submitted (guarded on draft) then activated by the RPC", async () => {
    const w = world({ status: "draft", rpc: [INVALID, null] });
    const outcome = await activateBusiness(INPUT, w.deps);

    expect(outcome).toEqual({ ok: true });
    expect(w.updates).toHaveLength(1);
    expect(w.updates[0]?.patch).toEqual({ status: "pending_verification" });
    expect(w.updates[0]?.filters).toContainEqual(["status", "draft"]);
    expect(w.status()).toBe("pending_verification");
  });

  it.each(["active", "suspended", "closed"])(
    "stale state: a %s tenant is NOT moved to pending_verification and INVALID_STATE is returned",
    async (status) => {
      const w = world({ status, rpc: [INVALID, null] });
      const outcome = await activateBusiness(INPUT, w.deps);

      expect(outcome.ok).toBe(false);
      if (outcome.ok) return;
      expect(outcome.code).toBe("INVALID_STATE");
      expect(w.status()).toBe(status);
      // No second activation attempt after the lost compare-and-set.
      expect(w.legacyCalls()).toBe(1);
    },
  );

  it("a DB error on the submit step is not mistaken for a lost race: the retry decides", async () => {
    const w = world({ status: "draft", rpc: [INVALID, INVALID], updateError: true });
    const outcome = await activateBusiness(INPUT, w.deps);

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("INVALID_STATE");
    expect(w.legacyCalls()).toBe(2);
  });

  it("direct activation fallback is guarded on pending_verification", async () => {
    // Retry RPC still refuses; the direct write must only land on a pending row.
    const w = world({ status: "draft", rpc: [INVALID, INVALID] });
    const outcome = await activateBusiness(INPUT, w.deps);

    expect(outcome).toEqual({ ok: true });
    const direct = w.updates[1];
    expect(direct?.patch.status).toBe("active");
    expect(direct?.filters).toContainEqual(["status", "pending_verification"]);
    expect(w.status()).toBe("active");
  });

  it("direct activation fallback loses cleanly when the tenant moved on (zero rows)", async () => {
    const w = world({ status: "draft", rpc: [INVALID, INVALID] });
    // Another admin suspends the tenant between the submit step and the fallback.
    const realRpc = w.rpc.getMockImplementation()!;
    let n = 0;
    w.rpc.mockImplementation(async (name?: string) => {
      if (name === "activate_business") {
        n += 1;
        if (n === 2) w.setStatus("suspended");
      }
      return realRpc(name);
    });

    const outcome = await activateBusiness(INPUT, w.deps);

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("INVALID_STATE");
    expect(w.status()).toBe("suspended");
  });

  it("no-earning-rule fallback: direct activation is guarded on pending_verification", async () => {
    const w = world({
      status: "pending_verification",
      rpc: [{ message: "ACTIVATION_NO_EARNING_RULE" }, { message: "boom" }],
    });
    const outcome = await activateBusiness(INPUT, w.deps);

    expect(outcome).toEqual({ ok: true });
    expect(w.inserts).toHaveLength(1);
    expect(w.updates[0]?.patch.status).toBe("active");
    expect(w.updates[0]?.filters).toContainEqual(["status", "pending_verification"]);
  });

  it("no-earning-rule fallback leaves a suspended tenant alone (zero rows -> INVALID_STATE)", async () => {
    const w = world({
      status: "suspended",
      rpc: [{ message: "ACTIVATION_NO_EARNING_RULE" }, { message: "boom" }],
    });
    const outcome = await activateBusiness(INPUT, w.deps);

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("INVALID_STATE");
    expect(w.status()).toBe("suspended");
  });
});
