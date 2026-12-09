import type { NextConfig } from "next";

import { supabaseImageRemotePatterns } from "./src/components/consumer/shop-image-host";
import { AVATAR_ACTION_BODY_LIMIT_BYTES } from "./src/features/identity/avatar";
import { buildSecurityHeaders } from "./src/lib/security-headers";

const nextConfig: NextConfig = {
  experimental: {
    serverActions: {
      /**
       * Next's default is 1 MB (`defaultActionBodySizeLimit` in
       * next/dist/build/templates/app-page.js), and anything larger is answered
       * with a 413 BEFORE the action function is entered.
       *
       * `saveConsumerAvatar` carries a File through a Server Action, so the
       * default silently capped avatar uploads at 1 MB - well under the 4-6MB a
       * phone camera actually produces, which is the case the upload path was
       * designed around. The action's own size check and its "larger than 8 MB"
       * copy were unreachable, and the failure was a thrown 413 nothing caught:
       * the controls greyed out and the screen said nothing.
       *
       * Imported rather than written as a literal so the two files cannot drift.
       * src/features/identity/avatar.test.ts asserts this value IS
       * AVATAR_ACTION_BODY_LIMIT_BYTES and that it clears
       * AVATAR_MAX_UPLOAD_BYTES.
       *
       * A number is bytes; a string would be parsed by `bytes`. Bytes are used
       * here so the assertion compares numbers rather than parsing a unit
       * suffix back out of a string.
       */
      bodySizeLimit: AVATAR_ACTION_BODY_LIMIT_BYTES,
    },
  },
  images: {
    // Shop logos and covers (src/components/consumer/shop-image.tsx) are public
    // objects on the project's own Supabase storage. The host is derived here,
    // at config load, from the same variable the app uses - and the helper
    // returns [] instead of throwing when it is a placeholder or missing, as it
    // is in the CI build (https://example.supabase.co). No pattern just means
    // those images render unoptimized; a throw would fail `next build`.
    //
    // The CSP needs nothing new: optimized images are same-origin
    // (/_next/image, covered by img-src 'self'), and src/proxy.ts already
    // excludes /_next/image from its matcher.
    remotePatterns: supabaseImageRemotePatterns(process.env.NEXT_PUBLIC_SUPABASE_URL),
  },
  // Doc 15 "Transport & headers": baseline headers on every route. Built from env at
  // config load; the CSP is split: safe directives enforced, allow-list report-only (see src/lib/security-headers.ts).
  async headers() {
    return [
      {
        source: "/:path*",
        headers: buildSecurityHeaders(
          {
            NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
            SENTRY_DSN: process.env.SENTRY_DSN,
          },
          { dev: process.env.NODE_ENV !== "production" },
        ),
      },
    ];
  },
};

export default nextConfig;
