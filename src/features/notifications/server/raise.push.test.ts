import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ env: {}, getServerEnv: () => ({}) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceRoleClient: () => null }));

const queue = vi.hoisted(() => ({ enqueue: vi.fn() }));
vi.mock("@/lib/queue/publish", () => ({ enqueue: queue.enqueue }));

import type { Database } from "@/lib/supabase/types";

import { raiseNotification } from "./raise";

// THE PUSH CHANNEL OF THE FAN-OUT (doc 30 section 5.2, doc 41 section 5).
//
// Push is the one channel that can be absent for three unrelated reasons - no
// VAPID keys, migration 0092 not applied, or simply a user who never turned it
// on - and in every one of them the inbox row must land exactly as before and
// nothing may throw. So most of this file is about what does NOT happen.

const USER_ID = "01980000-0000-7000-8000-0000000000c1";

type Subscriptions = "one" | "none" | "table-missing" | "throws";

function createFake(subscriptions: Subscriptions, pushInsert: "ok" | "fails" = "ok") {
  const inserts: Record<string, unknown>[] = [];
  const reads: string[] = [];
  const client = {
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          limit: () => {
            reads.push(table);
            if (subscriptions === "throws") return Promise.reject(new Error("socket hang up"));
            if (subscriptions === "table-missing") {
              return Promise.resolve({ data: null, error: { code: "42P01", message: "relation does not exist" } });
            }
            return Promise.resolve({ data: subscriptions === "one" ? [{ id: "sub-1" }] : [], error: null });
          },
        }),
      }),
      insert: (payload: Record<string, unknown>) => {
        inserts.push({ table, ...payload });
        const failed = pushInsert === "fails" && payload.channel === "push";
        const answer = failed
          ? { data: null, error: { message: "nope", code: "23514" } }
          : { data: { id: `row-${String(payload.channel)}` }, error: null };
        return {
          select: () => ({ single: () => Promise.resolve(answer) }),
          then: (resolve: (value: { error: unknown }) => unknown) =>
            Promise.resolve({ error: answer.error }).then(resolve),
        };
      },
    }),
  };
  return { supabase: client as unknown as SupabaseClient<Database>, inserts, reads };
}

function raise(fake: ReturnType<typeof createFake>, overrides: Record<string, unknown> = {}, pushConfigured = true) {
  return raiseNotification({
    userId: USER_ID,
    kind: "points_awarded",
    title: "Points added",
    body: "120 points are now in your Kape Diaria wallet.",
    data: { route: "/scan/r1" },
    deps: { supabase: fake.supabase, pushConfigured: () => pushConfigured },
    ...overrides,
  });
}

const channels = (fake: ReturnType<typeof createFake>) => fake.inserts.map((row) => row.channel);

beforeEach(() => {
  queue.enqueue.mockResolvedValue({ status: "enqueued", jobId: "job-1", published: true, messageId: "m" });
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("raiseNotification: the push channel", () => {
  it("CRITICAL: a push kind for a subscribed user raises a pending push row and enqueues notify.push", async () => {
    const fake = createFake("one");

    expect(await raise(fake)).toBe(true);

    expect(channels(fake)).toEqual(["in_app", "push"]);
    expect(fake.inserts[1]).toMatchObject({
      table: "notifications",
      user_id: USER_ID,
      kind: "points_awarded",
      title: "Points added",
      body: "120 points are now in your Kape Diaria wallet.",
      channel: "push",
      status: "pending",
    });
    expect(queue.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        queue: "notify.push",
        payload: { notification_ids: ["row-push"] },
        dedupeKey: "row-push",
      }),
    );
  });

  it("CRITICAL: without VAPID keys nothing about push is read or written, and the inbox row lands", async () => {
    const fake = createFake("one");

    expect(await raise(fake, {}, false)).toBe(true);

    expect(channels(fake)).toEqual(["in_app"]);
    expect(fake.reads).toEqual([]);
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it("CRITICAL: before migration 0092 (no table) the inbox row lands and nothing throws", async () => {
    const fake = createFake("table-missing");

    expect(await raise(fake)).toBe(true);

    expect(channels(fake)).toEqual(["in_app"]);
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it("a user with no subscription gets no push row: nothing would ever send it", async () => {
    const fake = createFake("none");

    expect(await raise(fake)).toBe(true);

    expect(channels(fake)).toEqual(["in_app"]);
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it("CRITICAL: a subscription read that throws still reports the inbox row as raised", async () => {
    const fake = createFake("throws");

    expect(await raise(fake)).toBe(true);
    expect(channels(fake)).toEqual(["in_app"]);
  });

  it("a push row that cannot be written is not enqueued, and the inbox row still counts", async () => {
    const fake = createFake("one", "fails");

    expect(await raise(fake)).toBe(true);
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it("a failed enqueue does not fail the raise: the row stays pending for a reconciler", async () => {
    queue.enqueue.mockResolvedValue({ status: "failed", reason: "no service-role client" });
    const fake = createFake("one");

    expect(await raise(fake)).toBe(true);
  });

  it.each(["receipt_in_review", "reward_claimed", "reward_expiring", "campaign_budget_exhausted"] as const)(
    "CRITICAL: %s is not a push kind, so no subscription is even looked up",
    async (kind) => {
      const fake = createFake("one");

      await raise(fake, { kind });

      expect(channels(fake)).not.toContain("push");
      expect(fake.reads).not.toContain("push_subscriptions");
    },
  );

  it("receipt_rejected goes to push as well as email", async () => {
    const fake = createFake("one");

    await raise(fake, { kind: "receipt_rejected" });

    expect([...channels(fake)].sort()).toEqual(["email", "in_app", "push"]);
  });
});
