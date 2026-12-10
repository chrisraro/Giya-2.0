import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The merchant application page creates an account on three routes (email,
// Google, Facebook) and used to record acceptance of the terms on none of
// them: it had no checkbox at all. NPC Circular 2023-04 makes consent an
// affirmative act, so every route is now gated on one.

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  signUp: vi.fn(),
  signInWithOAuth: vi.fn(),
  recordLegalAcceptance: vi.fn(),
  registerCurrentDevice: vi.fn(),
  push: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("@/features/identity/actions", () => ({
  registerCurrentDevice: mocks.registerCurrentDevice,
  recordLegalAcceptance: mocks.recordLegalAcceptance,
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { signUp: mocks.signUp, signInWithOAuth: mocks.signInWithOAuth } }),
}));
vi.mock("@/components/auth/captcha", () => ({ CAPTCHA_ENABLED: false, Captcha: () => null }));

const Page = (await import("./page")).default;

const checkbox = () =>
  screen.getByRole("checkbox", { name: /I agree to the Terms of Service and Privacy Policy/ });

function fillAndSubmit(): void {
  fireEvent.change(screen.getByLabelText(/business email/i), { target: { value: "owner@example.com" } });
  fireEvent.change(screen.getByLabelText(/create password/i), { target: { value: "a-long-password" } });
  fireEvent.click(screen.getByRole("button", { name: /submit application/i }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.signUp.mockResolvedValue({ data: { session: null, user: { id: "u-1" } }, error: null });
  mocks.signInWithOAuth.mockResolvedValue({ error: null });
  mocks.recordLegalAcceptance.mockResolvedValue({ ok: true });
  mocks.registerCurrentDevice.mockResolvedValue(undefined);
});

describe("business signup: the terms and privacy checkbox", () => {
  it("CRITICAL: is there, required, and NOT ticked by default", () => {
    render(<Page />);

    expect(checkbox()).not.toBeChecked();
    expect(checkbox()).toBeRequired();
  });

  it("CRITICAL: blocks the email application until it is ticked", async () => {
    render(<Page />);
    fillAndSubmit();

    expect(await screen.findByRole("alert")).toHaveTextContent(/agree to the Terms/i);
    expect(mocks.signUp).not.toHaveBeenCalled();
  });

  it.each(["Google", "Facebook"])(
    "CRITICAL: blocks Continue with %s until it is ticked, and carries no tick",
    async (label) => {
      const cookieWrite = vi.spyOn(document, "cookie", "set");
      render(<Page />);
      fireEvent.click(screen.getByRole("button", { name: `Continue with ${label}` }));

      expect(await screen.findByRole("alert")).toHaveTextContent(/agree to the Terms/i);
      expect(mocks.signInWithOAuth).not.toHaveBeenCalled();
      expect(cookieWrite).not.toHaveBeenCalled();
      cookieWrite.mockRestore();
    },
  );

  it("CRITICAL: stamps the acceptance on the account, for the confirmation link to turn into a record", async () => {
    render(<Page />);
    fireEvent.click(checkbox());
    fillAndSubmit();

    await waitFor(() => expect(mocks.signUp).toHaveBeenCalledTimes(1));
    const data = mocks.signUp.mock.calls[0]?.[0].options.data;
    expect(data).toMatchObject({ role: "business", legal_acceptance: { terms: 1, privacy: 1 } });
    // No session yet, so there is nothing to write the row with.
    expect(mocks.recordLegalAcceptance).not.toHaveBeenCalled();
  });

  it("CRITICAL: writes the record straight away when sign-up returns a session", async () => {
    mocks.signUp.mockResolvedValue({ data: { session: { access_token: "t" }, user: { id: "u-1" } }, error: null });
    render(<Page />);
    fireEvent.click(checkbox());
    fillAndSubmit();

    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/business/onboarding"));
    expect(mocks.recordLegalAcceptance).toHaveBeenCalledWith({ confirmedInBrowser: true });
  });

  it("a failed record does not strand a working account on the form", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.signUp.mockResolvedValue({ data: { session: { access_token: "t" }, user: { id: "u-1" } }, error: null });
    mocks.recordLegalAcceptance.mockRejectedValue(new Error("Failed to fetch"));
    render(<Page />);
    fireEvent.click(checkbox());
    fillAndSubmit();

    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/business/onboarding"));
    consoleError.mockRestore();
  });

  it("CRITICAL: carries the tick across the OAuth round trip to the callback", async () => {
    const cookieWrite = vi.spyOn(document, "cookie", "set");
    render(<Page />);
    fireEvent.click(checkbox());
    fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));

    await waitFor(() => expect(mocks.signInWithOAuth).toHaveBeenCalledTimes(1));
    expect(cookieWrite).toHaveBeenCalledWith(
      expect.stringMatching(/^giya_legal_acceptance=terms\.1-privacy\.1; Path=\/auth\/callback/),
    );
    cookieWrite.mockRestore();
  });
});
