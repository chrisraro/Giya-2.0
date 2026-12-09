import type { BusinessRole } from "@/features/businesses/server/resolve-owner-business";

/**
 * Doc 01 matrix, "Manage receipt templates": owner and manager only. Doc 32's
 * role table says the same ("Store / Menu / Templates"), and so does the
 * database: 0017's `receipt_templates_staff_select` and 0034's
 * `business_merchant_aliases_staff_select` both narrow to this pair because
 * parse hints and accepted receipt names are anti-fraud configuration that
 * marketing and counter staff never need.
 *
 * A module-level constant on purpose: `resolveStaffContext` is wrapped in React
 * `cache`, which keys on argument identity.
 */
export const RECEIPT_TEMPLATE_ROLES: readonly BusinessRole[] = ["owner", "manager"];
