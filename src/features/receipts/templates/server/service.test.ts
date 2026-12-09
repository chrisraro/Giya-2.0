import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  listReceiptTemplates: vi.fn(),
  listMerchantAliases: vi.fn(),
}));

vi.mock("./repo", () => ({
  listReceiptTemplates: mocks.listReceiptTemplates,
  listMerchantAliases: mocks.listMerchantAliases,
}));

const { loadTemplateOverview, templateStatus } = await import("./service");

const TEMPLATE_ROW = {
  id: "t1",
  name: "Main branch POS",
  source_kind: "pos",
  version: 3,
  is_active: true,
  validated_at: "2026-11-02T03:00:00.000Z",
  updated_at: "2026-11-02T03:00:00.000Z",
  parse_config: {
    merchant_aliases: ["KAPE DIARIA", "KD FOODS INC"],
    date_formats: ["MM/DD/YYYY"],
    total_keywords: ["AMOUNT DUE"],
    receipt_no_regex: "OR#\\s*(\\d+)",
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listReceiptTemplates.mockResolvedValue([]);
  mocks.listMerchantAliases.mockResolvedValue([]);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("templateStatus", () => {
  it("reads a retired template as retired even when it once passed its test", () => {
    expect(templateStatus({ is_active: false, validated_at: "2026-11-02T03:00:00.000Z" })).toBe(
      "retired",
    );
  });

  it("reads an active but untested template as not in use", () => {
    // Doc 36: the pipeline only loads templates with a validated_at, so an
    // untested one is not reading anybody's receipts yet.
    expect(templateStatus({ is_active: true, validated_at: null })).toBe("untested");
  });

  it("reads an active, validated template as in use", () => {
    expect(templateStatus({ is_active: true, validated_at: "2026-11-02T03:00:00.000Z" })).toBe(
      "in_use",
    );
  });
});

describe("loadTemplateOverview", () => {
  it("asks only for the business it was handed", async () => {
    await loadTemplateOverview("biz-1");

    expect(mocks.listReceiptTemplates).toHaveBeenCalledWith("biz-1");
    expect(mocks.listMerchantAliases).toHaveBeenCalledWith("biz-1");
  });

  it("maps a stored template to what the screen shows", async () => {
    mocks.listReceiptTemplates.mockResolvedValue([TEMPLATE_ROW]);

    const result = await loadTemplateOverview("biz-1");

    expect(result).toEqual({
      ok: true,
      data: {
        templates: [
          {
            id: "t1",
            name: "Main branch POS",
            sourceKind: "pos",
            version: 3,
            status: "in_use",
            updatedAt: "2026-11-02T03:00:00.000Z",
            merchantAliases: ["KAPE DIARIA", "KD FOODS INC"],
            dateFormats: ["MM/DD/YYYY"],
            totalKeywords: ["AMOUNT DUE"],
            receiptNoRegex: "OR#\\s*(\\d+)",
          },
        ],
        learnedAliases: [],
      },
    });
  });

  it("shows nothing for hints that are missing or malformed, never a default", async () => {
    // parse_config is staff-authored jsonb. A hint that is absent or the wrong
    // shape is rendered as absent; inventing a placeholder is exactly what the
    // screen this replaced did.
    mocks.listReceiptTemplates.mockResolvedValue([
      {
        ...TEMPLATE_ROW,
        parse_config: { merchant_aliases: "KAPE", date_formats: [1, "", "DD-MM-YYYY"], receipt_no_regex: 7 },
      },
      { ...TEMPLATE_ROW, id: "t2", parse_config: null },
    ]);

    const result = await loadTemplateOverview("biz-1");
    if (!result.ok) throw new Error("expected the overview to load");

    expect(result.data.templates[0]).toMatchObject({
      merchantAliases: [],
      dateFormats: ["DD-MM-YYYY"],
      totalKeywords: [],
      receiptNoRegex: null,
    });
    expect(result.data.templates[1]).toMatchObject({
      merchantAliases: [],
      dateFormats: [],
      totalKeywords: [],
      receiptNoRegex: null,
    });
  });

  it("returns the aliases the review queue has learned, with where they came from", async () => {
    mocks.listMerchantAliases.mockResolvedValue([
      { id: "a1", alias: "KD FOODS INC", source: "learned", created_at: "2026-11-05T01:00:00.000Z" },
    ]);

    const result = await loadTemplateOverview("biz-1");
    if (!result.ok) throw new Error("expected the overview to load");

    expect(result.data.learnedAliases).toEqual([
      { id: "a1", alias: "KD FOODS INC", source: "learned", createdAt: "2026-11-05T01:00:00.000Z" },
    ]);
  });

  it("answers ok:false when a read fails, so the page cannot render an empty state for an outage", async () => {
    mocks.listReceiptTemplates.mockRejectedValue(new Error("listReceiptTemplates: read failed"));

    await expect(loadTemplateOverview("biz-1")).resolves.toEqual({ ok: false });
  });
});
