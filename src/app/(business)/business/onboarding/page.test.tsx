import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// ===========================================================================
// The business registration wizard.
//
// Two properties are pinned here, and both were broken in ways that looked
// fine on screen.
//
// 1. WHERE IT SENDS THE MERCHANT (G1 section 3). The last button says "Go to
//    dashboard" and used to `router.push("/business/pending-approval")` - a
//    waiting room with a "check status" button and nothing else. That is the
//    lockout the portal layout's own dead `status === "pending"` guard was
//    accidentally NOT applying: the guard could never fire, but the wizard
//    walked people into the same room by hand. An unapproved merchant is
//    supposed to go straight into the portal and start building.
//
// 2. WHAT IT PERSISTS (G1 section 2). The hours step collected four times and
//    threw them away; the file `TODO(api): wire hours + documents once the
//    schema supports them` had been sitting over a column
//    (`businesses.opening_hours`) that has existed since 0002.
// ===========================================================================

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  registerBusiness: vi.fn(),
  refreshSession: vi.fn(),
  uploadVerificationDocument: vi.fn(),
  /** Records the ORDER of the two, which is load-bearing. See the refresh test. */
  calls: [] as string[],
}));

vi.mock("@/features/businesses/onboarding/actions", () => ({
  uploadVerificationDocument: mocks.uploadVerificationDocument,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push }),
}));

vi.mock("@/features/identity/actions", () => ({
  registerBusiness: mocks.registerBusiness,
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { refreshSession: mocks.refreshSession } }),
}));

/** A picked file, the way the hidden <input type="file"> delivers one. */
function pickedFile(name = "mayors-permit.pdf", type = "application/pdf"): File {
  return new File(["%PDF-1.7" as unknown as BlobPart], name, { type });
}

/** Drives the hidden file input, which the visible button proxies for. */
function pickDocuments(...files: File[]): void {
  const input = document.querySelector('input[type="file"]');
  if (input === null) throw new Error("the verification step has no file input");
  Object.defineProperty(input, "files", { value: files, configurable: true });
  fireEvent.change(input);
}

const OnboardingPage = (await import("./page")).default;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.calls = [];
  mocks.registerBusiness.mockResolvedValue({ ok: true, hoursSaved: true });
  mocks.refreshSession.mockImplementation(async () => {
    mocks.calls.push("refreshSession");
    return { data: {}, error: null };
  });
  mocks.uploadVerificationDocument.mockImplementation(async () => {
    mocks.calls.push("upload");
    return { ok: true, documentId: "doc-1", storagePath: "biz/doc.pdf" };
  });
});

function fillBasics(): void {
  fireEvent.change(screen.getByLabelText("Business name"), {
    target: { value: "Kape Diaria" },
  });
  fireEvent.change(screen.getByLabelText("Business type"), { target: { value: "Cafe" } });
  fireEvent.change(screen.getByLabelText("City"), { target: { value: "Cebu" } });
}

/**
 * Walks the wizard to the last step, optionally overriding the hours the
 * merchant leaves in place. The defaults the wizard prefills are deliberately
 * NOT the values used here: an assertion that expected the prefill could not
 * tell "we saved what they typed" from "we saved the placeholder".
 */
async function advanceToFinish(
  hours: { weekdayOpen?: string; weekdayClose?: string; weekendOpen?: string; weekendClose?: string } = {},
): Promise<void> {
  fillBasics();
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));

  fireEvent.change(await screen.findByLabelText("Address"), {
    target: { value: "12 Real Street" },
  });

  const byLabel: Record<string, string | undefined> = {
    "weekday-open": hours.weekdayOpen,
    "weekday-close": hours.weekdayClose,
    "weekend-open": hours.weekendOpen,
    "weekend-close": hours.weekendClose,
  };
  for (const [id, value] of Object.entries(byLabel)) {
    if (value === undefined) continue;
    const input = document.getElementById(id);
    if (input === null) throw new Error(`the wizard has no time input #${id}`);
    fireEvent.change(input, { target: { value } });
  }

  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
}

describe("the hours step reaches the server (G1 section 2)", () => {
  it("CRITICAL: hands registration the times the merchant actually typed", async () => {
    render(<OnboardingPage />);
    await advanceToFinish({
      weekdayOpen: "07:30",
      weekdayClose: "19:45",
      weekendOpen: "10:00",
      weekendClose: "14:15",
    });

    fireEvent.click(screen.getByRole("button", { name: "Go to dashboard" }));

    await waitFor(() => expect(mocks.registerBusiness).toHaveBeenCalled());
    expect(mocks.registerBusiness).toHaveBeenCalledWith({
      name: "Kape Diaria",
      type: "Cafe",
      city: "Cebu",
      address: "12 Real Street",
      hours: {
        weekdayOpen: "07:30",
        weekdayClose: "19:45",
        weekendOpen: "10:00",
        weekendClose: "14:15",
      },
    });
  });

  it("CRITICAL: passes an edited weekend pair rather than the prefill", async () => {
    // The narrow version of the same claim. The wizard prefills 09:00-15:00 for
    // weekends, so an assertion that only checked "hours were passed" would
    // stay green if the state wiring dropped the merchant's edits and sent the
    // defaults.
    render(<OnboardingPage />);
    await advanceToFinish({ weekendOpen: "11:00", weekendClose: "16:30" });

    fireEvent.click(screen.getByRole("button", { name: "Go to dashboard" }));

    await waitFor(() => expect(mocks.registerBusiness).toHaveBeenCalled());
    const passed = mocks.registerBusiness.mock.calls[0]?.[0] as { hours: Record<string, string> };
    expect(passed.hours.weekendOpen).toBe("11:00");
    expect(passed.hours.weekendClose).toBe("16:30");
  });
});

describe("the verification step really uploads (G1 section 2)", () => {
  it("CRITICAL: sends every picked document to the upload action", async () => {
    render(<OnboardingPage />);
    await advanceToFinish();
    pickDocuments(pickedFile("mayors-permit.pdf"), pickedFile("dti.pdf"));

    fireEvent.click(screen.getByRole("button", { name: "Go to dashboard" }));

    await waitFor(() => expect(mocks.uploadVerificationDocument).toHaveBeenCalledTimes(2));
  });

  it("CRITICAL: uploads nothing when the merchant picked nothing", async () => {
    // The negative half. Without it an implementation that posted an empty
    // FormData per render would satisfy the assertion above.
    render(<OnboardingPage />);
    await advanceToFinish();

    fireEvent.click(screen.getByRole("button", { name: "Go to dashboard" }));

    await waitFor(() => expect(mocks.push).toHaveBeenCalled());
    expect(mocks.uploadVerificationDocument).not.toHaveBeenCalled();
  });

  it("CRITICAL: refreshes the session BEFORE uploading, not after", async () => {
    // Ordering is the assertion. 0067's row policy on business_documents is
    // claims-based (private.is_staff_of), and the token the merchant is holding
    // predates the business_staff row register_business just wrote. Uploading
    // first would write objects whose rows the database then refuses.
    render(<OnboardingPage />);
    await advanceToFinish();
    pickDocuments(pickedFile());

    fireEvent.click(screen.getByRole("button", { name: "Go to dashboard" }));

    await waitFor(() => expect(mocks.uploadVerificationDocument).toHaveBeenCalled());
    expect(mocks.calls).toEqual(["refreshSession", "upload"]);
  });

  it("CRITICAL: sends the doc_type the merchant chose, not a hardcoded one", async () => {
    render(<OnboardingPage />);
    await advanceToFinish();
    pickDocuments(pickedFile());

    fireEvent.change(screen.getByLabelText("What kind of document is this?"), {
      target: { value: "mayors_permit" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Go to dashboard" }));

    await waitFor(() => expect(mocks.uploadVerificationDocument).toHaveBeenCalled());
    const payload = mocks.uploadVerificationDocument.mock.calls[0]?.[0] as FormData;
    expect(payload.get("docType")).toBe("mayors_permit");
    expect(payload.get("document")).toBeInstanceOf(File);
  });

  it("defaults a freshly picked document to `other` rather than guessing", async () => {
    // `other` is a real value in business_documents_doc_type_check. Guessing
    // `mayors_permit` would put a claim in the admin verification queue that
    // the merchant never made.
    render(<OnboardingPage />);
    await advanceToFinish();
    pickDocuments(pickedFile("something.pdf"));

    expect(screen.getByLabelText("What kind of document is this?")).toHaveValue("other");
  });

  it("CRITICAL: never sends a businessId the action could be tempted to trust", async () => {
    render(<OnboardingPage />);
    await advanceToFinish();
    pickDocuments(pickedFile());

    fireEvent.click(screen.getByRole("button", { name: "Go to dashboard" }));

    await waitFor(() => expect(mocks.uploadVerificationDocument).toHaveBeenCalled());
    const payload = mocks.uploadVerificationDocument.mock.calls[0]?.[0] as FormData;
    expect(payload.get("businessId")).toBeNull();
  });

  it("CRITICAL: a failed document is named on screen and the merchant is NOT sent on", async () => {
    // This used to console.error the file name and push to the dashboard as if
    // everything had saved, so a merchant learned their permit never arrived
    // when an admin rejected the verification days later.
    mocks.uploadVerificationDocument.mockResolvedValue({
      ok: false,
      message: "That file is larger than 20MB.",
    });
    render(<OnboardingPage />);
    await advanceToFinish();
    pickDocuments(pickedFile("mayors-permit.pdf"));

    fireEvent.click(screen.getByRole("button", { name: "Go to dashboard" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("mayors-permit.pdf");
    expect(alert).toHaveTextContent("That file is larger than 20MB.");
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("lists only the documents that failed, not the ones that arrived", async () => {
    mocks.uploadVerificationDocument
      .mockResolvedValueOnce({ ok: true, documentId: "doc-1", storagePath: "biz/a.pdf" })
      .mockResolvedValueOnce({ ok: false, message: "nope" });
    render(<OnboardingPage />);
    await advanceToFinish();
    pickDocuments(pickedFile("arrived.pdf"), pickedFile("lost.pdf"));

    fireEvent.click(screen.getByRole("button", { name: "Go to dashboard" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("lost.pdf");
    expect(alert).not.toHaveTextContent("arrived.pdf");
  });

  it("CRITICAL: retrying re-sends only the failed document and never registers twice", async () => {
    // register_business is not idempotent: a retry that went back through
    // registration would create a second shop.
    mocks.uploadVerificationDocument
      .mockResolvedValueOnce({ ok: true, documentId: "doc-1", storagePath: "biz/a.pdf" })
      .mockResolvedValueOnce({ ok: false, message: "nope" })
      .mockResolvedValueOnce({ ok: true, documentId: "doc-2", storagePath: "biz/b.pdf" });
    render(<OnboardingPage />);
    await advanceToFinish();
    pickDocuments(pickedFile("arrived.pdf"), pickedFile("lost.pdf"));
    fireEvent.click(screen.getByRole("button", { name: "Go to dashboard" }));

    fireEvent.click(await screen.findByRole("button", { name: "Try uploading again" }));

    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/business/dashboard"));
    expect(mocks.uploadVerificationDocument).toHaveBeenCalledTimes(3);
    const retried = mocks.uploadVerificationDocument.mock.calls[2]?.[0] as FormData;
    expect((retried.get("document") as File).name).toBe("lost.pdf");
    expect(mocks.registerBusiness).toHaveBeenCalledTimes(1);
  });

  it("stays put, still naming the file, when the retry fails too", async () => {
    mocks.uploadVerificationDocument.mockResolvedValue({ ok: false, message: "nope" });
    render(<OnboardingPage />);
    await advanceToFinish();
    pickDocuments(pickedFile("lost.pdf"));
    fireEvent.click(screen.getByRole("button", { name: "Go to dashboard" }));

    fireEvent.click(await screen.findByRole("button", { name: "Try uploading again" }));

    await waitFor(() => expect(mocks.uploadVerificationDocument).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("alert")).toHaveTextContent("lost.pdf");
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("an upload that throws is reported like one that was refused", async () => {
    // A dropped connection rejects the action call. Unhandled, that left the
    // button on "Setting up..." forever with the business already created.
    mocks.uploadVerificationDocument.mockRejectedValue(new Error("Failed to fetch"));
    render(<OnboardingPage />);
    await advanceToFinish();
    pickDocuments(pickedFile("lost.pdf"));

    fireEvent.click(screen.getByRole("button", { name: "Go to dashboard" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("lost.pdf");
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("lets the merchant go on without the document, but only when they say so", async () => {
    // The business exists, so the wizard must never trap them: Settings is
    // where a missing document gets re-added. The difference from before is
    // that going on is now their decision, made knowing what is missing.
    mocks.uploadVerificationDocument.mockResolvedValue({ ok: false, message: "nope" });
    render(<OnboardingPage />);
    await advanceToFinish();
    pickDocuments(pickedFile());
    fireEvent.click(screen.getByRole("button", { name: "Go to dashboard" }));

    fireEvent.click(await screen.findByRole("button", { name: "Continue to dashboard" }));

    expect(mocks.push).toHaveBeenCalledWith("/business/dashboard");
    expect(mocks.registerBusiness).toHaveBeenCalledTimes(1);
  });

  it("removes a picked document from the list before it is ever uploaded", async () => {
    render(<OnboardingPage />);
    await advanceToFinish();
    pickDocuments(pickedFile("wrong-file.pdf"));

    fireEvent.click(screen.getByRole("button", { name: "Remove wrong-file.pdf" }));
    fireEvent.click(screen.getByRole("button", { name: "Go to dashboard" }));

    await waitFor(() => expect(mocks.push).toHaveBeenCalled());
    expect(mocks.uploadVerificationDocument).not.toHaveBeenCalled();
  });
});

describe("where the wizard leaves a newly registered merchant (G1 section 3)", () => {
  it("CRITICAL: sends them into the portal, not to the approval waiting room", async () => {
    render(<OnboardingPage />);
    await advanceToFinish();

    fireEvent.click(screen.getByRole("button", { name: "Go to dashboard" }));

    await waitFor(() => expect(mocks.push).toHaveBeenCalled());
    // Asserted as "never the waiting room" as well as "the dashboard", because
    // a future edit that adds a second push would satisfy the positive check
    // alone while still stranding the merchant.
    expect(mocks.push).toHaveBeenCalledWith("/business/dashboard");
    expect(mocks.push).not.toHaveBeenCalledWith("/business/pending-approval");
  });

  it("CRITICAL: says the hours were not saved instead of navigating as if they were", async () => {
    // The business was created, so there is nothing to re-run here (the
    // registration RPC is not idempotent and there is no hours-only write on
    // this screen). What the merchant gets is the truth and where to fix it.
    mocks.registerBusiness.mockResolvedValue({ ok: true, hoursSaved: false });
    render(<OnboardingPage />);
    await advanceToFinish();

    fireEvent.click(screen.getByRole("button", { name: "Go to dashboard" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/opening hours were not saved/i);
    expect(alert).toHaveTextContent(/Settings/);
    expect(mocks.push).not.toHaveBeenCalled();
    // Nothing to retry when no document failed.
    expect(screen.queryByRole("button", { name: "Try uploading again" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Continue to dashboard" }));
    expect(mocks.push).toHaveBeenCalledWith("/business/dashboard");
  });

  it("keeps the hours notice up after a successful document retry", async () => {
    // Both failed. Fixing the upload does not fix the hours, so the retry must
    // not quietly navigate past the half that is still unsaved.
    mocks.registerBusiness.mockResolvedValue({ ok: true, hoursSaved: false });
    mocks.uploadVerificationDocument
      .mockResolvedValueOnce({ ok: false, message: "nope" })
      .mockResolvedValueOnce({ ok: true, documentId: "doc-1", storagePath: "biz/a.pdf" });
    render(<OnboardingPage />);
    await advanceToFinish();
    pickDocuments(pickedFile("lost.pdf"));
    fireEvent.click(screen.getByRole("button", { name: "Go to dashboard" }));

    fireEvent.click(await screen.findByRole("button", { name: "Try uploading again" }));

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Try uploading again" })).toBeNull(),
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(/opening hours were not saved/i);
    expect(alert).not.toHaveTextContent("lost.pdf");
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("does not navigate at all when registration failed", async () => {
    mocks.registerBusiness.mockResolvedValue({ ok: false, message: "unknown city: Atlantis" });
    render(<OnboardingPage />);
    await advanceToFinish();

    fireEvent.click(screen.getByRole("button", { name: "Go to dashboard" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("unknown city: Atlantis");
    expect(mocks.push).not.toHaveBeenCalled();
  });
});
