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

const NOW = new Date("2026-12-10T08:00:00.000Z");

function harness(
  insertResult: { data: unknown; error: unknown },
  inviteResult: unknown = { ok: true, emailSent: true },
  auditError: unknown = null,
  // What the "did this admin just create this?" read answers. Empty by default.
  recentResult: { data: unknown; error: unknown } = { data: [], error: null },
  options: {
    // What `admin_create_business` (0089) answers, one entry per call; the last
    // entry repeats. Absent means the migration is not applied yet, which is
    // what every test written before it was describing.
    rpc?: Array<{ data: unknown; error: unknown }>;
    deleteError?: unknown;
    suffixes?: string[];
  } = {},
) {
  const calls: {
    inserted: Record<string, unknown> | null;
    audits: Record<string, unknown>[];
    deletedId: string | null;
    recentFilters: Array<[string, string, unknown]>;
    rpcs: Array<{ name: string; args: Record<string, unknown> }>;
  } = { inserted: null, audits: [], deletedId: null, recentFilters: [], rpcs: [] };

  const rpcAnswers = options.rpc ?? [RPC_MISSING];
  const suffixes = [...(options.suffixes ?? [])];

  // The recent-duplicate read: select -> eq/gte filters -> limit, awaited.
  function recentQuery() {
    const chain: Record<string, unknown> = {};
    for (const method of ["eq", "gte", "limit"]) {
      chain[method] = (...args: unknown[]) => {
        if (method !== "limit") calls.recentFilters.push([method, String(args[0]), args[1]]);
        return chain;
      };
    }
    chain.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(recentResult).then(resolve, reject);
    return chain;
  }

  const supabase = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.rpcs.push({ name, args });
      return rpcAnswers[Math.min(calls.rpcs.length, rpcAnswers.length) - 1];
    },
    from: (table: string) => ({
      select: () => recentQuery(),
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
          return { error: options.deleteError ?? null };
        },
      }),
    }),
  };
  const inviteOwner = vi.fn(async () => inviteResult);
  const deps = {
    supabase,
    inviteOwner,
    suffix: () => suffixes.shift() ?? "abc123",
    now: () => NOW,
  } as never;
  return { calls, inviteOwner, deps };
}

const CREATED = { data: { id: "biz-9", name: "Kape Isarog" }, error: null };

// PostgREST's answer for a function that is not in its schema cache: the code
// deployed before 0089 was applied.
const RPC_MISSING = {
  data: null,
  error: { code: "PGRST202", message: "Could not find the function public.admin_create_business" },
};
const RPC_CREATED = {
  data: [{ business_id: "biz-9", business_name: "Kape Isarog" }],
  error: null,
};
const rpcRefusal = (message: string, code = "P0001") => ({ data: null, error: { code, message } });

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
      entity_type: "business",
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

  it("says the invite email went out when it did", async () => {
    const { deps } = harness(CREATED, { ok: true, emailSent: true });

    const outcome = await createBusinessWithOwner(INPUT, deps);

    expect(outcome).toMatchObject({ ok: true, inviteEmailSent: true });
  });

  it("keeps the business and the invite, but says so, when the invite email could not be sent", async () => {
    // Mutant: ignoring emailSent reported plain success and the admin screen
    // said "an invite is on its way". Mutant the other way: treating it as
    // INVITE_FAILED would delete a business whose owner invite row is valid.
    const { calls, deps } = harness(CREATED, { ok: true, emailSent: false });

    const outcome = await createBusinessWithOwner(INPUT, deps);

    expect(outcome).toMatchObject({ ok: true, businessId: "biz-9", inviteEmailSent: false });
    expect(calls.deletedId).toBeNull();
  });

  // No idempotency key reaches a server action, and the slug's random suffix
  // means two submits never collide on anything: a double-click made two draft
  // businesses and two owner invites.
  describe("a repeat of the same create", () => {
    it("refuses when this admin created a business of this name in the last 2 minutes", async () => {
      const { calls, inviteOwner, deps } = harness(CREATED, { ok: true, emailSent: true }, null, {
        data: [{ id: "biz-earlier" }],
        error: null,
      });

      const outcome = await createBusinessWithOwner(INPUT, deps);

      expect(outcome).toMatchObject({ ok: false, code: "DUPLICATE" });
      expect(calls.inserted).toBeNull();
      expect(calls.audits).toHaveLength(0);
      expect(inviteOwner).not.toHaveBeenCalled();
    });

    it("looks for the same name, by the same admin, since two minutes ago - and nothing wider", async () => {
      // Mutant: dropping the created_by filter would stop two admins (or one
      // admin and a self-registering owner) from ever sharing a common name.
      // Mutant: dropping the time bound would forbid the name forever.
      const { calls, deps } = harness(CREATED);

      await createBusinessWithOwner(INPUT, deps);

      expect(calls.recentFilters).toEqual(
        expect.arrayContaining([
          ["eq", "name", "Kape Isarog"],
          ["eq", "created_by", "admin-1"],
          ["gte", "created_at", "2026-12-10T07:58:00.000Z"],
        ]),
      );
    });

    it("creates nothing when it cannot tell whether this is a repeat", async () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      const { calls, inviteOwner, deps } = harness(CREATED, { ok: true, emailSent: true }, null, {
        data: null,
        error: { message: "read down" },
      });

      const outcome = await createBusinessWithOwner(INPUT, deps);

      expect(outcome).toMatchObject({ ok: false, code: "WRITE_FAILED" });
      expect(calls.inserted).toBeNull();
      expect(inviteOwner).not.toHaveBeenCalled();
      spy.mockRestore();
    });
  });

  // 0089: the business and its audit row are written by one SECURITY DEFINER
  // function, in one transaction, behind an advisory lock on (actor, name).
  describe("through admin_create_business (0089)", () => {
    const viaRpc = (
      rpc: Array<{ data: unknown; error: unknown }>,
      inviteResult: unknown = { ok: true, emailSent: true },
      extra: { deleteError?: unknown; suffixes?: string[] } = {},
    ) => harness(CREATED, inviteResult, null, { data: [], error: null }, { rpc, ...extra });

    it("creates the business in one call and then invites the owner", async () => {
      const { calls, inviteOwner, deps } = viaRpc([RPC_CREATED]);

      const outcome = await createBusinessWithOwner(INPUT, deps);

      expect(outcome).toEqual({ ok: true, businessId: "biz-9", inviteEmailSent: true });
      expect(calls.rpcs).toEqual([
        {
          name: "admin_create_business",
          args: {
            p_actor_id: "admin-1",
            p_name: "Kape Isarog",
            p_slug: "kape-isarog-abc123",
            p_business_type_id: INPUT.businessTypeId,
            p_owner_email: "owner@example.com",
          },
        },
      ]);
      // No city is an omitted argument (the function defaults it to null), not
      // an explicit null the generated types would not accept.
      expect(calls.rpcs[0]?.args).not.toHaveProperty("p_city_id");
      // The function wrote both rows; the app must not write them again, and
      // its own read-then-write repeat guard is not consulted.
      expect(calls.inserted).toBeNull();
      expect(calls.audits).toHaveLength(0);
      expect(calls.recentFilters).toHaveLength(0);
      expect(inviteOwner).toHaveBeenCalledWith(
        { id: "biz-9", name: "Kape Isarog" },
        { userId: "admin-1", role: "admin" },
        "owner@example.com",
      );
    });

    it("passes the city when there is one", async () => {
      const { calls, deps } = viaRpc([RPC_CREATED]);

      await createBusinessWithOwner({ ...INPUT, cityId: "22222222-2222-4222-8222-222222222222" }, deps);

      expect(calls.rpcs[0]?.args).toMatchObject({ p_city_id: "22222222-2222-4222-8222-222222222222" });
    });

    it("refuses a repeat the function caught, with the same message as before", async () => {
      const { calls, inviteOwner, deps } = viaRpc([rpcRefusal("DUPLICATE")]);

      const outcome = await createBusinessWithOwner(INPUT, deps);

      expect(outcome).toMatchObject({
        ok: false,
        code: "DUPLICATE",
        message: expect.stringContaining("a moment ago"),
      });
      expect(calls.inserted).toBeNull();
      expect(inviteOwner).not.toHaveBeenCalled();
    });

    it("retries once with a new suffix when the slug is taken", async () => {
      const { calls, deps } = viaRpc([rpcRefusal("SLUG_TAKEN"), RPC_CREATED], undefined, {
        suffixes: ["aaa111", "bbb222"],
      });

      const outcome = await createBusinessWithOwner(INPUT, deps);

      expect(outcome).toMatchObject({ ok: true, businessId: "biz-9" });
      expect(calls.rpcs.map((call) => call.args.p_slug)).toEqual([
        "kape-isarog-aaa111",
        "kape-isarog-bbb222",
      ]);
    });

    it("gives up after the one retry rather than looping on a taken slug", async () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      const { calls, inviteOwner, deps } = viaRpc([rpcRefusal("SLUG_TAKEN")]);

      const outcome = await createBusinessWithOwner(INPUT, deps);

      expect(outcome).toMatchObject({ ok: false, code: "WRITE_FAILED" });
      expect(calls.rpcs).toHaveLength(2);
      expect(inviteOwner).not.toHaveBeenCalled();
      spy.mockRestore();
    });

    it.each([
      ["the actor is not an active admin", rpcRefusal("CREATE_FORBIDDEN", "42501")],
      ["the database is unreachable", rpcRefusal("connection reset", "08006")],
    ])("creates nothing, and does NOT fall back, when %s", async (_label, answer) => {
      // Mutant: treating every RPC error as "not applied yet" would let the
      // unlocked two-write path run exactly when the function said no.
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      const { calls, inviteOwner, deps } = viaRpc([answer]);

      const outcome = await createBusinessWithOwner(INPUT, deps);

      expect(outcome).toMatchObject({ ok: false, code: "WRITE_FAILED" });
      expect(calls.inserted).toBeNull();
      expect(calls.audits).toHaveLength(0);
      expect(inviteOwner).not.toHaveBeenCalled();
      spy.mockRestore();
    });

    it("takes the business back and records that it did when the owner invite fails", async () => {
      // audit_logs is append-only and has no foreign key to businesses, so the
      // `business.created` row the function wrote outlives the delete. Without
      // a second row the trail would assert a business that does not exist.
      const { calls, deps } = viaRpc([RPC_CREATED], { ok: false, message: "Could not send this invite." });

      const outcome = await createBusinessWithOwner(INPUT, deps);

      expect(outcome).toMatchObject({ ok: false, code: "INVITE_FAILED" });
      expect(calls.deletedId).toBe("biz-9");
      expect(calls.audits).toEqual([
        expect.objectContaining({
          actor_id: "admin-1",
          actor_kind: "admin",
          actor_role: "admin",
          business_id: "biz-9",
          action: "business.creation_rolled_back",
          entity_type: "business",
          entity_id: "biz-9",
          after: null,
        }),
      ]);
      expect(String(calls.audits[0]?.reason).trim()).not.toBe("");
    });

    it("does not record a rollback that did not happen", async () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      const { calls, deps } = viaRpc(
        [RPC_CREATED],
        { ok: false, message: "Could not send this invite." },
        { deleteError: { message: "delete down" } },
      );

      const outcome = await createBusinessWithOwner(INPUT, deps);

      expect(outcome).toMatchObject({ ok: false, code: "INVITE_FAILED" });
      // The business is still there, so "rolled back" would be a false entry.
      expect(calls.audits).toHaveLength(0);
      spy.mockRestore();
    });
  });

  // The migration is applied some time after this code deploys. Until then the
  // function does not exist, and the page must behave exactly as it did.
  describe("before 0089 is applied", () => {
    it.each([
      ["PGRST202", "Could not find the function public.admin_create_business in the schema cache"],
      ["42883", "function public.admin_create_business(uuid, text, text, uuid, text, uuid) does not exist"],
    ])("falls back to the two-write path on %s", async (code, message) => {
      const { calls, inviteOwner, deps } = harness(CREATED, { ok: true, emailSent: true }, null, undefined, {
        rpc: [{ data: null, error: { code, message } }],
      });

      const outcome = await createBusinessWithOwner(INPUT, deps);

      expect(outcome).toEqual({ ok: true, businessId: "biz-9", inviteEmailSent: true });
      expect(calls.inserted).toMatchObject({ name: "Kape Isarog", status: "draft" });
      expect(calls.audits[0]).toMatchObject({ action: "business.created", actor_kind: "admin" });
      expect(inviteOwner).toHaveBeenCalledTimes(1);
    });
  });

  it("reports unavailable when there is no service client", async () => {
    const outcome = await createBusinessWithOwner(INPUT, null);
    expect(outcome).toMatchObject({ ok: false, code: "UNAVAILABLE" });
  });
});
