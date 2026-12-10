// The browser half of Web Push: capability detection, subscribe, unsubscribe.
//
// No "use client" and no React: these are plain functions that take the browser
// objects they need as arguments, so the component stays thin and this file is
// testable without a PushManager. Nothing here runs unless something calls it,
// and the ONLY caller of `subscribeThisDevice` is a tap on the settings control
// - which is what keeps the permission prompt from ever appearing unasked
// (doc 41 section 5: a browser-level "Block" is near-irreversible).

export type PushSupport = "supported" | "ios-needs-install" | "unsupported";

export interface PushSupportEnv {
  readonly hasServiceWorker: boolean;
  readonly hasPushManager: boolean;
  readonly hasNotification: boolean;
  /** `navigator.standalone` is DEFINED (any value): only iOS Safari defines it. */
  readonly standaloneDefined: boolean;
}

/** Reads the capabilities off the real browser. Feature detection, no UA string. */
export function readPushSupportEnv(): PushSupportEnv {
  const hasWindow = typeof window !== "undefined";
  const hasNavigator = typeof navigator !== "undefined";
  return {
    hasServiceWorker: hasNavigator && "serviceWorker" in navigator,
    hasPushManager: hasWindow && "PushManager" in window,
    hasNotification: hasWindow && "Notification" in window,
    standaloneDefined: hasNavigator && "standalone" in navigator,
  };
}

/**
 * iOS exposes PushManager only inside an app added to the Home Screen (16.4+).
 * So "an iOS browser with no PushManager" is the one unsupported case with a
 * fix the user can apply, and it gets its own sentence.
 */
export function detectPushSupport(env: PushSupportEnv): PushSupport {
  if (env.hasServiceWorker && env.hasPushManager && env.hasNotification) return "supported";
  if (env.standaloneDefined) return "ios-needs-install";
  return "unsupported";
}

/** VAPID public keys travel as unpadded base64url; `subscribe` wants bytes. */
export function urlBase64ToUint8Array(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  const raw = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

export type SubscribeResult =
  | { readonly status: "subscribed"; readonly subscription: unknown }
  /** The user chose Block (or had already). */
  | { readonly status: "blocked" }
  /** The user closed the prompt without choosing. */
  | { readonly status: "dismissed" }
  /** No service worker is registered (first visit, or the kill switch is on). */
  | { readonly status: "no-worker" }
  | { readonly status: "failed" };

/**
 * Subscribes this browser. CALL ONLY FROM A USER GESTURE: this is what shows
 * the permission prompt.
 *
 * `getRegistration()` rather than `serviceWorker.ready`: `ready` never settles
 * when no worker is registered, which would leave the control spinning forever
 * with the kill switch on. And the registration is checked BEFORE permission is
 * requested, so a prompt is never spent on a browser that cannot subscribe.
 */
export async function subscribeThisDevice(args: {
  readonly container: ServiceWorkerContainer | undefined | null;
  readonly requestPermission: () => Promise<NotificationPermission>;
  readonly publicKey: string;
}): Promise<SubscribeResult> {
  try {
    const registration = await args.container?.getRegistration();
    if (!registration) return { status: "no-worker" };

    const permission = await args.requestPermission();
    if (permission === "denied") return { status: "blocked" };
    if (permission !== "granted") return { status: "dismissed" };

    const subscription = await registration.pushManager.subscribe({
      // Required by Chrome, and a promise we keep: every push shows a
      // notification (src/lib/pwa/push-handlers.ts).
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(args.publicKey),
    });
    return { status: "subscribed", subscription: subscription.toJSON() };
  } catch {
    return { status: "failed" };
  }
}

/** The subscription this browser currently holds, or null. Never throws. */
export async function currentSubscription(
  container: ServiceWorkerContainer | undefined | null,
): Promise<PushSubscription | null> {
  try {
    const registration = await container?.getRegistration();
    if (!registration) return null;
    return await registration.pushManager.getSubscription();
  } catch {
    return null;
  }
}

/**
 * Unsubscribes this browser at the push service, which is what actually stops
 * notifications reaching this device: afterwards the endpoint answers 404/410
 * and the worker deletes the row (src/workers/notify/push.ts).
 *
 * @returns the endpoint that was unsubscribed, so the caller can also delete
 *   the row now; null when there was nothing. NEVER THROWS: logout and account
 *   deletion call it on the way out and must not be held by it.
 */
export async function unsubscribeThisDevice(
  container: ServiceWorkerContainer | undefined | null,
): Promise<string | null> {
  try {
    const subscription = await currentSubscription(container);
    if (subscription === null) return null;
    const endpoint = subscription.endpoint;
    await subscription.unsubscribe();
    return endpoint;
  } catch {
    return null;
  }
}
