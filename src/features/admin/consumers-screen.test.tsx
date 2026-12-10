import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  suspend: vi.fn(),
  unsuspend: vi.fn(),
  adjust: vi.fn(),
  refresh: vi.fn(),
}));

// The EXISTING ladder actions: this screen reuses them and must not grow its own.
vi.mock("./actions", () => ({
  suspendAction: mocks.suspend,
  unsuspendAction: mocks.unsuspend,
}));
vi.mock("./points-adjust-actions", () => ({ adjustPointsAction: mocks.adjust }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));

import { AdminConsumersScreen } from "./consumers-screen";
import type { AdminConsumerItem } from "./types";

const ANA: AdminConsumerItem = {
  profileId: "11111111-1111-4111-8111-111111111111",
  displayName: "Ana Reyes",
  email: "ana@example.com",
  cityName: "Naga City",
  joinedAt: "2026-07-02T00:00:00.000Z",
  isSuspended: false,
  suspendedReason: null,
  pointsBusinesses: [{ businessId: "c-1", businessName: "Cafe Uno", pointsBalance: 350 }],
};

const BEN: AdminConsumerItem = {
  profileId: "22222222-2222-4222-8222-222222222222",
  displayName: "Ben Cruz",
  email: null,
  cityName: null,
  joinedAt: "2026-07-01T00:00:00.000Z",
  isSuspended: true,
  suspendedReason: "ring of duplicate receipts",
  pointsBusinesses: [],
};

const REASON = "matched a receipt submitted at another business";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("AdminConsumersScreen", () => {
  it("shows name, email, city, joined date and suspension state for each consumer", () => {
    render(<AdminConsumersScreen items={[ANA, BEN]} query={null} tooShort={false} canAct />);

    const ana = screen.getByRole("listitem", { name: "Ana Reyes" });
    expect(within(ana).getByText("ana@example.com")).toBeInTheDocument();
    expect(within(ana).getByText("Naga City")).toBeInTheDocument();
    expect(within(ana).getByText("2026-07-02")).toBeInTheDocument();
    expect(within(ana).getByText("Active")).toBeInTheDocument();

    const ben = screen.getByRole("listitem", { name: "Ben Cruz" });
    expect(within(ben).getByText("Suspended")).toBeInTheDocument();
    expect(within(ben).getByText("ring of duplicate receipts")).toBeInTheDocument();
    // An unread address is said to be unread, not rendered as blank.
    expect(within(ben).getByText("Not read")).toBeInTheDocument();
  });

  it("is a GET search form that keeps what was typed", () => {
    render(<AdminConsumersScreen items={[ANA]} query="ana" tooShort={false} canAct />);

    const box = screen.getByRole("searchbox");
    expect(box).toHaveAttribute("name", "q");
    expect(box).toHaveValue("ana");
    expect(box.closest("form")).toHaveAttribute("method", "get");
  });

  it("says a one-character search was not run", () => {
    render(<AdminConsumersScreen items={[ANA]} query={null} tooShort canAct />);

    expect(screen.getByText(/at least 2 characters/i)).toBeInTheDocument();
  });

  it("does not read a failed load as nobody found", () => {
    render(<AdminConsumersScreen items={[]} query={null} tooShort={false} canAct unavailable />);

    expect(screen.getByRole("alert")).toHaveTextContent(/cannot be loaded/i);
    expect(screen.queryByText(/no consumer/i)).toBeNull();
  });

  it("echoes the search in the empty state", () => {
    render(<AdminConsumersScreen items={[]} query="zzz" tooShort={false} canAct />);

    expect(screen.getByText(/no consumer matches "zzz"/i)).toBeInTheDocument();
  });

  it("shows a support admin the list with every control disabled", () => {
    render(<AdminConsumersScreen items={[ANA, BEN]} query={null} tooShort={false} canAct={false} />);

    expect(screen.getByRole("button", { name: "Suspend account" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Lift suspension" })).toBeDisabled();
    expect(screen.getByRole("note")).toHaveTextContent(/read-only/i);
    // The money form is not shown to a read-only role at all.
    expect(screen.queryByRole("button", { name: "Adjust points" })).toBeNull();
  });

  it("gives an admin the points adjustment control, wired to its own action", async () => {
    mocks.adjust.mockResolvedValue({ ok: true, message: "Added 150 points. The balance is now 500." });
    render(<AdminConsumersScreen items={[ANA]} query={null} tooShort={false} canAct />);

    fireEvent.click(screen.getByRole("button", { name: "Adjust points" }));
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "150" } });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: REASON } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm adjustment" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Added 150 points.");
    expect(mocks.adjust).toHaveBeenCalledWith(
      expect.objectContaining({ consumerId: ANA.profileId, businessId: "c-1", delta: 150, reason: REASON }),
    );
    expect(mocks.suspend).not.toHaveBeenCalled();
  });

  it("only promises a partial email match when the search can do one", () => {
    const { rerender } = render(
      <AdminConsumersScreen items={[]} query="gmail" tooShort={false} canAct />,
    );
    expect(screen.getByText(/only matches when the whole address is typed/i)).toBeInTheDocument();

    rerender(<AdminConsumersScreen items={[]} query="gmail" tooShort={false} partialEmail canAct />);
    expect(screen.getByText(/email addresses match on any part/i)).toBeInTheDocument();
  });

  it("suspends through the existing ladder action, only after a reason is typed", async () => {
    mocks.suspend.mockResolvedValue({ ok: true, message: "The account is suspended platform-wide." });
    render(<AdminConsumersScreen items={[ANA]} query={null} tooShort={false} canAct />);

    fireEvent.click(screen.getByRole("button", { name: "Suspend account" }));
    const confirm = screen.getByRole("button", { name: /confirm: suspend account/i });
    expect(confirm).toBeDisabled();

    fireEvent.change(screen.getByRole("textbox"), { target: { value: REASON } });
    fireEvent.click(confirm);

    expect(await screen.findByRole("status")).toHaveTextContent("suspended platform-wide");
    expect(mocks.suspend).toHaveBeenCalledWith({ profileId: ANA.profileId, reason: REASON });
    expect(mocks.unsuspend).not.toHaveBeenCalled();
    expect(mocks.refresh).toHaveBeenCalled();
  });

  it("lifts a suspension through the existing ladder action", async () => {
    mocks.unsuspend.mockResolvedValue({ ok: true, message: "The suspension is lifted." });
    render(<AdminConsumersScreen items={[BEN]} query={null} tooShort={false} canAct />);

    fireEvent.click(screen.getByRole("button", { name: "Lift suspension" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: REASON } });
    fireEvent.click(screen.getByRole("button", { name: /confirm: lift suspension/i }));

    expect(await screen.findByRole("status")).toHaveTextContent("The suspension is lifted.");
    expect(mocks.unsuspend).toHaveBeenCalledWith({ profileId: BEN.profileId, reason: REASON });
  });

  it("keeps a refusal visible and the reason intact", async () => {
    mocks.suspend.mockResolvedValue({ ok: false, code: "FORBIDDEN", message: "Support accounts are read-only." });
    render(<AdminConsumersScreen items={[ANA]} query={null} tooShort={false} canAct />);

    fireEvent.click(screen.getByRole("button", { name: "Suspend account" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: REASON } });
    fireEvent.click(screen.getByRole("button", { name: /confirm: suspend account/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Support accounts are read-only.");
    expect(screen.getByRole("textbox")).toHaveValue(REASON);
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});
