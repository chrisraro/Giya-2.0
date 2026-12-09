"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { canActOnLadder, resolveAdminContext, type AdminContext } from "@/features/admin/access";

import { publishCampaignToMeta } from "./server/publishing";
import * as service from "./server/service";
import type { ActionResult } from "./types";

// =============================================================================
// The four server actions behind /admin/meta. ADMIN CONSOLE ONLY.
// =============================================================================
//
// Doc 42's 2026-12-10 amendment: the Meta app is unpublished (development
// mode), so Facebook only lets people with a role on the Meta app complete its
// consent dialog. That is a Giya admin, never a merchant, so the merchant
// portal no longer offers any of this and every action here gates on
// `platform_admins` by table truth (access.ts). `support` is read-only
// everywhere (doc 01), so the ladder predicate is reused.
//
// THE BUSINESS ID COMES FROM THE PAYLOAD, and that is correct here and nowhere
// else: an admin is platform-wide, so there is no "own business" to resolve.
// It is the gate above, not a tenancy predicate, that stops a merchant from
// naming somebody else's business. A business id that does not exist finds no
// connection and fails the connection row's foreign key.

const ADMIN_META_PATH = "/admin/meta";

const NOT_ALLOWED: ActionResult<never> = {
  ok: false,
  message: "Only a Giya admin can manage Facebook connections.",
};

const NO_BUSINESS: ActionResult<never> = {
  ok: false,
  message: "That business could not be found.",
};

async function resolveMetaAdmin(): Promise<AdminContext | null> {
  const admin = await resolveAdminContext();
  return admin !== null && canActOnLadder(admin.role) ? admin : null;
}

/**
 * The public origin this request arrived on, used to build the OAuth
 * redirect_uri.
 *
 * Derived from the request headers rather than from an env var because the
 * value has to match the URL the admin is actually on: a preview deployment
 * and production have different origins, and Meta refuses a redirect_uri that
 * is not byte-identical to the one the dialog was opened with.
 *
 * `x-forwarded-proto` is honoured because the app runs behind a proxy that
 * terminates TLS. That header is caller-influenced in principle, and the
 * consequence is bounded: the worst an attacker can do is make THEIR OWN
 * connect attempt open a dialog whose redirect_uri Meta will then refuse,
 * because it must also be on the app's registered domain allowlist in the Meta
 * console. The host is the deployment's own, from the platform.
 */
async function requestOrigin(): Promise<string> {
  const headerList = await headers();
  const host = headerList.get("x-forwarded-host") ?? headerList.get("host") ?? "";
  const proto = headerList.get("x-forwarded-proto") ?? "https";
  return `${proto}://${host}`;
}

const startSchema = z.object({ businessId: z.uuid() });

/** Start the connect flow. Returns the consent dialog URL for the client to visit. */
export async function startMetaConnect(
  input: unknown,
): Promise<ActionResult<{ authorizeUrl: string }>> {
  const admin = await resolveMetaAdmin();
  if (admin === null) return NOT_ALLOWED;

  const parsed = startSchema.safeParse(input);
  if (!parsed.success) return NO_BUSINESS;

  const result = await service.startConnect({
    businessId: parsed.data.businessId,
    userId: admin.userId,
    origin: await requestOrigin(),
  });

  if (!result.ok) return { ok: false, message: result.message };
  return { ok: true, data: { authorizeUrl: result.authorizeUrl } };
}

const connectPagesSchema = z.object({
  businessId: z.uuid(),
  selectionId: z.string().min(16).max(128),
  // A bounded list. Meta's `/me/accounts` is capped at 100 by the client, and
  // an unbounded array here would be an unbounded number of upserts and audit
  // rows from one form post.
  pageIds: z.array(z.string().min(1).max(64)).min(1).max(100),
});

/** Confirm the Page choice, writing one connection row per Page. */
export async function connectMetaPages(
  input: unknown,
): Promise<ActionResult<{ connected: number }>> {
  const admin = await resolveMetaAdmin();
  if (admin === null) return NOT_ALLOWED;

  const parsed = connectPagesSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: "Choose at least one Page to connect." };
  }

  const result = await service.connectPages({
    selectionId: parsed.data.selectionId,
    businessId: parsed.data.businessId,
    userId: admin.userId,
    actorRole: admin.role,
    pageIds: parsed.data.pageIds,
  });

  if (!result.ok) return { ok: false, message: result.message };

  revalidatePath(ADMIN_META_PATH);
  return { ok: true, data: { connected: result.connected } };
}

const disconnectSchema = z.object({
  businessId: z.uuid(),
  connectionId: z.uuid(),
  reason: z.string().trim().max(500).optional(),
});

/**
 * Disconnect one connection.
 *
 * `reason` stays optional in the form: the service supplies a standing one
 * when it is blank, because 0022 refuses an admin audit row without a reason.
 */
export async function disconnectMeta(input: unknown): Promise<ActionResult<null>> {
  const admin = await resolveMetaAdmin();
  if (admin === null) return NOT_ALLOWED;

  const parsed = disconnectSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: "That connection could not be found." };
  }

  const result = await service.disconnect({
    connectionId: parsed.data.connectionId,
    businessId: parsed.data.businessId,
    userId: admin.userId,
    actorRole: admin.role,
    reason: parsed.data.reason?.trim() || null,
  });

  if (!result.ok) return { ok: false, message: result.message };

  revalidatePath(ADMIN_META_PATH);
  return { ok: true, data: null };
}

/**
 * The announcement composer's payload.
 *
 * `message` is bounded at 5000: Facebook's own feed limit is around 63k, but
 * nothing typed into a console textarea approaches that, and an unbounded
 * string is an unbounded request body from one form post.
 *
 * `linkUrl` is validated as a URL and OPTIONAL, and an empty string is
 * normalized away rather than rejected - clearing the field means posting
 * without a link.
 */
const publishSchema = z.object({
  businessId: z.uuid(),
  connectionId: z.uuid(),
  message: z.string().trim().min(1).max(5000),
  linkUrl: z.union([z.url(), z.literal("")]).optional(),
});

/**
 * Post an announcement to one of a business's connected Facebook Pages.
 *
 * THE ONLY WRITE THIS PLATFORM MAKES TO A MERCHANT'S META ACCOUNT.
 *
 * A `connectionId` from another business finds nothing: the repo read pins
 * `business_id` as well as the row id, so the pair has to match.
 *
 * The SCOPE gate is not here. It lives in server/publishing.ts, against what
 * Meta says the token carries, because an action that checked
 * `META_V1_SCOPES` would be checking what we asked for rather than what we
 * hold. See that file's header and doc 42's scope amendment.
 */
export async function publishMetaCampaign(
  input: unknown,
): Promise<ActionResult<{ postId: string }>> {
  const admin = await resolveMetaAdmin();
  if (admin === null) return NOT_ALLOWED;

  const parsed = publishSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: "Write a message, and check the link is a full web address." };
  }

  const result = await publishCampaignToMeta({
    businessId: parsed.data.businessId,
    connectionId: parsed.data.connectionId,
    actorId: admin.userId,
    actorRole: admin.role,
    message: parsed.data.message,
    // An empty field is "no link", not a link that is empty.
    linkUrl: parsed.data.linkUrl === "" ? undefined : parsed.data.linkUrl,
  });

  if (!result.ok) return { ok: false, message: result.message };

  // The capability panel above the composer reads a live token state, so the
  // screen is revalidated even on success: a publish that consumed the last of
  // a rate budget, or landed just as a token expired, should not leave a stale
  // "ready" next to it.
  revalidatePath(ADMIN_META_PATH);
  return { ok: true, data: { postId: result.postId } };
}
