// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const service = vi.hoisted(() => ({
  submitReview: vi.fn(),
  deleteMyReview: vi.fn(),
  replyToReview: vi.fn(),
  reportReview: vi.fn(),
}));
const staff = vi.hoisted(() => ({ resolveStaffAccess: vi.fn() }));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => cache);
vi.mock("./server/service", () => service);
vi.mock("@/features/businesses/server/resolve-owner-business", () => ({
  resolveStaffAccess: staff.resolveStaffAccess,
  BUSINESS_SUSPENDED_MESSAGE: "This business is suspended. Contact Giya support to restore access.",
}));

import {
  deleteReviewAction,
  replyToReviewAction,
  reportReviewAction,
  submitReviewAction,
} from "./actions";
import { REVIEWS_PORTAL_ROLES } from "./roles";

const OK = { ok: true, message: "done" };
const MEMBER = { ok: true, context: { businessId: "b-1", role: "owner" } };

beforeEach(() => {
  vi.clearAllMocks();
  for (const fn of Object.values(service)) fn.mockResolvedValue(OK);
  staff.resolveStaffAccess.mockResolvedValue(MEMBER);
});

describe("consumer actions", () => {
  it("hands the raw input to the service and refreshes the shop page on success", async () => {
    const input = { businessId: "b-1", rating: 5, comment: "ok" };

    expect(await submitReviewAction(input)).toEqual(OK);
    expect(service.submitReview).toHaveBeenCalledWith(input);
    expect(cache.revalidatePath).toHaveBeenCalledWith("/b/[slug]", "page");
  });

  it("does not refresh anything when the write was refused", async () => {
    service.deleteMyReview.mockResolvedValue({ ok: false, code: "NOT_FOUND", message: "gone" });

    expect(await deleteReviewAction({ businessId: "b-1" })).toMatchObject({ ok: false });
    expect(cache.revalidatePath).not.toHaveBeenCalled();
  });

  it("never asks for a staff membership: a consumer has none", async () => {
    await submitReviewAction({});
    await deleteReviewAction({});

    expect(staff.resolveStaffAccess).not.toHaveBeenCalled();
  });
});

describe("business actions", () => {
  it.each([
    ["reply", replyToReviewAction, "replyToReview"],
    ["report", reportReviewAction, "reportReview"],
  ] as const)("%s is gated on owner or manager before the service runs", async (_name, action, method) => {
    staff.resolveStaffAccess.mockResolvedValue({ ok: false, reason: "no_access" });

    expect(await action({ reviewId: "r-1" })).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(staff.resolveStaffAccess).toHaveBeenCalledWith(REVIEWS_PORTAL_ROLES);
    expect(service[method]).not.toHaveBeenCalled();
  });

  it("tells a suspended business why", async () => {
    staff.resolveStaffAccess.mockResolvedValue({ ok: false, reason: "suspended" });

    const result = await replyToReviewAction({ reviewId: "r-1", reply: "hi" });

    expect(result).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(result.message).toMatch(/suspended/);
    expect(service.replyToReview).not.toHaveBeenCalled();
  });

  it("runs for a member and refreshes the portal list", async () => {
    const input = { reviewId: "r-1", reason: "Not a customer" };

    expect(await reportReviewAction(input)).toEqual(OK);
    expect(service.reportReview).toHaveBeenCalledWith(input);
    expect(cache.revalidatePath).toHaveBeenCalledWith("/business/reviews");
  });
});
