// @vitest-environment node
//
// The review moderation action: the session fence, the input shape, and the
// one thing a client may NOT supply (the actor).

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  resolveAdminContext: vi.fn(),
  moderateReview: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("./access", () => ({ resolveAdminContext: mocks.resolveAdminContext }));
vi.mock("./reviews", () => ({
  moderateReview: mocks.moderateReview,
  REVIEW_MODERATION_ACTIONS: ["hide", "restore", "dismiss_report"],
}));

const { moderateReviewAction } = await import("./reviews-actions");

const REVIEW = "11111111-1111-4111-8111-111111111111";
const VALID = { reviewId: REVIEW, action: "hide", reason: "Abusive language toward staff" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveAdminContext.mockResolvedValue({ userId: "admin-1", displayName: "Ops", role: "admin" });
  mocks.moderateReview.mockResolvedValue({ ok: true });
});

describe("moderateReviewAction", () => {
  it("refuses a caller who is not a platform admin before reading the input", async () => {
    mocks.resolveAdminContext.mockResolvedValue(null);

    expect(await moderateReviewAction(VALID)).toMatchObject({ ok: false, code: "NOT_ALLOWED" });
    expect(mocks.moderateReview).not.toHaveBeenCalled();
  });

  it("takes the actor from the session, never from the payload", async () => {
    await moderateReviewAction({ ...VALID, actorId: "someone-else" });

    expect(mocks.moderateReview).toHaveBeenCalledWith(
      expect.objectContaining({ reviewId: REVIEW, action: "hide", actorId: "admin-1" }),
    );
  });

  it.each([
    ["an unknown action", { ...VALID, action: "delete" }],
    ["a review id that is not a uuid", { ...VALID, reviewId: "1" }],
    ["no reason", { ...VALID, reason: "" }],
  ])("refuses %s", async (_label, payload) => {
    expect(await moderateReviewAction(payload)).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    expect(mocks.moderateReview).not.toHaveBeenCalled();
  });

  it("says what happened and refreshes the list and the shop page", async () => {
    const result = await moderateReviewAction(VALID);

    expect(result).toMatchObject({ ok: true });
    expect(result.message).toMatch(/hidden/);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/admin/reviews");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/b/[slug]", "page");
  });

  it("passes a refusal through and refreshes nothing", async () => {
    mocks.moderateReview.mockResolvedValue({ ok: false, code: "FORBIDDEN", message: "Support accounts are read-only." });

    expect(await moderateReviewAction(VALID)).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
