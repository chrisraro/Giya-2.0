"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { GENERIC_FAILURE, reportThrown } from "@/features/identity/messages";

import { isMyPushSubscription, removePushSubscription, savePushSubscription } from "../actions";
import {
  currentSubscription,
  detectPushSupport,
  readPushSupportEnv,
  subscribeThisDevice,
  unsubscribeThisDevice,
} from "../client";
import {
  PUSH_BLOCKED_MESSAGE,
  PUSH_IOS_MESSAGE,
  PUSH_UNAVAILABLE_MESSAGE,
  PUSH_UNSUPPORTED_MESSAGE,
} from "../messages";

// "Push on this device", on /profile/settings (doc 41 section 5 as amended).
//
// TWO SWITCHES, AND THIS IS THE SECOND ONE. "Push notifications" above it is
// the ACCOUNT preference (`consumers.push_enabled`), re-checked by the worker
// before every send. This control is the DEVICE: whether this browser has a
// push subscription registered to this account. A push needs both.
//
// THE PROMPT RULE. `Notification.requestPermission()` is reached from exactly
// one place, the click handler below. Rendering, mounting and the effect only
// READ state (`Notification.permission`, `getSubscription()`), neither of
// which prompts. A browser-level "Block" is close to permanent, so the prompt
// is only ever the direct answer to a tap on a button that says what it does.
//
// EVERY UNAVAILABLE STATE IS A SENTENCE, never a missing section and never a
// throw: no VAPID keys or migration 0092 not applied (`vapidPublicKey` null),
// a browser without push, iOS outside an installed app, notifications blocked.

type State =
  | "checking"
  | "unavailable"
  | "unsupported"
  | "ios-needs-install"
  | "blocked"
  | "off"
  | "on";

const NOT_TURNED_ON = "Push could not be turned on for this device. Please try again.";

function container(): ServiceWorkerContainer | undefined {
  return typeof navigator === "undefined" ? undefined : navigator.serviceWorker;
}

export interface PushDeviceControlProps {
  /**
   * The server's VAPID public key, or null when push is not available in this
   * deployment (keys missing, or the table not there yet). Decided on the
   * server by `getPushAvailability`.
   */
  readonly vapidPublicKey: string | null;
}

export function PushDeviceControl({ vapidPublicKey }: PushDeviceControlProps) {
  const [state, setState] = React.useState<State>(vapidPublicKey === null ? "unavailable" : "checking");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (vapidPublicKey === null) return;
    let cancelled = false;

    async function read(): Promise<State> {
      const support = detectPushSupport(readPushSupportEnv());
      if (support !== "supported") return support;
      if (Notification.permission === "denied") return "blocked";

      const subscription = await currentSubscription(container());
      if (subscription === null) return "off";

      // Whose is it? On a shared phone the browser can still hold the previous
      // account's subscription. That is not this account's choice, and while
      // it lives, that account's notifications would keep arriving here - so
      // it is removed from the browser rather than adopted.
      if (await isMyPushSubscription(subscription.endpoint)) return "on";
      await subscription.unsubscribe().catch(() => false);
      return "off";
    }

    read()
      .then((next) => {
        if (!cancelled) setState(next);
      })
      .catch(() => {
        // Reading state must never break the settings screen. "off" still
        // offers the button, whose own failures are reported.
        if (!cancelled) setState("off");
      });

    return () => {
      cancelled = true;
    };
  }, [vapidPublicKey]);

  async function turnOn(): Promise<void> {
    if (busy || vapidPublicKey === null) return;
    setBusy(true);
    setError(null);

    try {
      // THE ONE PLACE THE PERMISSION PROMPT CAN COME FROM.
      const result = await subscribeThisDevice({
        container: container(),
        requestPermission: () => Notification.requestPermission(),
        publicKey: vapidPublicKey,
      });

      if (result.status === "blocked") {
        setState("blocked");
        return;
      }
      if (result.status === "dismissed") return;
      if (result.status !== "subscribed") {
        setError(NOT_TURNED_ON);
        return;
      }

      const saved = await savePushSubscription(result.subscription);
      if (!saved.ok) {
        // A browser subscription with no row behind it would read as "on" at
        // the next visit while nothing could ever be sent to it.
        await unsubscribeThisDevice(container());
        setError(saved.message || GENERIC_FAILURE);
        return;
      }
      setState("on");
    } catch (thrown) {
      await unsubscribeThisDevice(container());
      setError(reportThrown("turn on push threw", thrown));
    } finally {
      setBusy(false);
    }
  }

  async function turnOff(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);

    try {
      // The browser first: once it is unsubscribed nothing can arrive here,
      // whatever happens to the row (the worker deletes a row whose endpoint
      // answers 404/410).
      const endpoint = await unsubscribeThisDevice(container());
      setState("off");
      if (endpoint !== null) await removePushSubscription(endpoint);
    } catch (thrown) {
      reportThrown("turn off push threw", thrown);
    } finally {
      setBusy(false);
    }
  }

  const sentence: Partial<Record<State, string>> = {
    unavailable: PUSH_UNAVAILABLE_MESSAGE,
    unsupported: PUSH_UNSUPPORTED_MESSAGE,
    "ios-needs-install": PUSH_IOS_MESSAGE,
    blocked: PUSH_BLOCKED_MESSAGE,
    off: "Get an alert on this device when a receipt is approved or needs another look.",
    on: "Push is on for this device.",
  };

  return (
    <section className="mt-8 flex flex-col gap-3" aria-labelledby="push-device-heading">
      <h2 id="push-device-heading" className="text-title-m text-on-surface">
        Push on this device
      </h2>

      <div className="flex flex-col gap-3 rounded-md3-md border border-outline-variant bg-surface-container p-4">
        {/* aria-live so the change from "off" to "on" is announced, not just drawn. */}
        <p className="text-body-m text-on-surface" aria-live="polite">
          {state === "checking" ? "Checking this device..." : sentence[state]}
        </p>

        {state === "off" || state === "on" ? (
          <p className="text-body-s text-on-surface-variant">
            This is for this browser only, and it follows the Push notifications setting above: if
            that is off, nothing is sent.
          </p>
        ) : null}

        {error !== null ? (
          <p role="alert" className="text-body-s text-error">
            {error}
          </p>
        ) : null}

        {state === "off" ? (
          <Button type="button" variant="tonal" size="touch" className="w-full" disabled={busy} onClick={() => void turnOn()}>
            Turn on push for this device
          </Button>
        ) : null}

        {state === "on" ? (
          <Button type="button" variant="outlined" size="touch" className="w-full" disabled={busy} onClick={() => void turnOff()}>
            Turn off push for this device
          </Button>
        ) : null}
      </div>
    </section>
  );
}
