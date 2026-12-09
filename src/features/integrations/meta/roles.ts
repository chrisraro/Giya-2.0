import type { BusinessRole } from "@/features/businesses/server/resolve-owner-business";

// Kept out of actions.ts because a "use server" module may only export async
// functions. Same reason as features/businesses/settings/roles.ts.

/**
 * The audience of the merchant Marketing screen (doc 32 section 11.1): owner,
 * manager and marketing.
 *
 * SINCE 2026-12-10 THIS GATES A NOTICE, NOT A CAPABILITY. The Meta integration
 * is admin-console only while the Meta app is unpublished (doc 42's
 * amendment), so no merchant role can connect a Page or post to one, and the
 * server actions gate on `platform_admins` instead of on this list. It is kept
 * because the composer returns to that screen, for these same three roles,
 * once App Review passes.
 *
 * `staff` is absent. A counter seat has no business on the marketing screen.
 */
export const BUSINESS_MARKETING_ROLES: readonly BusinessRole[] = [
  "owner",
  "manager",
  "marketing",
];
