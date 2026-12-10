import { notFound } from "next/navigation";

import { canActOnLadder, resolveAdminContext } from "@/features/admin/access";
import { listReviewsForModeration } from "@/features/admin/reviews";
import { AdminReviewsScreen } from "@/features/admin/reviews-screen";

export const dynamic = "force-dynamic";

// The gate comes first and nothing is read before it: `listReviewsForModeration`
// is a service-role read of every review on the platform, with no RLS behind it
// (see features/admin/access.ts). Support passes the gate and gets the list
// with `canAct` false, per doc 01's matrix.
export default async function AdminReviewsPage() {
  const admin = await resolveAdminContext();
  if (admin === null) notFound();

  const view = await listReviewsForModeration();

  return (
    <AdminReviewsScreen
      items={view?.items ?? []}
      reportedCount={view?.reportedCount ?? 0}
      canAct={canActOnLadder(admin.role)}
      unavailable={view === null}
      notMigrated={view !== null && !view.available}
    />
  );
}
