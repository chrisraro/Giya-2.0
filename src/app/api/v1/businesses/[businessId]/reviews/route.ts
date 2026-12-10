import {
  listReviewsQuerySchema,
  reviewsParamsSchema,
  type ListReviewsQuery,
} from "@/features/reviews/schemas";
import { getPublicReviews, reviewsDepsFor } from "@/features/reviews/server/service";
import { toReviewWire } from "@/features/reviews/wire";
import { defineHandler } from "@/lib/api/handler";

// GET /api/v1/businesses/{businessId}/reviews?cursor=...&limit=...
//
// Doc 33 "Reviews": the published reviews of one business, newest first,
// with the shop's reply nested. PUBLIC: /b/[slug] is readable signed out, and
// this is the "Show more reviews" button on it.
//
// What a caller can and cannot get is decided in SQL, not here:
// `list_business_reviews` (migration 0090) returns public fields only, only
// `published` reviews, and only for a business that is `active`. An unknown,
// suspended or closed business answers an empty page, the same as a shop with
// no reviews, so this endpoint is not an oracle for which ids exist.
//
// Cursor pagination is doc 13's keyset over (created_at desc, id desc). A
// cursor that does not decode restarts from the head.
//
// Before 0090 is applied the function does not exist; the service answers an
// empty page and so does this route (200, no items), never a 500.

/** Doc 13 baseline for unauthenticated reads, per client IP. */
const RATE_LIMIT = 60;
const RATE_LIMIT_WINDOW_SECONDS = 60;

export const GET = defineHandler({
  route: "businesses.reviews.list",
  paramsSchema: reviewsParamsSchema,
  querySchema: listReviewsQuerySchema,
  rateLimit: { limit: RATE_LIMIT, windowSeconds: RATE_LIMIT_WINDOW_SECONDS },
  handler: async ({ params, query, supabase, user }) => {
    const { cursor, limit } = query as ListReviewsQuery;

    const page = await getPublicReviews(
      { businessId: params.businessId, limit, cursor: cursor ?? null },
      // The handler already resolved the session; reuse its client.
      reviewsDepsFor(supabase, user?.id ?? null),
    );

    return {
      data: page.items.map(toReviewWire),
      meta: {
        page: { next_cursor: page.nextCursor, has_more: page.nextCursor !== null, limit },
        rating: { average: page.ratingAverage, count: page.ratingCount },
      },
      // A hidden review must stop being served at once, so no shared caching.
      headers: { "Cache-Control": "private, no-store" },
    };
  },
});
