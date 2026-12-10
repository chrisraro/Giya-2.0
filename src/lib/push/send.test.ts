import { createECDH, randomBytes } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";
import webpush from "web-push";

vi.mock("server-only", () => ({}));

const env = vi.hoisted(() => ({ value: {} as Record<string, string | undefined>, throws: false }));
vi.mock("@/lib/env", () => ({
  getServerEnv: () => {
    if (env.throws) throw new Error("env unreadable");
    return env.value;
  },
}));

import { isPushConfigured, readPushConfig } from "./config";
import { buildPushRequest, sendWebPush, type PushMessage, type PushTarget } from "./send";

// Throwaway keys, generated per run. Nothing here is ever a real credential.
const KEYS = webpush.generateVAPIDKeys();
const CONFIG = { publicKey: KEYS.publicKey, privateKey: KEYS.privateKey, subject: "mailto:ops@giya.test" };

function target(): PushTarget {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    endpoint: "https://push.example.test/send/abc123",
    p256dh: ecdh.getPublicKey().toString("base64url"),
    auth: randomBytes(16).toString("base64url"),
  };
}

const MESSAGE: PushMessage = {
  notificationId: "01980000-0000-7000-8000-0000000000aa",
  title: "Points added",
  body: "You earned 120 pts at Kape Diaria.",
  route: "/wallet",
};

beforeEach(() => {
  env.throws = false;
  env.value = {
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: KEYS.publicKey,
    VAPID_PRIVATE_KEY: KEYS.privateKey,
    VAPID_SUBJECT: "mailto:ops@giya.test",
  };
});

describe("readPushConfig", () => {
  it("is configured only when all three VAPID values are present", () => {
    expect(readPushConfig()).toEqual(CONFIG);
    expect(isPushConfigured()).toBe(true);

    for (const missing of ["NEXT_PUBLIC_VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"]) {
      env.value = { ...env.value, [missing]: undefined };
      expect(readPushConfig(), `without ${missing}`).toBeNull();
      env.value = {
        NEXT_PUBLIC_VAPID_PUBLIC_KEY: KEYS.publicKey,
        VAPID_PRIVATE_KEY: KEYS.privateKey,
        VAPID_SUBJECT: "mailto:ops@giya.test",
      };
    }
  });

  it("CRITICAL: an unreadable server env is 'not configured', never a throw", () => {
    env.throws = true;
    expect(readPushConfig()).toBeNull();
    expect(isPushConfigured()).toBe(false);
  });
});

describe("buildPushRequest", () => {
  it("CRITICAL: the payload carries the in-app title, body, an in-app route and the id - nothing else", () => {
    const request = buildPushRequest(target(), MESSAGE, CONFIG);
    expect(JSON.parse(request.payload)).toEqual({
      title: "Points added",
      body: "You earned 120 pts at Kape Diaria.",
      tag: MESSAGE.notificationId,
      data: { route: "/wallet", notification_id: MESSAGE.notificationId },
    });
  });

  it("is accepted by the real library: VAPID-signed, encrypted, with a TTL and a topic", () => {
    const request = buildPushRequest(target(), MESSAGE, CONFIG);
    const details = webpush.generateRequestDetails(request.subscription, request.payload, request.options);

    expect(details.endpoint).toBe("https://push.example.test/send/abc123");
    expect(details.headers.Authorization).toMatch(/^vapid t=.+, k=.+/);
    expect(details.headers["Content-Encoding"]).toBe("aes128gcm");
    expect(Number(details.headers.TTL)).toBeGreaterThan(0);
    // One notification, one topic: a re-send that the push service has not
    // delivered yet REPLACES the first rather than queueing beside it.
    expect(details.headers.Topic).toBe("01980000000070008000" + "0000000000aa");
    expect(String(details.headers.Topic)).toHaveLength(32);
    // Encrypted: the body is not the JSON we passed in.
    expect(details.body?.toString("utf8")).not.toContain("Kape Diaria");
  });
});

describe("sendWebPush", () => {
  it("answers 'not configured' without calling the transport when VAPID is missing", async () => {
    env.value = {};
    const transport = vi.fn();
    expect(await sendWebPush(target(), MESSAGE, { transport })).toEqual({
      ok: false,
      gone: false,
      retryable: false,
      reason: "push is not configured",
    });
    expect(transport).not.toHaveBeenCalled();
  });

  it("is ok when the push service accepts the message", async () => {
    const transport = vi.fn(async () => ({ statusCode: 201 }));
    expect(await sendWebPush(target(), MESSAGE, { transport })).toEqual({ ok: true });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it.each([404, 410])("CRITICAL: %s means the subscription is gone", async (statusCode) => {
    const transport = vi.fn(async () => {
      throw Object.assign(new Error("gone"), { statusCode });
    });
    expect(await sendWebPush(target(), MESSAGE, { transport })).toMatchObject({
      ok: false,
      gone: true,
      retryable: false,
    });
  });

  it.each([429, 500, 502, 503])("%s is retryable and not gone", async (statusCode) => {
    const transport = vi.fn(async () => {
      throw Object.assign(new Error("busy"), { statusCode });
    });
    expect(await sendWebPush(target(), MESSAGE, { transport })).toMatchObject({
      ok: false,
      gone: false,
      retryable: true,
    });
  });

  it.each([400, 401, 403, 413])("%s is terminal: another attempt sends the same bytes", async (statusCode) => {
    const transport = vi.fn(async () => {
      throw Object.assign(new Error("no"), { statusCode });
    });
    expect(await sendWebPush(target(), MESSAGE, { transport })).toMatchObject({
      ok: false,
      gone: false,
      retryable: false,
    });
  });

  it("a network failure (no status) is retryable", async () => {
    const transport = vi.fn(async () => {
      throw new Error("socket hang up");
    });
    expect(await sendWebPush(target(), MESSAGE, { transport })).toMatchObject({
      ok: false,
      gone: false,
      retryable: true,
    });
  });

  it("CRITICAL: the reason never contains the endpoint, which is a capability URL", async () => {
    const t = target();
    const transport = vi.fn(async () => {
      throw Object.assign(new Error(`failed for ${t.endpoint}`), { statusCode: 400, endpoint: t.endpoint });
    });
    const result = await sendWebPush(t, MESSAGE, { transport });
    expect(JSON.stringify(result)).not.toContain("push.example.test");
  });

  it("malformed subscription keys are terminal, not a throw", async () => {
    const result = await sendWebPush({ ...target(), p256dh: "not-a-key" }, MESSAGE);
    expect(result).toMatchObject({ ok: false, retryable: false });
  });
});
