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
  /** The clock the repeat-submit window is measured from; injected for tests. */
  now: () => Date;
}

export type CreateBusinessOutcome =
  // `inviteEmailSent: false` is still a success: the business and its owner
  // invite row both exist. It only stops the action from telling the admin an
  // email is on its way when the provider refused it.
  | { ok: true; businessId: string; inviteEmailSent: boolean }
  | {
      ok: false;
      code: "UNAVAILABLE" | "WRITE_FAILED" | "INVITE_FAILED" | "DUPLICATE";
      message: string;
    };

export function defaultCreateDeps(): BusinessCreateDeps | null {
  const supabase = createServiceRoleClient();
  if (supabase === null) return null;
  return {
    supabase,
    inviteOwner,
    suffix: () => randomBytes(3).toString("hex"),
    now: () => new Date(),
  };
}

// How long a second "create" of the same name by the same admin is treated as
// a repeat of the first rather than a new business. Long enough to cover a
// double-click, a retry after a slow response and a re-submit from a stale
// tab; short enough that an admin who really does want two shops of one name
// only has to wait a moment (or give the second its branch name).
const REPEAT_WINDOW_MS = 2 * 60 * 1000;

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

  // REPEAT-SUBMIT GUARD. A server action carries no Idempotency-Key, and the
  // slug's random tail means two submits of one form collide on nothing, so a
  // double-click used to leave two draft businesses and two owner invites.
  // This is the smallest fence that needs no SQL: refuse when THIS admin
  // created a business of THIS name moments ago. Scoped to the admin so it
  // never blocks someone else's shop of the same name.
  //
  // It is a read-then-write, so two requests that both read before either
  // writes still get through; the form disabling its button while pending is
  // what covers that literal same-instant case. Closing it properly is a
  // unique index or an RPC, i.e. a migration.
  const since = new Date(deps.now().getTime() - REPEAT_WINDOW_MS).toISOString();
  const { data: recent, error: recentError } = await deps.supabase
    .from("businesses")
    .select("id")
    .eq("name", input.name)
    .eq("created_by", input.actorId)
    .gte("created_at", since)
    .limit(1);

  if (recentError !== null) {
    // Fails closed: creating without knowing is how the duplicate happens, and
    // a refused create costs the admin one retry.
    console.error("[admin/business-create] repeat-submit read failed", recentError);
    return { ok: false, code: "WRITE_FAILED", message: "The business could not be created. Nothing was changed." };
  }

  if (recent !== null && recent.length > 0) {
    return {
      ok: false,
      code: "DUPLICATE",
      message:
        "You created a business with this name a moment ago, so nothing new was created. " +
        "Check the list; if you do want a second one, wait two minutes or give it a different name.",
    };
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

  // `emailSent` absent would mean the invite path stopped reporting it; read
  // that as "not sent" so the admin is never told an email went out on a guess.
  return { ok: true, businessId: created.id, inviteEmailSent: invite.emailSent === true };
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
