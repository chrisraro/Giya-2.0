import type { BusinessRole } from "@/features/businesses/server/resolve-owner-business";

// Kept out of actions.ts because a "use server" module may only export async
// functions, and the page needs the same list (same split as customers/roles.ts).

/**
 * Doc 01 matrix, "Create/edit campaigns": owner, manager and marketing. The
 * cashier role (staff) is not on that row; their portal is the redeem scanner
 * (onboarding spec 2026-11-10, section 1).
 *
 * This is the ENTRY gate for the campaigns screen and its actions. The matrix
 * has narrower rows underneath it that this list does not enforce: "Edit
 * points rules" is owner and manager (POINTS_RULE_ROLES below); marketing
 * activation is constrained (not enforced here).
 */
export const CAMPAIGN_ROLES: readonly BusinessRole[] = ["owner", "manager", "marketing"];

/**
 * Doc 01 matrix, "Edit points rules": owner and manager only. Marketing gets
 * through CAMPAIGN_ROLES, so every points-rule write action checks this as
 * well. The points_rules RLS policy already refuses marketing; the action-level
 * check exists so they get a plain sentence instead of a raw policy error.
 */
export const POINTS_RULE_ROLES: readonly BusinessRole[] = ["owner", "manager"];
