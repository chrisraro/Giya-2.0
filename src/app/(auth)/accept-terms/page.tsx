"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";

import { AuthCard } from "@/components/auth/auth-card";
import {
  LEGAL_REQUIRED_MESSAGE,
  LegalAcceptanceField,
} from "@/components/auth/legal-acceptance-field";
import { Button } from "@/components/ui/button";
import { LogoutForm } from "@/components/pwa/logout-form";
import { recordLegalAcceptance } from "@/features/identity/actions";
import { LEGAL_ACCEPTANCE_PATH } from "@/features/identity/consents";
import { GENERIC_FAILURE } from "@/features/identity/messages";
import { getSafeRedirect } from "@/lib/auth/safe-redirect";

// /accept-terms - asks a signed-in account, once, to accept the Terms of
// Service and Privacy Policy.
//
// WHO LANDS HERE. Anyone who has a session and no acceptance of the current
// documents on record, with no evidence they ever ticked the sign-up box:
//   * a first-time Google or Facebook sign-in from a LOGIN page, which creates
//     an account without showing the checkbox, and
//   * every account that signed up before the checkbox existed.
// /auth/callback and the password sign-in pages send them (doc 30 section 6.4
// calls this the blocking interstitial). Recording those accounts as having
// agreed would be manufacturing a consent, so they are asked instead.
//
// The box starts unticked and the write happens only on the person's own
// submit. Declining is signing out: there is no "continue without agreeing".
//
// `next` is where they were going. It is validated the same way the login
// pages validate theirs, and a `next` pointing back here falls through to
// /home so the page cannot redirect to itself.

function AcceptTermsInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const requested = getSafeRedirect(searchParams.get("next"), "/home");
  const next = requested.startsWith(LEGAL_ACCEPTANCE_PATH) ? "/home" : requested;

  const [accepted, setAccepted] = React.useState(false);
  const [legalError, setLegalError] = React.useState("");
  const [formError, setFormError] = React.useState("");
  const [pending, setPending] = React.useState(false);

  async function handleSubmit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (pending) return;

    if (!accepted) {
      setLegalError(LEGAL_REQUIRED_MESSAGE);
      return;
    }

    setFormError("");
    setPending(true);
    try {
      const result = await recordLegalAcceptance({ confirmedInBrowser: true });
      if (!result.ok) {
        // Stay here. Moving on with nothing written would get them asked again
        // at the next sign-in with no idea why.
        setFormError(result.message || GENERIC_FAILURE);
        setPending(false);
        return;
      }
      // `pending` stays true: re-enabling the button for the moment before the
      // page changes would only invite a second submit.
      router.replace(next);
    } catch (thrown) {
      console.error("[identity] recording the legal acceptance threw", thrown);
      setFormError(GENERIC_FAILURE);
      setPending(false);
    }
  }

  return (
    <AuthCard
      title="Before you continue"
      subtitle="Please read and agree to our Terms of Service and Privacy Policy. We ask this once."
      footer={
        // LogoutForm, like every other sign-out in the app: an existing account
        // sent here to accept new terms may already have cached consumer pages
        // on this device (src/app/logout-purge-coverage.test.ts holds the line).
        <LogoutForm>
          <button type="submit" className="text-label-l text-on-surface-variant hover:underline">
            I do not agree. Sign me out.
          </button>
        </LogoutForm>
      }
    >
      <form className="flex flex-col gap-4" onSubmit={handleSubmit} noValidate>
        <LegalAcceptanceField
          checked={accepted}
          error={legalError}
          onChange={(checked) => {
            setAccepted(checked);
            if (legalError) setLegalError("");
          }}
        />
        {formError ? (
          <p role="alert" className="text-body-s text-error">
            {formError}
          </p>
        ) : null}
        <Button type="submit" variant="filled" size="touch" className="w-full" disabled={pending}>
          {pending ? "Saving..." : "Agree and continue"}
        </Button>
      </form>
    </AuthCard>
  );
}

// useSearchParams() needs a Suspense boundary above it, same as /login.
export default function AcceptTermsPage() {
  return (
    <React.Suspense fallback={null}>
      <AcceptTermsInner />
    </React.Suspense>
  );
}
