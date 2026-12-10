// Shapes the reviews feature hands to pages and components. Type-only, so a
// client component can import from here without pulling in server code.

/** One published review, exactly as the public may see it (0090 BLOCK 5). */
export interface PublicReview {
  id: string;
  rating: number;
  comment: string | null;
  /** First word of the display name, "Giya member", or "Former member". Never an email. */
  reviewerName: string;
  createdAt: string;
  edited: boolean;
  replyText: string | null;
  repliedAt: string | null;
}

export interface ReviewsPage {
  /**
   * False while migration 0090 is not applied. The page then renders "No
   * reviews yet" and hides every write control; it is never an error.
   */
  available: boolean;
  ratingAverage: number | null;
  ratingCount: number;
  items: PublicReview[];
  nextCursor: string | null;
}

export const EMPTY_REVIEWS_PAGE: ReviewsPage = {
  available: false,
  ratingAverage: null,
  ratingCount: 0,
  items: [],
  nextCursor: null,
};

/** Why the signed-in caller may not write, as 0090's review_block_reason says it. */
export type ReviewBlockReason =
  | "NOT_A_CONSUMER"
  | "SUSPENDED"
  | "BUSINESS_NOT_FOUND"
  | "OWN_BUSINESS"
  | "NO_RECEIPT"
  /**
   * The caller deleted a review here whose 30-day window has closed. A re-post
   * is an edit of that same review, so it would be refused (my_review_state).
   */
  | "WINDOW_CLOSED";

export type ReviewStatus = "published" | "flagged" | "removed";

export interface MyReview {
  id: string;
  rating: number;
  comment: string | null;
  status: ReviewStatus;
  /** False once doc 33's 30-day edit window has closed. Deleting stays possible. */
  canEdit: boolean;
}

export interface MyReviewState {
  /** Null means the caller may write a review here. */
  blockReason: ReviewBlockReason | null;
  review: MyReview | null;
}

/** A review as the shop's owner or manager sees it in the portal. */
export interface PortalReview extends PublicReview {
  status: ReviewStatus;
  /** The reason this business gave when it reported the review, while the report is open. */
  reportReason: string | null;
  reportedAt: string | null;
}

export interface PortalReviewsPage {
  available: boolean;
  items: PortalReview[];
  nextCursor: string | null;
}

export type ReviewErrorCode =
  | "UNAUTHENTICATED"
  | "INVALID_INPUT"
  | "NOT_ELIGIBLE"
  | "EDIT_WINDOW_CLOSED"
  | "NOT_FOUND"
  | "NOT_PUBLISHED"
  | "FORBIDDEN"
  | "RATE_LIMITED"
  | "NOT_AVAILABLE"
  | "FAILED";

export type ReviewActionResult =
  | { ok: true; message: string }
  | { ok: false; code: ReviewErrorCode; message: string };

/** The average and count for a card. Absent means "no reviews" or "not read". */
export interface BusinessRating {
  average: number;
  count: number;
}
