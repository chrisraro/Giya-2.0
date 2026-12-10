import { beforeEach, describe, expect, it, vi } from "vitest";

// `removeReviews` in ./delete-account-deps.ts: what it writes, and that a
// database without migration 0090 is "nothing to take down", not a failure.
// Its place in the order is delete-account.test.ts.

vi.mock("server-only", () => ({}));

const { buildDeleteAccountDeps } = await import("./delete-account-deps");

const USER_ID = "11111111-1111-4111-8111-111111111111";

const eq = vi.fn();
const update = vi.fn(() => ({ eq }));
const from = vi.fn(() => ({ update }));

type Args = Parameters<typeof buildDeleteAccountDeps>[0];

const deps = buildDeleteAccountDeps({
  service: { from } as unknown as Args["service"],
  session: {} as Args["session"],
  log: { error: vi.fn(), info: vi.fn() } as unknown as Args["log"],
  requestId: "req-1",
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("removeReviews", () => {
  it("CRITICAL: soft-deletes and blanks the comment on this user's reviews, and only theirs", async () => {
    eq.mockResolvedValue({ error: null });

    expect(await deps.removeReviews(USER_ID)).toEqual({ ok: true });

    expect(from).toHaveBeenCalledWith("reviews");
    expect(update).toHaveBeenCalledWith({
      comment: null,
      deleted_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      updated_by: USER_ID,
    });
    expect(eq).toHaveBeenCalledTimes(1);
    expect(eq).toHaveBeenCalledWith("consumer_id", USER_ID);
  });

  it.each(["PGRST205", "42P01"])(
    "CRITICAL: %s means the reviews table is not there yet, which is not a failure",
    async (code) => {
      eq.mockResolvedValue({ error: { code, message: "no such table" } });

      expect(await deps.removeReviews(USER_ID)).toEqual({ ok: true });
    },
  );

  it("reports any other error", async () => {
    eq.mockResolvedValue({ error: { code: "57014", message: "timeout" } });

    expect(await deps.removeReviews(USER_ID)).toEqual({ ok: false, detail: "timeout" });
  });
});
