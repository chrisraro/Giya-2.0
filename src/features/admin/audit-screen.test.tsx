import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AdminAuditScreen } from "./audit-screen";
import type { AuditLogItem } from "./types";

const BUSINESS = "22222222-2222-4222-8222-222222222222";
const NO_FILTERS = { actionPrefix: null, businessId: null, actorId: null };

const ROW: AuditLogItem = {
  id: "00000000-0000-4000-8000-000000000001",
  createdAt: "2026-07-26T18:30:00.000Z",
  actorId: "11111111-1111-4111-8111-111111111111",
  actorKind: "admin",
  actorRole: "super_admin",
  actorName: "Ops Lead",
  businessId: null,
  action: "consumer.suspended",
  entityType: "profile",
  entityId: "33333333-3333-4333-8333-333333333333",
  reason: "ring of duplicate receipts",
  changeSummary: "is_suspended: false → true",
};

const WORKER_ROW: AuditLogItem = {
  ...ROW,
  id: "00000000-0000-4000-8000-000000000002",
  actorId: null,
  actorKind: "worker",
  actorRole: null,
  actorName: null,
  action: "job.replayed",
  reason: null,
  changeSummary: null,
};

describe("AdminAuditScreen", () => {
  it("renders time in Asia/Manila, actor, action, entity, reason and a change summary", () => {
    render(
      <AdminAuditScreen
        page={{ items: [ROW], nextCursor: null }}
        filters={NO_FILTERS}
        invalid={[]}
        hasCursor={false}
      />,
    );

    const cells = within(screen.getAllByRole("row")[1] as HTMLElement);
    expect(cells.getByText("2026-07-27 02:30 PHT")).toBeInTheDocument();
    expect(cells.getByText("Ops Lead")).toBeInTheDocument();
    expect(cells.getByText("admin · super_admin")).toBeInTheDocument();
    expect(cells.getByText("consumer.suspended")).toBeInTheDocument();
    expect(cells.getByText("profile")).toBeInTheDocument();
    expect(cells.getByText("ring of duplicate receipts")).toBeInTheDocument();
    expect(cells.getByText("is_suspended: false → true")).toBeInTheDocument();
  });

  it("names an automatic actor instead of leaving the cell blank", () => {
    render(
      <AdminAuditScreen
        page={{ items: [WORKER_ROW], nextCursor: null }}
        filters={NO_FILTERS}
        invalid={[]}
        hasCursor={false}
      />,
    );

    expect(screen.getByText("Giya (automatic)")).toBeInTheDocument();
    expect(screen.getByText("worker")).toBeInTheDocument();
  });

  it("has no mutation affordance at all", () => {
    render(
      <AdminAuditScreen
        page={{ items: [ROW], nextCursor: null }}
        filters={NO_FILTERS}
        invalid={[]}
        hasCursor={false}
      />,
    );

    // The only button on the page submits the GET filter form.
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.closest("form")).toHaveAttribute("method", "get");
  });

  it("offers a next link that keeps the filters when there is another page", () => {
    render(
      <AdminAuditScreen
        page={{ items: [ROW], nextCursor: "CURSOR" }}
        filters={{ actionPrefix: "receipt.", businessId: BUSINESS, actorId: null }}
        invalid={[]}
        hasCursor={false}
      />,
    );

    const href = screen.getByRole("link", { name: /next/i }).getAttribute("href") ?? "";
    const url = new URL(href, "https://giya.test");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      action: "receipt.",
      business: BUSINESS,
      cursor: "CURSOR",
    });
  });

  it("offers no next link on the last page, and a way back to newest past the first", () => {
    render(
      <AdminAuditScreen
        page={{ items: [ROW], nextCursor: null }}
        filters={NO_FILTERS}
        invalid={[]}
        hasCursor
      />,
    );

    expect(screen.queryByRole("link", { name: /next/i })).toBeNull();
    expect(screen.getByRole("link", { name: /newest/i })).toHaveAttribute("href", "/admin/audit");
  });

  it("prefills the filter form from searchParams", () => {
    render(
      <AdminAuditScreen
        page={{ items: [], nextCursor: null }}
        filters={{ actionPrefix: "receipt.", businessId: BUSINESS, actorId: null }}
        invalid={[]}
        hasCursor={false}
      />,
    );

    expect(screen.getByLabelText(/action starts with/i)).toHaveValue("receipt.");
    expect(screen.getByLabelText(/business id/i)).toHaveValue(BUSINESS);
    expect(screen.getByLabelText(/actor id/i)).toHaveValue("");
  });

  it("says which filter was ignored as malformed", () => {
    render(
      <AdminAuditScreen
        page={{ items: [ROW], nextCursor: null }}
        filters={NO_FILTERS}
        invalid={["business"]}
        hasCursor={false}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(/business/i);
  });

  it("does not read a failed load as an empty log", () => {
    render(<AdminAuditScreen page={null} filters={NO_FILTERS} invalid={[]} hasCursor={false} />);

    expect(screen.getByRole("alert")).toHaveTextContent(/cannot be loaded/i);
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("echoes the filter in the empty state", () => {
    render(
      <AdminAuditScreen
        page={{ items: [], nextCursor: null }}
        filters={{ actionPrefix: "receipt.", businessId: null, actorId: null }}
        invalid={[]}
        hasCursor={false}
      />,
    );

    expect(screen.getByText(/no audit entries match/i)).toBeInTheDocument();
  });
});
