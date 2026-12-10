import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

// /business/qr. Two things are pinned here: the page is gated on a role (it
// used to sit outside the (portal) group, so neither the layout's membership
// and suspension gates nor any role check ran), and the QR it shows encodes
// the shop's own public link.

class RedirectError extends Error {
  constructor(public readonly to: string) {
    super(`NEXT_REDIRECT:${to}`);
  }
}

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new RedirectError(to);
  },
}));

const mocks = vi.hoisted(() => ({ resolveStaffContext: vi.fn() }));

vi.mock("@/features/businesses/server/resolve-owner-business", () => ({
  resolveStaffContext: mocks.resolveStaffContext,
}));

// Used only when NEXT_PUBLIC_APP_URL is unset: the page falls back to the host
// the request came in on.
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "portal.example.test", "x-forwarded-proto": "https" }),
}));

vi.mock("qrcode.react", () => ({
  QRCodeSVG: ({ value }: { value: string }) => <svg data-testid="qr" data-value={value} />,
}));

const QrHubPage = (await import("./page")).default;

const CONTEXT = {
  userId: "owner-1",
  businessId: "biz-1",
  businessName: "Star Cafe",
  businessSlug: "star-cafe",
  businessStatus: "active",
  role: "owner" as const,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveStaffContext.mockResolvedValue(CONTEXT);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("who may open the QR hub", () => {
  it("CRITICAL: redirects a caller the role gate refuses instead of rendering", async () => {
    // Null covers a cashier, a suspended business and a non-member alike.
    mocks.resolveStaffContext.mockResolvedValue(null);

    await expect(QrHubPage()).rejects.toThrow("NEXT_REDIRECT:/business/dashboard");
  });

  it("asks for owner, manager and marketing, and not the cashier role", async () => {
    await QrHubPage();

    expect(mocks.resolveStaffContext).toHaveBeenCalledWith(["owner", "manager", "marketing"]);
  });
});

describe("QrHubPage", () => {
  it("renders merchant QR code hub", async () => {
    render(await QrHubPage());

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

  it("CRITICAL: renders a QR that encodes that same link, not just its text", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.test/");

    render(await QrHubPage());

    expect(screen.getByTestId("qr")).toHaveAttribute(
      "data-value",
      "https://app.example.test/b/star-cafe",
    );
  });

  it("falls back to the request host when no app URL is configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");

    render(await QrHubPage());

    expect(screen.getByText("https://portal.example.test/b/star-cafe")).toBeDefined();
  });

  it("offers exactly one button, and it prints", async () => {
    // This screen once carried buttons that did nothing. Print is the only one
    // it has earned.
    render(await QrHubPage());

    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAccessibleName("Print QR code");
  });
});
