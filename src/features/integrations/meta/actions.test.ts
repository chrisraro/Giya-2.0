// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

// =============================================================================
// THE SERVER ACTION SEAM. A SERVER ACTION IS DIRECTLY INVOCABLE.
// =============================================================================
//
// Since 2026-12-10 the Meta integration is ADMIN-CONSOLE ONLY (doc 42's
// amendment): the Meta app is unpublished, so only someone with a role on the
// Meta app can complete its consent dialog, and that is a Giya admin, never a
// merchant. Every action therefore gates on `platform_admins` (admin or
// super_admin; `support` is read-only per doc 01) and takes the business it
// acts on from the payload, which is legitimate for a platform-wide actor and
// would be a tenancy hole for anyone else. That is why the gate gets pinned:
// a "use server" export is an RPC endpoint reachable by anyone with a session
// and the action id, so a merchant must be refused HERE, not by the page.

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  resolveAdminContext: vi.fn(),
  publishCampaignToMeta: vi.fn(),
  startConnect: vi.fn(),
  connectPages: vi.fn(),
  disconnect: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("@/features/admin/access", () => ({
  resolveAdminContext: mocks.resolveAdminContext,
  // The real predicate, typed out: doc 01 makes `support` read-only.
  canActOnLadder: (role: string) => role === "super_admin" || role === "admin",
}));

vi.mock("./server/publishing", () => ({
  publishCampaignToMeta: mocks.publishCampaignToMeta,
}));

vi.mock("./server/service", () => ({
  startConnect: mocks.startConnect,
  connectPages: mocks.connectPages,
  disconnect: mocks.disconnect,
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next/headers", () => ({
  headers: async () => new Map([["host", "www.giya.ph"]]),
}));

const { connectMetaPages, disconnectMeta, publishMetaCampaign, startMetaConnect } = await import(
  "./actions"
);

const BUSINESS = "11111111-1111-4111-8111-111111111111";
const ADMIN = "22222222-1111-4111-8111-111111111111";
const CONNECTION = "cccccccc-1111-4111-8111-111111111111";
const SELECTION = "s".repeat(32);

const REFUSAL = "Only a Giya admin can manage Facebook connections.";

function publishInput(overrides: Record<string, unknown> = {}) {
  return {
    businessId: BUSINESS,
    connectionId: CONNECTION,
    message: "Double points all weekend at Kape Cebu.",
    linkUrl: "https://giya.ph/b/kape-cebu",
    ...overrides,
  };
}

/** Every action with a payload that would succeed for an admin. */
const ACTIONS: Record<string, () => Promise<{ ok: boolean; message?: string }>> = {
  startMetaConnect: () => startMetaConnect({ businessId: BUSINESS }),
  connectMetaPages: () =>
    connectMetaPages({ businessId: BUSINESS, selectionId: SELECTION, pageIds: ["1001"] }),
  disconnectMeta: () => disconnectMeta({ businessId: BUSINESS, connectionId: CONNECTION }),
  publishMetaCampaign: () => publishMetaCampaign(publishInput()),
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveAdminContext.mockResolvedValue({ userId: ADMIN, displayName: "Ada", role: "admin" });
  mocks.startConnect.mockResolvedValue({ ok: true, authorizeUrl: "https://facebook.example/dialog" });
  mocks.connectPages.mockResolvedValue({ ok: true, connected: 1 });
  mocks.disconnect.mockResolvedValue({ ok: true, revokedAtProvider: true });
  mocks.publishCampaignToMeta.mockResolvedValue({ ok: true, postId: "1001_9999" });
});

describe("THE ADMIN GATE, on every action", () => {
  for (const [name, call] of Object.entries(ACTIONS)) {
    it(`CRITICAL: ${name} refuses a caller who is not a platform admin`, async () => {
      // A merchant owner has a session and can obtain the action id; null is
      // what resolveAdminContext answers for them.
      mocks.resolveAdminContext.mockResolvedValue(null);

      expect(await call()).toEqual({ ok: false, message: REFUSAL });
      expect(mocks.startConnect).not.toHaveBeenCalled();
      expect(mocks.connectPages).not.toHaveBeenCalled();
      expect(mocks.disconnect).not.toHaveBeenCalled();
      expect(mocks.publishCampaignToMeta).not.toHaveBeenCalled();
    });

    it(`CRITICAL: ${name} refuses the read-only support role`, async () => {
      mocks.resolveAdminContext.mockResolvedValue({ userId: ADMIN, displayName: "S", role: "support" });

      expect(await call()).toEqual({ ok: false, message: REFUSAL });
      expect(mocks.startConnect).not.toHaveBeenCalled();
      expect(mocks.connectPages).not.toHaveBeenCalled();
      expect(mocks.disconnect).not.toHaveBeenCalled();
      expect(mocks.publishCampaignToMeta).not.toHaveBeenCalled();
    });
  }

  it("resolves the gate BEFORE it validates the payload", async () => {
    // Validating first would let a refused caller probe the schema by watching
    // which message comes back.
    mocks.resolveAdminContext.mockResolvedValue(null);

    expect(await publishMetaCampaign({ nonsense: true })).toEqual({ ok: false, message: REFUSAL });
  });
});

describe("the admin's identity, never the payload's", () => {
  it("startMetaConnect binds the flow to the named business and the admin", async () => {
    const result = await startMetaConnect({ businessId: BUSINESS, userId: "someone-else" });

    expect(result).toEqual({ ok: true, data: { authorizeUrl: "https://facebook.example/dialog" } });
    expect(mocks.startConnect).toHaveBeenCalledWith({
      businessId: BUSINESS,
      userId: ADMIN,
      origin: "https://www.giya.ph",
    });
  });

  it("connectMetaPages audits as the admin's own id and role", async () => {
    await connectMetaPages({
      businessId: BUSINESS,
      selectionId: SELECTION,
      pageIds: ["1001"],
      userId: "someone-else",
      actorRole: "super_admin",
    });

    expect(mocks.connectPages).toHaveBeenCalledWith({
      selectionId: SELECTION,
      businessId: BUSINESS,
      userId: ADMIN,
      actorRole: "admin",
      pageIds: ["1001"],
    });
  });

  it("disconnectMeta passes the typed reason through, trimmed", async () => {
    await disconnectMeta({ businessId: BUSINESS, connectionId: CONNECTION, reason: "  owner asked  " });

    expect(mocks.disconnect).toHaveBeenCalledWith({
      connectionId: CONNECTION,
      businessId: BUSINESS,
      userId: ADMIN,
      actorRole: "admin",
      reason: "owner asked",
    });
  });

  it("publishMetaCampaign audits as the admin, not as a name in the payload", async () => {
    await publishMetaCampaign(publishInput({ actorId: "someone-else", actorRole: "owner" }));

    expect(mocks.publishCampaignToMeta.mock.calls[0]?.[0]).toMatchObject({
      businessId: BUSINESS,
      connectionId: CONNECTION,
      actorId: ADMIN,
      actorRole: "admin",
    });
  });
});

describe("the payload schemas", () => {
  it("every action refuses a business id that is not a UUID", async () => {
    expect((await startMetaConnect({ businessId: "kape-cebu" })).ok).toBe(false);
    expect(
      (await connectMetaPages({ businessId: "x", selectionId: SELECTION, pageIds: ["1"] })).ok,
    ).toBe(false);
    expect((await disconnectMeta({ businessId: "x", connectionId: CONNECTION })).ok).toBe(false);
    expect((await publishMetaCampaign(publishInput({ businessId: "x" }))).ok).toBe(false);

    expect(mocks.startConnect).not.toHaveBeenCalled();
    expect(mocks.connectPages).not.toHaveBeenCalled();
    expect(mocks.disconnect).not.toHaveBeenCalled();
    expect(mocks.publishCampaignToMeta).not.toHaveBeenCalled();
  });

  it("refuses an empty message with prose that names both fields", async () => {
    expect(await publishMetaCampaign(publishInput({ message: "   " }))).toEqual({
      ok: false,
      message: "Write a message, and check the link is a full web address.",
    });
    expect(mocks.publishCampaignToMeta).not.toHaveBeenCalled();
  });

  it("refuses a link that is not a full web address", async () => {
    expect((await publishMetaCampaign(publishInput({ linkUrl: "giya.ph/b/kape-cebu" }))).ok).toBe(false);
    expect(mocks.publishCampaignToMeta).not.toHaveBeenCalled();
  });

  it("refuses a message past the 5000 character bound", async () => {
    expect((await publishMetaCampaign(publishInput({ message: "x".repeat(5001) }))).ok).toBe(false);
    expect(mocks.publishCampaignToMeta).not.toHaveBeenCalled();
  });

  it("trims the message and treats a cleared link as no link", async () => {
    await publishMetaCampaign(publishInput({ message: "  Double points.  ", linkUrl: "" }));

    expect(mocks.publishCampaignToMeta.mock.calls[0]?.[0]).toMatchObject({
      message: "Double points.",
      linkUrl: undefined,
    });
  });

  it("refuses an empty Page choice", async () => {
    const result = await connectMetaPages({ businessId: BUSINESS, selectionId: SELECTION, pageIds: [] });

    expect(result).toEqual({ ok: false, message: "Choose at least one Page to connect." });
    expect(mocks.connectPages).not.toHaveBeenCalled();
  });
});

describe("what the caller is told, and what is revalidated", () => {
  it("passes the service's refusal through verbatim and does not revalidate", async () => {
    mocks.publishCampaignToMeta.mockResolvedValue({ ok: false, message: "no" });

    expect(await publishMetaCampaign(publishInput())).toEqual({ ok: false, message: "no" });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("revalidates the admin Meta screen after a publish, connect and disconnect", async () => {
    expect(await publishMetaCampaign(publishInput())).toEqual({ ok: true, data: { postId: "1001_9999" } });
    await connectMetaPages({ businessId: BUSINESS, selectionId: SELECTION, pageIds: ["1001"] });
    await disconnectMeta({ businessId: BUSINESS, connectionId: CONNECTION });

    expect(mocks.revalidatePath).toHaveBeenCalledTimes(3);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/admin/meta");
  });
});
