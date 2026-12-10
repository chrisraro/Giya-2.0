// @vitest-environment node
//
// The `/admin/admins` service (doc 31 section 4.1).
//
// WHAT THIS SUITE IS FOR: only an ACTIVE super_admin, by table truth, can
// change the roster; every change carries a typed reason and lands exactly one
// `actor_kind='admin'` audit row; a change whose audit row cannot be written is
// undone; and the platform can never be left with no active super_admin
// (`LAST_SUPER_ADMIN`), whether the route there is a deactivation or a
// demotion.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ env: {}, getServerEnv: () => ({}) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceRoleClient: () => null }));

import type { Database } from "@/lib/supabase/types";

import {
  addPlatformAdmin,
  changeAdminRole,
  listPlatformAdmins,
  setAdminActive,
} from "./admins";
import { createFakeClient } from "./fake-supabase";
import type { FakeOp, FakeResult } from "./fake-supabase";

const ROOT = "11111111-1111-4111-8111-111111111111";
const SECOND = "22222222-2222-4222-8222-222222222222";
const SUPPORT = "33333333-3333-4333-8333-333333333333";
const NEWCOMER = "44444444-4444-4444-8444-444444444444";
const REASON = "joined the ops team this week, approved by the founder";

interface AdminRow {
  user_id: string;
  role: string;
  is_active: boolean;
  created_at: string;
}

interface WorldOptions {
  admins?: AdminRow[];
  auditError?: { message: string } | null;
  /** What a `platform_admins` update answers, e.g. 0089's trigger refusing. */
  updateError?: { message: string; code?: string } | null;
  /** The account `find_auth_user_by_email` resolves, or null for no match. */
  rpcUser?: { id: string; email: string } | null;
  profiles?: Array<{ id: string; display_name: string }>;
}

function adminRow(user_id: string, role: string, is_active = true): AdminRow {
  return { user_id, role, is_active, created_at: "2026-07-01T00:00:00.000Z" };
}

/**
 * A tiny in-memory `platform_admins`, so the last-super_admin tests exercise
 * the service's real reads and writes against state that actually changes.
 */
function createWorld(options: WorldOptions = {}) {
  const admins: AdminRow[] = (
    options.admins ?? [adminRow(ROOT, "super_admin"), adminRow(SUPPORT, "support")]
  ).map((row) => ({ ...row }));
  const profiles = options.profiles ?? [
    { id: ROOT, display_name: "Root Admin" },
    { id: SECOND, display_name: "Second Admin" },
    { id: SUPPORT, display_name: "Support Person" },
    { id: NEWCOMER, display_name: "New Comer" },
  ];

  function matches(row: Record<string, unknown>, op: FakeOp): boolean {
    return op.filters
      .filter((filter) => filter.method === "eq")
      .every((filter) => row[filter.args[0] as string] === filter.args[1]);
  }

  const respond = (op: FakeOp): FakeResult => {
    if (op.table === "platform_admins") {
      if (op.op === "select") {
        return { data: admins.filter((row) => matches({ ...row }, op)), error: null };
      }
      if (op.op === "insert") {
        admins.push({
          created_at: "2026-07-26T12:00:00.000Z",
          ...(op.values as Omit<AdminRow, "created_at">),
        });
        return { data: null, error: null };
      }
      if (op.op === "update") {
        if (options.updateError != null) return { data: null, error: options.updateError };
        for (const row of admins) {
          if (matches({ ...row }, op)) Object.assign(row, op.values);
        }
        return { data: null, error: null };
      }
      if (op.op === "delete") {
        for (let index = admins.length - 1; index >= 0; index -= 1) {
          if (matches({ ...(admins[index] as AdminRow) }, op)) admins.splice(index, 1);
        }
        return { data: null, error: null };
      }
    }
    if (op.table === "profiles") {
      const ids = op.filters.find((filter) => filter.method === "in")?.args[1] as
        | string[]
        | undefined;
      const rows = profiles.filter((row) => matches(row, op) && (ids?.includes(row.id) ?? true));
      return { data: rows, error: null };
    }
    if (op.table === "audit_logs" && op.op === "insert") {
      return { data: null, error: options.auditError ?? null };
    }
    return { data: [], error: null };
  };

  const fake = createFakeClient(respond, {
    rpc: () => ({
      data: options.rpcUser === undefined || options.rpcUser === null ? [] : [options.rpcUser],
      error: null,
    }),
    emails: { [ROOT]: "root@example.com" },
  });

  return {
    fake,
    admins,
    deps: { supabase: fake.client as SupabaseClient<Database> },
    auditRows: () => fake.opsOn("audit_logs", "insert").map((op) => op.values ?? {}),
    find: (userId: string) => admins.find((row) => row.user_id === userId),
  };
}

const actor = { actorId: ROOT, requestId: "req-1" };

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("listPlatformAdmins", () => {
  it("returns null when there is no service-role client", async () => {
    expect(await listPlatformAdmins()).toBeNull();
  });

  it("lists every admin with name, email, role and active state", async () => {
    const world = createWorld();

    expect(await listPlatformAdmins(world.deps)).toEqual([
      {
        userId: ROOT,
        displayName: "Root Admin",
        email: "root@example.com",
        role: "super_admin",
        isActive: true,
        addedAt: "2026-07-01T00:00:00.000Z",
      },
      {
        userId: SUPPORT,
        displayName: "Support Person",
        email: null,
        role: "support",
        isActive: true,
        addedAt: "2026-07-01T00:00:00.000Z",
      },
    ]);
  });
});

describe("every write", () => {
  const writes = [
    ["add", (reason: string, by: string, deps: ReturnType<typeof createWorld>["deps"]) =>
      addPlatformAdmin({ email: "new@example.com", role: "admin", reason, actorId: by, requestId: "r" }, deps)],
    ["role change", (reason: string, by: string, deps: ReturnType<typeof createWorld>["deps"]) =>
      changeAdminRole({ userId: SUPPORT, role: "admin", reason, actorId: by, requestId: "r" }, deps)],
    ["deactivate", (reason: string, by: string, deps: ReturnType<typeof createWorld>["deps"]) =>
      setAdminActive({ userId: SUPPORT, active: false, reason, actorId: by, requestId: "r" }, deps)],
  ] as const;

  it.each(writes)("%s refuses a blank reason before touching anything", async (_label, run) => {
    const world = createWorld({ rpcUser: { id: NEWCOMER, email: "new@example.com" } });

    const outcome = await run("   ", ROOT, world.deps);

    expect(outcome).toMatchObject({ ok: false, code: "REASON_REQUIRED" });
    expect(world.fake.ops).toEqual([]);
  });

  it.each(writes)("%s is refused for an admin who is not a super_admin", async (_label, run) => {
    const world = createWorld({
      admins: [adminRow(ROOT, "super_admin"), adminRow(SECOND, "admin"), adminRow(SUPPORT, "support")],
      rpcUser: { id: NEWCOMER, email: "new@example.com" },
    });

    const outcome = await run(REASON, SECOND, world.deps);

    expect(outcome).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(world.auditRows()).toEqual([]);
    expect(world.fake.ops.filter((op) => op.op !== "select")).toEqual([]);
  });

  it.each(writes)("%s is refused for a DEACTIVATED super_admin", async (_label, run) => {
    // The claim in their JWT may still say super_admin for up to an hour
    // (doc 12); the table does not.
    const world = createWorld({
      admins: [adminRow(ROOT, "super_admin"), adminRow(SECOND, "super_admin", false), adminRow(SUPPORT, "support")],
      rpcUser: { id: NEWCOMER, email: "new@example.com" },
    });

    const outcome = await run(REASON, SECOND, world.deps);

    expect(outcome).toMatchObject({ ok: false, code: "FORBIDDEN" });
    expect(world.fake.ops.filter((op) => op.op !== "select")).toEqual([]);
  });
});

describe("addPlatformAdmin", () => {
  it("adds an existing user by email and writes one admin audit row", async () => {
    const world = createWorld({ rpcUser: { id: NEWCOMER, email: "new@example.com" } });

    const outcome = await addPlatformAdmin(
      { email: "New@Example.com", role: "admin", reason: `  ${REASON}  `, ...actor },
      world.deps,
    );

    expect(outcome).toEqual({ ok: true });
    expect(world.fake.rpcs).toEqual([
      { name: "find_auth_user_by_email", args: { p_email: "New@Example.com" } },
    ]);
    expect(world.find(NEWCOMER)).toMatchObject({ role: "admin", is_active: true });
    expect(world.auditRows()).toEqual([
      {
        actor_id: ROOT,
        actor_kind: "admin",
        actor_role: "super_admin",
        business_id: null,
        action: "admin.added",
        entity_type: "platform_admins",
        entity_id: NEWCOMER,
        before: null,
        after: { role: "admin", is_active: true },
        reason: REASON,
        request_id: "req-1",
      },
    ]);
  });

  it("refuses an email that belongs to no account, and creates nothing", async () => {
    const world = createWorld({ rpcUser: null });

    const outcome = await addPlatformAdmin(
      { email: "ghost@example.com", role: "admin", reason: REASON, ...actor },
      world.deps,
    );

    expect(outcome).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(world.fake.opsOn("platform_admins", "insert")).toEqual([]);
    expect(world.auditRows()).toEqual([]);
  });

  it("refuses someone who is already on the roster", async () => {
    const world = createWorld({ rpcUser: { id: SUPPORT, email: "support@example.com" } });

    const outcome = await addPlatformAdmin(
      { email: "support@example.com", role: "admin", reason: REASON, ...actor },
      world.deps,
    );

    expect(outcome).toMatchObject({ ok: false, code: "INVALID_STATE" });
    expect(world.find(SUPPORT)?.role).toBe("support");
  });

  it("takes the new row back when the audit row cannot be written", async () => {
    const world = createWorld({
      rpcUser: { id: NEWCOMER, email: "new@example.com" },
      auditError: { message: "audit down" },
    });

    const outcome = await addPlatformAdmin(
      { email: "new@example.com", role: "admin", reason: REASON, ...actor },
      world.deps,
    );

    expect(outcome).toMatchObject({ ok: false, code: "AUDIT_WRITE_FAILED" });
    expect(world.find(NEWCOMER)).toBeUndefined();
  });
});

describe("changeAdminRole", () => {
  it("changes a role and records before and after", async () => {
    const world = createWorld();

    const outcome = await changeAdminRole(
      { userId: SUPPORT, role: "admin", reason: REASON, ...actor },
      world.deps,
    );

    expect(outcome).toEqual({ ok: true });
    expect(world.find(SUPPORT)?.role).toBe("admin");
    expect(world.auditRows()).toEqual([
      expect.objectContaining({
        actor_kind: "admin",
        action: "admin.role_changed",
        entity_id: SUPPORT,
        before: { role: "support" },
        after: { role: "admin" },
        reason: REASON,
      }),
    ]);
  });

  it("refuses a change to the role they already hold", async () => {
    const world = createWorld();

    const outcome = await changeAdminRole(
      { userId: SUPPORT, role: "support", reason: REASON, ...actor },
      world.deps,
    );

    expect(outcome).toMatchObject({ ok: false, code: "INVALID_STATE" });
    expect(world.auditRows()).toEqual([]);
  });

  it("refuses an id that is not on the roster", async () => {
    const world = createWorld();

    const outcome = await changeAdminRole(
      { userId: NEWCOMER, role: "admin", reason: REASON, ...actor },
      world.deps,
    );

    expect(outcome).toMatchObject({ ok: false, code: "NOT_FOUND" });
  });

  it("REFUSES to demote the last active super_admin", async () => {
    // SECOND is a super_admin on paper but deactivated, so ROOT is the last
    // one who can act. An inactive super_admin must not count.
    const world = createWorld({
      admins: [adminRow(ROOT, "super_admin"), adminRow(SECOND, "super_admin", false)],
    });

    const outcome = await changeAdminRole(
      { userId: ROOT, role: "admin", reason: REASON, ...actor },
      world.deps,
    );

    expect(outcome).toMatchObject({ ok: false, code: "LAST_SUPER_ADMIN" });
    expect(world.find(ROOT)?.role).toBe("super_admin");
    expect(world.fake.opsOn("platform_admins", "update")).toEqual([]);
    expect(world.auditRows()).toEqual([]);
  });

  it("allows demoting a super_admin while another active one remains", async () => {
    const world = createWorld({
      admins: [adminRow(ROOT, "super_admin"), adminRow(SECOND, "super_admin")],
    });

    const outcome = await changeAdminRole(
      { userId: SECOND, role: "admin", reason: REASON, ...actor },
      world.deps,
    );

    expect(outcome).toEqual({ ok: true });
    expect(world.find(SECOND)?.role).toBe("admin");
  });

  // 0089: two super_admins demoting each other at the same instant both pass
  // the app's read-then-write guard. The trigger serialises them and refuses the
  // second; the admin must see the same refusal the pre-check gives, not a
  // generic "could not be saved".
  it("reports LAST_SUPER_ADMIN when the database trigger is the one that refuses", async () => {
    const world = createWorld({
      admins: [adminRow(ROOT, "super_admin"), adminRow(SECOND, "super_admin")],
      updateError: { code: "P0001", message: "LAST_SUPER_ADMIN" },
    });

    const outcome = await changeAdminRole(
      { userId: SECOND, role: "admin", reason: REASON, ...actor },
      world.deps,
    );

    expect(outcome).toMatchObject({
      ok: false,
      code: "LAST_SUPER_ADMIN",
      message: expect.stringContaining("last active super admin"),
    });
    expect(world.find(SECOND)?.role).toBe("super_admin");
    expect(world.auditRows()).toEqual([]);
  });

  it("keeps any other failed write as WRITE_FAILED", async () => {
    // Mutant: mapping every update error to LAST_SUPER_ADMIN would tell an
    // admin to promote someone when the database was simply unreachable.
    const world = createWorld({ updateError: { message: "connection reset" } });

    const outcome = await changeAdminRole(
      { userId: SUPPORT, role: "admin", reason: REASON, ...actor },
      world.deps,
    );

    expect(outcome).toMatchObject({ ok: false, code: "WRITE_FAILED" });
    expect(world.auditRows()).toEqual([]);
  });

  it("puts the role back when the audit row cannot be written", async () => {
    const world = createWorld({ auditError: { message: "audit down" } });

    const outcome = await changeAdminRole(
      { userId: SUPPORT, role: "admin", reason: REASON, ...actor },
      world.deps,
    );

    expect(outcome).toMatchObject({ ok: false, code: "AUDIT_WRITE_FAILED" });
    expect(world.find(SUPPORT)?.role).toBe("support");
  });
});

describe("setAdminActive", () => {
  it("deactivates an admin and audits it as admin.deactivated", async () => {
    const world = createWorld();

    const outcome = await setAdminActive(
      { userId: SUPPORT, active: false, reason: REASON, ...actor },
      world.deps,
    );

    expect(outcome).toEqual({ ok: true });
    expect(world.find(SUPPORT)?.is_active).toBe(false);
    expect(world.auditRows()).toEqual([
      expect.objectContaining({
        actor_kind: "admin",
        action: "admin.deactivated",
        entity_id: SUPPORT,
        before: { is_active: true },
        after: { is_active: false },
        reason: REASON,
      }),
    ]);
  });

  it("reactivates an admin and audits it as admin.reactivated", async () => {
    const world = createWorld({
      admins: [adminRow(ROOT, "super_admin"), adminRow(SUPPORT, "support", false)],
    });

    const outcome = await setAdminActive(
      { userId: SUPPORT, active: true, reason: REASON, ...actor },
      world.deps,
    );

    expect(outcome).toEqual({ ok: true });
    expect(world.find(SUPPORT)?.is_active).toBe(true);
    expect(world.auditRows()[0]).toMatchObject({ action: "admin.reactivated" });
  });

  it("refuses to deactivate someone already inactive", async () => {
    const world = createWorld({
      admins: [adminRow(ROOT, "super_admin"), adminRow(SUPPORT, "support", false)],
    });

    const outcome = await setAdminActive(
      { userId: SUPPORT, active: false, reason: REASON, ...actor },
      world.deps,
    );

    expect(outcome).toMatchObject({ ok: false, code: "INVALID_STATE" });
  });

  it("REFUSES to deactivate the last active super_admin", async () => {
    const world = createWorld({
      admins: [adminRow(ROOT, "super_admin"), adminRow(SECOND, "admin"), adminRow(SUPPORT, "support")],
    });

    const outcome = await setAdminActive(
      { userId: ROOT, active: false, reason: REASON, ...actor },
      world.deps,
    );

    expect(outcome).toMatchObject({ ok: false, code: "LAST_SUPER_ADMIN" });
    expect(world.find(ROOT)?.is_active).toBe(true);
    expect(world.fake.opsOn("platform_admins", "update")).toEqual([]);
    expect(world.auditRows()).toEqual([]);
  });

  it("allows deactivating a super_admin while another active one remains", async () => {
    const world = createWorld({
      admins: [adminRow(ROOT, "super_admin"), adminRow(SECOND, "super_admin")],
    });

    const outcome = await setAdminActive(
      { userId: SECOND, active: false, reason: REASON, ...actor },
      world.deps,
    );

    expect(outcome).toEqual({ ok: true });
    expect(world.find(SECOND)?.is_active).toBe(false);
  });

  it("reports LAST_SUPER_ADMIN when the database trigger refuses a deactivation", async () => {
    const world = createWorld({
      admins: [adminRow(ROOT, "super_admin"), adminRow(SECOND, "super_admin")],
      updateError: { code: "P0001", message: "LAST_SUPER_ADMIN" },
    });

    const outcome = await setAdminActive(
      { userId: SECOND, active: false, reason: REASON, ...actor },
      world.deps,
    );

    expect(outcome).toMatchObject({ ok: false, code: "LAST_SUPER_ADMIN" });
    expect(world.find(SECOND)?.is_active).toBe(true);
    expect(world.auditRows()).toEqual([]);
  });

  it("puts the flag back when the audit row cannot be written", async () => {
    const world = createWorld({ auditError: { message: "audit down" } });

    const outcome = await setAdminActive(
      { userId: SUPPORT, active: false, reason: REASON, ...actor },
      world.deps,
    );

    expect(outcome).toMatchObject({ ok: false, code: "AUDIT_WRITE_FAILED" });
    expect(world.find(SUPPORT)?.is_active).toBe(true);
  });
});
