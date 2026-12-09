import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import WalletBusinessPage from "./page";

vi.mock("@/features/rewards/server/repo", () => ({
  listMyLedger: vi.fn().mockResolvedValue([
    {
      id: "tx-3",
      businessId: "biz-1",
      type: "reversal",
      points: 50,
      balanceAfter: -150,
      // 17:00 UTC is 01:00 the NEXT day in Manila.
      createdAt: "2026-08-01T17:00:00Z",
      claimId: null,
      campaignId: null,
    },
    {
      id: "tx-2",
      businessId: "biz-1",
      type: "redeem",
      points: -300,
      balanceAfter: -200,
      createdAt: "2026-08-01T11:00:00Z",
      claimId: null,
      campaignId: null,
    },
    {
      id: "tx-1",
      businessId: "biz-1",
      type: "earn",
      points: 100,
      balanceAfter: 100,
      createdAt: "2026-08-01T10:00:00Z",
      claimId: null,
      campaignId: null,
    },
  ]),
  getMyBalanceForBusiness: vi.fn().mockResolvedValue(100),
}));

vi.mock("@/features/businesses/server/public-repo", () => ({
  getBusinessBySlug: vi.fn(),
  listActiveBusinesses: vi.fn().mockResolvedValue([
    { id: "biz-1", name: "Cafe Mocha", slug: "cafe-mocha" },
  ]),
}));

async function renderPage(): Promise<void> {
  render(await WalletBusinessPage({ params: Promise.resolve({ businessId: "biz-1" }) }));
}

describe("WalletBusinessPage", () => {
  it("renders transaction history for a business", async () => {
    await renderPage();

    expect(screen.getByText("Ledger History")).toBeDefined();
    expect(screen.getByText("+100 pts")).toBeDefined();
  });

  // Regression: `points` is already signed in the ledger, and the page put its
  // own sign in front of it by transaction type. A redeem of -300 read
  // "--300 pts", and a positive reversal read as a red "-50 pts".
  it("renders points with the ledger's own sign, never a second one", async () => {
    await renderPage();

    expect(screen.getByText("-300 pts")).toBeDefined();
    expect(screen.getByText("+50 pts")).toBeDefined();
    expect(document.body.textContent).not.toContain("--");
    expect(screen.getByText("+50 pts").className).toContain("text-primary");
    expect(screen.getByText("-300 pts").className).toContain("text-error");
  });

  it("dates a transaction by the Manila calendar day, not the server's", async () => {
    const previous = process.env.TZ;
    process.env.TZ = "UTC";
    try {
      await renderPage();
    } finally {
      process.env.TZ = previous;
    }

    expect(screen.getByText("Aug 2, 2026")).toBeDefined();
  });
});
