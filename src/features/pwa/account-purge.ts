import { unsubscribeThisDevice } from "@/features/push/client";
import { postUserCachePurge } from "@/lib/pwa/logout-purge";

import { forgetActiveUser, readActiveUser } from "./active-user";
import { deleteOutboxItem, listOutboxItemsForUser } from "./outbox";

/**
 * What a DELETED account leaves on this device, removed (doc 41 section 1's
 * message table: PURGE_USER_CACHES fires on "logout, account deletion").
 *
 * Four things, in the order that matters if the page unloads part-way (the
 * push unsubscribe sits between 1 and 2 and is described where it is called):
 *
 *  1. The cached pages. Posted to the worker synchronously, before any await,
 *     exactly as LogoutForm does: `giya-pages-*` holds server-rendered
 *     documents carrying the name and balance of an account that no longer
 *     exists.
 *  2. The account's queued receipts. THIS IS WHERE DELETION DIFFERS FROM
 *     LOGOUT. Logout keeps them - they are scoped to the account and wait for
 *     it to sign back in. A deleted account never signs back in, so its rows
 *     could never be replayed by anyone and would sit on a possibly shared
 *     phone as a stranger's receipt photos. Only that account's rows go; rows
 *     belonging to anybody else on the device are untouched.
 *  3. The record of who was signed in, last, because step 2 reads it. With it
 *     gone the Background Sync replay drains nothing.
 *
 * NEVER THROWS, and the caller does not await it: the account is already gone
 * on the server, and no storage failure on the phone may hold the consumer on
 * a screen for an account that does not exist.
 */
export async function purgeDeviceAfterAccountDeletion(
  container: ServiceWorkerContainer | undefined | null,
): Promise<void> {
  postUserCachePurge(container);

  // Push: unsubscribe this browser. The server already deleted the account's
  // subscription rows (delete-account.ts); this kills the endpoint itself, so
  // even a row that survived as a leftover has nowhere to deliver. Never throws.
  await unsubscribeThisDevice(container);

  try {
    const userId = await readActiveUser();
    if (userId !== null) {
      for (const item of await listOutboxItemsForUser(userId)) {
        await deleteOutboxItem(item.id);
      }
    }
  } catch {
    // Storage blocked or gone. The rows stay scoped to an account nobody can
    // sign in to, so they are unreachable; the active-user record below is
    // still worth clearing.
  }

  try {
    await forgetActiveUser();
  } catch {
    // Same class of failure, same answer.
  }
}
