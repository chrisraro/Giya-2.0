import { EmptyState } from "@/components/consumer/empty-state";
import { cn } from "@/lib/utils";

import { AddAdminForm, AdminRowControls } from "./admins-panel";
import type { PlatformAdminItem } from "./types";

// ===========================================================================
// `/admin/admins` (doc 31 section 4.1): who the platform admins are.
//
// Every admin role may READ this list; doc 01's matrix gives the WRITES to
// super_admin alone. So `canManage` decides whether the controls exist at all:
// an `admin` or `support` gets the roster and a sentence saying who can change
// it, with no button to press and be refused by.
//
// Nothing here is invented. The page this replaces once listed a hard-coded
// "Primary Super Admin" under a protection badge that no code enforced; every
// row below is a `platform_admins` row, and the last-super_admin rule is real
// and lives in `./admins.ts`.
// ===========================================================================

const ROLE_LABELS: Record<string, string> = {
  super_admin: "Super admin",
  admin: "Admin",
  support: "Support",
};

function AdminCard({
  item,
  canManage,
  isSelf,
}: {
  item: PlatformAdminItem;
  canManage: boolean;
  isSelf: boolean;
}) {
  const headingId = `admin-${item.userId}`;

  return (
    <li
      aria-labelledby={headingId}
      className="flex flex-col gap-4 rounded-md3-md border border-outline-variant bg-surface-container-lowest p-5 shadow-xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id={headingId} className="truncate text-title-m font-semibold text-on-surface">
            {item.displayName ?? "Name not read"}
          </h2>
          <p
            className={cn(
              "truncate text-body-s",
              item.email === null ? "text-on-surface-variant" : "text-on-surface",
            )}
          >
            {item.email ?? "Not read"}
          </p>
          {isSelf && <p className="text-label-s text-on-surface-variant">This is you</p>}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <span className="inline-flex items-center rounded-full bg-surface-container-high px-2.5 py-0.5 text-label-m text-on-surface">
            {ROLE_LABELS[item.role] ?? item.role}
          </span>
          <span
            className={cn(
              "inline-flex items-center rounded-full px-2.5 py-0.5 text-label-m",
              item.isActive
                ? "bg-secondary-container text-on-secondary-container"
                : "bg-error-container text-on-error-container",
            )}
          >
            {item.isActive ? "Active" : "Deactivated"}
          </span>
        </div>
      </div>

      <p className="text-label-s text-on-surface-variant">Added {item.addedAt.slice(0, 10)}</p>

      {canManage && (
        <AdminRowControls
          userId={item.userId}
          role={item.role}
          isActive={item.isActive}
          isSelf={isSelf}
        />
      )}
    </li>
  );
}

export interface AdminAdminsScreenProps {
  /** Null when the roster could not be read, which is not an empty roster. */
  items: readonly PlatformAdminItem[] | null;
  /** True for a super_admin only. */
  canManage: boolean;
  /** The signed-in admin's own id, so their row can say so. */
  selfId: string;
}

export function AdminAdminsScreen({ items, canManage, selfId }: AdminAdminsScreenProps) {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-headline-s font-bold text-on-surface">Platform Admin Roster</h1>
        <p className="text-body-s text-on-surface-variant">
          Everyone with access to this portal. Every change here is recorded with a reason, and
          there must always be at least one active super admin.
        </p>
      </div>

      {!canManage && (
        <p
          role="note"
          className="rounded-md3-sm border border-outline bg-surface-container p-3 text-body-s text-on-surface"
        >
          Only a super admin can add, change or deactivate an admin. You can see the roster and
          change nothing on it.
        </p>
      )}

      {canManage && <AddAdminForm />}

      {items === null ? (
        <div
          role="alert"
          className="rounded-md3-md border border-outline bg-surface-container p-4 text-body-m text-on-surface"
        >
          The roster cannot be loaded right now. Do not read this as there being no admins. Try
          again shortly.
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon="admin_panel_settings"
          title="No platform admins are listed"
          body="The roster read came back empty."
          className="border border-outline-variant bg-surface-container-lowest"
        />
      ) : (
        <ul className="flex flex-col gap-4">
          {items.map((item) => (
            <AdminCard
              key={item.userId}
              item={item}
              canManage={canManage}
              isSelf={item.userId === selfId}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
