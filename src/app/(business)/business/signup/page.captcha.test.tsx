import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Same defect the login pages had: Supabase Auth has captcha protection on, so
// a signUp() with no captcha token is refused server-side and nobody could
// apply as a merchant. Widget mocked as a button that hands back a token.

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({ signUp: vi.fn(), push: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("@/features/identity/actions", () => ({
  registerCurrentDevice: vi.fn(),
  recordLegalAcceptance: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { signUp: mocks.signUp, signInWithOAuth: vi.fn() } }),
}));
vi.mock("@/components/auth/captcha", () => ({
  CAPTCHA_ENABLED: true,
  Captcha: ({ onVerify }: { onVerify: (token: string) => void }) => (
    <button type="button" onClick={() => onVerify("captcha-token-1")}>
      Solve captcha
    </button>
  ),
}));

const Page = (await import("./page")).default;

function fillAndSubmit() {
  // The terms checkbox gates the form; page.test.tsx covers the gate itself.
  fireEvent.click(screen.getByRole("checkbox", { name: /I agree to the Terms of Service/ }));
  fireEvent.change(screen.getByLabelText(/business email/i), { target: { value: "owner@example.com" } });
  fireEvent.change(screen.getByLabelText(/create password/i), { target: { value: "a-long-password" } });
  fireEvent.click(screen.getByRole("button", { name: /submit application/i }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.signUp.mockResolvedValue({ data: { session: null }, error: { message: "stop here" } });
});

describe("business signup: captcha", () => {
  it("does not call signUp until the captcha is solved", async () => {
    render(<Page />);
    fillAndSubmit();

    expect(await screen.findByText("Please complete the captcha.")).toBeInTheDocument();
    expect(mocks.signUp).not.toHaveBeenCalled();
  });

  it("sends the captcha token with signUp", async () => {
    render(<Page />);
    fireEvent.click(screen.getByRole("button", { name: "Solve captcha" }));
    fillAndSubmit();

    await waitFor(() =>
      expect(mocks.signUp).toHaveBeenCalledWith(
        expect.objectContaining({
          email: "owner@example.com",
          options: expect.objectContaining({ captchaToken: "captcha-token-1" }),
        }),
      ),
    );
  });
});

// With email confirmation on, signUp succeeds but returns no session. The page
// used to push to /business/pending-approval, which the proxy bounces to the
// consumer /login for a signed-out visitor: the applicant landed on the wrong
// login with no hint that a confirmation email was waiting.
describe("business signup: email confirmation pending", () => {
  it("stays on the page and tells the applicant to confirm their email", async () => {
    mocks.signUp.mockResolvedValue({ data: { session: null, user: { id: "u-1" } }, error: null });

    render(<Page />);
    fireEvent.click(screen.getByRole("button", { name: "Solve captcha" }));
    fillAndSubmit();

    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent(/check your email/i);
    expect(notice).toHaveTextContent("owner@example.com");
    expect(notice).toHaveTextContent(/then sign in/i);
    expect(mocks.push).not.toHaveBeenCalled();
    // The form is gone, so the same address cannot be submitted twice.
    expect(screen.queryByRole("button", { name: /submit application/i })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /sign in/i })).toHaveAttribute("href", "/business/login");
  });
});
