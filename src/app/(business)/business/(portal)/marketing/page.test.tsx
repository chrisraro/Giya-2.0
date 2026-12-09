import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// /business/marketing after 2026-12-10 (doc 42's amendment).
//
// The Facebook panels that used to live here moved to the admin console,
// because the Meta app is unpublished and a merchant cannot complete its
// consent dialog. What a merchant gets now is one honest sentence about who
// handles Facebook, and what these tests pin is that NOTHING on this screen
// reaches the Meta integration any more: a Connect button a merchant can press
// would open a Facebook dialog that refuses them.

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({ resolveStaffContext: vi.fn() }));

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT:${to}`);
  },
}));
vi.mock("@/features/businesses/server/resolve-owner-business", () => ({
  resolveStaffContext: mocks.resolveStaffContext,
}));

const Page = (await import("./page")).default;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveStaffContext.mockResolvedValue({ businessId: "b", userId: "u", role: "marketing" });
});

describe("/business/marketing", () => {
  it("asks for the marketing audience: owner, manager and marketing", async () => {
    render(await Page());

    expect(mocks.resolveStaffContext).toHaveBeenCalledWith(["owner", "manager", "marketing"]);
  });

  it("sends a counter seat back to the dashboard", async () => {
    mocks.resolveStaffContext.mockResolvedValue(null);

    await expect(Page()).rejects.toThrow("NEXT_REDIRECT:/business/dashboard");
  });

  it("says who handles Facebook now, and offers no Facebook control", async () => {
    render(await Page());

    expect(screen.getByRole("heading", { name: "Marketing" })).toBeInTheDocument();
    expect(screen.getByText(/handled for you by the Giya team/i)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByText(/connect/i)).not.toBeInTheDocument();
  });

  it("CRITICAL: imports nothing from the Meta integration", async () => {
    // A static check, because the failure it guards is an import coming back.
    const { readFileSync } = await import("node:fs");
    // Vitest runs from the repo root; `import.meta.url` is not a file URL under jsdom.
    const source = readFileSync("src/app/(business)/business/(portal)/marketing/page.tsx", "utf8");

    expect(source).not.toMatch(/integrations\/meta\/(components|server|actions)/);
  });
});
