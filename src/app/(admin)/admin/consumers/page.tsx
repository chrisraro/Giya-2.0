import { notFound } from "next/navigation";
import { EmptyState } from "@/components/consumer/empty-state";
import { Card } from "@/components/ui/card";
import { resolveAdminContext } from "@/features/admin/access";

export const dynamic = "force-dynamic";

// Not built yet. This page used to render a hard-coded "Sample Consumer" row
// with a Suspend button wired to nothing, which an admin would read as real
// data. Until the screen reads real consumers it says so instead.
export default async function AdminConsumersPage() {
  const adminCtx = await resolveAdminContext();
  if (!adminCtx) notFound();

  return (
    <main className="mx-auto max-w-5xl px-4 py-8">
      <header className="mb-6">
        <h1 className="text-headline-s text-on-surface">Consumer Management</h1>
        <p className="mt-1 text-body-s text-on-surface-variant">
          Audit consumer activity, adjust fraud cooldowns, and manage account suspensions.
        </p>
      </header>

      <Card variant="outlined" className="bg-surface">
        <EmptyState
          icon="construction"
          title="This screen is not built yet"
          body="No consumer accounts are listed here yet, and nothing on this page can suspend or change one."
        />
      </Card>
    </main>
  );
}
