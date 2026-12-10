import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The delete-account control on /profile/settings. The rules it must not get
// wrong are the ones a tired thumb can trigger: it must not fire without the
// typed word, it must not fire twice, and it must not navigate away from an
// account that was not actually deleted.

const mocks = vi.hoisted(() => ({
  deleteMyAccount: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  purgeDevice: vi.fn(),
}));

vi.mock("@/features/account/actions", () => ({ deleteMyAccount: mocks.deleteMyAccount }));
vi.mock("@/features/pwa/account-purge", () => ({
  purgeDeviceAfterAccountDeletion: mocks.purgeDevice,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace, refresh: mocks.refresh }),
}));

const { DeleteAccountSection } = await import("./delete-account-section");

const typeWord = (value: string) =>
  fireEvent.change(screen.getByLabelText(/Type DELETE to confirm/), { target: { value } });
const deleteButton = () => screen.getByRole("button", { name: "Delete my account" });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.deleteMyAccount.mockResolvedValue({ ok: true });
});

describe("DeleteAccountSection", () => {
  it("CRITICAL: the button is disabled until the confirmation word is typed", () => {
    render(<DeleteAccountSection />);

    expect(deleteButton()).toBeDisabled();
    typeWord("delet");
    expect(deleteButton()).toBeDisabled();
    typeWord("DELETE");
    expect(deleteButton()).not.toBeDisabled();
  });

  it("says what is kept as well as what goes, before anything is typed", () => {
    render(<DeleteAccountSection />);

    // Consent to something irreversible has to be informed.
    expect(screen.getByText(/points history/i)).toBeInTheDocument();
    expect(screen.getByText(/cannot be undone/i)).toBeInTheDocument();
  });

  it("sends the typed word to the server, which checks it again", async () => {
    render(<DeleteAccountSection />);
    typeWord("DELETE");
    fireEvent.click(deleteButton());

    await waitFor(() => expect(mocks.deleteMyAccount).toHaveBeenCalledWith("DELETE"));
  });

  it("CRITICAL: purges this device once the account is gone, and before leaving", async () => {
    // Cached pages carry the name and balance of an account that no longer
    // exists, and its queued receipts can never be replayed (doc 41 section 1,
    // PURGE_USER_CACHES on "logout, account deletion").
    mocks.purgeDevice.mockResolvedValue(undefined);
    render(<DeleteAccountSection />);
    typeWord("DELETE");
    fireEvent.click(deleteButton());

    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/login"));
    expect(mocks.purgeDevice).toHaveBeenCalledTimes(1);
    expect(mocks.purgeDevice.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.replace.mock.invocationCallOrder[0]!,
    );
  });

  it("CRITICAL: a purge that never settles cannot hold the consumer on the screen", async () => {
    mocks.purgeDevice.mockReturnValue(new Promise(() => {}));
    render(<DeleteAccountSection />);
    typeWord("DELETE");
    fireEvent.click(deleteButton());

    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/login"));
  });

  it("does not purge the device when the account was not deleted", async () => {
    mocks.deleteMyAccount.mockResolvedValue({ ok: false, message: "No." });
    render(<DeleteAccountSection />);
    typeWord("DELETE");
    fireEvent.click(deleteButton());

    await screen.findByRole("alert");
    expect(mocks.purgeDevice).not.toHaveBeenCalled();
  });

  it("leaves for /login once the account is gone", async () => {
    render(<DeleteAccountSection />);
    typeWord("DELETE");
    fireEvent.click(deleteButton());

    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/login"));
  });

  it("CRITICAL: a refusal stays on the page and shows the server's reason", async () => {
    mocks.deleteMyAccount.mockResolvedValue({
      ok: false,
      message: "This account is on the team of a business, so it cannot be deleted yet.",
    });

    render(<DeleteAccountSection />);
    typeWord("DELETE");
    fireEvent.click(deleteButton());

    expect(await screen.findByRole("alert")).toHaveTextContent(/team of a business/);
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("CRITICAL: cannot be submitted twice while the first request is in flight", async () => {
    let release: (value: { ok: true }) => void = () => {};
    mocks.deleteMyAccount.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );

    render(<DeleteAccountSection />);
    typeWord("DELETE");
    fireEvent.click(deleteButton());

    await waitFor(() => expect(screen.getByRole("button", { name: /Deleting/ })).toBeDisabled());
    fireEvent.click(screen.getByRole("button", { name: /Deleting/ }));
    expect(mocks.deleteMyAccount).toHaveBeenCalledTimes(1);
    release({ ok: true });
  });

  it("a thrown action shows a sentence, not the framework's error text", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.deleteMyAccount.mockRejectedValue(new Error("Failed to fetch"));

    render(<DeleteAccountSection />);
    typeWord("DELETE");
    fireEvent.click(deleteButton());

    const alert = await screen.findByRole("alert");
    expect(alert).not.toHaveTextContent("Failed to fetch");
    expect(alert.textContent?.trim().length ?? 0).toBeGreaterThan(0);
    consoleError.mockRestore();
  });
});
