import { beforeEach, describe, expect, it, vi } from "vitest";

// `getRequestUser` is `supabase.auth.getUser()` behind React's `cache`. Outside
// a server render (which is where Vitest runs) `cache` does not memoize, so
// what can be pinned here is the half that matters for authorization: the
// helper hands back EXACTLY what `getUser()` answered, session or not, error
// or not, and never a narrowed or defaulted copy of it.

const mocks = vi.hoisted(() => ({ getUser: vi.fn() }));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({ auth: { getUser: mocks.getUser } })),
}));

const { getRequestUser } = await import("./request-user");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getRequestUser", () => {
  it("returns the getUser() response itself for a signed-in caller", async () => {
    const response = { data: { user: { id: "user-1" } }, error: null };
    mocks.getUser.mockResolvedValue(response);

    await expect(getRequestUser()).resolves.toBe(response);
  });

  it("returns the getUser() response itself for a signed-out caller", async () => {
    const response = { data: { user: null }, error: { message: "Auth session missing!" } };
    mocks.getUser.mockResolvedValue(response);

    await expect(getRequestUser()).resolves.toBe(response);
  });

  it("does not swallow a failed auth round trip", async () => {
    mocks.getUser.mockRejectedValue(new Error("fetch failed"));

    await expect(getRequestUser()).rejects.toThrow("fetch failed");
  });
});
