import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The "Download my data" control. It fetches instead of being a plain link for
// one reason, and that reason is what is tested: a link with `download` saves
// WHATEVER comes back, so a 429 or a 500 would land in somebody's Downloads
// folder as a file called their data export.

const { ExportDataButton } = await import("./export-data-button");

const fetchMock = vi.fn();
const createObjectURL = vi.fn(() => "blob:giya-export");
const revokeObjectURL = vi.fn();

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = revokeObjectURL;
  fetchMock.mockResolvedValue(jsonResponse(200, { data: { account: {} }, meta: {} }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const press = () => fireEvent.click(screen.getByRole("button", { name: /Download my data/ }));

describe("ExportDataButton", () => {
  it("asks the export endpoint, with the session cookie and nothing cached", async () => {
    render(<ExportDataButton />);
    press();

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/me/export",
      expect.objectContaining({ credentials: "same-origin", cache: "no-store" }),
    );
  });

  it("hands the browser a file on success", async () => {
    render(<ExportDataButton />);
    press();

    await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("status")).toHaveTextContent(/download/i);
  });

  it("CRITICAL: a rate-limited answer is a message, never a saved file", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(429, { error: { code: "RATE_LIMITED" } }, { "Retry-After": "1800" }),
    );

    render(<ExportDataButton />);
    press();

    expect(await screen.findByRole("alert")).toHaveTextContent(/30 minutes/);
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("CRITICAL: a server error is a message, never a saved file", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, { error: { code: "INTERNAL" } }));

    render(<ExportDataButton />);
    press();

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("a network failure re-enables the button", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));

    render(<ExportDataButton />);
    press();

    await screen.findByRole("alert");
    expect(screen.getByRole("button", { name: /Download my data/ })).not.toBeDisabled();
    consoleError.mockRestore();
  });
});
