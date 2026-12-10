// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({
  getServerEnv: () => ({ REDEMPTION_TOKEN_SECRET: "a".repeat(48) }),
}));

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  update: vi.fn(),
  rateLimit: vi.fn(),
  hasClient: true,
}));

vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: mocks.rateLimit }));
vi.mock("@/lib/supabase/service", () => ({
  createServiceRoleClient: () =>
    mocks.hasClient
      ? {
          rpc: mocks.rpc,
          from: () => ({ update: (patch: unknown) => ({ eq: (_c: string, id: string) => mocks.update(patch, id) }) }),
        }
      : null,
}));

import { signUnsubscribeToken } from "@/features/email-campaigns/unsubscribe";

import { GET, POST } from "./route";

// The public unsubscribe endpoint. No session, one job. What is pinned here:
//   * a GET CHANGES NOTHING. Mail security scanners and link previewers fetch
//     every link in a message; if a fetch unsubscribed, they would opt people
//     out without anyone asking. A GET only forwards to the page that asks;
//   * a POST does the unsubscribe, authenticated by the signed token alone:
//     no cookie, no CSRF token, because a mail client's one-click button
//     (RFC 8058) has neither;
//   * it is idempotent, so a replay is harmless;
//   * a wrong link gets EXACTLY the answer a right one does;
//   * it is rate limited.

const USER = "91000000-0000-4000-8000-00000000000a";
const ORIGIN = "https://giya.example";

function url(token: string | null): string {
  return token === null
    ? `${ORIGIN}/api/unsubscribe`
    : `${ORIGIN}/api/unsubscribe?token=${encodeURIComponent(token)}`;
}

function get(token: string | null) {
  return GET(new NextRequest(url(token)));
}

/** What a mail client sends: the RFC 8058 body, and nothing that identifies a browser session. */
function oneClick(token: string | null) {
  return POST(
    new NextRequest(url(token), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "List-Unsubscribe=One-Click",
    }),
  );
}

/** What the confirmation page's button sends. */
function formPost(token: string | null) {
  return POST(
    new NextRequest(url(token), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "confirm=1",
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.hasClient = true;
  mocks.rpc.mockResolvedValue({ data: null, error: null });
  mocks.update.mockResolvedValue({ error: null });
  mocks.rateLimit.mockResolvedValue({ ok: true, remaining: 29, resetSeconds: 60 });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("GET /api/unsubscribe (the link in the email)", () => {
  it("CRITICAL: changes nothing in the database, even with a valid token", async () => {
    await get(signUnsubscribeToken(USER));

    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("forwards to the page that asks, carrying the token", async () => {
    const token = signUnsubscribeToken(USER) ?? "";

    const response = await get(token);

    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/unsubscribe");
    expect(location.searchParams.get("token")).toBe(token);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("CRITICAL: treats a forged or missing token exactly like a real one", async () => {
    const real = await get(signUnsubscribeToken(USER));
    const forged = await get(`${USER}.${"x".repeat(43)}`);
    const missing = await get(null);

    for (const response of [forged, missing]) {
      expect(response.status).toBe(real.status);
      expect(new URL(response.headers.get("location") ?? "").pathname).toBe("/unsubscribe");
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe("POST /api/unsubscribe, a mail client's one-click button (RFC 8058)", () => {
  it("CRITICAL: unsubscribes on the List-Unsubscribe=One-Click body with no cookie and no CSRF token", async () => {
    const response = await oneClick(signUnsubscribeToken(USER));

    expect(mocks.rpc).toHaveBeenCalledWith("unsubscribe_marketing", { p_user_id: USER });
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
  });

  it("CRITICAL: answers a forged link with the same 200, and changes nothing", async () => {
    const response = await oneClick("not-a-token");

    expect(response.status).toBe(200);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("a replay is harmless: the second POST gets the same answer", async () => {
    const token = signUnsubscribeToken(USER);

    const first = await oneClick(token);
    const second = await oneClick(token);

    // The database function only touches a row that is still opted in (0091).
    expect(second.status).toBe(first.status);
  });

  it("answers 503 when the change could not be saved, so the mail client can retry", async () => {
    mocks.hasClient = false;

    expect((await oneClick(signUnsubscribeToken(USER))).status).toBe(503);
  });
});

describe("POST /api/unsubscribe, the confirmation page's button", () => {
  it("unsubscribes and lands on the confirmation page, without the token", async () => {
    const response = await formPost(signUnsubscribeToken(USER));

    expect(mocks.rpc).toHaveBeenCalledWith("unsubscribe_marketing", { p_user_id: USER });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/unsubscribed`);
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("CRITICAL: sends a forged link to the same confirmation page, and changes nothing", async () => {
    const response = await formPost(`${USER}.${"x".repeat(43)}`);

    expect(response.headers.get("location")).toBe(`${ORIGIN}/unsubscribed`);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("says to try again, rather than claiming success, when the change could not be saved", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "57014", message: "timeout" } });

    const response = await formPost(signUnsubscribeToken(USER));

    expect(response.headers.get("location")).toBe(`${ORIGIN}/unsubscribed?status=retry`);
  });

  it("still unsubscribes when the database function is missing, by writing the preference directly", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "not found" } });

    const response = await formPost(signUnsubscribeToken(USER));

    expect(mocks.update).toHaveBeenCalledWith({ marketing_opt_in: false }, USER);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/unsubscribed`);
  });
});

describe("rate limiting", () => {
  it("limits POSTs per caller address", async () => {
    await POST(
      new NextRequest(url(signUnsubscribeToken(USER)), {
        method: "POST",
        headers: { "x-forwarded-for": "203.0.113.7, 10.0.0.1" },
        body: "List-Unsubscribe=One-Click",
      }),
    );

    expect(mocks.rateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ key: "unsubscribe:203.0.113.7", failMode: "open" }),
    );
  });

  it("CRITICAL: over the limit, answers 429 and changes nothing", async () => {
    mocks.rateLimit.mockResolvedValue({ ok: false, remaining: 0, resetSeconds: 42 });

    const response = await oneClick(signUnsubscribeToken(USER));

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("42");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
