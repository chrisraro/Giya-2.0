"use client";

import * as React from "react";
import type HCaptcha from "@hcaptcha/react-hcaptcha";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AuthCard } from "@/components/auth/auth-card";
import { Captcha, CAPTCHA_ENABLED } from "@/components/auth/captcha";
import {
  LEGAL_REQUIRED_MESSAGE,
  LegalAcceptanceField,
} from "@/components/auth/legal-acceptance-field";
import { SocialButtons } from "@/components/auth/social-buttons";
import { PasswordField } from "@/components/auth/password-field";
import { TextField } from "@/components/ui/text-field";
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/client";
import { recordLegalAcceptance, registerCurrentDevice } from "@/features/identity/actions";
import {
  LEGAL_ACCEPTANCE_METADATA_KEY,
  carryLegalAcceptanceAcrossSignIn,
  newLegalAcceptance,
} from "@/features/identity/consents";

const EMAIL_RE = /^\S+@\S+\.\S+$/;

export default function BusinessSignupPage() {
  const router = useRouter();
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [emailError, setEmailError] = React.useState("");
  const [passwordError, setPasswordError] = React.useState("");
  const [formError, setFormError] = React.useState("");
  const [socialError, setSocialError] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  // Set once signUp succeeds without a session (email confirmation is on); the
  // form is then replaced by a "check your email" notice.
  const [confirmationSentTo, setConfirmationSentTo] = React.useState("");
  // Supabase Auth refuses signUp with no captcha token when captcha is on (same
  // wiring as the login pages). No site key: widget renders nothing.
  const [captchaToken, setCaptchaToken] = React.useState("");
  const captchaRef = React.useRef<HCaptcha>(null);
  // The same Terms and Privacy checkbox /signup has, for the same reason: a
  // merchant applying here creates an account too, and this page recorded no
  // acceptance on any of its three routes. Starts false; only a click sets it.
  const [legalAccepted, setLegalAccepted] = React.useState(false);
  const [legalError, setLegalError] = React.useState("");
  const legalRef = React.useRef<HTMLInputElement>(null);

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
    } else if (password.length < 8) {
      setPasswordError("Password must be at least 8 characters");
      hasError = true;
    } else {
      setPasswordError("");
    }

    // With the fields, so one submit reports everything that is missing.
    if (!legalAccepted) {
      setLegalError(LEGAL_REQUIRED_MESSAGE);
      hasError = true;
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
      const baseUrl = getBaseUrl();

      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: `${baseUrl}/auth/callback?next=/business/onboarding`,
          // The acceptance rides on the auth user: with email confirmation on
          // there is no session to write `user_consents` with yet, and
          // /auth/callback turns this into the rows when the link is opened.
          data: {
            role: "business",
            [LEGAL_ACCEPTANCE_METADATA_KEY]: newLegalAcceptance(),
          },
          ...(captchaToken && { captchaToken }),
        },
      });
      // hCaptcha tokens are single-use: reset so a retry gets a fresh one.
      captchaRef.current?.resetCaptcha();
      setCaptchaToken("");

      if (error) {
        setFormError(error.message);
        return;
      }

      if (data.session) {
        try {
          await registerCurrentDevice();
        } catch (devErr) {
          console.error("[identity] device registration threw during business signup", devErr);
        }
        // A session came back (email confirmation off), so the record can be
        // written now. Caught: the acceptance is already stamped on the
        // account, and a failed insert must not strand a working account here.
        try {
          const recorded = await recordLegalAcceptance({ confirmedInBrowser: true });
          if (!recorded.ok) {
            console.error("[identity] legal acceptance was not recorded at business signup");
          }
        } catch (consentErr) {
          console.error("[identity] legal acceptance threw during business signup", consentErr);
        }
        router.push("/business/onboarding");
      } else {
        // No session means Supabase is waiting on email confirmation. Stay
        // here and say so: /business/pending-approval needs a session, so the
        // proxy bounced a just-signed-up applicant to the consumer /login with
        // no mention of the email they had to open first.
        setConfirmationSentTo(email);
      }
    } catch (err: unknown) {
      setFormError((err instanceof Error && err.message) || "Failed to create business account.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSocial(provider: "google" | "facebook") {
    setSocialError("");

    // The same gate as the email form: these buttons create an account too.
    if (!legalAccepted) {
      setLegalError(LEGAL_REQUIRED_MESSAGE);
      legalRef.current?.focus();
      return;
    }
    // Carried to /auth/callback in a short-lived cookie (consents.ts), which
    // writes the consent record once the provider sends the browser back.
    carryLegalAcceptanceAcrossSignIn();

    const supabase = createClient();
    const baseUrl = getBaseUrl();

    const { error } = await supabase.auth.signInWithOAuth({
      provider,
      options: {
        redirectTo: `${baseUrl}/auth/callback?next=/business/onboarding`,
      },
    });

    if (error) {
      setSocialError(`${provider.toUpperCase()} sign-in failed.`);
    }
  }

  if (confirmationSentTo) {
    return (
      <div className="flex min-h-dvh items-center justify-center p-4">
        <AuthCard title="Check your email">
          <p role="status" className="text-center text-body-m text-on-surface-variant">
            Check your email to confirm your address, then sign in. We sent a confirmation link to{" "}
            <span className="font-medium text-on-surface">{confirmationSentTo}</span>.
          </p>
          <Link
            href="/business/login"
            className="text-center text-label-l font-medium text-primary hover:underline"
          >
            Sign in to your merchant account
          </Link>
        </AuthCard>
      </div>
    );
  }

  return (
    <div className="flex min-h-dvh items-center justify-center p-4">
      <AuthCard
        title="Apply to join Giya"
        subtitle="Tell us about your shop. The Giya team reviews every application before it goes live."
      >
        {/* Above BOTH ways of applying, because it gates both. */}
        <LegalAcceptanceField
          inputRef={legalRef}
          checked={legalAccepted}
          error={legalError}
          onChange={(checked) => {
            setLegalAccepted(checked);
            if (legalError) setLegalError("");
          }}
        />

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
            label="Create Password"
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
            {submitting ? "Submitting..." : "Submit application"}
          </Button>
        </form>

        <div className="mt-4 flex flex-col items-center gap-2 text-center">
          <Link href="/business/login" className="text-label-m text-primary hover:underline font-medium">
            Already have a merchant account? Sign in →
          </Link>
          <Link href="/signup" className="text-label-s text-on-surface-variant hover:underline">
            Looking for consumer rewards? Consumer Signup →
          </Link>
        </div>
      </AuthCard>
    </div>
  );
}
