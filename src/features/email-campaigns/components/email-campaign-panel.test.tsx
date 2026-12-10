import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  sendEmailCampaignAction: vi.fn(),
  sendTestEmailAction: vi.fn(),
  resumeEmailCampaignAction: vi.fn(),
}));

vi.mock("../actions", () => ({
  sendEmailCampaignAction: mocks.sendEmailCampaignAction,
  sendTestEmailAction: mocks.sendTestEmailAction,
  resumeEmailCampaignAction: mocks.resumeEmailCampaignAction,
}));

import { EmailCampaignPanel, type EmailCampaignPanelProps } from "./email-campaign-panel";

// The composer. What is pinned: an unavailable feature shows a sentence and no
// form; nothing is sent on one click; the screen never claims more than the
// server said; and no address is ever on it.

const AVAILABLE: EmailCampaignPanelProps = {
  availability: { available: true },
  recipientCount: 12,
  campaigns: [],
  businessName: "Kape Diaria",
};

function renderPanel(overrides: Partial<EmailCampaignPanelProps> = {}) {
  return render(<EmailCampaignPanel {...AVAILABLE} {...overrides} />);
}

function fillMessage() {
  fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "Free ensaymada" } });
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Come by before noon." } });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.sendEmailCampaignAction.mockResolvedValue({
    ok: true,
    recipientCount: 12,
    batches: 1,
    unscheduledBatches: 0,
    replay: false,
  });
  mocks.sendTestEmailAction.mockResolvedValue({ ok: true });
  mocks.resumeEmailCampaignAction.mockResolvedValue({ ok: true, rescheduled: 12, unscheduledBatches: 0 });
});

/** The request id the Nth send carried. */
function requestIdOf(call: number): string {
  return (mocks.sendEmailCampaignAction.mock.calls[call]?.[0] as { requestId: string }).requestId;
}

async function confirmSend() {
  fireEvent.click(screen.getByRole("button", { name: /^Send to/ }));
  fireEvent.click(screen.getByRole("button", { name: "Send now" }));
}

describe("when email sends are not available", () => {
  it("CRITICAL: shows the reason in a sentence and no form at all", () => {
    renderPanel({
      availability: {
        available: false,
        reason: "Email sends are not available yet. Email delivery is not set up on this server.",
      },
      recipientCount: null,
    });

    expect(screen.getByRole("status")).toHaveTextContent(
      "Email sends are not available yet. Email delivery is not set up on this server.",
    );
    expect(screen.queryByLabelText("Subject")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Message")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("the composer", () => {
  it("says how many customers the email goes to, and the limits", () => {
    renderPanel();

    expect(screen.getByText("This will go to 12 customers who turned on marketing emails.")).toBeInTheDocument();
    expect(screen.getByText(/2 emails in any 7 days/)).toBeInTheDocument();
    expect(screen.getByText(/2,000 customers each time/)).toBeInTheDocument();
  });

  it("cannot send an empty message", () => {
    renderPanel();

    expect(screen.getByRole("button", { name: "Send to 12 customers" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Send a test to myself" })).toBeDisabled();
  });

  it("cannot send to nobody, and says why", () => {
    renderPanel({ recipientCount: 0 });
    fillMessage();

    expect(screen.getByText(/nobody to send to/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  it("does not guess a count it could not load", () => {
    renderPanel({ recipientCount: null });
    fillMessage();

    expect(screen.getByText(/number of recipients could not be loaded/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  it("CRITICAL: one click sends nothing; it asks first and names the number of people", () => {
    renderPanel();
    fillMessage();

    fireEvent.click(screen.getByRole("button", { name: "Send to 12 customers" }));

    expect(mocks.sendEmailCampaignAction).not.toHaveBeenCalled();
    expect(screen.getByText(/Send this email to 12 customers now\? It cannot be recalled/)).toBeInTheDocument();
  });

  it("can be cancelled at the confirmation", () => {
    renderPanel();
    fillMessage();
    fireEvent.click(screen.getByRole("button", { name: "Send to 12 customers" }));

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(mocks.sendEmailCampaignAction).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Send to 12 customers" })).toBeInTheDocument();
  });

  it("sends once on confirmation, says it is queued, and clears the form", async () => {
    renderPanel();
    fillMessage();
    fireEvent.click(screen.getByRole("button", { name: "Send to 12 customers" }));

    fireEvent.click(screen.getByRole("button", { name: "Send now" }));

    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("Your email is queued for 12 customers."),
    );
    expect(mocks.sendEmailCampaignAction).toHaveBeenCalledTimes(1);
    expect(mocks.sendEmailCampaignAction).toHaveBeenCalledWith({
      subject: "Free ensaymada",
      body: "Come by before noon.",
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    expect(screen.getByLabelText("Subject")).toHaveValue("");
  });

  it("shows the server's refusal and keeps what was typed", async () => {
    mocks.sendEmailCampaignAction.mockResolvedValue({
      ok: false,
      message: "You have sent 2 emails in the last 7 days, which is the limit.",
    });
    renderPanel();
    fillMessage();
    fireEvent.click(screen.getByRole("button", { name: "Send to 12 customers" }));

    fireEvent.click(screen.getByRole("button", { name: "Send now" }));

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/which is the limit/));
    expect(screen.getByLabelText("Subject")).toHaveValue("Free ensaymada");
  });

  it("CRITICAL: does not claim the email is on its way when part of it was not scheduled", async () => {
    mocks.sendEmailCampaignAction.mockResolvedValue({
      ok: true,
      recipientCount: 12,
      batches: 1,
      unscheduledBatches: 1,
      replay: false,
    });
    renderPanel();
    fillMessage();
    fireEvent.click(screen.getByRole("button", { name: "Send to 12 customers" }));

    fireEvent.click(screen.getByRole("button", { name: "Send now" }));

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/could not be scheduled/));
    expect(screen.queryByText(/is queued for/)).not.toBeInTheDocument();
  });

  it("sends a test to the sender and says where it went, without showing an address", async () => {
    renderPanel();
    fillMessage();

    fireEvent.click(screen.getByRole("button", { name: "Send a test to myself" }));

    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("A test email is on its way to your own address."),
    );
    expect(mocks.sendTestEmailAction).toHaveBeenCalledWith({
      subject: "Free ensaymada",
      body: "Come by before noon.",
    });
    expect(mocks.sendEmailCampaignAction).not.toHaveBeenCalled();
  });

  it("previews the email with the shop named as the sender and the unsubscribe footer", () => {
    renderPanel();
    fillMessage();

    fireEvent.click(screen.getByRole("button", { name: "Preview" }));

    const preview = screen.getByRole("region", { name: "Email preview" });
    expect(preview).toHaveTextContent("A message from Kape Diaria");
    expect(preview).toHaveTextContent("Free ensaymada");
    expect(preview).toHaveTextContent("Come by before noon.");
    expect(preview).toHaveTextContent("Unsubscribe from marketing emails");
  });

  it("CRITICAL: shows what the merchant typed as text, never as markup", () => {
    renderPanel();
    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "<b>Sale</b>" } });
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "<img src=x onerror=alert(1)>" } });

    fireEvent.click(screen.getByRole("button", { name: "Preview" }));

    const preview = screen.getByRole("region", { name: "Email preview" });
    expect(preview.querySelector("img")).toBeNull();
    expect(preview.querySelector("b")).toBeNull();
    expect(preview).toHaveTextContent("<b>Sale</b>");
  });
});

describe("CRITICAL: a double click is one send", () => {
  it("ignores a second click while the first is still in flight", async () => {
    let finish: (value: unknown) => void = () => {};
    mocks.sendEmailCampaignAction.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    renderPanel();
    fillMessage();
    fireEvent.click(screen.getByRole("button", { name: "Send to 12 customers" }));

    const sendNow = screen.getByRole("button", { name: /Send now|Sending/ });
    fireEvent.click(sendNow);
    fireEvent.click(sendNow);

    expect(sendNow).toBeDisabled();
    expect(mocks.sendEmailCampaignAction).toHaveBeenCalledTimes(1);
    finish({ ok: false, message: "x" });
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
  });

  it("keeps the SAME request id when a send is tried again, so the server can tell it is a repeat", async () => {
    mocks.sendEmailCampaignAction.mockRejectedValueOnce(new Error("network"));
    renderPanel();
    fillMessage();

    await confirmSend();
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    await confirmSend();
    await waitFor(() => expect(mocks.sendEmailCampaignAction).toHaveBeenCalledTimes(2));

    expect(requestIdOf(1)).toBe(requestIdOf(0));
  });

  it("uses a new request id for the next email after one was sent", async () => {
    renderPanel();
    fillMessage();
    await confirmSend();
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/is queued for/));

    fillMessage();
    await confirmSend();
    await waitFor(() => expect(mocks.sendEmailCampaignAction).toHaveBeenCalledTimes(2));

    expect(requestIdOf(1)).not.toBe(requestIdOf(0));
  });

  it("treats the server's replay answer as the send it already was", async () => {
    mocks.sendEmailCampaignAction.mockResolvedValue({
      ok: true,
      recipientCount: 12,
      batches: 0,
      unscheduledBatches: 0,
      replay: true,
    });
    renderPanel();
    fillMessage();

    await confirmSend();

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/is queued for 12 customers/));
  });
});

describe("finishing a stalled send", () => {
  const STALLED = {
    id: "c1000000-0000-4000-8000-000000000001",
    subject: "Free ensaymada",
    createdAt: "2026-12-01T02:00:00Z",
    recipientCount: 412,
    queued: 12,
    sent: 398,
    failed: 2,
    stalled: true,
  };

  it("offers the repair only for a send that is stalled", () => {
    renderPanel({ campaigns: [STALLED, { ...STALLED, id: "c2", stalled: false }] });

    expect(screen.getAllByRole("button", { name: "Finish sending" })).toHaveLength(1);
  });

  it("re-schedules that campaign and says so", async () => {
    renderPanel({ campaigns: [STALLED] });

    fireEvent.click(screen.getByRole("button", { name: "Finish sending" }));

    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(/rest of this email is scheduled/i),
    );
    expect(mocks.resumeEmailCampaignAction).toHaveBeenCalledWith(STALLED.id);
  });

  it("offers it even when new sends are not available, so a stalled send can still be seen", () => {
    renderPanel({
      availability: { available: false, reason: "Email sends are not available yet." },
      campaigns: [STALLED],
    });

    expect(screen.getByText(/have been waiting/i)).toBeInTheDocument();
  });
});

describe("sent emails", () => {
  it("lists each send with its counts, and never an address", () => {
    const { container } = renderPanel({
      campaigns: [
        {
          id: "c1",
          subject: "Free ensaymada",
          createdAt: "2026-12-01T02:00:00Z",
          recipientCount: 412,
          queued: 12,
          sent: 398,
          failed: 2,
          stalled: false,
        },
      ],
    });

    expect(screen.getByText("Free ensaymada")).toBeInTheDocument();
    expect(screen.getByText("Queued 12, sent 398, failed 2")).toBeInTheDocument();
    expect(screen.getByText(/to 412 customers/)).toBeInTheDocument();
    expect(container.textContent).not.toContain("@");
  });

  it("says so when nothing has been sent", () => {
    renderPanel();

    expect(screen.getByText("You have not sent any emails yet.")).toBeInTheDocument();
  });

  it("says the list could not be loaded rather than showing it empty", () => {
    renderPanel({ campaigns: null });

    expect(screen.getByText(/sent emails could not be loaded/i)).toBeInTheDocument();
    expect(screen.queryByText("You have not sent any emails yet.")).not.toBeInTheDocument();
  });
});
