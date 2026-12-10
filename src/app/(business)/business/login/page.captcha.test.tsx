import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Supabase Auth has captcha protection switched on, so a password sign-in that
// carries no captcha token is refused by the server ("captcha protection:
// request disallowed (no captcha_token found)"). The consumer login sent one;
// this page did not, which made email sign-in here impossible. The widget is
// mocked as a button that hands back a token, so these tests pin the WIRING:
// no token, no request; a token, and it is sent.

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  signInWithPassword: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/features/identity/actions", () => ({
  registerCurrentDevice: vi.fn(),
  resolveLegalAcceptance: async () => ({ needsAcceptance: false }),
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getUser: () => Promise.resolve({ data: { user: null } }),
      signInWithPassword: mocks.signInWithPassword,
      signInWithOAuth: vi.fn(),
      signOut: vi.fn(),
    },
    from: vi.fn(),
  }),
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
  fireEvent.change(screen.getByLabelText(/email/i), { target: { value: "person@example.com" } });
  fireEvent.change(screen.getByLabelText(/^password/i), { target: { value: "a-long-password" } });
  fireEvent.click(screen.getByRole("button", { name: /^sign in to/i }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.signInWithPassword.mockResolvedValue({ data: { user: null }, error: { message: "stop here" } });
});

describe("business login: captcha", () => {
  it("does not call sign-in until the captcha is solved", async () => {
    render(<Page />);
    fillAndSubmit();

    expect(await screen.findByText("Please complete the captcha.")).toBeInTheDocument();
    expect(mocks.signInWithPassword).not.toHaveBeenCalled();
  });

  it("sends the captcha token with the password sign-in", async () => {
    render(<Page />);
    fireEvent.click(screen.getByRole("button", { name: "Solve captcha" }));
    fillAndSubmit();

    await waitFor(() =>
      expect(mocks.signInWithPassword).toHaveBeenCalledWith({
        email: "person@example.com",
        password: "a-long-password",
        options: { captchaToken: "captcha-token-1" },
      }),
    );
  });
});
