import "server-only";

import webpush from "web-push";

import { readPushConfig, type PushConfig } from "./config";

// One Web Push send (RFC 8030), VAPID-signed (RFC 8292), payload encrypted to
// the subscription's keys (RFC 8291) by the `web-push` package.
//
// THIS FILE IS THE SWAP POINT. Docs 39/41/42 originally chose Firebase Cloud
// Messaging; this build uses standard Web Push because it needs no third-party
// account (doc 41 section 5, 2026-12-10 amendment). Everything above this
// module - the worker, the job route, the fan-out - speaks only `PushTarget`,
// `PushMessage` and `PushSendResult`, so moving to FCM later means replacing
// this file and the subscription storage, not the pipeline.
//
// The same shape as src/lib/email/send.ts: never throws, and the result says
// whether another attempt could help.

/** A stored browser subscription: where to send, and the keys to encrypt to. */
export interface PushTarget {
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
}

/**
 * What a push says. EXACTLY the in-app notification's title and body, plus the
 * in-app route it opens: a push appears on a lock screen, so it must never say
 * more than the inbox row it mirrors.
 */
export interface PushMessage {
  /** The `notifications.id` of the push-channel row. */
  readonly notificationId: string;
  readonly title: string;
  readonly body: string;
  /** Same-origin path, already validated by `notificationRoute`. */
  readonly route: string;
}

export type PushSendResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      /** 404/410: the push service says this subscription no longer exists. */
      readonly gone: boolean;
      readonly retryable: boolean;
      /** Never contains the endpoint, which is a capability URL. */
      readonly reason: string;
    };

type Transport = (
  subscription: webpush.PushSubscription,
  payload: string,
  options: webpush.RequestOptions,
) => Promise<unknown>;

/**
 * A day. A push that could not be delivered within one (phone off, no signal)
 * is dropped by the push service instead of arriving stale; the in-app row is
 * still there.
 */
const TTL_SECONDS = 24 * 60 * 60;

const SEND_TIMEOUT_MS = 10_000;

export function buildPushRequest(
  target: PushTarget,
  message: PushMessage,
  config: PushConfig,
): {
  subscription: webpush.PushSubscription;
  payload: string;
  options: webpush.RequestOptions;
} {
  return {
    subscription: { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
    payload: JSON.stringify({
      title: message.title,
      body: message.body,
      // The worker shows it with this tag, so a duplicate replaces, not stacks.
      tag: message.notificationId,
      data: { route: message.route, notification_id: message.notificationId },
    }),
    options: {
      vapidDetails: {
        subject: config.subject,
        publicKey: config.publicKey,
        privateKey: config.privateKey,
      },
      TTL: TTL_SECONDS,
      urgency: "normal",
      // RFC 8030 section 5.4: at most 32 URL-safe characters. A UUID without
      // its dashes is exactly 32. Same topic = the push service keeps only the
      // newest undelivered copy.
      topic: message.notificationId.replaceAll("-", "").slice(0, 32),
      timeout: SEND_TIMEOUT_MS,
    },
  };
}

function statusOf(error: unknown): number | null {
  if (typeof error !== "object" || error === null) return null;
  const status = (error as { statusCode?: unknown }).statusCode;
  return typeof status === "number" ? status : null;
}

export async function sendWebPush(
  target: PushTarget,
  message: PushMessage,
  deps: { readonly config?: PushConfig | null; readonly transport?: Transport } = {},
): Promise<PushSendResult> {
  const config = deps.config === undefined ? readPushConfig() : deps.config;
  if (config === null) {
    return { ok: false, gone: false, retryable: false, reason: "push is not configured" };
  }

  const transport: Transport =
    deps.transport ?? ((subscription, payload, options) => webpush.sendNotification(subscription, payload, options));

  try {
    const request = buildPushRequest(target, message, config);
    await transport(request.subscription, request.payload, request.options);
    return { ok: true };
  } catch (error) {
    const status = statusOf(error);

    if (status === null) {
      // No HTTP answer. Either the network failed (worth another attempt) or
      // the library refused the subscription's keys before sending anything
      // (never worth one). web-push reports the second as a plain Error whose
      // message names the subscription.
      const refused = error instanceof Error && /subscription|p256dh|auth/i.test(error.message);
      return refused
        ? { ok: false, gone: false, retryable: false, reason: "the stored subscription is malformed" }
        : { ok: false, gone: false, retryable: true, reason: "the push service could not be reached" };
    }

    const reason = `the push service answered ${status}`;
    if (status === 404 || status === 410) return { ok: false, gone: true, retryable: false, reason };
    if (status === 429 || status === 408 || status >= 500) {
      return { ok: false, gone: false, retryable: true, reason };
    }
    return { ok: false, gone: false, retryable: false, reason };
  }
}
