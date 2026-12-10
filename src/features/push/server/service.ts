import "server-only";

import type { PushConfig } from "@/lib/push/config";

import {
  PUSH_USER_AGENT_MAX_LENGTH,
  isKnownPushServiceEndpoint,
  pushSubscriptionSchema,
} from "../schemas";

// The rules of push subscription storage (doc 41 section 5 as amended;
// migration 0092). The database access is in ./repo.ts and arrives here as
// `deps`, so every rule below is testable without a database.

export interface PushServiceDeps {
  /** VAPID keys, or null when this deployment has none. */
  readonly config: PushConfig | null;
  /** Can the caller's own session read `push_subscriptions`? False before 0092. */
  probe(): Promise<boolean>;
  /** Insert, or MOVE the endpoint to this user if another account held it. */
  upsert(row: {
    userId: string;
    endpoint: string;
    p256dh: string;
    auth: string;
    userAgent: string | null;
  }): Promise<boolean>;
  remove(row: { userId: string; endpoint: string }): Promise<boolean>;
  owns(row: { userId: string; endpoint: string }): Promise<boolean>;
}

export type PushAvailability =
  | { readonly available: true; readonly publicKey: string }
  | { readonly available: false };

/**
 * Whether the opt-in control may offer push at all.
 *
 * Two independent switches, both of which start OFF in a fresh deployment: the
 * VAPID keys (env) and the table (migration 0092). Either missing means the
 * control says "not available yet". Never throws.
 */
export async function getPushAvailability(deps: PushServiceDeps): Promise<PushAvailability> {
  if (deps.config === null) return { available: false };
  try {
    if (!(await deps.probe())) return { available: false };
  } catch {
    return { available: false };
  }
  // The public key only. It is public by design: the browser needs it to
  // subscribe, and it is what ties a subscription to this server.
  return { available: true, publicKey: deps.config.publicKey };
}

export type PushWriteResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "unavailable" | "invalid" | "failed" };

export async function registerSubscription(
  deps: PushServiceDeps,
  args: { userId: string; input: unknown; userAgent: string | null },
): Promise<PushWriteResult> {
  if (deps.config === null) return { ok: false, reason: "unavailable" };

  const parsed = pushSubscriptionSchema.safeParse(args.input);
  if (!parsed.success) return { ok: false, reason: "invalid" };

  const stored = await deps.upsert({
    userId: args.userId,
    endpoint: parsed.data.endpoint,
    p256dh: parsed.data.keys.p256dh,
    auth: parsed.data.keys.auth,
    userAgent: args.userAgent === null ? null : args.userAgent.slice(0, PUSH_USER_AGENT_MAX_LENGTH),
  });

  // The usual reason a write does not land is that 0092 is not applied yet.
  return stored ? { ok: true } : { ok: false, reason: "unavailable" };
}

/**
 * Turning push OFF for one device. Deliberately does not look at `config`: a
 * deployment whose keys were removed must still let people delete their rows.
 */
export async function removeSubscription(
  deps: PushServiceDeps,
  args: { userId: string; endpoint: unknown },
): Promise<PushWriteResult> {
  if (typeof args.endpoint !== "string" || !isKnownPushServiceEndpoint(args.endpoint)) {
    return { ok: false, reason: "invalid" };
  }
  const removed = await deps.remove({ userId: args.userId, endpoint: args.endpoint });
  return removed ? { ok: true } : { ok: false, reason: "failed" };
}

/**
 * Is the subscription this browser holds registered to THIS user?
 *
 * The settings control asks before showing "on": on a shared phone the browser
 * can still hold the previous account's subscription, and showing that as this
 * account's choice would be a preference nobody made.
 */
export async function checkOwnSubscription(
  deps: PushServiceDeps,
  args: { userId: string; endpoint: unknown },
): Promise<boolean> {
  if (typeof args.endpoint !== "string" || !isKnownPushServiceEndpoint(args.endpoint)) return false;
  try {
    return await deps.owns({ userId: args.userId, endpoint: args.endpoint });
  } catch {
    return false;
  }
}
