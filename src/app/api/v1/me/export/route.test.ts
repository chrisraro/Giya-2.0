import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// GET /api/v1/me/export - the HTTP contract only. Which rows and which columns
// go into the export is src/features/account/server/export.test.ts's job; the
// builder is mocked at its boundary here.

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  buildAccountExport: vi.fn(),
  checkRateLimit: vi.fn(),
}));

const sessionClient = { auth: { getUser: mocks.getUser } };

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => sessionClient),
}));

vi.mock("@/features/account/server/export", () => ({
  buildAccountExport: mocks.buildAccountExport,
}));

vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: mocks.checkRateLimit }));

vi.mock("@/lib/redis", () => ({
  redisKey: (...parts: string[]) => `test:${parts.join(":")}`,
}));

const { GET } = await import("./route");

const USER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_USER_ID = "99999999-9999-4999-8999-999999999999";

const EXPORT = {
  exported_at: "2026-12-10T08:00:00.000Z",
  account: { id: USER_ID, email: "ana@example.com" },
  favorites: [],
};

function callRoute(search = ""): Promise<Response> {
  return GET(new NextRequest(`https://giya.test/api/v1/me/export${search}`, { method: "GET" }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: USER_ID, email: "ana@example.com" } } });
  mocks.checkRateLimit.mockResolvedValue({ ok: true, remaining: 2, resetSeconds: 3600 });
  mocks.buildAccountExport.mockResolvedValue(EXPORT);
});

describe("auth", () => {
  it("CRITICAL: 401 with no session, and nothing is read", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });

    const response = await callRoute();
    const body = await response.json();

    expect(response.status).toBe(401);
    expect(body.error.code).toBe("UNAUTHENTICATED");
    expect(mocks.buildAccountExport).not.toHaveBeenCalled();
  });

  it("CRITICAL: exports the session's user, never an id from the request", async () => {
    await callRoute(`?user_id=${OTHER_USER_ID}`);

    expect(mocks.buildAccountExport).toHaveBeenCalledTimes(1);
    expect(mocks.buildAccountExport.mock.calls[0]?.[1]).toEqual({
      id: USER_ID,
      email: "ana@example.com",
    });
  });

  it("CRITICAL: reads through the caller's own session client, so RLS is the fence", async () => {
    await callRoute();

    expect(mocks.buildAccountExport.mock.calls[0]?.[0]).toBe(sessionClient);
  });
});

describe("rate limit", () => {
  it("allows three exports an hour per user", async () => {
    await callRoute();

    expect(mocks.checkRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({
        key: `test:rl:me.export:user:${USER_ID}`,
        limit: 3,
        windowSeconds: 3600,
      }),
    );
  });

  it("answers 429 with Retry-After and reads nothing once the budget is spent", async () => {
    mocks.checkRateLimit.mockResolvedValue({ ok: false, remaining: 0, resetSeconds: 1800 });

    const response = await callRoute();
    const body = await response.json();

    expect(response.status).toBe(429);
    expect(body.error.code).toBe("RATE_LIMITED");
    expect(response.headers.get("Retry-After")).toBe("1800");
    expect(mocks.buildAccountExport).not.toHaveBeenCalled();
  });
});

describe("response", () => {
  it("wraps the export in doc 13's envelope", async () => {
    const response = await callRoute();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual(EXPORT);
    expect(typeof body.meta.request_id).toBe("string");
  });

  it("is a download that no cache may keep", async () => {
    const response = await callRoute();

    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Content-Disposition")).toMatch(/^attachment; filename="giya-data-export-/);
  });

  it("a failed read is a 500 with no partial export in the body", async () => {
    mocks.buildAccountExport.mockRejectedValue(new Error("account export: receipts read failed"));

    const response = await callRoute();
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.data).toBeUndefined();
    expect(body.error.code).toBe("INTERNAL");
  });
});
