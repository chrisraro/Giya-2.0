import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  resolveAdminContext: vi.fn(),
  searchConsumers: vi.fn(),
  screen: vi.fn(),
}));

vi.mock("@/features/admin/access", () => ({
  resolveAdminContext: mocks.resolveAdminContext,
  canActOnLadder: (role: string) => role === "super_admin" || role === "admin",
}));
vi.mock("@/features/admin/consumers", () => ({ searchConsumers: mocks.searchConsumers }));
vi.mock("@/features/admin/consumers-screen", () => ({
  AdminConsumersScreen: (props: unknown) => {
    mocks.screen(props);
    return null;
  },
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

import AdminConsumersPage from "./page";

const ITEM = {
  profileId: "p-1",
  displayName: "Ana Reyes",
  email: null,
  cityName: null,
  joinedAt: "2026-07-02T00:00:00.000Z",
  isSuspended: false,
  suspendedReason: null,
  pointsBusinesses: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveAdminContext.mockResolvedValue({ userId: "admin-1", displayName: "Admin", role: "admin" });
  mocks.searchConsumers.mockResolvedValue({
    items: [ITEM],
    query: "ana",
    tooShort: false,
    partialEmail: true,
  });
});

describe("AdminConsumersPage", () => {
  it("stays behind the admin gate and reads nothing for a non-admin", async () => {
    mocks.resolveAdminContext.mockResolvedValue(null);

    await expect(AdminConsumersPage({})).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.searchConsumers).not.toHaveBeenCalled();
  });

  it("searches server-side with the q searchParam and renders what was read", async () => {
    render(await AdminConsumersPage({ searchParams: Promise.resolve({ q: "ana" }) }));

    expect(mocks.searchConsumers).toHaveBeenCalledWith("ana");
    expect(mocks.screen).toHaveBeenCalledWith({
      items: [ITEM],
      query: "ana",
      tooShort: false,
      partialEmail: true,
      canAct: true,
      unavailable: false,
    });
  });

  it("gives a support admin the list with canAct false", async () => {
    mocks.resolveAdminContext.mockResolvedValue({ userId: "s-1", displayName: "S", role: "support" });

    render(await AdminConsumersPage({}));

    expect(mocks.screen).toHaveBeenCalledWith(expect.objectContaining({ canAct: false }));
  });

  it("marks the screen unavailable when the read failed, rather than empty", async () => {
    mocks.searchConsumers.mockResolvedValue(null);

    render(await AdminConsumersPage({}));

    expect(mocks.screen).toHaveBeenCalledWith(
      expect.objectContaining({ items: [], unavailable: true }),
    );
  });

  it("ignores a repeated q param instead of passing an array down", async () => {
    render(await AdminConsumersPage({ searchParams: Promise.resolve({ q: ["a", "b"] }) }));

    expect(mocks.searchConsumers).toHaveBeenCalledWith(undefined);
  });
});
