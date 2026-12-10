// @vitest-environment node
//
// The points adjustment server action: the session fence, the input shape, and
// the one thing a client may NOT supply (the actor). The money rules live in
// `points-adjust.ts` and the RPC; nothing here re-implements them.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  resolveAdminContext: vi.fn(),
  adjustPoints: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("./access", () => ({ resolveAdminContext: mocks.resolveAdminContext }));
vi.mock("./points-adjust", () => ({
  adjustPoints: mocks.adjustPoints,
  POINTS_ADJUST_MAX: 100_000,
}));

const { adjustPointsAction } = await import("./points-adjust-actions");

const CONSUMER = "11111111-1111-4111-8111-111111111111";
const BUSINESS = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const KEY = "99999999-9999-4999-8999-999999999999";
const REASON = "Receipt 1042 was approved but never awarded";

const VALID = { consumerId: CONSUMER, businessId: BUSINESS, delta: 150, reason: REASON, idempotencyKey: KEY };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveAdminContext.mockResolvedValue({ userId: "admin-1", displayName: "Ops", role: "admin" });
  mocks.adjustPoints.mockResolvedValue({
    ok: true,
    detail: { transactionId: "t-1", delta: 150, balanceBefore: 200, balanceAfter: 350, replayed: false },
  });
});

describe("adjustPointsAction", () => {
  it("refuses a caller with no admin session without touching the service", async () => {
    mocks.resolveAdminContext.mockResolvedValue(null);

    expect(await adjustPointsAction(VALID)).toMatchObject({ ok: false, code: "NOT_ALLOWED" });
    expect(mocks.adjustPoints).not.toHaveBeenCalled();
  });

  it.each([
    ["a missing idempotency key", { ...VALID, idempotencyKey: undefined }],
    ["a key that is not a uuid", { ...VALID, idempotencyKey: "again" }],
    ["a zero amount", { ...VALID, delta: 0 }],
    ["a fractional amount", { ...VALID, delta: 1.5 }],
    ["an amount sent as text", { ...VALID, delta: "150" }],
    ["an amount over the bound", { ...VALID, delta: 100_001 }],
    ["a business that is not a uuid", { ...VALID, businessId: "cafe" }],
    ["an empty reason", { ...VALID, reason: "" }],
  ])("rejects %s before calling the service", async (_label, input) => {
    expect(await adjustPointsAction(input)).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    expect(mocks.adjustPoints).not.toHaveBeenCalled();
  });

  it("takes the actor from the session and uses the client's key as the request id", async () => {
    const result = await adjustPointsAction({ ...VALID, actorId: "someone-else" });

    expect(mocks.adjustPoints).toHaveBeenCalledWith({
      consumerId: CONSUMER,
      businessId: BUSINESS,
      delta: 150,
      reason: REASON,
      actorId: "admin-1",
      requestId: KEY,
    });
    expect(result).toEqual({ ok: true, message: "Added 150 points. The balance is now 350." });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/admin/consumers");
  });

  it("words a debit as a removal", async () => {
    mocks.adjustPoints.mockResolvedValue({
      ok: true,
      detail: { transactionId: "t-2", delta: -1, balanceBefore: 1, balanceAfter: 0, replayed: false },
    });

    expect(await adjustPointsAction({ ...VALID, delta: -1 })).toEqual({
      ok: true,
      message: "Removed 1 point. The balance is now 0.",
    });
  });

  it("says a repeat was already applied rather than announcing a second adjustment", async () => {
    mocks.adjustPoints.mockResolvedValue({
      ok: true,
      detail: { transactionId: "t-1", delta: 150, balanceBefore: 200, balanceAfter: 350, replayed: true },
    });

    const result = await adjustPointsAction(VALID);

    expect(result).toMatchObject({ ok: true });
    expect(result.message).toMatch(/already applied/i);
  });

  it("passes the service's refusal through, including not available yet", async () => {
    mocks.adjustPoints.mockResolvedValue({
      ok: false,
      code: "NOT_AVAILABLE",
      message: "Points adjustment is not available yet.",
    });

    expect(await adjustPointsAction(VALID)).toEqual({
      ok: false,
      code: "NOT_AVAILABLE",
      message: "Points adjustment is not available yet.",
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
