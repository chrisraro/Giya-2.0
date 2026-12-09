import type { BusinessRole } from "../server/resolve-owner-business";

/**
 * Who may open `/business/qr`.
 *
 * Doc 01's matrix has no QR row, so this is derived, and the derivation is
 * stated rather than assumed. Doc 32 section 10 makes the hub the home of
 * printable promotional codes (business, reward, campaign) and embeds its
 * create flows in the campaign and reward screens, which the matrix grants to
 * owner, manager and marketing ("Create/edit campaigns", "Manage reward
 * catalog"). The storefront code is the same kind of thing: a public link on a
 * poster. `staff` is out: doc 01 scopes the cashier to "redemption validation,
 * view daily dashboard; nothing else".
 *
 * Nothing sensitive hides behind this gate (the link it prints is the public
 * `/b/<slug>` page); what it buys is that the screen runs the same membership
 * and suspension resolution as every other portal page instead of none.
 *
 * A module-level constant on purpose: `resolveStaffContext` is wrapped in React
 * `cache`, which keys on argument identity.
 */
export const QR_HUB_ROLES: readonly BusinessRole[] = ["owner", "manager", "marketing"];
