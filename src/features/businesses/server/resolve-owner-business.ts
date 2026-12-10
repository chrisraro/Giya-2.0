import { cache } from "react";

import { getRequestUser } from "@/lib/supabase/request-user";
import { createClient } from "@/lib/supabase/server";

// Shared by every feature slice (menu, campaigns, rewards catalog, customers,
// settings, ...) whose server actions need to know "whose" business they are
// acting on. Lifted out of src/features/menu/server/repo.ts (its original
// home) so the campaigns slice could reuse the exact same resolution instead
// of duplicating it; menu/server/repo.ts now re-exports this module's
// `resolveOwnerBusiness` so its own callers/tests are unaffected.
//
// SEVERAL EXPORTS, ONE QUERY. Every function below goes through
// `readMembership`, which reads the caller's tenancy from `business_staff`
// under the caller's OWN session (RLS-scoped by 0004's self-select policy, with
// `user_id` pinned anyway), never from a URL segment, a query parameter, a form
// field, or a JWT claim. It picks ONE membership per request and the exports
// differ only in what they ask of it and what they return:
//
//   * `resolveOwnerBusiness` - role-agnostic, the original. Menu, campaigns and
//     `portal-context.ts` use it; their screens are gated elsewhere.
//   * `resolveStaffContext`  - role-gated, and additionally returns the
//     caller's `userId` and `role`. Surfaces whose permission row in doc 01's
//     matrix is narrower than "any active member" need the role in hand, and a
//     member whose role is not allowed must resolve to null here rather than to
//     a business they can then read or write.
//
// `resolveStaffContext` deliberately mirrors
// src/features/receipts/review/access.ts's `resolveReviewerContext` (the same
// idea, hard-coded to owner/manager because the receipts surfaces are) rather
// than inventing a third shape, and it lives here rather than in a new module
// so there stays exactly one file that knows how tenancy is resolved.

/** `business_staff.role`, doc 00-product/01-personas-roles.md. */
export const BUSINESS_ROLES = ["owner", "manager", "marketing", "staff"] as const;

export type BusinessRole = (typeof BUSINESS_ROLES)[number];

export type OwnerBusiness = {
  id: string;
  slug: string;
  name: string;
  status: string;
};

export interface StaffContext {
  /** `profiles.id` of the signed-in member; the actor id any audit row carries. */
  userId: string;
  businessId: string;
  businessName: string;
  businessSlug: string;
  businessStatus: string;
  role: BusinessRole;
}

interface Membership {
  userId: string;
  businessId: string;
  role: string;
}

/**
 * How many of the caller's active memberships are read before picking. A
 * person holds a handful at most (doc 30 section 3.2 plans for 20 in the
 * claim map); the cap only keeps the read bounded. Rows come oldest first, so
 * past the cap it is the newest memberships that go unconsidered.
 */
const MEMBERSHIP_READ_LIMIT = 20;

/**
 * Lower wins. The order of doc 01's matrix columns: each role's grants are a
 * superset of the next one's portal reach, down to the cashier's single screen.
 */
const ROLE_RANK: Record<BusinessRole, number> = {
  owner: 0,
  manager: 1,
  marketing: 2,
  staff: 3,
};

/** A role outside `BUSINESS_ROLES` ranks below every known one, never above. */
function rankOf(role: string): number {
  return (ROLE_RANK as Record<string, number | undefined>)[role] ?? BUSINESS_ROLES.length;
}

/**
 * The membership a request runs as: highest role, and among equals the first
 * in the order given. Callers pass rows oldest first, so "first" is "oldest".
 * Strictly-less comparison on purpose: it is what keeps the earlier row on a
 * tie.
 */
function pickMembership<T extends { role: string }>(rows: readonly T[]): T | null {
  let best: T | null = null;
  for (const row of rows) {
    if (best === null || rankOf(row.role) < rankOf(best.role)) best = row;
  }
  return best;
}

/**
 * The one membership query, and it takes NO role argument on purpose.
 *
 * WHICH MEMBERSHIP WINS. A person can be active in more than one business (a
 * cashier at shop A who is later invited to own shop B), and the portal has no
 * business switcher, so exactly one membership is "the" membership for a
 * request: the one with the HIGHEST ROLE (owner, then manager, then marketing,
 * then staff; a role this code does not know ranks below all of them), and
 * among memberships of the same rank the OLDEST (created_at, then id). See
 * `pickMembership`.
 *
 * Highest role rather than plain oldest, because an admin can create a
 * business and invite its owner by email, and that person may already be a
 * cashier somewhere. Oldest-wins locked them out of the business they own,
 * with no switcher to get there. The cost of this rule is the smaller one and
 * is accepted until a switcher exists: the owner of shop B who is also a
 * cashier at shop A does not get shop A's cashier portal view. They can still
 * redeem for shop A's customers from the scanner they do see, because
 * POST /api/v1/redemptions/validate checks membership of the business named
 * in the token (rewards/server/service.ts), not this pick.
 *
 * The pick is made in code over ALL of the caller's active rows, never by a
 * role filter in the query. This used to accept `allowedRoles` and add
 * `.in("role", ...)`, which made the pick depend on the question: asked "any
 * role?" it answered shop A, asked "owner or manager?" it skipped the cashier
 * row and answered shop B, so the layout drew shop A's name and a cashier's
 * rail around a settings page full of shop B's data. A role gate is a
 * predicate applied to the single row chosen here (see `resolveStaffAccess`),
 * so a second membership can never be reached by asking about a different
 * role.
 *
 * Returns null ONLY for no session or no active membership. A read that
 * errored THROWS: it proves nothing about the caller's tenancy, so it must not
 * grant anything (still fails closed) and must not look like "no membership"
 * either - the portal layout turns null into an onboarding redirect, which
 * would bounce a working owner out of their shop during an outage. Pages reach
 * error.tsx; server actions wrap the resolvers in `guardReadFailure`.
 *
 * Wrapped in React's `cache`: the layout, the page and every component under
 * them ask this several times per render, with different role lists, and they
 * must all be reading the same row. The cache is per-request.
 */
const readMembership = cache(async function readMembership(): Promise<Membership | null> {
  const {
    data: { user },
  } = await getRequestUser();
  if (!user) return null;

  const supabase = await createClient();

  const { data, error } = await supabase
    .from("business_staff")
    .select("business_id, role")
    .eq("user_id", user.id)
    .eq("status", "active")
    // Oldest first, so the rows arrive in tie-break order and the read is
    // deterministic. An ORDER BY applied after the LIMIT would order an
    // arbitrary subset.
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(MEMBERSHIP_READ_LIMIT);

  if (error !== null) {
    throw new Error(`readMembership: read failed: ${error.message}`);
  }

  const picked = pickMembership(data ?? []);
  if (picked === null) return null;

  return { userId: user.id, businessId: picked.business_id, role: picked.role };
});

// Cached for the same reason as the membership: one render reads the same
// business row once, however many resolvers ask.
const readBusiness = cache(async function readBusiness(
  businessId: string,
): Promise<OwnerBusiness | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("businesses")
    .select("id, slug, name, status")
    .eq("id", businessId)
    .maybeSingle<OwnerBusiness>();

  // Null reads as "no membership" to callers, which redirect owners to
  // onboarding. A failed read must not look like that.
  if (error) throw new Error(`readBusiness: read failed: ${error.message}`);

  return data ?? null;
});

/** The caller's one membership for this request: who, where, and as what. */
export interface ActiveMembership {
  userId: string;
  role: BusinessRole;
  business: OwnerBusiness;
}

/**
 * THE resolver. Everything else in this file, `portal-context.ts` and
 * `receipts/review/access.ts` is a view of what this returns, so the layout,
 * the page and a server action in one request cannot disagree about the
 * business or the role (see `readMembership` for which membership wins).
 *
 * Role-agnostic and suspension-agnostic: it reports the membership, it does
 * not judge it. Callers that gate on role or refuse a suspended tenant do so
 * on top of this (`resolveStaffAccess`); the portal layout needs the plain
 * answer so the suspended screen and the onboarding redirect keep working.
 */
export async function resolveActiveMembership(): Promise<ActiveMembership | null> {
  const membership = await readMembership();
  if (!membership) return null;

  const business = await readBusiness(membership.businessId);
  if (!business) return null;

  return { userId: membership.userId, role: membership.role as BusinessRole, business };
}

/**
 * Resolves the signed-in caller's business by picking one of their active
 * `business_staff` rows (highest role, then oldest; see `readMembership`), then loading that business's id/slug/name/status.
 * Returns null if the caller has no session or no active membership. Never
 * accepts a business id from the client - this is the only path server
 * actions use to learn "whose" business they're mutating.
 */
export async function resolveOwnerBusiness(): Promise<OwnerBusiness | null> {
  return (await resolveActiveMembership())?.business ?? null;
}

/** The one user-facing refusal for a suspended tenant, shared by every write gate. */
export const BUSINESS_SUSPENDED_MESSAGE =
  "This business is suspended. Contact Giya support to restore access.";

export type StaffAccess =
  | { ok: true; context: StaffContext }
  | { ok: false; reason: "no_access" | "suspended" };

/**
 * `resolveStaffContext` with the refusal reason kept, for write actions that
 * want to tell a suspended merchant WHY (doc 30 section 2.8: a suspended
 * business is blocked, BUSINESS_SUSPENDED).
 *
 * The portal layout already redirects a suspended business to /suspended, but
 * that is a courtesy: a server action can be POSTed directly (docs/README.md
 * golden rule 4), so the refusal lives here, in the tenancy resolver every
 * write goes through, not in the UI. The layout reads status through
 * `resolveOwnerBusiness`, which deliberately does NOT refuse, so the suspended
 * screen keeps working. `closed` is NOT refused: it is the merchant's own end
 * state, not a sanction (see the portal layout).
 */
export const resolveStaffAccess = cache(async function resolveStaffAccess(
  allowedRoles: readonly BusinessRole[],
): Promise<StaffAccess> {
  const membership = await resolveActiveMembership();
  if (!membership) return { ok: false, reason: "no_access" };

  // The role gate is asked of the ONE membership, never used to go looking for
  // a different one that would pass it. A role that is not allowed is the same
  // refusal as no membership, checked before suspension so a member who could
  // not use this surface anyway learns nothing about the tenant's standing.
  if (!allowedRoles.includes(membership.role)) return { ok: false, reason: "no_access" };

  const { business } = membership;
  if (business.status === "suspended") return { ok: false, reason: "suspended" };

  return {
    ok: true,
    context: {
      userId: membership.userId,
      businessId: business.id,
      businessName: business.name,
      businessSlug: business.slug,
      businessStatus: business.status,
      role: membership.role,
    },
  };
});

/**
 * The signed-in caller's business AND the role they hold in it, or null when
 * there is no session, no active membership, or a membership whose role is not
 * in `allowedRoles`.
 *
 * A SUSPENDED business also resolves to null, so every caller fails closed
 * (see `resolveStaffAccess` for why, and for the variant that says so).
 *
 * Null is the only failure shape on purpose (same reasoning as
 * `resolveReviewerContext`): a page turns it into a redirect and a server
 * action turns it into a refusal, and neither ever needs to distinguish "not
 * signed in" from "not allowed".
 *
 * Wrapped in React's `cache` so a page and the components under it share one
 * resolution per request. The cache key includes the role list, and the cache
 * is per-request, so it can never carry one caller's tenant into another
 * caller's render.
 */
export const resolveStaffContext = cache(async function resolveStaffContext(
  allowedRoles: readonly BusinessRole[],
): Promise<StaffContext | null> {
  const access = await resolveStaffAccess(allowedRoles);
  return access.ok ? access.context : null;
});
