import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { CursorParts } from "@/lib/api/cursor";
import type { Database } from "@/lib/supabase/types";

// The only database access for reviews. Every function takes the client it
// should use, so the caller decides whose session a read runs under and the
// tests need no module mocks.
//
// TWO THINGS THIS FILE IS CAREFUL ABOUT.
//
// 1. "NOT THERE YET" IS NOT "FAILED". The code deploys before migration 0090
//    is applied. Until then the table, the two businesses columns and all the
//    RPCs are missing, and every read answers `{ available: false }` so the
//    page shows "No reviews yet" with no write controls. Any OTHER error is a
//    real failure and throws: an outage must not be shown as "no reviews".
//
// 2. EVERY RPC PAYLOAD IS PARSED. The functions return jsonb, which the
//    generated types call `Json`. Zod is the boundary (CLAUDE.md), so a shape
//    this code does not know throws here instead of half-rendering.

export type ReviewsClient = SupabaseClient<Database>;

/**
 * Postgres and PostgREST codes that mean "0090 is not applied":
 *   42P01 / PGRST205  the table is missing (catalog / schema cache)
 *   42883 / PGRST202  the function is missing (catalog / schema cache)
 *   42703 / PGRST204  the column is missing (businesses.rating_avg)
 */
const SCHEMA_MISSING_CODES = new Set(["42P01", "PGRST205", "42883", "PGRST202", "42703", "PGRST204"]);

export function isReviewsSchemaMissing(error: { code?: string | undefined } | null): boolean {
  return error !== null && error.code !== undefined && SCHEMA_MISSING_CODES.has(error.code);
}

export type Read<T> = { available: true; data: T } | { available: false };

const publicRowSchema = z.object({
  id: z.string(),
  rating: z.number().int().min(1).max(5),
  comment: z.string().nullable(),
  created_at: z.string(),
  edited: z.boolean(),
  reply_text: z.string().nullable(),
  replied_at: z.string().nullable(),
  reviewer_name: z.string(),
});
export type PublicReviewRow = z.infer<typeof publicRowSchema>;

const publicPageSchema = z.object({
  rating_avg: z.number().nullable(),
  rating_count: z.number().int().min(0),
  items: z.array(publicRowSchema),
  has_more: z.boolean(),
});
export type PublicReviewsPayload = z.infer<typeof publicPageSchema>;

const statusSchema = z.enum(["published", "flagged", "removed"]);

const portalRowSchema = publicRowSchema.extend({
  status: statusSchema,
  flagged_reason: z.string().nullable(),
  flagged_at: z.string().nullable(),
});
export type PortalReviewRow = z.infer<typeof portalRowSchema>;

const portalPageSchema = z.object({ items: z.array(portalRowSchema), has_more: z.boolean() });
export type PortalReviewsPayload = z.infer<typeof portalPageSchema>;

const myStateSchema = z.object({
  block_reason: z
    .enum(["NOT_A_CONSUMER", "SUSPENDED", "BUSINESS_NOT_FOUND", "OWN_BUSINESS", "NO_RECEIPT", "WINDOW_CLOSED"])
    .nullable(),
  review: z
    .object({
      id: z.string(),
      rating: z.number().int(),
      comment: z.string().nullable(),
      status: statusSchema,
      can_edit: z.boolean(),
    })
    .nullable(),
});
export type MyReviewStatePayload = z.infer<typeof myStateSchema>;

interface PageArgs {
  businessId: string;
  limit: number;
  cursor: CursorParts | null;
}

/** exactOptionalPropertyTypes: an absent cursor is absent keys, not undefined ones. */
function pageArgs(args: PageArgs) {
  return {
    p_business_id: args.businessId,
    p_limit: args.limit,
    ...(args.cursor ? { p_before: args.cursor.sortKey, p_before_id: args.cursor.id } : {}),
  };
}

/** Published reviews of an ACTIVE business. Works for a signed-out caller. */
export async function readPublicReviews(
  client: ReviewsClient,
  args: PageArgs,
): Promise<Read<PublicReviewsPayload>> {
  const { data, error } = await client.rpc("list_business_reviews", pageArgs(args));
  if (isReviewsSchemaMissing(error)) return { available: false };
  if (error) throw new Error(`list_business_reviews: read failed: ${error.message}`);
  return { available: true, data: publicPageSchema.parse(data) };
}

/** Every live review of the caller's own business. The RPC checks membership. */
export async function readPortalReviews(
  client: ReviewsClient,
  args: PageArgs,
): Promise<Read<PortalReviewsPayload>> {
  const { data, error } = await client.rpc("list_reviews_for_business", pageArgs(args));
  if (isReviewsSchemaMissing(error)) return { available: false };
  if (error) throw new Error(`list_reviews_for_business: read failed: ${error.message}`);
  return { available: true, data: portalPageSchema.parse(data) };
}

/** The signed-in caller's own review here, and whether they may write one. */
export async function readMyReviewState(
  client: ReviewsClient,
  businessId: string,
): Promise<Read<MyReviewStatePayload>> {
  const { data, error } = await client.rpc("my_review_state", { p_business_id: businessId });
  if (isReviewsSchemaMissing(error)) return { available: false };
  if (error) throw new Error(`my_review_state: read failed: ${error.message}`);
  return { available: true, data: myStateSchema.parse(data) };
}

export interface RatingRow {
  id: string;
  rating_avg: number | null;
  rating_count: number;
}

/**
 * The two denormalised columns for a list of businesses, in ONE query. This is
 * what lets /discover show a rating on every card without a query per card.
 */
export async function readBusinessRatings(
  client: ReviewsClient,
  businessIds: readonly string[],
): Promise<{ rows: RatingRow[]; error: { code?: string | undefined; message: string } | null }> {
  const { data, error } = await client
    .from("businesses")
    .select("id, rating_avg, rating_count")
    .in("id", [...businessIds]);
  if (error) return { rows: [], error };
  return { rows: (data ?? []) as RatingRow[], error: null };
}

/**
 * A write's outcome. `raised` is the stable string the function raised
 * (REVIEW_NO_RECEIPT, ...); the service owns the sentence for each.
 */
export type WriteOutcome =
  | { ok: true }
  | { ok: false; unavailable: true }
  | { ok: false; unavailable: false; raised: string };

function toOutcome(label: string, error: { code?: string | undefined; message: string } | null): WriteOutcome {
  if (error === null) return { ok: true };
  if (isReviewsSchemaMissing(error)) return { ok: false, unavailable: true };
  // P0001 is the functions' own refusal and is expected; anything else is not.
  if (error.code !== "P0001") console.error(`[reviews] ${label} failed`, error);
  return { ok: false, unavailable: false, raised: error.message };
}

export async function callSubmitReview(
  client: ReviewsClient,
  input: { businessId: string; rating: number; comment: string | null },
): Promise<WriteOutcome> {
  const { error } = await client.rpc("submit_review", {
    p_business_id: input.businessId,
    p_rating: input.rating,
    ...(input.comment !== null ? { p_comment: input.comment } : {}),
  });
  return toOutcome("submit_review", error);
}

export async function callDeleteMyReview(client: ReviewsClient, businessId: string): Promise<WriteOutcome> {
  const { error } = await client.rpc("delete_my_review", { p_business_id: businessId });
  return toOutcome("delete_my_review", error);
}

export async function callReplyToReview(
  client: ReviewsClient,
  input: { reviewId: string; reply: string },
): Promise<WriteOutcome> {
  const { error } = await client.rpc("reply_to_review", { p_review_id: input.reviewId, p_reply: input.reply });
  return toOutcome("reply_to_review", error);
}

export async function callReportReview(
  client: ReviewsClient,
  input: { reviewId: string; reason: string },
): Promise<WriteOutcome> {
  const { error } = await client.rpc("report_review", { p_review_id: input.reviewId, p_reason: input.reason });
  return toOutcome("report_review", error);
}
