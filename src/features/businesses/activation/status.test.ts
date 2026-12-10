import { describe, expect, it } from "vitest";

import {
  BUSINESS_TRANSITIONS,
  BusinessTransitionError,
  assertBusinessTransition,
  canBusinessTransition,
} from "./status";
import { BUSINESS_STATUSES, type BusinessStatus } from "./types";

// The table is derived from migration 0033 (submit / activate / reject RPCs)
// plus docs 30 s2.8 and 31 s4 (suspension). Doc-only edges are marked.
describe("business status transitions", () => {
  const allowed: Array<[BusinessStatus, BusinessStatus]> = [
    ["draft", "pending_verification"], // submit_business_verification
    ["pending_verification", "active"], // activate_business
    ["pending_verification", "draft"], // reject_business_verification
    ["active", "suspended"], // doc 31 s4 (doc-only: no writer exists yet)
    ["suspended", "active"], // 0033 note: reinstated via admin (doc-only)
    ["active", "closed"], // admin_close_business (0085)
  ];

  it.each(allowed)("allows %s -> %s", (from, to) => {
    expect(canBusinessTransition(from, to)).toBe(true);
    expect(() => assertBusinessTransition(from, to)).not.toThrow();
  });

  it("allows exactly the listed edges and nothing else", () => {
    for (const from of BUSINESS_STATUSES) {
      for (const to of BUSINESS_STATUSES) {
        const expected = allowed.some(([f, t]) => f === from && t === to);
        expect(canBusinessTransition(from, to), `${from} -> ${to}`).toBe(expected);
      }
    }
  });

  it("draft can never jump straight to active (the review round is the gate)", () => {
    expect(canBusinessTransition("draft", "active")).toBe(false);
  });

  it("a suspended or closed tenant cannot be resubmitted for review", () => {
    expect(canBusinessTransition("suspended", "pending_verification")).toBe(false);
    expect(canBusinessTransition("closed", "pending_verification")).toBe(false);
  });

  it("a suspended tenant cannot be closed (closing restores portal access)", () => {
    expect(canBusinessTransition("suspended", "closed")).toBe(false);
  });

  it("closed is terminal", () => {
    expect(BUSINESS_TRANSITIONS.closed).toEqual([]);
  });

  it("covers every status in the CHECK constraint", () => {
    expect(Object.keys(BUSINESS_TRANSITIONS).sort()).toEqual([...BUSINESS_STATUSES].sort());
  });

  it("throws a typed error carrying from/to", () => {
    let caught: unknown;
    try {
      assertBusinessTransition("suspended", "pending_verification");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(BusinessTransitionError);
    const err = caught as BusinessTransitionError;
    expect(err.code).toBe("BUSINESS_INVALID_STATE");
    expect(err.from).toBe("suspended");
    expect(err.to).toBe("pending_verification");
    expect(err.message).toContain("suspended");
  });
});
