"use server";

import { randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { guardReadFailure } from "@/lib/actions/read-failure";
import { createClient } from "@/lib/supabase/server";
import { BUSINESS_SUSPENDED_MESSAGE, resolveStaffAccess } from "@/features/businesses/server/resolve-owner-business";

import { CAMPAIGN_ROLES, POINTS_RULE_ROLES } from "./roles";

import {
  baseRuleSchema,
  createLoyaltyCampaignSchema,
  createPromotionCampaignSchema,
  createRewardCampaignSchema,
  idSchema,
} from "./schemas";
import * as service from "./server/service";
import type { ActionResult, CampaignRow, PointsRuleRow } from "./server/types";

const CAMPAIGNS_PATH = "/business/campaigns";
/**
 * The base earning rule is now read on TWO screens, not one: the campaigns page
 * that has always owned the editor, and the dashboard's go-live checklist,
 * which embeds the same editor because that rule is the single precondition of
 * activation (migration 0033). Revalidating only the campaigns path would leave
 * a merchant who just set their rule from the dashboard looking at a checklist
 * that still says they have not.
 */
const DASHBOARD_PATH = "/business/dashboard";

const NOT_SIGNED_IN: ActionResult<never> = {
  ok: false,
  message: "You need to be signed in to do that.",
};

const NO_BUSINESS: ActionResult<never> = {
  ok: false,
  message: "No active business membership was found for your account.",
};

function firstIssueMessage(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Invalid input.";
}

/**
 * Confirms the caller has a session and resolves their business server-side
 * (never trusting a business id supplied by the client). Every action below
 * calls this first; the business id it returns is the only one used in
 * subsequent repo/service calls. Same pattern as
 * src/features/menu/actions.ts's requireOwnerBusiness.
 *
 * ALSO returns `actor` (the caller's profile id + business_staff.role), via
 * `resolveStaffAccess(CAMPAIGN_ROLES)` - owner, manager and marketing, per the
 * doc 01 matrix. This used to be the full `BUSINESS_ROLES` list ("any active
 * member"), which let a cashier call every campaign action. The lifecycle
 * actions (activate/pause/resume/end/archive) need it to write a real
 * actor_id/actor_role on their `audit_logs` row (task 1.7) instead of a null
 * "system" one; every other action ignores the field.
 *
 * `requestId` is NOT part of `actor` here - it is generated per call
 * (`randomUUID()`, same pattern as `receipts/review/actions.ts`), one fresh
 * id per lifecycle action invocation rather than one shared across every
 * action a caller happens to trigger in the same request.
 */
async function requireOwnerBusiness(): Promise<
  | { ok: true; businessId: string; actor: { userId: string; role: string } }
  | { ok: false; result: ActionResult<never> }
> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { ok: false, result: NOT_SIGNED_IN };
  }

  // Doc 30 section 2.8: a suspended business cannot activate campaigns or change earning rules.
  const access = await guardReadFailure("campaigns", () => resolveStaffAccess(CAMPAIGN_ROLES));
  if (!access.ok && "message" in access) return { ok: false, result: access };
  if (!access.ok) {
    return {
      ok: false,
      result:
        access.reason === "suspended"
          ? { ok: false, message: BUSINESS_SUSPENDED_MESSAGE }
          : NO_BUSINESS,
    };
  }
  const staff = access.context;

  return { ok: true, businessId: staff.businessId, actor: { userId: staff.userId, role: staff.role } };
}

const campaignIdInputSchema = z.object({ campaignId: idSchema });

// -------------------------------------------------------------- campaigns

export async function createPromotionCampaign(
  input: unknown,
): Promise<ActionResult<CampaignRow>> {
  const auth = await requireOwnerBusiness();
  if (!auth.ok) return auth.result;

  const parsed = createPromotionCampaignSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: firstIssueMessage(parsed.error) };

  const result = await service.createPromotionCampaign(auth.businessId, parsed.data);
  if (result.ok) revalidatePath(CAMPAIGNS_PATH);
  return result;
}

export async function createRewardCampaign(
  input: unknown,
): Promise<ActionResult<CampaignRow>> {
  const auth = await requireOwnerBusiness();
  if (!auth.ok) return auth.result;

  const parsed = createRewardCampaignSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: firstIssueMessage(parsed.error) };

  const result = await service.createRewardCampaign(auth.businessId, parsed.data);
  if (result.ok) revalidatePath(CAMPAIGNS_PATH);
  return result;
}

export async function createLoyaltyCampaign(
  input: unknown,
): Promise<ActionResult<CampaignRow>> {
  const auth = await requireOwnerBusiness();
  if (!auth.ok) return auth.result;

  const parsed = createLoyaltyCampaignSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: firstIssueMessage(parsed.error) };

  const result = await service.createLoyaltyCampaign(auth.businessId, parsed.data);
  if (result.ok) revalidatePath(CAMPAIGNS_PATH);
  return result;
}

export async function activateCampaign(input: {
  campaignId: string;
}): Promise<ActionResult<CampaignRow>> {
  const auth = await requireOwnerBusiness();
  if (!auth.ok) return auth.result;

  const parsed = campaignIdInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: firstIssueMessage(parsed.error) };

  const result = await guardReadFailure("campaigns", () => service.activateCampaign(auth.businessId, parsed.data.campaignId, {
    ...auth.actor,
    requestId: randomUUID(),
  }));
  if (result.ok) revalidatePath(CAMPAIGNS_PATH);
  return result;
}

export async function pauseCampaign(input: {
  campaignId: string;
}): Promise<ActionResult<CampaignRow>> {
  const auth = await requireOwnerBusiness();
  if (!auth.ok) return auth.result;

  const parsed = campaignIdInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: firstIssueMessage(parsed.error) };

  const result = await guardReadFailure("campaigns", () => service.pauseCampaign(auth.businessId, parsed.data.campaignId, {
    ...auth.actor,
    requestId: randomUUID(),
  }));
  if (result.ok) revalidatePath(CAMPAIGNS_PATH);
  return result;
}

export async function archiveCampaign(input: {
  campaignId: string;
}): Promise<ActionResult<CampaignRow>> {
  const auth = await requireOwnerBusiness();
  if (!auth.ok) return auth.result;

  const parsed = campaignIdInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: firstIssueMessage(parsed.error) };

  const result = await guardReadFailure("campaigns", () => service.archiveCampaign(auth.businessId, parsed.data.campaignId, {
    ...auth.actor,
    requestId: randomUUID(),
  }));
  if (result.ok) revalidatePath(CAMPAIGNS_PATH);
  return result;
}

export async function resumeCampaign(input: {
  campaignId: string;
}): Promise<ActionResult<CampaignRow>> {
  const auth = await requireOwnerBusiness();
  if (!auth.ok) return auth.result;

  const parsed = campaignIdInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: firstIssueMessage(parsed.error) };

  const result = await guardReadFailure("campaigns", () => service.resumeCampaign(auth.businessId, parsed.data.campaignId, {
    ...auth.actor,
    requestId: randomUUID(),
  }));
  if (result.ok) revalidatePath(CAMPAIGNS_PATH);
  return result;
}

export async function endCampaign(input: {
  campaignId: string;
}): Promise<ActionResult<CampaignRow>> {
  const auth = await requireOwnerBusiness();
  if (!auth.ok) return auth.result;

  const parsed = campaignIdInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: firstIssueMessage(parsed.error) };

  const result = await guardReadFailure("campaigns", () => service.endCampaign(auth.businessId, parsed.data.campaignId, {
    ...auth.actor,
    requestId: randomUUID(),
  }));
  if (result.ok) revalidatePath(CAMPAIGNS_PATH);
  return result;
}

// ---------------------------------------------------------------- points

export async function upsertBaseRule(input: unknown): Promise<ActionResult<PointsRuleRow>> {
  const auth = await requireOwnerBusiness();
  if (!auth.ok) return auth.result;

  // requireOwnerBusiness admits marketing (the campaigns entry gate); the doc
  // 01 matrix row "Edit points rules" is narrower. Refuse here, before any
  // read or write, so marketing never reaches the RLS refusal.
  if (!(POINTS_RULE_ROLES as readonly string[]).includes(auth.actor.role)) {
    return { ok: false, message: "Only the owner or a manager can change the earning rule." };
  }

  const parsed = baseRuleSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: firstIssueMessage(parsed.error) };

  const result = await guardReadFailure("campaigns", () => service.upsertBaseRule(auth.businessId, parsed.data));
  if (result.ok) {
    revalidatePath(CAMPAIGNS_PATH);
    revalidatePath(DASHBOARD_PATH);
  }
  return result;
}
