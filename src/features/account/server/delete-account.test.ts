import { beforeEach, describe, expect, it, vi } from "vitest";

// deleteAccount - the consumer's "delete my account", doc 15 "Privacy (RA
// 10173)": soft delete, PII purged, ledger rows kept.
//
// The service takes every side effect as an injected function, so what is
// pinned here is the part that cannot be seen from any one statement: the
// ORDER, and the two refusals. The order is the safety property - the audit row
// must exist before anything irreversible happens, the profile must be blanked
// before the login is ended (a banned account still holding a name and a phone
// number is the failure the feature exists to prevent), and the sign-out must be
// last, because it is the one step that takes away the caller's ability to
// retry.

vi.mock("server-only", () => ({}));

const {
  ACCOUNT_DELETION_AUDIT_ACTION,
  DELETE_CONFIRMATION_WORD,
  DELETED_DISPLAY_NAME,
  deleteAccount,
} = await import("./delete-account");
type Deps = import("./delete-account").DeleteAccountDeps;

const USER_ID = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-10T08:00:00.000Z");
const AVATAR_URL = "https://proj.supabase.co/storage/v1/object/public/avatars/u/a.jpg";

const OK = { ok: true } as const;
const failed = (detail: string) => ({ ok: false, detail }) as const;

let calls: string[];

function makeDeps(overrides: Partial<Deps> = {}): Deps {
  const step =
    (name: string) =>
    async (): Promise<typeof OK> => {
      calls.push(name);
      return OK;
    };

  return {
    loadBlockers: vi.fn(async () => {
      calls.push("loadBlockers");
      return { ok: true as const, isPlatformAdmin: false, activeStaffBusinessCount: 0 };
    }),
    readAvatarUrl: vi.fn(async () => {
      calls.push("readAvatarUrl");
      return { ok: true as const, avatarUrl: AVATAR_URL };
    }),
    writeAudit: vi.fn(step("writeAudit")),
    anonymizeProfile: vi.fn(step("anonymizeProfile")),
    anonymizeConsumer: vi.fn(step("anonymizeConsumer")),
    deleteDevices: vi.fn(step("deleteDevices")),
    deleteFavorites: vi.fn(step("deleteFavorites")),
    deleteNotifications: vi.fn(step("deleteNotifications")),
    removeAvatarObject: vi.fn(step("removeAvatarObject")),
    disableAuthUser: vi.fn(step("disableAuthUser")),
    signOut: vi.fn(async () => {
      calls.push("signOut");
    }),
    now: () => NOW,
    logFailure: vi.fn(),
    ...overrides,
  };
}

const input = (confirmation: string = DELETE_CONFIRMATION_WORD) => ({
  userId: USER_ID,
  confirmation,
});

beforeEach(() => {
  calls = [];
});

describe("the happy path", () => {
  it("CRITICAL: runs every step in the one safe order", async () => {
    const result = await deleteAccount(makeDeps(), input());

    expect(result).toEqual({ ok: true, leftovers: [] });
    expect(calls).toEqual([
      "loadBlockers",
      "readAvatarUrl",
      "writeAudit",
      "anonymizeProfile",
      "anonymizeConsumer",
      "deleteDevices",
      "deleteFavorites",
      "deleteNotifications",
      "removeAvatarObject",
      "disableAuthUser",
      "signOut",
    ]);
  });

  it("blanks the profile to a placeholder name and stamps the soft delete", async () => {
    const deps = makeDeps();

    await deleteAccount(deps, input());

    // display_name is `not null` with a 1..80 length check (0002), so it cannot
    // be nulled; a fixed placeholder is the anonymized value.
    expect(deps.anonymizeProfile).toHaveBeenCalledWith(USER_ID, {
      displayName: DELETED_DISPLAY_NAME,
      deletedAt: NOW.toISOString(),
    });
  });

  it("writes a user-actor audit row that carries no personal data", async () => {
    const deps = makeDeps();

    await deleteAccount(deps, input());

    expect(deps.writeAudit).toHaveBeenCalledWith({
      actorId: USER_ID,
      actorKind: "user",
      actorRole: "consumer",
      action: ACCOUNT_DELETION_AUDIT_ACTION,
      entityType: "profiles",
      entityId: USER_ID,
      after: { deleted_at: NOW.toISOString() },
    });
  });

  it("the audit verb satisfies 0022's dot-namespaced shape constraint", () => {
    // audit_logs_action_shape. A verb that fails it raises 23514 at insert, and
    // the audit row is the gate everything else waits on.
    expect(ACCOUNT_DELETION_AUDIT_ACTION).toMatch(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/);
  });

  it("accepts the confirmation word regardless of case and stray spaces", async () => {
    const result = await deleteAccount(makeDeps(), input("  delete "));

    expect(result.ok).toBe(true);
  });

  it("does not ask storage to remove an avatar that was never set", async () => {
    const deps = makeDeps({
      readAvatarUrl: vi.fn(async () => ({ ok: true as const, avatarUrl: null })),
    });

    const result = await deleteAccount(deps, input());

    expect(result.ok).toBe(true);
    expect(deps.removeAvatarObject).not.toHaveBeenCalled();
  });
});

describe("refusals - nothing is touched", () => {
  /** Everything that changes state. None of it may run on a refusal. */
  function expectUntouched(deps: Deps): void {
    expect(deps.writeAudit).not.toHaveBeenCalled();
    expect(deps.anonymizeProfile).not.toHaveBeenCalled();
    expect(deps.anonymizeConsumer).not.toHaveBeenCalled();
    expect(deps.deleteDevices).not.toHaveBeenCalled();
    expect(deps.deleteFavorites).not.toHaveBeenCalled();
    expect(deps.deleteNotifications).not.toHaveBeenCalled();
    expect(deps.removeAvatarObject).not.toHaveBeenCalled();
    expect(deps.disableAuthUser).not.toHaveBeenCalled();
    expect(deps.signOut).not.toHaveBeenCalled();
  }

  it("CRITICAL: refuses without the confirmation word, before reading anything", async () => {
    const deps = makeDeps();

    const result = await deleteAccount(deps, input("yes please"));

    expect(result).toMatchObject({ ok: false, code: "CONFIRMATION_MISMATCH" });
    expect(deps.loadBlockers).not.toHaveBeenCalled();
    expectUntouched(deps);
  });

  it("CRITICAL: refuses a platform admin", async () => {
    const deps = makeDeps({
      loadBlockers: vi.fn(async () => ({
        ok: true as const,
        isPlatformAdmin: true,
        activeStaffBusinessCount: 0,
      })),
    });

    const result = await deleteAccount(deps, input());

    expect(result).toMatchObject({ ok: false, code: "IS_PLATFORM_ADMIN" });
    expectUntouched(deps);
  });

  it("CRITICAL: refuses active staff of a business, and says what to do about it", async () => {
    const deps = makeDeps({
      loadBlockers: vi.fn(async () => ({
        ok: true as const,
        isPlatformAdmin: false,
        activeStaffBusinessCount: 2,
      })),
    });

    const result = await deleteAccount(deps, input());

    expect(result).toMatchObject({ ok: false, code: "IS_ACTIVE_STAFF" });
    if (!result.ok) expect(result.message).toMatch(/business/i);
    expectUntouched(deps);
  });

  it("CRITICAL: an unreadable membership check is a refusal, never a pass", async () => {
    // Unknown is not "not staff". Deleting on a failed read is how an owner's
    // account gets anonymized out from under a live business.
    const deps = makeDeps({ loadBlockers: vi.fn(async () => ({ ok: false as const })) });

    const result = await deleteAccount(deps, input());

    expect(result).toMatchObject({ ok: false, code: "UNAVAILABLE" });
    expectUntouched(deps);
  });
});

describe("failures part-way", () => {
  it("CRITICAL: no audit row, no deletion", async () => {
    // Golden rule 6. Nothing after this step can be undone, so the record is
    // the gate rather than the epilogue.
    const deps = makeDeps({ writeAudit: vi.fn(async () => failed("23514")) });

    const result = await deleteAccount(deps, input());

    expect(result).toMatchObject({ ok: false, code: "FAILED" });
    expect(deps.anonymizeProfile).not.toHaveBeenCalled();
    expect(deps.disableAuthUser).not.toHaveBeenCalled();
    expect(deps.signOut).not.toHaveBeenCalled();
  });

  it("CRITICAL: a failed profile blanking stops before the login is ended", async () => {
    const deps = makeDeps({ anonymizeProfile: vi.fn(async () => failed("timeout")) });

    const result = await deleteAccount(deps, input());

    expect(result).toMatchObject({ ok: false, code: "FAILED" });
    expect(deps.anonymizeConsumer).not.toHaveBeenCalled();
    expect(deps.disableAuthUser).not.toHaveBeenCalled();
    // Still signed in, so the same person can press the button again.
    expect(deps.signOut).not.toHaveBeenCalled();
  });

  it("a failed disposable-row cleanup is reported as a leftover, not a failed deletion", async () => {
    // The personal columns are already blank at this point. Refusing to end the
    // login over an undeleted notification would leave a working sign-in on an
    // account that has just been anonymized.
    const deps = makeDeps({
      deleteFavorites: vi.fn(async () => failed("timeout")),
      removeAvatarObject: vi.fn(async () => failed("storage 503")),
    });

    const result = await deleteAccount(deps, input());

    expect(result).toEqual({ ok: true, leftovers: ["favorites", "avatar_object"] });
    expect(deps.deleteNotifications).toHaveBeenCalled();
    expect(deps.disableAuthUser).toHaveBeenCalled();
    expect(deps.signOut).toHaveBeenCalled();
    expect(deps.logFailure).toHaveBeenCalledWith("favorites", "timeout");
  });

  it("CRITICAL: if the login cannot be disabled, the session is kept so it can be retried", async () => {
    const deps = makeDeps({ disableAuthUser: vi.fn(async () => failed("admin api 500")) });

    const result = await deleteAccount(deps, input());

    expect(result).toMatchObject({ ok: false, code: "FAILED" });
    expect(deps.signOut).not.toHaveBeenCalled();
  });
});

describe("what the service is not given a way to do", () => {
  it("CRITICAL: has no dependency that could touch the points ledger or delete the auth user", () => {
    // profiles.id references auth.users(id) ON DELETE CASCADE (0002) and
    // consumers cascades from profiles, while points_transactions.consumer_id
    // references consumers with NO cascade: deleting the auth user either
    // raises 23503 or, worse, would take ledger-adjacent rows with it. The
    // service therefore is not handed anything that could do it.
    const names = Object.keys(makeDeps());

    expect(names.some((name) => /ledger|points|transaction|deleteAuthUser|deleteUser/i.test(name))).toBe(
      false,
    );
  });
});
