import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// qrcode.react draws real QR modules, which say nothing readable about WHAT was
// encoded. The stand-in exposes the value so the tests can pin the one thing
// that matters: the code a merchant prints carries their own shop's link.
vi.mock("qrcode.react", () => ({
  QRCodeSVG: ({ value, title }: { value: string; title?: string }) => (
    <svg data-testid="qr" data-value={value} aria-label={title} />
  ),
}));

import { StorefrontQrCard } from "./storefront-qr-card";

const URL = "https://app.example.test/b/star-cafe";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("StorefrontQrCard", () => {
  it("CRITICAL: encodes exactly the storefront link it shows", () => {
    render(<StorefrontQrCard url={URL} businessName="Star Cafe" />);

    expect(screen.getByTestId("qr")).toHaveAttribute("data-value", URL);
    expect(screen.getByText(URL)).toBeInTheDocument();
  });

  it("prints when Print is pressed", () => {
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    render(<StorefrontQrCard url={URL} businessName="Star Cafe" />);

    fireEvent.click(screen.getByRole("button", { name: "Print QR code" }));

    expect(print).toHaveBeenCalledTimes(1);
  });

  it("marks the code, the shop name and the link as the only thing that prints", () => {
    const { container } = render(<StorefrontQrCard url={URL} businessName="Star Cafe" />);

    const printArea = container.querySelector("[data-qr-print-area]");
    expect(printArea).not.toBeNull();
    expect(printArea).toContainElement(screen.getByTestId("qr"));
    expect(printArea).toHaveTextContent("Star Cafe");
    expect(printArea).toHaveTextContent(URL);
    // The button is chrome, not part of the sheet taped to a counter.
    expect(printArea).not.toContainElement(screen.getByRole("button", { name: "Print QR code" }));
  });

  it("ships print CSS that hides everything outside the print area", () => {
    const { container } = render(<StorefrontQrCard url={URL} businessName="Star Cafe" />);

    const css = container.querySelector("style")?.textContent ?? "";
    expect(css).toContain("@media print");
    expect(css).toMatch(/body \*\s*\{[^}]*visibility:\s*hidden/);
    expect(css).toMatch(/\[data-qr-print-area\] \*\s*\{[^}]*visibility:\s*visible/);
  });
});
