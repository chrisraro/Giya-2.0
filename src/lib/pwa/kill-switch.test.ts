import { describe, expect, it, vi } from "vitest";

import {
  KILL_SWITCH_ENV,
  KILL_SWITCH_WORKER_SOURCE,
  isServiceWorkerKilled,
  retireServiceWorker,
} from "./kill-switch";

// THE WAY OUT (doc 41 section 7, "Kill switch").
//
// A stuck or misbehaving service worker is the one failure this feature can
// have that a normal deploy does not fix: the broken worker is what answers
// the next page load. The only reliable exit is to ship, at the SAME URL, a
// worker whose whole job is to remove itself. These tests run that worker's
// actual source text against a fake ServiceWorkerGlobalScope, because the
// source is a string that is never imported and nothing else would execute it.

type Listener = (event: { waitUntil(promise: Promise<unknown>): void }) => void;

function runWorker(options: { cacheNames?: string[] } = {}) {
  const listeners = new Map<string, Listener>();
  const deleted: string[] = [];
  const navigated: string[] = [];
  const order: string[] = [];

  const scope = {
    addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
    skipWaiting: vi.fn(async () => undefined),
    registration: {
      unregister: vi.fn(async () => {
        order.push("unregister");
        return true;
      }),
    },
    clients: {
      matchAll: vi.fn(async () => [
        {
          url: "https://giya.test/home",
          navigate: async (url: string) => {
            order.push("navigate");
            navigated.push(url);
          },
        },
      ]),
    },
  };
  const cacheStorage = {
    keys: async () => options.cacheNames ?? ["giya-pages-abc", "serwist-precache-v2-x"],
    delete: async (name: string) => {
      order.push("delete");
      deleted.push(name);
      return true;
    },
  };

  new Function("self", "caches", KILL_SWITCH_WORKER_SOURCE)(scope, cacheStorage);

  async function fire(type: string): Promise<void> {
    const pending: Promise<unknown>[] = [];
    listeners.get(type)?.({ waitUntil: (promise) => void pending.push(promise) });
    await Promise.all(pending);
  }

  return { scope, listeners, deleted, navigated, order, fire };
}

describe("the kill-switch worker", () => {
  it("CRITICAL: does not wait behind the worker it replaces", async () => {
    const worker = runWorker();
    await worker.fire("install");
    expect(worker.scope.skipWaiting).toHaveBeenCalledTimes(1);
  });

  it("CRITICAL: on activate it deletes every cache, unregisters, then reloads its pages", async () => {
    const worker = runWorker();
    await worker.fire("activate");

    expect(worker.deleted).toEqual(["giya-pages-abc", "serwist-precache-v2-x"]);
    expect(worker.scope.registration.unregister).toHaveBeenCalledTimes(1);
    // Reload last: a page reloaded before the unregister would be answered by
    // a worker again.
    expect(worker.navigated).toEqual(["https://giya.test/home"]);
    expect(worker.order.indexOf("unregister")).toBeLessThan(worker.order.indexOf("navigate"));
  });

  it("CRITICAL: has no fetch handler, so it can never answer a request from a cache", () => {
    const worker = runWorker();
    expect([...worker.listeners.keys()].sort()).toEqual(["activate", "install"]);
  });

  it("only reloads pages it controls, so a fresh visitor is not reloaded in a loop", async () => {
    const worker = runWorker();
    await worker.fire("activate");
    // No `includeUncontrolled`: a brand-new registration controls nothing.
    expect(worker.scope.clients.matchAll).toHaveBeenCalledWith({ type: "window" });
  });

  it("never touches IndexedDB: queued receipts outlive the worker", () => {
    expect(KILL_SWITCH_WORKER_SOURCE).not.toMatch(/indexedDB/i);
  });
});

describe("isServiceWorkerKilled", () => {
  it.each([
    ["1", true],
    ["true", true],
    ["TRUE", true],
    ["0", false],
    ["false", false],
    ["", false],
    [undefined, false],
  ])("%s -> %s", (value, expected) => {
    expect(isServiceWorkerKilled({ [KILL_SWITCH_ENV]: value })).toBe(expected);
  });

  it("is a NEXT_PUBLIC variable, so the build and the browser read the same switch", () => {
    expect(KILL_SWITCH_ENV).toBe("NEXT_PUBLIC_SW_KILL_SWITCH");
  });
});

describe("retireServiceWorker (the page's half)", () => {
  it("CRITICAL: asks an existing registration to update, which fetches the kill worker", async () => {
    const update = vi.fn(async () => undefined);
    const container = { getRegistration: vi.fn(async () => ({ update })) };

    expect(await retireServiceWorker(container as unknown as ServiceWorkerContainer)).toBe(true);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("CRITICAL: registers nothing for a visitor who has no worker", async () => {
    const register = vi.fn();
    const container = { getRegistration: vi.fn(async () => undefined), register };

    expect(await retireServiceWorker(container as unknown as ServiceWorkerContainer)).toBe(false);
    expect(register).not.toHaveBeenCalled();
  });

  it("never throws", async () => {
    const container = {
      getRegistration: vi.fn(async () => {
        throw new Error("blocked");
      }),
    };
    expect(await retireServiceWorker(container as unknown as ServiceWorkerContainer)).toBe(false);
    expect(await retireServiceWorker(undefined)).toBe(false);
  });
});
