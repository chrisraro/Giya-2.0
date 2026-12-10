// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ env: {}, getServerEnv: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => null }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => ({ ok: true, remaining: 1, resetSeconds: 1 }) }));

import { decodeCursor } from "@/lib/api/cursor";

import {
  deleteMyReview,
  getBusinessRatings,
  getMyReviewState,
  getPortalReviews,
  getPublicReviews,
  replyToReview,
  reportReview,
  submitReview,
  type ReviewsDeps,
} from "./service";

const BUSINESS_ID = "0190a1b2-0000-7000-8000-000000000001";
const REVIEW_ID = "0190a1b2-0000-7000-8000-0000000000aa";
const USER_ID = "0190a1b2-0000-7000-8000-0000000000bb";

type RpcAnswer = { data: unknown; error: { code?: string; message: string } | null };

function makeDeps(options: {
  rpc?: (name: string, args: Record<string, unknown>) => RpcAnswer;
  from?: () => RpcAnswer;
  userId?: string | null;
  limited?: boolean;
} = {}) {
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) =>
    options.rpc ? options.rpc(name, args) : { data: {}, error: null },
  );
  const inFilter = vi.fn(async () => (options.from ? options.from() : { data: [], error: null }));
  const from = vi.fn(() => ({ select: () => ({ in: inFilter }) }));
  const rateLimit = vi.fn(async () => ({
    ok: !options.limited,
    remaining: 0,
    resetSeconds: 60,
  }));
  const deps = {
    supabase: { rpc, from },
    userId: options.userId === undefined ? USER_ID : options.userId,
    rateLimit,
  } as unknown as ReviewsDeps;
  return { deps, rpc, from, rateLimit };
}

function publicRow(index: number) {
  return {
    id: `0190a1b2-0000-7000-8000-00000000000${index}`,
    rating: 5,
    comment: "Masarap",
    created_at: `2026-12-0${index}T08:00:00.123456+00:00`,
    edited: false,
    reply_text: null,
    replied_at: null,
    reviewer_name: "Ana",
  };
}

const MISSING_SCHEMA: Array<[string, string]> = [
  ["the table is missing in Postgres", "42P01"],
  ["the table is missing from PostgREST's cache", "PGRST205"],
  ["the function is missing from PostgREST's cache", "PGRST202"],
  ["the function is missing in Postgres", "42883"],
];

describe("getPublicReviews", () => {
  it("maps the page and hands back a cursor when there is more", async () => {
    const { deps, rpc } = makeDeps({
      rpc: () => ({
        data: { rating_avg: 4.5, rating_count: 12, items: [publicRow(2), publicRow(1)], has_more: true },
        error: null,
      }),
    });

    const page = await getPublicReviews({ businessId: BUSINESS_ID }, deps);

    expect(rpc).toHaveBeenCalledWith("list_business_reviews", { p_business_id: BUSINESS_ID, p_limit: 5 });
    expect(page.available).toBe(true);
    expect(page.ratingAverage).toBe(4.5);
    expect(page.ratingCount).toBe(12);
    expect(page.items.map((item) => item.reviewerName)).toEqual(["Ana", "Ana"]);
    expect(decodeCursor(page.nextCursor)).toEqual({
      sortKey: "2026-12-01T08:00:00.123456+00:00",
      id: "0190a1b2-0000-7000-8000-000000000001",
    });
  });

  it("passes a decoded cursor as the keyset position", async () => {
    const first = makeDeps({
      rpc: () => ({ data: { rating_avg: 5, rating_count: 2, items: [publicRow(2)], has_more: true }, error: null }),
    });
    const { nextCursor } = await getPublicReviews({ businessId: BUSINESS_ID, limit: 1 }, first.deps);

    const second = makeDeps({
      rpc: () => ({ data: { rating_avg: 5, rating_count: 2, items: [publicRow(1)], has_more: false }, error: null }),
    });
    const page = await getPublicReviews({ businessId: BUSINESS_ID, limit: 1, cursor: nextCursor }, second.deps);

    expect(second.rpc).toHaveBeenCalledWith("list_business_reviews", {
      p_business_id: BUSINESS_ID,
      p_limit: 1,
      p_before: "2026-12-02T08:00:00.123456+00:00",
      p_before_id: "0190a1b2-0000-7000-8000-000000000002",
    });
    expect(page.nextCursor).toBeNull();
  });

  it("restarts from the head on a cursor it cannot read", async () => {
    const { deps, rpc } = makeDeps({
      rpc: () => ({ data: { rating_avg: null, rating_count: 0, items: [], has_more: false }, error: null }),
    });

    await getPublicReviews({ businessId: BUSINESS_ID, cursor: "not-a-cursor" }, deps);

    expect(rpc).toHaveBeenCalledWith("list_business_reviews", { p_business_id: BUSINESS_ID, p_limit: 5 });
  });

  it.each(MISSING_SCHEMA)("reads as no reviews, not an error, while %s", async (_label, code) => {
    const { deps } = makeDeps({ rpc: () => ({ data: null, error: { code, message: "missing" } }) });

    const page = await getPublicReviews({ businessId: BUSINESS_ID }, deps);

    expect(page).toEqual({ available: false, ratingAverage: null, ratingCount: 0, items: [], nextCursor: null });
  });

  it("throws on a real database failure, so an outage is not shown as no reviews", async () => {
    const { deps } = makeDeps({ rpc: () => ({ data: null, error: { code: "57014", message: "timeout" } }) });

    await expect(getPublicReviews({ businessId: BUSINESS_ID }, deps)).rejects.toThrow(/list_business_reviews/);
  });

  it("throws on a payload it does not recognise rather than rendering part of it", async () => {
    const { deps } = makeDeps({ rpc: () => ({ data: { items: [{ id: 1 }] }, error: null }) });

    await expect(getPublicReviews({ businessId: BUSINESS_ID }, deps)).rejects.toThrow();
  });
});

describe("getMyReviewState", () => {
  it("answers null for a signed-out visitor without asking the database", async () => {
    const { deps, rpc } = makeDeps({ userId: null });

    expect(await getMyReviewState(BUSINESS_ID, deps)).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("maps the caller's own review and the block reason", async () => {
    const { deps } = makeDeps({
      rpc: () => ({
        data: {
          block_reason: null,
          review: { id: REVIEW_ID, rating: 4, comment: null, status: "removed", can_edit: true },
        },
        error: null,
      }),
    });

    expect(await getMyReviewState(BUSINESS_ID, deps)).toEqual({
      blockReason: null,
      review: { id: REVIEW_ID, rating: 4, comment: null, status: "removed", canEdit: true },
    });
  });

  it("carries the reason an ineligible consumer is refused", async () => {
    const { deps } = makeDeps({ rpc: () => ({ data: { block_reason: "NO_RECEIPT", review: null }, error: null }) });

    expect(await getMyReviewState(BUSINESS_ID, deps)).toEqual({ blockReason: "NO_RECEIPT", review: null });
  });

  it("carries the closed re-post window, so the page does not offer a form that would be refused", async () => {
    const { deps } = makeDeps({ rpc: () => ({ data: { block_reason: "WINDOW_CLOSED", review: null }, error: null }) });

    expect(await getMyReviewState(BUSINESS_ID, deps)).toEqual({ blockReason: "WINDOW_CLOSED", review: null });
  });

  it.each(MISSING_SCHEMA)("answers null, which hides the write controls, while %s", async (_label, code) => {
    const { deps } = makeDeps({ rpc: () => ({ data: null, error: { code, message: "missing" } }) });

    expect(await getMyReviewState(BUSINESS_ID, deps)).toBeNull();
  });
});

describe("submitReview", () => {
  const input = { businessId: BUSINESS_ID, rating: 5, comment: "  Masarap  " };

  it("refuses a shape it cannot read before anything else runs", async () => {
    const { deps, rpc, rateLimit } = makeDeps();

    const result = await submitReview({ businessId: BUSINESS_ID, rating: 6 }, deps);

    expect(result).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    expect(rateLimit).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses a signed-out caller", async () => {
    const { deps, rpc } = makeDeps({ userId: null });

    expect(await submitReview(input, deps)).toMatchObject({ ok: false, code: "UNAUTHENTICATED" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("is rate limited per user, and a limited caller never reaches the database", async () => {
    const { deps, rpc, rateLimit } = makeDeps({ limited: true });

    expect(await submitReview(input, deps)).toMatchObject({ ok: false, code: "RATE_LIMITED" });
    expect(rateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ key: expect.stringContaining(`reviews.submit:user:${USER_ID}`) }),
    );
    expect(rpc).not.toHaveBeenCalled();
  });

  it("sends the trimmed comment and no identity: the database takes that from the session", async () => {
    const { deps, rpc } = makeDeps();

    expect(await submitReview(input, deps)).toMatchObject({ ok: true });
    expect(rpc).toHaveBeenCalledWith("submit_review", {
      p_business_id: BUSINESS_ID,
      p_rating: 5,
      p_comment: "Masarap",
    });
  });

  it("omits a blank comment", async () => {
    const { deps, rpc } = makeDeps();

    await submitReview({ ...input, comment: "   " }, deps);

    expect(rpc).toHaveBeenCalledWith("submit_review", { p_business_id: BUSINESS_ID, p_rating: 5 });
  });

  it.each([
    ["REVIEW_NO_RECEIPT", "NOT_ELIGIBLE", /first approved receipt/],
    ["REVIEW_SUSPENDED", "NOT_ELIGIBLE", /suspended/],
    ["REVIEW_OWN_BUSINESS", "NOT_ELIGIBLE", /team/],
    ["REVIEW_EDIT_WINDOW_CLOSED", "EDIT_WINDOW_CLOSED", /30 days/],
    ["REVIEW_INPUT_INVALID", "INVALID_INPUT", /stars/],
  ])("turns the database's %s into a sentence", async (raised, code, sentence) => {
    const { deps } = makeDeps({ rpc: () => ({ data: null, error: { code: "P0001", message: raised } }) });

    const result = await submitReview(input, deps);

    expect(result).toMatchObject({ ok: false, code });
    expect(result.message).toMatch(sentence);
    expect(result.message).not.toContain("REVIEW_");
  });

  it.each(MISSING_SCHEMA)("says reviews are not available yet while %s", async (_label, code) => {
    const { deps } = makeDeps({ rpc: () => ({ data: null, error: { code, message: "missing" } }) });

    expect(await submitReview(input, deps)).toMatchObject({ ok: false, code: "NOT_AVAILABLE" });
  });

  it("does not leak an unexpected database message", async () => {
    const { deps } = makeDeps({
      rpc: () => ({ data: null, error: { code: "23505", message: "duplicate key reviews_business_consumer_unique" } }),
    });

    const result = await submitReview(input, deps);

    expect(result).toMatchObject({ ok: false, code: "FAILED" });
    expect(result.message).not.toContain("reviews_business_consumer_unique");
  });
});

describe("deleteMyReview", () => {
  it("soft-deletes through the RPC", async () => {
    const { deps, rpc } = makeDeps();

    expect(await deleteMyReview({ businessId: BUSINESS_ID }, deps)).toMatchObject({ ok: true });
    expect(rpc).toHaveBeenCalledWith("delete_my_review", { p_business_id: BUSINESS_ID });
  });

  it("says so when there was nothing to delete", async () => {
    const { deps } = makeDeps({ rpc: () => ({ data: null, error: { code: "P0001", message: "REVIEW_NOT_FOUND" } }) });

    expect(await deleteMyReview({ businessId: BUSINESS_ID }, deps)).toMatchObject({ ok: false, code: "NOT_FOUND" });
  });
});

describe("replyToReview and reportReview", () => {
  it("posts a reply", async () => {
    const { deps, rpc } = makeDeps();

    expect(await replyToReview({ reviewId: REVIEW_ID, reply: " Salamat! " }, deps)).toMatchObject({ ok: true });
    expect(rpc).toHaveBeenCalledWith("reply_to_review", { p_review_id: REVIEW_ID, p_reply: "Salamat!" });
  });

  it("refuses an empty reply and a reply over 1000 characters", async () => {
    const { deps, rpc } = makeDeps();

    expect(await replyToReview({ reviewId: REVIEW_ID, reply: "  " }, deps)).toMatchObject({ code: "INVALID_INPUT" });
    expect(await replyToReview({ reviewId: REVIEW_ID, reply: "x".repeat(1001) }, deps)).toMatchObject({
      code: "INVALID_INPUT",
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("reports with a reason, and requires one", async () => {
    const { deps, rpc } = makeDeps();

    expect(await reportReview({ reviewId: REVIEW_ID, reason: "" }, deps)).toMatchObject({ code: "INVALID_INPUT" });
    expect(await reportReview({ reviewId: REVIEW_ID, reason: "Not a customer of ours" }, deps)).toMatchObject({
      ok: true,
    });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("report_review", { p_review_id: REVIEW_ID, p_reason: "Not a customer of ours" });
  });

  it("answers a review in another tenant exactly like one that does not exist", async () => {
    const { deps } = makeDeps({ rpc: () => ({ data: null, error: { code: "P0001", message: "REVIEW_NOT_FOUND" } }) });

    expect(await replyToReview({ reviewId: REVIEW_ID, reply: "hi" }, deps)).toMatchObject({ code: "NOT_FOUND" });
  });

  it("tells a suspended owner or manager why, in staff words and not consumer ones", async () => {
    const { deps } = makeDeps({
      rpc: () => ({ data: null, error: { code: "P0001", message: "REVIEW_ACTOR_SUSPENDED" } }),
    });

    for (const result of [
      await replyToReview({ reviewId: REVIEW_ID, reply: "hi" }, deps),
      await reportReview({ reviewId: REVIEW_ID, reason: "spam" }, deps),
    ]) {
      expect(result).toMatchObject({ ok: false, code: "FORBIDDEN" });
      expect(result.message).toMatch(/suspended/);
      expect(result.message).not.toMatch(/post or edit a review/);
    }
  });

  it("rate limits both", async () => {
    const { deps, rpc } = makeDeps({ limited: true });

    expect(await replyToReview({ reviewId: REVIEW_ID, reply: "hi" }, deps)).toMatchObject({ code: "RATE_LIMITED" });
    expect(await reportReview({ reviewId: REVIEW_ID, reason: "spam" }, deps)).toMatchObject({ code: "RATE_LIMITED" });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("getPortalReviews", () => {
  it("maps the report and the status for the shop", async () => {
    const { deps } = makeDeps({
      rpc: () => ({
        data: {
          items: [{ ...publicRow(1), status: "published", flagged_reason: "Not ours", flagged_at: "2026-12-05T00:00:00+00:00" }],
          has_more: false,
        },
        error: null,
      }),
    });

    const page = await getPortalReviews({ businessId: BUSINESS_ID }, deps);

    expect(page.available).toBe(true);
    expect(page.items[0]).toMatchObject({ status: "published", reportReason: "Not ours" });
  });

  it.each(MISSING_SCHEMA)("is an empty, unavailable page while %s", async (_label, code) => {
    const { deps } = makeDeps({ rpc: () => ({ data: null, error: { code, message: "missing" } }) });

    expect(await getPortalReviews({ businessId: BUSINESS_ID }, deps)).toEqual({
      available: false,
      items: [],
      nextCursor: null,
    });
  });
});

describe("getBusinessRatings", () => {
  it("returns a rating only for businesses that have reviews", async () => {
    const { deps, from } = makeDeps({
      from: () => ({
        data: [
          { id: "a", rating_avg: 4.25, rating_count: 8 },
          { id: "b", rating_avg: null, rating_count: 0 },
        ],
        error: null,
      }),
    });

    const ratings = await getBusinessRatings(["a", "b"], deps);

    expect(from).toHaveBeenCalledTimes(1);
    expect(ratings.get("a")).toEqual({ average: 4.25, count: 8 });
    expect(ratings.has("b")).toBe(false);
  });

  it("makes no query for an empty list", async () => {
    const { deps, from } = makeDeps();

    expect((await getBusinessRatings([], deps)).size).toBe(0);
    expect(from).not.toHaveBeenCalled();
  });

  it("is empty, never a throw, when the columns do not exist yet or the read fails", async () => {
    const missing = makeDeps({ from: () => ({ data: null, error: { code: "42703", message: "no column" } }) });
    const broken = makeDeps({ from: () => ({ data: null, error: { code: "57014", message: "timeout" } }) });

    expect((await getBusinessRatings(["a"], missing.deps)).size).toBe(0);
    expect((await getBusinessRatings(["a"], broken.deps)).size).toBe(0);
  });
});
