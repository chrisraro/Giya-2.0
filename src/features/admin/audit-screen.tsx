import Link from "next/link";

import { EmptyState } from "@/components/consumer/empty-state";
import { Button } from "@/components/ui/button";

import { AUDIT_PAGE_SIZE, AUDIT_PATH, auditHref, formatManilaTime } from "./audit-presenter";
import type { AuditFilterName } from "./audit-presenter";
import { describeActor, describeAuditAction } from "./presenter";
import type { AuditLogFilters, AuditLogItem, AuditLogPage } from "./types";

// ===========================================================================
// `/admin/audit` (doc 31 section 10): the audit log, read-only.
//
// NO MUTATION AFFORDANCE, and none is possible: the table is append-only at
// three layers (0022). The only control on this page is a GET form, and a
// test pins that it stays the only one.
//
// A server component with no client island. Filters and the cursor live in the
// URL, so a page of the log is a link an admin can hand to someone else during
// an investigation and they will see the same rows.
//
// `before`/`after` never arrive here: the reader hands over `changeSummary`, a
// short clipped line, because raw jsonb of any size has no place in a table
// cell and may hold more than the row's audience should scan at a glance.
// ===========================================================================

const FILTER_LABELS: Record<AuditFilterName, string> = {
  action: "Action starts with",
  business: "Business id",
  actor: "Actor id",
};

const INPUT_CLASS =
  "w-full rounded-md3-xs border border-outline bg-surface p-2 text-body-m text-on-surface outline-none focus-visible:ring-2 focus-visible:ring-primary";

function FilterField({
  name,
  value,
  placeholder,
}: {
  name: AuditFilterName;
  value: string | null;
  placeholder: string;
}) {
  const id = `audit-filter-${name}`;
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <label htmlFor={id} className="text-label-m text-on-surface">
        {FILTER_LABELS[name]}
      </label>
      <input
        id={id}
        type="text"
        name={name}
        defaultValue={value ?? ""}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        className={INPUT_CLASS}
      />
    </div>
  );
}

/** A uuid is unreadable at full length in a cell; the tail is what people compare. */
function shortId(id: string): string {
  return id.length <= 8 ? id : `…${id.slice(-8)}`;
}

function AuditRow({ item }: { item: AuditLogItem }) {
  const authority =
    item.actorRole === null ? item.actorKind : `${item.actorKind} · ${item.actorRole}`;

  return (
    <tr className="border-t border-outline-variant align-top">
      <td className="whitespace-nowrap px-3 py-2 text-body-s text-on-surface">
        {formatManilaTime(item.createdAt)}
      </td>
      <td className="px-3 py-2">
        <p className="text-body-s text-on-surface">{describeActor(item.actorKind, item.actorName)}</p>
        <p className="text-label-s text-on-surface-variant">{authority}</p>
      </td>
      <td className="px-3 py-2">
        <p className="break-all font-mono text-body-s text-on-surface">{item.action}</p>
        <p className="text-label-s text-on-surface-variant">{describeAuditAction(item.action)}</p>
      </td>
      <td className="px-3 py-2">
        <p className="text-body-s text-on-surface">{item.entityType}</p>
        {item.entityId !== null && (
          <p className="font-mono text-label-s text-on-surface-variant" title={item.entityId}>
            {shortId(item.entityId)}
          </p>
        )}
      </td>
      <td className="max-w-xs px-3 py-2 text-body-s text-on-surface">
        {item.reason ?? <span className="text-on-surface-variant">None recorded</span>}
      </td>
      <td className="max-w-xs break-words px-3 py-2 font-mono text-label-s text-on-surface-variant">
        {item.changeSummary ?? "No detail"}
      </td>
    </tr>
  );
}

export interface AdminAuditScreenProps {
  /** Null when the log could not be read, which is not the same as empty. */
  page: AuditLogPage | null;
  filters: AuditLogFilters;
  /** Filters that were supplied but malformed, and therefore not applied. */
  invalid: readonly AuditFilterName[];
  /** True past the first page, so there is a way back to the newest rows. */
  hasCursor: boolean;
}

export function AdminAuditScreen({ page, filters, invalid, hasCursor }: AdminAuditScreenProps) {
  const filtered =
    filters.actionPrefix !== null || filters.businessId !== null || filters.actorId !== null;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-headline-s font-bold text-on-surface">System Audit Logs</h1>
        <p className="text-body-s text-on-surface-variant">
          Every recorded action, newest first, {AUDIT_PAGE_SIZE} to a page. Times are Asia/Manila.
          This log cannot be edited from here or anywhere else.
        </p>
      </div>

      <form method="get" action={AUDIT_PATH} className="flex flex-wrap items-end gap-2">
        <FilterField name="action" value={filters.actionPrefix} placeholder="receipt." />
        <FilterField name="business" value={filters.businessId} placeholder="Business uuid" />
        <FilterField name="actor" value={filters.actorId} placeholder="Profile uuid" />
        <Button type="submit" size="sm" variant="tonal">
          Filter
        </Button>
        {filtered && (
          <Link href={AUDIT_PATH} className="px-2 py-1.5 text-label-l font-semibold text-primary hover:underline">
            Clear filters
          </Link>
        )}
      </form>

      {invalid.length > 0 && (
        <p
          role="alert"
          className="rounded-md3-sm border border-outline bg-surface-container p-3 text-body-s text-on-surface"
        >
          Not applied, because the value is not the right shape:{" "}
          {invalid.map((name) => FILTER_LABELS[name]).join(", ")}. An action is lowercase words
          joined by dots, and the ids are full uuids. The rows below are not filtered by it.
        </p>
      )}

      {page === null ? (
        <div
          role="alert"
          className="rounded-md3-md border border-outline bg-surface-container p-4 text-body-m text-on-surface"
        >
          The audit log cannot be loaded right now. Actions are still being recorded; do not read
          this as nothing having happened. Try again shortly.
        </div>
      ) : page.items.length === 0 ? (
        <EmptyState
          icon="history"
          title={filtered ? "No audit entries match these filters" : "Nothing has been recorded yet"}
          body={
            filtered
              ? "Loosen a filter, or clear them to see the whole log."
              : "Entries appear here as soon as an audited action happens."
          }
          className="border border-outline-variant bg-surface-container-lowest"
        />
      ) : (
        <div className="overflow-x-auto rounded-md3-md border border-outline-variant bg-surface-container-lowest">
          <table className="w-full min-w-[56rem] border-collapse text-left">
            <thead>
              <tr className="text-label-m text-on-surface-variant">
                <th scope="col" className="px-3 py-2 font-medium">Time</th>
                <th scope="col" className="px-3 py-2 font-medium">Actor</th>
                <th scope="col" className="px-3 py-2 font-medium">Action</th>
                <th scope="col" className="px-3 py-2 font-medium">Entity</th>
                <th scope="col" className="px-3 py-2 font-medium">Reason</th>
                <th scope="col" className="px-3 py-2 font-medium">Change</th>
              </tr>
            </thead>
            <tbody>
              {page.items.map((item) => (
                <AuditRow key={item.id} item={item} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(hasCursor || (page !== null && page.nextCursor !== null)) && (
        <nav aria-label="Audit log pages" className="flex items-center justify-between gap-3">
          {hasCursor ? (
            <Link
              href={auditHref(filters, null)}
              className="text-label-l font-semibold text-primary hover:underline"
            >
              Back to newest
            </Link>
          ) : (
            <span />
          )}
          {page !== null && page.nextCursor !== null && (
            <Link
              href={auditHref(filters, page.nextCursor)}
              className="text-label-l font-semibold text-primary hover:underline"
            >
              Next {AUDIT_PAGE_SIZE} (older)
            </Link>
          )}
        </nav>
      )}
    </div>
  );
}
