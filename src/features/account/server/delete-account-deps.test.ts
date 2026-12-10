import { beforeEach, describe, expect, it, vi } from "vitest";

// The two side effects this package added to ./delete-account-deps.ts. The rest
// of that file is single statements with nothing to decide; these two decide
// something - when a paged storage sweep is finished, and whether an RPC error
// means "not deployed yet" or "failed" - so they are pinned here. The ORDER they
// run in, and what a failure of each costs, is delete-account.test.ts.

vi.mock("server-only", () => ({}));

const { buildDeleteAccountDeps } = await import("./delete-account-deps");

const USER_ID = "11111111-1111-4111-8111-111111111111";

const list = vi.fn();
const remove = vi.fn();
const rpc = vi.fn();
const from = vi.fn(() => ({ list, remove }));

type Args = Parameters<typeof buildDeleteAccountDeps>[0];

const deps = buildDeleteAccountDeps({
  service: { storage: { from }, rpc } as unknown as Args["service"],
  session: {} as Args["session"],
  log: { error: vi.fn(), info: vi.fn() } as unknown as Args["log"],
  requestId: "req-1",
});

const objects = (...names: string[]) => ({ data: names.map((name) => ({ name })), error: null });
const removedOk = (count: number) => ({ data: Array.from({ length: count }, () => ({})), error: null });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("removeReceiptImages", () => {
  it("CRITICAL: removes everything under the user's own prefix in the receipts bucket, and only that", async () => {
    list.mockResolvedValueOnce(objects("a.jpg", "b.jpg")).mockResolvedValueOnce(objects());
    remove.mockResolvedValue(removedOk(2));

    expect(await deps.removeReceiptImages(USER_ID)).toEqual({ ok: true });

    expect(from).toHaveBeenCalledWith("receipts");
    expect(list).toHaveBeenCalledWith(USER_ID, expect.objectContaining({ limit: 1000 }));
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith([`${USER_ID}/a.jpg`, `${USER_ID}/b.jpg`]);
  });

  it("keeps going until the prefix lists empty", async () => {
    list
      .mockResolvedValueOnce(objects("a.jpg"))
      .mockResolvedValueOnce(objects("b.jpg"))
      .mockResolvedValueOnce(objects());
    remove.mockResolvedValue(removedOk(1));

    expect(await deps.removeReceiptImages(USER_ID)).toEqual({ ok: true });
    expect(remove).toHaveBeenCalledTimes(2);
  });

  it("an account with no receipt images is a success that removes nothing", async () => {
    list.mockResolvedValue(objects());

    expect(await deps.removeReceiptImages(USER_ID)).toEqual({ ok: true });
    expect(remove).not.toHaveBeenCalled();
  });

  it("CRITICAL: reports a listing failure instead of calling the prefix empty", async () => {
    list.mockResolvedValue({ data: null, error: { message: "storage 503" } });

    expect(await deps.removeReceiptImages(USER_ID)).toEqual({ ok: false, detail: "storage 503" });
  });

  it("CRITICAL: reports a removal failure", async () => {
    list.mockResolvedValue(objects("a.jpg"));
    remove.mockResolvedValue({ data: null, error: { message: "denied" } });

    expect(await deps.removeReceiptImages(USER_ID)).toEqual({ ok: false, detail: "denied" });
  });

  it("stops, and fails, when storage keeps listing objects it will not remove", async () => {
    list.mockResolvedValue(objects("a.jpg"));
    remove.mockResolvedValue(removedOk(0));

    const result = await deps.removeReceiptImages(USER_ID);

    expect(result.ok).toBe(false);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("is bounded: a prefix that never empties ends in a failure, not a hung request", async () => {
    list.mockResolvedValue(objects("a.jpg"));
    remove.mockResolvedValue(removedOk(1));

    const result = await deps.removeReceiptImages(USER_ID);

    expect(result.ok).toBe(false);
    expect(list.mock.calls.length).toBeLessThanOrEqual(50);
  });
});

describe("anonymizeAuthUser", () => {
  it("calls the 0088 RPC for exactly this user", async () => {
    rpc.mockResolvedValue({ data: {}, error: null });

    expect(await deps.anonymizeAuthUser(USER_ID)).toEqual({ status: "done" });
    expect(rpc).toHaveBeenCalledWith("anonymize_auth_user", { p_user_id: USER_ID });
  });

  it.each(["PGRST202", "42883"])(
    "CRITICAL: %s means the migration is not applied yet, which is not a failure",
    async (code) => {
      rpc.mockResolvedValue({ data: null, error: { code, message: "Could not find the function" } });

      expect(await deps.anonymizeAuthUser(USER_ID)).toEqual({ status: "unavailable" });
    },
  );

  it("any other error is a failure, with the detail for the log", async () => {
    // Including the function's own refusal of an account that is not deleted.
    rpc.mockResolvedValue({ data: null, error: { code: "P0001", message: "ACCOUNT_NOT_DELETED" } });

    expect(await deps.anonymizeAuthUser(USER_ID)).toEqual({
      status: "failed",
      detail: "ACCOUNT_NOT_DELETED",
    });
  });
});
