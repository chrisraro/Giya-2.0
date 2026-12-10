// ===========================================================================
// Pure logic for `/admin/audit` (doc 31 section 10): filter validation, the
// keyset cursor, the Manila clock and the before/after summary.
//
// PURE on purpose, like `./presenter.ts`: no IO and no `server-only`, so the
// reader (`./audit-log.ts`) and the screen share one implementation and both
// are testable without a database.
//
// TWO THINGS HERE ARE SECURITY, NOT FORMATTING.
//
//   1. Everything that ends up inside a PostgREST filter string is validated
//      against a strict shape FIRST. The cursor is interpolated into an `or()`
//      expression, where a stray `,` or `)` is a second condition, so
//      `decodeAuditCursor` accepts a timestamp and a uuid and nothing else.
//   2. `before`/`after` are jsonb of unbounded size written by many services.
//      Doc 15 asks writers to minimise them, but the viewer cannot assume every
//      writer did, so they never reach the screen raw: `summariseChange`
//      reduces them to the changed keys, each value clipped, the whole clipped.
// ===========================================================================

import type { AuditLogFilters } from "./types";

export const AUDIT_PAGE_SIZE = 50;
export const AUDIT_PATH = "/admin/audit";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** What PostgREST returns for a `timestamptz`, and nothing looser. */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
/**
 * A PREFIX of 0022's `audit_logs_action_shape`: lowercase segments joined by
 * dots, optionally ending on the dot (`receipt.`). No `%`, no `*`, no comma.
 */
const ACTION_PREFIX = /^[a-z][a-z0-9_]*(\.[a-z0-9_]*)*$/;
const MAX_ACTION_PREFIX_LENGTH = 80;

export type AuditFilterName = "action" | "business" | "actor";

export interface ParsedAuditFilters {
  filters: AuditLogFilters;
  /**
   * Filters that were supplied but malformed. They are NOT applied, and the
   * screen says so: silently showing the unfiltered log to an admin who asked
   * for one business would look like that business's history.
   */
  invalid: AuditFilterName[];
}

function clean(value: string | undefined): string | null {
  const trimmed = (value ?? "").trim();
  return trimmed.length === 0 ? null : trimmed;
}

export function parseAuditFilters(params: {
  action?: string | undefined;
  business?: string | undefined;
  actor?: string | undefined;
}): ParsedAuditFilters {
  const invalid: AuditFilterName[] = [];

  const action = clean(params.action);
  const actionOk =
    action !== null && action.length <= MAX_ACTION_PREFIX_LENGTH && ACTION_PREFIX.test(action);
  if (action !== null && !actionOk) invalid.push("action");

  const business = clean(params.business);
  const businessOk = business !== null && UUID.test(business);
  if (business !== null && !businessOk) invalid.push("business");

  const actor = clean(params.actor);
  const actorOk = actor !== null && UUID.test(actor);
  if (actor !== null && !actorOk) invalid.push("actor");

  return {
    filters: {
      actionPrefix: actionOk ? action : null,
      businessId: businessOk ? business : null,
      actorId: actorOk ? actor : null,
    },
    invalid,
  };
}

// ---------------------------------------------------------------------------
// The cursor
// ---------------------------------------------------------------------------
// Keyset, not offset: the log is append-only and busy, so "page 2" by offset
// shifts under the reader every time a row lands. The key is (created_at, id):
// created_at alone is not unique, and id breaks the tie so no row is skipped or
// shown twice across a page boundary.

const CURSOR_SEPARATOR = "~";

export function encodeAuditCursor(createdAt: string, id: string): string {
  return `${createdAt}${CURSOR_SEPARATOR}${id}`;
}

export function decodeAuditCursor(
  raw: string | undefined,
): { createdAt: string; id: string } | null {
  if (raw === undefined) return null;
  const parts = raw.split(CURSOR_SEPARATOR);
  if (parts.length !== 2) return null;
  const [createdAt, id] = parts as [string, string];
  if (!TIMESTAMP.test(createdAt) || !UUID.test(id)) return null;
  return { createdAt, id };
}

/** `/admin/audit` with the active filters, and the cursor when there is one. */
export function auditHref(filters: AuditLogFilters, cursor: string | null): string {
  const params = new URLSearchParams();
  if (filters.actionPrefix !== null) params.set("action", filters.actionPrefix);
  if (filters.businessId !== null) params.set("business", filters.businessId);
  if (filters.actorId !== null) params.set("actor", filters.actorId);
  if (cursor !== null) params.set("cursor", cursor);
  const query = params.toString();
  return query.length === 0 ? AUDIT_PATH : `${AUDIT_PATH}?${query}`;
}

// ---------------------------------------------------------------------------
// The clock
// ---------------------------------------------------------------------------

const MANILA = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Manila",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/**
 * `YYYY-MM-DD HH:MM PHT`. The rest of this portal prints UTC; the audit log is
 * read by people reconstructing what happened during a Philippine working day,
 * so it prints the wall clock they lived it on and labels it.
 */
export function formatManilaTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  const parts = new Map(MANILA.formatToParts(parsed).map((part) => [part.type, part.value]));
  return `${parts.get("year")}-${parts.get("month")}-${parts.get("day")} ${parts.get("hour")}:${parts.get("minute")} PHT`;
}

// ---------------------------------------------------------------------------
// The before/after summary
// ---------------------------------------------------------------------------

const MAX_VALUE_LENGTH = 40;
const MAX_SUMMARY_LENGTH = 160;

function clip(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function show(value: unknown): string {
  return clip(JSON.stringify(value) ?? "null", MAX_VALUE_LENGTH);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A one-line, bounded description of what an audit row changed, or null when
 * the row carries neither side.
 *
 * Only CHANGED keys are named when both sides are objects, because that is the
 * question the column answers; an unchanged key repeated on both sides is
 * noise that pushes the real change past the clip.
 */
export function summariseChange(before: unknown, after: unknown): string | null {
  const hasBefore = before !== null && before !== undefined;
  const hasAfter = after !== null && after !== undefined;
  if (!hasBefore && !hasAfter) return null;

  let summary: string;
  if (isRecord(before) && isRecord(after)) {
    const keys = Array.from(new Set([...Object.keys(before), ...Object.keys(after)]));
    const changed = keys.filter(
      (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]),
    );
    summary =
      changed.length === 0
        ? "No field changed"
        : changed.map((key) => `${key}: ${show(before[key] ?? null)} → ${show(after[key] ?? null)}`).join("; ");
  } else if (!hasBefore && isRecord(after)) {
    summary = Object.entries(after)
      .map(([key, value]) => `${key}: ${show(value)}`)
      .join("; ");
  } else if (!hasAfter && isRecord(before)) {
    summary = `Removed ${Object.entries(before)
      .map(([key, value]) => `${key}: ${show(value)}`)
      .join("; ")}`;
  } else {
    summary = `${show(before ?? null)} → ${show(after ?? null)}`;
  }

  return clip(summary, MAX_SUMMARY_LENGTH);
}
