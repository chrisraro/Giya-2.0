import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";

import { purgeDeviceAfterAccountDeletion } from "./account-purge";
import { readActiveUser, rememberActiveUser } from "./active-user";
import { listOutboxItems, putOutboxItem, type OutboxItem } from "./outbox";
import { PURGE_USER_CACHES_MESSAGE } from "@/lib/pwa/messages";

// What a deleted account leaves on the phone, and that none of it survives.
//
// Logging out keeps the consumer's queued receipts (they are scoped to the
// account and wait for that account to come back). A DELETED account never
// comes back, so its rows can never be replayed by anyone: keeping them is
// keeping a stranger's receipt photos on a shared phone for no purpose.

const USER_A = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const USER_B = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";

function row(id: string, userId: string | null): OutboxItem {
  return {
    id,
    user_id: userId,
    image: new Blob(["jpeg"], { type: "image/jpeg" }),
    client_sha256: null,
    business_id: null,
    captured_at: `2026-12-10T00:00:0${id.length}.000Z`,
    idempotency_key: `key-${id}`,
    attempts: 0,
    last_error: null,
    status: "queued",
  } as unknown as OutboxItem;
}

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("purgeDeviceAfterAccountDeletion", () => {
  it("CRITICAL: deletes the deleted account's queued receipts and nobody else's", async () => {
    await putOutboxItem(row("a", USER_A));
    await putOutboxItem(row("bb", USER_B));
    await putOutboxItem(row("ccc", USER_A));
    await rememberActiveUser(USER_A);

    await purgeDeviceAfterAccountDeletion(undefined);

    expect((await listOutboxItems()).map((item) => item.id)).toEqual(["bb"]);
  });

  it("CRITICAL: forgets who was signed in, so the background replay drains nothing", async () => {
    await rememberActiveUser(USER_A);

    await purgeDeviceAfterAccountDeletion(undefined);

    expect(await readActiveUser()).toBeNull();
  });

  it("CRITICAL: tells the worker to drop the cached pages, before touching storage", async () => {
    await rememberActiveUser(USER_A);
    const postMessage = vi.fn();
    const container = { controller: { postMessage } } as unknown as ServiceWorkerContainer;

    const pending = purgeDeviceAfterAccountDeletion(container);
    // Synchronously: the page may be navigating away by the next tick.
    expect(postMessage).toHaveBeenCalledWith(PURGE_USER_CACHES_MESSAGE);
    await pending;
  });

  it("CRITICAL: unsubscribes this browser from push, so nothing can arrive for a deleted account", async () => {
    const unsubscribe = vi.fn(async () => true);
    const container = {
      controller: null,
      getRegistration: async () => ({
        pushManager: { getSubscription: async () => ({ endpoint: "https://fcm.googleapis.com/x", unsubscribe }) },
      }),
    } as unknown as ServiceWorkerContainer;

    await purgeDeviceAfterAccountDeletion(container);

    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("never throws when storage is unavailable", async () => {
    vi.stubGlobal("indexedDB", undefined);

    await expect(purgeDeviceAfterAccountDeletion(undefined)).resolves.toBeUndefined();
  });

  it("leaves every row alone when nobody is recorded as signed in", async () => {
    await putOutboxItem(row("a", USER_A));

    await purgeDeviceAfterAccountDeletion(undefined);

    expect(await listOutboxItems()).toHaveLength(1);
  });
});
