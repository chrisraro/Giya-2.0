import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { resolveOrigin } from "@/features/businesses/staff/server/notify";
import { sendEmail } from "@/lib/email/send";
import { getServerEnv } from "@/lib/env";
import { isFeatureEnabled } from "@/lib/flags";
import { enqueue, isQueueConfigured } from "@/lib/queue/publish";
import { checkRateLimit } from "@/lib/rate-limit";
import { createServiceRoleClient } from "@/lib/supabase/service";
import type { Database } from "@/lib/supabase/types";

import {
  EMAIL_CAMPAIGNS_PER_WEEK,
  EMAIL_MARKETING_FLAG,
  EMAIL_SEND_BATCH_SIZE,
} from "../limits";
import { renderMarketingEmail } from "../marketing-email";
import { emailCampaignSchema } from "../schemas";
import { listUnsubscribeHeaders, unsubscribeUrl } from "../unsubscribe";
import {
  callSendEmailCampaign,
  campaignBelongsToBusiness,
  readAudienceCount,
  readCampaignNotificationIds,
  readCampaignSummaries,
  type RepoError,
} from "./repo";

// =============================================================================
// Email marketing sends, business side (doc 32 section 11.1 "Email campaigns").
// =============================================================================
//
// THE RULES LIVE IN THE DATABASE. public.send_email_campaign (0091) is one
// transaction that authorizes the caller, reads the kill switch, enforces 2
// sends per rolling 7 days, resolves the audience, writes one `pending`
// notification row per recipient and writes the audit row. This module decides
// nothing about who may send or who receives; it checks that the SERVER can
// deliver, calls that function, and schedules the work.
//
// "NOT AVAILABLE YET" HAS FOUR CAUSES AND ONE BEHAVIOUR. The kill switch is off
// (which is also what a database without migration 0091 looks like: the flag
// row is missing and a missing flag reads as off), RESEND_API_KEY is absent,
// the queue or the public origin is not configured, or the business is not
// active. In every case the merchant gets one sentence saying which, and
// NOTHING IS WRITTEN AND NOTHING IS QUEUED: the check runs before the RPC.
// Queuing mail a server cannot send would mark every recipient "failed" and
// spend one of the shop's two sends for the week on nothing.
//
// THE FAN-OUT IS AFTER THE COMMIT, AND SAYS SO WHEN IT FALLS SHORT. Recipient
// rows are durable the moment the RPC returns; `enqueue()` then writes one job
// per batch (row first, publish second, never throws). A batch whose job row
// could not be written is counted and reported, not hidden: the merchant is
// told part of the send was not scheduled. There is no automatic repair for
// that (no cron in this build re-publishes notification rows), which is why it
// is surfaced rather than swallowed. THE REPAIR IS `resumeEmailCampaign`: the
// sent list marks a send "stalled" when rows are still queued 15 minutes on,
// and the owner or a manager presses "Finish sending", which re-schedules only
// the rows still `pending`. It is safe to press twice: the worker sends only
// pending rows, and the provider de-duplicates on the row id.
//
// A DOUBLE CLICK IS ONE CAMPAIGN. The composer mints one request id per form
// and the database is idempotent on it (0091): the second call gets the first
// campaign back, marked as a replay, having written nothing. This module then
// schedules nothing for a replay, because the first call already did.

const LOG_PREFIX = "[email-campaigns]";

/** PostgREST: the function is not in the schema cache (0091 not applied). */
const FUNCTION_MISSING_CODES = new Set(["PGRST202", "42883"]);

const TEST_SENDS_PER_HOUR = 5;

/** How long rows may sit `pending` before a send is offered "Finish sending".
 * Well past a healthy fan-out (seconds) and the queue's own retries. */
const STALLED_AFTER_MS = 15 * 60 * 1000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const NOT_AVAILABLE = {
  flag: "Email sends are not available yet. Giya has not turned this feature on.",
  provider: "Email sends are not available yet. Email delivery is not set up on this server.",
  setup: "Email sends are not available yet. The server is missing part of its email setup.",
  business: "Email sends are not available yet. Your shop has to be approved and live on Giya first.",
} as const;

const SEND_FAILED = "The email could not be sent, and nothing was queued. Please try again.";

export type Availability = { available: true } | { available: false; reason: string };

export interface EmailCampaignDeps {
  /** The CALLER'S session client. The RPCs authorize with `auth.uid()`. */
  readonly session: SupabaseClient<Database>;
  /** Service role, for the one read `notifications` grants nobody else. */
  readonly service: SupabaseClient<Database> | null;
  readonly isFlagEnabled: () => Promise<boolean>;
  readonly hasEmailProvider: () => boolean;
  readonly isQueueConfigured: () => boolean;
  readonly origin: () => string | null;
  readonly enqueue: typeof enqueue;
  readonly send: typeof sendEmail;
  readonly rateLimit: typeof checkRateLimit;
}

export function defaultEmailCampaignDeps(session: SupabaseClient<Database>): EmailCampaignDeps {
  return {
    session,
    service: createServiceRoleClient(),
    isFlagEnabled: () => isFeatureEnabled(EMAIL_MARKETING_FLAG),
    hasEmailProvider,
    isQueueConfigured,
    origin: resolveOrigin,
    enqueue,
    send: sendEmail,
    rateLimit: checkRateLimit,
  };
}

function hasEmailProvider(): boolean {
  try {
    const key = getServerEnv().RESEND_API_KEY;
    return key !== undefined && key.length > 0;
  } catch {
    return false;
  }
}

export interface EmailCampaignContext {
  readonly userId: string;
  readonly businessId: string;
  readonly businessName: string;
  readonly businessStatus: string;
}

// ---------------------------------------------------------------------------
// Availability
// ---------------------------------------------------------------------------

/** Whether this server can deliver marketing email at all, apart from the
 * queue. A test send needs these three and no queue. */
async function deliveryAvailability(deps: EmailCampaignDeps): Promise<Availability> {
  if (!(await deps.isFlagEnabled())) return { available: false, reason: NOT_AVAILABLE.flag };
  if (!deps.hasEmailProvider()) return { available: false, reason: NOT_AVAILABLE.provider };
  if (deps.origin() === null) return { available: false, reason: NOT_AVAILABLE.setup };
  return { available: true };
}

export async function getEmailCampaignAvailability(
  businessStatus: string,
  deps: EmailCampaignDeps,
): Promise<Availability> {
  const delivery = await deliveryAvailability(deps);
  if (!delivery.available) return delivery;
  if (!deps.isQueueConfigured() || deps.service === null) {
    return { available: false, reason: NOT_AVAILABLE.setup };
  }
  if (businessStatus !== "active") return { available: false, reason: NOT_AVAILABLE.business };
  return { available: true };
}

// ---------------------------------------------------------------------------
// The screen
// ---------------------------------------------------------------------------

export interface EmailCampaignSummary {
  readonly id: string;
  readonly subject: string;
  readonly createdAt: string;
  readonly recipientCount: number;
  readonly queued: number;
  readonly sent: number;
  readonly failed: number;
  /** Rows still queued long after the send: offer "Finish sending". */
  readonly stalled: boolean;
}

export interface EmailCampaignScreen {
  readonly availability: Availability;
  /** null = could not be read. Never rendered as zero. */
  readonly recipientCount: number | null;
  /** null = could not be read. */
  readonly campaigns: EmailCampaignSummary[] | null;
}

export async function loadEmailCampaignScreen(
  context: EmailCampaignContext,
  deps: EmailCampaignDeps,
): Promise<EmailCampaignScreen> {
  const availability = await getEmailCampaignAvailability(context.businessStatus, deps);

  // With the switch off the functions below may not exist yet (0091 not
  // applied), and there is nothing to count for a feature nobody can use.
  if (!(await deps.isFlagEnabled())) {
    return { availability, recipientCount: null, campaigns: [] };
  }

  const [count, summaries] = await Promise.all([
    readAudienceCount(deps.session, context.businessId),
    readCampaignSummaries(deps.session, context.businessId),
  ]);

  if (!count.ok) console.error(`${LOG_PREFIX} audience count read failed`, count.error);
  if (!summaries.ok) console.error(`${LOG_PREFIX} campaign list read failed`, summaries.error);

  return {
    availability,
    recipientCount: count.ok ? count.value : null,
    campaigns: summaries.ok
      ? summaries.value.map((row) => ({
          id: row.id,
          subject: row.subject,
          createdAt: row.created_at,
          recipientCount: row.recipient_count,
          queued: row.queued,
          sent: row.sent,
          failed: row.failed,
          stalled:
            row.queued > 0 && Date.now() - new Date(row.created_at).getTime() > STALLED_AFTER_MS,
        }))
      : null,
  };
}

// ---------------------------------------------------------------------------
// Send
// ---------------------------------------------------------------------------

export type SendCampaignResult =
  | {
      ok: true;
      recipientCount: number;
      batches: number;
      /** Batches whose job could not be written. 0 is the normal answer. */
      unscheduledBatches: number;
      /** This request id was already sent; nothing was written or scheduled. */
      replay: boolean;
    }
  | { ok: false; message: string };

/** The database's refusal, as a sentence. Never the raw error text. */
function refusalMessage(error: RepoError): string {
  if (error.code !== null && FUNCTION_MISSING_CODES.has(error.code)) return NOT_AVAILABLE.flag;

  switch (error.message) {
    case "EMAIL_MARKETING_DISABLED":
      return NOT_AVAILABLE.flag;
    case "BUSINESS_NOT_ACTIVE":
      return NOT_AVAILABLE.business;
    case "EMAIL_CAMPAIGN_LIMIT":
      return `You have sent ${EMAIL_CAMPAIGNS_PER_WEEK} emails in the last 7 days, which is the limit. You can send again once the older one is 7 days old.`;
    case "NO_RECIPIENTS":
      return "None of your customers have turned on marketing emails yet, so there is nobody to send to.";
    case "FORBIDDEN":
      return "Only the owner or a manager can send emails to customers.";
    case "INVALID_SUBJECT":
      return "Check the subject: it has to be one line of 120 characters or fewer.";
    case "INVALID_BODY":
      return "Check the message: it has to be 2,000 characters or fewer.";
    default:
      return SEND_FAILED;
  }
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

export async function sendEmailCampaign(
  input: { subject: string; body: string },
  context: EmailCampaignContext,
  deps: EmailCampaignDeps,
  requestId: string,
): Promise<SendCampaignResult> {
  const parsed = emailCampaignSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message || SEND_FAILED };
  }
  // The request id is the idempotency key. A send without one could not be
  // told from its own repeat, so it is refused rather than given a fresh id.
  if (requestId.trim().length === 0 || requestId.length > 100) {
    return { ok: false, message: SEND_FAILED };
  }

  // BEFORE the write. See the header: nothing is queued on a server that
  // cannot deliver.
  const availability = await getEmailCampaignAvailability(context.businessStatus, deps);
  if (!availability.available) return { ok: false, message: availability.reason };
  const service = deps.service;
  if (service === null) return { ok: false, message: NOT_AVAILABLE.setup };

  const sent = await callSendEmailCampaign(deps.session, {
    businessId: context.businessId,
    subject: parsed.data.subject,
    body: parsed.data.body,
    requestId,
  });

  if (!sent.ok) {
    console.error(`${LOG_PREFIX} send refused for business ${context.businessId}`, {
      code: sent.error.code,
      message: sent.error.message,
      request_id: requestId,
    });
    return { ok: false, message: refusalMessage(sent.error) };
  }

  const { campaignId, recipientCount } = sent.value;
  if (sent.value.replay) {
    // The first call with this id did the fan-out. Doing it again here is how
    // a double click would become two jobs for the same rows.
    return { ok: true, recipientCount, batches: 0, unscheduledBatches: 0, replay: true };
  }
  const expectedBatches = Math.ceil(recipientCount / EMAIL_SEND_BATCH_SIZE);

  const ids = await readCampaignNotificationIds(service, campaignId);
  if (!ids.ok) {
    console.error(
      `${LOG_PREFIX} campaign ${campaignId} was saved but its recipient rows could not be read; nothing was scheduled`,
      ids.error,
    );
    return {
      ok: true,
      recipientCount,
      batches: expectedBatches,
      unscheduledBatches: expectedBatches,
      replay: false,
    };
  }

  const scheduled = await scheduleBatches(campaignId, context.businessId, ids.value, deps);
  return { ok: true, recipientCount, ...scheduled, replay: false };
}

/** One `notify.email` job per batch of recipient rows. Never throws. */
async function scheduleBatches(
  campaignId: string,
  businessId: string,
  notificationIds: readonly string[],
  deps: EmailCampaignDeps,
): Promise<{ batches: number; unscheduledBatches: number }> {
  const batches = chunk(notificationIds, EMAIL_SEND_BATCH_SIZE);
  let unscheduledBatches = 0;

  for (const [index, batch] of batches.entries()) {
    const result = await deps.enqueue({
      queue: "notify.email",
      // Identifiers only (doc 39). The worker re-reads the campaign, the
      // recipient and their preferences at send time.
      payload: { notification_ids: batch },
      businessId,
      // Doc 39: `campaign_id:chunk_no` for a blast. The key only has to stop
      // two IN-FLIGHT jobs for the same batch; the rows' own `pending` gate is
      // what stops a second email.
      dedupeKey: `${campaignId}:${index}`,
    });

    if (result.status === "failed") {
      unscheduledBatches += 1;
      console.error(
        `${LOG_PREFIX} campaign ${campaignId} batch ${index} could not be scheduled: ${result.reason}`,
      );
    }
  }

  return { batches: batches.length, unscheduledBatches };
}

// ---------------------------------------------------------------------------
// Repair
// ---------------------------------------------------------------------------

export type ResumeCampaignResult =
  | { ok: true; rescheduled: number; unscheduledBatches: number }
  | { ok: false; message: string };

const RESUME_FAILED = "The rest of this email could not be scheduled. Please try again.";

/**
 * "Finish sending": re-schedule the rows of one campaign that are still
 * `pending`. The repair for a send whose job rows were not all written after
 * the campaign committed (see the header).
 *
 * Writes nothing but job rows, creates no campaign and does not count against
 * the weekly limit. Idempotent in effect: a row that already has an outcome is
 * not read, a batch already in flight is de-duplicated by its key, and the
 * worker and the provider each refuse a second send of the same row.
 */
export async function resumeEmailCampaign(
  campaignId: string,
  context: EmailCampaignContext,
  deps: EmailCampaignDeps,
): Promise<ResumeCampaignResult> {
  if (!UUID.test(campaignId)) return { ok: false, message: RESUME_FAILED };

  const availability = await getEmailCampaignAvailability(context.businessStatus, deps);
  if (!availability.available) return { ok: false, message: availability.reason };
  const service = deps.service;
  if (service === null) return { ok: false, message: NOT_AVAILABLE.setup };

  // The pending rows are read under the service role, so the campaign is tied
  // to the caller's business FIRST, on their own session.
  const owned = await campaignBelongsToBusiness(deps.session, campaignId, context.businessId);
  if (!owned.ok || !owned.value) {
    if (!owned.ok) console.error(`${LOG_PREFIX} campaign ownership read failed`, owned.error);
    return { ok: false, message: RESUME_FAILED };
  }

  const pending = await readCampaignNotificationIds(service, campaignId, { pendingOnly: true });
  if (!pending.ok) {
    console.error(`${LOG_PREFIX} pending rows of campaign ${campaignId} could not be read`, pending.error);
    return { ok: false, message: RESUME_FAILED };
  }

  const scheduled = await scheduleBatches(campaignId, context.businessId, pending.value, deps);
  return {
    ok: true,
    rescheduled: pending.value.length,
    unscheduledBatches: scheduled.unscheduledBatches,
  };
}

// ---------------------------------------------------------------------------
// Test send
// ---------------------------------------------------------------------------

export type SendTestResult = { ok: true } | { ok: false; message: string };

/**
 * "Send a test to myself": the same email, to the sender's own address, right
 * now. Not a campaign: no row, no job, no count against the weekly limit.
 *
 * It calls `sendEmail` directly, like the staff invite does, because there is
 * exactly one recipient and they are waiting on the screen. It is still behind
 * the kill switch, and it carries a real unsubscribe link (the sender's own),
 * so what arrives is what customers would get.
 */
export async function sendTestEmail(
  input: { subject: string; body: string },
  context: EmailCampaignContext & { email: string | null },
  deps: EmailCampaignDeps,
): Promise<SendTestResult> {
  const parsed = emailCampaignSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message || "Check your message and try again." };
  }

  const availability = await deliveryAvailability(deps);
  if (!availability.available) return { ok: false, message: availability.reason };

  if (context.email === null || context.email.length === 0) {
    return { ok: false, message: "Your account has no email address to send a test to." };
  }

  const link = unsubscribeUrl(deps.origin(), context.userId);
  if (link === null) return { ok: false, message: NOT_AVAILABLE.setup };

  const limit = await deps.rateLimit({
    key: `email-campaign-test:${context.userId}`,
    limit: TEST_SENDS_PER_HOUR,
    windowSeconds: 3600,
    failMode: "closed",
  });
  if (!limit.ok) {
    return {
      ok: false,
      message: limit.unavailable
        ? "Test emails are not available right now. Please try again in a few minutes."
        : "You have sent several test emails. Please try again in an hour.",
    };
  }

  const rendered = renderMarketingEmail({
    subject: parsed.data.subject,
    body: parsed.data.body,
    businessName: context.businessName,
    unsubscribeUrl: link,
  });

  const result = await deps.send({
    to: context.email,
    subject: `[Test] ${rendered.subject}`,
    html: rendered.html,
    text: rendered.text,
    headers: listUnsubscribeHeaders(link),
  });

  if (!result.ok) {
    // Named by account id. The provider quotes the rejected address back in
    // some of its messages, so the reason is scrubbed before it is logged.
    console.error(
      `${LOG_PREFIX} test send for user ${context.userId} failed: ${result.reason.replaceAll(context.email, "[recipient]")}`,
    );
    return { ok: false, message: "The test email could not be sent. Please try again." };
  }

  return { ok: true };
}
