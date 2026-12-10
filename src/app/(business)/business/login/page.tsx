"use client";

import * as React from "react";
import type HCaptcha from "@hcaptcha/react-hcaptcha";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AuthCard } from "@/components/auth/auth-card";
import { Captcha, CAPTCHA_ENABLED } from "@/components/auth/captcha";
import { SocialButtons } from "@/components/auth/social-buttons";
import { PasswordField } from "@/components/auth/password-field";
import { TextField } from "@/components/ui/text-field";
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/client";
import { registerCurrentDevice, resolveLegalAcceptance } from "@/features/identity/actions";
import { dropCarriedLegalAcceptance, legalAcceptanceUrl } from "@/features/identity/consents";

const EMAIL_RE = /^\S+@\S+\.\S+$/;

export default function BusinessLoginPage() {
  const router = useRouter();
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [emailError, setEmailError] = React.useState("");
  const [passwordError, setPasswordError] = React.useState("");
  const [formError, setFormError] = React.useState("");
  const [socialError, setSocialError] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  // Supabase Auth refuses a password sign-in with no captcha token when
  // captcha protection is on, so this page carries the same widget the
  // consumer login does. With no site key configured the widget renders
  // nothing and CAPTCHA_ENABLED is false, so local setups without one still work.
  const [captchaToken, setCaptchaToken] = React.useState("");
  const captchaRef = React.useRef<HCaptcha>(null);

  function getBaseUrl(): string {
    if (typeof window !== "undefined") {
      return (process.env.NEXT_PUBLIC_APP_URL || window.location.origin).replace(/\/$/, "");
    }
    return (process.env.NEXT_PUBLIC_APP_URL || "").replace(/\/$/, "");
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    let hasError = false;

    if (!email.trim()) {
      setEmailError("Email is required");
      hasError = true;
    } else if (!EMAIL_RE.test(email)) {
      setEmailError("Enter a valid email address");
      hasError = true;
    } else {
      setEmailError("");
    }

    if (!password) {
      setPasswordError("Password is required");
      hasError = true;
    } else {
      setPasswordError("");
    }

    if (hasError) return;

    if (CAPTCHA_ENABLED && !captchaToken) {
      setFormError("Please complete the captcha.");
      return;
    }

    setFormError("");
    setSubmitting(true);

    try {
      const supabase = createClient();
      const { error } = await supabase.auth.signInWithPassword({
        email,
        password,
        ...(captchaToken && { options: { captchaToken } }),
      });
      // Each hCaptcha token is single-use: reset after every submit so a retry
      // gets a fresh one.
      captchaRef.current?.resetCaptcha();
      setCaptchaToken("");

      if (error) {
        setFormError(error.message);
        return;
      }

      try {
        await registerCurrentDevice();
      } catch (devErr) {
        console.error("[identity] device registration threw during business login", devErr);
      }

      // Straight into the portal. This used to run a `business_staff` +
      // `businesses(status)` read whose ONLY purpose was
      //
      //   if (status === "pending") router.push("/business/pending-approval");
      //
      // and "pending" is not a status this system has: `businesses_status_check`
      // allows exactly ('draft','pending_verification','active','suspended',
      // 'closed'). The branch could never fire, so the query was doing nothing
      // but adding a round trip, an `any` cast and an embedded select nothing
      // tested - the same dead construct that sat in the portal layout.
      //
      // It is deleted rather than corrected, for the reason the layout's comment
      // gives at length: an unapproved business (`draft`, which is what
      // `register_business` creates, or `pending_verification`) is SUPPOSED to
      // reach the portal and build its profile, menu, promos and rewards while
      // it waits. Approval gates the storefront, not the portal.
      //
      // Nothing is lost by dropping the read. The portal layout is the
      // authoritative gate and resolves membership from `business_staff` itself:
      // no membership sends the caller to /business/onboarding, and `suspended`
      // sends them to /suspended. Deciding it twice, in a client component, from
      // a claim-free read this page then acted on incorrectly, was strictly
      // worse than deciding it once on the server.
      //
      // The one detour: an account with no terms acceptance on record is asked
      // for it first (see /accept-terms), then carries on to the portal. A
      // failed check asks nobody and records nothing.
      let destination = "/business/dashboard";
      try {
        const { needsAcceptance } = await resolveLegalAcceptance();
        if (needsAcceptance) destination = legalAcceptanceUrl(destination);
      } catch (consentErr) {
        console.error("[identity] legal acceptance check threw during business login", consentErr);
      }
      router.push(destination);
    } catch (err: unknown) {
      setFormError((err instanceof Error && err.message) || "Failed to sign in to merchant portal.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSocial(provider: "google" | "facebook") {
    setSocialError("");
    // No checkbox on this page, so no claim that one was ticked may ride along
    // (consents.ts). A first-time account created from here is asked on arrival.
    dropCarriedLegalAcceptance();
    const supabase = createClient();
    const baseUrl = getBaseUrl();

    const { error } = await supabase.auth.signInWithOAuth({
      provider,
      options: {
        redirectTo: `${baseUrl}/auth/callback?next=/business/dashboard`,
      },
    });

    if (error) {
      setSocialError(`${provider.toUpperCase()} sign-in failed.`);
    }
  }

  return (
    <div className="flex min-h-dvh items-center justify-center p-4">
      <AuthCard
        title="Merchant Portal Sign In"
        subtitle="Sign in to manage your rewards catalog, campaigns, and customer loyalty."
      >
        <SocialButtons
          onGoogle={() => handleSocial("google")}
          onFacebook={() => handleSocial("facebook")}
        />

        {socialError ? (
          <p role="alert" className="mt-3 text-body-s text-error">
            {socialError}
          </p>
        ) : null}

        <div className="my-4 flex items-center gap-3">
          <div className="h-px flex-1 bg-outline-variant" />
          <span className="text-label-m text-on-surface-variant">or email</span>
          <div className="h-px flex-1 bg-outline-variant" />
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          {formError ? (
            <div role="alert" className="rounded-md3-xs bg-error-container p-3 text-body-s text-on-error-container">
              {formError}
            </div>
          ) : null}

          <TextField
            id="business-email"
            type="email"
            label="Business Email"
            placeholder="owner@yourstore.ph"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            errorText={emailError}
            required
          />

          <PasswordField
            id="business-password"
            label="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            errorText={passwordError}
            required
          />

          <Captcha
            ref={captchaRef}
            onVerify={setCaptchaToken}
            onExpire={() => setCaptchaToken("")}
            onError={() => {
              setFormError("The captcha did not load. Refresh the page and try again.");
              setCaptchaToken("");
            }}
          />

          <Button type="submit" variant="filled" size="touch" className="mt-2" disabled={submitting}>
            {submitting ? "Signing in..." : "Sign in to Business Portal"}
          </Button>
        </form>

        <div className="mt-4 flex flex-col items-center gap-2 text-center">
          <Link href="/business/signup" className="text-label-m text-primary hover:underline font-medium">
            Don&apos;t have a merchant account? Register business →
          </Link>
          <Link href="/login" className="text-label-s text-on-surface-variant hover:underline">
            Consumer Sign In →
          </Link>
        </div>
      </AuthCard>
    </div>
  );
}
