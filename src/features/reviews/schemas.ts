import { z } from "zod";

// Boundary schemas for reviews. No "server-only": the form imports the limits
// so the counter it shows is the limit the server enforces.
//
// The numbers are the database's (0090): the comment is doc 25's 2000, the reply
// and the report reason are 1000. The RPCs re-check all of them; these exist so
// a bad request never reaches SQL and the person is told which field.

export const REVIEW_COMMENT_MAX = 2000;
export const REVIEW_REPLY_MAX = 1000;
export const REVIEW_REPORT_REASON_MAX = 1000;

/** Doc 33: a review can be edited for 30 days. Enforced in submit_review. */
export const REVIEW_EDIT_WINDOW_DAYS = 30;

/** First page on /b/[slug], and every "show more" after it. */
export const REVIEWS_PAGE_SIZE = 5;
export const REVIEWS_PAGE_MAX = 20;

export const submitReviewSchema = z.object({
  businessId: z.string().uuid(),
  rating: z.number().int().min(1).max(5),
  // Blank is "no comment", not an error: the comment is optional.
  comment: z
    .string()
    .trim()
    .max(REVIEW_COMMENT_MAX)
    .nullish()
    .transform((value) => (value ? value : null)),
});
export type SubmitReviewInput = z.infer<typeof submitReviewSchema>;

export const deleteReviewSchema = z.object({ businessId: z.string().uuid() });

export const replyToReviewSchema = z.object({
  reviewId: z.string().uuid(),
  reply: z.string().trim().min(1).max(REVIEW_REPLY_MAX),
});
export type ReplyToReviewInput = z.infer<typeof replyToReviewSchema>;

export const reportReviewSchema = z.object({
  reviewId: z.string().uuid(),
  reason: z.string().trim().min(1).max(REVIEW_REPORT_REASON_MAX),
});
export type ReportReviewInput = z.infer<typeof reportReviewSchema>;

/** `GET /api/v1/businesses/{businessId}/reviews` (doc 33). */
export const reviewsParamsSchema = z.object({ businessId: z.string().uuid() });

export const listReviewsQuerySchema = z.object({
  cursor: z.string().max(400).optional(),
  limit: z.coerce.number().int().min(1).max(REVIEWS_PAGE_MAX).default(REVIEWS_PAGE_SIZE),
});
export type ListReviewsQuery = z.infer<typeof listReviewsQuerySchema>;
