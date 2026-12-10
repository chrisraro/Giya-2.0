import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  resolveAdminContext: vi.fn(),
  listPlatformAdmins: vi.fn(),
  screen: vi.fn(),
}));

vi.mock("@/features/admin/access", () => ({ resolveAdminContext: mocks.resolveAdminContext }));
vi.mock("@/features/admin/admins", () => ({ listPlatformAdmins: mocks.listPlatformAdmins }));
vi.mock("@/features/admin/admins-screen", () => ({
  AdminAdminsScreen: (props: unknown) => {
    mocks.screen(props);
    return null;
  },
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

import AdminAdminsPage from "./page";

const ROSTER = [
  {
    userId: "admin-1",
    displayName: "Root Admin",
    email: "root@example.com",
    role: "super_admin",
    isActive: true,
    addedAt: "2026-07-01T00:00:00.000Z",
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveAdminContext.mockResolvedValue({ userId: "admin-1", displayName: "Root", role: "super_admin" });
  mocks.listPlatformAdmins.mockResolvedValue(ROSTER);
});

describe("AdminAdminsPage", () => {
  it("stays behind the admin gate and reads nothing for a non-admin", async () => {
    mocks.resolveAdminContext.mockResolvedValue(null);

    await expect(AdminAdminsPage()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.listPlatformAdmins).not.toHaveBeenCalled();
  });

  it("renders the roster read from platform_admins, manageable by a super_admin", async () => {
    render(await AdminAdminsPage());

    expect(mocks.screen).toHaveBeenCalledWith({
      items: ROSTER,
      canManage: true,
      selfId: "admin-1",
    });
  });

  it.each(["admin", "support"])("is read-only for a %s", async (role) => {
    mocks.resolveAdminContext.mockResolvedValue({ userId: "a-2", displayName: "A", role });

    render(await AdminAdminsPage());

    expect(mocks.screen).toHaveBeenCalledWith(expect.objectContaining({ canManage: false }));
  });

  it("hands the screen null when the roster could not be read", async () => {
    mocks.listPlatformAdmins.mockResolvedValue(null);

    render(await AdminAdminsPage());

    expect(mocks.screen).toHaveBeenCalledWith(expect.objectContaining({ items: null }));
  });
});
