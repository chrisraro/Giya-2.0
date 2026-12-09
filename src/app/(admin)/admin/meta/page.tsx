import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";

import { buttonVariants } from "@/components/ui/button";
import { canActOnLadder, resolveAdminContext } from "@/features/admin/access";
import { MetaCampaignComposer } from "@/features/integrations/meta/components/meta-campaign-composer";
import { MetaConnectionCard } from "@/features/integrations/meta/components/meta-connection-card";
import { MetaInsightsPanel } from "@/features/integrations/meta/components/meta-insights-panel";
import { loadPublishView } from "@/features/integrations/meta/server/capability";
import { loadInsightsView } from "@/features/integrations/meta/server/insights";
import { readBusinessName } from "@/features/integrations/meta/server/repo";
import { listSelectable, loadIntegrationView } from "@/features/integrations/meta/server/service";

// /admin/meta?business=<id> - the ONLY screen that offers the Meta integration.
//
// Doc 42's 2026-12-10 amendment. The Meta app is unpublished (development
// mode), so Facebook lets only people with a role on the Meta app finish its
// consent dialog. A merchant never has one; a Giya admin does. So an admin
// connects a business's Facebook Page on its behalf, reads its figures and
// posts its announcements from here, and the merchant portal offers none of it.
//
// ONE STATIC PATH, WITH THE BUSINESS IN THE QUERY. The OAuth callback has to
// send the admin somewhere even when it cannot tell which business the attempt
// was for (a rejected state), so the screen must exist without one. Admins
// reach a business from its row on /admin/businesses.
//
// THE GATE. The layout already 404s a non-admin; this repeats it because every
// read below goes through the service role, where RLS is not the fence and
// `resolveAdminContext` is (features/admin/access.ts). `support` is read-only
// everywhere (doc 01): it sees the figures and gets no controls, and the four
// server actions refuse it regardless of what this screen renders.
export const dynamic = "force-dynamic";

interface AdminMetaPageProps {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

function readParam(
  params: Record<string, string | string[] | undefined>,
  key: string,
): string | null {
  const value = params[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export default async function AdminMetaPage({ searchParams }: AdminMetaPageProps) {
  const admin = await resolveAdminContext();
  if (admin === null) notFound();

  const params = searchParams ? await searchParams : {};
  const outcome = readParam(params, "meta");
  const businessParam = readParam(params, "business");
  const businessId =
    businessParam !== null && z.uuid().safeParse(businessParam).success ? businessParam : null;

  if (businessId === null) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-headline-s text-on-surface">Facebook</h1>
        {outcome !== null ? (
          <p className="rounded-md3-sm bg-surface-container-highest p-3 text-body-m text-on-surface-variant">
            That connection attempt did not finish, and nothing was connected. Choose the business
            again to retry.
          </p>
        ) : null}
        <p className="text-body-m text-on-surface-variant">
          Facebook Pages are connected and managed here by the Giya team, one business at a time.
          Open a business from the list and choose Facebook.
        </p>
        <Link
          href="/admin/businesses?filter=active"
          className={buttonVariants({ variant: "filled", className: "self-start" })}
        >
          Choose a business
        </Link>
      </div>
    );
  }

  const businessName = await readBusinessName(businessId);
  if (businessName === null) notFound();

  const canManage = canActOnLadder(admin.role);
  const selectionId = canManage ? readParam(params, "sid") : null;

  // All non-throwing by contract (see their headers), and sequential on
  // purpose: insights and publish both go through `readGrantedScopes`, which
  // is memoized per request, so running them in parallel would double the
  // debug_token traffic through a breaker that opens after five failures.
  const integration = await loadIntegrationView({ businessId, canManage });
  const selectablePages =
    selectionId === null
      ? []
      : ((await listSelectable({ selectionId, businessId, userId: admin.userId })) ?? []);
  const insights = await loadInsightsView({ businessId });
  const publish = await loadPublishView({ businessId, canManage });

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-headline-s text-on-surface">Facebook for {businessName}</h1>
        <p className="text-body-m text-on-surface-variant">
          You are acting on this business&apos;s behalf. Everything you do here is recorded in the
          audit log under your name.
        </p>
      </div>

      <MetaConnectionCard
        businessId={businessId}
        view={integration}
        outcome={outcome}
        selectionId={selectablePages.length > 0 ? selectionId : null}
        selectablePages={selectablePages}
      />
      <MetaInsightsPanel view={insights} />
      <MetaCampaignComposer businessId={businessId} view={publish} />
    </div>
  );
}
