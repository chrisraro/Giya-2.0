import { z } from "zod";

import type { PublicReview } from "./types";

// The JSON shape of `GET /api/v1/businesses/{businessId}/reviews` (doc 33).
// snake_case on the wire (CLAUDE.md), mapped field by field in both directions
// so a column added to the function later cannot reach a browser by accident.
// Isomorphic: the route writes it and the "show more" button reads it.

export const reviewWireSchema = z.object({
  id: z.string(),
  rating: z.number(),
  comment: z.string().nullable(),
  reviewer_name: z.string(),
  created_at: z.string(),
  edited: z.boolean(),
  reply_text: z.string().nullable(),
  replied_at: z.string().nullable(),
});
export type ReviewWire = z.infer<typeof reviewWireSchema>;

export const reviewsResponseSchema = z.object({
  data: z.array(reviewWireSchema),
  meta: z.object({
    page: z.object({ next_cursor: z.string().nullable(), has_more: z.boolean() }),
  }),
});

export function toReviewWire(review: PublicReview): ReviewWire {
  return {
    id: review.id,
    rating: review.rating,
    comment: review.comment,
    reviewer_name: review.reviewerName,
    created_at: review.createdAt,
    edited: review.edited,
    reply_text: review.replyText,
    replied_at: review.repliedAt,
  };
}

export function fromReviewWire(wire: ReviewWire): PublicReview {
  return {
    id: wire.id,
    rating: wire.rating,
    comment: wire.comment,
    reviewerName: wire.reviewer_name,
    createdAt: wire.created_at,
    edited: wire.edited,
    replyText: wire.reply_text,
    repliedAt: wire.replied_at,
  };
}
