import { describe, expect, it } from "vitest";

import {
  STAFF_TRANSITIONS,
  StaffTransitionError,
  assertStaffTransition,
  canStaffRollback,
  canStaffTransition,
} from "./status";
import { STAFF_STATUSES, type StaffStatus } from "./types";

// Derived from staff/server/service.ts: accept (invited -> active), revoke
// (invited -> disabled), re-invite of a revoked or expired row (disabled ->
// invited, invited -> invited) and removeMember (active -> disabled).
describe("staff membership status transitions", () => {
  const allowed: Array<[StaffStatus, StaffStatus]> = [
    ["invited", "active"],
    ["invited", "disabled"],
    ["invited", "invited"], // re-send to an expired invite
    ["disabled", "invited"], // re-invite after revoke
    ["active", "disabled"], // remove an active member (onboarding spec phase 1)
  ];

  it.each(allowed)("allows %s -> %s", (from, to) => {
    expect(canStaffTransition(from, to)).toBe(true);
    expect(() => assertStaffTransition(from, to)).not.toThrow();
  });

  it("allows exactly the listed edges and nothing else", () => {
    for (const from of STAFF_STATUSES) {
      for (const to of STAFF_STATUSES) {
        const expected = allowed.some(([f, t]) => f === from && t === to);
        expect(canStaffTransition(from, to), `${from} -> ${to}`).toBe(expected);
      }
    }
  });

  it("an active member cannot be re-invited or silently moved back to invited", () => {
    expect(canStaffTransition("active", "invited")).toBe(false);
  });

  it("covers every status in the CHECK constraint", () => {
    expect(Object.keys(STAFF_TRANSITIONS).sort()).toEqual([...STAFF_STATUSES].sort());
  });

  it("a rollback is the reverse of a forward edge", () => {
    expect(canStaffRollback("active", "invited")).toBe(true); // undo accept
    expect(canStaffRollback("disabled", "invited")).toBe(true); // undo revoke
    expect(canStaffRollback("active", "disabled")).toBe(false); // no forward edge disabled -> active
  });

  it("throws a typed error carrying from/to", () => {
    let caught: unknown;
    try {
      assertStaffTransition("active", "invited");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(StaffTransitionError);
    const err = caught as StaffTransitionError;
    expect(err.code).toBe("STAFF_INVALID_STATE");
    expect(err.from).toBe("active");
    expect(err.to).toBe("invited");
  });
});
