import { beforeEach, describe, expect, it, vi } from "vitest";

// settleLegalAcceptance - the decision made at the first authenticated moment:
// record the acceptance, find it already on record, or say the person has to be
// asked. The property that matters most is the one in the middle of the file:
// it never writes a row without evidence that the box was ticked.

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: vi.fn(async () => ({ get: () => null })) }));

const { LEGAL_ACCEPTANCE_METADATA_KEY, LEGAL_PAGE_VERSIONS } = await import("../consents");
const { settleLegalAcceptance } = await import("./legal-acceptance");

type Client = Parameters<typeof settleLegalAcceptance>[0];

const USER_ID = "user-1";
const CURRENT_ROWS = [
  { page_slug: "terms", version: LEGAL_PAGE_VERSIONS.terms },
  { page_slug: "privacy", version: LEGAL_PAGE_VERSIONS.privacy },
];

const upsert = vi.fn();
const selectEq = vi.fn();

const client = {
  from: () => ({ upsert, select: () => ({ eq: selectEq }) }),
} as unknown as Client;

const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

beforeEach(() => {
  vi.clearAllMocks();
  upsert.mockResolvedValue({ error: null });
  selectEq.mockResolvedValue({ data: [], error: null });
});

const settle = (
  metadata: Record<string, unknown> = {},
  claimedInBrowser = false,
  ip: string | null = null,
) => settleLegalAcceptance(client, { id: USER_ID, user_metadata: metadata }, { claimedInBrowser, ip });

describe("with evidence the box was ticked", () => {
  it("CRITICAL: records a tick carried back from the sign-up page, idempotently", async () => {
    expect(await settle({}, true, "203.0.113.7")).toBe("on_record");

    expect(upsert).toHaveBeenCalledWith(
      [
        { user_id: USER_ID, page_slug: "terms", version: LEGAL_PAGE_VERSIONS.terms, ip: "203.0.113.7" },
        { user_id: USER_ID, page_slug: "privacy", version: LEGAL_PAGE_VERSIONS.privacy, ip: "203.0.113.7" },
      ],
      // ON CONFLICT DO NOTHING: a second arrival is harmless and the first
      // consented_at stays the one on record.
      { onConflict: "user_id,page_slug,version", ignoreDuplicates: true },
    );
  });

  it("records the stamp email sign-up left on the account", async () => {
    const stamp = { ...LEGAL_PAGE_VERSIONS, accepted_at: "2026-12-10T00:00:00.000Z" };

    expect(await settle({ [LEGAL_ACCEPTANCE_METADATA_KEY]: stamp })).toBe("on_record");
    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it("a failed write is unknown, not a reason to ask and not a silent success", async () => {
    upsert.mockResolvedValue({ error: { message: "timeout" } });

    expect(await settle({}, true)).toBe("unknown");
    expect(consoleError).toHaveBeenCalled();
  });
});

describe("with no evidence", () => {
  it("CRITICAL: writes nothing and says the person must be asked", async () => {
    // First-time Google sign-in from /login, or an account older than the
    // checkbox. A row here would be a manufactured consent.
    expect(await settle()).toBe("needs_asking");
    expect(upsert).not.toHaveBeenCalled();
  });

  it("finds an acceptance that is already on record and asks nobody twice", async () => {
    selectEq.mockResolvedValue({ data: CURRENT_ROWS, error: null });

    expect(await settle()).toBe("on_record");
    expect(selectEq).toHaveBeenCalledWith("user_id", USER_ID);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("asks again when only an OLDER version of a document was accepted", async () => {
    selectEq.mockResolvedValue({
      data: [CURRENT_ROWS[0], { page_slug: "privacy", version: LEGAL_PAGE_VERSIONS.privacy - 1 }],
      error: null,
    });

    expect(await settle()).toBe("needs_asking");
  });

  it("does not honour a stamp for an older version of the documents", async () => {
    const stale = { terms: LEGAL_PAGE_VERSIONS.terms - 1, privacy: LEGAL_PAGE_VERSIONS.privacy };

    expect(await settle({ [LEGAL_ACCEPTANCE_METADATA_KEY]: stale })).toBe("needs_asking");
    expect(upsert).not.toHaveBeenCalled();
  });

  it("CRITICAL: a failed read is unknown - it neither asks nor records", async () => {
    selectEq.mockResolvedValue({ data: null, error: { message: "timeout" } });

    expect(await settle()).toBe("unknown");
    expect(upsert).not.toHaveBeenCalled();
  });
});
