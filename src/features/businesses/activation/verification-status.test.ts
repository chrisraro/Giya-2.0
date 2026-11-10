import { describe, expect, it } from "vitest";

import {
  VERIFICATION_STATUSES,
  VERIFICATION_TRANSITIONS,
  VerificationTransitionError,
  assertVerificationTransition,
  canVerificationTransition,
} from "./verification-status";

// Doc 31 s3.2: a decision is made on a PENDING round only; anything else is
// 409 VERIFICATION_INVALID_STATE. A resubmit is a NEW round row, never a
// transition of the old one (doc 32 s2, doc 31 s3.2).
describe("verification round status transitions", () => {
  it.each(["approved", "rejected", "revision_requested"] as const)(
    "pending -> %s is allowed",
    (to) => {
      expect(canVerificationTransition("pending", to)).toBe(true);
      expect(() => assertVerificationTransition("pending", to)).not.toThrow();
    },
  );

  it("decided rounds are terminal", () => {
    for (const from of ["approved", "rejected", "revision_requested"] as const) {
      expect(VERIFICATION_TRANSITIONS[from]).toEqual([]);
      for (const to of VERIFICATION_STATUSES) {
        expect(canVerificationTransition(from, to), `${from} -> ${to}`).toBe(false);
      }
    }
  });

  it("pending -> pending is not a transition", () => {
    expect(canVerificationTransition("pending", "pending")).toBe(false);
  });

  it("throws a typed error mapping to VERIFICATION_INVALID_STATE", () => {
    let caught: unknown;
    try {
      assertVerificationTransition("approved", "rejected");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(VerificationTransitionError);
    const err = caught as VerificationTransitionError;
    expect(err.code).toBe("VERIFICATION_INVALID_STATE");
    expect(err.from).toBe("approved");
    expect(err.to).toBe("rejected");
  });
});
