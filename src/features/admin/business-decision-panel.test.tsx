import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  approve: vi.fn(),
  sendBack: vi.fn(),
  remove: vi.fn(),
}));

vi.mock("./business-actions", () => ({
  approveBusinessAction: mocks.approve,
  sendBusinessBackAction: mocks.sendBack,
  deleteBusinessAction: mocks.remove,
}));

import { BusinessDecisionPanel } from "./business-decision-panel";

function renderPanel() {
  render(
    <BusinessDecisionPanel businessId="biz-1" businessName="Star Cafe" canAct earningRule={null} />,
  );
}

function decide(label: string, reason: string) {
  fireEvent.click(screen.getByRole("button", { name: label }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: reason } });
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`confirm ${label}`, "i") }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("BusinessDecisionPanel", () => {
  // A successful decision closes the reason box, and the only place a result
  // was rendered lived inside that box and only for failures: the admin got no
  // confirmation that anything had happened.
  it("shows the success message after an approval", async () => {
    mocks.approve.mockResolvedValue({ ok: true, message: "Star Cafe is now active." });

    renderPanel();
    decide("Approve", "Verified the owner and the registration papers.");

    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("Star Cafe is now active.");
    expect(mocks.approve).toHaveBeenCalledWith({
      businessId: "biz-1",
      reason: "Verified the owner and the registration papers.",
    });
  });

  it("shows the success message after sending a business back", async () => {
    mocks.sendBack.mockResolvedValue({ ok: true, message: "Sent back to the owner." });

    renderPanel();
    decide("Send back", "Please upload a clearer copy of your permit.");

    expect(await screen.findByRole("status")).toHaveTextContent("Sent back to the owner.");
  });

  it("keeps a failure as an alert inside the open reason box", async () => {
    mocks.approve.mockResolvedValue({ ok: false, code: "NOT_ALLOWED", message: "You do not have permission." });

    renderPanel();
    decide("Approve", "Verified the owner and the registration papers.");

    expect(await screen.findByRole("alert")).toHaveTextContent("You do not have permission.");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
