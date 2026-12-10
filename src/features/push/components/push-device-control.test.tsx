import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The push opt-in control on /profile/settings.
//
// The rule this file exists for: THE PERMISSION PROMPT APPEARS ONLY AFTER THE
// USER TAPS. A browser "Block" is close to permanent, so rendering this control
// must never reach `subscribeThisDevice` (the one function that asks). The
// rest is the degraded states, each of which has to be a sentence and never a
// throw: no VAPID keys or no migration, an unsupported browser, iOS in a tab,
// notifications blocked.

const client = vi.hoisted(() => ({
  readPushSupportEnv: vi.fn(() => ({})),
  detectPushSupport: vi.fn(() => "supported"),
  currentSubscription: vi.fn(async (): Promise<{ endpoint: string; unsubscribe: () => Promise<boolean> } | null> => null),
  subscribeThisDevice: vi.fn(),
  unsubscribeThisDevice: vi.fn(async () => "https://fcm.googleapis.com/fcm/send/abc"),
}));
vi.mock("../client", () => client);

const actions = vi.hoisted(() => ({
  savePushSubscription: vi.fn(),
  removePushSubscription: vi.fn(),
  isMyPushSubscription: vi.fn(),
}));
vi.mock("../actions", () => actions);

const { PushDeviceControl } = await import("./push-device-control");

const KEY = "B".repeat(87);
const SUBSCRIPTION = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: "p", auth: "a" } };

function setPermission(value: NotificationPermission): void {
  vi.stubGlobal("Notification", { permission: value, requestPermission: vi.fn(async () => "granted") });
}

const turnOn = () => screen.findByRole("button", { name: "Turn on push for this device" });
const turnOff = () => screen.findByRole("button", { name: "Turn off push for this device" });

beforeEach(() => {
  vi.clearAllMocks();
  setPermission("default");
  client.detectPushSupport.mockReturnValue("supported");
  client.currentSubscription.mockResolvedValue(null);
  client.subscribeThisDevice.mockResolvedValue({ status: "subscribed", subscription: SUBSCRIPTION });
  client.unsubscribeThisDevice.mockResolvedValue(SUBSCRIPTION.endpoint);
  actions.savePushSubscription.mockResolvedValue({ ok: true });
  actions.removePushSubscription.mockResolvedValue({ ok: true });
  actions.isMyPushSubscription.mockResolvedValue(true);
});

afterEach(() => vi.unstubAllGlobals());

describe("PushDeviceControl: degraded states", () => {
  it("CRITICAL: says 'not available yet' when the server has no VAPID keys or no table", async () => {
    render(<PushDeviceControl vapidPublicKey={null} />);

    expect(screen.getByText("Push notifications are not available yet.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    // Nothing about the browser is even looked at.
    expect(client.currentSubscription).not.toHaveBeenCalled();
  });

  it("says so on a browser without push", async () => {
    client.detectPushSupport.mockReturnValue("unsupported");
    render(<PushDeviceControl vapidPublicKey={KEY} />);

    expect(await screen.findByText("This browser does not support push notifications.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("CRITICAL: on iOS in a browser tab, says in one sentence that Giya must be installed", async () => {
    client.detectPushSupport.mockReturnValue("ios-needs-install");
    render(<PushDeviceControl vapidPublicKey={KEY} />);

    expect(
      await screen.findByText(
        "On iPhone and iPad, push notifications work only after you add Giya to your Home Screen, on iOS 16.4 or later.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("explains a browser-level block instead of offering a button that cannot work", async () => {
    setPermission("denied");
    render(<PushDeviceControl vapidPublicKey={KEY} />);

    expect(await screen.findByText(/Notifications are blocked for Giya in this browser/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("PushDeviceControl: turning push on", () => {
  it("CRITICAL: rendering never asks for permission or subscribes", async () => {
    render(<PushDeviceControl vapidPublicKey={KEY} />);
    await turnOn();

    expect(client.subscribeThisDevice).not.toHaveBeenCalled();
    expect(Notification.requestPermission).not.toHaveBeenCalled();
    expect(actions.savePushSubscription).not.toHaveBeenCalled();
  });

  it("CRITICAL: a tap subscribes with the server's key, stores the subscription and shows on", async () => {
    render(<PushDeviceControl vapidPublicKey={KEY} />);
    fireEvent.click(await turnOn());

    await turnOff();
    expect(client.subscribeThisDevice).toHaveBeenCalledWith(expect.objectContaining({ publicKey: KEY }));
    expect(actions.savePushSubscription).toHaveBeenCalledWith(SUBSCRIPTION);
    expect(screen.getByText("Push is on for this device.")).toBeInTheDocument();
  });

  it("CRITICAL: if the server cannot store it, the browser is unsubscribed again and it stays off", async () => {
    actions.savePushSubscription.mockResolvedValue({ ok: false, message: "Push notifications are not available yet." });
    render(<PushDeviceControl vapidPublicKey={KEY} />);
    fireEvent.click(await turnOn());

    expect(await screen.findByRole("alert")).toHaveTextContent("Push notifications are not available yet.");
    expect(client.unsubscribeThisDevice).toHaveBeenCalledTimes(1);
    expect(await turnOn()).toBeInTheDocument();
  });

  it("shows the blocked explanation when the user chooses Block at the prompt", async () => {
    client.subscribeThisDevice.mockResolvedValue({ status: "blocked" });
    render(<PushDeviceControl vapidPublicKey={KEY} />);
    fireEvent.click(await turnOn());

    expect(await screen.findByText(/Notifications are blocked for Giya in this browser/)).toBeInTheDocument();
    expect(actions.savePushSubscription).not.toHaveBeenCalled();
  });

  it("stays off, quietly, when the prompt is dismissed", async () => {
    client.subscribeThisDevice.mockResolvedValue({ status: "dismissed" });
    render(<PushDeviceControl vapidPublicKey={KEY} />);
    fireEvent.click(await turnOn());

    await waitFor(() => expect(client.subscribeThisDevice).toHaveBeenCalled());
    expect(await turnOn()).toBeEnabled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each(["no-worker", "failed"] as const)("says it could not be turned on when subscribing is %s", async (status) => {
    client.subscribeThisDevice.mockResolvedValue({ status });
    render(<PushDeviceControl vapidPublicKey={KEY} />);
    fireEvent.click(await turnOn());

    expect(await screen.findByRole("alert")).toHaveTextContent(/could not be turned on/i);
  });

  it("contains a throw from the server action", async () => {
    actions.savePushSubscription.mockRejectedValue(new Error("network"));
    render(<PushDeviceControl vapidPublicKey={KEY} />);
    fireEvent.click(await turnOn());

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(await turnOn()).toBeEnabled();
  });
});

describe("PushDeviceControl: an existing subscription", () => {
  const existing = () => ({ endpoint: SUBSCRIPTION.endpoint, unsubscribe: vi.fn(async () => true) });

  it("shows on when this browser's subscription belongs to this account", async () => {
    setPermission("granted");
    client.currentSubscription.mockResolvedValue(existing());
    render(<PushDeviceControl vapidPublicKey={KEY} />);

    expect(await turnOff()).toBeInTheDocument();
    expect(actions.isMyPushSubscription).toHaveBeenCalledWith(SUBSCRIPTION.endpoint);
  });

  it("CRITICAL: a subscription left by another account is removed from the browser, and shown as off", async () => {
    // A shared phone: the previous consumer's subscription is still in the
    // browser. Showing "on" would be a choice this account never made, and
    // leaving it would keep their notifications arriving here.
    setPermission("granted");
    const stale = existing();
    client.currentSubscription.mockResolvedValue(stale);
    actions.isMyPushSubscription.mockResolvedValue(false);
    render(<PushDeviceControl vapidPublicKey={KEY} />);

    expect(await turnOn()).toBeInTheDocument();
    expect(stale.unsubscribe).toHaveBeenCalledTimes(1);
    expect(actions.savePushSubscription).not.toHaveBeenCalled();
  });

  it("CRITICAL: Turn off unsubscribes the browser and deletes the row", async () => {
    setPermission("granted");
    client.currentSubscription.mockResolvedValue(existing());
    render(<PushDeviceControl vapidPublicKey={KEY} />);
    fireEvent.click(await turnOff());

    expect(await turnOn()).toBeInTheDocument();
    expect(client.unsubscribeThisDevice).toHaveBeenCalledTimes(1);
    expect(actions.removePushSubscription).toHaveBeenCalledWith(SUBSCRIPTION.endpoint);
  });

  it("is off in the UI even if the row could not be deleted: the browser is unsubscribed", async () => {
    setPermission("granted");
    client.currentSubscription.mockResolvedValue(existing());
    actions.removePushSubscription.mockRejectedValue(new Error("network"));
    render(<PushDeviceControl vapidPublicKey={KEY} />);
    fireEvent.click(await turnOff());

    expect(await turnOn()).toBeInTheDocument();
  });
});
