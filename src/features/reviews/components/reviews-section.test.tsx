import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  submitReviewAction: vi.fn(),
  deleteReviewAction: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("../actions", () => ({
  submitReviewAction: mocks.submitReviewAction,
  deleteReviewAction: mocks.deleteReviewAction,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));

import { EMPTY_REVIEWS_PAGE, type MyReviewState, type PublicReview, type ReviewsPage } from "../types";

import { ReviewsSection } from "./reviews-section";

const BUSINESS_ID = "3f1b0d9c-4444-4444-8444-444444444444";

function review(index: number, overrides: Partial<PublicReview> = {}): PublicReview {
  return {
    id: `r-${index}`,
    rating: 4,
    comment: `Comment ${index}`,
    reviewerName: `Reviewer${index}`,
    createdAt: "2026-12-01T08:00:00+00:00",
    edited: false,
    replyText: null,
    repliedAt: null,
    ...overrides,
  };
}

const PAGE: ReviewsPage = {
  available: true,
  ratingAverage: 4.25,
  ratingCount: 12,
  items: [review(1, { replyText: "Salamat!" }), review(2, { edited: true })],
  nextCursor: "cursor-1",
};

const ELIGIBLE: MyReviewState = { blockReason: null, review: null };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.submitReviewAction.mockResolvedValue({ ok: true, message: "Your review is saved." });
  mocks.deleteReviewAction.mockResolvedValue({ ok: true, message: "Your review is deleted." });
});

describe("before migration 0090 is applied", () => {
  it("reads as no reviews yet, with no write control and no error", () => {
    // Even for a viewer the caller somehow resolved: unavailable hides writing.
    render(<ReviewsSection businessId={BUSINESS_ID} page={EMPTY_REVIEWS_PAGE} viewer={ELIGIBLE} />);

    expect(screen.getByRole("heading", { name: "Reviews" })).toBeInTheDocument();
    expect(screen.getByText("No reviews yet.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("a signed-out visitor", () => {
  it("sees the average, the count, the reviews and the shop's reply, and no form", () => {
    render(<ReviewsSection businessId={BUSINESS_ID} page={PAGE} viewer={null} />);

    expect(screen.getByRole("img", { name: "Rated 4.3 out of 5" })).toBeInTheDocument();
    expect(screen.getByText(/out of 5 · 12 reviews/)).toBeInTheDocument();
    expect(screen.getByText("Reviewer1")).toBeInTheDocument();
    expect(screen.getByText("Salamat!")).toBeInTheDocument();
    expect(screen.getByText(/Edited/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /review$/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show more reviews" })).toBeInTheDocument();
  });
});

describe("a signed-in consumer", () => {
  it("who is not eligible sees one sentence and no control", () => {
    render(
      <ReviewsSection businessId={BUSINESS_ID} page={PAGE} viewer={{ blockReason: "NO_RECEIPT", review: null }} />,
    );

    expect(
      screen.getByText("You can review this shop after your first approved receipt here."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Write a review" })).not.toBeInTheDocument();
  });

  it("who deleted a review past the 30-day window is told they cannot post another, with no form", () => {
    render(
      <ReviewsSection businessId={BUSINESS_ID} page={PAGE} viewer={{ blockReason: "WINDOW_CLOSED", review: null }} />,
    );

    expect(screen.getByText(/more than 30 days ago/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Write a review" })).not.toBeInTheDocument();
  });

  it("is warned before deleting that a new review is only possible inside the same 30 days", () => {
    const viewer: MyReviewState = {
      blockReason: null,
      review: { id: "mine", rating: 2, comment: null, status: "published", canEdit: true },
    };
    render(<ReviewsSection businessId={BUSINESS_ID} page={PAGE} viewer={viewer} />);

    fireEvent.click(screen.getByRole("button", { name: "Delete your review" }));

    expect(screen.getByText(/within 30 days of when you first posted/)).toBeInTheDocument();
  });

  it("who is eligible can write a review with a rating and a comment", async () => {
    render(<ReviewsSection businessId={BUSINESS_ID} page={PAGE} viewer={ELIGIBLE} />);

    fireEvent.click(screen.getByRole("button", { name: "Write a review" }));
    fireEvent.click(screen.getByRole("radio", { name: "5 stars" }));
    fireEvent.change(screen.getByLabelText("Your review (optional)"), { target: { value: "Masarap" } });
    fireEvent.click(screen.getByRole("button", { name: "Save review" }));

    await waitFor(() =>
      expect(mocks.submitReviewAction).toHaveBeenCalledWith({
        businessId: BUSINESS_ID,
        rating: 5,
        comment: "Masarap",
      }),
    );
    expect(await screen.findByText("Your review is saved.")).toBeInTheDocument();
    expect(mocks.refresh).toHaveBeenCalled();
  });

  it("is asked for a rating before anything is sent", () => {
    render(<ReviewsSection businessId={BUSINESS_ID} page={PAGE} viewer={ELIGIBLE} />);

    fireEvent.click(screen.getByRole("button", { name: "Write a review" }));
    fireEvent.click(screen.getByRole("button", { name: "Save review" }));

    expect(screen.getByRole("alert")).toHaveTextContent("Choose a rating from 1 to 5 stars.");
    expect(mocks.submitReviewAction).not.toHaveBeenCalled();
  });

  it("is shown the server's refusal and keeps what they typed", async () => {
    mocks.submitReviewAction.mockResolvedValue({ ok: false, code: "RATE_LIMITED", message: "Wait a few minutes." });
    render(<ReviewsSection businessId={BUSINESS_ID} page={PAGE} viewer={ELIGIBLE} />);

    fireEvent.click(screen.getByRole("button", { name: "Write a review" }));
    fireEvent.click(screen.getByRole("radio", { name: "3 stars" }));
    fireEvent.change(screen.getByLabelText("Your review (optional)"), { target: { value: "Okay lang" } });
    fireEvent.click(screen.getByRole("button", { name: "Save review" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Wait a few minutes.");
    expect(screen.getByLabelText("Your review (optional)")).toHaveValue("Okay lang");
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("with a review is offered Edit, prefilled, and a two-step delete", async () => {
    const viewer: MyReviewState = {
      blockReason: null,
      review: { id: "mine", rating: 2, comment: "Matabang", status: "published", canEdit: true },
    };
    render(<ReviewsSection businessId={BUSINESS_ID} page={PAGE} viewer={viewer} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit your review" }));
    expect(screen.getByRole("radio", { name: "2 stars" })).toBeChecked();
    expect(screen.getByLabelText("Your review (optional)")).toHaveValue("Matabang");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    fireEvent.click(screen.getByRole("button", { name: "Delete your review" }));
    expect(mocks.deleteReviewAction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Delete review" }));

    await waitFor(() => expect(mocks.deleteReviewAction).toHaveBeenCalledWith({ businessId: BUSINESS_ID }));
  });

  it("whose review Giya hid is told so, and can still delete it", () => {
    const viewer: MyReviewState = {
      blockReason: null,
      review: { id: "mine", rating: 1, comment: "x", status: "removed", canEdit: true },
    };
    render(<ReviewsSection businessId={BUSINESS_ID} page={PAGE} viewer={viewer} />);

    expect(screen.getByText(/Giya has hidden your review/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete your review" })).toBeInTheDocument();
  });

  it("past the edit window can delete but not edit", () => {
    const viewer: MyReviewState = {
      blockReason: null,
      review: { id: "mine", rating: 5, comment: null, status: "published", canEdit: false },
    };
    render(<ReviewsSection businessId={BUSINESS_ID} page={PAGE} viewer={viewer} />);

    expect(screen.queryByRole("button", { name: "Edit your review" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete your review" })).toBeInTheDocument();
    expect(screen.getByText(/can no longer be edited/)).toBeInTheDocument();
  });

  it("who was suspended after reviewing can delete but not edit", () => {
    const viewer: MyReviewState = {
      blockReason: "SUSPENDED",
      review: { id: "mine", rating: 5, comment: null, status: "published", canEdit: true },
    };
    render(<ReviewsSection businessId={BUSINESS_ID} page={PAGE} viewer={viewer} />);

    expect(screen.getByText(/suspended/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit your review" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete your review" })).toBeInTheDocument();
  });
});

describe("show more", () => {
  it("fetches the next page by cursor, appends it, and stops when there is no more", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        data: [
          {
            id: "r-3",
            rating: 5,
            comment: "Third",
            reviewer_name: "Reviewer3",
            created_at: "2026-11-01T08:00:00+00:00",
            edited: false,
            reply_text: null,
            replied_at: null,
          },
        ],
        meta: { page: { next_cursor: null, has_more: false, limit: 5 }, request_id: "x" },
      }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    render(<ReviewsSection businessId={BUSINESS_ID} page={PAGE} viewer={null} />);
    fireEvent.click(screen.getByRole("button", { name: "Show more reviews" }));

    expect(await screen.findByText("Reviewer3")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(`/api/v1/businesses/${BUSINESS_ID}/reviews?cursor=cursor-1`);
    expect(screen.queryByRole("button", { name: "Show more reviews" })).not.toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it("says so when the next page cannot be loaded, and keeps the button", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) })));

    render(<ReviewsSection businessId={BUSINESS_ID} page={PAGE} viewer={null} />);
    fireEvent.click(screen.getByRole("button", { name: "Show more reviews" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("More reviews could not be loaded.");
    expect(screen.getByRole("button", { name: "Show more reviews" })).toBeInTheDocument();
    vi.unstubAllGlobals();
  });
});
