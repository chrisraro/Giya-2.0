import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/service", () => ({ createServiceRoleClient: () => null }));
vi.mock("@/features/businesses/staff/server/service", () => ({ inviteOwner: vi.fn() }));

import { createBusinessWithOwner, slugFor } from "./business-create";

// Onboarding spec 2026-11-10, section 3, route A: an admin creates the
// business and the owner is invited to it. Two writes, no transaction, so the
// second failing must take the first one back.

const INPUT = {
  name: "Kape Isarog",
  businessTypeId: "11111111-1111-4111-8111-111111111111",
  cityId: null,
  ownerEmail: "owner@example.com",
  actorId: "admin-1",
  actorRole: "admin",
};

function harness(
  insertResult: { data: unknown; error: unknown },
  inviteResult: unknown = { ok: true },
  auditError: unknown = null,
) {
  const calls: {
    inserted: Record<string, unknown> | null;
    audits: Record<string, unknown>[];
    deletedId: string | null;
  } = { inserted: null, audits: [], deletedId: null };
  const supabase = {
    from: (table: string) => ({
      insert: (row: Record<string, unknown>) => {
        if (table === "audit_logs") {
          calls.audits.push(row);
          return Promise.resolve({ error: auditError });
        }
        calls.inserted = row;
        return { select: () => ({ single: async () => insertResult }) };
      },
      delete: () => ({
        eq: async (_column: string, id: string) => {
          calls.deletedId = id;
          return { error: null };
        },
      }),
    }),
  };
  const inviteOwner = vi.fn(async () => inviteResult);
  const deps = { supabase, inviteOwner, suffix: () => "abc123" } as never;
  return { calls, inviteOwner, deps };
}

const CREATED = { data: { id: "biz-9", name: "Kape Isarog" }, error: null };

describe("slugFor", () => {
  it("slugifies the name and appends the suffix", () => {
    expect(slugFor("Kape Isarog", "abc123")).toBe("kape-isarog-abc123");
  });

  it("strips accents and punctuation", () => {
    expect(slugFor("Panaderia Pe\u00f1afrancia & Co.", "abc123")).toBe("panaderia-penafrancia-co-abc123");
  });

  it("pads a name too short to make a slug", () => {
    expect(slugFor("A!", "abc123")).toBe("biza-abc123");
  });
});

describe("createBusinessWithOwner", () => {
  it("creates a draft business owned by nobody yet, then invites the owner", async () => {
    const { calls, inviteOwner, deps } = harness(CREATED);

    const outcome = await createBusinessWithOwner(INPUT, deps);

    expect(outcome).toMatchObject({ ok: true, businessId: "biz-9" });
    expect(calls.inserted).toMatchObject({
      name: "Kape Isarog",
      slug: "kape-isarog-abc123",
      status: "draft",
      business_type_id: INPUT.businessTypeId,
      city_id: null,
      created_by: "admin-1",
    });
    expect(inviteOwner).toHaveBeenCalledWith(
      { id: "biz-9", name: "Kape Isarog" },
      { userId: "admin-1", role: "admin" },
      "owner@example.com",
    );
  });

  it("does not invite anyone when the business could not be written", async () => {
    const { inviteOwner, deps } = harness({ data: null, error: { message: "boom" } });

    const outcome = await createBusinessWithOwner(INPUT, deps);

    expect(outcome).toMatchObject({ ok: false, code: "WRITE_FAILED" });
    expect(inviteOwner).not.toHaveBeenCalled();
  });

  it("takes the business back when the owner invite fails", async () => {
    const { calls, deps } = harness(CREATED, { ok: false, message: "Could not send this invite." });

    const outcome = await createBusinessWithOwner(INPUT, deps);

    expect(outcome).toMatchObject({ ok: false, code: "INVITE_FAILED" });
    // A business with no owner and no invite is unreachable by anyone.
    expect(calls.deletedId).toBe("biz-9");
  });

  it("audits the creation as an admin action (golden rule 6)", async () => {
    const { calls, deps } = harness(CREATED);

    await createBusinessWithOwner(INPUT, deps);

    expect(calls.audits[0]).toMatchObject({
      actor_id: "admin-1",
      actor_kind: "admin",
      action: "business.created",
      entity_type: "businesses",
      entity_id: "biz-9",
      business_id: "biz-9",
    });
    // 0022 refuses an admin row with a blank reason.
    expect(String(calls.audits[0]?.reason).trim()).not.toBe("");
  });

  it("takes the business back and invites nobody when the audit row cannot be written", async () => {
    const { calls, inviteOwner, deps } = harness(CREATED, { ok: true }, { message: "audit down" });

    const outcome = await createBusinessWithOwner(INPUT, deps);

    expect(outcome).toMatchObject({ ok: false, code: "WRITE_FAILED" });
    expect(inviteOwner).not.toHaveBeenCalled();
    expect(calls.deletedId).toBe("biz-9");
  });

  it("reports unavailable when there is no service client", async () => {
    const outcome = await createBusinessWithOwner(INPUT, null);
    expect(outcome).toMatchObject({ ok: false, code: "UNAVAILABLE" });
  });
});
