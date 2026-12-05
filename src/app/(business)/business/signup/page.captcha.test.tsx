import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Same defect the login pages had: Supabase Auth has captcha protection on, so
// a signUp() with no captcha token is refused server-side and nobody could
// apply as a merchant. Widget mocked as a button that hands back a token.

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({ signUp: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/features/identity/actions", () => ({ registerCurrentDevice: vi.fn() }));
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
