import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// /accept-terms: the one-time ask for an account that got a session without
// ever seeing the sign-up checkbox. The property under test is that NOTHING is
// recorded until the person ticks the box and submits.

const mocks = vi.hoisted(() => ({
  recordLegalAcceptance: vi.fn(),
  signOut: vi.fn(),
  replace: vi.fn(),
  search: "",
}));

vi.mock("next-themes", () => ({
  useTheme: () => ({ resolvedTheme: "light", setTheme: vi.fn() }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace, push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(mocks.search),
}));
vi.mock("@/features/identity/actions", () => ({
  recordLegalAcceptance: mocks.recordLegalAcceptance,
  signOut: mocks.signOut,
}));

const AcceptTermsPage = (await import("./page")).default;

const checkbox = () =>
  screen.getByRole("checkbox", { name: /I agree to the Terms of Service and Privacy Policy/ });
const submit = () => fireEvent.click(screen.getByRole("button", { name: "Agree and continue" }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.search = "";
  mocks.recordLegalAcceptance.mockResolvedValue({ ok: true });
});

describe("/accept-terms", () => {
  it("CRITICAL: the box starts unticked and nothing is recorded on arrival", () => {
    render(<AcceptTermsPage />);

    expect(checkbox()).not.toBeChecked();
    expect(mocks.recordLegalAcceptance).not.toHaveBeenCalled();
  });

  it("CRITICAL: refuses to continue, and records nothing, until the box is ticked", async () => {
    render(<AcceptTermsPage />);
    submit();

    expect(await screen.findByRole("alert")).toHaveTextContent(/agree to the Terms/i);
    expect(mocks.recordLegalAcceptance).not.toHaveBeenCalled();
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("records the acceptance, then carries on to where the person was going", async () => {
    mocks.search = "next=%2Fbusiness%2Fdashboard";
    render(<AcceptTermsPage />);
    fireEvent.click(checkbox());
    submit();

    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/business/dashboard"));
    expect(mocks.recordLegalAcceptance).toHaveBeenCalledWith({ confirmedInBrowser: true });
  });

  it("stays put and says so when the record could not be written", async () => {
    mocks.recordLegalAcceptance.mockResolvedValue({ ok: false, message: "Something went wrong." });
    render(<AcceptTermsPage />);
    fireEvent.click(checkbox());
    submit();

    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong.");
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("CRITICAL: never follows an external next, and never loops back to itself", async () => {
    mocks.search = "next=https%3A%2F%2Fevil.example";
    const first = render(<AcceptTermsPage />);
    fireEvent.click(checkbox());
    submit();
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/home"));
    first.unmount();

    mocks.replace.mockClear();
    mocks.search = "next=%2Faccept-terms%3Fnext%3D%2Fwallet";
    render(<AcceptTermsPage />);
    fireEvent.click(checkbox());
    submit();
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/home"));
  });

  it("offers signing out as the way to decline", () => {
    render(<AcceptTermsPage />);

    expect(screen.getByRole("button", { name: /I do not agree/ })).toBeInTheDocument();
  });
});
