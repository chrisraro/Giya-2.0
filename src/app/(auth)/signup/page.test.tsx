import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Device registration on the SIGN-UP path.
//
// handleSubmit branches after a successful signUp:
//
//   if (data.user && !data.session) { …check your email…; return; }
//   router.push(next);
//
// The second branch establishes a session AT /signup - it is the branch
// Supabase takes whenever email confirmation is turned OFF - and it navigated
// straight to onboarding with no device registered. The first branch has no
// session yet and must register nothing; that account's device is registered
// when the confirmation link lands on /auth/callback.
//
// The rest of this page's behaviour is covered in
// src/components/auth/auth.test.tsx and is not re-asserted here.

vi.mock("@/lib/env", () => ({
  env: {
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "sb_publishable_abcdefghijklmnopqrstuvwxyz",
    NEXT_PUBLIC_HCAPTCHA_SITE_KEY: undefined,
  },
}));

vi.mock("next-themes", () => ({
  useTheme: () => ({ resolvedTheme: "light", setTheme: vi.fn() }),
}));

vi.mock("@hcaptcha/react-hcaptcha", () => {
  const HCaptchaMock = React.forwardRef<{ resetCaptcha: () => void }, { sitekey: string }>(
    function HCaptchaMock(_props, ref) {
      React.useImperativeHandle(ref, () => ({ resetCaptcha: vi.fn() }));
      return null;
    },
  );
  return { default: HCaptchaMock };
});

const mocks = vi.hoisted(() => ({
  signUp: vi.fn(),
  signInWithOAuth: vi.fn(),
  resend: vi.fn(),
  registerCurrentDevice: vi.fn(),
  recordLegalAcceptance: vi.fn(),
  push: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(""),
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      signUp: mocks.signUp,
      signInWithOAuth: mocks.signInWithOAuth,
      resend: mocks.resend,
    },
  }),
}));

vi.mock("@/features/identity/actions", () => ({
  registerCurrentDevice: mocks.registerCurrentDevice,
  recordLegalAcceptance: mocks.recordLegalAcceptance,
}));

const SignupPage = (await import("./page")).default;

/** A signUp result that carries a live session - email confirmation OFF. */
const WITH_SESSION = {
  data: { user: { id: "user-1" }, session: { access_token: "t" } },
  error: null,
};

/** A signUp result that does not - email confirmation ON. */
const AWAITING_CONFIRMATION = {
  data: { user: { id: "user-1" }, session: null },
  error: null,
};

const legalCheckbox = () =>
  screen.getByRole("checkbox", { name: /I agree to the Terms of Service and Privacy Policy/ });

function fillForm(): void {
  fireEvent.change(screen.getByLabelText("Full name"), { target: { value: "Ana Cruz" } });
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "ana@example.com" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "hunter2hunter2" } });
}

/** Fills the form, ticks the legal checkbox, and submits. */
function signUp(): void {
  render(<SignupPage />);
  fillForm();
  fireEvent.click(legalCheckbox());
  fireEvent.click(screen.getByRole("button", { name: /Create account/ }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.signUp.mockResolvedValue(WITH_SESSION);
  mocks.signInWithOAuth.mockResolvedValue({ error: null });
  mocks.registerCurrentDevice.mockResolvedValue(undefined);
  mocks.recordLegalAcceptance.mockResolvedValue({ ok: true });
});

// NPC Circular 2023-04: consent is an affirmative act. The page used to say "By
// continuing you agree to the Terms of Service and Privacy Policy" under the
// button - a sentence nobody acts on, and nothing was recorded.
describe("the terms and privacy checkbox", () => {
  it("CRITICAL: is there, required, and NOT ticked by default", () => {
    render(<SignupPage />);

    expect(legalCheckbox()).not.toBeChecked();
    expect(legalCheckbox()).toBeRequired();
  });

  it("links to both documents", () => {
    render(<SignupPage />);

    expect(screen.getByRole("link", { name: "Terms of Service" })).toHaveAttribute("href", "/terms");
    expect(screen.getByRole("link", { name: "Privacy Policy" })).toHaveAttribute("href", "/privacy");
  });

  it("the browse-wrap sentence is gone", () => {
    render(<SignupPage />);

    expect(screen.queryByText(/By continuing you agree/i)).not.toBeInTheDocument();
  });

  it("CRITICAL: blocks email sign-up until it is ticked", async () => {
    render(<SignupPage />);
    fillForm();
    fireEvent.click(screen.getByRole("button", { name: /Create account/ }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/agree to the Terms/i);
    expect(mocks.signUp).not.toHaveBeenCalled();
  });

  it.each([
    ["Google", "google"],
    ["Facebook", "facebook"],
  ])("CRITICAL: blocks Continue with %s until it is ticked", async (label) => {
    render(<SignupPage />);
    fireEvent.click(screen.getByRole("button", { name: `Continue with ${label}` }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/agree to the Terms/i);
    expect(mocks.signInWithOAuth).not.toHaveBeenCalled();
  });

  it("clears the complaint as soon as the box is ticked", async () => {
    render(<SignupPage />);
    fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
    await screen.findByRole("alert");

    fireEvent.click(legalCheckbox());

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("CRITICAL: stamps the acceptance on the new account, so it exists before any session does", async () => {
    // With email confirmation on there is no session to write user_consents
    // with yet. The auth user carries it until there is.
    mocks.signUp.mockResolvedValue(AWAITING_CONFIRMATION);

    signUp();

    await waitFor(() => expect(mocks.signUp).toHaveBeenCalledTimes(1));
    const data = mocks.signUp.mock.calls[0]?.[0].options.data;
    expect(data.legal_acceptance).toEqual({
      terms: 1,
      privacy: 1,
      accepted_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
    // The fields the signup trigger reads are still there.
    expect(data).toMatchObject({ full_name: "Ana Cruz", intended_role: "consumer" });
  });

  it("CRITICAL: writes the consent record as soon as a session exists, before navigating", async () => {
    const order: string[] = [];
    mocks.recordLegalAcceptance.mockImplementation(async () => {
      order.push("consent");
      return { ok: true };
    });
    mocks.push.mockImplementation(() => {
      order.push("push");
    });

    signUp();

    await waitFor(() => expect(order).toEqual(["consent", "push"]));
    expect(mocks.recordLegalAcceptance).toHaveBeenCalledWith({ confirmedInBrowser: true });
  });

  it("does not try to write a consent row while there is no session", async () => {
    mocks.signUp.mockResolvedValue(AWAITING_CONFIRMATION);

    signUp();

    await waitFor(() => expect(mocks.signUp).toHaveBeenCalled());
    expect(mocks.recordLegalAcceptance).not.toHaveBeenCalled();
  });

  it("a failed consent write does not strand a working account on the form", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.recordLegalAcceptance.mockRejectedValue(new Error("Failed to fetch"));

    signUp();

    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/onboarding"));
    consoleError.mockRestore();
  });

  it("CRITICAL: carries the tick across the OAuth round trip", async () => {
    // signInWithOAuth leaves the page. The tick has to reach /auth/callback,
    // the first place the new account has a session, so it rides in a cookie
    // scoped to that path. jsdom will not read back a cookie for another path,
    // so the write itself is what is asserted.
    const cookieWrite = vi.spyOn(document, "cookie", "set");
    render(<SignupPage />);
    fireEvent.click(legalCheckbox());
    fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));

    await waitFor(() => expect(mocks.signInWithOAuth).toHaveBeenCalledTimes(1));
    const written = cookieWrite.mock.calls.map(([value]) => value).join(" | ");
    expect(written).toContain("giya_legal_acceptance=terms.1-privacy.1");
    expect(written).toContain("Path=/auth/callback");
    cookieWrite.mockRestore();
  });

  it("carries nothing when the box was not ticked", () => {
    const cookieWrite = vi.spyOn(document, "cookie", "set");
    render(<SignupPage />);
    fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));

    expect(cookieWrite).not.toHaveBeenCalled();
    cookieWrite.mockRestore();
  });
});

describe("sign-up that lands a session immediately", () => {
  it("CRITICAL: registers the device before leaving for onboarding", async () => {
    // This branch fires whenever Supabase email confirmation is off. Before
    // this it was a session created with no device row and no later chance to
    // write one until the consumer signed out and back in.
    signUp();

    await waitFor(() => expect(mocks.registerCurrentDevice).toHaveBeenCalledTimes(1));
    expect(mocks.push).toHaveBeenCalledWith("/onboarding");
  });

  it("CRITICAL: registers BEFORE it navigates", async () => {
    const order: string[] = [];
    mocks.registerCurrentDevice.mockImplementation(async () => {
      await Promise.resolve();
      order.push("register");
    });
    mocks.push.mockImplementation(() => {
      order.push("push");
    });

    signUp();

    await waitFor(() => expect(order).toEqual(["register", "push"]));
  });

  it("CRITICAL: keeps the submit button disabled for the whole registration round trip", async () => {
    // The same double-submit window the login page had: a re-enabled button
    // over a server-action round trip, with the page not yet moved.
    let release: () => void = () => {};
    mocks.registerCurrentDevice.mockReturnValue(
      new Promise<void>((resolve) => {
        release = () => resolve();
      }),
    );

    signUp();

    await waitFor(() => expect(mocks.registerCurrentDevice).toHaveBeenCalled());
    expect(document.querySelector('button[type="submit"]')).toBeDisabled();
    release();
  });

  it("still navigates when registration throws", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.registerCurrentDevice.mockRejectedValue(new Error("Failed to fetch"));

    signUp();

    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/onboarding"));
    consoleError.mockRestore();
  });
});

describe("sign-up that is waiting on a confirmation email", () => {
  it("CRITICAL: registers nothing, because there is no session yet", async () => {
    // `data.user && !data.session`. The device for this account is registered
    // when the confirmation link lands on /auth/callback.
    mocks.signUp.mockResolvedValue(AWAITING_CONFIRMATION);

    signUp();

    await waitFor(() => expect(mocks.signUp).toHaveBeenCalled());
    expect(mocks.registerCurrentDevice).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
  });
});

describe("sign-up that failed", () => {
  it("CRITICAL: registers nothing when Supabase refused", async () => {
    mocks.signUp.mockResolvedValue({ data: {}, error: { message: "Password is too short" } });

    signUp();

    await screen.findByRole("alert");
    expect(mocks.registerCurrentDevice).not.toHaveBeenCalled();
  });

  it("re-enables the button so the person can fix it and retry", async () => {
    mocks.signUp.mockResolvedValue({ data: {}, error: { message: "Password is too short" } });

    signUp();

    await screen.findByRole("alert");
    expect(document.querySelector('button[type="submit"]')).not.toBeDisabled();
  });
});
