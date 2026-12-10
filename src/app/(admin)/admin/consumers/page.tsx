import { notFound } from "next/navigation";

import { canActOnLadder, resolveAdminContext } from "@/features/admin/access";
import { searchConsumers } from "@/features/admin/consumers";
import { AdminConsumersScreen } from "@/features/admin/consumers-screen";

export const dynamic = "force-dynamic";

interface AdminConsumersPageProps {
  searchParams?: Promise<{ q?: string | string[] }>;
}

// The gate comes first and nothing is read before it: `searchConsumers` is a
// service-role read of every account on the platform, with no RLS behind it
// (see features/admin/access.ts). Support passes the gate and gets the list
// with `canAct` false, per doc 01's matrix.
export default async function AdminConsumersPage({ searchParams }: AdminConsumersPageProps) {
  const admin = await resolveAdminContext();
  if (admin === null) notFound();

  const params = searchParams ? await searchParams : {};
  // `?q=a&q=b` arrives as an array; that is not a search anyone typed.
  const q = typeof params.q === "string" ? params.q : undefined;

  const result = await searchConsumers(q);

  return (
    <AdminConsumersScreen
      items={result?.items ?? []}
      query={result?.query ?? null}
      tooShort={result?.tooShort ?? false}
      partialEmail={result?.partialEmail ?? false}
      canAct={canActOnLadder(admin.role)}
      unavailable={result === null}
    />
  );
}
