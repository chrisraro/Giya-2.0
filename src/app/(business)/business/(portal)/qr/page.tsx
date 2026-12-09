import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { resolvePortalContext } from "@/features/businesses/server/portal-context";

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
  const portalCtx = await resolvePortalContext();
  if (!portalCtx) notFound();

  const business = portalCtx.business;
  // The shop's public page. This used to be https://giya.app/q/<slug>, but
  // /q/[code] resolves against qr_codes.code, which nothing writes yet, so
  // every scan of a printed code fell through to /discover.
  const storefrontUrl = `${await publicOrigin()}/b/${business.slug}`;

  return (
    <main className="mx-auto max-w-4xl px-4 py-8">
      <header className="mb-6">
        <h1 className="text-headline-s text-on-surface">QR Code Hub</h1>
        <p className="mt-1 text-body-s text-on-surface-variant">
          The link your QR codes for {business.name} should point to.
        </p>
      </header>

      <div className="grid gap-6 md:grid-cols-2">
        <Card variant="outlined" className="p-6 bg-surface">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-title-m font-bold text-on-surface">Storefront QR Code</h2>
            <Badge className="bg-primary-container text-on-primary-container">ACTIVE</Badge>
          </div>
          <p className="text-body-s text-on-surface-variant mb-4">
            Encode this link in the QR code on your counter or table tops. It opens your shop&apos;s
            page on Giya.
          </p>

          <div className="rounded-md3-md border border-outline-variant p-4 bg-surface-container/50 text-center font-mono text-label-s text-on-surface break-all">
            {storefrontUrl}
          </div>
        </Card>

        <Card variant="filled" className="p-6 bg-surface-container border border-outline-variant">
          <h2 className="text-title-m font-bold text-on-surface mb-2">Campaign QR Codes</h2>
          <p className="text-body-s text-on-surface-variant">
            QR codes for individual promo campaigns or seasonal events are not available yet.
          </p>
        </Card>
      </div>
    </main>
  );
}
