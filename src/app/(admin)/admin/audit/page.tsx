import { notFound } from "next/navigation";

import { resolveAdminContext } from "@/features/admin/access";
import { listAuditLog } from "@/features/admin/audit-log";
import { parseAuditFilters } from "@/features/admin/audit-presenter";
import { AdminAuditScreen } from "@/features/admin/audit-screen";

export const dynamic = "force-dynamic";

type Param = string | string[] | undefined;

interface AdminAuditPageProps {
  searchParams?: Promise<{ action?: Param; business?: Param; actor?: Param; cursor?: Param }>;
}

/** A repeated param arrives as an array; treat it as not supplied. */
function one(value: Param): string | undefined {
  return typeof value === "string" ? value : undefined;
}

// The gate comes first: the audit log is read through the service role (0022
// ships no admin policy) and holds platform-level rows no tenant can see. It
// is read-only for every admin role, support included, so there is no `canAct`.
export default async function AdminAuditPage({ searchParams }: AdminAuditPageProps) {
  const admin = await resolveAdminContext();
  if (admin === null) notFound();

  const params = searchParams ? await searchParams : {};
  const { filters, invalid } = parseAuditFilters({
    action: one(params.action),
    business: one(params.business),
    actor: one(params.actor),
  });
  const cursor = one(params.cursor);

  const page = await listAuditLog(filters, cursor);

  return (
    <AdminAuditScreen
      page={page}
      filters={filters}
      invalid={invalid}
      hasCursor={cursor !== undefined}
    />
  );
}
