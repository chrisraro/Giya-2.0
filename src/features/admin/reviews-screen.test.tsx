import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ moderateReviewAction: vi.fn(), refresh: vi.fn() }));

vi.mock("./reviews-actions", () => ({ moderateReviewAction: mocks.moderateReviewAction }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));

import type { AdminReviewItem } from "./reviews";
import { AdminReviewsScreen } from "./reviews-screen";

function item(overrides: Partial<AdminReviewItem> = {}): AdminReviewItem {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    businessId: "b-1",
    businessName: "Kape Bicolandia",
    authorName: "Ana Santos",
    rating: 1,
    comment: "Scam ito",
    status: "published",
    reportReason: null,
    reportedAt: null,
    removedReason: null,
    removedAt: null,
    replyText: null,
    createdAt: "2026-12-01T00:00:00+00:00",
    ...overrides,
  };
}

const REASON = "Abusive language toward staff";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.moderateReviewAction.mockResolvedValue({ ok: true, message: "The review is hidden." });
});

describe("AdminReviewsScreen", () => {
  it("shows the report, the reason for it and both decisions on a reported review", () => {
    render(
      <AdminReviewsScreen
        items={[item({ reportReason: "Not our customer", reportedAt: "2026-12-05T00:00:00+00:00" })]}
        reportedCount={1}
        canAct
      />,
    );

    expect(screen.getByText("1 reported review is waiting for a decision.")).toBeInTheDocument();
    expect(screen.getByText("Not our customer")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hide review" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Keep visible, close report" })).toBeEnabled();
  });

  it("hides only after a reason is typed, and sends the action with it", async () => {
    render(<AdminReviewsScreen items={[item()]} reportedCount={0} canAct />);

    fireEvent.click(screen.getByRole("button", { name: "Hide review" }));
    const confirm = screen.getByRole("button", { name: "Confirm: hide review" });
    expect(confirm).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Why are you doing this? Required."), { target: { value: REASON } });
    fireEvent.click(confirm);

    await waitFor(() =>
      expect(mocks.moderateReviewAction).toHaveBeenCalledWith({
        reviewId: "11111111-1111-4111-8111-111111111111",
        action: "hide",
        reason: REASON,
      }),
    );
    expect(await screen.findByRole("status")).toHaveTextContent("The review is hidden.");
    expect(mocks.refresh).toHaveBeenCalled();
  });

  it("offers only Restore on a hidden review, with the reason it was hidden", () => {
    render(
      <AdminReviewsScreen
        items={[item({ status: "removed", removedReason: "Abusive", removedAt: "2026-12-06T00:00:00+00:00" })]}
        reportedCount={0}
        canAct
      />,
    );

    const card = screen.getByRole("listitem");
    expect(within(card).getByText("Hidden")).toBeInTheDocument();
    expect(within(card).getByText("Abusive")).toBeInTheDocument();
    expect(within(card).getAllByRole("button").map((button) => button.textContent)).toEqual(["Restore review"]);
  });

  it("shows support the controls, disabled, with the reason", () => {
    render(<AdminReviewsScreen items={[item()]} reportedCount={0} canAct={false} />);

    expect(screen.getByRole("button", { name: "Hide review" })).toBeDisabled();
    expect(screen.getByText(/read-only/)).toBeInTheDocument();
  });

  it("shows a refusal inside the reason box", async () => {
    mocks.moderateReviewAction.mockResolvedValue({ ok: false, code: "INVALID_STATE", message: "Already decided." });
    render(<AdminReviewsScreen items={[item()]} reportedCount={0} canAct />);

    fireEvent.click(screen.getByRole("button", { name: "Hide review" }));
    fireEvent.change(screen.getByLabelText("Why are you doing this? Required."), { target: { value: REASON } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm: hide review" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Already decided.");
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("says reviews are not switched on before the migration, instead of an error", () => {
    render(<AdminReviewsScreen items={[]} reportedCount={0} canAct notMigrated />);

    expect(screen.getByText("Reviews are not switched on yet")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
