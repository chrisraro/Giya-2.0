import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/supabase/types";

// The only database access of the email-campaigns slice (CLAUDE.md: repo.ts is
// the only place a feature touches the database).
//
// THREE OF THE FOUR CALLS RUN ON THE CALLER'S SESSION, on purpose. The RPCs in
// 0091 authorize with `auth.uid()` against `business_staff`, so a mistake in
// the action layer fails with FORBIDDEN in the database instead of sending on
// behalf of a business the caller does not run.
//
// THE FOURTH NEEDS THE SERVICE ROLE: `notifications` has no staff policy
// (0026: a merchant is a sender, never a reader of an inbox), so the ids of a
// campaign's recipient rows are read under the service role, and only the ids.
// No address, no name and no account id leaves this module.

/** PostgREST's default row cap, so one page of the id read. */
const PAGE_SIZE = 1000;

/** Hard stop on the paging loop: 5,000 rows is past the 2,000 recipient cap. */
const MAX_PAGES = 5;

export interface RepoError {
  /** Postgres or PostgREST code, when there is one. */
  readonly code: string | null;
  readonly message: string;
}

export type RepoResult<T> = { ok: true; value: T } | { ok: false; error: RepoError };

function toRepoError(error: { code?: string; message: string }): RepoError {
  return { code: error.code ?? null, message: error.message };
}

export interface SentCampaign {
  readonly campaignId: string;
  readonly recipientCount: number;
  /**
   * True when this request id had already been sent: the database returned the
   * FIRST campaign and wrote nothing (0091). A double click, or a retry.
   */
  readonly replay: boolean;
}

export async function callSendEmailCampaign(
  session: SupabaseClient<Database>,
  input: { businessId: string; subject: string; body: string; requestId: string },
): Promise<RepoResult<SentCampaign>> {
  const { data, error } = await session.rpc("send_email_campaign", {
    p_business_id: input.businessId,
    p_subject: input.subject,
    p_body: input.body,
    p_request_id: input.requestId,
  });

  if (error !== null) return { ok: false, error: toRepoError(error) };

  // The function returns jsonb. Read defensively: a shape this build does not
  // expect must not become `undefined` in a fan-out two frames later.
  const record = typeof data === "object" && data !== null && !Array.isArray(data) ? data : {};
  const campaignId = (record as Record<string, unknown>).campaign_id;
  const recipientCount = (record as Record<string, unknown>).recipient_count;
  if (typeof campaignId !== "string" || typeof recipientCount !== "number") {
    return { ok: false, error: { code: null, message: "send_email_campaign returned an unexpected shape" } };
  }

  const replay = (record as Record<string, unknown>).replay === true;
  return { ok: true, value: { campaignId, recipientCount, replay } };
}

export async function readAudienceCount(
  session: SupabaseClient<Database>,
  businessId: string,
): Promise<RepoResult<number>> {
  const { data, error } = await session.rpc("email_campaign_audience_count", {
    p_business_id: businessId,
  });
  if (error !== null) return { ok: false, error: toRepoError(error) };
  if (typeof data !== "number") {
    return { ok: false, error: { code: null, message: "audience count was not a number" } };
  }
  return { ok: true, value: data };
}

export interface CampaignSummaryRow {
  id: string;
  subject: string;
  created_at: string;
  recipient_count: number;
  queued: number;
  sent: number;
  failed: number;
}

export async function readCampaignSummaries(
  session: SupabaseClient<Database>,
  businessId: string,
): Promise<RepoResult<CampaignSummaryRow[]>> {
  const { data, error } = await session.rpc("email_campaign_summaries", {
    p_business_id: businessId,
  });
  if (error !== null) return { ok: false, error: toRepoError(error) };
  return { ok: true, value: (data ?? []) as CampaignSummaryRow[] };
}

/**
 * The ids of one campaign's recipient rows, in a stable order, for the fan-out.
 * SERVICE ROLE. Ordered by id so the batches are the same on a retry, which is
 * what makes `{campaign}:{batch}` a meaningful dedupe key.
 */
export async function readCampaignNotificationIds(
  service: SupabaseClient<Database>,
  campaignId: string,
  /** Only rows still waiting to be sent. Used by the repair, which must never
   * re-schedule a row that already has an outcome. */
  options: { pendingOnly: boolean } = { pendingOnly: false },
): Promise<RepoResult<string[]>> {
  const ids: string[] = [];

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const from = page * PAGE_SIZE;
    let query = service.from("notifications").select("id").eq("email_campaign_id", campaignId);
    if (options.pendingOnly) query = query.eq("status", "pending");
    const { data, error } = await query
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);

    if (error !== null) return { ok: false, error: toRepoError(error) };

    const rows = (data ?? []) as { id: string }[];
    ids.push(...rows.map((row) => row.id));
    if (rows.length < PAGE_SIZE) break;
  }

  return { ok: true, value: ids };
}

/**
 * Whether a campaign belongs to this business, asked on the CALLER'S session so
 * the `email_campaigns_staff_select` policy (0091) answers: a row comes back
 * only for an active owner or manager of the business that sent it.
 */
export async function campaignBelongsToBusiness(
  session: SupabaseClient<Database>,
  campaignId: string,
  businessId: string,
): Promise<RepoResult<boolean>> {
  const { data, error } = await session
    .from("email_campaigns")
    .select("id")
    .eq("id", campaignId)
    .eq("business_id", businessId)
    .maybeSingle();
  if (error !== null) return { ok: false, error: toRepoError(error) };
  return { ok: true, value: data !== null };
}
