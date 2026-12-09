import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  getUser: vi.fn(),
  signOut: vi.fn(),
  adminRow: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getUser: mocks.getUser,
      signInWithPassword: vi.fn(),
      signInWithOAuth: vi.fn(),
      signOut: mocks.signOut,
    },
    // platform_admins lookup: .select().eq().eq().maybeSingle()
    from: () => {
      const chain = { select: () => chain, eq: () => chain, maybeSingle: mocks.adminRow };
      return chain;
    },
  }),
}));
vi.mock("@/features/identity/actions", () => ({ registerCurrentDevice: vi.fn() }));
// The page now renders the captcha widget, whose module reads @/lib/env; with
// no site key the widget renders nothing, which is what these tests want.
vi.mock("@/components/auth/captcha", () => ({ CAPTCHA_ENABLED: false, Captcha: () => null }));

import AdminLoginPage from "./page";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: null } });
  mocks.adminRow.mockResolvedValue({ data: null, error: null });
});

// The page is public, so anything rendered into it is published to every visitor. A
// hard-coded super-admin address told them which account to attack.
describe("AdminLoginPage", () => {
  it("renders an empty email field with a generic placeholder", () => {
    render(<AdminLoginPage />);
    const email = screen.getByLabelText(/admin email/i) as HTMLInputElement;
    expect(email.value).toBe("");
    expect(email.placeholder).toBe("you@company.com");
  });

  it("never puts the super-admin address anywhere in the rendered page", () => {
    const { container } = render(<AdminLoginPage />);
    expect(container.innerHTML).not.toContain("teamocsph");
    const email = screen.getByLabelText(/admin email/i) as HTMLInputElement;
    expect(email.value).not.toContain("teamocsph");
  });

  // The marketing footer links here as "Platform Admin". A signed-in merchant or
  // consumer who followed it used to be signed out of their own account on mount.
  it("does not sign out a signed-in visitor who is not a platform admin", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: "merchant-1" } } });

    render(<AdminLoginPage />);

    await waitFor(() => expect(mocks.adminRow).toHaveBeenCalled());
    // Let the effect's continuation after the lookup run before asserting.
    await Promise.resolve();
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/admin email/i)).toBeInTheDocument();
  });

  it("still sends an already signed-in platform admin straight to /admin", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: "admin-1" } } });
    mocks.adminRow.mockResolvedValue({ data: { role: "super_admin" }, error: null });

    render(<AdminLoginPage />);

    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/admin"));
    expect(mocks.signOut).not.toHaveBeenCalled();
  });
});
