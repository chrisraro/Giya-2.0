import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { createServiceRoleClient } from "@/lib/supabase/service";
import type { Database } from "@/lib/supabase/types";

import { loadEmails } from "./auth-emails";
import type { AdminConsumerItem } from "./types";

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
//   * EMAIL is an EXACT match. `profiles` has no email column (0002) and the
//     only sanctioned read of `auth.users` is `find_auth_user_by_email` (0063),
//     which answers one whole address. A partial-address search would need new
//     SQL, which this slice is not allowed to add, so a query that is a whole
//     email address resolves that one account and anything else is a name
//     search.
//
// Every signup gets both a `profiles` and a `consumers` row from
// `private.handle_new_user` (0003), so `profiles` is the list and `consumers`
// only contributes the city.
//
// Docs: docs/30-modules/31-admin-portal.md section 4.2,
// supabase/migrations/0002_identity.sql, 0063_find_auth_user_by_email.sql.
// ===========================================================================

export const CONSUMER_SEARCH_MIN_LENGTH = 2;
export const CONSUMER_SEARCH_LIMIT = 50;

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

  if (query !== null && emailSchema.safeParse(query).success) {
    const match = await findByEmail(deps, query.toLowerCase());
    if (match !== null) {
      knownEmails.set(match.profile.id, match.email);
      // The exact address match is the answer to an email search, so it leads.
      rows = [match.profile, ...rows.filter((row) => row.id !== match.profile.id)].slice(
        0,
        CONSUMER_SEARCH_LIMIT,
      );
    }
  }

  if (rows.length === 0) return { items: [], query, tooShort };

  const ids = rows.map((row) => row.id);
  const [cities, emails] = await Promise.all([
    loadCityNames(deps, ids),
    loadEmails(deps.supabase, ids, knownEmails),
  ]);

  return {
    query,
    tooShort,
    items: rows.map((row) => ({
      profileId: row.id,
      displayName: row.display_name,
      email: emails.get(row.id) ?? null,
      cityName: cities.get(row.id) ?? null,
      joinedAt: row.created_at,
      isSuspended: row.is_suspended,
      suspendedReason: row.suspended_reason,
    })),
  };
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
