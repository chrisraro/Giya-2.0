import { beforeEach, describe, expect, it, vi } from "vitest";

// recordLegalAcceptance - writes the `user_consents` rows (0002, amendment
// A21.2) that say WHO accepted WHICH version of the terms and the privacy
// policy, and when. Until this action the table had an owner-insert policy and
// no writer: sign-up said "by continuing you agree" and recorded nothing.

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  from: vi.fn(),
  upsert: vi.fn(),
  headerGet: vi.fn(),
}));

// The row-writing half lives in ./server/legal-acceptance, a server-only module.
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: { getUser: mocks.getUser },
    from: mocks.from,
  })),
}));
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => ({ get: mocks.headerGet })),
}));
// Seams the rest of actions.ts imports; none is exercised here.
vi.mock("@/features/businesses/settings/server/repo", () => ({
  updateBusinessOpeningHours: vi.fn(),
}));
vi.mock("./server/devices", () => ({ registerDevice: vi.fn(), deleteDevice: vi.fn() }));
vi.mock("./server/avatar-image", () => ({
  canonicalizeAvatarImage: vi.fn(),
  sniffImageFormat: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const { LEGAL_ACCEPTANCE_METADATA_KEY, LEGAL_PAGE_VERSIONS } = await import("./consents");
const actions = await import("./actions");
const { recordLegalAcceptance } = actions;

const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

const USER_ID = "user-1";

function signedIn(userMetadata: Record<string, unknown> = {}): void {
  mocks.getUser.mockResolvedValue({ data: { user: { id: USER_ID, user_metadata: userMetadata } } });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.from.mockReturnValue({ upsert: mocks.upsert });
  mocks.upsert.mockResolvedValue({ error: null });
  mocks.headerGet.mockReturnValue(null);
  signedIn();
});

describe("recordLegalAcceptance", () => {
  it("CRITICAL: writes one row per document, at the current version, for the caller", async () => {
    const result = await recordLegalAcceptance({ confirmedInBrowser: true });

    expect(result).toEqual({ ok: true });
    expect(mocks.from).toHaveBeenCalledWith("user_consents");
    expect(mocks.upsert.mock.calls[0]?.[0]).toEqual([
      { user_id: USER_ID, page_slug: "terms", version: LEGAL_PAGE_VERSIONS.terms, ip: null },
      { user_id: USER_ID, page_slug: "privacy", version: LEGAL_PAGE_VERSIONS.privacy, ip: null },
    ]);
  });

  it("CRITICAL: never overwrites an earlier acceptance - the record is immutable", async () => {
    // 0002 gives user_consents no update policy. A plain upsert would be an
    // UPDATE on conflict and fail; `ignoreDuplicates` is INSERT ... ON CONFLICT
    // DO NOTHING, which keeps the original consented_at.
    await recordLegalAcceptance({ confirmedInBrowser: true });

    expect(mocks.upsert.mock.calls[0]?.[1]).toEqual({
      onConflict: "user_id,page_slug,version",
      ignoreDuplicates: true,
    });
  });

  it("records the caller's address when the proxy supplies a real one", async () => {
    mocks.headerGet.mockImplementation((name: string) =>
      name === "x-forwarded-for" ? "203.0.113.7, 10.0.0.1" : null,
    );

    await recordLegalAcceptance({ confirmedInBrowser: true });

    expect(mocks.upsert.mock.calls[0]?.[0][0]).toMatchObject({ ip: "203.0.113.7" });
  });

  it("drops a header value that is not an address rather than failing the insert on it", async () => {
    // `ip` is an `inet` column: a junk value is a 22P02, and that would cost
    // the whole consent record.
    mocks.headerGet.mockReturnValue("not-an-ip");

    await recordLegalAcceptance({ confirmedInBrowser: true });

    expect(mocks.upsert.mock.calls[0]?.[0][0]).toMatchObject({ ip: null });
  });

  it("accepts the acceptance stamped on the account at sign-up, for a link opened in another browser", async () => {
    signedIn({ [LEGAL_ACCEPTANCE_METADATA_KEY]: { terms: 1, privacy: 1, accepted_at: "2026-12-10T00:00:00.000Z" } });

    const result = await recordLegalAcceptance({ confirmedInBrowser: false });

    expect(result).toEqual({ ok: true });
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
  });

  it("CRITICAL: records nothing when there is no evidence the box was ticked", async () => {
    // An account that arrived through /login's Google button never saw the
    // checkbox. Writing a row for it would manufacture a consent.
    const result = await recordLegalAcceptance({ confirmedInBrowser: false });

    expect(result).toEqual({ ok: true });
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("refuses with no session and writes nothing", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });

    const result = await recordLegalAcceptance({ confirmedInBrowser: true });

    expect(result.ok).toBe(false);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("reports a failed write with a sentence, and logs the detail", async () => {
    mocks.upsert.mockResolvedValue({ error: { message: 'violates row-level security policy' } });

    const result = await recordLegalAcceptance({ confirmedInBrowser: true });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).not.toMatch(/row-level/);
    expect(consoleError).toHaveBeenCalled();
  });
});

// The action the password sign-in pages and /onboarding call. The decision is
// pinned in server/legal-acceptance.test.ts; what this owns is that the action
// passes NO claim of its own, and how it answers when it cannot know.
describe("resolveLegalAcceptance", () => {
  const { resolveLegalAcceptance } = actions;
  const selectEq = vi.fn();

  beforeEach(() => {
    mocks.from.mockReturnValue({ upsert: mocks.upsert, select: () => ({ eq: selectEq }) });
    selectEq.mockResolvedValue({ data: [], error: null });
  });

  it("CRITICAL: asks, and writes nothing, for an account with no record and no stamp", async () => {
    expect(await resolveLegalAcceptance()).toEqual({ needsAcceptance: true });
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("records the stamp email sign-up left on the account and asks nobody", async () => {
    signedIn({ [LEGAL_ACCEPTANCE_METADATA_KEY]: { ...LEGAL_PAGE_VERSIONS, accepted_at: "x" } });

    expect(await resolveLegalAcceptance()).toEqual({ needsAcceptance: false });
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
  });

  it("does not ask when the read failed - unknown is not 'never agreed'", async () => {
    selectEq.mockResolvedValue({ data: null, error: { message: "timeout" } });

    expect(await resolveLegalAcceptance()).toEqual({ needsAcceptance: false });
  });

  it("does not ask a visitor with no session", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });

    expect(await resolveLegalAcceptance()).toEqual({ needsAcceptance: false });
  });
});
