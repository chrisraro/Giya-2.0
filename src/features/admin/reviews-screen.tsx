import { EmptyState } from "@/components/consumer/empty-state";
import { cn } from "@/lib/utils";

import { ReviewModerationControl } from "./review-moderation-control";
import type { AdminReviewItem } from "./reviews";

// ===========================================================================
// `/admin/reviews`: every live review on the platform, the ones a business
// reported first. A server component; the only client island is the
// moderation control on each card.
//
// The stars are text glyphs: the star icon is not in the app's icon-font subset.
// ===========================================================================

const STATUS_LABEL: Record<AdminReviewItem["status"], string> = {
  published: "Visible",
  flagged: "Held",
  removed: "Hidden",
};

function ReviewCard({ item, canAct }: { item: AdminReviewItem; canAct: boolean }) {
  const headingId = `review-${item.id}`;
  const reported = item.reportedAt !== null;

  return (
    <li
      aria-labelledby={headingId}
      className="flex flex-col gap-4 rounded-md3-md border border-outline-variant bg-surface-container-lowest p-5 shadow-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id={headingId} className="min-w-0 truncate text-title-m font-semibold text-on-surface">
          {item.businessName ?? item.businessId}
        </h2>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {reported && (
            <span className="inline-flex items-center rounded-full bg-error-container px-2.5 py-0.5 text-label-m text-on-error-container">
              Reported
            </span>
          )}
          <span
            className={cn(
              "inline-flex items-center rounded-full px-2.5 py-0.5 text-label-m",
              item.status === "published"
                ? "bg-surface-container-high text-on-surface-variant"
                : "bg-secondary-container text-on-secondary-container",
            )}
          >
            {STATUS_LABEL[item.status]}
          </span>
        </div>
      </div>

      <div>
        <p className="text-body-s text-on-surface-variant">
          <span role="img" aria-label={`${item.rating} out of 5 stars`} className="text-primary">
            {"★".repeat(item.rating)}
            <span className="text-outline-variant">{"★".repeat(5 - item.rating)}</span>
          </span>{" "}
          by {item.authorName} on {item.createdAt.slice(0, 10)}
        </p>
        <p className="mt-1 whitespace-pre-line break-words text-body-m text-on-surface">
          {item.comment ?? "No comment, rating only."}
        </p>
      </div>

      {item.replyText && (
        <div className="rounded-md3-sm bg-surface-container p-3">
          <p className="text-label-s text-on-surface-variant">The shop replied</p>
          <p className="whitespace-pre-line break-words text-body-m text-on-surface">{item.replyText}</p>
        </div>
      )}

      {reported && (
        <div className="rounded-md3-sm bg-error-container p-3 text-on-error-container">
          <p className="text-label-s font-medium">
            Why the business reported it{item.reportedAt ? ` (${item.reportedAt.slice(0, 10)})` : ""}
          </p>
          <p className="whitespace-pre-line break-words text-body-m">
            {item.reportReason ?? "No reason was recorded."}
          </p>
        </div>
      )}

      {item.status === "removed" && (
        <div className="rounded-md3-sm bg-surface-container p-3">
          <p className="text-label-s text-on-surface-variant">
            Why it was hidden{item.removedAt ? ` (${item.removedAt.slice(0, 10)})` : ""}
          </p>
          <p className="whitespace-pre-line break-words text-body-m text-on-surface">
            {item.removedReason ?? "No reason was recorded."}
          </p>
        </div>
      )}

      <ReviewModerationControl
        reviewId={item.id}
        status={item.status}
        reported={reported}
        canAct={canAct}
      />
    </li>
  );
}

export interface AdminReviewsScreenProps {
  items: readonly AdminReviewItem[];
  reportedCount: number;
  canAct: boolean;
  /** The service-role key is not configured, so nothing could be read. */
  unavailable?: boolean;
  /** Migration 0090 is not applied, so there is no reviews table yet. */
  notMigrated?: boolean;
}

export function AdminReviewsScreen({
  items,
  reportedCount,
  canAct,
  unavailable = false,
  notMigrated = false,
}: AdminReviewsScreenProps) {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-headline-s font-bold text-on-surface">Reviews</h1>
        <p className="text-body-s text-on-surface-variant">
          The newest 50 reviews. Reviews a business reported are listed first. Hiding a review
          removes it from the shop&apos;s page and rating; it is not deleted and can be restored.
        </p>
        {reportedCount > 0 && (
          <p className="mt-1 text-body-s text-on-surface">
            {reportedCount === 1
              ? "1 reported review is waiting for a decision."
              : `${reportedCount} reported reviews are waiting for a decision.`}
          </p>
        )}
      </div>

      {unavailable ? (
        <EmptyState icon="error" title="Reviews could not be loaded" body="Refresh to try again." />
      ) : notMigrated ? (
        <EmptyState
          icon="chat"
          title="Reviews are not switched on yet"
          body="The database update that adds reviews has not been applied. Nothing needs moderating."
        />
      ) : items.length === 0 ? (
        <EmptyState
          icon="chat"
          title="No reviews yet"
          body="When customers review a shop, the reviews appear here."
        />
      ) : (
        <ul className="flex flex-col gap-4">
          {items.map((item) => (
            <ReviewCard key={item.id} item={item} canAct={canAct} />
          ))}
        </ul>
      )}
    </div>
  );
}
