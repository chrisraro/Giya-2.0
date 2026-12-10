import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import Page from "./page";

// The page that ASKS. Reaching it changes nothing; only its button does, by
// POSTing the token back. It reads no session and checks nothing about the
// token, so it looks the same for a real link, a forged one and none at all.

async function renderPage(token?: string) {
  render(await Page({ searchParams: Promise.resolve(token === undefined ? {} : { token }) }));
}

describe("/unsubscribe", () => {
  it("asks the question and offers one button", async () => {
    await renderPage("abc.def");

    expect(
      screen.getByRole("heading", { name: "Stop marketing emails from shops on Giya?" }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Stop marketing emails" })).toBeInTheDocument();
  });

  it("CRITICAL: the button POSTs the same token to the unsubscribe endpoint", async () => {
    await renderPage("91000000-0000-4000-8000-00000000000a.s+g/x=");

    const form = screen.getByRole("button", { name: "Stop marketing emails" }).closest("form");
    expect(form?.getAttribute("method")?.toUpperCase()).toBe("POST");
    expect(form?.getAttribute("action")).toBe(
      "/api/unsubscribe?token=91000000-0000-4000-8000-00000000000a.s%2Bg%2Fx%3D",
    );
  });

  it("CRITICAL: looks the same with a forged token or none, so it reveals nothing", async () => {
    await renderPage();

    expect(
      screen.getByRole("heading", { name: "Stop marketing emails from shops on Giya?" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stop marketing emails" })).toBeInTheDocument();
  });
});
