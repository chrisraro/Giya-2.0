// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  checkOwnSubscription,
  getPushAvailability,
  registerSubscription,
  removeSubscription,
  type PushServiceDeps,
} from "./service";

// The rules of push subscription storage. The repo is faked at its boundary:
// what is under test is what this layer ALLOWS, not how PostgREST is called.

const USER = "0198f0a1-0000-7000-8000-0000000000c1";
const P256DH = "B".repeat(87);
const AUTH = "a".repeat(22);
const FCM = "https://fcm.googleapis.com/fcm/send/abc:def";

function deps(overrides: Partial<PushServiceDeps> = {}): PushServiceDeps {
  return {
    config: { publicKey: "P".repeat(87), privateKey: "s".repeat(43), subject: "mailto:ops@giya.test" },
    probe: vi.fn(async () => true),
    upsert: vi.fn(async () => true),
    remove: vi.fn(async () => true),
    owns: vi.fn(async () => true),
    ...overrides,
  };
}

const input = (endpoint: unknown = FCM) => ({ endpoint, keys: { p256dh: P256DH, auth: AUTH } });

beforeEach(() => vi.clearAllMocks());

describe("getPushAvailability", () => {
  it("is available, with the PUBLIC key only, when VAPID is set and the table answers", async () => {
    expect(await getPushAvailability(deps())).toEqual({ available: true, publicKey: "P".repeat(87) });
  });

  it("CRITICAL: is unavailable without VAPID keys, and does not touch the database", async () => {
    const d = deps({ config: null });
    expect(await getPushAvailability(d)).toEqual({ available: false });
    expect(d.probe).not.toHaveBeenCalled();
  });

  it("CRITICAL: is unavailable before migration 0092 (the probe fails)", async () => {
    expect(await getPushAvailability(deps({ probe: vi.fn(async () => false) }))).toEqual({ available: false });
  });

  it("never throws when the probe does", async () => {
    const d = deps({
      probe: vi.fn(async () => {
        throw new Error("boom");
      }),
    });
    expect(await getPushAvailability(d)).toEqual({ available: false });
  });
});

describe("registerSubscription", () => {
  it("stores the subscription for the signed-in user with a clipped label", async () => {
    const d = deps();
    const result = await registerSubscription(d, { userId: USER, input: input(), userAgent: "x".repeat(900) });

    expect(result).toEqual({ ok: true });
    expect(d.upsert).toHaveBeenCalledWith({
      userId: USER,
      endpoint: FCM,
      p256dh: P256DH,
      auth: AUTH,
      userAgent: "x".repeat(400),
    });
  });

  it("CRITICAL: refuses when push is not configured, and stores nothing", async () => {
    const d = deps({ config: null });
    expect(await registerSubscription(d, { userId: USER, input: input(), userAgent: null })).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(d.upsert).not.toHaveBeenCalled();
  });

  // The server POSTs to this URL on every send. Anything a signed-in user can
  // put here is a request the server will make on their behalf (SSRF), so only
  // the browser vendors' own push services are accepted.
  it.each([
    "https://fcm.googleapis.com/fcm/send/abc",
    // What Chromium 1255 actually returned in the local end-to-end check.
    "https://jmt17.google.com/fcm/send/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://web.push.apple.com/abc",
    "https://wns2-sg2p.notify.windows.com/w/?token=abc",
  ])("accepts a real push service: %s", async (endpoint) => {
    const d = deps();
    expect((await registerSubscription(d, { userId: USER, input: input(endpoint), userAgent: null })).ok).toBe(true);
  });

  it.each([
    "http://fcm.googleapis.com/fcm/send/abc",
    "https://localhost/x",
    "https://169.254.169.254/latest/meta-data",
    "https://evil.example/fcm.googleapis.com",
    "https://fcm.googleapis.com.evil.example/x",
    "https://google.com.evil.example/x",
    "https://evilgoogle.com/x",
    "https://fcm.googleapis.com:8443/x",
    "https://user:pass@fcm.googleapis.com/x",
    "not a url",
    42,
  ])("CRITICAL: refuses an endpoint that is not a known push service: %s", async (endpoint) => {
    const d = deps();
    expect(await registerSubscription(d, { userId: USER, input: input(endpoint), userAgent: null })).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(d.upsert).not.toHaveBeenCalled();
  });

  it("refuses malformed keys", async () => {
    const d = deps();
    const bad = { endpoint: FCM, keys: { p256dh: "has spaces!", auth: AUTH } };
    expect(await registerSubscription(d, { userId: USER, input: bad, userAgent: null })).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it("reports a write that did not land (for example 0092 not applied) as unavailable", async () => {
    const d = deps({ upsert: vi.fn(async () => false) });
    expect(await registerSubscription(d, { userId: USER, input: input(), userAgent: null })).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });
});

describe("removeSubscription", () => {
  it("CRITICAL: deletes by endpoint AND user, so nobody removes a subscription that is not theirs", async () => {
    const d = deps();
    expect(await removeSubscription(d, { userId: USER, endpoint: FCM })).toEqual({ ok: true });
    expect(d.remove).toHaveBeenCalledWith({ userId: USER, endpoint: FCM });
  });

  it("refuses a non-string endpoint without touching the database", async () => {
    const d = deps();
    expect(await removeSubscription(d, { userId: USER, endpoint: { evil: true } })).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(d.remove).not.toHaveBeenCalled();
  });

  it("works even when VAPID keys have been removed: turning off must always be possible", async () => {
    const d = deps({ config: null });
    expect(await removeSubscription(d, { userId: USER, endpoint: FCM })).toEqual({ ok: true });
  });
});

describe("checkOwnSubscription", () => {
  it("answers whether this endpoint is registered to this user", async () => {
    expect(await checkOwnSubscription(deps(), { userId: USER, endpoint: FCM })).toBe(true);
    expect(await checkOwnSubscription(deps({ owns: vi.fn(async () => false) }), { userId: USER, endpoint: FCM })).toBe(false);
  });

  it("is false for garbage, and never throws", async () => {
    const d = deps({
      owns: vi.fn(async () => {
        throw new Error("boom");
      }),
    });
    expect(await checkOwnSubscription(d, { userId: USER, endpoint: FCM })).toBe(false);
    expect(await checkOwnSubscription(deps(), { userId: USER, endpoint: 7 })).toBe(false);
  });
});
