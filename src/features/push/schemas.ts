import { z } from "zod";

// What a browser hands back from `pushManager.subscribe()` (the JSON form of a
// PushSubscription), as the server accepts it.

/**
 * The push services this server will send to: the browser vendors' own.
 *
 * WHY AN ALLOWLIST. The endpoint is a URL the SERVER will POST to on every
 * notification. Without this, any signed-in user could register
 * `https://internal-host/...` and have the notify.push worker make requests
 * for them (SSRF). A real subscription only ever points at one of these:
 *
 *   fcm.googleapis.com,             Chrome, Edge on Android, Samsung Internet,
 *   *.google.com                    Brave, Opera (all use Google's service).
 *                                   Google has started handing out endpoints on
 *                                   another of its hosts: Chromium 1255 returned
 *                                   `https://jmt17.google.com/fcm/send/...` in
 *                                   the local end-to-end check on 2026-12-10.
 *                                   Any google.com host is Google-operated and
 *                                   public, so the wildcard keeps the SSRF
 *                                   property without breaking on the next rename.
 *   *.push.services.mozilla.com     Firefox
 *   *.push.apple.com                Safari, and installed PWAs on iOS 16.4+
 *   *.notify.windows.com            Edge on Windows
 *
 * A browser on some other push service is told push is not supported there,
 * which is the safe failure. Add a host here when one is actually seen.
 */
const PUSH_SERVICE_HOSTS: readonly RegExp[] = [
  /^fcm\.googleapis\.com$/,
  /^[a-z0-9-]+\.google\.com$/,
  /^[a-z0-9-]+\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.push\.apple\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/,
];

export function isKnownPushServiceEndpoint(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  // Default port only, and no credentials smuggled into the authority.
  if (url.port !== "" || url.username !== "" || url.password !== "") return false;
  return PUSH_SERVICE_HOSTS.some((host) => host.test(url.hostname));
}

const base64Url = (min: number, max: number) =>
  z.string().regex(new RegExp(`^[A-Za-z0-9_-]{${min},${max}}$`));

export const pushSubscriptionSchema = z.object({
  endpoint: z.string().max(2048).refine(isKnownPushServiceEndpoint),
  keys: z.object({
    // Same bounds as the 0092 check constraints.
    p256dh: base64Url(20, 256),
    auth: base64Url(8, 128),
  }),
});

export type PushSubscriptionInput = z.infer<typeof pushSubscriptionSchema>;

/** `user_agent` is a label for the user, clipped like identity/server/devices.ts. */
export const PUSH_USER_AGENT_MAX_LENGTH = 400;
