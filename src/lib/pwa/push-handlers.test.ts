import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  FALLBACK_PUSH_ROUTE,
  notificationFromPush,
  openNotificationTarget,
  safePushRoute,
} from "./push-handlers";

// The service worker's `push` and `notificationclick` decisions (doc 41
// section 5). sw.ts is wiring; what a push shows and where a tap may go is
// decided here, where it can be executed in a test.

const ORIGIN = "https://giya.test";

describe("safePushRoute", () => {
  it.each([
    ["/wallet", "/wallet"],
    ["/scan/abc?from=push", "/scan/abc?from=push"],
    ["/notifications", "/notifications"],
  ])("keeps an in-app path: %s", (route, expected) => {
    expect(safePushRoute(route, ORIGIN)).toBe(expected);
  });

  it.each([
    "https://evil.example/phish",
    "//evil.example/phish",
    "/\\evil.example",
    "javascript:alert(1)",
    "wallet",
    "",
    "https://giya.test.evil.example/",
    "/business/receipts",
    "/admin",
    null,
    undefined,
    42,
    { route: "/wallet" },
  ])("CRITICAL: sends anything else to the inbox: %s", (route) => {
    expect(safePushRoute(route, ORIGIN)).toBe(FALLBACK_PUSH_ROUTE);
  });
});

describe("notificationFromPush", () => {
  it("shows the title and body, tagged so a duplicate replaces rather than stacks", () => {
    const shown = notificationFromPush(
      { title: "Points added", body: "120 points are now in your wallet.", tag: "n1", data: { route: "/wallet", notification_id: "n1" } },
      ORIGIN,
    );
    expect(shown).toEqual({
      title: "Points added",
      options: {
        body: "120 points are now in your wallet.",
        tag: "n1",
        icon: "/brand/icon-192.png",
        badge: "/brand/icon-monochrome-192.png",
        data: { route: "/wallet" },
      },
    });
  });

  it("CRITICAL: an unusable route in the payload becomes the inbox", () => {
    const shown = notificationFromPush({ title: "T", body: "B", data: { route: "https://evil.example" } }, ORIGIN);
    expect(shown.options.data.route).toBe(FALLBACK_PUSH_ROUTE);
  });

  it.each([null, undefined, "text", 7, {}, { title: 3, body: {} }, { title: "", body: "" }])(
    "CRITICAL: still shows a generic notification for a payload it cannot read: %s",
    (payload) => {
      // Chrome requires every push to show a notification (userVisibleOnly),
      // and a subscription that pushes silently is revoked by the browser.
      const shown = notificationFromPush(payload, ORIGIN);
      expect(shown.title).toBe("Giya");
      expect(shown.options.body).toBe("You have a new notification.");
      expect(shown.options.data.route).toBe(FALLBACK_PUSH_ROUTE);
    },
  );

  it("clips an oversized title and body", () => {
    const shown = notificationFromPush({ title: "t".repeat(500), body: "b".repeat(5000) }, ORIGIN);
    expect(shown.title.length).toBeLessThanOrEqual(120);
    expect(shown.options.body.length).toBeLessThanOrEqual(600);
  });
});

describe("openNotificationTarget", () => {
  function client(url: string, canNavigate = true) {
    const self = {
      url,
      focus: vi.fn(async () => self),
      navigate: vi.fn(async () => {
        if (!canNavigate) throw new Error("not controlled");
        return self;
      }),
    };
    return self;
  }

  it("CRITICAL: focuses an open Giya window and takes it to the route", async () => {
    const open = client(`${ORIGIN}/home`);
    const openWindow = vi.fn();
    await openNotificationTarget("/wallet", { origin: ORIGIN, clients: { matchAll: async () => [open], openWindow } });

    expect(open.navigate).toHaveBeenCalledWith(`${ORIGIN}/wallet`);
    expect(open.focus).toHaveBeenCalledTimes(1);
    expect(openWindow).not.toHaveBeenCalled();
  });

  it("opens a new window when none is open", async () => {
    const openWindow = vi.fn(async () => null);
    await openNotificationTarget("/wallet", { origin: ORIGIN, clients: { matchAll: async () => [], openWindow } });
    expect(openWindow).toHaveBeenCalledWith(`${ORIGIN}/wallet`);
  });

  it("ignores windows of another origin", async () => {
    const other = client("https://elsewhere.example/home");
    const openWindow = vi.fn(async () => null);
    await openNotificationTarget("/wallet", { origin: ORIGIN, clients: { matchAll: async () => [other], openWindow } });
    expect(other.navigate).not.toHaveBeenCalled();
    expect(openWindow).toHaveBeenCalledWith(`${ORIGIN}/wallet`);
  });

  it("falls back to a new window when the open one cannot be navigated", async () => {
    const stuck = client(`${ORIGIN}/home`, false);
    const openWindow = vi.fn(async () => null);
    await openNotificationTarget("/wallet", { origin: ORIGIN, clients: { matchAll: async () => [stuck], openWindow } });
    expect(openWindow).toHaveBeenCalledWith(`${ORIGIN}/wallet`);
  });

  it("CRITICAL: a hostile route stored on the notification still opens only this origin", async () => {
    const openWindow = vi.fn(async () => null);
    await openNotificationTarget("https://evil.example/phish", {
      origin: ORIGIN,
      clients: { matchAll: async () => [], openWindow },
    });
    expect(openWindow).toHaveBeenCalledWith(`${ORIGIN}${FALLBACK_PUSH_ROUTE}`);
  });

  it("never throws", async () => {
    await expect(
      openNotificationTarget("/wallet", {
        origin: ORIGIN,
        clients: {
          matchAll: async () => {
            throw new Error("boom");
          },
          openWindow: async () => {
            throw new Error("boom");
          },
        },
      }),
    ).resolves.toBeUndefined();
  });
});

describe("sw.ts wiring", () => {
  // Comments stripped, as outbox-sync-wiring.test.ts does: a handler that is
  // only MENTIONED must not satisfy this.
  const code = readFileSync(join(process.cwd(), "src", "app", "sw.ts"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");

  it("CRITICAL: the worker listens for push and shows what notificationFromPush decides", () => {
    expect(code).toMatch(/addEventListener\(\s*"push"/);
    expect(code).toContain("notificationFromPush(");
    expect(code).toContain("showNotification(");
  });

  it("CRITICAL: the worker listens for notificationclick and routes through openNotificationTarget", () => {
    expect(code).toMatch(/addEventListener\(\s*"notificationclick"/);
    expect(code).toContain("openNotificationTarget(");
  });
});
