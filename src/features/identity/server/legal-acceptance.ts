import "server-only";

import { isIP } from "node:net";

import type { SupabaseClient } from "@supabase/supabase-js";
import { headers } from "next/headers";

import type { Database } from "@/lib/supabase/types";

import {
  LEGAL_ACCEPTANCE_METADATA_KEY,
  LEGAL_PAGE_SLUGS,
  LEGAL_PAGE_VERSIONS,
  isCurrentLegalAcceptanceStamp,
} from "../consents";

// Settling the terms and privacy acceptance at the first authenticated moment.
//
// Sign-up collects the tick before a session exists on most routes: an emailed
// confirmation link, a Google or Facebook round trip. `user_consents` can only
// be written by the account itself (0002: owner INSERT policy, nothing else),
// so the row has to wait for a session. This is what runs when one appears -
// from /auth/callback for every PKCE and OAuth arrival, and from the password
// sign-in pages through the resolveLegalAcceptance action.
//
// It answers one of three things, and the difference between the last two is
// the point of the module:
//
//   on_record      the rows exist (just written, or already there).
//   needs_asking   the read WORKED and found no acceptance of the current
//                  documents, and there is no evidence the box was ever ticked.
//                  The caller sends the person to /accept-terms. This is the
//                  first-time Google sign-in from /login, and every account
//                  older than the checkbox.
//   unknown        a read or write failed. NOT treated as needs_asking: asking
//                  somebody who has already agreed because a query timed out is
//                  wrong, and so is recording them. The caller lets them
//                  through and the next sign-in settles it.
//
// NO SQL WAS NEEDED. `user_consents` has had `unique (user_id, page_slug,
// version)` since 0002 (confirmed on the live database), so the write is
// `on conflict do nothing`: safe to repeat, and it keeps the FIRST
// `consented_at`, which matters because there is no update policy.

export type LegalAcceptanceOutcome = "on_record" | "needs_asking" | "unknown";

interface AcceptingUser {
  id: string;
  user_metadata?: Record<string, unknown> | null;
}

/**
 * The first hop of X-Forwarded-For, if it really is an address.
 *
 * `user_consents.ip` is `inet`, so anything that is not an address fails the
 * whole insert with 22P02 - and the header is caller-influenced text. A consent
 * recorded without an IP is still a consent; a consent lost over a malformed
 * header is not.
 */
export async function requestIp(): Promise<string | null> {
  const requestHeaders = await headers();
  const candidate =
    requestHeaders.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    requestHeaders.get("x-real-ip")?.trim() ||
    "";
  return isIP(candidate) === 0 ? null : candidate;
}

/**
 * One immutable row per document, at the version the SERVER names. A caller
 * never supplies the version, so a row can only cite documents that exist.
 */
export async function insertLegalAcceptance(
  supabase: SupabaseClient<Database>,
  userId: string,
  ip: string | null,
): Promise<{ message: string } | null> {
  const { error } = await supabase.from("user_consents").upsert(
    LEGAL_PAGE_SLUGS.map((slug) => ({
      user_id: userId,
      page_slug: slug,
      version: LEGAL_PAGE_VERSIONS[slug],
      ip,
    })),
    { onConflict: "user_id,page_slug,version", ignoreDuplicates: true },
  );
  return error;
}

export async function settleLegalAcceptance(
  supabase: SupabaseClient<Database>,
  user: AcceptingUser,
  options: { claimedInBrowser: boolean; ip: string | null },
): Promise<LegalAcceptanceOutcome> {
  // Either signal is the person's own assertion about themselves, which is
  // what consent is. The session is what proves whose assertion it is.
  const ticked =
    options.claimedInBrowser ||
    isCurrentLegalAcceptanceStamp(user.user_metadata?.[LEGAL_ACCEPTANCE_METADATA_KEY]);

  if (ticked) {
    const error = await insertLegalAcceptance(supabase, user.id, options.ip);
    if (error !== null) {
      console.error("[identity] legal acceptance insert failed", error.message);
      return "unknown";
    }
    return "on_record";
  }

  const { data, error } = await supabase
    .from("user_consents")
    .select("page_slug, version")
    .eq("user_id", user.id);

  if (error !== null || data === null) {
    console.error("[identity] legal acceptance read failed", error?.message);
    return "unknown";
  }

  const accepted = LEGAL_PAGE_SLUGS.every((slug) =>
    data.some((row) => row.page_slug === slug && row.version === LEGAL_PAGE_VERSIONS[slug]),
  );
  return accepted ? "on_record" : "needs_asking";
}
