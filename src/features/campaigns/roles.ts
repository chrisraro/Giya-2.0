import type { BusinessRole } from "@/features/businesses/server/resolve-owner-business";

// Kept out of actions.ts because a "use server" module may only export async
// functions, and the page needs the same list (same split as customers/roles.ts).

/**
 * Doc 01 matrix, "Create/edit campaigns": owner, manager and marketing. The
 * cashier role (staff) is not on that row; their portal is the redeem scanner
 * (onboarding spec 2026-11-10, section 1).
 *
 * This is the ENTRY gate for the campaigns screen and its actions. The matrix
 * has narrower rows underneath it ("Edit points rules" is owner and manager;
 * marketing activation is constrained) that this list does not enforce.
 */
export const CAMPAIGN_ROLES: readonly BusinessRole[] = ["owner", "manager", "marketing"];
