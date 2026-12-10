// @vitest-environment node
//
// The admin points adjustment service. What is pinned here: nothing reaches the
// RPC without a reason, a sane amount and a live non-support admin; the RPC's
// stable error strings become sentences; and a database that does not have
// 0086 yet answers "not available yet" instead of throwing.

import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ env: {}, getServerEnv: () => ({}) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceRoleClient: () => null }));

import type { Database } from "@/lib/supabase/types";

import { createFakeClient } from "./fake-supabase";
import type { FakeResult } from "./fake-supabase";
import { adjustPoints, POINTS_ADJUST_MAX } from "./points-adjust";

const ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CONSUMER = "11111111-1111-4111-8111-111111111111";
const BUSINESS = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const REQUEST = "99999999-9999-4999-8999-999999999999";
const REASON = "Receipt 1042 was approved but never awarded";

const APPLIED = {
  transaction_id: "tttttttt-tttt-4ttt-8ttt-tttttttttttt",
  delta: 150,
  balance_before: 200,
  balance_after: 350,
  replayed: false,
};

function world(rpc: () => FakeResult, admin: { role: string } | null = { role: "admin" }) {
  const fake = createFakeClient(
    (op) =>
      op.table === "platform_admins"
        ? { data: admin === null ? [] : [{ ...admin, is_active: true }], error: null }
        : { data: [], error: null },
    { rpc },
  );
  return { fake, deps: { supabase: fake.client as SupabaseClient<Database> } };
}

const input = (over: Partial<Parameters<typeof adjustPoints>[0]> = {}) => ({
  consumerId: CONSUMER,
  businessId: BUSINESS,
  delta: 150,
  reason: REASON,
  actorId: ADMIN,
  requestId: REQUEST,
  ...over,
});

describe("adjustPoints", () => {
  it("is unavailable, not a crash, without a service-role client", async () => {
    expect(await adjustPoints(input())).toMatchObject({ ok: false, code: "DEPENDENCY_UNAVAILABLE" });
  });

  it("passes the session actor and the idempotency key to the RPC and reads its result", async () => {
    const { fake, deps } = world(() => ({ data: APPLIED, error: null }));

    const outcome = await adjustPoints(input({ reason: `  ${REASON}  ` }), deps);

    expect(fake.rpcs).toEqual([
      {
        name: "admin_adjust_points",
        args: {
          p_consumer_id: CONSUMER,
          p_business_id: BUSINESS,
          p_delta: 150,
          p_reason: REASON,
          p_actor_id: ADMIN,
          p_request_id: REQUEST,
        },
      },
    ]);
    expect(outcome).toEqual({
      ok: true,
      detail: {
        transactionId: APPLIED.transaction_id,
        delta: 150,
        balanceBefore: 200,
        balanceAfter: 350,
        replayed: false,
      },
    });
  });

  it("refuses a blank or thin reason before any database call", async () => {
    const { fake, deps } = world(() => ({ data: APPLIED, error: null }));

    expect(await adjustPoints(input({ reason: "   " }), deps)).toMatchObject({ code: "REASON_REQUIRED" });
    expect(await adjustPoints(input({ reason: "oops" }), deps)).toMatchObject({ code: "REASON_REQUIRED" });
    expect(fake.ops).toEqual([]);
    expect(fake.rpcs).toEqual([]);
  });

  it.each([0, 1.5, Number.NaN, POINTS_ADJUST_MAX + 1, -POINTS_ADJUST_MAX - 1])(
    "refuses the amount %s without calling the RPC",
    async (delta) => {
      const { fake, deps } = world(() => ({ data: APPLIED, error: null }));

      expect(await adjustPoints(input({ delta }), deps)).toMatchObject({ ok: false, code: "INVALID_INPUT" });
      expect(fake.rpcs).toEqual([]);
    },
  );

  it("accepts the bound itself, in both directions", async () => {
    const { fake, deps } = world(() => ({ data: APPLIED, error: null }));

    await adjustPoints(input({ delta: POINTS_ADJUST_MAX }), deps);
    await adjustPoints(input({ delta: -POINTS_ADJUST_MAX }), deps);

    expect(fake.rpcs.map((call) => call.args.p_delta)).toEqual([POINTS_ADJUST_MAX, -POINTS_ADJUST_MAX]);
  });

  it("refuses a support admin by table truth, whatever the caller believed", async () => {
    const { fake, deps } = world(() => ({ data: APPLIED, error: null }), { role: "support" });

    expect(await adjustPoints(input(), deps)).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(fake.rpcs).toEqual([]);
  });

  it("refuses an actor with no active platform_admins row", async () => {
    const { fake, deps } = world(() => ({ data: APPLIED, error: null }), null);

    expect(await adjustPoints(input(), deps)).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(fake.rpcs).toEqual([]);
  });

  it.each([
    ["PGRST202", "Could not find the function public.admin_adjust_points in the schema cache"],
    ["42883", "function public.admin_adjust_points(uuid, uuid, integer, text, uuid, text) does not exist"],
  ])("says not available yet when migration 0086 is not applied (%s)", async (code, message) => {
    const { deps } = world(() => ({ data: null, error: { code, message } }));

    const outcome = await adjustPoints(input(), deps);

    expect(outcome).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
    expect(outcome.ok ? "" : outcome.message).toMatch(/not available yet/i);
  });

  it.each([
    ["ADJUST_REASON_REQUIRED", "REASON_REQUIRED"],
    ["ADJUST_FORBIDDEN", "FORBIDDEN"],
    ["ADJUST_DELTA_INVALID", "INVALID_INPUT"],
    ["ADJUST_INPUT_INVALID", "INVALID_INPUT"],
    ["ADJUST_CUSTOMER_NOT_FOUND", "NOT_FOUND"],
    ["ADJUST_INSUFFICIENT_BALANCE", "INSUFFICIENT_BALANCE"],
    ["ADJUST_REQUEST_MISMATCH", "REQUEST_MISMATCH"],
  ])("maps the RPC's %s to %s", async (raised, code) => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { deps } = world(() => ({ data: null, error: { code: "P0001", message: raised } }));

    expect(await adjustPoints(input(), deps)).toMatchObject({ ok: false, code });

    spy.mockRestore();
  });

  it("reports an unknown database failure as nothing changed", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { deps } = world(() => ({ data: null, error: { code: "XX000", message: "boom" } }));

    const outcome = await adjustPoints(input(), deps);

    expect(outcome).toMatchObject({ ok: false, code: "WRITE_FAILED" });
    expect(outcome.ok ? "" : outcome.message).toMatch(/nothing was changed/i);
    spy.mockRestore();
  });

  it("does not invite a retry when the RPC committed but answered in an unknown shape", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { deps } = world(() => ({ data: { balance_after: "350" }, error: null }));

    const outcome = await adjustPoints(input(), deps);

    expect(outcome).toMatchObject({ ok: false, code: "WRITE_FAILED" });
    expect(outcome.ok ? "" : outcome.message).toMatch(/went through/i);
    spy.mockRestore();
  });

  it("carries the replayed flag so a repeat is not announced as a second adjustment", async () => {
    const { deps } = world(() => ({ data: { ...APPLIED, replayed: true }, error: null }));

    expect(await adjustPoints(input(), deps)).toMatchObject({ ok: true, detail: { replayed: true } });
  });
});
