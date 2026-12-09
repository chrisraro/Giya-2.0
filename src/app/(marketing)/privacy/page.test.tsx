import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import PrivacyPage from "./page";
import { SERVICE_PROVIDERS } from "./service-providers";

// The privacy notice is a statement of fact about this codebase, so it is
// tested like one. RA 10173 section 16(c) gives a data subject the right to
// know the RECIPIENTS of their data; "service providers who help us run Giya"
// named nobody.
//
// The list below is not a wish list. Each name is here because the code calls
// it: api.groq.com (src/lib/ai/models.ts), router.huggingface.co
// (src/features/receipts/embed.ts), vision.googleapis.com
// (supabase/functions/ocr), api.resend.com (src/lib/email/send.ts), Upstash
// Redis and QStash (src/lib/env.ts), hCaptcha (src/components/auth/captcha.tsx),
// api.maptiler.com (src/lib/maps/tile-source.ts), connect.facebook.net
// (facebook-page-embed.tsx), Sentry (src/lib/observability/sentry.ts).

describe("privacy policy: who receives data", () => {
  it.each([
    "Supabase",
    "Google Cloud Vision",
    "Groq",
    "Hugging Face",
    "Upstash",
    "Resend",
    "hCaptcha",
    "MapTiler",
    "Meta (Facebook)",
    "Google sign-in",
    "Sentry",
  ])("CRITICAL: names %s and says what it receives and why", (name) => {
    render(<PrivacyPage />);

    const list = screen.getByRole("list", { name: "Service providers" });
    const item = within(list)
      .getAllByRole("listitem")
      .find((entry) => entry.textContent?.startsWith(name));

    expect(item, `${name} is not listed`).toBeDefined();
    const provider = SERVICE_PROVIDERS.find((entry) => entry.name === name);
    expect(provider?.receives.length ?? 0).toBeGreaterThan(20);
    expect(provider?.why.length ?? 0).toBeGreaterThan(20);
  });

  it("CRITICAL: does not name a processor the code does not call", () => {
    // PayMongo has a client module nothing imports, and push delivery (FCM) is
    // not wired at all. Listing them would be inventing a disclosure.
    render(<PrivacyPage />);

    const list = screen.getByRole("list", { name: "Service providers" });
    expect(list.textContent).not.toMatch(/PayMongo|Firebase|FCM|OpenAI|Anthropic|Vercel/);
  });

  it("no longer hides behind an unnamed 'service providers' sentence", () => {
    render(<PrivacyPage />);

    expect(
      screen.queryByText(/only share data with service providers who help us run Giya/),
    ).not.toBeInTheDocument();
  });
});

describe("privacy policy: export and deletion", () => {
  it("says where the download is, not just an email address", () => {
    render(<PrivacyPage />);

    expect(screen.getByRole("heading", { name: "Getting a copy of your data" })).toBeInTheDocument();
    expect(screen.getAllByText(/Profile, then Preferences/).length).toBeGreaterThan(0);
  });

  it("CRITICAL: describes deletion as it actually happens, including what is kept", () => {
    render(<PrivacyPage />);

    const heading = screen.getByRole("heading", { name: "Deleting your account" });
    const section = heading.closest("section");
    expect(section).not.toBeNull();
    const text = section?.textContent ?? "";

    expect(text).toMatch(/name, phone number, photo, city and birthday/);
    expect(text).toMatch(/points history/);
    expect(text).toMatch(/receipt/i);
    expect(text).toMatch(/accepted our terms/i);
    expect(text).toMatch(/cannot sign in/i);
    // Who is refused, so nobody finds out by pressing the button.
    expect(text).toMatch(/team of a business/);
  });
});
