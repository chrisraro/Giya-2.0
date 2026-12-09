import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";

// /business/templates. This screen used to show a hard-coded "GRAND CAFE"
// template, regexes and a dead "Upload Sample Receipt" button to every
// merchant. It now shows what the business really has stored, or says plainly
// that there is nothing yet.

vi.mock("server-only", () => ({}));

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

const mocks = vi.hoisted(() => ({
  resolveStaffContext: vi.fn(),
  loadTemplateOverview: vi.fn(),
}));

vi.mock("@/features/businesses/server/resolve-owner-business", () => ({
  resolveStaffContext: mocks.resolveStaffContext,
}));

vi.mock("@/features/receipts/templates/server/service", () => ({
  loadTemplateOverview: mocks.loadTemplateOverview,
}));

const TemplatesPage = (await import("./page")).default;

const CONTEXT = {
  userId: "owner-1",
  businessId: "biz-1",
  businessName: "Kape Diaria",
  businessSlug: "kape-diaria",
  businessStatus: "active",
  role: "owner" as const,
};

const TEMPLATE = {
  id: "t1",
  name: "Main branch POS",
  sourceKind: "pos",
  version: 3,
  status: "in_use" as const,
  updatedAt: "2026-11-02T03:00:00.000Z",
  merchantAliases: ["KD FOODS INC"],
  dateFormats: ["MM/DD/YYYY"],
  totalKeywords: ["AMOUNT DUE"],
  receiptNoRegex: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveStaffContext.mockResolvedValue(CONTEXT);
  mocks.loadTemplateOverview.mockResolvedValue({
    ok: true,
    data: { templates: [], learnedAliases: [] },
  });
});

describe("who may open receipt templates", () => {
  it("CRITICAL: redirects a caller the role gate refuses and reads nothing", async () => {
    mocks.resolveStaffContext.mockResolvedValue(null);

    await expect(TemplatesPage()).rejects.toThrow("NEXT_REDIRECT:/business/dashboard");
    expect(mocks.loadTemplateOverview).not.toHaveBeenCalled();
  });

  it("asks for owner and manager only (doc 01: manage receipt templates)", async () => {
    await TemplatesPage();

    expect(mocks.resolveStaffContext).toHaveBeenCalledWith(["owner", "manager"]);
  });

  it("CRITICAL: loads the resolved business, never one named by the request", async () => {
    await TemplatesPage();

    expect(mocks.loadTemplateOverview).toHaveBeenCalledWith("biz-1");
  });
});

describe("a business with nothing stored", () => {
  it("says so, and invents no template", async () => {
    render(await TemplatesPage());

    expect(screen.getByText("Receipt Templates")).toBeInTheDocument();
    expect(screen.getByText("No receipt templates yet")).toBeInTheDocument();
    expect(screen.queryByText(/GRAND CAFE/i)).toBeNull();
    expect(screen.queryByText(/TOTAL PHP/i)).toBeNull();
  });

  it("offers no upload button, because nothing behind one exists yet", async () => {
    render(await TemplatesPage());

    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.queryByText("Upload Sample Receipt")).toBeNull();
  });
});

describe("a business with real data", () => {
  it("shows each stored template with its own name, version and state", async () => {
    mocks.loadTemplateOverview.mockResolvedValue({
      ok: true,
      data: {
        templates: [
          TEMPLATE,
          { ...TEMPLATE, id: "t2", name: "Handwritten pad", sourceKind: "handwritten", version: 1, status: "untested", merchantAliases: [], dateFormats: [], totalKeywords: [] },
        ],
        learnedAliases: [],
      },
    });

    render(await TemplatesPage());

    const first = screen.getByRole("listitem", { name: "Main branch POS" });
    expect(within(first).getByText("In use")).toBeInTheDocument();
    expect(within(first).getByText(/Version 3/)).toBeInTheDocument();
    expect(within(first).getByText("KD FOODS INC")).toBeInTheDocument();
    expect(within(first).getByText("AMOUNT DUE")).toBeInTheDocument();

    const second = screen.getByRole("listitem", { name: "Handwritten pad" });
    expect(within(second).getByText("Not tested yet")).toBeInTheDocument();
    expect(screen.queryByText("No receipt templates yet")).toBeNull();
  });

  it("shows the receipt names the review queue has learned", async () => {
    mocks.loadTemplateOverview.mockResolvedValue({
      ok: true,
      data: {
        templates: [],
        learnedAliases: [
          { id: "a1", alias: "KD FOODS INC", source: "learned", createdAt: "2026-11-05T01:00:00.000Z" },
        ],
      },
    });

    render(await TemplatesPage());

    expect(screen.getByText("KD FOODS INC")).toBeInTheDocument();
    expect(screen.getByText(/Learned from a reviewed receipt/)).toBeInTheDocument();
  });
});

describe("when the read fails", () => {
  it("says it could not load rather than claiming there are no templates", async () => {
    mocks.loadTemplateOverview.mockResolvedValue({ ok: false });

    render(await TemplatesPage());

    expect(screen.getByText("Could not load your receipt templates")).toBeInTheDocument();
    expect(screen.queryByText("No receipt templates yet")).toBeNull();
  });
});
