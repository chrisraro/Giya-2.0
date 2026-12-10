import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/business/dashboard" }));

import { Sidebar } from "./sidebar";
import { KpiCard } from "./kpi-card";
import { BarChart } from "./bar-chart";
import { VerificationBanner } from "./verification-banner";
import type { DashboardKpi } from "@/features/analytics/types";

describe("Sidebar", () => {
  it("renders the nav items with accessible names", () => {
    render(<Sidebar mobileOpen={false} onMobileClose={() => {}} />);
    for (const label of [
      "Dashboard",
      "Receipts",
      "Campaigns",
      "Menu",
      "Customers",
      "Rewards",
      "Staff",
      "Settings",
    ]) {
      expect(screen.getByRole("link", { name: label })).toBeInTheDocument();
    }
  });

  // Onboarding spec phase 1: a cashier's portal is the redeem scanner and
  // nothing else, so the rail must not list screens they cannot use.
  it("shows a cashier only Redeem", () => {
    render(<Sidebar mobileOpen={false} onMobileClose={() => {}} role="staff" />);
    expect(screen.getByRole("link", { name: "Redeem" })).toBeInTheDocument();
    for (const label of ["Dashboard", "Receipts", "Campaigns", "Customers", "Staff", "Settings"]) {
      expect(screen.queryByRole("link", { name: label })).not.toBeInTheDocument();
    }
  });

  // /business/qr and /business/templates each redirect a role outside their
  // own list back to the dashboard, so the rail offers them to exactly the
  // roles those pages admit (QR_HUB_ROLES, RECEIPT_TEMPLATE_ROLES).
  it("offers QR codes and Receipt templates to an owner and a manager", () => {
    for (const role of ["owner", "manager"]) {
      const { unmount } = render(<Sidebar mobileOpen={false} onMobileClose={() => {}} role={role} />);
      expect(screen.getByRole("link", { name: "QR codes" })).toHaveAttribute("href", "/business/qr");
      expect(screen.getByRole("link", { name: "Receipt templates" })).toHaveAttribute(
        "href",
        "/business/templates",
      );
      unmount();
    }
  });

  it("offers marketing QR codes but not Receipt templates", () => {
    render(<Sidebar mobileOpen={false} onMobileClose={() => {}} role="marketing" />);
    expect(screen.getByRole("link", { name: "QR codes" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Receipt templates" })).not.toBeInTheDocument();
    // The rest of a marketing member's rail is untouched.
    expect(screen.getByRole("link", { name: "Campaigns" })).toBeInTheDocument();
  });

  it("offers neither to a cashier, nor when the role is not known", () => {
    for (const role of ["staff", null]) {
      const { unmount } = render(<Sidebar mobileOpen={false} onMobileClose={() => {}} role={role} />);
      expect(screen.queryByRole("link", { name: "QR codes" })).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Receipt templates" })).not.toBeInTheDocument();
      unmount();
    }
  });

  // /business/reviews admits owner and manager (REVIEWS_PORTAL_ROLES): a reply
  // is the shop speaking in public.
  it("offers Reviews to an owner and a manager, and to nobody else", () => {
    for (const role of ["owner", "manager"]) {
      const { unmount } = render(<Sidebar mobileOpen={false} onMobileClose={() => {}} role={role} />);
      expect(screen.getByRole("link", { name: "Reviews" })).toHaveAttribute("href", "/business/reviews");
      unmount();
    }
    for (const role of ["marketing", "staff", null]) {
      const { unmount } = render(<Sidebar mobileOpen={false} onMobileClose={() => {}} role={role} />);
      expect(screen.queryByRole("link", { name: "Reviews" })).not.toBeInTheDocument();
      unmount();
    }
  });

  it("lists the same role-gated entries in the mobile drawer", () => {
    render(<Sidebar mobileOpen onMobileClose={() => {}} role="owner" />);
    // Desktop rail and drawer both render in jsdom (the breakpoint is CSS).
    expect(screen.getAllByRole("link", { name: "QR codes" })).toHaveLength(2);
    expect(screen.getAllByRole("link", { name: "Receipt templates" })).toHaveLength(2);
  });

  it("badges the Receipts entry with the pending review count", () => {
    render(<Sidebar mobileOpen={false} onMobileClose={() => {}} pendingReviewCount={4} />);

    const receipts = screen.getByRole("link", { name: /Receipts/ });
    expect(receipts).toHaveAttribute("href", "/business/receipts");
    // The visible glyph is a bare number; the accessible name says what it counts.
    expect(receipts).toHaveAccessibleName("Receipts4 receipts waiting for review");
  });

  it("caps the badge rather than letting a backlog break the rail", () => {
    render(<Sidebar mobileOpen={false} onMobileClose={() => {}} pendingReviewCount={140} />);
    expect(screen.getByText("99+")).toBeInTheDocument();
  });

  it("shows no badge at all when nothing is waiting, which is the steady state", () => {
    render(<Sidebar mobileOpen={false} onMobileClose={() => {}} pendingReviewCount={0} />);
    expect(screen.getByRole("link", { name: "Receipts" })).toBeInTheDocument();
    expect(screen.queryByText(/receipts waiting for review/)).not.toBeInTheDocument();
  });

  // Null is "the count could not be read", which the portal layout passes
  // through rather than flattening to 0. No badge is the right rendering: a
  // badge is a number people act on, so a wrong one is worse than none, and
  // the queue screen is the surface that explains the failure.
  it("shows no badge when the pending count could not be read", () => {
    render(<Sidebar mobileOpen={false} onMobileClose={() => {}} pendingReviewCount={null} />);
    expect(screen.getByRole("link", { name: "Receipts" })).toBeInTheDocument();
    expect(screen.queryByText(/receipts waiting for review/)).not.toBeInTheDocument();
    expect(screen.queryByText("0")).not.toBeInTheDocument();
  });
});

describe("KpiCard", () => {
  const measured: DashboardKpi = {
    label: "Visits, last 7 days",
    value: "12",
    delta: { text: "+20% vs previous 7 days", tone: "trend" },
  };

  const unmeasurable: DashboardKpi = {
    label: "Visits, last 7 days",
    value: "0",
    delta: { text: "No comparison yet", tone: "muted" },
  };

  it("renders label, value and delta", () => {
    render(<KpiCard kpi={measured} />);
    expect(screen.getByText("Visits, last 7 days")).toBeInTheDocument();
    expect(screen.getByText("12")).toBeInTheDocument();
    expect(screen.getByText("+20% vs previous 7 days")).toBeInTheDocument();
  });

  // A measured change earns the accent. "No comparison yet" is not a
  // measurement and must not be dressed as one, or the accent stops meaning
  // anything at all.
  it("accents a measured change and keeps an absent one calm", () => {
    const { rerender } = render(<KpiCard kpi={measured} />);
    expect(screen.getByText("+20% vs previous 7 days")).toHaveClass("text-secondary");

    rerender(<KpiCard kpi={unmeasurable} />);
    const calm = screen.getByText("No comparison yet");
    expect(calm).toHaveClass("text-on-surface-variant");
    expect(calm).not.toHaveClass("text-secondary");
  });
});

describe("BarChart", () => {
  it('renders role="img" with an aria-label', () => {
    render(
      <BarChart
        data={[
          { day: "Mon", value: 3 },
          { day: "Tue", value: 7 },
        ]}
        ariaLabel="Visits per day for the last 7 days, highest Tuesday"
      />,
    );
    expect(
      screen.getByRole("img", { name: "Visits per day for the last 7 days, highest Tuesday" }),
    ).toBeInTheDocument();
  });

  // A week of zeros is the correct picture of a merchant's first week. The
  // chart must draw it rather than divide by zero or collapse.
  it("renders a full week of zero bars without breaking", () => {
    render(
      <BarChart
        data={["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((day) => ({ day, value: 0 }))}
        ariaLabel="Visits per day for the last 7 days, no visits recorded yet"
      />,
    );
    expect(
      screen.getByRole("img", { name: "Visits per day for the last 7 days, no visits recorded yet" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Sun")).toBeInTheDocument();
  });
});

// The banner is the only thing on the dashboard that makes a claim about where
// a merchant stands with Giya, and it has now been wrong twice in opposite
// directions: first claiming "your documents are under review" when nothing had
// been submitted and no reviewer existed, then claiming submission was not open
// after migration 0033 opened it.
//
// The fix both times was the same, and these tests are what pins it: this
// component OWNS NO COPY. It renders the sentence it is handed by
// `activationBannerCopy` (src/features/businesses/activation/presenter.ts),
// which is computed from facts read that request and is tested there. There is
// no status-to-copy table here to go stale, and these tests assert that by
// passing sentences the component has never heard of.
describe("VerificationBanner", () => {
  it("renders the sentence it is given, whatever it is", () => {
    render(<VerificationBanner copy={{ tone: "info", message: "Anything at all." }} />);

    expect(screen.getByRole("status")).toHaveTextContent("Anything at all.");
  });

  it("renders nothing when there is nothing true to say", () => {
    const { container } = render(<VerificationBanner copy={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("uses the error tone for a warning and the secondary tone otherwise", () => {
    const { container: warn } = render(
      <VerificationBanner copy={{ tone: "warning", message: "Something is missing." }} />,
    );
    expect(warn.firstElementChild?.className).toContain("bg-error-container");

    const { container: info } = render(
      <VerificationBanner copy={{ tone: "info", message: "Under review." }} />,
    );
    expect(info.firstElementChild?.className).toContain("bg-secondary-container");
  });

  it("hides itself when dismissed", () => {
    render(<VerificationBanner copy={{ tone: "info", message: "Under review." }} />);

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
