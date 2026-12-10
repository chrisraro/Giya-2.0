import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { createServiceRoleClient } from "@/lib/supabase/service";
import type { Database } from "@/lib/supabase/types";

import { loadEmails } from "./auth-emails";
import type { AdminConsumerItem, AdminPointsBusiness } from "./types";

// ===========================================================================
// The `/admin/consumers` reader (doc 31 section 4.2).
//
// SERVICE ROLE, NO TENANCY PREDICATE: this reads every account on the
// platform. The fence is `resolveAdminContext()` in the page, exactly as
// `access.ts` describes; nothing in this file may be reached without it.
//
// WHAT "SEARCH BY NAME OR EMAIL" MEANS HERE, because the two are not symmetric:
//
//   * NAME is a server-side `ilike` on `profiles.display_name`, floor of two
//     characters, capped at 50 rows, newest first.
//   * EMAIL matches on any part, floor of three characters, through
//     `admin_search_consumers_by_email` (0086). `profiles` has no email column
//     (0002), so the match runs over `auth.users` inside that service-role-only
//     function and comes back as (id, email) pairs, which are then read from
//     `profiles` like any other row.
//   * BEFORE 0086 IS APPLIED that RPC does not exist. The search then falls
//     back to what it did before: a query that is a whole address resolves that
//     one account through `find_auth_user_by_email` (0063), and anything else
//     is a name search only. `partialEmail` on the result says which happened,
//     so the screen never promises a partial match the database cannot do.
//
// Name and email matches are one list, newest first, each account once.
//
// Every signup gets both a `profiles` and a `consumers` row from
// `private.handle_new_user` (0003), so `profiles` is the list and `consumers`
// only contributes the city. `business_customers` contributes where the
// consumer holds points, for the adjustment control (points-adjust.ts).
//
// Docs: docs/30-modules/31-admin-portal.md section 4.2,
// supabase/migrations/0002_identity.sql, 0063_find_auth_user_by_email.sql,
// 0086_admin_points_adjust_and_email_search.sql.
// ===========================================================================

export const CONSUMER_SEARCH_MIN_LENGTH = 2;
export const CONSUMER_SEARCH_LIMIT = 50;
/** 0086's own floor: under three characters the RPC returns nothing. */
export const CONSUMER_EMAIL_SEARCH_MIN_LENGTH = 3;

export interface AdminConsumerDeps {
  /** MUST be the service-role client. */
  supabase: SupabaseClient<Database>;
}

export function defaultAdminConsumerDeps(): AdminConsumerDeps | null {
  const supabase = createServiceRoleClient();
  if (supabase === null) {
    console.error(
      "[admin/consumers] SUPABASE_SERVICE_ROLE_KEY is not configured; consumers cannot be read",
    );
    return null;
  }
  return { supabase };
}

export interface ConsumerSearchResult {
  items: AdminConsumerItem[];
  /** The query that was actually applied, or null when the default list is shown. */
  query: string | null;
  /** Something was typed but it was under the floor, so no search ran. */
  tooShort: boolean;
  /**
   * True when this search matched email addresses on any part (0086 answered).
   * False when no email search ran or only the exact-address fallback could.
   */
  partialEmail: boolean;
}

interface ProfileRow {
  id: string;
  display_name: string;
  is_suspended: boolean;
  suspended_reason: string | null;
  created_at: string;
}

const PROFILE_COLUMNS = "id, display_name, is_suspended, suspended_reason, created_at";

/**
 * `%`, `_` and `\` are LIKE syntax. Unescaped, a typed `%` matches everything
 * and turns "search" into "dump the newest 50", and `_` silently matches any
 * character, so an admin searching for `a_b` would be shown `aXb`.
 */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

const emailSchema = z.email();

/**
 * Null means the read failed and the screen must say so. An empty `items` is a
 * real answer ("nobody matches"); the two must never be confused.
 */
export async function searchConsumers(
  rawQuery: string | undefined,
  deps: AdminConsumerDeps | null = defaultAdminConsumerDeps(),
): Promise<ConsumerSearchResult | null> {
  if (deps === null) return null;

  const typed = (rawQuery ?? "").trim();
  const tooShort = typed.length > 0 && typed.length < CONSUMER_SEARCH_MIN_LENGTH;
  const query = typed.length >= CONSUMER_SEARCH_MIN_LENGTH ? typed : null;

  let read = deps.supabase.from("profiles").select(PROFILE_COLUMNS).is("deleted_at", null);
  if (query !== null) read = read.ilike("display_name", `%${escapeLike(query)}%`);

  const { data, error } = await read
    .order("created_at", { ascending: false })
    .limit(CONSUMER_SEARCH_LIMIT);

  if (error !== null) {
    console.error("[admin/consumers] profile read failed", error);
    return null;
  }

  let rows = (data ?? []) as ProfileRow[];
  const knownEmails = new Map<string, string>();
  let partialEmail = false;

  if (query !== null && query.length >= CONSUMER_EMAIL_SEARCH_MIN_LENGTH) {
    const byEmail = await searchByEmail(deps, query);
    partialEmail = byEmail.partial;
    if (byEmail.matches.length > 0) {
      const merged = new Map(rows.map((row) => [row.id, row]));
      for (const match of byEmail.matches) {
        knownEmails.set(match.profile.id, match.email);
        merged.set(match.profile.id, match.profile);
      }
      // One list, newest first, the same order the name search already has.
      rows = Array.from(merged.values())
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .slice(0, CONSUMER_SEARCH_LIMIT);
    }
  }

  if (rows.length === 0) return { items: [], query, tooShort, partialEmail };

  const ids = rows.map((row) => row.id);
  const [cities, emails, pointsBusinesses] = await Promise.all([
    loadCityNames(deps, ids),
    loadEmails(deps.supabase, ids, knownEmails),
    loadPointsBusinesses(deps, ids),
  ]);

  return {
    query,
    tooShort,
    partialEmail,
    items: rows.map((row) => ({
      profileId: row.id,
      displayName: row.display_name,
      email: emails.get(row.id) ?? null,
      cityName: cities.get(row.id) ?? null,
      joinedAt: row.created_at,
      isSuspended: row.is_suspended,
      suspendedReason: row.suspended_reason,
      pointsBusinesses: pointsBusinesses === null ? null : (pointsBusinesses.get(row.id) ?? []),
    })),
  };
}

interface EmailMatch {
  profile: ProfileRow;
  email: string;
}

/**
 * Accounts whose address contains `query` (0086), or, when that RPC is not
 * there yet or fails, the one account whose address IS `query` (0063).
 *
 * Fails soft to no matches: the name search stands on its own. The typed text
 * is never logged, because it is usually most of somebody's email address.
 */
async function searchByEmail(
  deps: AdminConsumerDeps,
  query: string,
): Promise<{ matches: EmailMatch[]; partial: boolean }> {
  const { data, error } = await deps.supabase.rpc("admin_search_consumers_by_email", {
    p_query: query,
    p_limit: CONSUMER_SEARCH_LIMIT,
  });

  if (error !== null) {
    // PGRST202 / 42883 is the expected state until 0086 is applied, so it is
    // not an error worth a log line on every search.
    if (error.code !== "PGRST202" && error.code !== "42883") {
      console.error("[admin/consumers] admin_search_consumers_by_email failed", error);
    }
    if (!emailSchema.safeParse(query).success) return { matches: [], partial: false };
    const exact = await findByEmail(deps, query.toLowerCase());
    return { matches: exact === null ? [] : [exact], partial: false };
  }

  const users = data ?? [];
  if (users.length === 0) return { matches: [], partial: true };

  const { data: profiles, error: profileError } = await deps.supabase
    .from("profiles")
    .select(PROFILE_COLUMNS)
    .in(
      "id",
      users.map((user) => user.id),
    )
    .is("deleted_at", null);

  if (profileError !== null) {
    console.error("[admin/consumers] email-matched profile read failed", profileError);
    return { matches: [], partial: true };
  }

  const emailById = new Map(users.map((user) => [user.id, user.email]));
  const matches: EmailMatch[] = [];
  for (const profile of (profiles ?? []) as ProfileRow[]) {
    const email = emailById.get(profile.id);
    if (email !== undefined) matches.push({ profile, email });
  }
  return { matches, partial: true };
}

/**
 * The one account whose address is exactly `email`, through 0063's RPC. Fails
 * soft to null: the name search above still stands on its own.
 */
async function findByEmail(
  deps: AdminConsumerDeps,
  email: string,
): Promise<{ profile: ProfileRow; email: string } | null> {
  const { data, error } = await deps.supabase.rpc("find_auth_user_by_email", { p_email: email });
  if (error !== null) {
    // The address itself is not logged.
    console.error("[admin/consumers] find_auth_user_by_email failed", error);
    return null;
  }

  const user = (data ?? [])[0];
  if (user === undefined) return null;

  const { data: profile, error: profileError } = await deps.supabase
    .from("profiles")
    .select(PROFILE_COLUMNS)
    .eq("id", user.id)
    .is("deleted_at", null)
    .maybeSingle<ProfileRow>();

  if (profileError !== null) {
    console.error("[admin/consumers] matched profile read failed", profileError);
    return null;
  }
  return profile === null ? null : { profile, email: user.email };
}

/**
 * Where each consumer holds a points record, keyed by consumer id.
 *
 * `business_customers`, not a scan of the ledger: every ledger writer creates
 * or requires that row, it is the row `admin_adjust_points` locks and refuses
 * without, and it already carries the balance the admin needs to see before
 * typing a negative amount.
 *
 * Null when either read fails. An empty picker would say "this consumer has no
 * points anywhere", which a dropped connection is not entitled to claim.
 */
async function loadPointsBusinesses(
  deps: AdminConsumerDeps,
  consumerIds: readonly string[],
): Promise<Map<string, AdminPointsBusiness[]> | null> {
  const { data, error } = await deps.supabase
    .from("business_customers")
    .select("consumer_id, business_id, points_balance")
    .in("consumer_id", consumerIds);

  if (error !== null) {
    console.error("[admin/consumers] points balance read failed", error);
    return null;
  }

  const rows = (data ?? []) as Array<{
    consumer_id: string;
    business_id: string;
    points_balance: number;
  }>;
  if (rows.length === 0) return new Map();

  const { data: businessData, error: businessError } = await deps.supabase
    .from("businesses")
    .select("id, name")
    .in("id", Array.from(new Set(rows.map((row) => row.business_id))));

  if (businessError !== null) {
    console.error("[admin/consumers] business name read failed", businessError);
    return null;
  }

  const names = new Map(
    ((businessData ?? []) as Array<{ id: string; name: string }>).map((business) => [
      business.id,
      business.name,
    ]),
  );
  const out = new Map<string, AdminPointsBusiness[]>();
  for (const row of rows) {
    const list = out.get(row.consumer_id) ?? [];
    list.push({
      businessId: row.business_id,
      // A purged or unreadable business still has a ledger; name it honestly.
      businessName: names.get(row.business_id) ?? "Unnamed business",
      pointsBalance: row.points_balance,
    });
    out.set(row.consumer_id, list);
  }
  for (const list of out.values()) list.sort((a, b) => a.businessName.localeCompare(b.businessName));
  return out;
}

/** `consumers.city_id` resolved to `ref_cities.name`, keyed by consumer id. */
async function loadCityNames(
  deps: AdminConsumerDeps,
  consumerIds: readonly string[],
): Promise<Map<string, string>> {
  const { data, error } = await deps.supabase
    .from("consumers")
    .select("id, city_id")
    .in("id", consumerIds);

  if (error !== null) {
    console.error("[admin/consumers] consumer read failed", error);
    return new Map();
  }

  const rows = (data ?? []) as Array<{ id: string; city_id: string | null }>;
  const cityIds = Array.from(
    new Set(rows.map((row) => row.city_id).filter((id): id is string => id !== null)),
  );
  if (cityIds.length === 0) return new Map();

  const { data: cityData, error: cityError } = await deps.supabase
    .from("ref_cities")
    .select("id, name")
    .in("id", cityIds);

  if (cityError !== null) {
    console.error("[admin/consumers] city name read failed", cityError);
    return new Map();
  }

  const names = new Map(
    ((cityData ?? []) as Array<{ id: string; name: string }>).map((city) => [city.id, city.name]),
  );
  const out = new Map<string, string>();
  for (const row of rows) {
    const name = row.city_id === null ? undefined : names.get(row.city_id);
    if (name !== undefined) out.set(row.id, name);
  }
  return out;
}
