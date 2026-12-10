import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  approve: vi.fn(),
  sendBack: vi.fn(),
  remove: vi.fn(),
  close: vi.fn(),
}));

vi.mock("./business-actions", () => ({
  approveBusinessAction: mocks.approve,
  sendBusinessBackAction: mocks.sendBack,
  deleteBusinessAction: mocks.remove,
  closeBusinessAction: mocks.close,
}));

import { BusinessDecisionPanel } from "./business-decision-panel";

function renderPanel(status?: string) {
  render(
    <BusinessDecisionPanel
      businessId="biz-1"
      businessName="Star Cafe"
      canAct
      earningRule={null}
      {...(status === undefined ? {} : { status })}
    />,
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

  // 0085. Closing is only a legal move from `active` (activation/status.ts), so
  // the control is offered there and nowhere else.
  describe("close business", () => {
    it.each([undefined, "draft", "pending_verification", "suspended", "closed"])(
      "is not offered for a business whose status is %s",
      (status) => {
        renderPanel(status);
        expect(screen.queryByRole("button", { name: "Close business" })).not.toBeInTheDocument();
      },
    );

    it("says plainly what closing does before the admin confirms", () => {
      renderPanel("active");
      fireEvent.click(screen.getByRole("button", { name: "Close business" }));

      // Hidden from customers, nothing deleted, and no way back.
      expect(screen.getByText(/disappears from customers/i)).toBeInTheDocument();
      expect(screen.getByText(/balances .* are kept/i)).toBeInTheDocument();
      expect(screen.getByText(/cannot be reopened/i)).toBeInTheDocument();
    });

    it("closes with the typed reason and shows the confirmation", async () => {
      mocks.close.mockResolvedValue({ ok: true, message: "Closed. No longer shown to customers." });

      renderPanel("active");
      decide("Close business", "Owner confirmed the shop shut in November.");

      expect(await screen.findByRole("status")).toHaveTextContent("Closed. No longer shown to customers.");
      expect(mocks.close).toHaveBeenCalledWith({
        businessId: "biz-1",
        reason: "Owner confirmed the shop shut in November.",
      });
    });

    it("shows 'not available yet' as an alert when the migration is not applied", async () => {
      mocks.close.mockResolvedValue({
        ok: false,
        code: "NOT_AVAILABLE_YET",
        message: "Closing a business is not available yet.",
      });

      renderPanel("active");
      decide("Close business", "Owner confirmed the shop shut in November.");

      expect(await screen.findByRole("alert")).toHaveTextContent("Closing a business is not available yet.");
    });
  });
});
