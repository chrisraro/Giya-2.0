import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// Routing behaviour of proxy() itself, as opposed to the pure helpers
// unit tested in proxy.test.ts.
//
// What is fenced here: the consumer app used to be entirely open. /wallet
// rendered "No balances yet" to a signed-out visitor (which reads as an empty
// account, not a signed-out one), /scan walked someone all the way to a 401
// at submit, and /receipts answered 404 when "sign in" was the actual next
// step. Meanwhile /b/[slug] is a shareable public business page and must NOT
// be caught by any of it.
//
// /design's dev-only fence is NOT here. It was tried in proxy and
// measured to produce a soft 404 (HTTP 200 with 404 content); it lives in
// src/app/design/page.tsx now and is tested in src/app/design/dev-only.test.ts.

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({ updateSession: vi.fn() }));
vi.mock("@/lib/supabase/middleware", () => ({
  updateSession: mocks.updateSession,
}));

let proxy: (typeof import("./proxy"))["proxy"];

beforeAll(async () => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "sb_publishable_abcdefghijklmnopqrstuvwxyz");
  ({ proxy } = await import("./proxy"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

const ORIGIN = "https://giya.test";

function request(pathname: string): NextRequest {
  // Carries a session cookie so proxy() takes the updateSession path
  // these tests mock; the cookie-less fast path has its own file
  // (proxy.anonymous.test.ts).
  return new NextRequest(new URL(pathname, ORIGIN), {
    headers: { cookie: "sb-test-auth-token=stub" },
  });
}

/** Pretend the session refresh ran and found (or did not find) a user. */
function session(user: { id: string } | null): void {
  mocks.updateSession.mockResolvedValue({ response: NextResponse.next(), user, claims: {} });
}

const SIGNED_IN = { id: "11111111-1111-4111-8111-111111111111" };

describe("consumer routes that require a session", () => {
  for (const pathname of ["/wallet", "/rewards", "/scan", "/receipts"]) {
    it(`sends a signed-out visitor from ${pathname} to /login with a next`, async () => {
      session(null);
      const response = await proxy(request(pathname));

      const location = response.headers.get("location");
      expect(location).not.toBeNull();
      const url = new URL(location as string);
      expect(url.pathname).toBe("/login");
      expect(url.searchParams.get("next")).toBe(pathname);
    });
  }

  // Regression: `next` used to be the pathname alone, so a signed-out tap on a
  // shop's "Scan receipt" (/scan?business=...) came back from login to the bare
  // chooser with the shop forgotten.
  it("keeps the query string in next, so the shop survives the login round trip", async () => {
    session(null);
    const response = await proxy(request("/scan?business=biz-1&from=shop"));

    const url = new URL(response.headers.get("location") as string);
    expect(url.pathname).toBe("/login");
    expect(url.searchParams.get("next")).toBe("/scan?business=biz-1&from=shop");
  });

  it("lets a signed-in consumer through", async () => {
    session(SIGNED_IN);
    const response = await proxy(request("/wallet"));

    expect(response.headers.get("location")).toBeNull();
  });

  it("gates child paths such as a receipt status screen", async () => {
    session(null);
    const response = await proxy(request("/scan/abc"));

    expect(new URL(response.headers.get("location") as string).pathname).toBe("/login");
  });
});

describe("/b/[slug] stays public", () => {
  it("CRITICAL: a signed-out visitor is not bounced off a business page", async () => {
    session(null);
    const response = await proxy(request("/b/kape-diaria"));

    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("x-middleware-rewrite")).toBeNull();
  });

  it("leaves the marketing site alone", async () => {
    session(null);
    for (const pathname of ["/", "/business", "/consumers", "/privacy", "/terms"]) {
      const response = await proxy(request(pathname));
      expect(response.headers.get("location"), pathname).toBeNull();
    }
  });
});

describe("business auth pages stay public", () => {
  // Regression: the /business/* portal gate also caught these two, so the
  // marketing nav's "Merchant Portal" and "Apply as a merchant" links bounced
  // a signed-out visitor to the CONSUMER /login and nobody could create a
  // merchant account.
  for (const pathname of ["/business/login", "/business/signup"]) {
    it(`does not gate ${pathname}`, async () => {
      session(null);
      const response = await proxy(request(pathname));
      expect(response.headers.get("location")).toBeNull();
    });
  }

  it("still gates the portal itself", async () => {
    session(null);
    const response = await proxy(request("/business/dashboard"));
    expect(new URL(response.headers.get("location") as string).pathname).toBe("/login");
  });
});
