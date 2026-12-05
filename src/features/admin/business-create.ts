import "server-only";

import { randomBytes } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { inviteOwner } from "@/features/businesses/staff/server/service";
import { createServiceRoleClient } from "@/lib/supabase/service";
import type { Database } from "@/lib/supabase/types";

import type { RefOption } from "./types";

// ===========================================================================
// Route A of business signup (onboarding spec 2026-11-10, section 3): an admin
// creates the business and the owner is invited to it.
//
// NO MIGRATION, AND SO NO TRANSACTION. `register_business` (0003) creates a
// business for `auth.uid()`, the signed-in caller, which here would make the
// ADMIN the owner. Doing this in one SQL function would be a new SECURITY
// DEFINER RPC; instead it is two service-role writes with the second one
// compensating the first, the same write-then-undo shape staff/server/
// service.ts uses for its audit rows.
//
// The business is created as `draft`, exactly what `register_business`
// creates. The owner accepts the invite, lands in the portal (which does not
// gate on approval) and sets it up; the admin approves it from the same queue
// as every other business, which already lists drafts.
// ===========================================================================

export interface CreateBusinessInput {
  name: string;
  businessTypeId: string;
  cityId: string | null;
  ownerEmail: string;
  /** The signed-in admin. Resolved by the action from the session, never from the form. */
  actorId: string;
  actorRole: string;
}

export interface BusinessCreateDeps {
  supabase: SupabaseClient<Database>;
  inviteOwner: typeof inviteOwner;
  /** The random tail of the slug; injected so a test can pin it. */
  suffix: () => string;
}

export type CreateBusinessOutcome =
  | { ok: true; businessId: string }
  | { ok: false; code: "UNAVAILABLE" | "WRITE_FAILED" | "INVITE_FAILED"; message: string };

export function defaultCreateDeps(): BusinessCreateDeps | null {
  const supabase = createServiceRoleClient();
  if (supabase === null) return null;
  return { supabase, inviteOwner, suffix: () => randomBytes(3).toString("hex") };
}

/**
 * The same slug `private.register_business` (0003) builds: the name with
 * accents stripped, lowercased, runs of anything else collapsed to a hyphen,
 * padded with "biz" when shorter than three characters, cut to fifty, and a
 * short random tail for uniqueness. Kept in step with the SQL by hand; the
 * column is `unique`, so a divergence could only ever cost a retry.
 */
export function slugFor(name: string, suffix: string): string {
  const base = name
    .trim()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const padded = base.length < 3 ? "biz" + base : base;
  return padded.slice(0, 50) + "-" + suffix;
}

export async function createBusinessWithOwner(
  input: CreateBusinessInput,
  deps: BusinessCreateDeps | null = defaultCreateDeps(),
): Promise<CreateBusinessOutcome> {
  if (deps === null) {
    console.error("[admin/business-create] no service-role key: the business could not be written");
    return { ok: false, code: "UNAVAILABLE", message: "This is unavailable right now. Nothing was created." };
  }

  const { data: created, error } = await deps.supabase
    .from("businesses")
    .insert({
      name: input.name,
      slug: slugFor(input.name, deps.suffix()),
      status: "draft",
      business_type_id: input.businessTypeId,
      city_id: input.cityId,
      created_by: input.actorId,
      updated_by: input.actorId,
    })
    .select("id, name")
    .single<{ id: string; name: string }>();

  if (error !== null || created === null) {
    console.error("[admin/business-create] business insert failed", error);
    return { ok: false, code: "WRITE_FAILED", message: "The business could not be created. Nothing was changed." };
  }

  // Golden rule 6: an admin write on tenant data is audited. Before the invite,
  // so an unrecorded business is taken back before anyone is emailed about it.
  // actor_kind "admin" makes 0022 require a non-blank reason.
  const { error: auditError } = await deps.supabase.from("audit_logs").insert({
    actor_id: input.actorId,
    actor_kind: "admin",
    actor_role: input.actorRole,
    business_id: created.id,
    action: "business.created",
    entity_type: "businesses",
    entity_id: created.id,
    before: null,
    after: { name: created.name, status: "draft", ownerEmail: input.ownerEmail },
    reason: "Created by an admin on behalf of " + input.ownerEmail,
    request_id: null,
  });

  if (auditError !== null) {
    console.error("[admin/business-create] audit write failed; taking the business back", auditError);
    await deps.supabase.from("businesses").delete().eq("id", created.id);
    return { ok: false, code: "WRITE_FAILED", message: "The business could not be recorded. Nothing was created." };
  }

  const invite = await deps.inviteOwner(
    { id: created.id, name: created.name },
    { userId: input.actorId, role: input.actorRole },
    input.ownerEmail,
  );

  if (!invite.ok) {
    // A business with no owner and no invite can be reached by nobody, so it
    // is taken back. A hard delete, for the reason the staff invite revert
    // gives: the row was created a moment ago and nothing refers to it.
    const { error: deleteError } = await deps.supabase.from("businesses").delete().eq("id", created.id);
    if (deleteError !== null) {
      console.error(
        "[admin/business-create] ORPHAN BUSINESS " + created.id + ": the owner invite failed and the business could not be removed",
        deleteError,
      );
    }
    return {
      ok: false,
      code: "INVITE_FAILED",
      message: "Nothing was created, because the owner could not be invited: " + invite.message,
    };
  }

  return { ok: true, businessId: created.id };
}

/** The business types and cities the create form offers, or null when unreadable. */
export async function loadCreateOptions(): Promise<{ types: RefOption[]; cities: RefOption[] } | null> {
  const supabase = createServiceRoleClient();
  if (supabase === null) return null;

  const [types, cities] = await Promise.all([
    supabase.from("ref_business_types").select("id, name").eq("is_active", true).order("sort"),
    supabase.from("ref_cities").select("id, name").eq("is_active", true).order("name"),
  ]);

  if (types.error !== null || cities.error !== null) {
    console.error("[admin/business-create] reference data read failed", types.error ?? cities.error);
    return null;
  }

  return { types: types.data, cities: cities.data };
}
