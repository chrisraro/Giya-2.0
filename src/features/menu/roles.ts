import type { BusinessRole } from "@/features/businesses/server/resolve-owner-business";

// Kept out of actions.ts because a "use server" module may only export async
// functions, and the page needs the same list (same split as customers/roles.ts).

/** Doc 01 matrix, "Manage categories/products": owner and manager only. */
export const MENU_ROLES: readonly BusinessRole[] = ["owner", "manager"];
