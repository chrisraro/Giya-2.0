import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// /admin/meta: the ONLY screen that offers the Meta integration since
// 2026-12-10 (doc 42's amendment). What is pinned here is the gate and the
// plumbing: who gets in, which business every child is told to act on, and
// that the read-only `support` role is shown the figures but handed no controls.

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  resolveAdminContext: vi.fn(),
  readBusinessName: vi.fn(),
  loadIntegrationView: vi.fn(),
  listSelectable: vi.fn(),
  loadInsightsView: vi.fn(),
  loadPublishView: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/features/admin/access", () => ({
  resolveAdminContext: mocks.resolveAdminContext,
  canActOnLadder: (role: string) => role === "super_admin" || role === "admin",
}));
vi.mock("@/features/integrations/meta/server/repo", () => ({
  readBusinessName: mocks.readBusinessName,
}));
vi.mock("@/features/integrations/meta/server/service", () => ({
  loadIntegrationView: mocks.loadIntegrationView,
  listSelectable: mocks.listSelectable,
}));
vi.mock("@/features/integrations/meta/server/insights", () => ({
  loadInsightsView: mocks.loadInsightsView,
}));
vi.mock("@/features/integrations/meta/server/capability", () => ({
  loadPublishView: mocks.loadPublishView,
}));
vi.mock("@/features/integrations/meta/components/meta-connection-card", () => ({
  MetaConnectionCard: (props: { businessId: string; selectionId: string | null; outcome: string | null }) => (
    <div data-testid="card">
      {props.businessId}|{props.selectionId ?? "no-sid"}|{props.outcome ?? "no-outcome"}
    </div>
  ),
}));
vi.mock("@/features/integrations/meta/components/meta-insights-panel", () => ({
  MetaInsightsPanel: () => <div data-testid="insights" />,
}));
vi.mock("@/features/integrations/meta/components/meta-campaign-composer", () => ({
  MetaCampaignComposer: (props: { businessId: string }) => (
    <div data-testid="composer">{props.businessId}</div>
  ),
}));

const Page = (await import("./page")).default;

const BUSINESS = "11111111-1111-4111-8111-111111111111";
const ADMIN = "22222222-1111-4111-8111-111111111111";

async function renderPage(params: Record<string, string> = {}) {
  render(await Page({ searchParams: Promise.resolve(params) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveAdminContext.mockResolvedValue({ userId: ADMIN, displayName: "Ada", role: "admin" });
  mocks.readBusinessName.mockResolvedValue("Kape Cebu");
  mocks.loadIntegrationView.mockResolvedValue({ connections: [] });
  mocks.listSelectable.mockResolvedValue([{ id: "1001", name: "Kape Cebu", category: null }]);
  mocks.loadInsightsView.mockResolvedValue({});
  mocks.loadPublishView.mockResolvedValue({});
});

describe("/admin/meta", () => {
  it("CRITICAL: answers 404 to a caller who is not a platform admin, and reads nothing", async () => {
    mocks.resolveAdminContext.mockResolvedValue(null);

    await expect(Page({ searchParams: Promise.resolve({ business: BUSINESS }) })).rejects.toThrow(
      "NEXT_NOT_FOUND",
    );
    expect(mocks.readBusinessName).not.toHaveBeenCalled();
    expect(mocks.loadIntegrationView).not.toHaveBeenCalled();
  });

  it("with no business chosen, sends the admin to the businesses list and loads nothing", async () => {
    await renderPage();

    expect(screen.getByRole("link", { name: /choose a business/i })).toHaveAttribute(
      "href",
      "/admin/businesses?filter=active",
    );
    expect(screen.queryByTestId("card")).not.toBeInTheDocument();
    expect(mocks.loadIntegrationView).not.toHaveBeenCalled();
  });

  it("treats a business id that is not a UUID as no business at all", async () => {
    await renderPage({ business: "kape-cebu" });

    expect(mocks.readBusinessName).not.toHaveBeenCalled();
    expect(screen.queryByTestId("card")).not.toBeInTheDocument();
  });

  it("answers 404 for a business that does not exist", async () => {
    mocks.readBusinessName.mockResolvedValue(null);

    await expect(Page({ searchParams: Promise.resolve({ business: BUSINESS }) })).rejects.toThrow(
      "NEXT_NOT_FOUND",
    );
  });

  it("names the business and points every child at it", async () => {
    await renderPage({ business: BUSINESS, meta: "select", sid: "sel-1234567890123456" });

    expect(screen.getByRole("heading", { name: /Kape Cebu/ })).toBeInTheDocument();
    expect(screen.getByTestId("card")).toHaveTextContent(`${BUSINESS}|sel-1234567890123456|select`);
    expect(screen.getByTestId("composer")).toHaveTextContent(BUSINESS);
    expect(mocks.loadIntegrationView).toHaveBeenCalledWith({ businessId: BUSINESS, canManage: true });
    expect(mocks.loadPublishView).toHaveBeenCalledWith({ businessId: BUSINESS, canManage: true });
    // The parked selection is bound to the admin who started the flow.
    expect(mocks.listSelectable).toHaveBeenCalledWith({
      selectionId: "sel-1234567890123456",
      businessId: BUSINESS,
      userId: ADMIN,
    });
  });

  it("shows the read-only support role the figures but no controls and no Page picker", async () => {
    mocks.resolveAdminContext.mockResolvedValue({ userId: ADMIN, displayName: "S", role: "support" });

    await renderPage({ business: BUSINESS, sid: "sel-1234567890123456" });

    expect(mocks.loadIntegrationView).toHaveBeenCalledWith({ businessId: BUSINESS, canManage: false });
    expect(mocks.loadPublishView).toHaveBeenCalledWith({ businessId: BUSINESS, canManage: false });
    expect(mocks.listSelectable).not.toHaveBeenCalled();
    expect(screen.getByTestId("card")).toHaveTextContent(`${BUSINESS}|no-sid|`);
  });
});
