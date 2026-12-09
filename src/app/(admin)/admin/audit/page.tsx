import { notFound } from "next/navigation";
import { EmptyState } from "@/components/consumer/empty-state";
import { Card } from "@/components/ui/card";
import { resolveAdminContext } from "@/features/admin/access";

export const dynamic = "force-dynamic";

// Not built yet. This page used to print one invented "job.health_check" row
// stamped with the time of the render - a fabricated entry on a screen that
// claims to be the immutable audit trail. Until it reads audit_logs it says so.
export default async function AdminAuditPage() {
  const adminCtx = await resolveAdminContext();
  if (!adminCtx) notFound();

  return (
    <main className="mx-auto max-w-5xl px-4 py-8">
      <header className="mb-6">
        <h1 className="text-headline-s text-on-surface">System Audit Logs</h1>
        <p className="mt-1 text-body-s text-on-surface-variant">
          Immutable audit trail for all administrative and system lifecycle actions.
        </p>
      </header>

      <Card variant="outlined" className="bg-surface">
        <EmptyState
          icon="construction"
          title="This screen is not built yet"
          body="Actions are still being recorded to the audit log. This viewer does not read it yet, so no records are shown here."
        />
      </Card>
    </main>
  );
}
