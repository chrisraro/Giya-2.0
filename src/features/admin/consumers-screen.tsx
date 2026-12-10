import { EmptyState } from "@/components/consumer/empty-state";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { ConsumerSuspendControl } from "./consumer-suspend-control";
import { PointsAdjustControl } from "./points-adjust-control";
import type { AdminConsumerItem } from "./types";

// ===========================================================================
// `/admin/consumers` (doc 31 section 4.2): look an account up, see whether it
// is suspended and why, and reach the suspension ladder from there.
//
// A server component. The search is a plain GET form, so it works without
// JavaScript, the query lives in the URL an admin can paste to a colleague,
// and the filtering happens in the reader - never over a list already sent to
// the browser. The client islands are the suspend control and, for
// admins who may act, the points adjustment control (doc 35 section 8).
// ===========================================================================

function Fact({ label, value, muted = false }: { label: string; value: string; muted?: boolean }) {
  return (
    <div className="min-w-0">
      <p className="text-label-s text-on-surface-variant">{label}</p>
      <p className={cn("truncate text-body-m", muted ? "text-on-surface-variant" : "text-on-surface")}>
        {value}
      </p>
    </div>
  );
}

function ConsumerCard({ item, canAct }: { item: AdminConsumerItem; canAct: boolean }) {
  const headingId = `consumer-${item.profileId}`;

  return (
    <li
      aria-labelledby={headingId}
      className="flex flex-col gap-4 rounded-md3-md border border-outline-variant bg-surface-container-lowest p-5 shadow-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id={headingId} className="truncate text-title-m font-semibold text-on-surface">
          {item.displayName}
        </h2>
        <span
          className={cn(
            "inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-label-m",
            item.isSuspended
              ? "bg-error-container text-on-error-container"
              : "bg-surface-container-high text-on-surface-variant",
          )}
        >
          {item.isSuspended ? "Suspended" : "Active"}
        </span>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        {/* "Not read" and "Not set" are different facts: the first is a failed
            lookup, the second is a consumer who never chose a city. */}
        <Fact label="Email" value={item.email ?? "Not read"} muted={item.email === null} />
        <Fact label="City" value={item.cityName ?? "Not set"} muted={item.cityName === null} />
        <Fact label="Joined" value={item.joinedAt.slice(0, 10)} />
      </div>

      {item.isSuspended && (
        <div className="rounded-md3-sm bg-error-container p-3 text-on-error-container">
          <p className="text-label-s font-medium">Why this account is suspended</p>
          <p className="text-body-m">{item.suspendedReason ?? "No reason was recorded."}</p>
        </div>
      )}

      <ConsumerSuspendControl
        profileId={item.profileId}
        isSuspended={item.isSuspended}
        canAct={canAct}
      />

      {/* Not rendered at all for support, rather than rendered disabled: the
          form shows per-business balances, and a read-only role has no use for
          a money form it can never submit. The action and the RPC refuse
          support independently of this. */}
      {canAct && (
        <PointsAdjustControl consumerId={item.profileId} businesses={item.pointsBusinesses} />
      )}
    </li>
  );
}

export interface AdminConsumersScreenProps {
  items: readonly AdminConsumerItem[];
  /** The search that was applied, or null when the newest accounts are listed. */
  query: string | null;
  /** Something under two characters was typed, so no search ran. */
  tooShort: boolean;
  /**
   * The search that ran matched email addresses on any part (0086 is applied).
   * False before that migration, when only a whole address can match.
   */
  partialEmail?: boolean;
  canAct: boolean;
  unavailable?: boolean;
}

export function AdminConsumersScreen({
  items,
  query,
  tooShort,
  partialEmail = false,
  canAct,
  unavailable = false,
}: AdminConsumersScreenProps) {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-headline-s font-bold text-on-surface">Consumer Management</h1>
        <p className="text-body-s text-on-surface-variant">
          Look up an account by name or by email address. The newest 50 are listed until you
          search.
        </p>
      </div>

      <form method="get" action="/admin/consumers" role="search" className="flex flex-wrap items-end gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <label htmlFor="consumer-search" className="text-label-m text-on-surface">
            Name or email
          </label>
          <input
            id="consumer-search"
            type="search"
            name="q"
            defaultValue={query ?? ""}
            placeholder="At least 2 characters"
            className="w-full rounded-md3-xs border border-outline bg-surface p-2 text-body-m text-on-surface outline-none focus-visible:ring-2 focus-visible:ring-primary"
          />
        </div>
        <Button type="submit" size="sm" variant="tonal">
          Search
        </Button>
      </form>

      {tooShort && (
        <p className="text-body-s text-on-surface-variant">
          Type at least 2 characters to search. Showing the newest accounts instead.
        </p>
      )}

      {!canAct && (
        <p
          role="note"
          className="rounded-md3-sm border border-outline bg-surface-container p-3 text-body-s text-on-surface"
        >
          Your account is read-only. You can see every account here. You cannot suspend or
          restore one, or adjust its points.
        </p>
      )}

      {unavailable ? (
        <div
          role="alert"
          className="rounded-md3-md border border-outline bg-surface-container p-4 text-body-m text-on-surface"
        >
          Accounts cannot be loaded right now. Do not read this as nobody matching. Try again
          shortly.
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon="person_search"
          title={query === null ? "No consumer accounts yet" : `No consumer matches "${query}"`}
          body={
            query === null
              ? "Accounts appear here as people sign up."
              : partialEmail
                ? "Names match on any part. Email addresses match on any part of at least 3 characters."
                : "Names match on any part. An email only matches when the whole address is typed."
          }
          className="border border-outline-variant bg-surface-container-lowest"
        />
      ) : (
        <ul className="flex flex-col gap-4">
          {items.map((item) => (
            <ConsumerCard key={item.profileId} item={item} canAct={canAct} />
          ))}
        </ul>
      )}
    </div>
  );
}
