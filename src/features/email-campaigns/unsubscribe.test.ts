// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const env = vi.hoisted(() => ({
  value: { REDEMPTION_TOKEN_SECRET: "a".repeat(48) } as Record<string, string> | null,
}));

vi.mock("@/lib/env", () => ({
  getServerEnv: () => {
    if (env.value === null) throw new Error("server env is unreadable");
    return env.value;
  },
}));

import {
  listUnsubscribeHeaders,
  signUnsubscribeToken,
  unsubscribeUrl,
  verifyUnsubscribeToken,
} from "./unsubscribe";

const USER = "91000000-0000-4000-8000-00000000000a";
const OTHER = "91000000-0000-4000-8000-00000000000b";

beforeEach(() => {
  env.value = { REDEMPTION_TOKEN_SECRET: "a".repeat(48) };
});

describe("the unsubscribe token", () => {
  it("round-trips the account it was signed for", () => {
    const token = signUnsubscribeToken(USER);

    expect(token).not.toBeNull();
    expect(verifyUnsubscribeToken(token ?? "")).toBe(USER);
  });

  it("CRITICAL: cannot be re-pointed at another account", () => {
    const token = signUnsubscribeToken(USER) ?? "";
    const signature = token.slice(token.indexOf(".") + 1);

    expect(verifyUnsubscribeToken(`${OTHER}.${signature}`)).toBeNull();
  });

  it("CRITICAL: refuses a signature that was altered", () => {
    const token = signUnsubscribeToken(USER) ?? "";
    const flipped = token.endsWith("A") ? `${token.slice(0, -1)}B` : `${token.slice(0, -1)}A`;

    expect(verifyUnsubscribeToken(flipped)).toBeNull();
  });

  it("refuses anything that is not a token", () => {
    expect(verifyUnsubscribeToken("")).toBeNull();
    expect(verifyUnsubscribeToken("not-a-token")).toBeNull();
    expect(verifyUnsubscribeToken(`${USER}.`)).toBeNull();
    expect(verifyUnsubscribeToken(`not-a-uuid.${"x".repeat(43)}`)).toBeNull();
    expect(verifyUnsubscribeToken("a".repeat(5000))).toBeNull();
  });

  it("is signed with a key of its own: a different secret does not verify", () => {
    const token = signUnsubscribeToken(USER) ?? "";
    env.value = { REDEMPTION_TOKEN_SECRET: "b".repeat(48) };

    expect(verifyUnsubscribeToken(token)).toBeNull();
  });

  it("signs nothing and verifies nothing when the server has no secret", () => {
    env.value = null;

    expect(signUnsubscribeToken(USER)).toBeNull();
    expect(verifyUnsubscribeToken(`${USER}.${"x".repeat(43)}`)).toBeNull();
  });
});

describe("the unsubscribe link", () => {
  it("is an absolute link to the public endpoint, carrying the token", () => {
    const url = unsubscribeUrl("https://giya.example/", USER);

    expect(url).toMatch(/^https:\/\/giya\.example\/api\/unsubscribe\?token=/);
    const token = new URL(url ?? "").searchParams.get("token") ?? "";
    expect(verifyUnsubscribeToken(token)).toBe(USER);
  });

  it("is null without a public origin, so no email ships with a dead link", () => {
    expect(unsubscribeUrl(null, USER)).toBeNull();
  });

  it("is null when the token cannot be signed", () => {
    env.value = null;

    expect(unsubscribeUrl("https://giya.example", USER)).toBeNull();
  });

  it("carries the two RFC 8058 one-click headers", () => {
    expect(listUnsubscribeHeaders("https://giya.example/api/unsubscribe?token=t")).toEqual({
      "List-Unsubscribe": "<https://giya.example/api/unsubscribe?token=t>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
  });
});
