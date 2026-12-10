import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  /** Every chained call, per table, in order. */
  calls: [] as Array<[table: string, method: string, ...args: unknown[]]>,
  result: { data: [] as unknown, error: null as unknown },
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    from: (table: string) => {
      const builder: Record<string, unknown> = {};
      for (const method of ["select", "eq", "is", "order"]) {
        builder[method] = (...args: unknown[]) => {
          mocks.calls.push([table, method, ...args]);
          return builder;
        };
      }
      // Awaiting the builder is how supabase-js runs a list query.
      builder.then = (resolve: (value: unknown) => void) => resolve(mocks.result);
      return builder;
    },
  })),
}));

const { listMerchantAliases, listReceiptTemplates } = await import("./repo");

beforeEach(() => {
  mocks.calls = [];
  mocks.result = { data: [], error: null };
});

function callsTo(method: string) {
  return mocks.calls.filter(([, name]) => name === method).map(([, , ...args]) => args);
}

describe("listReceiptTemplates", () => {
  it("CRITICAL: scopes the read to the caller's business and skips soft-deleted rows", async () => {
    await listReceiptTemplates("biz-1");

    expect(mocks.calls[0]?.[0]).toBe("receipt_templates");
    expect(callsTo("eq")).toContainEqual(["business_id", "biz-1"]);
    expect(callsTo("is")).toContainEqual(["deleted_at", null]);
  });

  it("never selects the layout transcript, the embedding or the sample path", async () => {
    // layout_text and embedding are retrieval internals (0024) and sample_path
    // is a private-bucket object key; a read-only summary screen has no use for
    // any of them, so they never leave the database.
    await listReceiptTemplates("biz-1");

    const columns = String(callsTo("select")[0]?.[0]);
    expect(columns).not.toMatch(/layout_text|embedding|sample_path|\*/);
  });

  it("returns the rows it read", async () => {
    const row = { id: "t1", name: "Main POS" };
    mocks.result = { data: [row], error: null };

    await expect(listReceiptTemplates("biz-1")).resolves.toEqual([row]);
  });

  it("throws on a failed read rather than answering 'no templates'", async () => {
    // An empty list renders as "you have no templates", which would be a lie
    // during an outage.
    mocks.result = { data: null, error: { message: "connection reset" } };

    await expect(listReceiptTemplates("biz-1")).rejects.toThrow("listReceiptTemplates");
  });
});

describe("listMerchantAliases", () => {
  it("CRITICAL: scopes the read to the caller's business", async () => {
    await listMerchantAliases("biz-1");

    expect(mocks.calls[0]?.[0]).toBe("business_merchant_aliases");
    expect(callsTo("eq")).toContainEqual(["business_id", "biz-1"]);
  });

  it("throws on a failed read rather than answering 'no aliases'", async () => {
    mocks.result = { data: null, error: { message: "connection reset" } };

    await expect(listMerchantAliases("biz-1")).rejects.toThrow("listMerchantAliases");
  });
});
