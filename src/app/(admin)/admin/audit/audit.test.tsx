import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  resolveAdminContext: vi.fn(),
  listAuditLog: vi.fn(),
  screen: vi.fn(),
}));

vi.mock("@/features/admin/access", () => ({ resolveAdminContext: mocks.resolveAdminContext }));
vi.mock("@/features/admin/audit-log", () => ({ listAuditLog: mocks.listAuditLog }));
vi.mock("@/features/admin/audit-screen", () => ({
  AdminAuditScreen: (props: unknown) => {
    mocks.screen(props);
    return null;
  },
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

import AdminAuditPage from "./page";

const BUSINESS = "22222222-2222-4222-8222-222222222222";
const PAGE = { items: [], nextCursor: null };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveAdminContext.mockResolvedValue({ userId: "admin-1", displayName: "Admin", role: "support" });
  mocks.listAuditLog.mockResolvedValue(PAGE);
});

describe("AdminAuditPage", () => {
  it("stays behind the admin gate and reads nothing for a non-admin", async () => {
    mocks.resolveAdminContext.mockResolvedValue(null);

    await expect(AdminAuditPage({})).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.listAuditLog).not.toHaveBeenCalled();
  });

  it("reads the newest page with no filters by default", async () => {
    render(await AdminAuditPage({}));

    expect(mocks.listAuditLog).toHaveBeenCalledWith(
      { actionPrefix: null, businessId: null, actorId: null },
      undefined,
    );
    expect(mocks.screen).toHaveBeenCalledWith({
      page: PAGE,
      filters: { actionPrefix: null, businessId: null, actorId: null },
      invalid: [],
      hasCursor: false,
    });
  });

  it("passes validated filters and the cursor from searchParams", async () => {
    render(
      await AdminAuditPage({
        searchParams: Promise.resolve({ action: "receipt.", business: BUSINESS, cursor: "CURSOR" }),
      }),
    );

    expect(mocks.listAuditLog).toHaveBeenCalledWith(
      { actionPrefix: "receipt.", businessId: BUSINESS, actorId: null },
      "CURSOR",
    );
    expect(mocks.screen).toHaveBeenCalledWith(expect.objectContaining({ hasCursor: true }));
  });

  it("drops a malformed filter and tells the screen which one", async () => {
    render(await AdminAuditPage({ searchParams: Promise.resolve({ actor: "not-a-uuid" }) }));

    expect(mocks.listAuditLog).toHaveBeenCalledWith(
      { actionPrefix: null, businessId: null, actorId: null },
      undefined,
    );
    expect(mocks.screen).toHaveBeenCalledWith(expect.objectContaining({ invalid: ["actor"] }));
  });

  it("hands the screen null when the read failed, rather than an empty page", async () => {
    mocks.listAuditLog.mockResolvedValue(null);

    render(await AdminAuditPage({}));

    expect(mocks.screen).toHaveBeenCalledWith(expect.objectContaining({ page: null }));
  });
});
