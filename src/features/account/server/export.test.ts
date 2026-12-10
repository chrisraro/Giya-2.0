import { beforeEach, describe, expect, it, vi } from "vitest";

// buildAccountExport - "a copy of your data in a portable format" (RA 10173
// section 16, doc 15 "Consumer rights: export-my-data").
//
// Two properties are pinned, and they are the two ways an export goes wrong:
//
//   1. It hands over SOMEBODY ELSE'S rows. RLS is not ownership on several of
//      these tables - `receipts`, `reward_claims`, `business_customers`,
//      `loyalty_cards` and `points_transactions` all carry a second, staff
//      select policy, so a business owner's session reads their whole tenant.
//      Every query must therefore pin the owner column itself.
//   2. It hands over the fraud rulebook. Doc 37: fraud internals are never
//      shown to the submitter.

vi.mock("server-only", () => ({}));
// Imported for its column allowlist only; the module also pulls in the cookie
// client, which has no place in a unit test.
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

const { ACCOUNT_EXPORT_PAGE_SIZE, buildAccountExport } = await import("./export");
const { RECEIPT_CLIENT_COLUMNS } = await import("@/features/receipts/server/repo");

const USER_ID = "11111111-1111-4111-8111-111111111111";

interface RecordedQuery {
  table: string;
  columns: string;
  filters: Array<[string, unknown]>;
  range: [number, number] | null;
}

type Responder = (query: RecordedQuery) => {
  data: unknown;
  error: { message: string; code?: string } | null;
};

let queries: RecordedQuery[];
let respond: Responder;

/** A PostgREST builder double: chainable, awaitable, and it remembers. */
function fakeSupabase() {
  return {
    from(table: string) {
      const query: RecordedQuery = { table, columns: "", filters: [], range: null };
      queries.push(query);
      const builder = {
        select(columns: string) {
          query.columns = columns;
          return builder;
        },
        eq(column: string, value: unknown) {
          query.filters.push([column, value]);
          return builder;
        },
        order() {
          return builder;
        },
        range(from: number, to: number) {
          query.range = [from, to];
          return builder;
        },
        maybeSingle() {
          return Promise.resolve(respond(query));
        },
        then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
          return Promise.resolve(respond(query)).then(resolve, reject);
        },
      };
      return builder;
    },
  };
}

const run = () =>
  buildAccountExport(fakeSupabase() as never, { id: USER_ID, email: "ana@example.com" });

const columnsOf = (table: string): string[] => {
  const query = queries.find((entry) => entry.table === table);
  if (!query) throw new Error(`the export never read ${table}`);
  return query.columns.split(",").map((column) => column.trim());
};

beforeEach(() => {
  queries = [];
  respond = (query) =>
    query.table === "profiles" || query.table === "consumers"
      ? { data: { id: USER_ID }, error: null }
      : { data: [], error: null };
});

describe("ownership", () => {
  it("CRITICAL: every table is filtered to the caller on its own owner column", async () => {
    await run();

    const owner: Record<string, string> = {
      profiles: "id",
      consumers: "id",
      user_consents: "user_id",
      marketing_consent_events: "user_id",
      user_devices: "user_id",
      receipts: "user_id",
      points_transactions: "consumer_id",
      reward_claims: "consumer_id",
      favorites: "user_id",
      reviews: "consumer_id",
      loyalty_cards: "consumer_id",
      notifications: "user_id",
      business_customers: "consumer_id",
    };

    expect(new Set(queries.map((query) => query.table))).toEqual(new Set(Object.keys(owner)));
    for (const query of queries) {
      expect(query.filters, query.table).toContainEqual([owner[query.table], USER_ID]);
    }
  });

  it("never selects *", async () => {
    await run();

    for (const query of queries) {
      expect(query.columns, query.table).not.toContain("*");
      expect(query.columns.trim().length, query.table).toBeGreaterThan(0);
    }
  });
});

describe("the marketing email preference (migration 0091)", () => {
  it("includes the current preference and its timestamped history", async () => {
    respond = (query) => {
      if (query.table === "consumers") return { data: { marketing_opt_in: true }, error: null };
      if (query.table === "profiles") return { data: { id: USER_ID }, error: null };
      if (query.table === "marketing_consent_events") {
        return {
          data: [{ opted_in: true, source: "settings", created_at: "2026-12-10T01:00:00Z" }],
          error: null,
        };
      }
      return { data: [], error: null };
    };

    const result = await run();

    expect(columnsOf("consumers")).toContain("marketing_opt_in");
    expect(result.consumer).toEqual({ marketing_opt_in: true });
    expect(result.marketing_consent_history).toEqual([
      { opted_in: true, source: "settings", created_at: "2026-12-10T01:00:00Z" },
    ]);
  });

  it("CRITICAL: still exports when the history table does not exist yet", async () => {
    // The code deploys before the migration. A missing table means nothing is
    // held, and must not fail everybody's access request.
    respond = (query) => {
      if (query.table === "marketing_consent_events") {
        return { data: null, error: { code: "PGRST205", message: "Could not find the table" } };
      }
      return query.table === "profiles" || query.table === "consumers"
        ? { data: { id: USER_ID }, error: null }
        : { data: [], error: null };
    };

    const result = await run();

    expect(result.marketing_consent_history).toEqual([]);
    expect(result.truncated).toEqual([]);
  });

  it("CRITICAL: any other failure reading the history still fails the export", async () => {
    respond = (query) => {
      if (query.table === "marketing_consent_events") {
        return { data: null, error: { code: "57014", message: "timeout" } };
      }
      return query.table === "profiles" || query.table === "consumers"
        ? { data: { id: USER_ID }, error: null }
        : { data: [], error: null };
    };

    await expect(run()).rejects.toThrow(/marketing_consent_events read failed/);
  });
});

describe("the consumer's own reviews (migration 0090)", () => {
  it("includes them, deleted and hidden ones too, without the moderation notes", async () => {
    respond = (query) => {
      if (query.table === "reviews") {
        return { data: [{ id: "r-1", rating: 4, status: "removed", deleted_at: null }], error: null };
      }
      return query.table === "profiles" || query.table === "consumers"
        ? { data: { id: USER_ID }, error: null }
        : { data: [], error: null };
    };

    const result = await run();

    expect(result.reviews).toEqual([{ id: "r-1", rating: 4, status: "removed", deleted_at: null }]);
    const columns = columnsOf("reviews");
    expect(columns).toEqual(expect.arrayContaining(["rating", "comment", "status", "deleted_at"]));
    // Somebody else's words about the consumer, outside 0090's column grant.
    for (const withheld of ["flagged_reason", "flagged_by", "removed_reason", "removed_by", "replied_by"]) {
      expect(columns, withheld).not.toContain(withheld);
    }
  });

  it.each(["PGRST205", "42P01"])(
    "CRITICAL: still exports when the reviews table does not exist yet (%s)",
    async (code) => {
      respond = (query) => {
        if (query.table === "reviews") return { data: null, error: { code, message: "no such table" } };
        return query.table === "profiles" || query.table === "consumers"
          ? { data: { id: USER_ID }, error: null }
          : { data: [], error: null };
      };

      const result = await run();

      expect(result.reviews).toEqual([]);
      expect(result.truncated).toEqual([]);
    },
  );

  it("CRITICAL: any other failure reading reviews still fails the export", async () => {
    respond = (query) => {
      if (query.table === "reviews") return { data: null, error: { code: "57014", message: "timeout" } };
      return query.table === "profiles" || query.table === "consumers"
        ? { data: { id: USER_ID }, error: null }
        : { data: [], error: null };
    };

    await expect(run()).rejects.toThrow(/reviews read failed/);
  });
});

describe("what is withheld (doc 37)", () => {
  it("CRITICAL: receipts stay inside the column grant 0017 gave consumers", async () => {
    await run();

    const allowed = new Set<string>(RECEIPT_CLIENT_COLUMNS);
    for (const column of columnsOf("receipts")) {
      expect(allowed.has(column), column).toBe(true);
    }
  });

  it("CRITICAL: no fraud internals from any table", async () => {
    await run();

    const everything = queries.flatMap((query) => query.columns.split(",").map((c) => c.trim()));
    for (const withheld of [
      "reject_note",
      "parse_meta",
      "match_confidence",
      "parse_confidence",
      "sha256",
      "image_hash",
      "scan_blocked_until",
      "last_scan_at",
      "suspended_reason",
      "segment",
      "notes",
      "rule_snapshot",
    ]) {
      expect(everything, withheld).not.toContain(withheld);
    }
  });

  it("does not export other people or live credentials", async () => {
    await run();

    // actor_id is the staff member who made a manual adjustment; fcm_token is a
    // push credential for a device.
    expect(columnsOf("points_transactions")).not.toContain("actor_id");
    expect(columnsOf("user_devices")).not.toContain("fcm_token");
    expect(columnsOf("receipts")).not.toContain("image_path");
  });
});

describe("shape", () => {
  it("returns the session email and one array per section", async () => {
    respond = (query) => {
      if (query.table === "profiles") return { data: { id: USER_ID, display_name: "Ana" }, error: null };
      if (query.table === "consumers") return { data: { referral_code: "ABCD2345" }, error: null };
      if (query.table === "favorites") return { data: [{ business_id: "b-1" }], error: null };
      return { data: [], error: null };
    };

    const result = await run();

    expect(result.account).toEqual({ id: USER_ID, email: "ana@example.com" });
    expect(result.profile).toEqual({ id: USER_ID, display_name: "Ana" });
    expect(result.consumer).toEqual({ referral_code: "ABCD2345" });
    expect(result.favorites).toEqual([{ business_id: "b-1" }]);
    expect(result.points_ledger).toEqual([]);
    expect(result.truncated).toEqual([]);
  });

  it("keeps reading past the first page, so a long ledger is not silently cut at 1000", async () => {
    const full = Array.from({ length: ACCOUNT_EXPORT_PAGE_SIZE }, (_, index) => ({ id: `t-${index}` }));
    respond = (query) => {
      if (query.table === "profiles" || query.table === "consumers") return { data: {}, error: null };
      if (query.table !== "points_transactions") return { data: [], error: null };
      return { data: query.range?.[0] === 0 ? full : [{ id: "last" }], error: null };
    };

    const result = await run();

    expect(result.points_ledger).toHaveLength(ACCOUNT_EXPORT_PAGE_SIZE + 1);
    expect(result.truncated).toEqual([]);
  });

  it("CRITICAL: a failed read throws rather than exporting a section as empty", async () => {
    // An export with a quietly missing section tells somebody "this is all we
    // hold on you" when it is not.
    respond = (query) =>
      query.table === "reward_claims"
        ? { data: null, error: { message: "permission denied" } }
        : query.table === "profiles" || query.table === "consumers"
          ? { data: {}, error: null }
          : { data: [], error: null };

    await expect(run()).rejects.toThrow(/reward_claims/);
  });
});
