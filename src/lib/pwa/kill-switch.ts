/**
 * The service worker's kill switch (doc 41 section 7, "Kill switch").
 *
 * WHY A DEPLOY ALONE IS NOT A WAY OUT. A broken worker is what answers the
 * next page load, so shipping fixed pages does not reach the people it broke.
 * What every browser still does, on every navigation in scope, is re-fetch the
 * worker SCRIPT from the network, bypassing the worker itself. So the exit is a
 * replacement script at the same URL (`/sw.js`) whose only job is to leave.
 *
 * HOW TO PULL IT: set `NEXT_PUBLIC_SW_KILL_SWITCH=1` and rebuild/redeploy.
 *
 *   - `next build` then skips Serwist entirely and writes the source below to
 *     `public/sw.js` (next.config.ts, `emitKillSwitchWorker`).
 *   - A browser holding the old worker picks the new script up on its next
 *     navigation; it installs without waiting, deletes every cache on the
 *     origin, unregisters, and reloads the pages it controlled so they are
 *     served straight from the network.
 *   - The page stops registering a worker, and nudges an existing registration
 *     to update at once rather than at the browser's leisure
 *     (`retireServiceWorker`, called from RegisterServiceWorker).
 *
 * Unset the variable and redeploy to bring the worker back.
 *
 * NEXT_PUBLIC ON PURPOSE: one switch has to reach both the build (which worker
 * to emit) and the browser bundle (whether to register), and only a
 * NEXT_PUBLIC variable is inlined into the latter.
 *
 * WHAT IT LEAVES ALONE: IndexedDB. Queued receipts (`giya-offline`) are the
 * one thing on the device that is not safe to lose (doc 41 section 8), and
 * they do not need a worker: the outbox card replays them on launch and on the
 * `online` event.
 */
export const KILL_SWITCH_ENV = "NEXT_PUBLIC_SW_KILL_SWITCH";

export type KillSwitchEnv = { readonly NEXT_PUBLIC_SW_KILL_SWITCH?: string | undefined };

export function isServiceWorkerKilled(env: KillSwitchEnv): boolean {
  const value = (env.NEXT_PUBLIC_SW_KILL_SWITCH ?? "").trim().toLowerCase();
  return value === "1" || value === "true";
}

/**
 * The self-unregistering worker, as the text of `public/sw.js`.
 *
 * Plain ES5-shaped JavaScript with no imports and NO `fetch` listener: with no
 * fetch handler, even in the moments before it unregisters, every request goes
 * to the network. `matchAll` is called without `includeUncontrolled`, so only
 * pages this registration controls are reloaded - a first-time visitor, whom a
 * fresh registration does not control, cannot be put in a reload loop.
 */
export const KILL_SWITCH_WORKER_SOURCE = `// Giya service worker kill switch. See src/lib/pwa/kill-switch.ts.
self.addEventListener("install", function (event) {
  event.waitUntil(self.skipWaiting());
});
self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches
      .keys()
      .then(function (names) {
        return Promise.all(names.map(function (name) { return caches.delete(name); }));
      })
      .catch(function () {})
      .then(function () { return self.registration.unregister(); })
      .then(function () { return self.clients.matchAll({ type: "window" }); })
      .then(function (clients) {
        return Promise.all(
          clients.map(function (client) {
            return client.navigate(client.url).catch(function () {});
          })
        );
      })
  );
});
`;

/**
 * The page's half: make an already-registered browser fetch the kill worker
 * now. Registers NOTHING - a visitor with no worker stays without one.
 *
 * @returns whether there was a registration to retire. Never throws.
 */
export async function retireServiceWorker(
  container: ServiceWorkerContainer | undefined | null,
): Promise<boolean> {
  try {
    const registration = await container?.getRegistration();
    if (!registration) return false;
    await registration.update();
    return true;
  } catch {
    return false;
  }
}
