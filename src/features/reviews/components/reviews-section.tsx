import { formatAverage, reviewCountLabel } from "../format";
import { BLOCK_REASON_MESSAGES } from "../messages";
import type { MyReviewState, ReviewsPage } from "../types";

import { ReviewForm } from "./review-form";
import { ReviewList } from "./review-list";
import { StarRating } from "./star-rating";

/** What the author is told when their own review is not public. */
const OWN_STATUS_NOTE = {
  published: null,
  flagged: "Giya is checking your review. Other customers cannot see it for now.",
  removed: "Giya has hidden your review. Other customers cannot see it, and it does not count in the rating.",
} as const;

/**
 * The Reviews block on /b/[slug]: the average, the count, the newest reviews,
 * and (for a signed-in consumer) the control to write one or the one sentence
 * saying why they cannot.
 *
 * `page.available` false means migration 0090 is not applied yet. That renders
 * exactly like a shop nobody has reviewed, with no write control, and is never
 * an error: the code deploys before the migration does.
 *
 * `viewer` null means signed out (or reviews unavailable): reading needs no
 * account, so a visitor sees the reviews and no form.
 */
export function ReviewsSection({
  businessId,
  page,
  viewer,
}: {
  businessId: string;
  page: ReviewsPage;
  viewer: MyReviewState | null;
}) {
  const hasRating = page.ratingAverage !== null && page.ratingCount > 0;
  const mine = page.available && viewer !== null ? viewer : null;
  const ownNote = mine?.review ? OWN_STATUS_NOTE[mine.review.status] : null;
  const canWrite = mine !== null && mine.blockReason === null && (mine.review?.canEdit ?? true);

  return (
    <section id="reviews" aria-labelledby="reviews-heading" className="mt-6 scroll-mt-4 px-4">
      <h2 id="reviews-heading" className="text-title-l text-on-surface">
        Reviews
      </h2>

      {hasRating && page.ratingAverage !== null ? (
        <p className="mt-1 flex flex-wrap items-center gap-2 text-body-m text-on-surface-variant">
          <StarRating
            value={page.ratingAverage}
            label={`Rated ${formatAverage(page.ratingAverage)} out of 5`}
            className="text-title-l"
          />
          <span>
            <span className="text-title-m text-on-surface">{formatAverage(page.ratingAverage)}</span>{" "}
            out of 5 · {reviewCountLabel(page.ratingCount)}
          </span>
        </p>
      ) : (
        <p className="mt-1 text-body-m text-on-surface-variant">No reviews yet.</p>
      )}

      {ownNote ? (
        <p className="mt-3 rounded-md3-sm bg-surface-container p-3 text-body-s text-on-surface">
          {ownNote}
        </p>
      ) : null}

      {mine !== null && mine.blockReason !== null ? (
        <p className="mt-3 text-body-s text-on-surface-variant">
          {BLOCK_REASON_MESSAGES[mine.blockReason]}
        </p>
      ) : null}

      {mine !== null && mine.blockReason === null && mine.review !== null && !mine.review.canEdit ? (
        <p className="mt-3 text-body-s text-on-surface-variant">
          You reviewed this shop more than 30 days ago, so your review can no longer be edited. If
          you delete it, you cannot post another one here.
        </p>
      ) : null}

      {mine !== null && (canWrite || mine.review !== null) ? (
        <ReviewForm
          businessId={businessId}
          existing={mine.review}
          canWrite={canWrite}
        />
      ) : null}

      <ReviewList
        // See ReviewList: a changed first page restarts the list.
        key={page.items.map((item) => `${item.id}:${item.rating}:${item.edited ? 1 : 0}`).join(",")}
        businessId={businessId}
        initialItems={page.items}
        initialCursor={page.nextCursor}
      />
    </section>
  );
}
