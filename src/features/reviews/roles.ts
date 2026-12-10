import type { BusinessRole } from "@/features/businesses/server/resolve-owner-business";

/**
 * Who may open `/business/reviews`, reply to a review and report one.
 *
 * Doc 01's matrix has no reviews row, so this is derived: a reply is the shop
 * speaking in public and a report asks Giya to act on a customer's words, which
 * is the same weight as the roster and the settings (owner and manager).
 * Marketing and the cashier are out. Mirrored in SQL by 0090's
 * `reviews_staff_select`, `reply_to_review` and `report_review`, which check
 * the same two roles against `business_staff`.
 *
 * A module-level constant on purpose: `resolveStaffContext` is wrapped in React
 * `cache`, which keys on argument identity. Type-only import, so the sidebar
 * (a client component) can use it without shipping server code.
 */
export const REVIEWS_PORTAL_ROLES: readonly BusinessRole[] = ["owner", "manager"];
