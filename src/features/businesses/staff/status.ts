import type { StaffStatus } from "./types";

// `business_staff.status` as an explicit state machine, in the shape of
// campaigns/lifecycle.ts. ZERO IO. Derived from server/service.ts, whose writes
// are already compare-and-set on the from-state:
//   invited -> active      acceptInvite
//   invited -> disabled    revokeInvite
//   invited -> invited     re-invite of an EXPIRED invite (new token and expiry)
//   disabled -> invited    re-invite of a revoked row
//   active -> disabled     removeMember (onboarding spec 2026-11-10, phase 1)
// A removed member is re-invitable through the existing disabled -> invited.
export const STAFF_TRANSITIONS: Record<StaffStatus, readonly StaffStatus[]> = {
  invited: ["active", "disabled", "invited"],
  active: ["disabled"],
  disabled: ["invited"],
};

export function canStaffTransition(from: StaffStatus, to: StaffStatus): boolean {
  return STAFF_TRANSITIONS[from].includes(to);
}

// A compensating write (the audit-else-revert pattern in service.ts) undoes a
// forward edge, so it is legal exactly when the reverse edge is: undoing
// accept is active -> invited, undoing revoke is disabled -> invited.
export function canStaffRollback(from: StaffStatus, to: StaffStatus): boolean {
  return canStaffTransition(to, from);
}

export class StaffTransitionError extends Error {
  readonly code = "STAFF_INVALID_STATE";
  readonly from: StaffStatus;
  readonly to: StaffStatus;

  constructor(from: StaffStatus, to: StaffStatus) {
    super(`Cannot move a staff membership from '${from}' to '${to}'`);
    this.name = "StaffTransitionError";
    this.from = from;
    this.to = to;
  }
}

export function assertStaffTransition(from: StaffStatus, to: StaffStatus): void {
  if (!canStaffTransition(from, to)) throw new StaffTransitionError(from, to);
}

export function assertStaffRollback(from: StaffStatus, to: StaffStatus): void {
  if (!canStaffRollback(from, to)) throw new StaffTransitionError(from, to);
}
