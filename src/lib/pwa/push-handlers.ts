// What the service worker does with a push, and with a tap on the notification
// (doc 41 section 5 as amended). Pure decisions with the worker's globals
// passed in, so they run in an ordinary test; src/app/sw.ts only wires them.
//
// The payload is produced by src/lib/push/send.ts and is authentic in the sense
// that only the holder of the VAPID private key can send to a subscription.
// It is still treated as UNTRUSTED here, for the same reason
// `notificationRoute` treats `notifications.data` as untrusted: the cost of
// being wrong is a notification the user trusts opening somewhere else.

/** Where a push with no usable route opens: the inbox, which has the row. */
export const FALLBACK_PUSH_ROUTE = "/notifications";

const TITLE_MAX = 120;
const BODY_MAX = 600;

const GENERIC_TITLE = "Giya";
const GENERIC_BODY = "You have a new notification.";

/** The portals are outside the worker's concern (doc 41 preamble). */
const PORTAL_PREFIXES = ["/business", "/admin"] as const;

/**
 * A route a notification may open: an absolute PATH on this origin, in the
 * consumer app. Anything else is the inbox.
 *
 * Checked twice on purpose - by shape (one leading slash, not two, no
 * backslash) and by resolution (the URL it resolves to must still be on
 * `origin`) - because each catches inputs the other is easy to get wrong for.
 */
export function safePushRoute(route: unknown, origin: string): string {
  if (typeof route !== "string") return FALLBACK_PUSH_ROUTE;
  if (!route.startsWith("/") || route.startsWith("//") || route.includes("\\")) {
    return FALLBACK_PUSH_ROUTE;
  }
  let resolved: URL;
  try {
    resolved = new URL(route, origin);
  } catch {
    return FALLBACK_PUSH_ROUTE;
  }
  if (resolved.origin !== origin) return FALLBACK_PUSH_ROUTE;
  if (PORTAL_PREFIXES.some((prefix) => resolved.pathname === prefix || resolved.pathname.startsWith(`${prefix}/`))) {
    return FALLBACK_PUSH_ROUTE;
  }
  return `${resolved.pathname}${resolved.search}`;
}

export interface ShownNotification {
  readonly title: string;
  readonly options: {
    readonly body: string;
    readonly tag?: string;
    readonly icon: string;
    readonly badge: string;
    readonly data: { readonly route: string };
  };
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return trimmed.length <= max ? trimmed : trimmed.slice(0, max);
}

/**
 * What to show for a push payload (already JSON-parsed, or whatever it was).
 *
 * TOTAL: it always answers something showable. A subscription is created with
 * `userVisibleOnly: true`, which is a promise that every push produces a
 * notification; Chrome shows its own "this site has been updated in the
 * background" for one that does not and may revoke the subscription.
 */
export function notificationFromPush(payload: unknown, origin: string): ShownNotification {
  const record =
    typeof payload === "object" && payload !== null && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};
  const data =
    typeof record.data === "object" && record.data !== null
      ? (record.data as Record<string, unknown>)
      : {};

  const title = text(record.title, TITLE_MAX);
  const body = text(record.body, BODY_MAX);
  const readable = title !== null && body !== null;
  // The server sends the notification id: same id, same tag, so a duplicate
  // delivery replaces the first notification instead of stacking beside it.
  const tag = text(record.tag, 64);

  return {
    title: readable ? title : GENERIC_TITLE,
    options: {
      body: readable ? body : GENERIC_BODY,
      ...(tag === null ? {} : { tag }),
      icon: "/brand/icon-192.png",
      badge: "/brand/icon-monochrome-192.png",
      data: { route: readable ? safePushRoute(data.route, origin) : FALLBACK_PUSH_ROUTE },
    },
  };
}

interface WindowClientLike {
  readonly url: string;
  focus(): Promise<unknown>;
  navigate(url: string): Promise<unknown>;
}

export interface NotificationClickDeps {
  readonly origin: string;
  readonly clients: {
    matchAll(options: { type: "window"; includeUncontrolled: boolean }): Promise<WindowClientLike[]>;
    openWindow(url: string): Promise<unknown>;
  };
}

/**
 * A tap on a notification: bring an open Giya window to the route, or open one.
 *
 * `route` comes back out of `notification.data`, which this worker wrote a
 * moment ago - and is validated AGAIN, because "we wrote it" is exactly the
 * assumption an open redirect is made of. Never throws.
 */
export async function openNotificationTarget(route: unknown, deps: NotificationClickDeps): Promise<void> {
  const url = `${deps.origin}${safePushRoute(route, deps.origin)}`;

  try {
    const windows = await deps.clients.matchAll({ type: "window", includeUncontrolled: true });
    const open = windows.find((candidate) => {
      try {
        return new URL(candidate.url).origin === deps.origin;
      } catch {
        return false;
      }
    });

    if (open !== undefined) {
      try {
        // A hard navigation, deliberately: it needs no listener in the page,
        // and it lands on a server-rendered route with fresh data.
        await open.navigate(url);
        await open.focus();
        return;
      } catch {
        // Not controlled by this worker (or gone). Fall through to a new window.
      }
    }

    await deps.clients.openWindow(url);
  } catch {
    // Nothing useful to do from a worker with no UI; the inbox row is still there.
  }
}
