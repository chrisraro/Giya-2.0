import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { renderMarketingEmail } from "@/features/email-campaigns/marketing-email";
import { listUnsubscribeHeaders, unsubscribeUrl } from "@/features/email-campaigns/unsubscribe";
import type { Logger } from "@/lib/log";
import type { Database } from "@/lib/supabase/types";

// =============================================================================
// The marketing half of the `notify.email` worker (doc 39, "V1 marketing").
// =============================================================================
//
// One pipeline, two kinds of row. Marketing rows (`kind = 'campaign_push'`,
// written by public.send_email_campaign in 0091) travel through the same queue,
// the same job claim and the same `status = 'pending'` gate as every other
// email; ./email.ts hands them here to decide ONE thing: may this message still
// be sent to this person, right now?
//
// EVERYTHING IS RE-CHECKED AT SEND TIME. The audience was resolved when the
// merchant pressed Send, and minutes can pass before a batch runs. Doc 30
// section 5.5: "opt-out between enqueue and send must win". So the kill switch,
// the consumer's preferences, their account state, their address and the
// business's own standing are all read again here, per recipient.
//
// THE TWO KINDS OF "NO" ARE DIFFERENT:
//   * SUPPRESS - a definite answer (opted out, suspended, switch off, no
//     confirmed address). The row is marked `failed` with the reason and is
//     never tried again.
//   * THROW    - no answer (a read failed). ./email.ts catches it and leaves
//     the row `pending`, so a later delivery asks again. Nothing is sent on a
//     guess either way: the send only happens after every check answered yes.
//
// THE WORDS COME FROM THE CAMPAIGN, NOT THE ROW. `notifications.body` holds an
// excerpt (0026 caps it at 600 characters); the email is rendered from
// `email_campaigns`, which is immutable, so what is sent is what the merchant
// confirmed.

export interface MarketingRow {
  readonly id: string;
  readonly user_id: string;
  readonly data: unknown;
}

export type MarketingPreparation =
  | {
      readonly action: "deliver";
      readonly to: string;
      readonly subject: string;
      readonly html: string;
      readonly text: string;
      readonly headers: Record<string, string>;
    }
  | { readonly action: "suppress"; readonly reason: string };

export interface MarketingDeps {
  /** SERVICE ROLE, the same client the worker holds. */
  readonly supabase: SupabaseClient<Database>;
  readonly origin: string | null;
  readonly resolveAddress: (
    userId: string,
    options: { confirmedOnly: boolean },
  ) => Promise<string | null>;
  /** The `email_marketing` kill switch. */
  readonly isEnabled: () => Promise<boolean>;
  readonly log: Logger;
}

function suppress(reason: string): MarketingPreparation {
  return { action: "suppress", reason };
}

/** `data.params.email_campaign_id`, read as untrusted like every jsonb value. */
function readCampaignId(data: unknown): string | null {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const params = (data as Record<string, unknown>).params;
  if (typeof params !== "object" || params === null || Array.isArray(params)) return null;
  const id = (params as Record<string, unknown>).email_campaign_id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

interface RecipientState {
  is_suspended: boolean;
  deleted_at: string | null;
  consumers: { email_enabled: boolean; marketing_opt_in: boolean } | null;
}

interface CampaignState {
  subject: string;
  body: string;
  businesses: { name: string; status: string; deleted_at: string | null } | null;
}

export async function prepareMarketingEmail(
  row: MarketingRow,
  deps: MarketingDeps,
): Promise<MarketingPreparation> {
  // The kill switch stops mail that is already queued, not only new sends.
  if (!(await deps.isEnabled())) return suppress("email marketing is turned off");

  const campaignId = readCampaignId(row.data);
  if (campaignId === null) return suppress("the row names no campaign");

  // ---- the recipient, as they are now --------------------------------------
  const recipient = await deps.supabase
    .from("profiles")
    .select("is_suspended, deleted_at, consumers(email_enabled, marketing_opt_in)")
    .eq("id", row.user_id)
    .maybeSingle<RecipientState>();

  if (recipient.error !== null) {
    throw new Error(`recipient state unreadable: ${recipient.error.message}`);
  }
  if (recipient.data === null) return suppress("no profile");
  if (recipient.data.deleted_at !== null) return suppress("account is deleted");
  if (recipient.data.is_suspended) return suppress("recipient is suspended");
  if (recipient.data.consumers === null) return suppress("recipient is not a consumer");
  if (!recipient.data.consumers.marketing_opt_in) {
    return suppress("recipient has marketing email turned off");
  }
  if (!recipient.data.consumers.email_enabled) return suppress("recipient has email turned off");

  // ---- the message, and the shop it is from --------------------------------
  const campaign = await deps.supabase
    .from("email_campaigns")
    .select("subject, body, businesses(name, status, deleted_at)")
    .eq("id", campaignId)
    .maybeSingle<CampaignState>();

  if (campaign.error !== null) {
    throw new Error(`campaign unreadable: ${campaign.error.message}`);
  }
  if (campaign.data === null) return suppress("campaign not found");
  const business = campaign.data.businesses;
  if (business === null || business.status !== "active" || business.deleted_at !== null) {
    // Suspended or closed since the send was queued. Its mail stops with it.
    return suppress("the business is not active");
  }

  // ---- the way out, before the way in --------------------------------------
  // No link, no email: a marketing message that cannot be unsubscribed from
  // must not leave, and a missing origin will not fix itself on a retry.
  const link = unsubscribeUrl(deps.origin, row.user_id);
  if (link === null) return suppress("no unsubscribe link could be built (public origin or signing secret missing)");

  const address = await deps.resolveAddress(row.user_id, { confirmedOnly: true });
  if (address === null) return suppress("no confirmed email address on the account");

  const rendered = renderMarketingEmail({
    subject: campaign.data.subject,
    body: campaign.data.body,
    businessName: business.name,
    unsubscribeUrl: link,
  });

  return {
    action: "deliver",
    to: address,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    headers: listUnsubscribeHeaders(link),
  };
}
