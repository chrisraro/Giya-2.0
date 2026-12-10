import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  replyToReviewAction: vi.fn(),
  reportReviewAction: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("../actions", () => ({
  replyToReviewAction: mocks.replyToReviewAction,
  reportReviewAction: mocks.reportReviewAction,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));

import type { PortalReview } from "../types";

import { PortalReviewCard } from "./portal-review-card";

function review(overrides: Partial<PortalReview> = {}): PortalReview {
  return {
    id: "r-1",
    rating: 2,
    comment: "Matagal ang order",
    reviewerName: "Ana",
    createdAt: "2026-12-01T08:00:00+00:00",
    edited: false,
    replyText: null,
    repliedAt: null,
    status: "published",
    reportReason: null,
    reportedAt: null,
    ...overrides,
  };
}

function card(overrides: Partial<PortalReview> = {}) {
  return render(
    <ul>
      <PortalReviewCard review={review(overrides)} />
    </ul>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.replyToReviewAction.mockResolvedValue({ ok: true, message: "Your reply is posted." });
  mocks.reportReviewAction.mockResolvedValue({ ok: true, message: "Reported to Giya." });
});

describe("PortalReviewCard", () => {
  it("offers reply and report, and nothing that edits, hides or deletes the review", () => {
    card();

    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Reply",
      "Report to Giya",
    ]);
  });

  it("posts a reply", async () => {
    card();

    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    fireEvent.change(screen.getByLabelText("Your public reply"), { target: { value: "Pasensya na po" } });
    fireEvent.click(screen.getByRole("button", { name: "Post reply" }));

    await waitFor(() =>
      expect(mocks.replyToReviewAction).toHaveBeenCalledWith({ reviewId: "r-1", reply: "Pasensya na po" }),
    );
    expect(await screen.findByRole("status")).toHaveTextContent("Your reply is posted.");
    expect(mocks.refresh).toHaveBeenCalled();
  });

  it("prefills an existing reply for editing", () => {
    card({ replyText: "Salamat" });

    fireEvent.click(screen.getByRole("button", { name: "Edit reply" }));

    expect(screen.getByLabelText("Your public reply")).toHaveValue("Salamat");
  });

  it("says a report does not hide the review, requires a reason, and sends it", async () => {
    card();

    fireEvent.click(screen.getByRole("button", { name: "Report to Giya" }));
    expect(screen.getByText(/stays visible until Giya has decided/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send report" })).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Why should Giya look at this review?"), {
      target: { value: "Not our customer" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send report" }));

    await waitFor(() =>
      expect(mocks.reportReviewAction).toHaveBeenCalledWith({ reviewId: "r-1", reason: "Not our customer" }),
    );
  });

  it("shows a refusal and keeps the text", async () => {
    mocks.replyToReviewAction.mockResolvedValue({ ok: false, code: "RATE_LIMITED", message: "Wait a bit." });
    card();

    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    fireEvent.change(screen.getByLabelText("Your public reply"), { target: { value: "Hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Post reply" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Wait a bit.");
    expect(screen.getByLabelText("Your public reply")).toHaveValue("Hello");
  });

  it("shows an open report and that the review is still visible", () => {
    card({ reportReason: "Not our customer", reportedAt: "2026-12-05T00:00:00+00:00" });

    expect(screen.getByText(/You reported this review/)).toHaveTextContent("Not our customer");
    expect(screen.getByText(/stays visible until Giya has looked at it/)).toBeInTheDocument();
  });

  it("offers no controls on a review Giya has hidden", () => {
    card({ status: "removed" });

    expect(screen.getByText(/Giya has hidden this review/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
