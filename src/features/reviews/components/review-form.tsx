"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { PendingButton } from "@/components/ui/pending-button";
import { cn } from "@/lib/utils";

import { deleteReviewAction, submitReviewAction } from "../actions";
import { REVIEW_COMMENT_MAX, REVIEW_EDIT_WINDOW_DAYS } from "../schemas";
import type { MyReview, ReviewActionResult } from "../types";

const STARS = [1, 2, 3, 4, 5] as const;

/**
 * "Write a review" / "Edit your review", and delete.
 *
 * Nothing here decides who may review: the page only renders this for a
 * consumer the database said may write (`canWrite`), and `submit_review`
 * decides again on every save. The state shown after a save comes from the
 * server (`router.refresh()`), never from an optimistic guess.
 *
 * The rating is five real radio buttons, so it works with a keyboard and a
 * screen reader as a radio group does; the stars are only how they are drawn.
 */
export function ReviewForm({
  businessId,
  existing,
  canWrite,
}: {
  businessId: string;
  /** The caller's own live review here, if any. */
  existing: MyReview | null;
  /** False when the caller may only delete (edit window closed, suspended, ...). */
  canWrite: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [rating, setRating] = React.useState<number>(existing?.rating ?? 0);
  const [comment, setComment] = React.useState<string>(existing?.comment ?? "");
  const [confirmingDelete, setConfirmingDelete] = React.useState(false);
  const [result, setResult] = React.useState<ReviewActionResult | null>(null);
  const [pending, startTransition] = React.useTransition();

  const groupId = React.useId();
  const commentId = `${groupId}-comment`;

  function finish(outcome: ReviewActionResult): void {
    setResult(outcome);
    if (outcome.ok) {
      setOpen(false);
      setConfirmingDelete(false);
      router.refresh();
    }
  }

  function save(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (rating < 1) {
      setResult({ ok: false, code: "INVALID_INPUT", message: "Choose a rating from 1 to 5 stars." });
      return;
    }
    startTransition(async () => {
      finish(await submitReviewAction({ businessId, rating, comment }));
    });
  }

  function remove(): void {
    startTransition(async () => {
      const outcome = await deleteReviewAction({ businessId });
      if (outcome.ok) {
        setRating(0);
        setComment("");
      }
      finish(outcome);
    });
  }

  return (
    <div className="mt-3">
      {result !== null && result.ok ? (
        <p role="status" className="mb-2 text-body-s text-primary">
          {result.message}
        </p>
      ) : null}

      {!open ? (
        <div className="flex flex-wrap items-center gap-2">
          {canWrite ? (
            <Button
              type="button"
              variant="tonal"
              size="touch"
              onClick={() => {
                setResult(null);
                setOpen(true);
              }}
            >
              {existing ? "Edit your review" : "Write a review"}
            </Button>
          ) : null}
          {existing && !confirmingDelete ? (
            <Button type="button" variant="text" size="touch" onClick={() => setConfirmingDelete(true)}>
              Delete your review
            </Button>
          ) : null}
        </div>
      ) : (
        <form onSubmit={save} className="rounded-md3-md border border-outline-variant bg-surface p-4">
          <fieldset disabled={pending}>
            <legend className="text-label-l text-on-surface">Your rating</legend>
            <div className="mt-1 flex">
              {STARS.map((star) => (
                <label
                  key={star}
                  className={cn(
                    "flex size-12 cursor-pointer items-center justify-center rounded-full text-headline-s",
                    "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary",
                    star <= rating ? "text-primary" : "text-outline-variant",
                  )}
                >
                  <input
                    type="radio"
                    name={`${groupId}-rating`}
                    value={star}
                    checked={rating === star}
                    onChange={() => setRating(star)}
                    className="sr-only"
                  />
                  <span aria-hidden>★</span>
                  <span className="sr-only">{star === 1 ? "1 star" : `${star} stars`}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <label htmlFor={commentId} className="mt-3 block text-label-l text-on-surface">
            Your review (optional)
          </label>
          <textarea
            id={commentId}
            value={comment}
            disabled={pending}
            maxLength={REVIEW_COMMENT_MAX}
            rows={4}
            onChange={(event) => setComment(event.target.value)}
            placeholder="What did you order, and how was it?"
            className="mt-1 w-full rounded-md3-xs border border-outline bg-surface p-3 text-body-l text-on-surface outline-none placeholder:text-on-surface-variant focus-visible:border-primary focus-visible:ring-1 focus-visible:ring-primary"
          />
          <p className="mt-1 text-body-s text-on-surface-variant">
            {comment.length.toLocaleString("en-PH")} of {REVIEW_COMMENT_MAX.toLocaleString("en-PH")}{" "}
            characters. Your first name is shown with your review. You can edit it for{" "}
            {REVIEW_EDIT_WINDOW_DAYS} days.
          </p>

          {result !== null && !result.ok ? (
            <p role="alert" className="mt-2 text-body-s text-error">
              {result.message}
            </p>
          ) : null}

          <div className="mt-3 flex flex-wrap gap-2">
            <PendingButton type="submit" size="touch" pending={pending} pendingLabel="Saving">
              Save review
            </PendingButton>
            <Button
              type="button"
              variant="text"
              size="touch"
              disabled={pending}
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
          </div>
        </form>
      )}

      {confirmingDelete && !open ? (
        <div className="mt-2 rounded-md3-md border border-outline-variant bg-surface p-4">
          <p className="text-body-m text-on-surface">
            Delete your review? Your rating and comment will no longer be shown. You can post
            again only within {REVIEW_EDIT_WINDOW_DAYS} days of when you first posted it.
          </p>
          {result !== null && !result.ok ? (
            <p role="alert" className="mt-2 text-body-s text-error">
              {result.message}
            </p>
          ) : null}
          <div className="mt-3 flex flex-wrap gap-2">
            <PendingButton
              type="button"
              size="touch"
              pending={pending}
              pendingLabel="Deleting"
              onClick={remove}
              className="bg-error text-on-error"
            >
              Delete review
            </PendingButton>
            <Button
              type="button"
              variant="text"
              size="touch"
              disabled={pending}
              onClick={() => setConfirmingDelete(false)}
            >
              Keep it
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
