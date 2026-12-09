import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import QrHubPage from "./page";

vi.mock("@/features/businesses/server/portal-context", () => ({
  resolvePortalContext: vi.fn().mockResolvedValue({
    business: { id: "biz-1", name: "Star Cafe", slug: "star-cafe" },
    role: "owner",
  }),
}));

// Used only when NEXT_PUBLIC_APP_URL is unset: the page falls back to the host
// the request came in on.
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "portal.example.test", "x-forwarded-proto": "https" }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("QrHubPage", () => {
  it("renders merchant QR code hub", async () => {
    const page = await QrHubPage();
    render(page);

    expect(screen.getByText("QR Code Hub")).toBeDefined();
    expect(screen.getByText("Storefront QR Code")).toBeDefined();
  });

  // The old link was https://giya.app/q/<slug>. /q/[code] looks the code up in
  // qr_codes, which nothing writes, so every scan fell through to /discover.
  it("points the storefront link at the shop's public page on the configured origin", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.test/");

    render(await QrHubPage());

    expect(screen.getByText("https://app.example.test/b/star-cafe")).toBeDefined();
    expect(screen.queryByText(/\/q\/star-cafe/)).toBeNull();
  });

  it("falls back to the request host when no app URL is configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");

    render(await QrHubPage());

    expect(screen.getByText("https://portal.example.test/b/star-cafe")).toBeDefined();
  });

  it("offers no buttons that do nothing", async () => {
    render(await QrHubPage());

    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
});
