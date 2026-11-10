import type { BusinessStatus } from "./types";

// `businesses.status` as an explicit state machine, in the shape of
// campaigns/lifecycle.ts: a pure table, a predicate and a typed error. ZERO IO.
// The writers (the 0033 RPCs and admin/business-decisions.ts's fast-track)
// enforce edges in SQL or as compare-and-set filters; this table is what those
// filters are checked against, so a guard cannot drift from the lifecycle.
//
// Edges, from migration 0033 and docs 30 s2.8 / 31 s4:
//   draft -> pending_verification        submit_business_verification
//   pending_verification -> active       activate_business
//   pending_verification -> draft        reject_business_verification
//   active -> suspended                  doc 31 s4 (admin surface not built yet)
//   suspended -> active                  0033 notes reinstatement (not built yet)
// Deliberately absent: draft -> active (the review round is the gate), anything
// into pending_verification except from draft (a suspended tenant is reinstated,
// not resubmitted), and any edge into or out of 'closed' (0033: closure is a
// data-retention flow, not a status write; terminal here until that is specced).
export const BUSINESS_TRANSITIONS: Record<BusinessStatus, readonly BusinessStatus[]> = {
  draft: ["pending_verification"],
  pending_verification: ["active", "draft"],
  active: ["suspended"],
  suspended: ["active"],
  closed: [],
};

export function canBusinessTransition(from: BusinessStatus, to: BusinessStatus): boolean {
  return BUSINESS_TRANSITIONS[from].includes(to);
}

// Maps to the admin layer's INVALID_STATE outcome.
export class BusinessTransitionError extends Error {
  readonly code = "BUSINESS_INVALID_STATE";
  readonly from: BusinessStatus;
  readonly to: BusinessStatus;

  constructor(from: BusinessStatus, to: BusinessStatus) {
    super(`Cannot move a business from '${from}' to '${to}'`);
    this.name = "BusinessTransitionError";
    this.from = from;
    this.to = to;
  }
}

export function assertBusinessTransition(from: BusinessStatus, to: BusinessStatus): void {
  if (!canBusinessTransition(from, to)) throw new BusinessTransitionError(from, to);
}
