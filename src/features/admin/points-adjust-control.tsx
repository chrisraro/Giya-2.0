"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";

import { adjustPointsAction } from "./points-adjust-actions";
import type { PointsAdjustActionResult } from "./points-adjust-actions";
import { MAX_REASON_LENGTH, reasonProblem } from "./presenter";
import type { AdminPointsBusiness } from "./types";

// ===========================================================================
// "Adjust points", from the consumer lookup (doc 35 section 8).
//
// Same interaction rule as the suspend control beside it (doc 31 section 11):
// the button OPENS a form, and only a typed reason enables the control that
// acts. The balance shown here is the one the page read; the RPC re-reads it
// under a row lock and is the one that decides, so the "after" figure is a
// preview and a stale one is refused server-side, not trusted.
//
// THE IDEMPOTENCY KEY is minted when the form opens and kept until it closes.
// A double click, or a retry after a response that never arrived, sends the
// same key and the RPC answers with the first result instead of writing twice.
// A success closes the form, so a second adjustment always gets a new key.
//
// The amount limit is not restated here: the action and the RPC both enforce
// it and say so, and a third copy of the number would be the one that drifts.
// ===========================================================================

export interface PointsAdjustControlProps {
  consumerId: string;
  /** Null when the balances could not be read; `[]` when there are none. */
  businesses: readonly AdminPointsBusiness[] | null;
}

const FIELD_CLASS =
  "w-full rounded-md3-xs border border-outline bg-surface p-2 text-body-m text-on-surface outline-none focus-visible:ring-2 focus-visible:ring-primary";

/** A signed whole number that is not zero, or null. `1.5`, `1e3` and `` are null. */
function parseDelta(text: string): number | null {
  if (!/^[+-]?\d+$/.test(text.trim())) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) && value !== 0 ? value : null;
}

export function PointsAdjustControl({ consumerId, businesses }: PointsAdjustControlProps) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [businessId, setBusinessId] = React.useState(businesses?.[0]?.businessId ?? "");
  const [amount, setAmount] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [key, setKey] = React.useState("");
  const [result, setResult] = React.useState<PointsAdjustActionResult | null>(null);
  const [pending, startTransition] = React.useTransition();

  if (businesses === null) {
    return (
      <p className="text-body-s text-on-surface-variant">
        Points balances could not be read, so points cannot be adjusted from here right now.
      </p>
    );
  }
  if (businesses.length === 0) {
    return (
      <p className="text-body-s text-on-surface-variant">
        This account has no points record at any business, so there is nothing to adjust.
      </p>
    );
  }

  const business = businesses.find((entry) => entry.businessId === businessId) ?? null;
  const delta = parseDelta(amount);
  const after = business === null || delta === null ? null : business.pointsBalance + delta;
  const overdraws = after !== null && after < 0;
  const blocked = business === null || delta === null || overdraws || reasonProblem(reason) !== null;
  const ids = {
    business: `adjust-business-${consumerId}`,
    amount: `adjust-amount-${consumerId}`,
    reason: `adjust-reason-${consumerId}`,
  };

  function toggle(): void {
    setResult(null);
    setAmount("");
    setReason("");
    // In the handler, not during render: a key minted while rendering would
    // change on every re-render and defeat the retry it exists for.
    if (!open) setKey(crypto.randomUUID());
    setOpen((current) => !current);
  }

  function submit(): void {
    if (business === null || delta === null || blocked) return;
    startTransition(async () => {
      const outcome = await adjustPointsAction({
        consumerId,
        businessId: business.businessId,
        delta,
        reason: reason.trim(),
        idempotencyKey: key,
      });
      setResult(outcome);
      if (outcome.ok) {
        setOpen(false);
        setAmount("");
        setReason("");
        // The new balance comes from the server, never from arithmetic here.
        router.refresh();
      }
    });
  }

  return (
    <div className="flex flex-col gap-2">
      <div>
        <Button type="button" size="sm" variant="tonal" aria-expanded={open} onClick={toggle}>
          {open ? "Cancel" : "Adjust points"}
        </Button>
      </div>

      {/* Outside the form: a success closes it, so a message inside could never be seen. */}
      {result !== null && result.ok && (
        <p role="status" className="text-body-s text-primary">
          {result.message}
        </p>
      )}

      {open && (
        <div className="flex flex-col gap-2 rounded-md3-sm border border-outline-variant p-3">
          <p className="text-body-s text-on-surface-variant">
            Adds one correction to the points ledger at one business. Earlier entries are never
            edited.
          </p>

          <label htmlFor={ids.business} className="text-label-m text-on-surface">
            Business
          </label>
          <select
            id={ids.business}
            value={businessId}
            disabled={pending}
            onChange={(event) => setBusinessId(event.target.value)}
            className={FIELD_CLASS}
          >
            {businesses.map((entry) => (
              <option key={entry.businessId} value={entry.businessId}>
                {entry.businessName} ({entry.pointsBalance.toLocaleString("en-PH")} points)
              </option>
            ))}
          </select>

          <label htmlFor={ids.amount} className="text-label-m text-on-surface">
            Points to add. Use a minus sign to remove points.
          </label>
          <input
            id={ids.amount}
            type="number"
            step={1}
            value={amount}
            disabled={pending}
            onChange={(event) => setAmount(event.target.value)}
            placeholder="For example 150 or -150"
            className={FIELD_CLASS}
          />

          {after !== null && business !== null && !overdraws && (
            <p className="text-body-s text-on-surface-variant">
              Balance at {business.businessName}: {business.pointsBalance.toLocaleString("en-PH")}{" "}
              now, {after.toLocaleString("en-PH")} after.
            </p>
          )}
          {overdraws && business !== null && (
            <p role="alert" className="text-body-s text-error">
              This account only has {business.pointsBalance.toLocaleString("en-PH")} points at{" "}
              {business.businessName}. A balance cannot go below zero.
            </p>
          )}

          <label htmlFor={ids.reason} className="text-label-m text-on-surface">
            Why are you doing this? Required.
          </label>
          <textarea
            id={ids.reason}
            value={reason}
            disabled={pending}
            maxLength={MAX_REASON_LENGTH}
            onChange={(event) => setReason(event.target.value)}
            rows={2}
            placeholder="What is being corrected, and where you saw it. This is the record."
            className={FIELD_CLASS}
          />
          <p className="text-label-s text-on-surface-variant">
            Recorded in the audit log as points.adjusted. The customer sees the adjustment in their
            wallet, without this reason.
          </p>

          {result !== null && !result.ok && (
            <p role="alert" className="text-body-s text-error">
              {result.message}
            </p>
          )}

          <div>
            <Button type="button" size="sm" variant="filled" disabled={pending || blocked} onClick={submit}>
              {pending ? "Working" : "Confirm adjustment"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
