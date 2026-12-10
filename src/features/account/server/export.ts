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
//      push_subscriptions  not exported at all (0092): the row is an endpoint and
//                          two keys, i.e. nothing but a live push credential,
//                          and the device it belongs to is already listed
//                          under user_devices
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
  /**
   * Every time the marketing email preference was turned on or off, with when
   * and from where (`marketing_consent_events`, migration 0091). The CURRENT
   * preference is `consumer.marketing_opt_in`; this is its history.
   */
  marketing_consent_history: ExportRow[];
  devices: ExportRow[];
  receipts: ExportRow[];
  points_ledger: ExportRow[];
  reward_claims: ExportRow[];
  favorites: ExportRow[];
  /**
   * The consumer's own reviews, including ones they deleted and ones Giya hid
   * (`reviews`, migration 0090). The business's report and the admin's removal
   * note are not the consumer's data and are not in the column grant.
   */
  reviews: ExportRow[];
  loyalty_cards: ExportRow[];
  notifications: ExportRow[];
  /** One row per business the consumer has a balance with. */
  business_memberships: ExportRow[];
  /** Sections that hit the page cap and are therefore incomplete. */
  truncated: string[];
}

interface ReadResult {
  data: unknown;
  error: { message: string; code?: string } | null;
}

/** PostgREST / Postgres: the table is not there. */
const TABLE_MISSING_CODES = new Set(["PGRST205", "42P01"]);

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

  // `marketing_consent_events` arrives with migration 0091, which is applied
  // after this code deploys. Until then the table does not exist, and "no such
  // table" is the one read failure that honestly means "nothing is held": an
  // export must not start failing for everybody because of a table that has
  // never had a row. Every other error still throws, like every other section.
  const marketingConsentHistory = await readAll(
    "marketing_consent_events",
    truncated,
    async (from, to) => {
      const result: ReadResult = await supabase
        .from("marketing_consent_events")
        .select("opted_in, source, created_at")
        .eq("user_id", userId)
        .order("created_at", oldestFirst)
        .range(from, to);
      return result.error !== null && TABLE_MISSING_CODES.has(result.error.code ?? "")
        ? { data: [], error: null }
        : result;
    },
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

  // `reviews` arrives with migration 0090, applied after this code deploys.
  // Same rule as `marketing_consent_events` above: a table that does not exist
  // holds nothing, and every other error still throws. `consumer_id` is pinned
  // because an owner's session also matches the staff select policy (rule 2).
  const reviews = await readAll("reviews", truncated, async (from, to) => {
    const result: ReadResult = await supabase
      .from("reviews")
      .select(
        "id, business_id, rating, comment, status, reply_text, replied_at, edited_at, created_at, deleted_at",
      )
      .eq("consumer_id", userId)
      .order("created_at", oldestFirst)
      .range(from, to);
    return result.error !== null && TABLE_MISSING_CODES.has(result.error.code ?? "")
      ? { data: [], error: null }
      : result;
  });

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
    marketing_consent_history: marketingConsentHistory,
    devices,
    receipts,
    points_ledger: pointsLedger,
    reward_claims: rewardClaims,
    favorites,
    reviews,
    loyalty_cards: loyaltyCards,
    notifications,
    business_memberships: businessMemberships,
    truncated,
  };
}
