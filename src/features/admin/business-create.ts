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
// `register_business` (0003) creates a business for `auth.uid()`, the
// signed-in caller, which here would make the ADMIN the owner. So this has its
// own function: `admin_create_business` (0089) takes an advisory lock on
// (actor, name), refuses a repeat inside two minutes, checks the actor against
// `platform_admins`, and writes the business and its audit row in ONE
// transaction.
//
// TWO PATHS, FOR NOW. The migration is applied some time after this code
// deploys. When the function is missing, `createWithTwoWrites` runs: the
// pre-0089 code, kept verbatim - two service-role writes with the second
// compensating the first, and a read-then-write repeat guard. Nothing new may
// be added to it, and it is deleted once 0089 is live.
//
// THE OWNER INVITE IS OUTSIDE THE TRANSACTION ON BOTH PATHS. It sends an email
// and calls Supabase Auth, neither of which a SQL function can do, so a failed
// invite is compensated by deleting the business.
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

type CreateBusinessFailure = Extract<CreateBusinessOutcome, { ok: false }>;

const NOT_CREATED: CreateBusinessFailure = {
  ok: false,
  code: "WRITE_FAILED",
  message: "The business could not be created. Nothing was changed.",
};

const DUPLICATE: CreateBusinessFailure = {
  ok: false,
  code: "DUPLICATE",
  message:
    "You created a business with this name a moment ago, so nothing new was created. " +
    "Check the list; if you do want a second one, wait two minutes or give it a different name.",
};

/**
 * PostgREST answers PGRST202 when a function is not in its schema cache and
 * Postgres answers 42883 when it is not in the catalog. Either means "0089 is
 * not applied yet", never "the function refused".
 */
function isMissingRpc(error: { code?: string }): boolean {
  return error.code === "PGRST202" || error.code === "42883";
}

/**
 * The business and its `business.created` audit row, in one transaction.
 * `"missing"` is the only answer that may fall back to the two-write path: a
 * refusal or an outage falling back would run the unlocked path exactly when
 * the function said no.
 */
async function createThroughRpc(
  input: CreateBusinessInput,
  deps: BusinessCreateDeps,
): Promise<{ ok: true; id: string; name: string } | CreateBusinessFailure | "missing"> {
  // Two attempts: `businesses.slug` is unique and the tail is three random
  // bytes, so a collision is a one-in-millions event that a second draw
  // settles. A third would only be hiding something else.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { data, error } = await deps.supabase.rpc("admin_create_business", {
      p_actor_id: input.actorId,
      p_name: input.name,
      p_slug: slugFor(input.name, deps.suffix()),
      p_business_type_id: input.businessTypeId,
      p_owner_email: input.ownerEmail,
      // Omitted, not null: the function defaults it.
      ...(input.cityId === null ? {} : { p_city_id: input.cityId }),
    });

    if (error === null) {
      const row = (data ?? [])[0];
      if (row === undefined) {
        console.error("[admin/business-create] admin_create_business returned no row");
        return NOT_CREATED;
      }
      return { ok: true, id: row.business_id, name: row.business_name };
    }

    if (isMissingRpc(error)) return "missing";
    if (error.message.includes("DUPLICATE")) return DUPLICATE;
    if (error.message.includes("SLUG_TAKEN")) continue;
    if (error.message.includes("CREATE_FORBIDDEN")) {
      // The action already checked the session; this is the table saying the
      // admin was deactivated or demoted since.
      console.error("[admin/business-create] actor is not an active admin by table truth", {
        actorId: input.actorId,
      });
      return { ok: false, code: "WRITE_FAILED", message: "Your admin access could not be confirmed. Nothing was created." };
    }
    console.error("[admin/business-create] admin_create_business failed", error);
    return NOT_CREATED;
  }

  console.error("[admin/business-create] the slug was taken twice in a row; giving up");
  return NOT_CREATED;
}

export async function createBusinessWithOwner(
  input: CreateBusinessInput,
  deps: BusinessCreateDeps | null = defaultCreateDeps(),
): Promise<CreateBusinessOutcome> {
  if (deps === null) {
    console.error("[admin/business-create] no service-role key: the business could not be written");
    return { ok: false, code: "UNAVAILABLE", message: "This is unavailable right now. Nothing was created." };
  }

  const created = await createThroughRpc(input, deps);
  if (created === "missing") return createWithTwoWrites(input, deps);
  if (!created.ok) return created;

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
    } else {
      // `audit_logs` is append-only and has no foreign key to `businesses`, so
      // the `business.created` row outlives the delete. Left alone it asserts a
      // business that no longer exists; this row is what makes the pair true.
      // Only after the delete succeeded, so it never claims a rollback that
      // did not happen.
      const { error: auditError } = await deps.supabase.from("audit_logs").insert({
        actor_id: input.actorId,
        actor_kind: "admin",
        actor_role: input.actorRole,
        business_id: created.id,
        action: "business.creation_rolled_back",
        entity_type: "business",
        entity_id: created.id,
        before: { name: created.name, status: "draft" },
        after: null,
        reason: "The owner could not be invited, so the business was removed again",
        request_id: null,
      });
      if (auditError !== null) {
        console.error(
          "[admin/business-create] UNRECORDED ROLLBACK: business " + created.id +
            " was removed after a failed owner invite, but audit_logs still shows only its creation",
          auditError,
        );
      }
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

/**
 * The pre-0089 create, kept VERBATIM for the window between this code deploying
 * and the migration being applied. Its repeat guard is a read then a write and
 * its two writes are not a transaction; that is what `admin_create_business`
 * fixes, so nothing new may be added here and this function is deleted once
 * 0089 is live.
 */
async function createWithTwoWrites(
  input: CreateBusinessInput,
  deps: BusinessCreateDeps,
): Promise<CreateBusinessOutcome> {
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
    entity_type: "business",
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
