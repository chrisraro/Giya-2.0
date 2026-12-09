import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import AdminAuditPage from "./page";

const mocks = vi.hoisted(() => ({ resolveAdminContext: vi.fn() }));

vi.mock("@/features/admin/access", () => ({ resolveAdminContext: mocks.resolveAdminContext }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

beforeEach(() => {
  mocks.resolveAdminContext.mockResolvedValue({ userId: "admin-1", displayName: "Admin", role: "super_admin" });
});

describe("AdminAuditPage", () => {
  it("renders the audit log heading", async () => {
    render(await AdminAuditPage());

    expect(screen.getByText("System Audit Logs")).toBeDefined();
  });

  // The screen used to print one invented "job.health_check" row stamped with
  // the time of the page render: a fabricated entry in what claims to be an
  // immutable audit trail.
  it("says the screen is not built yet instead of showing an invented audit row", async () => {
    render(await AdminAuditPage());

    expect(screen.getByText(/not built yet/i)).toBeDefined();
    expect(screen.queryByText("job.health_check")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("stays behind the admin gate", async () => {
    mocks.resolveAdminContext.mockResolvedValue(null);

    await expect(AdminAuditPage()).rejects.toThrow("NEXT_NOT_FOUND");
  });
});
