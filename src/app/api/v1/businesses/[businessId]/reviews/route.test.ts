// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getPublicReviews: vi.fn(),
  checkRateLimit: vi.fn(),
  getUser: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ env: {}, getServerEnv: () => ({}) }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: mocks.checkRateLimit }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: mocks.getUser } }),
}));
vi.mock("@/features/reviews/server/service", () => ({
  getPublicReviews: mocks.getPublicReviews,
  reviewsDepsFor: (supabase: unknown, userId: string | null) => ({ supabase, userId }),
}));

import { GET } from "./route";

const BUSINESS_ID = "0190a1b2-0000-7000-8000-000000000001";

function call(businessId: string, search = "") {
  return GET(new NextRequest(`http://localhost/api/v1/businesses/${businessId}/reviews${search}`), {
    params: Promise.resolve({ businessId }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: null } });
  mocks.checkRateLimit.mockResolvedValue({ ok: true, remaining: 59, resetSeconds: 60 });
  mocks.getPublicReviews.mockResolvedValue({
    available: true,
    ratingAverage: 4.5,
    ratingCount: 2,
    items: [
      {
        id: "r-1",
        rating: 5,
        comment: "Masarap",
        reviewerName: "Ana",
        createdAt: "2026-12-01T08:00:00+00:00",
        edited: false,
        replyText: null,
        repliedAt: null,
      },
    ],
    nextCursor: "next",
  });
});

describe("GET /api/v1/businesses/{businessId}/reviews", () => {
  it("answers a signed-out caller with the envelope, in snake_case, and a cursor", async () => {
    const response = await call(BUSINESS_ID, "?cursor=abc");
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.getPublicReviews).toHaveBeenCalledWith(
      { businessId: BUSINESS_ID, limit: 5, cursor: "abc" },
      expect.objectContaining({ userId: null }),
    );
    expect(body.data).toEqual([
      {
        id: "r-1",
        rating: 5,
        comment: "Masarap",
        reviewer_name: "Ana",
        created_at: "2026-12-01T08:00:00+00:00",
        edited: false,
        reply_text: null,
        replied_at: null,
      },
    ]);
    expect(body.meta.page).toEqual({ next_cursor: "next", has_more: true, limit: 5 });
    expect(body.meta.rating).toEqual({ average: 4.5, count: 2 });
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("is an empty page, not an error, before the migration is applied", async () => {
    mocks.getPublicReviews.mockResolvedValue({
      available: false,
      ratingAverage: null,
      ratingCount: 0,
      items: [],
      nextCursor: null,
    });

    const response = await call(BUSINESS_ID);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual([]);
    expect(body.meta.page.has_more).toBe(false);
  });

  it("refuses a business id that is not a uuid before reading anything", async () => {
    const response = await call("not-a-uuid");

    expect(response.status).toBe(422);
    expect(mocks.getPublicReviews).not.toHaveBeenCalled();
  });

  it("refuses a limit above the page maximum", async () => {
    expect((await call(BUSINESS_ID, "?limit=500")).status).toBe(422);
  });

  it("is rate limited per client", async () => {
    mocks.checkRateLimit.mockResolvedValue({ ok: false, remaining: 0, resetSeconds: 30 });

    const response = await call(BUSINESS_ID);

    expect(response.status).toBe(429);
    expect(mocks.getPublicReviews).not.toHaveBeenCalled();
  });

  it("turns a database failure into the standard 500 envelope with no detail", async () => {
    mocks.getPublicReviews.mockRejectedValue(new Error("list_business_reviews: read failed: timeout"));

    const response = await call(BUSINESS_ID);
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(JSON.stringify(body)).not.toContain("list_business_reviews");
  });
});
