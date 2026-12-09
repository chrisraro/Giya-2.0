import { notFound } from "next/navigation";
import { EmptyState } from "@/components/consumer/empty-state";
import { Card } from "@/components/ui/card";
import { resolveAdminContext } from "@/features/admin/access";

export const dynamic = "force-dynamic";

// Not built yet. This page used to list a hard-coded "Primary Super Admin"
// account under a "LAST_SUPER_ADMIN Protected" badge; neither came from
// platform_admins. Until the roster is read from the table it says so.
export default async function AdminAdminsPage() {
  const adminCtx = await resolveAdminContext();
  if (!adminCtx) notFound();

  return (
    <main className="mx-auto max-w-5xl px-4 py-8">
      <header className="mb-6">
        <h1 className="text-headline-s text-on-surface">Platform Admin Roster</h1>
        <p className="mt-1 text-body-s text-on-surface-variant">
          Manage back-office administrator credentials and roles.
        </p>
      </header>

      <Card variant="outlined" className="bg-surface">
        <EmptyState
          icon="construction"
          title="This screen is not built yet"
          body="Administrator accounts are not listed here yet, and nothing on this page can add, remove or change one."
        />
      </Card>
    </main>
  );
}
