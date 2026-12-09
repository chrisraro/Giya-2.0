import "server-only";

import type { SupabaseServerClient } from "@/lib/api/handler";

// The consumer's own data, as one JSON document.
//
// RA 10173 section 16 gives a data subject the right to a copy of their data
// "in an electronic or structured format, which is commonly used"; doc 15
// ("Privacy (RA 10173)") lists it as export-my-data. Doc 15 sketches it as an
// export QUEUE; this is the synchronous form, behind a strict rate limit,
// because a consumer's rows are small and a queue would need the `exports`
// bucket and a worker that do not exist yet.
//
// THREE RULES GOVERN EVERY QUERY BELOW.
//
// 1. THE CALLER'S SESSION CLIENT, NEVER THE SERVICE ROLE. The client is handed
//    in by the route, which got it from `defineHandler`. RLS and the column
//    grants are then the fence: a mistake in this file fails with 42501 or
//    returns nothing, instead of leaking a stranger's ledger.
//
// 2. RLS IS NOT OWNERSHIP, SO EVERY QUERY PINS THE OWNER COLUMN ITSELF. Five of
//    these tables carry a second, staff select policy (`receipts`,
//    `reward_claims`, `business_customers`, `loyalty_cards`,
//    `points_transactions`), so a business owner's session reads their whole
//    tenant through the same client. Same trap, same answer, as
//    src/features/receipts/server/repo.ts.
//
// 3. COLUMNS ARE NAMED, AND THE FRAUD RULEBOOK IS NOT AMONG THEM. Doc 37:
//    fraud internals are never shown to the submitter. Withheld on purpose:
//      receipts            reject_note, parse_meta, match/parse_confidence,
//                          sha256, image_hash (0017 does not grant them anyway),
//                          and image_path, a private-bucket key that is useless
//                          without a signed URL
//      consumers           scan_blocked_until, last_scan_at
//      profiles            is_suspended, suspended_reason
//      business_customers  segment ('blacklisted' is a fraud verdict), notes
//                          (0002: "never shown to consumer")
//      points_transactions rule_snapshot, and actor_id - the staff member behind
//                          a manual adjustment is somebody else's personal data
//      user_devices        fcm_token, a live push credential
//    export.test.ts pins this list.

/** PostgREST's default row cap; one page of every section read. */
export const ACCOUNT_EXPORT_PAGE_SIZE = 1000;

/**
 * Pages read per section before giving up. 10,000 rows of one consumer's
 * history is far past anything real; the cap exists so a runaway loop cannot
 * hold a request open, and a section that hits it is NAMED in `truncated`
 * rather than passed off as complete.
 */
const MAX_PAGES_PER_SECTION = 10;

type ExportRow = Record<string, unknown>;

export interface AccountExport {
  /** When this copy was taken, ISO 8601. */
  exported_at: string;
  account: { id: string; email: string | null };
  profile: ExportRow | null;
  consumer: ExportRow | null;
  /** Terms / privacy acceptances (`user_consents`). */
  legal_acceptances: ExportRow[];
  devices: ExportRow[];
  receipts: ExportRow[];
  points_ledger: ExportRow[];
  reward_claims: ExportRow[];
  favorites: ExportRow[];
  loyalty_cards: ExportRow[];
  notifications: ExportRow[];
  /** One row per business the consumer has a balance with. */
  business_memberships: ExportRow[];
  /** Sections that hit the page cap and are therefore incomplete. */
  truncated: string[];
}

interface ReadResult {
  data: unknown;
  error: { message: string } | null;
}

/**
 * A failed read THROWS. The alternative - an empty section - would tell
 * somebody "this is everything we hold on you" when it is not, which is the
 * one thing an access request must never do. The route turns the throw into a
 * 500 that carries no partial body.
 */
function unwrap(section: string, result: ReadResult): unknown {
  if (result.error !== null) {
    throw new Error(`account export: ${section} read failed: ${result.error.message}`);
  }
  return result.data;
}

async function readOne(section: string, query: PromiseLike<ReadResult>): Promise<ExportRow | null> {
  return (unwrap(section, await query) as ExportRow | null) ?? null;
}

async function readAll(
  section: string,
  truncated: string[],
  page: (from: number, to: number) => PromiseLike<ReadResult>,
): Promise<ExportRow[]> {
  const rows: ExportRow[] = [];

  for (let index = 0; index < MAX_PAGES_PER_SECTION; index += 1) {
    const from = index * ACCOUNT_EXPORT_PAGE_SIZE;
    const batch =
      (unwrap(section, await page(from, from + ACCOUNT_EXPORT_PAGE_SIZE - 1)) as ExportRow[] | null) ?? [];
    rows.push(...batch);
    if (batch.length < ACCOUNT_EXPORT_PAGE_SIZE) return rows;
  }

  truncated.push(section);
  return rows;
}

export async function buildAccountExport(
  supabase: SupabaseServerClient,
  user: { id: string; email: string | null },
): Promise<AccountExport> {
  const userId = user.id;
  const truncated: string[] = [];
  const oldestFirst = { ascending: true } as const;

  // Sequential, not Promise.all: this endpoint is limited to three calls an
  // hour, so latency is not the constraint, and eleven concurrent PostgREST
  // requests per export is a burst the connection pool has no reason to absorb.
  const profile = await readOne(
    "profiles",
    supabase
      .from("profiles")
      .select("id, display_name, avatar_url, phone, locale, birth_date, onboarded_at, created_at, updated_at")
      .eq("id", userId)
      .maybeSingle(),
  );

  const consumer = await readOne(
    "consumers",
    supabase
      .from("consumers")
      .select(
        "referral_code, city_id, marketing_opt_in, push_enabled, email_enabled, gps_fraud_opt_in, lifetime_points_earned, created_at",
      )
      .eq("id", userId)
      .maybeSingle(),
  );

  const legalAcceptances = await readAll("user_consents", truncated, (from, to) =>
    supabase
      .from("user_consents")
      .select("page_slug, version, consented_at")
      .eq("user_id", userId)
      .order("consented_at", oldestFirst)
      .range(from, to),
  );

  const devices = await readAll("user_devices", truncated, (from, to) =>
    supabase
      .from("user_devices")
      .select("id, platform, user_agent, last_seen_at, created_at")
      .eq("user_id", userId)
      .order("created_at", oldestFirst)
      .range(from, to),
  );

  const receipts = await readAll("receipts", truncated, (from, to) =>
    supabase
      .from("receipts")
      .select(
        "id, business_id, status, reject_reason, merchant_name, receipt_number, receipt_date, total_centavos, source, created_at, processed_at, escalated_at",
      )
      .eq("user_id", userId)
      .order("created_at", oldestFirst)
      .range(from, to),
  );

  const pointsLedger = await readAll("points_transactions", truncated, (from, to) =>
    supabase
      .from("points_transactions")
      .select(
        "id, business_id, type, points, balance_after, receipt_id, claim_id, campaign_id, expires_at, created_at",
      )
      .eq("consumer_id", userId)
      .order("created_at", oldestFirst)
      .range(from, to),
  );

  const rewardClaims = await readAll("reward_claims", truncated, (from, to) =>
    supabase
      .from("reward_claims")
      .select("id, business_id, reward_id, status, points_spent, claimed_at, expires_at, redeemed_at")
      .eq("consumer_id", userId)
      .order("created_at", oldestFirst)
      .range(from, to),
  );

  const favorites = await readAll("favorites", truncated, (from, to) =>
    supabase
      .from("favorites")
      .select("business_id, created_at")
      .eq("user_id", userId)
      .order("created_at", oldestFirst)
      .range(from, to),
  );

  const loyaltyCards = await readAll("loyalty_cards", truncated, (from, to) =>
    supabase
      .from("loyalty_cards")
      .select("id, business_id, program_id, progress, completed_count, last_stamp_at, created_at")
      .eq("consumer_id", userId)
      .order("created_at", oldestFirst)
      .range(from, to),
  );

  const notifications = await readAll("notifications", truncated, (from, to) =>
    supabase
      .from("notifications")
      .select("id, business_id, kind, title, body, read_at, created_at")
      .eq("user_id", userId)
      .order("created_at", oldestFirst)
      .range(from, to),
  );

  const businessMemberships = await readAll("business_customers", truncated, (from, to) =>
    supabase
      .from("business_customers")
      .select(
        "business_id, points_balance, lifetime_points, visit_count, first_visit_at, last_visit_at, created_at",
      )
      .eq("consumer_id", userId)
      .order("created_at", oldestFirst)
      .range(from, to),
  );

  return {
    exported_at: new Date().toISOString(),
    account: { id: userId, email: user.email },
    profile,
    consumer,
    legal_acceptances: legalAcceptances,
    devices,
    receipts,
    points_ledger: pointsLedger,
    reward_claims: rewardClaims,
    favorites,
    loyalty_cards: loyaltyCards,
    notifications,
    business_memberships: businessMemberships,
    truncated,
  };
}
