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
import { registerCurrentDevice } from "@/features/identity/actions";

const EMAIL_RE = /^\S+@\S+\.\S+$/;

export default function AdminLoginPage() {
  const router = useRouter();
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [emailError, setEmailError] = React.useState("");
  const [passwordError, setPasswordError] = React.useState("");
  // `null` = "never set by a form action", so the redirect-supplied ?error=
  // below shows until the user acts; an explicit "" clears it.
  const [formErrorState, setFormError] = React.useState<string | null>(null);
  const [socialErrorState, setSocialError] = React.useState<string | null>(null);
  // Read through useSyncExternalStore rather than setState-in-effect: the server
  // snapshot is "" so hydration matches, then the client reads the real URL.
  const errorParam = React.useSyncExternalStore(
    () => () => {},
    () => new URLSearchParams(window.location.search).get("error") ?? "",
    () => "",
  );
  const formError =
    formErrorState ??
    (errorParam === "not_admin" ? "Access Denied: Your account is not a registered Platform Admin." : "");
  const socialError =
    socialErrorState ?? (errorParam === "oauth" ? "OAuth authentication was cancelled or failed." : "");
  const [submitting, setSubmitting] = React.useState(false);
  // Supabase Auth refuses a password sign-in with no captcha token when
  // captcha protection is on, so this page carries the same widget the
  // consumer login does. With no site key configured the widget renders
  // nothing and CAPTCHA_ENABLED is false, so local setups without one still work.
  const [captchaToken, setCaptchaToken] = React.useState("");
  const captchaRef = React.useRef<HCaptcha>(null);

  React.useEffect(() => {
    const supabase = createClient();
    supabase.auth.getUser().then(async ({ data: { user } }) => {
      if (user) {
        const { data: adminData } = await supabase
          .from("platform_admins")
          .select("role")
          .eq("user_id", user.id)
          .eq("is_active", true)
          .maybeSingle();

        // An already signed-in admin skips the form. Anyone else just sees it:
        // this page is linked from the public marketing footer, so a merchant
        // or consumer who opens it must NOT be signed out of their own account
        // (it used to call signOut() here for every non-admin session). The
        // admin area is gated server-side, so leaving their session alone
        // grants nothing.
        if (adminData) {
          router.push("/admin");
        }
      }
    });
  }, [router]);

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
      const { data, error } = await supabase.auth.signInWithPassword({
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
        console.error("[identity] device registration threw during admin sign-in", devErr);
      }

      // Check platform admin status
      const { data: adminData } = await supabase
        .from("platform_admins")
        .select("role")
        .eq("user_id", data.user.id)
        .eq("is_active", true)
        .maybeSingle();

      if (!adminData) {
        setFormError(`Access Denied: ${email} is not a registered Platform Admin.`);
        await supabase.auth.signOut();
        return;
      }

      router.push("/admin");
    } catch (err: unknown) {
      setFormError((err instanceof Error && err.message) || "Failed to sign in as admin.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSocial(provider: "google" | "facebook") {
    setSocialError("");
    const supabase = createClient();
    const baseUrl = getBaseUrl();

    const { error } = await supabase.auth.signInWithOAuth({
      provider,
      options: {
        redirectTo: `${baseUrl}/auth/callback?next=/admin`,
      },
    });

    if (error) {
      setSocialError(`${provider.toUpperCase()} sign-in failed.`);
    }
  }

  return (
    <div className="flex min-h-dvh items-center justify-center p-4">
      <AuthCard
        title="Admin Portal Sign In"
        subtitle="Access the Giya Platform Admin back-office."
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
            id="admin-email"
            type="email"
            label="Admin Email"
            placeholder="you@company.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            errorText={emailError}
            required
          />

          <PasswordField
            id="admin-password"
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
            {submitting ? "Authenticating..." : "Sign in to Admin Dashboard"}
          </Button>
        </form>

        <div className="mt-4 text-center">
          <Link href="/login" className="text-label-m text-primary hover:underline">
            Consumer / Merchant Login →
          </Link>
        </div>
      </AuthCard>
    </div>
  );
}
