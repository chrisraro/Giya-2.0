import { notFound } from "next/navigation";

import { resolveAdminContext } from "@/features/admin/access";
import { listPlatformAdmins } from "@/features/admin/admins";
import { AdminAdminsScreen } from "@/features/admin/admins-screen";

export const dynamic = "force-dynamic";

// The gate comes first: the roster is a service-role read. Every admin role
// may see it; only a super_admin gets controls (doc 31 section 4.1), and the
// role used here is the one `resolveAdminContext` read from `platform_admins`,
// not a claim. The server actions re-check it again before any write.
export default async function AdminAdminsPage() {
  const admin = await resolveAdminContext();
  if (admin === null) notFound();

  const items = await listPlatformAdmins();

  return (
    <AdminAdminsScreen
      items={items}
      canManage={admin.role === "super_admin"}
      selfId={admin.userId}
    />
  );
}
