// @vitest-environment node
//
// The `/admin/audit` reader and its pure helpers. Pinned here: newest first,
// 50 a page with a keyset cursor, the three filters, values that reach a
// PostgREST filter string are validated first, and `before`/`after` leave the
// reader only as a short truncated summary.

import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ env: {}, getServerEnv: () => ({}) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceRoleClient: () => null }));

import type { Database } from "@/lib/supabase/types";

import { listAuditLog } from "./audit-log";
import {
  AUDIT_PAGE_SIZE,
  auditHref,
  decodeAuditCursor,
  encodeAuditCursor,
  formatManilaTime,
  parseAuditFilters,
  summariseChange,
} from "./audit-presenter";
import { createFakeClient } from "./fake-supabase";
import type { FakeOp } from "./fake-supabase";

const ACTOR = "11111111-1111-4111-8111-111111111111";
const BUSINESS = "22222222-2222-4222-8222-222222222222";
const NO_FILTERS = { actionPrefix: null, businessId: null, actorId: null };

function row(index: number): Record<string, unknown> {
  const id = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
  return {
    id,
    created_at: `2026-07-26T12:00:${String(59 - (index % 60)).padStart(2, "0")}.000000+00:00`,
    actor_id: ACTOR,
    actor_kind: "admin",
    actor_role: "super_admin",
    business_id: null,
    action: "consumer.suspended",
    entity_type: "profile",
    entity_id: id,
    before: { is_suspended: false },
    after: { is_suspended: true },
    reason: "ring of duplicate receipts",
  };
}

function world(rows: Array<Record<string, unknown>>) {
  const fake = createFakeClient((op) => {
    if (op.table === "audit_logs") return { data: rows, error: null };
    if (op.table === "profiles") return { data: [{ id: ACTOR, display_name: "Ops Lead" }], error: null };
    return { data: [], error: null };
  });
  return { fake, deps: { supabase: fake.client as SupabaseClient<Database> } };
}

describe("parseAuditFilters", () => {
  it("accepts a dot-namespaced action prefix and two uuids", () => {
    expect(parseAuditFilters({ action: " receipt. ", business: BUSINESS, actor: ACTOR })).toEqual({
      filters: { actionPrefix: "receipt.", businessId: BUSINESS, actorId: ACTOR },
      invalid: [],
    });
  });

  it("treats blank values as no filter", () => {
    expect(parseAuditFilters({ action: "", business: "  " })).toEqual({
      filters: NO_FILTERS,
      invalid: [],
    });
  });

  it("drops a value that is not the right shape and names it", () => {
    expect(parseAuditFilters({ action: "receipt%", business: "not-a-uuid", actor: "1,2" })).toEqual({
      filters: NO_FILTERS,
      invalid: ["action", "business", "actor"],
    });
  });
});

describe("the cursor", () => {
  it("round-trips a created_at and an id", () => {
    const createdAt = "2026-07-26T12:00:00.123456+00:00";
    const id = "00000000-0000-4000-8000-000000000001";
    expect(decodeAuditCursor(encodeAuditCursor(createdAt, id))).toEqual({ createdAt, id });
  });

  it("refuses anything that is not a timestamp and a uuid", () => {
    expect(decodeAuditCursor(undefined)).toBeNull();
    expect(decodeAuditCursor("")).toBeNull();
    expect(decodeAuditCursor("2026-07-26~nope")).toBeNull();
    // An attempt to smuggle a second PostgREST condition through the cursor.
    expect(
      decodeAuditCursor("2026-07-26T12:00:00Z),id.gt.0~00000000-0000-4000-8000-000000000001"),
    ).toBeNull();
  });
});

describe("summariseChange", () => {
  it("is null when there is no before and no after", () => {
    expect(summariseChange(null, null)).toBeNull();
  });

  it("names only the keys that changed", () => {
    expect(
      summariseChange(
        { is_suspended: false, suspended_reason: null, untouched: 1 },
        { is_suspended: true, suspended_reason: "ring", untouched: 1 },
      ),
    ).toBe('is_suspended: false → true; suspended_reason: null → "ring"');
  });

  it("lists what was set when there is no before", () => {
    expect(summariseChange(null, { role: "admin", is_active: true })).toBe(
      'role: "admin"; is_active: true',
    );
  });

  it("truncates a large value and the whole summary", () => {
    const huge = { blob: "x".repeat(5000), other: "y".repeat(5000) };
    const summary = summariseChange(null, huge) ?? "";
    expect(summary.length).toBeLessThanOrEqual(160);
    expect(summary).not.toContain("x".repeat(60));
  });

  it("summarises a non-object value instead of dropping it", () => {
    expect(summariseChange("draft", "active")).toBe('"draft" → "active"');
  });
});

describe("formatManilaTime", () => {
  it("renders UTC as Asia/Manila wall time", () => {
    // 18:30 UTC is 02:30 the next day in Manila (UTC+8, no DST).
    expect(formatManilaTime("2026-07-26T18:30:00.000Z")).toBe("2026-07-27 02:30 PHT");
  });

  it("returns the raw value for an unparseable timestamp", () => {
    expect(formatManilaTime("nope")).toBe("nope");
  });
});

describe("auditHref", () => {
  it("carries the filters and the cursor in searchParams", () => {
    const href = auditHref(
      { actionPrefix: "receipt.", businessId: BUSINESS, actorId: null },
      "CURSOR",
    );
    const url = new URL(href, "https://giya.test");
    expect(url.pathname).toBe("/admin/audit");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      action: "receipt.",
      business: BUSINESS,
      cursor: "CURSOR",
    });
  });

  it("is the bare path with nothing to carry", () => {
    expect(auditHref(NO_FILTERS, null)).toBe("/admin/audit");
  });
});

describe("listAuditLog", () => {
  it("returns null when there is no service-role client", async () => {
    expect(await listAuditLog(NO_FILTERS, undefined)).toBeNull();
  });

  it("reads newest first and asks for one row more than a page", async () => {
    const { fake, deps } = world([row(1)]);

    const page = await listAuditLog(NO_FILTERS, undefined, deps);

    const [read] = fake.opsOn("audit_logs", "select");
    const orders = (read as FakeOp).filters.filter((filter) => filter.method === "order");
    expect(orders.map((order) => order.args)).toEqual([
      ["created_at", { ascending: false }],
      ["id", { ascending: false }],
    ]);
    expect(fake.filterArgs(read as FakeOp, "limit")).toEqual([AUDIT_PAGE_SIZE + 1]);
    expect(fake.filterArgs(read as FakeOp, "or")).toBeUndefined();
    expect(page).toEqual({
      nextCursor: null,
      items: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          createdAt: "2026-07-26T12:00:58.000000+00:00",
          actorId: ACTOR,
          actorKind: "admin",
          actorRole: "super_admin",
          actorName: "Ops Lead",
          businessId: null,
          action: "consumer.suspended",
          entityType: "profile",
          entityId: "00000000-0000-4000-8000-000000000001",
          reason: "ring of duplicate receipts",
          changeSummary: "is_suspended: false → true",
        },
      ],
    });
  });

  it("returns 50 rows and a cursor pointing at the 50th when a 51st exists", async () => {
    const rows = Array.from({ length: AUDIT_PAGE_SIZE + 1 }, (_, index) => row(index + 1));
    const { deps } = world(rows);

    const page = await listAuditLog(NO_FILTERS, undefined, deps);

    expect(page?.items).toHaveLength(AUDIT_PAGE_SIZE);
    const last = rows[AUDIT_PAGE_SIZE - 1] as { created_at: string; id: string };
    expect(decodeAuditCursor(page?.nextCursor ?? undefined)).toEqual({
      createdAt: last.created_at,
      id: last.id,
    });
  });

  it("continues strictly after the cursor row", async () => {
    const { fake, deps } = world([]);
    const createdAt = "2026-07-26T12:00:00.123456+00:00";
    const id = "00000000-0000-4000-8000-000000000050";

    await listAuditLog(NO_FILTERS, encodeAuditCursor(createdAt, id), deps);

    const [read] = fake.opsOn("audit_logs", "select");
    expect(fake.filterArgs(read as FakeOp, "or")).toEqual([
      `created_at.lt."${createdAt}",and(created_at.eq."${createdAt}",id.lt.${id})`,
    ]);
  });

  it("ignores a malformed cursor rather than interpolating it", async () => {
    const { fake, deps } = world([]);

    await listAuditLog(NO_FILTERS, "x),id.gt.0~y", deps);

    const [read] = fake.opsOn("audit_logs", "select");
    expect(fake.filterArgs(read as FakeOp, "or")).toBeUndefined();
  });

  it("applies the action prefix, business and actor filters", async () => {
    const { fake, deps } = world([]);

    await listAuditLog(
      { actionPrefix: "fraud.cooldown_", businessId: BUSINESS, actorId: ACTOR },
      undefined,
      deps,
    );

    const [read] = fake.opsOn("audit_logs", "select");
    // `_` is a LIKE wildcard, so it is escaped: the prefix is a prefix.
    expect(fake.filterArgs(read as FakeOp, "like")).toEqual(["action", "fraud.cooldown\\_%"]);
    const eqs = (read as FakeOp).filters.filter((filter) => filter.method === "eq");
    expect(eqs.map((eq) => eq.args)).toEqual([
      ["business_id", BUSINESS],
      ["actor_id", ACTOR],
    ]);
  });

  it("never selects ip or user_agent", async () => {
    const select = vi.fn();
    const { deps } = world([]);
    const from = deps.supabase.from.bind(deps.supabase);
    (deps.supabase as unknown as { from: unknown }).from = (table: string) => {
      const query = from(table as "audit_logs") as unknown as { select: (columns: string) => unknown };
      const original = query.select.bind(query);
      query.select = (columns: string) => {
        if (table === "audit_logs") select(columns);
        return original(columns);
      };
      return query;
    };

    await listAuditLog(NO_FILTERS, undefined, deps);

    expect(select).toHaveBeenCalledTimes(1);
    expect(select.mock.calls[0]?.[0]).not.toMatch(/\bip\b|user_agent/);
  });

  it("returns null, not an empty page, when the read fails", async () => {
    const fake = createFakeClient(() => ({ data: null, error: { message: "boom" } }));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(
      await listAuditLog(NO_FILTERS, undefined, {
        supabase: fake.client as SupabaseClient<Database>,
      }),
    ).toBeNull();

    spy.mockRestore();
  });
});
