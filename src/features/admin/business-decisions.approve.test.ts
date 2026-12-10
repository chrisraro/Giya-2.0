import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ env: {}, getServerEnv: () => ({}) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceRoleClient: () => null }));

import type { Database } from "@/lib/supabase/types";

import { activateBusiness, closeBusiness } from "./business-decisions";

// Migration 0085: approving is ONE audited RPC (admin_approve_business), and
// closing gets its first writer (admin_close_business). The migration is
// applied some time after this code deploys, so both paths are pinned here:
// what the app does once the RPC exists, and what it does while PostgREST
// still answers "no such function".

const BIZ = "aaaaaaaa-1111-4111-8111-111111111111";
const ADMIN = "eeeeeeee-5555-4555-8555-555555555555";
const INPUT = {
  businessId: BIZ,
  actorId: ADMIN,
  reason: "Mayor's permit checked against the city registry.",
  requestId: "req-1",
};

type RpcError = { code?: string; message: string } | null;

/** `answers` maps an RPC name to the error it returns (null = success). */
function world(answers: Record<string, RpcError>) {
  const calls: Array<{ name: string; args: unknown }> = [];
  const from = vi.fn(() => {
    throw new Error("no direct table write is expected on this path");
  });
  const supabase = {
    rpc: vi.fn(async (name: string, args: unknown) => {
      calls.push({ name, args });
      if (!(name in answers)) throw new Error(`unexpected rpc ${name}`);
      return { data: null, error: answers[name] ?? null };
    }),
    from,
  };
  return { deps: { supabase: supabase as unknown as SupabaseClient<Database> }, calls, from };
}

// PostgREST when the function is not in its schema cache, and Postgres when it
// is not in the catalog at all.
const MISSING: Array<[string, RpcError]> = [
  ["PGRST202", { code: "PGRST202", message: "Could not find the function public.x in the schema cache" }],
  ["42883", { code: "42883", message: "function public.x(uuid, uuid, text, text) does not exist" }],
];

describe("activateBusiness calls the one audited RPC first", () => {
  it("approves through admin_approve_business alone: no legacy RPC, no direct write", async () => {
    const w = world({ admin_approve_business: null });

    await expect(activateBusiness(INPUT, w.deps)).resolves.toEqual({ ok: true });

    expect(w.calls).toEqual([
      {
        name: "admin_approve_business",
        args: {
          p_business_id: BIZ,
          p_actor_id: ADMIN,
          p_reason: INPUT.reason,
          p_request_id: "req-1",
        },
      },
    ]);
    expect(w.from).not.toHaveBeenCalled();
  });

  it.each([
    ["APPROVAL_REASON_REQUIRED", "REASON_REQUIRED"],
    ["APPROVAL_FORBIDDEN", "FORBIDDEN"],
    ["BUSINESS_NOT_FOUND", "NOT_FOUND"],
    ["APPROVAL_INVALID_STATE", "INVALID_STATE"],
    ["APPROVAL_NO_EARNING_RULE", "NO_EARNING_RULE"],
    ["something nobody planned for", "WRITE_FAILED"],
  ])("translates %s to %s and does NOT fall back to the unaudited path", async (message, code) => {
    // Mutant: treating any refusal as "RPC missing" would send a suspended or
    // closed tenant down the legacy direct writes.
    const w = world({ admin_approve_business: { code: "P0001", message } });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    const outcome = await activateBusiness(INPUT, w.deps);
    spy.mockRestore();

    expect(outcome).toMatchObject({ ok: false, code });
    expect(w.calls.map((c) => c.name)).toEqual(["admin_approve_business"]);
    expect(w.from).not.toHaveBeenCalled();
  });

  it.each(MISSING)(
    "falls back to today's activate_business path when the RPC is missing (%s)",
    async (_label, missing) => {
      const w = world({ admin_approve_business: missing, activate_business: null });

      await expect(activateBusiness(INPUT, w.deps)).resolves.toEqual({ ok: true });

      expect(w.calls.map((c) => c.name)).toEqual(["admin_approve_business", "activate_business"]);
    },
  );

  it("refuses a blank reason before any RPC is called", async () => {
    const w = world({});
    const outcome = await activateBusiness({ ...INPUT, reason: "   " }, w.deps);
    expect(outcome).toMatchObject({ ok: false, code: "REASON_REQUIRED" });
    expect(w.calls).toHaveLength(0);
  });
});

describe("closeBusiness", () => {
  it("closes through admin_close_business with the trimmed reason and the request id", async () => {
    const w = world({ admin_close_business: null });

    const outcome = await closeBusiness({ ...INPUT, reason: "  Owner confirmed the shop shut in November.  " }, w.deps);

    expect(outcome).toEqual({ ok: true });
    expect(w.calls).toEqual([
      {
        name: "admin_close_business",
        args: {
          p_business_id: BIZ,
          p_actor_id: ADMIN,
          p_reason: "Owner confirmed the shop shut in November.",
          p_request_id: "req-1",
        },
      },
    ]);
    expect(w.from).not.toHaveBeenCalled();
  });

  it.each(MISSING)(
    "says closing is not available yet when the RPC is missing (%s), and writes nothing",
    async (_label, missing) => {
      const w = world({ admin_close_business: missing });

      const outcome = await closeBusiness(INPUT, w.deps);

      expect(outcome).toMatchObject({ ok: false, code: "NOT_AVAILABLE_YET" });
      if (outcome.ok) return;
      expect(outcome.message).toMatch(/not available yet/i);
      // There is no pre-0085 way to close a business, so nothing to fall back to.
      expect(w.from).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["CLOSURE_REASON_REQUIRED", "REASON_REQUIRED"],
    ["CLOSURE_FORBIDDEN", "FORBIDDEN"],
    ["BUSINESS_NOT_FOUND", "NOT_FOUND"],
    ["CLOSURE_INVALID_STATE", "INVALID_STATE"],
    ["something nobody planned for", "WRITE_FAILED"],
  ])("translates %s to %s", async (message, code) => {
    const w = world({ admin_close_business: { code: "P0001", message } });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    const outcome = await closeBusiness(INPUT, w.deps);
    spy.mockRestore();

    expect(outcome).toMatchObject({ ok: false, code });
  });

  it("refuses a blank reason before the RPC is called", async () => {
    const w = world({});
    const outcome = await closeBusiness({ ...INPUT, reason: "" }, w.deps);
    expect(outcome).toMatchObject({ ok: false, code: "REASON_REQUIRED" });
    expect(w.calls).toHaveLength(0);
  });

  it("is unavailable without the service-role client", async () => {
    await expect(closeBusiness(INPUT, null)).resolves.toMatchObject({
      ok: false,
      code: "DEPENDENCY_UNAVAILABLE",
    });
  });
});
