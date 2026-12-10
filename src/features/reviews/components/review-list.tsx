"use client";

import * as React from "react";

import { PendingButton } from "@/components/ui/pending-button";

import type { PublicReview } from "../types";
import { fromReviewWire, reviewsResponseSchema } from "../wire";

import { ReviewItem } from "./review-item";

/**
 * The published reviews of one shop, newest first, with "Show more".
 *
 * The first page arrives rendered from the server. Each further page is one
 * request to `GET /api/v1/businesses/{id}/reviews?cursor=...` (keyset, doc 13),
 * so a shop with a thousand reviews costs a visitor five rows until they ask
 * for more. Works signed out: the endpoint is public.
 *
 * The first page is INITIAL state only. The section gives this component a key
 * derived from that page, so when a refresh brings a different first page (the
 * viewer just saved or deleted their own review) the list starts again from it
 * instead of keeping rows that predate the change.
 */
export function ReviewList({
  businessId,
  initialItems,
  initialCursor,
}: {
  businessId: string;
  initialItems: readonly PublicReview[];
  initialCursor: string | null;
}) {
  const [items, setItems] = React.useState<readonly PublicReview[]>(initialItems);
  const [cursor, setCursor] = React.useState<string | null>(initialCursor);
  const [loading, setLoading] = React.useState(false);
  const [failed, setFailed] = React.useState(false);

  async function showMore(): Promise<void> {
    if (cursor === null || loading) return;
    setLoading(true);
    setFailed(false);
    try {
      const response = await fetch(
        `/api/v1/businesses/${businessId}/reviews?cursor=${encodeURIComponent(cursor)}`,
      );
      if (!response.ok) throw new Error(`reviews page answered ${response.status}`);
      const body = reviewsResponseSchema.parse(await response.json());
      const page = body.data.map(fromReviewWire);
      // A review posted between two pages can shift a row across the boundary.
      setItems((current) => {
        const seen = new Set(current.map((item) => item.id));
        return [...current, ...page.filter((item) => !seen.has(item.id))];
      });
      setCursor(body.meta.page.next_cursor);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }

  if (items.length === 0) return null;

  return (
    <div className="mt-3">
      <ul className="flex flex-col gap-3">
        {items.map((review) => (
          <ReviewItem key={review.id} review={review} />
        ))}
      </ul>
      {failed ? (
        <p role="alert" className="mt-3 text-body-s text-error">
          More reviews could not be loaded. Try again.
        </p>
      ) : null}
      {cursor !== null ? (
        <PendingButton
          type="button"
          variant="outlined"
          size="touch"
          pending={loading}
          onClick={() => void showMore()}
          className="mt-3 w-full"
        >
          Show more reviews
        </PendingButton>
      ) : null}
    </div>
  );
}
