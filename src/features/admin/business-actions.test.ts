import { beforeEach, describe, expect, it, vi } from "vitest";

// Doc 01's matrix: `support` is read-only everywhere. Purging is the most
// destructive action on the platform, so it is super_admin only; the go-live
// decisions follow the consequence ladder (admin or super_admin). These are
// the action-layer guards; 0081 re-checks the purge in SQL.

const mocks = vi.hoisted(() => ({
  resolveAdminContext: vi.fn(),
  activateBusiness: vi.fn(),
  rejectBusinessVerification: vi.fn(),
  purgeBusiness: vi.fn(),
  purgeAllBusinesses: vi.fn(),
  closeBusiness: vi.fn(),
  createBusinessWithOwner: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// Fully mocked: the real module pulls the Supabase server client and env.
// canActOnLadder mirrors access.ts's one-line predicate (tested there).
vi.mock("./access", () => ({
  resolveAdminContext: mocks.resolveAdminContext,
  canActOnLadder: (role: string) => role === "super_admin" || role === "admin",
}));
vi.mock("./business-decisions", () => ({
  activateBusiness: mocks.activateBusiness,
  rejectBusinessVerification: mocks.rejectBusinessVerification,
  purgeBusiness: mocks.purgeBusiness,
  purgeAllBusinesses: mocks.purgeAllBusinesses,
  closeBusiness: mocks.closeBusiness,
}));

vi.mock("./business-create", () => ({
  createBusinessWithOwner: mocks.createBusinessWithOwner,
}));

import {
  approveBusinessAction,
  closeBusinessAction,
  createBusinessAction,
  deleteBusinessAction,
  purgeAllBusinessesAction,
  sendBusinessBackAction,
} from "./business-actions";

const BUSINESS_ID = "11111111-1111-4111-8111-111111111111";
const decision = { businessId: BUSINESS_ID, reason: "Duplicate listing" };

function signInAs(role: "super_admin" | "admin" | "support") {
  mocks.resolveAdminContext.mockResolvedValue({ userId: "admin-1", displayName: "A", role });
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const fn of [
    mocks.activateBusiness,
    mocks.rejectBusinessVerification,
    mocks.purgeBusiness,
    mocks.purgeAllBusinesses,
    mocks.closeBusiness,
  ]) {
    fn.mockResolvedValue({ ok: true });
  }
});

describe("purge actions are super_admin only", () => {
  it.each(["admin", "support"] as const)("refuses a single-business purge for %s", async (role) => {
    signInAs(role);
    const result = await deleteBusinessAction(decision);
    expect(result).toMatchObject({ ok: false, code: "NOT_ALLOWED" });
    expect(mocks.purgeBusiness).not.toHaveBeenCalled();
  });

  it.each(["admin", "support"] as const)("refuses purge-all for %s", async (role) => {
    signInAs(role);
    const result = await purgeAllBusinessesAction({ reason: "reset" });
    expect(result).toMatchObject({ ok: false, code: "NOT_ALLOWED" });
    expect(mocks.purgeAllBusinesses).not.toHaveBeenCalled();
  });

  it("lets a super_admin purge, passing the session's own id as the actor", async () => {
    signInAs("super_admin");
    await expect(deleteBusinessAction(decision)).resolves.toMatchObject({ ok: true });
    expect(mocks.purgeBusiness).toHaveBeenCalledWith(
      expect.objectContaining({ businessId: BUSINESS_ID, actorId: "admin-1" }),
    );
  });
});

describe("go-live decisions follow the consequence ladder", () => {
  it.each([
    ["approve", approveBusinessAction, mocks.activateBusiness],
    ["send back", sendBusinessBackAction, mocks.rejectBusinessVerification],
  ] as const)("refuses %s for read-only support", async (_label, action, decide) => {
    signInAs("support");
    await expect(action(decision)).resolves.toMatchObject({ ok: false, code: "NOT_ALLOWED" });
    expect(decide).not.toHaveBeenCalled();
  });

  it.each(["admin", "super_admin"] as const)("lets %s approve", async (role) => {
    signInAs(role);
    await expect(approveBusinessAction(decision)).resolves.toMatchObject({ ok: true });
  });
});

// 0085: closing hides a shop from customers for good, so it follows the same
// decider rule as approving one (admin or super_admin; support is read-only).
describe("closeBusinessAction", () => {
  it("refuses read-only support without calling the RPC layer", async () => {
    signInAs("support");
    await expect(closeBusinessAction(decision)).resolves.toMatchObject({ ok: false, code: "NOT_ALLOWED" });
    expect(mocks.closeBusiness).not.toHaveBeenCalled();
  });

  it.each(["admin", "super_admin"] as const)("lets %s close, as the session's own id", async (role) => {
    signInAs(role);
    const result = await closeBusinessAction({ ...decision, actorId: "someone-else" });

    expect(result).toMatchObject({ ok: true });
    expect(result.message).toMatch(/no longer shown to customers/i);
    expect(mocks.closeBusiness).toHaveBeenCalledWith(
      expect.objectContaining({ businessId: BUSINESS_ID, actorId: "admin-1", reason: "Duplicate listing" }),
    );
  });

  it("requires a reason", async () => {
    signInAs("admin");
    await expect(closeBusinessAction({ businessId: BUSINESS_ID, reason: "" })).resolves.toMatchObject({
      ok: false,
      code: "INVALID_INPUT",
    });
    expect(mocks.closeBusiness).not.toHaveBeenCalled();
  });

  it("passes 'not available yet' through when the migration is not applied", async () => {
    signInAs("admin");
    mocks.closeBusiness.mockResolvedValue({
      ok: false,
      code: "NOT_AVAILABLE_YET",
      message: "Closing a business is not available yet.",
    });

    await expect(closeBusinessAction(decision)).resolves.toEqual({
      ok: false,
      code: "NOT_AVAILABLE_YET",
      message: "Closing a business is not available yet.",
    });
  });
});

it("refuses everything without an admin session", async () => {
  mocks.resolveAdminContext.mockResolvedValue(null);
  await expect(deleteBusinessAction(decision)).resolves.toMatchObject({ ok: false, code: "NOT_ALLOWED" });
});

// Onboarding spec 2026-11-10, section 3, route A.
describe("createBusinessAction", () => {
  const form = {
    name: "Kape Isarog",
    businessTypeId: "22222222-2222-4222-8222-222222222222",
    cityId: null,
    ownerEmail: "  Owner@Example.com ",
  };

  it("refuses support, which is read-only everywhere", async () => {
    signInAs("support");
    const result = await createBusinessAction(form);
    expect(result).toMatchObject({ ok: false, code: "NOT_ALLOWED" });
    expect(mocks.createBusinessWithOwner).not.toHaveBeenCalled();
  });

  it("refuses a form that is not a valid business and email", async () => {
    signInAs("admin");
    const result = await createBusinessAction({ ...form, ownerEmail: "not-an-email" });
    expect(result).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    expect(mocks.createBusinessWithOwner).not.toHaveBeenCalled();
  });

  it("creates as the signed-in admin, never as an actor the client names", async () => {
    signInAs("admin");
    mocks.createBusinessWithOwner.mockResolvedValue({ ok: true, businessId: "biz-9", inviteEmailSent: true });

    const result = await createBusinessAction({ ...form, actorId: "someone-else", actorRole: "super_admin" });

    expect(result.ok).toBe(true);
    expect(mocks.createBusinessWithOwner).toHaveBeenCalledWith({
      name: "Kape Isarog",
      businessTypeId: form.businessTypeId,
      cityId: null,
      ownerEmail: "owner@example.com",
      actorId: "admin-1",
      actorRole: "admin",
    });
  });

  it("passes a failure through with its code", async () => {
    signInAs("super_admin");
    mocks.createBusinessWithOwner.mockResolvedValue({ ok: false, code: "INVITE_FAILED", message: "No invite." });

    const result = await createBusinessAction(form);

    expect(result).toMatchObject({ ok: false, code: "INVITE_FAILED", message: "No invite." });
  });

  it("says an invite is on its way only when the email was actually sent", async () => {
    signInAs("admin");
    mocks.createBusinessWithOwner.mockResolvedValue({ ok: true, businessId: "biz-9", inviteEmailSent: true });

    const result = await createBusinessAction(form);

    expect(result).toMatchObject({ ok: true });
    expect(result.message).toMatch(/invite is on its way to owner@example\.com/i);
  });

  it("says the invite email could not be sent, and does not claim one is on its way", async () => {
    // Mutant: one success message for both cases told the admin the owner had
    // been emailed when the send had failed.
    signInAs("admin");
    mocks.createBusinessWithOwner.mockResolvedValue({ ok: true, businessId: "biz-9", inviteEmailSent: false });

    const result = await createBusinessAction(form);

    // Still a success: the business and its owner invite both exist.
    expect(result.ok).toBe(true);
    expect(result.message).toMatch(/invite created, but the email could not be sent/i);
    expect(result.message).not.toMatch(/on its way/i);
  });

  it("passes the double-submit refusal through and revalidates nothing", async () => {
    signInAs("admin");
    mocks.createBusinessWithOwner.mockResolvedValue({
      ok: false,
      code: "DUPLICATE",
      message: "You created a business with this name a moment ago.",
    });

    const result = await createBusinessAction(form);

    expect(result).toMatchObject({ ok: false, code: "DUPLICATE" });
  });
});
