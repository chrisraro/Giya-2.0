import type { BusinessRole } from "@/features/businesses/server/resolve-owner-business";

// The numbers and names of email marketing sends, in one pure module the
// composer, the server and the worker all read.
//
// THE DATABASE IS THE ENFORCEMENT, NOT THIS FILE. Every limit here is restated
// in supabase/migrations/0091_email_marketing_sends.sql (the table checks and
// public.send_email_campaign), which is what actually refuses a send. These
// constants exist so the screen can say the rule before the merchant hits it.

/** `email_campaigns.subject` check. */
export const EMAIL_SUBJECT_MAX = 120;

/** `email_campaigns.body` check. */
export const EMAIL_BODY_MAX = 2000;

/** public.send_email_campaign: sends per business in any rolling 7 days. */
export const EMAIL_CAMPAIGNS_PER_WEEK = 2;

/** private.email_campaign_audience: recipients per send, most recent visitors
 * first. */
export const EMAIL_RECIPIENT_CAP = 2000;

/**
 * Recipients per `notify.email` job. Doc 39 allows up to 500 a job; 100 is
 * what one worker run sends comfortably inside the queue's 60 second budget,
 * one provider call at a time. A job that runs out of time is safe to
 * re-deliver (only rows still `pending` are sent), just slower.
 */
export const EMAIL_SEND_BATCH_SIZE = 100;

/** The `feature_flags` key. Seeded OFF by 0091; a super admin turns it on at
 * /admin/flags. A missing row reads as off (src/lib/flags.ts). */
export const EMAIL_MARKETING_FLAG = "email_marketing";

/** Doc 30 section 5.3's name for the marketing notification kind. */
export const MARKETING_EMAIL_KIND = "campaign_push";

/**
 * Who may send: the owner and managers. Narrower than the Marketing screen's
 * own audience (which adds the marketing role) because a send reaches
 * customers' inboxes and cannot be recalled.
 */
export const EMAIL_CAMPAIGN_ROLES: readonly BusinessRole[] = ["owner", "manager"];
