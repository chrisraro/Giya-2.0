import { beforeEach, describe, expect, it, vi } from "vitest";

// `deletePushSubscriptions` in ./delete-account-deps.ts: a deleted account must
// leave no way to push to a device, and a database without migration 0092 has
// nothing to remove. Its place in the order is delete-account.test.ts.

vi.mock("server-only", () => ({}));

const { buildDeleteAccountDeps } = await import("./delete-account-deps");

const USER_ID = "11111111-1111-4111-8111-111111111111";

const eq = vi.fn();
const del = vi.fn(() => ({ eq }));
const from = vi.fn(() => ({ delete: del }));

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

describe("deletePushSubscriptions", () => {
  it("CRITICAL: hard-deletes every push subscription of this user, and only theirs", async () => {
    eq.mockResolvedValue({ error: null });

    expect(await deps.deletePushSubscriptions(USER_ID)).toEqual({ ok: true });

    expect(from).toHaveBeenCalledWith("push_subscriptions");
    expect(del).toHaveBeenCalledTimes(1);
    expect(eq).toHaveBeenCalledTimes(1);
    expect(eq).toHaveBeenCalledWith("user_id", USER_ID);
  });

  it.each(["PGRST205", "42P01"])(
    "CRITICAL: %s means the table is not there yet (0092), which is not a failure",
    async (code) => {
      eq.mockResolvedValue({ error: { code, message: "no such table" } });

      expect(await deps.deletePushSubscriptions(USER_ID)).toEqual({ ok: true });
    },
  );

  it("reports any other error, so it is logged as a leftover", async () => {
    eq.mockResolvedValue({ error: { code: "57014", message: "timeout" } });

    expect(await deps.deletePushSubscriptions(USER_ID)).toEqual({ ok: false, detail: "timeout" });
  });
});
