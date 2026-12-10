import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { createServiceRoleClient } from "@/lib/supabase/service";
import type { Database } from "@/lib/supabase/types";

import type { AdminRole } from "./access";
import { canActOnLadder } from "./access";
import { loadEmails } from "./auth-emails";
import { reasonProblem } from "./presenter";

// ===========================================================================
// `/admin/reviews`: read reviews platform-wide, reported ones first, and hide,
// restore or dismiss a report (migration 0090, docs/20-data/26 A25.10).
//
// SERVICE ROLE, NO TENANCY PREDICATE. The fence is `resolveAdminContext()` in
// the page and the action, exactly as ./access.ts describes; nothing in this
// file may be reached without it.
//
// THE WRITE IS ONE RPC, AS ./business-decisions.ts DESCRIBES FOR GO-LIVE.
// `admin_moderate_review` holds the actor re-check, the row lock, the state
// check, the status change and the `audit_logs` row in one transaction, so
// this layer never has to choose between a hidden review with no audit row and
// an audit row for a review that is still showing. The trigger that keeps
// `businesses.rating_avg` runs in that same transaction: a hidden review
// leaves the average at the moment it leaves the page.
//
// What this layer owns: an early reason check so a blank one never reaches
// SQL, the table-truth role read that lets support be told WHY in words, and
// the RPC's stable strings turned into sentences.
//
// BEFORE 0090 IS APPLIED the table and the function do not exist. The reader
// answers `available: false` (the screen says so) and the write answers
// NOT_AVAILABLE. There is deliberately no fallback writer.
// ===========================================================================

export const REVIEW_MODERATION_LIMIT = 50;

export type ReviewModerationAction = "hide" | "restore" | "dismiss_report";

export const REVIEW_MODERATION_ACTIONS: readonly ReviewModerationAction[] = [
  "hide",
  "restore",
  "dismiss_report",
];

export type ReviewModerationErrorCode =
  | "REASON_REQUIRED"
  | "INVALID_INPUT"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID_STATE"
  | "NOT_AVAILABLE"
  | "WRITE_FAILED"
  | "DEPENDENCY_UNAVAILABLE";

export type ReviewModerationOutcome =
  | { ok: true }
  | { ok: false; code: ReviewModerationErrorCode; message: string };

export interface AdminReviewItem {
  id: string;
  businessId: string;
  /** Null when the business row could not be read; the screen shows the id. */
  businessName: string | null;
  /**
   * The author's display name; "Former member" for a deleted account; "Giya
   * member" when the display name is, or may be, part of their email address.
   */
  authorName: string;
  rating: number;
  comment: string | null;
  status: "published" | "flagged" | "removed";
  /** The reason the business gave, while its report is open. */
  reportReason: string | null;
  reportedAt: string | null;
  removedReason: string | null;
  removedAt: string | null;
  replyText: string | null;
  createdAt: string;
}

export interface AdminReviewsView {
  /** False while migration 0090 is not applied. */
  available: boolean;
  items: AdminReviewItem[];
  /** Open reports among `items`. */
  reportedCount: number;
}

export interface AdminReviewsDeps {
  /** MUST be the service-role client. */
  supabase: SupabaseClient<Database>;
}

export function defaultAdminReviewsDeps(): AdminReviewsDeps | null {
  const supabase = createServiceRoleClient();
  if (supabase === null) {
    console.error("[admin/reviews] SUPABASE_SERVICE_ROLE_KEY is not configured; reviews cannot be moderated");
    return null;
  }
  return { supabase };
}

function fail(code: ReviewModerationErrorCode, message: string): ReviewModerationOutcome {
  return { ok: false, code, message };
}

/** 42P01 / PGRST205: the table is missing. 42883 / PGRST202: the function is. */
function isMissingSchema(error: { code?: string }): boolean {
  return ["42P01", "PGRST205", "42883", "PGRST202"].includes(error.code ?? "");
}

interface ReviewRow {
  id: string;
  business_id: string;
  consumer_id: string;
  rating: number;
  comment: string | null;
  status: string;
  flagged_reason: string | null;
  flagged_at: string | null;
  removed_reason: string | null;
  removed_at: string | null;
  reply_text: string | null;
  created_at: string;
}

const NEUTRAL_AUTHOR = "Giya member";

/**
 * The author's name as this screen may show it. The same rule as 0090's
 * `private.review_display_name`, for the same reason: when a signup carries no
 * name, `private.handle_new_user` stores the email's local part as the display
 * name, so a display name can BE most of an address. Neutral when it is blank,
 * contains "@", or equals the local part of the account's email.
 *
 * FAILS CLOSED: when the address could not be read, "is this the local part"
 * cannot be answered, so the name is not shown.
 */
export function moderationAuthorName(displayName: string, email: string | null): string {
  const name = displayName.trim();
  if (name.length === 0 || name.includes("@") || email === null) return NEUTRAL_AUTHOR;
  const localPart = email.trim().split("@")[0] ?? "";
  return name.toLowerCase() === localPart.toLowerCase() ? NEUTRAL_AUTHOR : name;
}

function toStatus(value: string): AdminReviewItem["status"] {
  return value === "removed" || value === "flagged" ? value : "published";
}

/**
 * The newest 50 live reviews with open reports sorted to the top. Null when
 * the service-role key is not configured. Throws on a real read failure: the
 * screen must not show "nothing to moderate" during an outage.
 */
export async function listReviewsForModeration(
  deps: AdminReviewsDeps | null = defaultAdminReviewsDeps(),
): Promise<AdminReviewsView | null> {
  if (deps === null) return null;

  const { data, error } = await deps.supabase
    .from("reviews")
    .select(
      "id, business_id, consumer_id, rating, comment, status, flagged_reason, flagged_at, removed_reason, removed_at, reply_text, created_at",
    )
    .is("deleted_at", null)
    .order("flagged_at", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false })
    .limit(REVIEW_MODERATION_LIMIT);

  if (error) {
    if (isMissingSchema(error)) return { available: false, items: [], reportedCount: 0 };
    throw new Error(`admin reviews read failed: ${error.message}`);
  }

  const rows = (data ?? []) as ReviewRow[];
  if (rows.length === 0) return { available: true, items: [], reportedCount: 0 };

  // Two batched lookups, never one per row. Names are labels on a list that
  // already loaded, so a failed lookup degrades to no label.
  const businessIds = [...new Set(rows.map((row) => row.business_id))];
  const consumerIds = [...new Set(rows.map((row) => row.consumer_id))];
  const [businesses, profiles] = await Promise.all([
    deps.supabase.from("businesses").select("id, name").in("id", businessIds),
    deps.supabase.from("profiles").select("id, display_name, deleted_at").in("id", consumerIds),
  ]);
  if (businesses.error) console.error("[admin/reviews] business names could not be read", businesses.error);
  if (profiles.error) console.error("[admin/reviews] author names could not be read", profiles.error);

  // Addresses are read only to decide whether a display name is one; they are
  // never put on the item. A deleted account's name is already a placeholder.
  const liveAuthors = (profiles.data ?? []).filter((row) => row.deleted_at === null);
  const emails = await loadEmails(
    deps.supabase,
    liveAuthors.map((row) => row.id),
  );

  const businessNames = new Map((businesses.data ?? []).map((row) => [row.id, row.name]));
  const authors = new Map(
    (profiles.data ?? []).map((row) => [
      row.id,
      row.deleted_at === null
        ? moderationAuthorName(row.display_name, emails.get(row.id) ?? null)
        : "Former member",
    ]),
  );

  const items = rows.map(
    (row): AdminReviewItem => ({
      id: row.id,
      businessId: row.business_id,
      businessName: businessNames.get(row.business_id) ?? null,
      authorName: authors.get(row.consumer_id) ?? NEUTRAL_AUTHOR,
      rating: row.rating,
      comment: row.comment,
      status: toStatus(row.status),
      reportReason: row.flagged_reason,
      reportedAt: row.flagged_at,
      removedReason: row.removed_reason,
      removedAt: row.removed_at,
      replyText: row.reply_text,
      createdAt: row.created_at,
    }),
  );

  return {
    available: true,
    items,
    reportedCount: items.filter((item) => item.reportedAt !== null).length,
  };
}

export interface ReviewModerationInput {
  reviewId: string;
  action: ReviewModerationAction;
  reason: string;
  /** From the session, never from the client. The RPC re-verifies it. */
  actorId: string;
  requestId: string;
}

/**
 * Hide a review, restore a hidden one, or dismiss a business's report.
 *
 * HIDING IS NOT DELETING. The row stays, the author still sees it with a note,
 * and `restore` brings it back. What changes at once is that it leaves the
 * public page, the "show more" endpoint and the shop's average.
 */
export async function moderateReview(
  input: ReviewModerationInput,
  deps: AdminReviewsDeps | null = defaultAdminReviewsDeps(),
): Promise<ReviewModerationOutcome> {
  if (deps === null) return fail("DEPENDENCY_UNAVAILABLE", "This action is not available right now.");

  const problem = reasonProblem(input.reason);
  if (problem !== null) return fail("REASON_REQUIRED", problem);

  // Table truth, as ./points-adjust.ts does and for the same reason: the page
  // gate ran before the admin typed anything. The RPC checks again; this read
  // exists so support is told why, in words.
  const { data: admin, error: adminError } = await deps.supabase
    .from("platform_admins")
    .select("role, is_active")
    .eq("user_id", input.actorId)
    .eq("is_active", true)
    .maybeSingle<{ role: string; is_active: boolean }>();

  if (adminError !== null || admin === null) {
    if (adminError !== null) console.error("[admin/reviews] actor verification failed", adminError);
    return fail("FORBIDDEN", "Your admin access could not be confirmed. Sign in again.");
  }
  if (!canActOnLadder(admin.role as AdminRole)) {
    return fail("FORBIDDEN", "Support accounts are read-only. Ask an admin to take this action.");
  }

  const { error } = await deps.supabase.rpc("admin_moderate_review", {
    p_review_id: input.reviewId,
    p_actor_id: input.actorId,
    p_action: input.action,
    p_reason: input.reason.trim(),
    p_request_id: input.requestId,
  });

  if (error === null) return { ok: true };

  if (isMissingSchema(error)) {
    return fail(
      "NOT_AVAILABLE",
      "Review moderation is not available yet. The database update it needs has not been applied. Nothing was changed.",
    );
  }

  const message = error.message ?? "";
  if (message.includes("MODERATION_REASON_REQUIRED")) {
    return fail("REASON_REQUIRED", "A reason is required. It is recorded in the audit log.");
  }
  if (message.includes("MODERATION_FORBIDDEN")) {
    return fail("FORBIDDEN", "Your admin access could not be confirmed. Sign in again.");
  }
  if (message.includes("MODERATION_INPUT_INVALID")) {
    return fail("INVALID_INPUT", "That request could not be read. Refresh and try again.");
  }
  if (message.includes("REVIEW_NOT_FOUND")) {
    return fail("NOT_FOUND", "That review no longer exists. Its author may have deleted it.");
  }
  if (message.includes("MODERATION_INVALID_STATE")) {
    return fail(
      "INVALID_STATE",
      "This review is no longer in that state. Someone may have decided it already; refresh the list.",
    );
  }
  console.error("[admin/reviews] moderation failed", error);
  return fail("WRITE_FAILED", "That did not go through. Nothing was changed.");
}
