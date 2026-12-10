"use server";

import { revalidatePath } from "next/cache";

import {
  BUSINESS_SUSPENDED_MESSAGE,
  resolveStaffAccess,
} from "@/features/businesses/server/resolve-owner-business";
import { guardReadFailure } from "@/lib/actions/read-failure";
import { createClient } from "@/lib/supabase/server";

import { EMAIL_CAMPAIGN_ROLES } from "./limits";
import {
  defaultEmailCampaignDeps,
  resumeEmailCampaign,
  sendEmailCampaign,
  sendTestEmail,
  type EmailCampaignContext,
  type EmailCampaignDeps,
  type ResumeCampaignResult,
  type SendCampaignResult,
  type SendTestResult,
} from "./server/service";

// Server actions for the email composer on /business/marketing.
//
// A server action is a public endpoint, so neither action trusts anything but
// the session: the business is resolved here from the caller's own membership
// (never from an id the browser sends), the role is checked here, and the
// database checks both again inside public.send_email_campaign. The rules
// themselves live in ./server/service.ts and in migration 0091.

const MARKETING_PATH = "/business/marketing";

const NOT_SIGNED_IN = { ok: false as const, message: "You need to be signed in to do that." };
const NOT_ALLOWED = {
  ok: false as const,
  message: "Only the owner or a manager can send emails to customers.",
};

type Resolved =
  | { ok: true; context: EmailCampaignContext & { email: string | null }; deps: EmailCampaignDeps }
  | { ok: false; message: string };

/** Session, then membership, then role: owner or manager of ONE business. */
async function resolveSender(): Promise<Resolved> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NOT_SIGNED_IN;

  const access = await guardReadFailure("email-campaigns", () =>
    resolveStaffAccess(EMAIL_CAMPAIGN_ROLES),
  );
  if (!access.ok && "message" in access) return access;
  if (!access.ok) {
    return access.reason === "suspended"
      ? { ok: false, message: BUSINESS_SUSPENDED_MESSAGE }
      : NOT_ALLOWED;
  }

  return {
    ok: true,
    context: {
      userId: access.context.userId,
      businessId: access.context.businessId,
      businessName: access.context.businessName,
      businessStatus: access.context.businessStatus,
      email: user.email ?? null,
    },
    deps: defaultEmailCampaignDeps(supabase),
  };
}

/**
 * THE REQUEST ID COMES FROM THE COMPOSER, NOT FROM HERE. It is minted once per
 * form and sent with every attempt to send that form, so a double click or a
 * retried request reaches the database with the same id and is answered as a
 * replay (0091) instead of a second campaign. Minting it here, per call, is
 * exactly what would make two clicks two sends.
 *
 * It is not a secret and not an authorization: the unique key is
 * (business, request id), and the business is resolved from the session.
 */
export async function sendEmailCampaignAction(input: {
  subject: string;
  body: string;
  requestId: string;
}): Promise<SendCampaignResult> {
  const sender = await resolveSender();
  if (!sender.ok) return sender;

  const result = await sendEmailCampaign(
    { subject: String(input?.subject ?? ""), body: String(input?.body ?? "") },
    sender.context,
    sender.deps,
    String(input?.requestId ?? ""),
  );

  if (result.ok) revalidatePath(MARKETING_PATH);
  return result;
}

export async function sendTestEmailAction(input: {
  subject: string;
  body: string;
}): Promise<SendTestResult> {
  const sender = await resolveSender();
  if (!sender.ok) return sender;

  return sendTestEmail(
    { subject: String(input?.subject ?? ""), body: String(input?.body ?? "") },
    sender.context,
    sender.deps,
  );
}

/** "Finish sending" on a stalled send. See resumeEmailCampaign. */
export async function resumeEmailCampaignAction(campaignId: string): Promise<ResumeCampaignResult> {
  const sender = await resolveSender();
  if (!sender.ok) return sender;

  const result = await resumeEmailCampaign(String(campaignId ?? ""), sender.context, sender.deps);
  if (result.ok) revalidatePath(MARKETING_PATH);
  return result;
}
