import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/supabase/types";

// ===========================================================================
// Email addresses for the admin lookup screens.
//
// `profiles` deliberately carries no email column (0002): the address is
// authentication data and lives in `auth.users`. There are exactly two ways to
// it without new SQL, and this portal uses both for what each is good at:
//
//   * `public.find_auth_user_by_email` (0063, service_role only) answers
//     "which account has this address" - an EXACT, normalised match. That is
//     the search and the add-an-admin lookup.
//   * `auth.admin.getUserById` answers "what is this account's address", one
//     account at a time. That is this file: the display column.
//
// One call per row is the cost of having no batch read. It is bounded by the
// callers (50 consumers a page, a handful of admins) and run in parallel, and
// it FAILS SOFT per row: an address that cannot be read is null, which the
// screens render as "Not read", never as an empty cell that would claim the
// account has no email.
//
// Nothing here logs an address (CLAUDE.md: no secrets or identifiers of that
// kind in logs); a failure logs the user id only.
// ===========================================================================

async function readEmail(
  supabase: SupabaseClient<Database>,
  userId: string,
): Promise<string | null> {
  try {
    const { data, error } = await supabase.auth.admin.getUserById(userId);
    if (error !== null || data.user === null) {
      console.error("[admin/auth-emails] could not read the address", { userId, error });
      return null;
    }
    const email = data.user.email;
    return email === undefined || email.length === 0 ? null : email;
  } catch (error) {
    console.error("[admin/auth-emails] unexpected failure reading the address", { userId, error });
    return null;
  }
}

/**
 * The address of each id, in one parallel pass. Ids in `known` are not read
 * again: the email search already has the address of the account it matched.
 */
export async function loadEmails(
  supabase: SupabaseClient<Database>,
  userIds: readonly string[],
  known: ReadonlyMap<string, string> = new Map(),
): Promise<Map<string, string>> {
  const out = new Map<string, string>(known);
  const missing = Array.from(new Set(userIds)).filter((id) => !out.has(id));

  const emails = await Promise.all(missing.map((id) => readEmail(supabase, id)));
  missing.forEach((id, index) => {
    const email = emails[index] ?? null;
    if (email !== null) out.set(id, email);
  });
  return out;
}
