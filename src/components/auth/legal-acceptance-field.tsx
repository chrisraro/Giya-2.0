"use client";

import * as React from "react";
import Link from "next/link";

// The Terms of Service and Privacy Policy checkbox, shared by every screen that
// creates an account (/signup, /business/signup) and by /accept-terms, which
// asks an account that got in without ever seeing it.
//
// One component so the three cannot drift: the wording here is what the
// `user_consents` row says the person agreed to.
//
// It holds no state. NPC Circular 2023-04: consent is an affirmative act, so
// `checked` starts false in the caller and nothing but the person's own click
// sets it - a pre-ticked box is not consent, and neither was the "By
// continuing you agree" sentence this replaced.

export const LEGAL_REQUIRED_MESSAGE =
  "Please agree to the Terms of Service and Privacy Policy to continue.";

export interface LegalAcceptanceFieldProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Empty when there is nothing to complain about. */
  error: string;
  /** So a blocked social button can move focus to the thing that blocked it. */
  inputRef?: React.Ref<HTMLInputElement>;
}

export function LegalAcceptanceField({ checked, onChange, error, inputRef }: LegalAcceptanceFieldProps) {
  return (
    <div className="flex flex-col gap-1">
      <label
        htmlFor="legal-acceptance"
        className="flex min-h-12 cursor-pointer items-start gap-3 py-2 text-body-m text-on-surface"
      >
        <input
          ref={inputRef}
          id="legal-acceptance"
          type="checkbox"
          required
          checked={checked}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "legal-acceptance-error" : undefined}
          onChange={(event) => onChange(event.target.checked)}
          className="mt-0.5 size-5 shrink-0 cursor-pointer accent-primary outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
        />
        <span>
          I agree to the{" "}
          {/* New tab: following a link out of a half-filled form in the same
              tab throws the form away. */}
          <Link
            href="/terms"
            target="_blank"
            rel="noopener"
            className="text-primary underline-offset-2 hover:underline"
          >
            Terms of Service
          </Link>{" "}
          and{" "}
          <Link
            href="/privacy"
            target="_blank"
            rel="noopener"
            className="text-primary underline-offset-2 hover:underline"
          >
            Privacy Policy
          </Link>
        </span>
      </label>
      {error ? (
        <p id="legal-acceptance-error" role="alert" className="text-body-s text-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}
