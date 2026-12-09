"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { suspendAction, unsuspendAction } from "./actions";
import type { AdminActionResult } from "./actions";
import { LADDER_COPY, MAX_REASON_LENGTH, reasonProblem } from "./presenter";

// ===========================================================================
// Suspend / lift, from the consumer lookup.
//
// NOTHING IS REBUILT HERE. The two actions are the ones `ladder-panel.tsx`
// calls from a receipt (`suspendAction` / `unsuspendAction` in ./actions.ts),
// which run doc 37's ladder step 4 in `consequences.ts`: table-truth actor
// check, mandatory reason, one audit row, undo on audit failure. The copy is
// `LADDER_COPY`, so the same action reads the same on both screens. This file
// is only a second place to reach them from - the lookup an admin uses when
// there is no receipt to start from.
//
// Same interaction rule as the ladder panel (doc 31 section 11): the button
// OPENS a reason box, and only a typed reason enables the control that acts.
//
// The ladder actions revalidate the fraud and receipt screens, not this one,
// so a success asks the router to re-read this page: the row's state comes
// from the server, never from an optimistic flip.
// ===========================================================================

export interface ConsumerSuspendControlProps {
  profileId: string;
  isSuspended: boolean;
  /** doc 01's matrix: support sees the control and can operate none of it. */
  canAct: boolean;
}

export function ConsumerSuspendControl({ profileId, isSuspended, canAct }: ConsumerSuspendControlProps) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [result, setResult] = React.useState<AdminActionResult | null>(null);
  const [pending, startTransition] = React.useTransition();

  const copy = LADDER_COPY[isSuspended ? "unsuspend" : "suspend"];
  const reasonInvalid = reasonProblem(reason) !== null;
  const fieldId = `suspend-reason-${profileId}`;

  function toggle(): void {
    setResult(null);
    setReason("");
    setOpen((current) => !current);
  }

  function submit(): void {
    const problem = reasonProblem(reason);
    if (problem !== null) {
      setResult({ ok: false, code: "REASON_REQUIRED", message: problem });
      return;
    }
    startTransition(async () => {
      const run = isSuspended ? unsuspendAction : suspendAction;
      const outcome = await run({ profileId, reason: reason.trim() });
      setResult(outcome);
      if (outcome.ok) {
        setOpen(false);
        setReason("");
        router.refresh();
      }
    });
  }

  return (
    <div className="flex flex-col gap-2">
      <div>
        <Button
          type="button"
          size="sm"
          variant={copy.destructive ? "outlined" : "tonal"}
          disabled={!canAct}
          aria-expanded={open}
          onClick={toggle}
          className={cn(copy.destructive && "border-error text-error")}
        >
          {open ? "Cancel" : copy.label}
        </Button>
      </div>

      {/* Outside the reason box: a success closes the box, so a message inside
          it could never be seen. */}
      {result !== null && result.ok && (
        <p role="status" className="text-body-s text-primary">
          {result.message}
        </p>
      )}

      {open && (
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
            placeholder="What did you find, and where. This is the record."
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
              disabled={pending || reasonInvalid}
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
