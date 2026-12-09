import { redirect } from "next/navigation";

import { Card } from "@/components/ui/card";
import { resolveStaffContext } from "@/features/businesses/server/resolve-owner-business";
import { BUSINESS_MARKETING_ROLES } from "@/features/integrations/meta/roles";

// /business/marketing - doc 32 section 11, the marketing hub.
//
// THE FACEBOOK PANELS ARE GONE FROM THIS SCREEN ON PURPOSE (doc 42's
// 2026-12-10 amendment). Giya's Meta app is unpublished, so Facebook lets only
// people with a role on that app complete its consent dialog. A merchant
// pressing Connect here would be refused by Facebook, so the connection, the
// figures and the announcement composer moved to the admin console
// (/admin/meta), where a Giya admin runs them on the business's behalf. They
// come back here when the Meta app passes review; marketing/page.test.tsx goes
// red if a Meta import returns before then.
//
// The role gate stays: it is the screen's audience (doc 32 section 11.1), and
// what returns here later is for the same three roles.
export const dynamic = "force-dynamic";

export default async function BusinessMarketingPage() {
  const context = await resolveStaffContext(BUSINESS_MARKETING_ROLES);
  if (context === null) {
    // The portal layout already turned away non-members. Reaching here means
    // an active member outside the audience, which today is the counter seat.
    redirect("/business/dashboard");
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-headline-s text-on-surface">Marketing</h1>
        <p className="text-body-m text-on-surface-variant">
          Facebook announcements and audience figures for your shop.
        </p>
      </div>

      <Card variant="outlined" className="flex flex-col gap-2 p-4 sm:p-6">
        <h2 className="text-title-m text-on-surface">Facebook is handled for you by the Giya team</h2>
        <p className="text-body-m text-on-surface-variant">
          For now, the Giya team links your Facebook Page and posts your announcements for you.
          Message us with what you would like posted, and add the Giya team to your Page if you
          have not yet. You will be able to do this yourself here once Facebook finishes reviewing
          our app.
        </p>
      </Card>
    </div>
  );
}
