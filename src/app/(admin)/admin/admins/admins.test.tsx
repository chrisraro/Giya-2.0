import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import AdminAdminsPage from "./page";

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

describe("AdminAdminsPage", () => {
  it("renders the admin roster heading", async () => {
    render(await AdminAdminsPage());

    expect(screen.getByText("Platform Admin Roster")).toBeDefined();
  });

  // The screen used to list a hard-coded "Primary Super Admin" account and a
  // "LAST_SUPER_ADMIN Protected" badge; neither was read from platform_admins.
  it("says the screen is not built yet instead of showing a made-up roster", async () => {
    render(await AdminAdminsPage());

    expect(screen.getByText(/not built yet/i)).toBeDefined();
    expect(screen.queryByText("Primary Super Admin")).toBeNull();
    expect(screen.queryByText("LAST_SUPER_ADMIN Protected")).toBeNull();
  });

  it("stays behind the admin gate", async () => {
    mocks.resolveAdminContext.mockResolvedValue(null);

    await expect(AdminAdminsPage()).rejects.toThrow("NEXT_NOT_FOUND");
  });
});
