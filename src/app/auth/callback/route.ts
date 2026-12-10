import { NextResponse, type NextRequest } from "next/server";

import {
  LEGAL_ACCEPTANCE_COOKIE,
  LEGAL_ACCEPTANCE_COOKIE_PATH,
  isCurrentLegalAcceptanceClaim,
  legalAcceptanceUrl,
} from "@/features/identity/consents";
import { registerDevice } from "@/features/identity/server/devices";
import { requestIp, settleLegalAcceptance } from "@/features/identity/server/legal-acceptance";
import { createClient } from "@/lib/supabase/server";
import { getSafeRedirect } from "@/lib/auth/safe-redirect";

// Completes the Supabase PKCE email-confirmation / OAuth handshake: swaps
// the one-time `code` for a session (which writes the auth cookies via the
// server client's setAll), then redirects to a validated internal `next`
// path. Any failure (missing code, exchange error) sends the user back to
// /login with a notice rather than leaking the raw error or, worse,
// honoring an unvalidated `next` as an open redirect.
//
// WHY `next` STILL DEFAULTS TO /home:
//
// The default is for arrivals that carry no destination of their own, which
// in practice means a confirmation link opened long after signup or an OAuth
// provider round trip started somewhere that did not set one. /home is the
// right landing spot for those, and it is now SAFE for an account that never
// finished onboarding: the consumer layout gates on profiles.onboarded_at and
// forwards an un-onboarded consumer to /onboarding. Before that gate existed,
// this default was the hole people fell through - hard-coding /onboarding
// here instead would only have moved the hole, since it would then have
// re-run the wizard for everyone who had already completed it.
export async function GET(request: NextRequest) {
  const requestUrl = new URL(request.url);
  const origin = (process.env.NEXT_PUBLIC_APP_URL || requestUrl.origin).replace(/\/$/, "");
  const searchParams = requestUrl.searchParams;
  const code = searchParams.get("code");
  const next = getSafeRedirect(searchParams.get("next"), "/home");

  // The OAuth failure path. A provider that denies or cancels does NOT send a
  // `code`; it sends `error` / `error_description` (or, for the implicit
  // flow's fragment errors bounced back by Supabase, the same names). Without
  // this branch every one of those fell through to the generic tail below and
  // told the user their link "expired or was already used", which is a
  // confusing thing to read after tapping Cancel on a Google consent screen.
  //
  // The provider's own `error_description` is deliberately NOT forwarded: it
  // is attacker-controllable text in a query string that would end up
  // rendered on the login page. Only a fixed, known code crosses over, and
  // the login page owns the wording.
  if (searchParams.get("error")) {
    return NextResponse.redirect(`${origin}/login?error=oauth`);
  }

  if (code) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      // A session now exists, so this browser is a device. `user_devices` had
      // no writer anywhere in the app until this slice; this is the PKCE and
      // OAuth half of "when a session is established" (the other is the
      // password form on /login, which registers through a server action
      // because it runs in the browser).
      //
      // ON THE SUCCESS BRANCH ONLY. A failed exchange means no session, and a
      // device row written then would be attributed to whoever was signed in
      // before.
      //
      // The catch keeps a device write from turning a WORKING sign-in into
      // "that link expired or was already used", which is what the tail of this
      // function would otherwise tell them. registerDevice already swallows its
      // own database failures; this is for the ones it cannot.
      try {
        await registerDevice();
      } catch (thrown) {
        console.error("[identity] device registration threw after code exchange", thrown);
      }

      // SECURITY GATE FOR ADMIN DESTINATIONS:
      // If the OAuth/PKCE flow is targeting an admin route (/admin or /admin/*),
      // we MUST verify that the authenticated user is an active Platform Admin.
      // If not, immediately destroy the session and reject access.
      if (next.startsWith("/admin")) {
        const {
          data: { user },
        } = await supabase.auth.getUser();

        if (!user) {
          return NextResponse.redirect(`${origin}/admin/login?error=not_admin`);
        }

        // Query platform_admins for user.id
        const { data: adminRow } = await supabase
          .from("platform_admins")
          .select("role, is_active")
          .eq("user_id", user.id)
          .eq("is_active", true)
          .maybeSingle();

        if (!adminRow) {
          console.warn(`[auth/callback] Unauthorized admin access attempt by ${user.email || user.id}`);
          await supabase.auth.signOut();
          return NextResponse.redirect(`${origin}/admin/login?error=not_admin`);
        }
      }

      // TERMS AND PRIVACY ACCEPTANCE. This is the first authenticated moment
      // for every route that could not write `user_consents` at sign-up: an
      // emailed confirmation link (the tick rides on the account) and a Google
      // or Facebook round trip (the tick rides in a cookie the sign-up pages
      // set, see consents.ts). With either, the rows are written here.
      //
      // With NEITHER and nothing on record, the person is sent to be asked
      // instead of being recorded as having agreed: a first-time social sign-in
      // from a login page created an account without ever showing the
      // checkbox. `next` rides along so they land where they were going.
      //
      // Admin destinations are left alone: that branch has just proved a
      // platform admin, and the admin console is not a consumer surface.
      //
      // A failure in here must not cost a working sign-in, for the same reason
      // as the device write above. Unknown is let through; the next sign-in
      // settles it.
      let destination = next;
      if (!next.startsWith("/admin")) {
        try {
          const {
            data: { user },
          } = await supabase.auth.getUser();
          if (user) {
            const outcome = await settleLegalAcceptance(supabase, user, {
              claimedInBrowser: isCurrentLegalAcceptanceClaim(
                request.cookies.get(LEGAL_ACCEPTANCE_COOKIE)?.value,
              ),
              ip: await requestIp(),
            });
            if (outcome === "needs_asking") destination = legalAcceptanceUrl(next);
          }
        } catch (thrown) {
          console.error("[identity] legal acceptance threw after code exchange", thrown);
        }
      }

      const response = NextResponse.redirect(`${origin}${destination}`);
      // One use. Whatever was decided above, the claim must not still be in
      // this browser for the next person who signs in on it.
      response.cookies.set(LEGAL_ACCEPTANCE_COOKIE, "", {
        path: LEGAL_ACCEPTANCE_COOKIE_PATH,
        maxAge: 0,
      });
      return response;
    }
  }

  return NextResponse.redirect(`${origin}/login?error=confirm`);
}
