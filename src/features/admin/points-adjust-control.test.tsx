import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ adjust: vi.fn(), refresh: vi.fn() }));

vi.mock("./points-adjust-actions", () => ({ adjustPointsAction: mocks.adjust }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));

import { PointsAdjustControl } from "./points-adjust-control";

const CONSUMER = "11111111-1111-4111-8111-111111111111";
const CAFE = { businessId: "c-1", businessName: "Cafe Uno", pointsBalance: 350 };
const DINER = { businessId: "d-1", businessName: "Diner Dos", pointsBalance: 40 };
const REASON = "Receipt 1042 was approved but never awarded";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function open(businesses = [CAFE, DINER]) {
  render(<PointsAdjustControl consumerId={CONSUMER} businesses={businesses} />);
  fireEvent.click(screen.getByRole("button", { name: "Adjust points" }));
}

function fill(amount: string, reason = REASON) {
  fireEvent.change(screen.getByRole("spinbutton"), { target: { value: amount } });
  fireEvent.change(screen.getByRole("textbox"), { target: { value: reason } });
}

const confirm = () => screen.getByRole("button", { name: /^confirm/i });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("PointsAdjustControl", () => {
  it("says balances were not read instead of offering an empty picker", () => {
    render(<PointsAdjustControl consumerId={CONSUMER} businesses={null} />);

    expect(screen.getByText(/could not be read/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Adjust points" })).toBeNull();
  });

  it("offers nothing to adjust for a consumer with no points record", () => {
    render(<PointsAdjustControl consumerId={CONSUMER} businesses={[]} />);

    expect(screen.getByText(/no points record/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Adjust points" })).toBeNull();
  });

  it("only enables the confirm button once an amount and a reason are typed", () => {
    open();

    expect(confirm()).toBeDisabled();
    fill("150", "");
    expect(confirm()).toBeDisabled();
    fill("150");
    expect(confirm()).toBeEnabled();
    fill("0");
    expect(confirm()).toBeDisabled();
    fill("1.5");
    expect(confirm()).toBeDisabled();
  });

  it("shows the balance before and after, for the chosen business", () => {
    open();
    fill("-50");

    expect(screen.getByText(/350 now, 300 after/i)).toBeInTheDocument();

    fireEvent.change(screen.getByRole("combobox"), { target: { value: DINER.businessId } });

    expect(screen.getByRole("alert")).toHaveTextContent(/only has 40/i);
    expect(confirm()).toBeDisabled();
  });

  it("submits the signed amount, the business and a uuid idempotency key", async () => {
    mocks.adjust.mockResolvedValue({ ok: true, message: "Removed 50 points. The balance is now 300." });
    open();
    fill("-50");

    fireEvent.click(confirm());

    expect(await screen.findByRole("status")).toHaveTextContent("Removed 50 points.");
    expect(mocks.adjust).toHaveBeenCalledWith({
      consumerId: CONSUMER,
      businessId: CAFE.businessId,
      delta: -50,
      reason: REASON,
      idempotencyKey: expect.stringMatching(UUID),
    });
    expect(mocks.refresh).toHaveBeenCalled();
    // The form is closed: the same key can never be sent for a second adjustment.
    expect(screen.queryByRole("spinbutton")).toBeNull();
  });

  it("keeps a refusal visible and retries with the SAME key", async () => {
    mocks.adjust.mockResolvedValue({
      ok: false,
      code: "NOT_AVAILABLE",
      message: "Points adjustment is not available yet.",
    });
    open();
    fill("150");

    fireEvent.click(confirm());
    expect(await screen.findByRole("alert")).toHaveTextContent("not available yet");
    expect(screen.getByRole("textbox")).toHaveValue(REASON);

    fireEvent.click(confirm());
    await screen.findByRole("alert");

    const keys = mocks.adjust.mock.calls.map(([input]) => (input as { idempotencyKey: string }).idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("mints a new key each time the form is opened", async () => {
    mocks.adjust.mockResolvedValue({ ok: true, message: "Added 10 points. The balance is now 360." });
    open();
    fill("10");
    fireEvent.click(confirm());
    await screen.findByRole("status");

    fireEvent.click(screen.getByRole("button", { name: "Adjust points" }));
    fill("10");
    fireEvent.click(confirm());
    await screen.findByRole("status");

    const keys = mocks.adjust.mock.calls.map(([input]) => (input as { idempotencyKey: string }).idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
  });
});
