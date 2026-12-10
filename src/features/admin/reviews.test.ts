// @vitest-environment node
//
// Review moderation for platform admins. What is pinned here: nothing reaches
// the RPC without a reason and a live non-support admin; the RPC's stable
// strings become sentences; reported reviews are asked for first; and a
// database without 0090 answers "not available yet" instead of throwing.

import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ env: {}, getServerEnv: () => ({}) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceRoleClient: () => null }));

import type { Database } from "@/lib/supabase/types";

import { createFakeClient } from "./fake-supabase";
import type { FakeOp, FakeResult } from "./fake-supabase";
import { listReviewsForModeration, moderateReview, REVIEW_MODERATION_LIMIT } from "./reviews";

const ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const REVIEW = "11111111-1111-4111-8111-111111111111";
const REQUEST = "99999999-9999-4999-8999-999999999999";
const REASON = "Abusive language toward staff";

function world(
  options: {
    rpc?: () => FakeResult;
    admin?: { role: string } | null;
    tables?: (op: FakeOp) => FakeResult | undefined;
    emails?: Record<string, string>;
  } = {},
) {
  const admin = options.admin === undefined ? { role: "admin" } : options.admin;
  const fake = createFakeClient(
    (op) => {
      const answer = options.tables?.(op);
      if (answer !== undefined) return answer;
      if (op.table === "platform_admins") {
        return { data: admin === null ? [] : [{ ...admin, is_active: true }], error: null };
      }
      return { data: [], error: null };
    },
    { ...(options.rpc ? { rpc: options.rpc } : {}), ...(options.emails ? { emails: options.emails } : {}) },
  );
  return { fake, deps: { supabase: fake.client as SupabaseClient<Database> } };
}

const input = (over: Partial<Parameters<typeof moderateReview>[0]> = {}) => ({
  reviewId: REVIEW,
  action: "hide" as const,
  reason: REASON,
  actorId: ADMIN,
  requestId: REQUEST,
  ...over,
});

describe("moderateReview", () => {
  it("is unavailable, not a crash, without a service-role client", async () => {
    expect(await moderateReview(input())).toMatchObject({ ok: false, code: "DEPENDENCY_UNAVAILABLE" });
  });

  it("passes the session actor, the action and the trimmed reason to one RPC", async () => {
    const { fake, deps } = world({ rpc: () => ({ data: { status: "removed" }, error: null }) });

    expect(await moderateReview(input({ reason: `  ${REASON}  ` }), deps)).toEqual({ ok: true });
    expect(fake.rpcs).toEqual([
      {
        name: "admin_moderate_review",
        args: {
          p_review_id: REVIEW,
          p_actor_id: ADMIN,
          p_action: "hide",
          p_reason: REASON,
          p_request_id: REQUEST,
        },
      },
    ]);
    // The state change and the audit row are the RPC's; this layer writes nothing.
    expect(fake.ops.filter((op) => op.op !== "select")).toEqual([]);
  });

  it("refuses a blank or too-short reason before anything is read", async () => {
    const { fake, deps } = world();

    expect(await moderateReview(input({ reason: "   " }), deps)).toMatchObject({ code: "REASON_REQUIRED" });
    expect(await moderateReview(input({ reason: "spam" }), deps)).toMatchObject({ code: "REASON_REQUIRED" });
    expect(fake.ops).toEqual([]);
    expect(fake.rpcs).toEqual([]);
  });

  it("tells a support admin they are read-only, and never calls the RPC", async () => {
    const { fake, deps } = world({ admin: { role: "support" } });

    const outcome = await moderateReview(input(), deps);

    expect(outcome).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(outcome.ok ? "" : outcome.message).toMatch(/read-only/);
    expect(fake.rpcs).toEqual([]);
  });

  it("refuses an actor who is no longer an active admin", async () => {
    const { fake, deps } = world({ admin: null });

    expect(await moderateReview(input(), deps)).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(fake.rpcs).toEqual([]);
  });

  it.each([
    ["MODERATION_FORBIDDEN", "FORBIDDEN"],
    ["MODERATION_REASON_REQUIRED", "REASON_REQUIRED"],
    ["MODERATION_INVALID_STATE", "INVALID_STATE"],
    ["REVIEW_NOT_FOUND", "NOT_FOUND"],
    ["MODERATION_INPUT_INVALID", "INVALID_INPUT"],
  ])("turns %s into a sentence", async (raised, code) => {
    const { deps } = world({ rpc: () => ({ data: null, error: { message: raised, code: "P0001" } }) });

    const outcome = await moderateReview(input(), deps);

    expect(outcome).toMatchObject({ ok: false, code });
    expect(outcome.ok ? "" : outcome.message).not.toContain("MODERATION_");
  });

  it.each(["PGRST202", "42883"])("says not available yet when the function is missing (%s)", async (code) => {
    const { deps } = world({ rpc: () => ({ data: null, error: { message: "missing", code } }) });

    expect(await moderateReview(input(), deps)).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  });

  it("reports any other failure without leaking it", async () => {
    const { deps } = world({ rpc: () => ({ data: null, error: { message: "deadlock detected", code: "40P01" } }) });

    const outcome = await moderateReview(input(), deps);

    expect(outcome).toMatchObject({ ok: false, code: "WRITE_FAILED" });
    expect(outcome.ok ? "" : outcome.message).not.toContain("deadlock");
  });
});

describe("listReviewsForModeration", () => {
  const ROWS = [
    {
      id: "r-1",
      business_id: "b-1",
      consumer_id: "c-1",
      rating: 1,
      comment: "Scam",
      status: "published",
      flagged_reason: "Not a customer",
      flagged_at: "2026-12-05T00:00:00+00:00",
      removed_reason: null,
      removed_at: null,
      reply_text: null,
      created_at: "2026-12-01T00:00:00+00:00",
    },
    {
      id: "r-2",
      business_id: "b-1",
      consumer_id: "c-2",
      rating: 5,
      comment: null,
      status: "removed",
      flagged_reason: null,
      flagged_at: null,
      removed_reason: "Abusive",
      removed_at: "2026-12-06T00:00:00+00:00",
      reply_text: null,
      created_at: "2026-12-02T00:00:00+00:00",
    },
  ];

  function tables(op: FakeOp): FakeResult | undefined {
    if (op.table === "reviews") return { data: ROWS, error: null };
    if (op.table === "businesses") return { data: [{ id: "b-1", name: "Kape Bicolandia" }], error: null };
    if (op.table === "profiles") {
      return {
        data: [
          { id: "c-1", display_name: "Ana Santos", deleted_at: null },
          { id: "c-2", display_name: "Deleted user", deleted_at: "2026-12-07T00:00:00+00:00" },
        ],
        error: null,
      };
    }
    return undefined;
  }

  it("is null without a service-role client", async () => {
    expect(await listReviewsForModeration()).toBeNull();
  });

  it("asks for open reports first, then newest, live rows only, capped", async () => {
    const { fake, deps } = world({ tables });

    await listReviewsForModeration(deps);

    const read = fake.opsOn("reviews", "select")[0];
    expect(read).toBeDefined();
    if (!read) return;
    expect(read.filters.filter((f) => f.method === "order").map((f) => f.args)).toEqual([
      ["flagged_at", { ascending: false, nullsFirst: false }],
      ["created_at", { ascending: false }],
    ]);
    expect(fake.filterArgs(read, "is")).toEqual(["deleted_at", null]);
    expect(fake.filterArgs(read, "limit")).toEqual([REVIEW_MODERATION_LIMIT]);
  });

  it("joins the shop and the author by id, in two batched reads", async () => {
    const { fake, deps } = world({ tables, emails: { "c-1": "ana.s@example.com" } });

    const view = await listReviewsForModeration(deps);

    expect(view).toMatchObject({ available: true, reportedCount: 1 });
    expect(view?.items[0]).toMatchObject({
      id: "r-1",
      businessName: "Kape Bicolandia",
      authorName: "Ana Santos",
      reportReason: "Not a customer",
      status: "published",
    });
    expect(view?.items[1]).toMatchObject({ authorName: "Former member", removedReason: "Abusive" });
    expect(fake.opsOn("businesses", "select")).toHaveLength(1);
    expect(fake.opsOn("profiles", "select")).toHaveLength(1);
  });

  it("CRITICAL: never shows an email, or the local part of one, as the author's name", async () => {
    const rows = ["c-1", "c-2", "c-3", "c-4", "c-5"].map((consumer, index) => ({
      ...ROWS[0],
      id: `r-${index}`,
      consumer_id: consumer,
    }));
    const fake = createFakeClient(
      (op) => {
        if (op.table === "reviews") return { data: rows, error: null };
        if (op.table === "profiles") {
          return {
            data: [
              // What 0003 stores when a signup carries no name.
              { id: "c-1", display_name: "Juan.Cruz", deleted_at: null },
              { id: "c-2", display_name: "maria@example.com", deleted_at: null },
              { id: "c-3", display_name: "  ", deleted_at: null },
              { id: "c-4", display_name: "Ana Santos", deleted_at: null },
              // Address could not be read, so "is it the local part" is unknown.
              { id: "c-5", display_name: "pedro", deleted_at: null },
            ],
            error: null,
          };
        }
        return { data: [], error: null };
      },
      {
        emails: {
          "c-1": "juan.cruz@gmail.com",
          "c-2": "maria@example.com",
          "c-3": "blank@example.com",
          "c-4": "ana.s@example.com",
        },
      },
    );
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const view = await listReviewsForModeration({ supabase: fake.client as SupabaseClient<Database> });

    expect(view?.items.map((item) => item.authorName)).toEqual([
      "Giya member",
      "Giya member",
      "Giya member",
      "Ana Santos",
      "Giya member",
    ]);
    logged.mockRestore();
  });

  it.each(["42P01", "PGRST205"])("is an empty, unavailable view while the table is missing (%s)", async (code) => {
    const { deps } = world({
      tables: (op) => (op.table === "reviews" ? { data: null, error: { message: "missing", code } } : undefined),
    });

    expect(await listReviewsForModeration(deps)).toEqual({ available: false, items: [], reportedCount: 0 });
  });

  it("throws on a real read failure", async () => {
    const { deps } = world({
      tables: (op) =>
        op.table === "reviews" ? { data: null, error: { message: "timeout", code: "57014" } } : undefined,
    });

    await expect(listReviewsForModeration(deps)).rejects.toThrow(/reviews read failed/);
  });
});
