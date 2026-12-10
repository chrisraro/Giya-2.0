// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ env: {}, getServerEnv: () => ({}) }));

import type { PushMessage, PushSendResult, PushTarget } from "@/lib/push/send";
import type { Database } from "@/lib/supabase/types";

import { runNotifyPush } from "./push";

// THE notify.push WORKER (doc 39; doc 41 section 5 as amended).
//
// What this file pins, in order of how badly each would hurt if wrong:
//
//   1. A device is never notified twice for one notification, however many
//      times the job is delivered (the push_deliveries ledger).
//   2. A subscription the push service reports gone is deleted.
//   3. The user's preference and suspension are re-checked at SEND time.
//   4. The payload is the in-app row's own title and body, and a same-origin
//      route - never anything more.

const JOB_ID = "0198f0a1-0000-7000-8000-000000000001";
const N1 = "0198f0a1-0000-7000-8000-0000000000a1";
const USER = "0198f0a1-0000-7000-8000-0000000000c1";

interface Row {
  id: string;
  user_id: string;
  business_id: string | null;
  kind: string;
  channel: string;
  status: string;
  title: string;
  body: string;
  data: unknown;
  error?: string | null;
}

interface Sub {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

interface World {
  notifications: Row[];
  subscriptions: Sub[];
  deliveries: { notification_id: string; subscription_id: string }[];
  profile: { is_suspended: boolean; consumers: { push_enabled: boolean } | null } | null;
  fail: Partial<Record<"notifications" | "profiles" | "push_subscriptions" | "push_deliveries", boolean>>;
}

function world(overrides: Partial<World> = {}): World {
  return {
    notifications: [
      {
        id: N1,
        user_id: USER,
        business_id: null,
        kind: "points_awarded",
        channel: "push",
        status: "pending",
        title: "Points added",
        body: "120 points are now in your Kape Diaria wallet.",
        data: { route: "/scan/r1", params: { points: 120 } },
      },
    ],
    subscriptions: [
      { id: "s1", user_id: USER, endpoint: "https://push.test/one", p256dh: "k1", auth: "a1" },
    ],
    deliveries: [],
    profile: { is_suspended: false, consumers: { push_enabled: true } },
    fail: {},
    ...overrides,
  };
}

/** A small in-memory PostgREST: just the chains the worker uses. */
function fakeSupabase(w: World): SupabaseClient<Database> {
  const failure = { data: null, error: { code: "XX000", message: "boom" } };

  function table(name: string) {
    const filters: [string, string, unknown][] = [];
    let op: "select" | "update" | "delete" | "insert" = "select";
    let patch: Record<string, unknown> = {};
    let inserted: Record<string, unknown> = {};

    function rows(): Record<string, unknown>[] {
      const source =
        name === "notifications"
          ? w.notifications
          : name === "push_subscriptions"
            ? w.subscriptions
            : name === "push_deliveries"
              ? w.deliveries
              : [];
      return (source as unknown as Record<string, unknown>[]).filter((row) =>
        filters.every(([kind, column, value]) =>
          kind === "eq" ? row[column] === value : (value as unknown[]).includes(row[column]),
        ),
      );
    }

    function run(): { data: unknown; error: unknown } {
      if (w.fail[name as keyof World["fail"]]) return failure;
      if (name === "profiles") return { data: w.profile, error: null };
      if (op === "select") return { data: rows(), error: null };
      if (op === "update") {
        for (const row of rows()) Object.assign(row, patch);
        return { data: null, error: null };
      }
      if (op === "delete") {
        const doomed = new Set(rows());
        if (name === "push_subscriptions") {
          w.subscriptions = w.subscriptions.filter((row) => !doomed.has(row as never));
        } else if (name === "push_deliveries") {
          w.deliveries = w.deliveries.filter((row) => !doomed.has(row as never));
        }
        return { data: null, error: null };
      }
      // insert into the ledger: the primary key is the idempotency guard.
      const duplicate = w.deliveries.some(
        (row) =>
          row.notification_id === inserted.notification_id &&
          row.subscription_id === inserted.subscription_id,
      );
      if (duplicate) return { data: null, error: { code: "23505", message: "duplicate key" } };
      w.deliveries.push(inserted as never);
      return { data: null, error: null };
    }

    const builder = {
      select: () => builder,
      update: (value: Record<string, unknown>) => ((op = "update"), (patch = value), builder),
      delete: () => ((op = "delete"), builder),
      insert: (value: Record<string, unknown>) => ((op = "insert"), (inserted = value), builder),
      eq: (column: string, value: unknown) => (filters.push(["eq", column, value]), builder),
      in: (column: string, value: unknown[]) => (filters.push(["in", column, value]), builder),
      returns: () => builder,
      maybeSingle: () => Promise.resolve(run()),
      then: (resolve: (value: { data: unknown; error: unknown }) => unknown) =>
        Promise.resolve(run()).then(resolve),
    };
    return builder;
  }

  return { from: table } as unknown as SupabaseClient<Database>;
}

const OK: PushSendResult = { ok: true };
const GONE: PushSendResult = { ok: false, gone: true, retryable: false, reason: "the push service answered 410" };
const BUSY: PushSendResult = { ok: false, gone: false, retryable: true, reason: "the push service answered 503" };
const REFUSED: PushSendResult = { ok: false, gone: false, retryable: false, reason: "the push service answered 400" };

let send: ReturnType<typeof vi.fn<(target: PushTarget, message: PushMessage) => Promise<PushSendResult>>>;

function run(w: World) {
  return runNotifyPush(
    { job_id: JOB_ID, notification_ids: w.notifications.map((row) => row.id) },
    { supabase: fakeSupabase(w), send },
  );
}

beforeEach(() => {
  send = vi.fn(async () => OK);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("runNotifyPush: delivery", () => {
  it("sends the in-app row's own words to every subscription and marks the row sent", async () => {
    const w = world({
      subscriptions: [
        { id: "s1", user_id: USER, endpoint: "https://push.test/one", p256dh: "k1", auth: "a1" },
        { id: "s2", user_id: USER, endpoint: "https://push.test/two", p256dh: "k2", auth: "a2" },
      ],
    });

    expect(await run(w)).toEqual({ sent: 1, skipped: 0, failedTerminal: 0, failedRetryable: 0 });

    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]?.[1]).toEqual({
      notificationId: N1,
      title: "Points added",
      body: "120 points are now in your Kape Diaria wallet.",
      route: "/scan/r1",
    });
    expect(w.notifications[0]?.status).toBe("sent");
    expect(w.deliveries).toHaveLength(2);
  });

  it("CRITICAL: the payload never carries the row's data blob, the user id or the business id", async () => {
    await run(world());
    const message = send.mock.calls[0]?.[1];
    expect(Object.keys(message ?? {}).sort()).toEqual(["body", "notificationId", "route", "title"]);
  });

  it("CRITICAL: a route that is not a same-origin path falls back to the inbox", async () => {
    const w = world();
    w.notifications[0]!.data = { route: "https://evil.example/x" };
    await run(w);
    expect(send.mock.calls[0]?.[1].route).toBe("/notifications");

    const w2 = world();
    w2.notifications[0]!.data = { route: "//evil.example" };
    await run(w2);
    expect(send.mock.calls[1]?.[1].route).toBe("/notifications");
  });
});

describe("runNotifyPush: idempotency per notification and subscription", () => {
  it("CRITICAL: a replayed job does not notify a device that was already sent to", async () => {
    const w = world();
    await run(w);
    // QStash delivers again, and a crash left the row pending.
    w.notifications[0]!.status = "pending";

    expect(await run(w)).toEqual({ sent: 1, skipped: 0, failedTerminal: 0, failedRetryable: 0 });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("CRITICAL: after a partial failure, the retry sends only to the device that was missed", async () => {
    const w = world({
      subscriptions: [
        { id: "s1", user_id: USER, endpoint: "https://push.test/one", p256dh: "k1", auth: "a1" },
        { id: "s2", user_id: USER, endpoint: "https://push.test/two", p256dh: "k2", auth: "a2" },
      ],
    });
    send.mockImplementation(async (target) => (target.endpoint.endsWith("two") ? BUSY : OK));

    expect(await run(w)).toMatchObject({ sent: 0, failedRetryable: 1 });
    // Left pending so the next delivery picks it up, and the failed device's
    // ledger row released so that delivery may try it again.
    expect(w.notifications[0]?.status).toBe("pending");
    expect(w.deliveries.map((row) => row.subscription_id)).toEqual(["s1"]);

    send.mockClear();
    send.mockResolvedValue(OK);
    expect(await run(w)).toMatchObject({ sent: 1, failedRetryable: 0 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0].endpoint).toBe("https://push.test/two");
  });

  it("a row that is no longer pending is skipped without sending", async () => {
    const w = world();
    w.notifications[0]!.status = "sent";
    expect(await run(w)).toEqual({ sent: 0, skipped: 1, failedTerminal: 0, failedRetryable: 0 });
    expect(send).not.toHaveBeenCalled();
  });

  it("an email-channel row handed to this worker by mistake is never pushed", async () => {
    const w = world();
    w.notifications[0]!.channel = "email";
    expect(await run(w)).toMatchObject({ sent: 0, skipped: 1 });
    expect(send).not.toHaveBeenCalled();
  });
});

describe("runNotifyPush: subscriptions the push service reports gone", () => {
  it.each([GONE])("CRITICAL: deletes the subscription and fails the row terminally", async (result) => {
    const w = world();
    send.mockResolvedValue(result);

    expect(await run(w)).toEqual({ sent: 0, skipped: 0, failedTerminal: 1, failedRetryable: 0 });
    expect(w.subscriptions).toEqual([]);
    expect(w.notifications[0]?.status).toBe("failed");
  });

  it("one gone device does not stop the other from being notified", async () => {
    const w = world({
      subscriptions: [
        { id: "s1", user_id: USER, endpoint: "https://push.test/one", p256dh: "k1", auth: "a1" },
        { id: "s2", user_id: USER, endpoint: "https://push.test/two", p256dh: "k2", auth: "a2" },
      ],
    });
    send.mockImplementation(async (target) => (target.endpoint.endsWith("one") ? GONE : OK));

    expect(await run(w)).toMatchObject({ sent: 1, failedTerminal: 0 });
    expect(w.subscriptions.map((row) => row.id)).toEqual(["s2"]);
    expect(w.notifications[0]?.status).toBe("sent");
  });

  it("a terminal refusal that is not 'gone' keeps the subscription", async () => {
    const w = world();
    send.mockResolvedValue(REFUSED);

    expect(await run(w)).toMatchObject({ failedTerminal: 1 });
    expect(w.subscriptions).toHaveLength(1);
    expect(w.notifications[0]?.status).toBe("failed");
    expect(w.notifications[0]?.error).not.toContain("push.test");
  });
});

describe("runNotifyPush: preferences, re-checked at send time (doc 30 section 5.5)", () => {
  it("CRITICAL: sends nothing to a consumer who turned push off", async () => {
    const w = world({ profile: { is_suspended: false, consumers: { push_enabled: false } } });

    expect(await run(w)).toEqual({ sent: 0, skipped: 1, failedTerminal: 0, failedRetryable: 0 });
    expect(send).not.toHaveBeenCalled();
    expect(w.notifications[0]).toMatchObject({ status: "failed", error: "recipient has push turned off" });
  });

  it("CRITICAL: sends nothing to a suspended account", async () => {
    const w = world({ profile: { is_suspended: true, consumers: { push_enabled: true } } });
    expect(await run(w)).toMatchObject({ sent: 0, skipped: 1 });
    expect(send).not.toHaveBeenCalled();
  });

  it("CRITICAL: fails closed when the preference cannot be read", async () => {
    const w = world({ fail: { profiles: true } });
    expect(await run(w)).toMatchObject({ sent: 0, skipped: 1 });
    expect(send).not.toHaveBeenCalled();
  });

  it("CRITICAL: refuses a kind that is not marked for push, whatever row it was handed", async () => {
    const w = world();
    w.notifications[0]!.kind = "campaign_push";
    expect(await run(w)).toMatchObject({ sent: 0, skipped: 1 });
    expect(send).not.toHaveBeenCalled();
  });

  it("a user with no subscriptions left is skipped, and the row is closed", async () => {
    const w = world({ subscriptions: [] });
    expect(await run(w)).toMatchObject({ sent: 0, skipped: 1 });
    expect(w.notifications[0]?.status).toBe("failed");
  });
});

describe("runNotifyPush: failures", () => {
  it("an unreadable batch is retryable and sends nothing", async () => {
    const w = world({ fail: { notifications: true } });
    expect(await run(w)).toEqual({ sent: 0, skipped: 0, failedTerminal: 0, failedRetryable: 1 });
    expect(send).not.toHaveBeenCalled();
  });

  it("CRITICAL: unreadable subscriptions (0092 not applied) are retryable, never a throw", async () => {
    const w = world({ fail: { push_subscriptions: true } });
    expect(await run(w)).toMatchObject({ sent: 0, failedRetryable: 1 });
    expect(send).not.toHaveBeenCalled();
  });

  it("CRITICAL: a ledger that cannot be written means do NOT send", async () => {
    // At-most-once: without the claim there is no way to know a replay from a
    // first attempt, and the inbox row already carries the message.
    const w = world({ fail: { push_deliveries: true } });
    expect(await run(w)).toMatchObject({ sent: 0, failedRetryable: 1 });
    expect(send).not.toHaveBeenCalled();
  });

  it("a sender that throws is contained and reported as retryable", async () => {
    const w = world();
    send.mockRejectedValue(new Error("unexpected"));
    expect(await run(w)).toMatchObject({ sent: 0, failedRetryable: 1 });
    expect(w.deliveries).toEqual([]);
  });
});
