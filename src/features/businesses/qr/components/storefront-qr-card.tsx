"use client";

import { QRCodeSVG } from "qrcode.react";

import { Button } from "@/components/ui/button";

// The scannable storefront code and its Print button (doc 32 section 10).
//
// A client component for two reasons: `window.print()` needs a click handler,
// and qrcode.react is the same client-side renderer the consumer's redemption
// screen uses (src/features/rewards/components/redemption-qr.tsx), so there is
// one QR implementation in the app rather than two.

/**
 * Print rules, shipped with the card rather than in globals.css so they only
 * exist while this screen is mounted and cannot change how any other page
 * prints.
 *
 * `visibility`, not `display: none`, hides the rest: the card sits deep inside
 * the portal shell, and `display: none` on any ancestor would take the card
 * with it. Hidden-but-laid-out ancestors would still leave the card wherever
 * the shell put it (beside an invisible sidebar), so it is lifted out and
 * centred on the sheet.
 *
 * Black on white is forced for the same reason redemption-qr.tsx hard-codes a
 * white card: MD3 surface and on-surface roles flip in dark theme, and a sheet
 * of paper is not a themed surface. Browsers also drop backgrounds when
 * printing, so light-on-dark text would print as nothing at all.
 */
const PRINT_CSS = `
@media print {
  body * { visibility: hidden; }
  [data-qr-print-area], [data-qr-print-area] * { visibility: visible; }
  [data-qr-print-area] {
    position: fixed;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8mm;
    background: white;
    color: black;
    box-shadow: none;
    border-radius: 0;
  }
  [data-qr-print-area] svg { width: 90mm; height: 90mm; }
}
`;

export interface StorefrontQrCardProps {
  /** The shop's public page, `<origin>/b/<slug>`. Encoded verbatim. */
  url: string;
  businessName: string;
}

export function StorefrontQrCard({ url, businessName }: StorefrontQrCardProps) {
  return (
    <div className="flex flex-col items-center gap-4">
      <style>{PRINT_CSS}</style>

      {/* Hard-coded white with black text, not surface tokens: see PRINT_CSS
          and the QR CONTRAST note in redemption-qr.tsx. A camera has to read
          this off a screen in dark mode too. QRCodeSVG's own defaults are
          already black on white. */}
      <div
        data-qr-print-area
        className="flex w-full flex-col items-center gap-3 rounded-md3-lg bg-white p-6 text-center text-black shadow-md"
      >
        <p className="text-title-m">{businessName}</p>
        {/* Level M (about 15% recovery) rather than the library's default L:
            this code lives on a counter, where it gets scuffed and laminated. */}
        <QRCodeSVG
          value={url}
          size={224}
          level="M"
          title={`QR code that opens ${businessName} on Giya`}
          className="h-auto max-w-full"
        />
        <p className="font-mono text-label-s break-all">{url}</p>
      </div>

      <Button type="button" variant="tonal" onClick={() => window.print()} className="gap-2">
        <span aria-hidden className="material-symbols-rounded text-[18px]">
          print
        </span>
        Print QR code
      </Button>
    </div>
  );
}
