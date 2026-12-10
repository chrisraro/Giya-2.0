import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PublicBusiness, PublicReward } from "@/features/businesses/server/public-repo";

// Doc 03's Key Finding 3 / task-5 brief bullet 3: `/b/[slug]` gets the same
// affordability treatment as `/rewards` (greyed + shortfall) but ONLY for a
// signed-in viewer with a balance context; a signed-out visitor sees the
// catalogue exactly as before - no shortfall, no grey, and (load-bearing)
// no query for a balance that could never resolve for them.

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  getBusinessBySlug: vi.fn(),
  getPublicMenu: vi.fn(),
  getPublicRewards: vi.fn(),
  getMyBalanceForBusiness: vi.fn(),
  getPublicReviews: vi.fn(),
  getMyReviewState: vi.fn(),
}));

// Reviews (migration 0090). The service is mocked whole: it is server-only and
// has its own suite; what this file pins is how the PAGE behaves around it.
vi.mock("@/features/reviews/server/service", () => ({
  getPublicReviews: mocks.getPublicReviews,
  getMyReviewState: mocks.getMyReviewState,
  reviewsDepsFor: (supabase: unknown, userId: string | null) => ({ supabase, userId }),
}));
vi.mock("@/features/reviews/actions", () => ({
  submitReviewAction: vi.fn(),
  deleteReviewAction: vi.fn(),
}));
// Only the router is replaced (the review form calls `router.refresh()`);
// `notFound` stays real, which the "missing shop" suite below depends on.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn() }),
}));

const NO_REVIEWS = { available: false, ratingAverage: null, ratingCount: 0, items: [], nextCursor: null };

vi.mock("@/lib/integrations/meta-sdk", () => ({
  getMetaAppIdForSdk: () => null,
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: mocks.getUser } }),
}));

vi.mock("@/features/businesses/server/public-repo", () => ({
  getBusinessBySlug: mocks.getBusinessBySlug,
  getPublicMenu: mocks.getPublicMenu,
  getPublicRewards: mocks.getPublicRewards,
}));

vi.mock("@/features/rewards/server/repo", () => ({
  getMyBalanceForBusiness: mocks.getMyBalanceForBusiness,
}));

const PublicBusinessPage = (await import("./page")).default;

function business(overrides: Partial<PublicBusiness> = {}): PublicBusiness {
  return {
    id: "biz-1",
    slug: "kape-diaria",
    name: "Kape Diaria",
    description: null,
    logoUrl: null,
    coverUrl: null,
    openingHours: null,
    cityName: null,
    businessTypeName: null,
    addressText: null,
    coordinates: null,
    facebookUrl: null,
    ...overrides,
  };
}

function reward(overrides: Partial<PublicReward> = {}): PublicReward {
  return {
    id: "r1",
    name: "Free latte",
    description: null,
    pointsCost: 500,
    ...overrides,
  };
}

function params() {
  return Promise.resolve({ slug: "kape-diaria" });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getBusinessBySlug.mockResolvedValue(business());
  mocks.getPublicMenu.mockResolvedValue([]);
  mocks.getPublicReviews.mockResolvedValue(NO_REVIEWS);
  mocks.getMyReviewState.mockResolvedValue(null);
});

describe("public business page reviews", () => {
  const PAGE = {
    available: true,
    ratingAverage: 4.5,
    ratingCount: 2,
    items: [
      {
        id: "rev-1",
        rating: 5,
        comment: "Masarap ang kape",
        reviewerName: "Ana",
        createdAt: "2026-12-01T08:00:00+00:00",
        edited: false,
        replyText: null,
        repliedAt: null,
      },
    ],
    nextCursor: null,
  };

  beforeEach(() => {
    mocks.getPublicRewards.mockResolvedValue([]);
  });

  it("shows the average, the count and the reviews to a signed-out visitor, with no write control", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });
    mocks.getPublicReviews.mockResolvedValue(PAGE);

    render(await PublicBusinessPage({ params: params() }));

    expect(screen.getByRole("link", { name: /4.5 · 2 reviews/ })).toHaveAttribute("href", "#reviews");
    expect(screen.getByText("Masarap ang kape")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Write a review" })).not.toBeInTheDocument();
    expect(mocks.getPublicReviews).toHaveBeenCalledWith(
      { businessId: "biz-1" },
      expect.objectContaining({ userId: null }),
    );
  });

  it("offers an eligible signed-in consumer the write control", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
    mocks.getMyBalanceForBusiness.mockResolvedValue(10);
    mocks.getPublicReviews.mockResolvedValue(PAGE);
    mocks.getMyReviewState.mockResolvedValue({ blockReason: null, review: null });

    render(await PublicBusinessPage({ params: params() }));

    expect(screen.getByRole("button", { name: "Write a review" })).toBeInTheDocument();
  });

  it("tells an ineligible signed-in consumer why, in one sentence", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
    mocks.getMyBalanceForBusiness.mockResolvedValue(null);
    mocks.getPublicReviews.mockResolvedValue(PAGE);
    mocks.getMyReviewState.mockResolvedValue({ blockReason: "NO_RECEIPT", review: null });

    render(await PublicBusinessPage({ params: params() }));

    expect(
      screen.getByText("You can review this shop after your first approved receipt here."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Write a review" })).not.toBeInTheDocument();
  });

  it("CRITICAL: before migration 0090 the page renders, says no reviews yet, and hides the write control", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
    mocks.getMyBalanceForBusiness.mockResolvedValue(10);
    // What the service answers for 42P01 / PGRST205 / PGRST202 (its own suite).
    mocks.getPublicReviews.mockResolvedValue(NO_REVIEWS);
    mocks.getMyReviewState.mockResolvedValue(null);

    render(await PublicBusinessPage({ params: params() }));

    expect(screen.getByRole("heading", { name: "Kape Diaria" })).toBeInTheDocument();
    expect(screen.getByText("No reviews yet.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Write a review" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /reviews/ })).not.toBeInTheDocument();
  });

  it("CRITICAL: a failed reviews read never takes the shop page down", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
    mocks.getMyBalanceForBusiness.mockResolvedValue(10);
    mocks.getPublicReviews.mockRejectedValue(new Error("list_business_reviews: read failed: timeout"));
    mocks.getMyReviewState.mockRejectedValue(new Error("my_review_state: read failed: timeout"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    render(await PublicBusinessPage({ params: params() }));

    expect(screen.getByRole("heading", { name: "Kape Diaria" })).toBeInTheDocument();
    expect(screen.getByText("No reviews yet.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Write a review" })).not.toBeInTheDocument();
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });
});

describe("public business page affordability", () => {
  it("renders the catalogue unchanged for a signed-out visitor - no shortfall, no grey", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });
    mocks.getPublicRewards.mockResolvedValue([reward({ pointsCost: 1500 })]);

    render(await PublicBusinessPage({ params: params() }));

    expect(screen.getByText("Free latte")).toHaveClass("text-on-surface");
    expect(screen.queryByText(/points to go/)).not.toBeInTheDocument();
    // Never queries a balance it could not resolve for a signed-out visitor.
    expect(mocks.getMyBalanceForBusiness).not.toHaveBeenCalled();
  });

  it("greys an unaffordable reward and states the shortfall for a signed-in viewer with a balance", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
    mocks.getPublicRewards.mockResolvedValue([reward({ pointsCost: 1500 })]);
    mocks.getMyBalanceForBusiness.mockResolvedValue(278);

    render(await PublicBusinessPage({ params: params() }));

    expect(screen.getByText("Free latte")).toHaveClass("text-on-surface-variant");
    expect(
      screen.getByText(
        (_content, element) =>
          element?.tagName.toLowerCase() === "p" && element.textContent === "1,222 points to go",
      ),
    ).toBeInTheDocument();
  });

  it("scopes the balance read to the signed-in viewer's own id, not business_id alone (I1)", async () => {
    // business_customers_staff_select grants owner/manager/marketing staff
    // SELECT over every customer row at their own business - RLS alone does
    // not guarantee this only ever returns the VIEWER's own balance.
    mocks.getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
    mocks.getPublicRewards.mockResolvedValue([reward({ pointsCost: 500 })]);
    mocks.getMyBalanceForBusiness.mockResolvedValue(1000);

    render(await PublicBusinessPage({ params: params() }));

    expect(mocks.getMyBalanceForBusiness).toHaveBeenCalledWith("biz-1", "user-1");
  });

  it("renders an affordable reward unchanged for a signed-in viewer", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
    mocks.getPublicRewards.mockResolvedValue([reward({ pointsCost: 500 })]);
    mocks.getMyBalanceForBusiness.mockResolvedValue(1000);

    render(await PublicBusinessPage({ params: params() }));

    expect(screen.getByText("Free latte")).toHaveClass("text-on-surface");
    expect(screen.queryByText(/points to go/)).not.toBeInTheDocument();
  });

  it("treats a signed-in visitor with no business_customers row yet like the signed-out catalogue - no grey, no shortfall", async () => {
    // Product call (task-5 review): a consumer who has never earned at this
    // business has no balance ROW at all, which is different from a real
    // row holding 0 points (see the next test). Rendering every never-
    // visited business as an unaffordable wall of grey is the exact
    // demotivating pattern doc 03's anchoring rule exists to avoid.
    mocks.getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
    mocks.getPublicRewards.mockResolvedValue([reward({ pointsCost: 500 })]);
    mocks.getMyBalanceForBusiness.mockResolvedValue(null);

    render(await PublicBusinessPage({ params: params() }));

    expect(screen.getByText("Free latte")).toHaveClass("text-on-surface");
    expect(screen.queryByText(/points to go/)).not.toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("still greys a reward when the viewer has a real balance row worth exactly 0 (spent it all, not never visited)", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
    mocks.getPublicRewards.mockResolvedValue([reward({ pointsCost: 500 })]);
    mocks.getMyBalanceForBusiness.mockResolvedValue(0);

    render(await PublicBusinessPage({ params: params() }));

    expect(screen.getByText("Free latte")).toHaveClass("text-on-surface-variant");
    expect(
      screen.getByText(
        (_content, element) =>
          element?.tagName.toLowerCase() === "p" && element.textContent === "500 points to go",
      ),
    ).toBeInTheDocument();
  });

  it("mutes the unaffordable badge with the orthodox surface-variant pair", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
    mocks.getPublicRewards.mockResolvedValue([reward({ pointsCost: 1500 })]);
    mocks.getMyBalanceForBusiness.mockResolvedValue(278);

    render(await PublicBusinessPage({ params: params() }));

    const badge = screen.getByText("1500 pts");
    expect(badge).toHaveClass("bg-surface-variant", "text-on-surface-variant");
    expect(badge).not.toHaveClass("bg-surface-container-high");
  });

  it("boundary: balance exactly equal to cost renders affordable", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
    mocks.getPublicRewards.mockResolvedValue([reward({ pointsCost: 500 })]);
    mocks.getMyBalanceForBusiness.mockResolvedValue(500);

    render(await PublicBusinessPage({ params: params() }));

    expect(screen.getByText("Free latte")).toHaveClass("text-on-surface");
    expect(screen.queryByText(/points to go/)).not.toBeInTheDocument();
  });

  it("omits the Rewards section entirely, not an empty one, when there are no rewards", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
    mocks.getPublicRewards.mockResolvedValue([]);

    render(await PublicBusinessPage({ params: params() }));

    expect(screen.queryByText("Rewards")).not.toBeInTheDocument();
  });

  it("degrades to the signed-out-shaped catalogue and logs, rather than losing the whole page, when the balance read fails", async () => {
    // Chosen fix for the reviewer's I2 follow-up: catch at the call site and
    // fail soft (never fabricate a shortfall from a read that never actually
    // completed), rather than adding a scoped error.tsx. There is no error.tsx
    // anywhere in the app; letting a throw reach the default boundary would
    // lose the menu, hours, location and Scan CTA for a public marketing page
    // over what is, on this page, a garnish.
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
    mocks.getPublicRewards.mockResolvedValue([reward({ pointsCost: 1500 })]);
    mocks.getMyBalanceForBusiness.mockRejectedValue(new Error("connection reset"));

    render(await PublicBusinessPage({ params: params() }));

    expect(screen.getByText("Free latte")).toHaveClass("text-on-surface");
    expect(screen.queryByText(/points to go/)).not.toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    // The rest of the page - the parts that do NOT depend on the balance -
    // must still render.
    expect(screen.getByText("Kape Diaria")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /scan receipt/i })).toBeInTheDocument();
    expect(consoleError).toHaveBeenCalled();

    consoleError.mockRestore();
  });
});

describe("public business page Facebook Page (Page Plugin)", () => {
  beforeEach(() => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });
    mocks.getPublicRewards.mockResolvedValue([]);
  });

  it("shows the business's own Page through the Page Plugin", async () => {
    mocks.getBusinessBySlug.mockResolvedValue(
      business({ facebookUrl: "https://www.facebook.com/kapediaria" }),
    );

    const { container } = render(await PublicBusinessPage({ params: params() }));

    expect(screen.getByTestId("facebook-page-plugin")).toBeInTheDocument();
    expect(container.querySelector(".fb-page")).toHaveAttribute(
      "data-href",
      "https://www.facebook.com/kapediaria",
    );
    expect(screen.getByRole("link", { name: "Visit Facebook Page" })).toHaveAttribute(
      "href",
      "https://www.facebook.com/kapediaria",
    );
  });

  it("shows no Facebook section when the business has no Page", async () => {
    render(await PublicBusinessPage({ params: params() }));

    expect(screen.queryByTestId("facebook-page-plugin")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Visit Facebook Page" })).not.toBeInTheDocument();
  });
});

describe("public business page optional reads", () => {
  it("logs when the promotions and favourite reads fail, and still renders the page", async () => {
    // The page's mocked Supabase client has no `from`, so both real reads throw.
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
    mocks.getPublicRewards.mockResolvedValue([]);
    mocks.getMyBalanceForBusiness.mockResolvedValue(null);

    render(await PublicBusinessPage({ params: params() }));

    expect(screen.getByText("Kape Diaria")).toBeInTheDocument();
    const messages = consoleError.mock.calls.map((call) => String(call[0]));
    expect(messages.some((m) => m.includes("[storefront] promotions read failed"))).toBe(true);
    expect(messages.some((m) => m.includes("[storefront] favourite check failed"))).toBe(true);

    consoleError.mockRestore();
  });
});

describe("missing shop", () => {
  // Screen test 2026-12-05: /b/<unknown> rendered the 404 page with HTTP 200
  // (loading.tsx starts the stream first). Metadata blocks for crawlers, so
  // notFound() there gives bots a real 404 instead of an indexable soft 404.
  it("generateMetadata calls notFound() for an unknown slug", async () => {
    mocks.getBusinessBySlug.mockResolvedValue(null);
    const { generateMetadata } = await import("./page");
    await expect(generateMetadata({ params: Promise.resolve({ slug: "nope" }) })).rejects.toThrow();
  });
});
