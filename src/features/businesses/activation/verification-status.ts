import type { VerificationRoundStatus } from "./types";

// `business_verifications.status` (and `business_documents.status`, 0067, which
// shares the same four values) as an explicit state machine, in the shape of
// campaigns/lifecycle.ts. ZERO IO.
//
// A round is decided once: doc 31 s3.2 answers a decision on a non-pending row
// with 409 VERIFICATION_INVALID_STATE, and a resubmit is a NEW round row (doc 32
// s2), never an edge out of a decided one. Today only the 0033 RPCs write these
// (activate_business -> approved, reject_business_verification -> rejected,
// both guarded `status = 'pending'` in SQL); no TypeScript writes them.
// 'revision_requested' is documented (doc 31 s3.2) but has no writer yet (0033).
export const VERIFICATION_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "revision_requested",
] as const satisfies readonly VerificationRoundStatus[];

export const VERIFICATION_TRANSITIONS: Record<
  VerificationRoundStatus,
  readonly VerificationRoundStatus[]
> = {
  pending: ["approved", "rejected", "revision_requested"],
  approved: [],
  rejected: [],
  revision_requested: [],
};

export function canVerificationTransition(
  from: VerificationRoundStatus,
  to: VerificationRoundStatus,
): boolean {
  return VERIFICATION_TRANSITIONS[from].includes(to);
}

// Maps to the API's 409 VERIFICATION_INVALID_STATE (doc 31 s3.2).
export class VerificationTransitionError extends Error {
  readonly code = "VERIFICATION_INVALID_STATE";
  readonly from: VerificationRoundStatus;
  readonly to: VerificationRoundStatus;

  constructor(from: VerificationRoundStatus, to: VerificationRoundStatus) {
    super(`Cannot move a verification round from '${from}' to '${to}'`);
    this.name = "VerificationTransitionError";
    this.from = from;
    this.to = to;
  }
}

export function assertVerificationTransition(
  from: VerificationRoundStatus,
  to: VerificationRoundStatus,
): void {
  if (!canVerificationTransition(from, to)) throw new VerificationTransitionError(from, to);
}
