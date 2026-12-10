"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { PendingButton } from "@/components/ui/pending-button";

import { replyToReviewAction, reportReviewAction } from "../actions";
import { formatReviewDate } from "../format";
import { REVIEW_REPLY_MAX, REVIEW_REPORT_REASON_MAX } from "../schemas";
import type { PortalReview, ReviewActionResult } from "../types";

import { ReviewItem } from "./review-item";

type Panel = "reply" | "report" | null;

/**
 * One review in the business portal, with the two things a shop may do about
 * it: answer in public, and ask Giya to look at it.
 *
 * A shop cannot edit, hide or delete a review, and nothing here pretends to.
 * Reporting does not hide anything either: the review stays visible until a
 * Giya admin decides, and the card says so before the report is sent.
 */
export function PortalReviewCard({ review }: { review: PortalReview }) {
  const router = useRouter();
  const [panel, setPanel] = React.useState<Panel>(null);
  const [text, setText] = React.useState("");
  const [result, setResult] = React.useState<ReviewActionResult | null>(null);
  const [pending, startTransition] = React.useTransition();
  const fieldId = React.useId();

  const published = review.status === "published";
  const isReply = panel === "reply";
  const limit = isReply ? REVIEW_REPLY_MAX : REVIEW_REPORT_REASON_MAX;

  function open(next: Exclude<Panel, null>): void {
    setResult(null);
    setText(next === "reply" ? (review.replyText ?? "") : "");
    setPanel(next);
  }

  function submit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    startTransition(async () => {
      const outcome = isReply
        ? await replyToReviewAction({ reviewId: review.id, reply: text })
        : await reportReviewAction({ reviewId: review.id, reason: text });
      setResult(outcome);
      if (outcome.ok) {
        setPanel(null);
        router.refresh();
      }
    });
  }

  return (
    <ReviewItem review={review}>
      {review.status === "removed" ? (
        <p className="mt-3 rounded-md3-sm bg-surface-container p-3 text-body-s text-on-surface">
          Giya has hidden this review. Customers cannot see it and it does not count in your rating.
        </p>
      ) : null}
      {review.status === "flagged" ? (
        <p className="mt-3 rounded-md3-sm bg-surface-container p-3 text-body-s text-on-surface">
          Giya is checking this review. Customers cannot see it for now.
        </p>
      ) : null}
      {published && review.reportReason ? (
        <p className="mt-3 rounded-md3-sm bg-surface-container p-3 text-body-s text-on-surface">
          You reported this review
          {review.reportedAt ? ` on ${formatReviewDate(review.reportedAt)}` : ""}: “{review.reportReason}”
          It stays visible until Giya has looked at it.
        </p>
      ) : null}

      {result !== null && result.ok ? (
        <p role="status" className="mt-3 text-body-s text-primary">
          {result.message}
        </p>
      ) : null}

      {published && panel === null ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button type="button" variant="tonal" size="sm" onClick={() => open("reply")}>
            {review.replyText ? "Edit reply" : "Reply"}
          </Button>
          <Button type="button" variant="text" size="sm" onClick={() => open("report")}>
            {review.reportReason ? "Change report" : "Report to Giya"}
          </Button>
        </div>
      ) : null}

      {published && panel !== null ? (
        <form onSubmit={submit} className="mt-3 rounded-md3-sm border border-outline-variant p-3">
          <label htmlFor={fieldId} className="text-label-l text-on-surface">
            {isReply ? "Your public reply" : "Why should Giya look at this review?"}
          </label>
          <textarea
            id={fieldId}
            value={text}
            disabled={pending}
            maxLength={limit}
            rows={3}
            required
            onChange={(event) => setText(event.target.value)}
            className="mt-1 w-full rounded-md3-xs border border-outline bg-surface p-2 text-body-m text-on-surface outline-none focus-visible:ring-2 focus-visible:ring-primary"
          />
          <p className="mt-1 text-body-s text-on-surface-variant">
            {isReply
              ? "Everyone who opens your shop's page can read this under the review. You can edit it later."
              : "Only Giya reads this. The review stays visible until Giya has decided."}{" "}
            {text.length.toLocaleString("en-PH")} of {limit.toLocaleString("en-PH")} characters.
          </p>
          {result !== null && !result.ok ? (
            <p role="alert" className="mt-2 text-body-s text-error">
              {result.message}
            </p>
          ) : null}
          <div className="mt-3 flex flex-wrap gap-2">
            <PendingButton
              type="submit"
              size="sm"
              pending={pending}
              disabled={text.trim().length === 0}
              pendingLabel="Sending"
            >
              {isReply ? "Post reply" : "Send report"}
            </PendingButton>
            <Button type="button" variant="text" size="sm" disabled={pending} onClick={() => setPanel(null)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : null}
    </ReviewItem>
  );
}
