import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { kindPushes, notificationRoute } from "@/features/notifications/kinds";
import { jobLogger, type Logger } from "@/lib/log";
import { sendWebPush, type PushMessage, type PushSendResult, type PushTarget } from "@/lib/push/send";
import type { Database } from "@/lib/supabase/types";

import type { NotifyPushPayload } from "./schemas";

// =============================================================================
// The `notify.push` worker body (doc 39 registry; doc 41 section 5 as amended
// 2026-12-10: standard Web Push with VAPID, not FCM).
// =============================================================================
//
// Invoked by src/app/api/jobs/notify.push/route.ts after the QStash signature,
// the Zod parse and the job claim. Same contract as ./email.ts: it never
// throws, it sends only rows still `pending`, and its result tells the route
// whether another delivery could help.
//
// THE IDEMPOTENCY UNIT IS (notification, subscription), not the job and not
// the row. One notification fans out to every browser the consumer subscribed,
// and a delivery that reached two of three devices before failing must, on the
// retry, reach exactly the third. So before each send the worker CLAIMS a row
// in `push_deliveries` (0092), whose primary key is that pair:
//
//   claim succeeds        -> send
//   claim hits 23505      -> an earlier attempt took this device; do not send
//   claim cannot be made  -> do not send (see AT MOST ONCE below)
//   send fails, retryable -> release the claim, leave the row pending
//   push service says the subscription is gone (404/410)
//                         -> delete the subscription (the claim cascades)
//
// AT MOST ONCE, deliberately. Claim-then-send means a crash between the two
// loses that one push. The other order would mean a crash between them sends
// it twice, to a lock screen. Losing a push is cheap by design: every push has
// an inbox sibling row (kinds.ts), so nothing exists only as a push.
//
// PREFERENCES ARE RE-CHECKED HERE, at send time (doc 30 section 5.5), not in
// the fan-out: a consumer who turned push off, or was suspended, between the
// raise and the send is not notified.

export interface NotifyPushDeps {
  readonly supabase: SupabaseClient<Database>;
  /** Injected by tests. Defaults to the real VAPID-signed sender. */
  readonly send?: (target: PushTarget, message: PushMessage) => Promise<PushSendResult>;
}

export interface NotifyPushResult {
  readonly sent: number;
  readonly skipped: number;
  readonly failedTerminal: number;
  readonly failedRetryable: number;
}

interface NotificationRow {
  id: string;
  user_id: string;
  kind: string;
  channel: string;
  status: string;
  title: string;
  body: string;
  data: unknown;
}

interface SubscriptionRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

const NOTIFICATION_COLUMNS = "id, user_id, kind, channel, status, title, body, data";
const SUBSCRIPTION_COLUMNS = "id, endpoint, p256dh, auth";

const UNIQUE_VIOLATION = "23505";

/** Where a push with no usable deep link opens: the inbox, which has the row. */
const FALLBACK_ROUTE = "/notifications";

type RowOutcome = "sent" | "skipped" | "terminal" | "retryable";

export async function runNotifyPush(
  payload: NotifyPushPayload,
  deps: NotifyPushDeps,
): Promise<NotifyPushResult> {
  const { supabase } = deps;
  const send = deps.send ?? ((target, message) => sendWebPush(target, message));
  const log = jobLogger(payload.job_id).with({ worker: "notify.push" });

  const { data: rows, error } = await supabase
    .from("notifications")
    .select(NOTIFICATION_COLUMNS)
    .in("id", payload.notification_ids)
    .eq("channel", "push")
    .eq("status", "pending")
    .returns<NotificationRow[]>();

  if (error !== null) {
    log.error("could not read the batch", { err: error, requested: payload.notification_ids.length });
    return { sent: 0, skipped: 0, failedTerminal: 0, failedRetryable: payload.notification_ids.length };
  }

  const found = rows ?? [];
  let sent = 0;
  // Ids that are not push rows, not pending, or simply absent: nothing to do.
  let skipped = payload.notification_ids.length - found.length;
  let failedTerminal = 0;
  let failedRetryable = 0;

  for (const row of found) {
    let outcome: RowOutcome;
    try {
      outcome = await deliver(row, { supabase, send, log });
    } catch (thrown) {
      log.error("unexpected failure delivering a row", { err: thrown, notification_id: row.id });
      outcome = "retryable";
    }
    if (outcome === "sent") sent += 1;
    else if (outcome === "skipped") skipped += 1;
    else if (outcome === "terminal") failedTerminal += 1;
    else failedRetryable += 1;
  }

  log.info("batch complete", {
    requested: payload.notification_ids.length,
    sent,
    skipped,
    terminal: failedTerminal,
    retryable: failedRetryable,
  });

  return { sent, skipped, failedTerminal, failedRetryable };
}

interface DeliverDeps {
  readonly supabase: SupabaseClient<Database>;
  readonly send: (target: PushTarget, message: PushMessage) => Promise<PushSendResult>;
  readonly log: Logger;
}

async function deliver(row: NotificationRow, deps: DeliverDeps): Promise<RowOutcome> {
  // The registry is the allowlist. A row of another kind should never have
  // been raised on this channel; refusing here means a mistake upstream cannot
  // turn into a marketing push.
  if (!kindPushes(row.kind)) {
    await markRow(deps, row.id, "failed", "kind is not delivered by push");
    return "skipped";
  }

  const suppression = await suppressionReason(deps, row.user_id);
  if (suppression !== null) {
    await markRow(deps, row.id, "failed", suppression);
    return "skipped";
  }

  const { data: subscriptions, error } = await deps.supabase
    .from("push_subscriptions")
    .select(SUBSCRIPTION_COLUMNS)
    .eq("user_id", row.user_id)
    .returns<SubscriptionRow[]>();

  if (error !== null) {
    // Includes "the table does not exist yet". Retryable: the row is untouched.
    deps.log.error("could not read push subscriptions", { err: error, user_id: row.user_id });
    return "retryable";
  }
  if ((subscriptions ?? []).length === 0) {
    await markRow(deps, row.id, "failed", "no push subscriptions");
    return "skipped";
  }

  const message: PushMessage = {
    notificationId: row.id,
    title: row.title,
    body: row.body,
    // `notificationRoute` accepts only a same-origin absolute path.
    route: notificationRoute(row.data) ?? FALLBACK_ROUTE,
  };

  let delivered = 0;
  let retryable = 0;
  let firstFailure: string | null = null;

  for (const subscription of subscriptions ?? []) {
    const result = await deliverToSubscription(row.id, subscription, message, deps);
    if (result === "delivered") delivered += 1;
    else if (result === "retryable") retryable += 1;
    else firstFailure ??= result.reason;
  }

  if (retryable > 0) {
    // Left pending. Devices already reached hold their ledger rows, so the
    // next delivery of this job reaches only the ones that were missed.
    return "retryable";
  }
  if (delivered > 0) {
    await markRow(deps, row.id, "sent", null);
    return "sent";
  }
  await markRow(deps, row.id, "failed", firstFailure ?? "no device could be reached");
  return "terminal";
}

type SubscriptionOutcome = "delivered" | "retryable" | { readonly reason: string };

async function deliverToSubscription(
  notificationId: string,
  subscription: SubscriptionRow,
  message: PushMessage,
  deps: DeliverDeps,
): Promise<SubscriptionOutcome> {
  const { error: claimError } = await deps.supabase
    .from("push_deliveries")
    .insert({ notification_id: notificationId, subscription_id: subscription.id });

  if (claimError !== null) {
    // An earlier attempt already took responsibility for this device.
    if (claimError.code === UNIQUE_VIOLATION) return "delivered";
    deps.log.error("could not claim a push delivery; not sending", {
      err: claimError,
      notification_id: notificationId,
    });
    return "retryable";
  }

  let result: PushSendResult;
  try {
    result = await deps.send(
      { endpoint: subscription.endpoint, p256dh: subscription.p256dh, auth: subscription.auth },
      message,
    );
  } catch (thrown) {
    deps.log.error("the push sender threw", { err: thrown, notification_id: notificationId });
    result = { ok: false, gone: false, retryable: true, reason: "the push sender failed" };
  }

  if (result.ok) return "delivered";

  if (result.gone) {
    // The browser unsubscribed, the user cleared site data, or the
    // subscription expired. It will never work again, so it goes; the ledger
    // row goes with it (on delete cascade).
    const { error } = await deps.supabase.from("push_subscriptions").delete().eq("id", subscription.id);
    if (error !== null) {
      deps.log.error("could not delete a gone push subscription", {
        err: error,
        subscription_id: subscription.id,
      });
    }
    return { reason: result.reason };
  }

  if (result.retryable) {
    // Release the claim so the next delivery of the job may try this device.
    const { error } = await deps.supabase
      .from("push_deliveries")
      .delete()
      .eq("notification_id", notificationId)
      .eq("subscription_id", subscription.id);
    if (error !== null) {
      // The claim stays, so this device will not be retried. That is the
      // at-most-once direction, and the inbox row still has the message.
      deps.log.error("could not release a push delivery claim", {
        err: error,
        notification_id: notificationId,
      });
    }
    deps.log.warn("retryable push failure; row left pending", {
      notification_id: notificationId,
      subscription_id: subscription.id,
      reason: result.reason,
    });
    return "retryable";
  }

  // Terminal and not gone (400, 401, 403, 413...). The claim stays: another
  // attempt would send the same bytes with the same keys.
  return { reason: result.reason };
}

/**
 * Why this recipient must not be pushed to right now, or null.
 *
 * Fails CLOSED: a preference that cannot be read is treated as "off". The
 * alternative is sending to someone who said no because a read timed out.
 */
async function suppressionReason(deps: DeliverDeps, userId: string): Promise<string | null> {
  const { data, error } = await deps.supabase
    .from("profiles")
    .select("is_suspended, consumers(push_enabled)")
    .eq("id", userId)
    .maybeSingle<{ is_suspended: boolean; consumers: { push_enabled: boolean } | null }>();

  if (error !== null) {
    deps.log.error("could not read preferences; failing closed", { err: error, user_id: userId });
    return "preferences unreadable";
  }
  if (data === null) return "no profile";
  if (data.is_suspended) return "recipient is suspended";
  // Every push kind is consumer-facing (kinds.ts), so no consumer row means
  // there is no preference to honour and nobody this was meant for.
  if (data.consumers === null) return "recipient is not a consumer";
  if (!data.consumers.push_enabled) return "recipient has push turned off";
  return null;
}

async function markRow(
  deps: DeliverDeps,
  notificationId: string,
  status: "sent" | "failed",
  error: string | null,
): Promise<void> {
  const { error: updateError } = await deps.supabase
    .from("notifications")
    .update({ status, sent_at: status === "sent" ? new Date().toISOString() : null, error })
    .eq("id", notificationId)
    // Only a row still pending: a concurrent invocation's outcome stands.
    .eq("status", "pending");

  if (updateError !== null) {
    deps.log.error("could not record the outcome on the row", {
      err: updateError,
      notification_id: notificationId,
      status,
    });
  }
}
