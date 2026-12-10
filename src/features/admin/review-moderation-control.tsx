"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { MAX_REASON_LENGTH, reasonProblem } from "./presenter";
import { moderateReviewAction } from "./reviews-actions";
import type { ReviewModerationActionResult } from "./reviews-actions";
import type { ReviewModerationAction } from "./reviews";

// ===========================================================================
// Hide, restore, or close a report, from `/admin/reviews`.
//
// Same interaction rule as the consumer suspend control (doc 31 section 11):
// the button OPENS a reason box, and only a typed reason enables the control
// that acts. The row's state after a success comes from the server
// (`router.refresh()`), never from an optimistic flip.
// ===========================================================================

const COPY: Record<
  ReviewModerationAction,
  { label: string; description: string; auditAction: string; destructive: boolean }
> = {
  hide: {
    label: "Hide review",
    description:
      "The review leaves the shop's page and its rating at once. The author still sees it, with a note that Giya hid it. You can restore it later.",
    auditAction: "review.hidden",
    destructive: true,
  },
  restore: {
    label: "Restore review",
    description: "The review shows on the shop's page again and counts in its rating.",
    auditAction: "review.restored",
    destructive: false,
  },
  dismiss_report: {
    label: "Keep visible, close report",
    description: "The review stays as it is and the shop's report is closed.",
    auditAction: "review.report_dismissed",
    destructive: false,
  },
};

export interface ReviewModerationControlProps {
  reviewId: string;
  status: "published" | "flagged" | "removed";
  /** True while a business's report on this review is open. */
  reported: boolean;
  /** doc 01's matrix: support sees the controls and can operate none of them. */
  canAct: boolean;
}

export function ReviewModerationControl({ reviewId, status, reported, canAct }: ReviewModerationControlProps) {
  const router = useRouter();
  const [action, setAction] = React.useState<ReviewModerationAction | null>(null);
  const [reason, setReason] = React.useState("");
  const [result, setResult] = React.useState<ReviewModerationActionResult | null>(null);
  const [pending, startTransition] = React.useTransition();

  const offered: ReviewModerationAction[] =
    status === "removed" ? ["restore"] : reported ? ["hide", "dismiss_report"] : ["hide"];
  const copy = action === null ? null : COPY[action];
  const fieldId = `review-reason-${reviewId}`;

  function choose(next: ReviewModerationAction): void {
    setResult(null);
    setReason("");
    setAction((current) => (current === next ? null : next));
  }

  function submit(): void {
    if (action === null) return;
    const problem = reasonProblem(reason);
    if (problem !== null) {
      setResult({ ok: false, code: "REASON_REQUIRED", message: problem });
      return;
    }
    startTransition(async () => {
      const outcome = await moderateReviewAction({ reviewId, action, reason: reason.trim() });
      setResult(outcome);
      if (outcome.ok) {
        setAction(null);
        setReason("");
        router.refresh();
      }
    });
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {offered.map((option) => (
          <Button
            key={option}
            type="button"
            size="sm"
            variant={COPY[option].destructive ? "outlined" : "tonal"}
            disabled={!canAct || pending}
            aria-expanded={action === option}
            onClick={() => choose(option)}
            className={cn(COPY[option].destructive && "border-error text-error")}
          >
            {action === option ? "Cancel" : COPY[option].label}
          </Button>
        ))}
      </div>

      {!canAct && (
        <p className="text-label-s text-on-surface-variant">
          Support accounts are read-only. Ask an admin to take this action.
        </p>
      )}

      {/* Outside the reason box: a success closes the box. */}
      {result !== null && result.ok && (
        <p role="status" className="text-body-s text-primary">
          {result.message}
        </p>
      )}

      {copy !== null && (
        <div className="flex flex-col gap-2 rounded-md3-sm border border-outline-variant p-3">
          <p className="text-body-s text-on-surface-variant">{copy.description}</p>
          <label htmlFor={fieldId} className="text-label-m text-on-surface">
            Why are you doing this? Required.
          </label>
          <textarea
            id={fieldId}
            value={reason}
            disabled={pending}
            maxLength={MAX_REASON_LENGTH}
            onChange={(event) => setReason(event.target.value)}
            rows={2}
            placeholder="What you found. This is the record."
            className="w-full rounded-md3-xs border border-outline bg-surface p-2 text-body-m text-on-surface outline-none focus-visible:ring-2 focus-visible:ring-primary"
          />
          <p className="text-label-s text-on-surface-variant">
            Recorded in the audit log as {copy.auditAction}.
          </p>

          {result !== null && !result.ok && (
            <p role="alert" className="text-body-s text-error">
              {result.message}
            </p>
          )}

          <div>
            <Button
              type="button"
              size="sm"
              variant={copy.destructive ? "filled" : "tonal"}
              disabled={pending || reasonProblem(reason) !== null}
              onClick={submit}
              className={cn(copy.destructive && "bg-error text-on-error")}
            >
              {pending ? "Working" : `Confirm: ${copy.label.toLowerCase()}`}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
