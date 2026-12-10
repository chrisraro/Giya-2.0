import type { ReactNode } from "react";

import { formatReviewDate } from "../format";
import type { PublicReview } from "../types";

import { StarRating } from "./star-rating";

/**
 * One review as anyone may see it: first name, stars, date, the comment, and
 * the shop's reply. No hooks and no directive, so the server-rendered first
 * page and the client-rendered "show more" pages draw the same markup.
 *
 * `children` is where the portal puts its reply and report controls.
 */
export function ReviewItem({ review, children }: { review: PublicReview; children?: ReactNode }) {
  const date = formatReviewDate(review.createdAt);

  return (
    <li className="rounded-md3-md border border-outline-variant bg-surface p-4">
      <div className="flex items-start justify-between gap-3">
        <p className="min-w-0 truncate text-title-s text-on-surface">{review.reviewerName}</p>
        <p className="shrink-0 text-body-s text-on-surface-variant">
          {date}
          {review.edited ? " · Edited" : ""}
        </p>
      </div>
      <StarRating
        value={review.rating}
        label={`${review.rating} out of 5 stars`}
        className="mt-1 text-title-m"
      />
      {review.comment ? (
        <p className="mt-2 whitespace-pre-line break-words text-body-m text-on-surface">
          {review.comment}
        </p>
      ) : null}
      {review.replyText ? (
        <div className="mt-3 rounded-md3-sm bg-surface-container p-3">
          <p className="text-label-m text-on-surface-variant">Reply from the shop</p>
          <p className="mt-1 whitespace-pre-line break-words text-body-m text-on-surface">
            {review.replyText}
          </p>
        </div>
      ) : null}
      {children}
    </li>
  );
}
