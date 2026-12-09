// @vitest-environment node
//
// Since 2026-12-10 every human Meta action comes from the admin console, so
// its audit row is `actor_kind = 'admin'`. 0022's
// `audit_logs_admin_reason_required` refuses such a row with a blank reason,
// and an insert Postgres refuses is a connection change with no record of it.
// These pin the kind and the non-blank reason for connect and disconnect.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

vi.mock("@/lib/integrations/meta", () => ({
  MetaError: class MetaError extends Error {},
  isMetaConfigured: () => false,
}));
vi.mock("@/lib/crypto/token-cipher", () => ({
  decryptToken: vi.fn(),
  isTokenCipherConfigured: () => true,
}));

const audit = vi.hoisted(() => ({ recordConnectionChange: vi.fn() }));
vi.mock("./audit", () => ({
  ADMIN_ON_BEHALF_REASON: "Managed from the Giya admin console on the business's behalf",
  AUDIT_ACTIONS: { connected: "integration.connected", disconnected: "integration.disconnected" },
  recordConnectionChange: audit.recordConnectionChange,
}));

const repo = vi.hoisted(() => ({
  upsertConnection: vi.fn(),
  readConnectionSecret: vi.fn(),
  softDeleteConnection: vi.fn(),
}));
vi.mock("./repo", () => repo);

const selection = vi.hoisted(() => ({ consumeSelection: vi.fn() }));
vi.mock("./selection", () => ({
  consumeSelection: selection.consumeSelection,
  peekSelectablePages: vi.fn(),
  storePendingSelection: vi.fn(),
}));
vi.mock("./state", () => ({ issueState: vi.fn() }));

import { connectPages, disconnect } from "./service";

const BUSINESS = "11111111-1111-4111-8111-111111111111";
const ADMIN = "22222222-1111-4111-8111-111111111111";
const CONNECTION = "cccccccc-1111-4111-8111-111111111111";

beforeEach(() => {
  vi.clearAllMocks();
  selection.consumeSelection.mockResolvedValue({
    pages: [{ id: "1001", name: "Kape Cebu", category: null, accessToken: "EAAG-page-token" }],
    grantedScopes: ["pages_show_list"],
    tokenExpiresAt: null,
  });
  repo.upsertConnection.mockResolvedValue({ ok: true, data: { id: CONNECTION } });
  repo.readConnectionSecret.mockResolvedValue({
    status: "connected",
    externalAccountId: "1001",
    accessTokenEncrypted: "cipher",
  });
  repo.softDeleteConnection.mockResolvedValue({ ok: true });
});

function auditRow(): Record<string, unknown> {
  return audit.recordConnectionChange.mock.calls[0]?.[0] as Record<string, unknown>;
}

describe("connection changes are audited as admin actions", () => {
  it("connectPages writes actor_kind admin with a non-blank reason and no token", async () => {
    const result = await connectPages({
      selectionId: "sel",
      businessId: BUSINESS,
      userId: ADMIN,
      actorRole: "admin",
      pageIds: ["1001"],
    });

    expect(result).toEqual({ ok: true, connected: 1 });
    expect(auditRow()).toMatchObject({
      action: "integration.connected",
      businessId: BUSINESS,
      actorId: ADMIN,
      actorKind: "admin",
      actorRole: "admin",
    });
    expect(String(auditRow().reason).trim()).not.toBe("");
    expect(JSON.stringify(auditRow())).not.toContain("EAAG-page-token");
  });

  it("disconnect keeps the admin's typed reason", async () => {
    await disconnect({
      connectionId: CONNECTION,
      businessId: BUSINESS,
      userId: ADMIN,
      actorRole: "super_admin",
      reason: "owner asked",
    });

    expect(auditRow()).toMatchObject({ actorKind: "admin", reason: "owner asked" });
  });

  it("disconnect supplies a reason when none was typed, so 0022 accepts the row", async () => {
    await disconnect({
      connectionId: CONNECTION,
      businessId: BUSINESS,
      userId: ADMIN,
      actorRole: "admin",
      reason: null,
    });

    expect(auditRow().actorKind).toBe("admin");
    expect(String(auditRow().reason).trim()).not.toBe("");
  });
});
