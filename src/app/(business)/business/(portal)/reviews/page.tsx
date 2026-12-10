import Link from "next/link";
import { redirect } from "next/navigation";

import { EmptyState } from "@/components/consumer/empty-state";
import { buttonVariants } from "@/components/ui/button";
import { resolveStaffContext } from "@/features/businesses/server/resolve-owner-business";
import { PortalReviewCard } from "@/features/reviews/components/portal-review-card";
import { REVIEWS_PORTAL_ROLES } from "@/features/reviews/roles";
import { getPortalReviews } from "@/features/reviews/server/service";
import { cn } from "@/lib/utils";

// /business/reviews - what customers wrote about this shop, with a public
// reply and a report to Giya for each (docs/20-data/25, 26 A25.10).
//
// TENANCY: `resolveStaffContext` resolves the caller's business and role from
// `business_staff` under the caller's own session. The only thing the URL
// carries is a pagination cursor, which cannot name a business; and
// `list_reviews_for_business` re-checks the membership in SQL.
export const dynamic = "force-dynamic";

export default async function BusinessReviewsPage({
  searchParams,
}: {
  searchParams?: Promise<{ cursor?: string | string[] }>;
}) {
  const context = await resolveStaffContext(REVIEWS_PORTAL_ROLES);
  if (context === null) {
    // The layout already redirected non-members and suspended businesses;
    // reaching here means a role with no reviews grant (marketing, cashier).
    redirect("/business/dashboard");
  }

  const params = searchParams ? await searchParams : {};
  const cursor = typeof params.cursor === "string" ? params.cursor : null;
  const page = await getPortalReviews({ businessId: context.businessId, cursor });

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <header>
        <h1 className="text-headline-s text-on-surface">Reviews</h1>
        <p className="mt-1 text-body-s text-on-surface-variant">
          What customers wrote about {context.businessName}. Only customers who earned points from
          a receipt here can review. You can reply in public, or report a review to Giya. You
          cannot edit, hide or delete a review.
        </p>
      </header>

      {!page.available ? (
        <EmptyState
          icon="chat"
          title="Reviews are not switched on yet"
          body="Customers will be able to review your shop soon. Nothing is needed from you."
        />
      ) : page.items.length === 0 ? (
        <EmptyState
          icon="chat"
          title={cursor ? "No older reviews" : "No reviews yet"}
          body={
            cursor
              ? "You have reached the first review."
              : "When a customer reviews your shop, it appears here and on your shop's page."
          }
        />
      ) : (
        <ul className="flex flex-col gap-3">
          {page.items.map((review) => (
            <PortalReviewCard key={review.id} review={review} />
          ))}
        </ul>
      )}

      <div className="flex flex-wrap gap-2">
        {cursor ? (
          <Link href="/business/reviews" className={cn(buttonVariants({ variant: "text" }))}>
            Back to newest
          </Link>
        ) : null}
        {page.nextCursor ? (
          <Link
            href={`/business/reviews?cursor=${encodeURIComponent(page.nextCursor)}`}
            className={cn(buttonVariants({ variant: "outlined" }))}
          >
            Older reviews
          </Link>
        ) : null}
      </div>
    </div>
  );
}
