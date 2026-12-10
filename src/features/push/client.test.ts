import { describe, expect, it, vi } from "vitest";

import {
  detectPushSupport,
  subscribeThisDevice,
  unsubscribeThisDevice,
  urlBase64ToUint8Array,
} from "./client";

// The browser half of push. Everything takes its browser objects as arguments,
// so these run against small fakes instead of jsdom's missing PushManager.

function fakeSubscription(endpoint = "https://fcm.googleapis.com/fcm/send/abc") {
  return {
    endpoint,
    unsubscribe: vi.fn(async () => true),
    toJSON: () => ({ endpoint, keys: { p256dh: "p", auth: "a" } }),
  };
}

function fakeContainer(existing: ReturnType<typeof fakeSubscription> | null, registered = true) {
  const subscribe = vi.fn(async () => fakeSubscription());
  const pushManager = { getSubscription: vi.fn(async () => existing), subscribe };
  return {
    container: {
      getRegistration: vi.fn(async () => (registered ? { pushManager } : undefined)),
    } as unknown as ServiceWorkerContainer,
    subscribe,
  };
}

describe("detectPushSupport", () => {
  const full = { hasServiceWorker: true, hasPushManager: true, hasNotification: true, standaloneDefined: false };

  it("is supported when the three APIs exist", () => {
    expect(detectPushSupport(full)).toBe("supported");
    // An installed PWA on iOS 16.4+ has all three, and is simply supported.
    expect(detectPushSupport({ ...full, standaloneDefined: true })).toBe("supported");
  });

  it("CRITICAL: iOS Safari in a tab (no PushManager, navigator.standalone defined) needs installing", () => {
    expect(detectPushSupport({ ...full, hasPushManager: false, standaloneDefined: true })).toBe("ios-needs-install");
  });

  it.each(["hasServiceWorker", "hasPushManager", "hasNotification"] as const)(
    "is unsupported without %s",
    (missing) => {
      expect(detectPushSupport({ ...full, [missing]: false })).toBe("unsupported");
    },
  );
});

describe("urlBase64ToUint8Array", () => {
  it("decodes an unpadded base64url VAPID key", () => {
    expect([...urlBase64ToUint8Array("AQID-_8")]).toEqual([1, 2, 3, 251, 255]);
  });
});

describe("subscribeThisDevice", () => {
  it("CRITICAL: asks for permission and subscribes with the server's public key", async () => {
    const { container, subscribe } = fakeContainer(null);
    const requestPermission = vi.fn(async () => "granted" as const);

    const result = await subscribeThisDevice({ container, requestPermission, publicKey: "AQID" });

    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledWith({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array("AQID"),
    });
    expect(result).toEqual({
      status: "subscribed",
      subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: "p", auth: "a" } },
    });
  });

  it.each(["denied", "default"] as const)("CRITICAL: does not subscribe when permission is %s", async (answer) => {
    const { container, subscribe } = fakeContainer(null);
    const result = await subscribeThisDevice({
      container,
      requestPermission: async () => answer,
      publicKey: "AQID",
    });
    expect(result).toEqual({ status: answer === "denied" ? "blocked" : "dismissed" });
    expect(subscribe).not.toHaveBeenCalled();
  });

  it("reports no worker rather than waiting forever for one", async () => {
    const { container } = fakeContainer(null, false);
    const requestPermission = vi.fn(async () => "granted" as const);
    expect(await subscribeThisDevice({ container, requestPermission, publicKey: "AQID" })).toEqual({
      status: "no-worker",
    });
    // And the permission prompt is not spent on a browser that cannot subscribe.
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it("reports a failure instead of throwing", async () => {
    const { container, subscribe } = fakeContainer(null);
    subscribe.mockRejectedValue(new Error("push service unavailable"));
    expect(
      await subscribeThisDevice({ container, requestPermission: async () => "granted", publicKey: "AQID" }),
    ).toEqual({ status: "failed" });
  });
});

describe("unsubscribeThisDevice", () => {
  it("CRITICAL: unsubscribes the browser and returns the endpoint so the row can be deleted", async () => {
    const existing = fakeSubscription();
    const { container } = fakeContainer(existing);
    expect(await unsubscribeThisDevice(container)).toBe("https://fcm.googleapis.com/fcm/send/abc");
    expect(existing.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("returns null when there is nothing to unsubscribe", async () => {
    expect(await unsubscribeThisDevice(fakeContainer(null).container)).toBeNull();
    expect(await unsubscribeThisDevice(fakeContainer(null, false).container)).toBeNull();
    expect(await unsubscribeThisDevice(undefined)).toBeNull();
  });

  it("CRITICAL: never throws, because logout calls it on the way out", async () => {
    const container = {
      getRegistration: vi.fn(async () => {
        throw new Error("blocked");
      }),
    } as unknown as ServiceWorkerContainer;
    expect(await unsubscribeThisDevice(container)).toBeNull();
  });
});
