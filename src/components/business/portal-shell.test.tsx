import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { PortalShell } from "@/components/business/portal-shell";

vi.mock("next/navigation", () => ({ usePathname: () => "/business/dashboard" }));

describe("PortalShell", () => {
  it("tells staff when the portal loses connection, without implying it works offline", () => {
    render(<PortalShell>content</PortalShell>);
    expect(screen.queryByText(/nothing can be saved until you reconnect/i)).not.toBeInTheDocument();
    Object.defineProperty(window.navigator, "onLine", { value: false, configurable: true });
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(screen.getByText(/nothing can be saved until you reconnect/i)).toBeInTheDocument();
    Object.defineProperty(window.navigator, "onLine", { value: true, configurable: true });
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
  });
});
