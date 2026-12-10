import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { ReceiptOutbox } from "@/components/pwa/receipt-outbox";
import { listActiveBusinesses } from "@/features/businesses/server/public-repo";
import { ReceiptCapture } from "@/features/receipts/components/receipt-capture";
import { ScanBusinessChooser } from "@/features/receipts/components/scan-business-chooser";
import { ScanPreview } from "@/features/receipts/components/scan-preview";
import {
  parseBusinessIdParam,
  parseStoreQueryParam,
  shouldShowOcrStubNote,
} from "@/features/receipts/scan-entry";
import { loadScanPreviewRule } from "@/features/receipts/server/preview-rule";
import { loadScanTargets } from "@/features/receipts/server/scan-targets";
import { getRequestUser } from "@/lib/supabase/request-user";

export const metadata: Metadata = {
  title: "Scan a receipt | Giya",
};

// Reads searchParams, so this renders per request. Nothing here is cacheable
// anyway: the pre-bound business comes from the link the consumer followed.
export const dynamic = "force-dynamic";

type ScanSearchParams = Record<string, string | string[] | undefined>;

export default async function ScanPage({
  searchParams,
}: {
  searchParams: Promise<ScanSearchParams>;
}) {
  const params = await searchParams;
  const businessId = parseBusinessIdParam(params.business ?? params.business_id);

  // NO BUSINESS, NO CAMERA. Generic scan is `[V1]` in doc 33's route table and
  // the pipeline never implemented it: buildMatchCandidates only ever offers
  // the pre-bound business, so an unbound receipt scores against nothing and is
  // rejected `wrong_business`, and receipts_sha_unique (total, includes
  // rejected rows) then blocks re-submitting the same photo from the right
  // store page. Rendering the capture flow here would hand the consumer a
  // guaranteed rejection and burn their receipt. The chooser is the fix: pick
  // the shop, land on /scan?business={id}, which is the flow that works.
  //
  // parseBusinessIdParam drops anything that is not a UUID, so a hand-typed
  // `?business=coffee` arrives here as undefined and lands on the chooser too.
  if (businessId === undefined) {
    const query = parseStoreQueryParam(params.q);
    const targets = await loadScanTargets({ query });

    return (
      <main className="mx-auto flex max-w-md flex-col gap-4 px-4 pt-6 pb-8">
        <div>
          <h1 className="text-headline-m text-on-surface">Which shop is this from?</h1>
        </div>

        <ScanBusinessChooser
          recent={targets.recent}
          businesses={targets.businesses}
          query={query}
          truncated={targets.truncated}
        />
      </main>
    );
  }

  // WHOSE PHONE THIS IS. Both islands below are scoped to it: the queue card
  // shows only this consumer's rows and drains only those, and the capture
  // screen stamps it on anything it queues. Without it, a shared phone hands
  // the previous consumer's queued receipts to the next one, and the drain
  // deletes them on the 403 the user-scoped storage path guarantees. See
  // src/features/pwa/outbox.ts.
  //
  // `notFound()`, matching /receipts: middleware already redirects a signed-out
  // visitor away from /scan (src/middleware.ts), so this is the belt to that
  // brace and not the gate.
  //
  // The request-scoped cached read: the consumer layout already asked, so this
  // costs no second Auth round trip (src/lib/supabase/request-user.ts).
  const {
    data: { user },
  } = await getRequestUser();
  if (!user) notFound();

  // Read on the SERVER: OCR_SERVICE_URL is a server secret and must not be
  // inlined into the client bundle. Only the boolean crosses the boundary, and
  // it is false in production by construction (see shouldShowOcrStubNote).
  const showOcrStubNote = shouldShowOcrStubNote({
    nodeEnv: process.env.NODE_ENV,
    ocrServiceUrl: process.env.OCR_SERVICE_URL,
  });

  // THE ESTIMATE IS OPTIONAL; THE CAMERA IS NOT.
  //
  // Both reads exist only to feed the "~N pts at <shop>" preview, and both
  // degrade to "no preview" rather than take down the capture flow, which is
  // the money path this page exists for. BOTH throw on a query error (house
  // convention) and BOTH are caught here, deliberately, for that reason.
  //
  // The catalog read is caught on THIS path only. On the chooser path above,
  // the catalog is the page, and an empty list of shops during an outage would
  // tell the consumer there is nowhere to scan; there the throw is correct and
  // is left alone.
  //
  // ---------------------------------------------------------------------------
  // AUTHORIZATION FIRST, PRIVILEGED READ SECOND. THESE ARE SEQUENTIAL ON PURPOSE.
  // ---------------------------------------------------------------------------
  // `listActiveBusinesses` is the consumer's own RLS-scoped read and is the only
  // thing on this page that answers "may this person see this shop at all".
  // `loadScanPreviewRule` runs under service_role and is fenced by nothing: it
  // returns the base rule of a suspended, deactivated or soft-deleted business
  // just as readily as a live one.
  //
  // Running them in one Promise.all and discarding the rule at render time was
  // the obvious shape and the wrong one. Nothing leaked, but only because the
  // JSX happened to check for a business it could name - which makes "we never
  // read a rule for a business the consumer cannot see" true by render-time
  // accident rather than by construction, and one refactor from being false.
  // The privileged call is now unreachable unless the unprivileged one has
  // already said yes.
  //
  // Cost: one extra round trip, on the estimate path only, on a page that is
  // already force-dynamic and whose capture flow waits on neither read.
  //
  // A failed read lands here as `null`, which is the same value a shop the
  // consumer may not see produces. That is the right collapse: both mean "no
  // shop to name", the estimate is dropped, and the privileged rule read below
  // stays unreachable. A failed read is emphatically NOT permission to run it.
  const boundBusiness = await listActiveBusinesses({ ids: [businessId], limit: 1 })
    .then((found) => found[0] ?? null)
    .catch((error: unknown) => {
      console.error("[scan] catalog read failed; rendering /scan without the estimate", error);
      return null;
    });

  // One value rather than a business and a rule checked separately at render:
  // after the sequencing above, "no business" and "no rule" are not independent
  // states, and a second render-time guard for the first of them would be a
  // guard whose removal changes nothing.
  const estimate =
    boundBusiness === null
      ? null
      : await loadScanPreviewRule(businessId)
          .then((rule) => (rule === null ? null : { businessName: boundBusiness.name, rule }))
          .catch((error: unknown) => {
            console.error(
              "[scan] preview rule read failed; rendering /scan without the estimate",
              error,
            );
            return null;
          });

  return (
    <main className="mx-auto flex max-w-md flex-col gap-4 px-4 pt-6 pb-8">
      <div>
        <h1 className="text-headline-m text-on-surface">Scan a receipt</h1>
        <p className="mt-1 text-body-m text-on-surface-variant">
          Take a photo of your receipt to earn points.
        </p>
      </div>

      {/*
        Doc 41 section 3: the persistent queue card lives on /scan and
        /receipts. Above the capture flow on this screen, because a consumer
        standing in a shop with ten unsent receipts needs to know that before
        they take an eleventh that the cap will refuse. It is a client
        component and renders nothing for an empty queue, so it costs a page
        with no backlog one IndexedDB read.
      */}
      <ReceiptOutbox userId={user.id} />

      <ReceiptCapture
        businessId={businessId}
        userId={user.id}
        showOcrStubNote={showOcrStubNote}
      />

      {/* Rendered ONLY with both a shop to name and that shop's own rule to
          compute under. ScanPreview falls back to 1 point per peso when given
          no rule, and a shop earning 1 point per ₱50 would then be quoted
          double what its receipts actually pay. Nothing beats a wrong number
          here, so the guard is on the page rather than inside the component. */}
      {estimate === null ? null : (
        <ScanPreview businessName={estimate.businessName} rule={estimate.rule} />
      )}
    </main>
  );
}
