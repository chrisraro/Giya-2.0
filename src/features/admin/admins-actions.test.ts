// @vitest-environment node
//
// The `/admin/admins` server actions: the first fence. A caller with no admin
// session, or an admin who is not a super_admin, is refused before the service
// is called at all; input is Zod-validated; and the actor is the session's,
// never the payload's.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  resolveAdminContext: vi.fn(),
  addPlatformAdmin: vi.fn(),
  changeAdminRole: vi.fn(),
  setAdminActive: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("./access", () => ({
  resolveAdminContext: mocks.resolveAdminContext,
  ADMIN_ROLES: ["super_admin", "admin", "support"],
}));
vi.mock("./admins", () => ({
  addPlatformAdmin: mocks.addPlatformAdmin,
  changeAdminRole: mocks.changeAdminRole,
  setAdminActive: mocks.setAdminActive,
}));

const { addAdminAction, changeAdminRoleAction, setAdminActiveAction } = await import(
  "./admins-actions"
);

const TARGET = "22222222-2222-4222-8222-222222222222";
const REASON = "joined the ops team this week, approved by the founder";
const SUPER = { userId: "admin-1", displayName: "Root", role: "super_admin" };

const calls = [
  ["addAdminAction", addAdminAction, { email: "new@example.com", role: "admin", reason: REASON }, mocks.addPlatformAdmin],
  ["changeAdminRoleAction", changeAdminRoleAction, { userId: TARGET, role: "admin", reason: REASON }, mocks.changeAdminRole],
  ["setAdminActiveAction", setAdminActiveAction, { userId: TARGET, active: false, reason: REASON }, mocks.setAdminActive],
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveAdminContext.mockResolvedValue(SUPER);
  mocks.addPlatformAdmin.mockResolvedValue({ ok: true });
  mocks.changeAdminRole.mockResolvedValue({ ok: true });
  mocks.setAdminActive.mockResolvedValue({ ok: true });
});

describe.each(calls)("%s", (_name, action, input, service) => {
  it("refuses a caller with no admin session without calling the service", async () => {
    mocks.resolveAdminContext.mockResolvedValue(null);

    expect(await action(input)).toMatchObject({ ok: false, code: "NOT_ALLOWED" });
    expect(service).not.toHaveBeenCalled();
  });

  it.each(["admin", "support"])("refuses a %s without calling the service", async (role) => {
    mocks.resolveAdminContext.mockResolvedValue({ ...SUPER, role });

    expect(await action(input)).toMatchObject({ ok: false, code: "NOT_ALLOWED" });
    expect(service).not.toHaveBeenCalled();
  });

  it("rejects a missing reason before calling the service", async () => {
    expect(await action({ ...input, reason: "" })).toMatchObject({
      ok: false,
      code: "INVALID_INPUT",
    });
    expect(service).not.toHaveBeenCalled();
  });

  it("rejects a role outside the three, or an id that is not a uuid", async () => {
    const hostile = "role" in input ? { ...input, role: "owner" } : { ...input, userId: "nope" };

    expect(await action(hostile)).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    expect(service).not.toHaveBeenCalled();
  });

  it("takes the actor from the session, never from the payload", async () => {
    const result = await action({ ...input, actorId: "someone-else" });

    expect(result).toMatchObject({ ok: true });
    expect(service).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: "admin-1", reason: REASON }),
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/admin/admins");
  });

  it("passes a service refusal through and does not revalidate", async () => {
    service.mockResolvedValue({ ok: false, code: "LAST_SUPER_ADMIN", message: "No." });

    expect(await action(input)).toEqual({ ok: false, code: "LAST_SUPER_ADMIN", message: "No." });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

describe("addAdminAction", () => {
  it("normalises the email before it reaches the service", async () => {
    await addAdminAction({ email: "  New@Example.COM ", role: "support", reason: REASON });

    expect(mocks.addPlatformAdmin).toHaveBeenCalledWith(
      expect.objectContaining({ email: "new@example.com", role: "support" }),
    );
  });

  it("rejects something that is not an email", async () => {
    expect(
      await addAdminAction({ email: "not-an-email", role: "admin", reason: REASON }),
    ).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    expect(mocks.addPlatformAdmin).not.toHaveBeenCalled();
  });
});
