import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { Card } from "@/components/ui/card";
import { StorefrontQrCard } from "@/features/businesses/qr/components/storefront-qr-card";
import { QR_HUB_ROLES } from "@/features/businesses/qr/roles";
import { resolveStaffContext } from "@/features/businesses/server/resolve-owner-business";

// /business/qr - the QR hub (doc 32 section 10).
//
// This file lives under (portal) on purpose. It used to sit beside the group,
// which meant the portal layout never ran for it: no chrome, and neither the
// membership redirect nor the suspended-business gate. The URL is unchanged
// (route groups are not path segments).
//
// TENANCY: `resolveStaffContext` resolves the caller's business and role from
// `business_staff` under the caller's own session. There is no route segment
// or parameter here that can name a business.
export const dynamic = "force-dynamic";

/**
 * Origin the printed link must use. NEXT_PUBLIC_APP_URL when it is set (the
 * same variable the auth pages and /auth/callback build links from), otherwise
 * the host this request came in on, so a link is never printed for a domain the
 * app is not actually served from.
 */
async function publicOrigin(): Promise<string> {
  const configured = process.env.NEXT_PUBLIC_APP_URL;
  if (configured) return configured.replace(/\/$/, "");

  const requestHeaders = await headers();
  const host = requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host");
  if (!host) return "";
  return `${requestHeaders.get("x-forwarded-proto") ?? "https"}://${host}`;
}

export default async function QrHubPage() {
  const context = await resolveStaffContext(QR_HUB_ROLES);
  if (context === null) {
    // The portal layout already redirected non-members and suspended
    // businesses; reaching here means an active member whose role has no
    // business on this screen (a cashier, see QR_HUB_ROLES). Same destination
    // as /business/staff, and the dashboard sends a cashier on to the scanner.
    redirect("/business/dashboard");
  }

  // The shop's public page. This used to be https://giya.app/q/<slug>, but
  // /q/[code] resolves against qr_codes.code, which nothing writes yet, so
  // every scan of a printed code fell through to /discover.
  const storefrontUrl = `${await publicOrigin()}/b/${context.businessSlug}`;

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      <header>
        <h1 className="text-headline-s text-on-surface">QR Code Hub</h1>
        <p className="mt-1 text-body-s text-on-surface-variant">
          The code customers scan to open {context.businessName} on Giya.
        </p>
      </header>

      <div className="grid gap-6 md:grid-cols-2">
        <Card variant="outlined" className="flex flex-col gap-4 p-6">
          <div>
            <h2 className="text-title-m font-bold text-on-surface">Storefront QR Code</h2>
            <p className="mt-1 text-body-s text-on-surface-variant">
              Print this and put it on your counter or table tops. Scanning it opens your
              shop&apos;s page on Giya.
            </p>
          </div>
          <StorefrontQrCard url={storefrontUrl} businessName={context.businessName} />
        </Card>

        <Card variant="filled" className="border border-outline-variant bg-surface-container p-6">
          <h2 className="mb-2 text-title-m font-bold text-on-surface">Campaign QR Codes</h2>
          <p className="text-body-s text-on-surface-variant">
            QR codes for individual promo campaigns or seasonal events are not available yet.
          </p>
        </Card>
      </div>
    </div>
  );
}
