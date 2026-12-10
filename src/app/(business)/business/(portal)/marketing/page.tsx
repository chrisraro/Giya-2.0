import { redirect } from "next/navigation";

import { Card } from "@/components/ui/card";
import { resolveStaffContext } from "@/features/businesses/server/resolve-owner-business";
import type { StaffContext } from "@/features/businesses/server/resolve-owner-business";
import { EmailCampaignPanel } from "@/features/email-campaigns/components/email-campaign-panel";
import { EMAIL_CAMPAIGN_ROLES } from "@/features/email-campaigns/limits";
import {
  defaultEmailCampaignDeps,
  loadEmailCampaignScreen,
  type EmailCampaignScreen,
} from "@/features/email-campaigns/server/service";
import { BUSINESS_MARKETING_ROLES } from "@/features/integrations/meta/roles";
import { createClient } from "@/lib/supabase/server";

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
//
// EMAIL YOUR CUSTOMERS (doc 32 section 11.1, "Email campaigns") is the one
// thing a merchant can do here themselves. It is shown to the owner and
// managers only, which is narrower than the screen's audience: a send lands in
// customers' inboxes and cannot be recalled. Whether it can be used at all is
// decided on the server (the `email_marketing` flag, email delivery, the shop's
// status); when it cannot, the panel says "not available yet" and why.
export const dynamic = "force-dynamic";

/**
 * The email section, or null for a role that may not send. Its own function so
 * a failure here costs this card and not the screen: the read is wrapped, and
 * an unreadable section renders as a sentence instead of an error page.
 */
async function EmailSection({ context }: { context: StaffContext }) {
  if (!EMAIL_CAMPAIGN_ROLES.includes(context.role)) return null;

  // Only the READ is inside the try. The JSX is built after it, because an
  // error thrown while rendering is not caught by a try around the element.
  let screen: EmailCampaignScreen | null = null;
  try {
    screen = await loadEmailCampaignScreen(
      {
        userId: context.userId,
        businessId: context.businessId,
        businessName: context.businessName,
        businessStatus: context.businessStatus,
      },
      defaultEmailCampaignDeps(await createClient()),
    );
  } catch (error) {
    console.error("[business/marketing] the email section could not be loaded", error);
  }

  if (screen === null) {
    return (
      <Card variant="outlined" className="flex flex-col gap-2 p-4 sm:p-6">
        <h2 className="text-title-m text-on-surface">Email your customers</h2>
        <p role="alert" className="text-body-m text-on-surface-variant">
          This section could not be loaded. Refresh the page to try again.
        </p>
      </Card>
    );
  }

  return (
    <EmailCampaignPanel
      availability={screen.availability}
      recipientCount={screen.recipientCount}
      campaigns={screen.campaigns}
      businessName={context.businessName}
    />
  );
}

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
          Email your customers, and Facebook announcements for your shop.
        </p>
      </div>

      {await EmailSection({ context })}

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
