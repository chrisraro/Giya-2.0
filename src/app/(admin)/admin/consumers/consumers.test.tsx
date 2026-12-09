import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import AdminConsumersPage from "./page";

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

describe("AdminConsumersPage", () => {
  it("renders the consumer management heading", async () => {
    render(await AdminConsumersPage());

    expect(screen.getByText("Consumer Management")).toBeDefined();
  });

  // The screen used to render a hard-coded "Sample Consumer" row with a Suspend
  // button wired to nothing, which reads as real data to an admin.
  it("says the screen is not built yet instead of showing made-up consumers", async () => {
    render(await AdminConsumersPage());

    expect(screen.getByText(/not built yet/i)).toBeDefined();
    expect(screen.queryByText("Sample Consumer")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("stays behind the admin gate", async () => {
    mocks.resolveAdminContext.mockResolvedValue(null);

    await expect(AdminConsumersPage()).rejects.toThrow("NEXT_NOT_FOUND");
  });
});
