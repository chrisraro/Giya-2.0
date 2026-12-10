"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Logo } from "@/components/brand/logo";
// Both modules are a constant plus a type-only import, so pulling them into
// this client component ships no server code.
import { QR_HUB_ROLES } from "@/features/businesses/qr/roles";
import { RECEIPT_TEMPLATE_ROLES } from "@/features/receipts/templates/roles";
import { REVIEWS_PORTAL_ROLES } from "@/features/reviews/roles";
import { cn } from "@/lib/utils";

const RECEIPTS_HREF = "/business/receipts";

interface NavItem {
  href: string;
  label: string;
  icon: string;
  /**
   * When set, the entry is listed only for these roles, and not at all while
   * the role is unknown. It is the SAME constant the page gates on, so the
   * rail cannot offer a screen that would bounce the person back to the
   * dashboard. Entries without it keep the older behaviour: listed for every
   * role except the cashier.
   */
  roles?: readonly string[];
}

const NAV_ITEMS: readonly NavItem[] = [
  { href: "/business/dashboard", label: "Dashboard", icon: "space_dashboard" },
  { href: "/business/redeem", label: "Redeem", icon: "qr_code_scanner" },
  { href: RECEIPTS_HREF, label: "Receipts", icon: "receipt_long" },
  { href: "/business/templates", label: "Receipt templates", icon: "receipt", roles: RECEIPT_TEMPLATE_ROLES },
  { href: "/business/campaigns", label: "Campaigns", icon: "campaign" },
  { href: "/business/marketing", label: "Marketing", icon: "ads_click" },
  { href: "/business/qr", label: "QR codes", icon: "qr_code_2", roles: QR_HUB_ROLES },
  { href: "/business/menu", label: "Menu", icon: "restaurant_menu" },
  { href: "/business/customers", label: "Customers", icon: "group" },
  { href: "/business/reviews", label: "Reviews", icon: "chat", roles: REVIEWS_PORTAL_ROLES },
  { href: "/business/rewards", label: "Rewards", icon: "redeem" },
  { href: "/business/staff", label: "Staff", icon: "group_add" },
  { href: "/business/settings", label: "Settings", icon: "settings" },
];

/**
 * A cashier's whole portal is the redeem scanner (onboarding spec 2026-11-10,
 * section 1), so their rail lists that and nothing they would be turned away
 * from. This is navigation, not authorization: each screen keeps its own
 * server-side role gate.
 */
const CASHIER_HREFS: readonly string[] = ["/business/redeem"];

/** Above this the badge reads "99+", matching PENDING_COUNT_CAP in the queue reader. */
const BADGE_CAP = 99;

export interface SidebarProps {
  /** Whether the mobile drawer variant is open. Desktop rail always renders. */
  mobileOpen: boolean;
  onMobileClose: () => void;
  /**
   * Receipts waiting on a human decision at the caller's business (doc 36
   * Stage 9's queue, resolved server-side in the portal layout). Zero renders
   * no badge at all: an empty review queue is the steady state and a permanent
   * "0" would train people to ignore the one place a number matters.
   *
   * NULL means the count could not be read, and renders the same way: no badge.
   * That is deliberate, and it is not the same reasoning as zero. A badge here
   * is a number people act on, so a WRONG number is worse than no number; the
   * queue screen itself carries the "cannot be loaded" message, and it is the
   * surface that can explain it.
   */
  pendingReviewCount?: number | null;
  /**
   * The caller's `business_staff.role` in the business the portal is showing.
   * `staff` (cashier) narrows the rail to Redeem; entries with a `roles` list
   * are shown only to those roles.
   */
  role?: string | null;
}

function NavList({
  pendingReviewCount = 0,
  pathname,
  role = null,
  onNavigate = () => {},
}: {
  pathname: string;
  pendingReviewCount?: number | null;
  role?: string | null;
  onNavigate?: () => void;
}) {
  const items = NAV_ITEMS.filter((item) => {
    if (role === "staff") return CASHIER_HREFS.includes(item.href);
    if (item.roles === undefined) return true;
    return role !== null && item.roles.includes(role);
  });
  // Null (unreadable) and 0 (nothing waiting) both come out as no badge.
  const pending = pendingReviewCount ?? 0;
  return (
    <ul className="flex flex-col gap-1">
      {items.map((item) => {
        const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
        const badge = item.href === RECEIPTS_HREF && pending > 0;
        const badgeLabel = pending > BADGE_CAP ? `${BADGE_CAP}+` : String(pending);
        return (
          <li key={item.href}>
            <Link
              href={item.href}
              aria-current={active ? "page" : undefined}
              onClick={onNavigate}
              className={cn(
                "flex items-center gap-3 rounded-full px-4 py-2.5 text-label-l outline-none transition-colors duration-200 ease-standard",
                "focus-visible:ring-2 focus-visible:ring-secondary",
                active
                  ? "bg-secondary-container text-on-secondary-container"
                  : "text-on-surface-variant hover:bg-surface-container-high",
              )}
            >
              <span
                aria-hidden
                className={cn("material-symbols-rounded text-[20px]", active && "is-filled")}
              >
                {item.icon}
              </span>
              {item.label}
              {badge && (
                <span
                  // Error tokens, not tertiary: Mango is reserved for rewards
                  // language, and a review backlog is not a reward.
                  className="ml-auto inline-flex min-w-6 items-center justify-center rounded-full bg-error-container px-2 py-0.5 font-mono text-label-s text-on-error-container"
                >
                  <span className="sr-only">{`${badgeLabel} receipts waiting for review`}</span>
                  <span aria-hidden>{badgeLabel}</span>
                </span>
              )}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Business portal navigation. Desktop renders a fixed 240px left rail.
 * Mobile renders a slide-in drawer (controlled by `mobileOpen`, triggered
 * from the Topbar hamburger) with a scrim, Escape-to-close, a Tab focus trap
 * scoped to the drawer, body scroll lock while open, and focus returning to
 * the trigger via `onMobileClose`.
 */
export function Sidebar({ mobileOpen, onMobileClose, pendingReviewCount = null, role = null }: SidebarProps) {
  const pathname = usePathname();
  const reduce = useReducedMotion();
  const closeButtonRef = React.useRef<HTMLButtonElement>(null);
  const panelRef = React.useRef<HTMLElement>(null);

  // Escape closes the drawer; Tab/Shift+Tab is trapped among the drawer's
  // own focusable elements so keyboard focus cannot escape into the page
  // behind the scrim while the drawer is open.
  React.useEffect(() => {
    if (!mobileOpen) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onMobileClose();
        return;
      }
      if (event.key !== "Tab" || !panelRef.current) return;

      const focusables = panelRef.current.querySelectorAll<HTMLElement>(
        "a[href], button:not([disabled])",
      );
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!first || !last) return;

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [mobileOpen, onMobileClose]);

  // Lock body scroll while the drawer is open; restore whatever it was on close/unmount.
  React.useEffect(() => {
    if (!mobileOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [mobileOpen]);

  React.useEffect(() => {
    if (mobileOpen) closeButtonRef.current?.focus();
  }, [mobileOpen]);

  return (
    <>
      {/* Desktop rail: fixed 240px (w-60) left column */}
      <nav
        aria-label="Business"
        className={cn(
          "hidden lg:fixed lg:inset-y-0 lg:left-0 lg:z-30 lg:flex lg:w-60 lg:flex-col lg:gap-6",
          "lg:border-r lg:border-outline-variant lg:bg-surface-container lg:px-4 lg:py-6",
        )}
      >
        <Link
          href="/business/dashboard"
          aria-label="Giya business home"
          className="px-2 text-secondary outline-none focus-visible:ring-2 focus-visible:ring-secondary"
        >
          <Logo variant="lockup" />
        </Link>
        <NavList pathname={pathname} pendingReviewCount={pendingReviewCount} role={role} />
      </nav>

      {/* Mobile drawer */}
      <AnimatePresence>
        {mobileOpen && (
          <>
            <motion.div
              key="sidebar-scrim"
              aria-hidden
              onClick={onMobileClose}
              initial={reduce ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={reduce ? {} : { opacity: 0 }}
              transition={{ duration: reduce ? 0 : 0.2 }}
              className="fixed inset-0 z-40 bg-scrim/40 lg:hidden"
            />
            <motion.nav
              key="sidebar-panel"
              ref={panelRef}
              aria-label="Business"
              role="dialog"
              aria-modal="true"
              initial={reduce ? false : { x: "-100%" }}
              animate={{ x: 0 }}
              exit={reduce ? {} : { x: "-100%" }}
              transition={{ duration: reduce ? 0 : 0.25, ease: [0.05, 0.7, 0.1, 1] }}
              className="fixed inset-y-0 left-0 z-50 flex w-72 max-w-[80vw] flex-col gap-6 bg-surface-container px-4 py-6 lg:hidden"
            >
              <div className="flex items-center justify-between">
                <Link
                  href="/business/dashboard"
                  aria-label="Giya business home"
                  onClick={onMobileClose}
                  className="px-2 text-secondary outline-none focus-visible:ring-2 focus-visible:ring-secondary"
                >
                  <Logo variant="lockup" />
                </Link>
                <button
                  ref={closeButtonRef}
                  type="button"
                  aria-label="Close navigation"
                  onClick={onMobileClose}
                  className={cn(
                    "flex size-10 items-center justify-center rounded-full text-on-surface-variant outline-none",
                    "transition-colors duration-200 ease-standard hover:bg-surface-container-high",
                    "focus-visible:ring-2 focus-visible:ring-secondary",
                  )}
                >
                  <span aria-hidden className="material-symbols-rounded">
                    close
                  </span>
                </button>
              </div>
              <NavList
                pathname={pathname}
                pendingReviewCount={pendingReviewCount}
                role={role}
                onNavigate={onMobileClose}
              />
            </motion.nav>
          </>
        )}
      </AnimatePresence>
    </>
  );
}
