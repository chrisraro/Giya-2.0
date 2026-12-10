import { readFileSync } from "node:fs";
import path from "node:path";

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// @zxing/browser is a large decoder that only matters once the camera is
// starting. Imported statically it rides in /business/redeem's initial JS, in
// front of a cashier on mobile data who is waiting for the page to paint. These
// tests pin that it is loaded on demand, and that a chunk which fails to load
// is reported as what it is rather than as a camera-permission problem.

describe("how the scanner loads its QR decoder", () => {
  it("never imports @zxing/browser statically (types aside)", () => {
    // A bundle-shape property, so it is asserted on the source: nothing at
    // runtime distinguishes a static import from a dynamic one under Vitest.
    // Resolved from the repo root (Vitest's cwd): under jsdom `import.meta.url`
    // is not a file: URL.
    const source = readFileSync(
      path.join(process.cwd(), "src/features/rewards/components/redeem-scanner.tsx"),
      "utf8",
    );

    const staticValueImports = source
      .split("\n")
      .filter((line) => /^import\s/.test(line) && line.includes("@zxing/browser"))
      .filter((line) => !/^import\s+type\s/.test(line));

    expect(staticValueImports).toEqual([]);
    expect(source).toContain('import("@zxing/browser")');
  });

  it("says the scanner could not load, and offers Retry, when the decoder chunk fails", async () => {
    vi.resetModules();
    vi.doMock("@zxing/browser", () => {
      throw new Error("Loading chunk failed");
    });
    const { RedeemScanner } = await import("./redeem-scanner");

    render(<RedeemScanner />);

    expect(
      await screen.findByText("The scanner could not load. Check your connection and try again."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    // Not the permission copy: the camera was never asked for.
    expect(screen.queryByText(/Camera permission/)).toBeNull();

    vi.doUnmock("@zxing/browser");
  });
});
