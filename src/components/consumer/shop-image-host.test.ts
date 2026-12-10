import { describe, expect, it } from "vitest";

import { isOptimizableShopImage, supabaseImageRemotePatterns } from "./shop-image-host";

const SUPABASE = "https://abcd1234.supabase.co";

describe("supabaseImageRemotePatterns (next.config.ts images.remotePatterns)", () => {
  it("allows only the project's public storage objects, over https", () => {
    expect(supabaseImageRemotePatterns(SUPABASE)).toEqual([
      {
        protocol: "https",
        hostname: "abcd1234.supabase.co",
        port: "",
        pathname: "/storage/v1/object/public/**",
      },
    ]);
  });

  it("does not throw on CI's placeholder URL", () => {
    // The CI build sets NEXT_PUBLIC_SUPABASE_URL=https://example.supabase.co.
    // A throw here is a failed `next build`, not a missing image.
    expect(supabaseImageRemotePatterns("https://example.supabase.co")).toHaveLength(1);
  });

  it.each([undefined, "", "   ", "not a url", "example.supabase.co"])(
    "returns no pattern, rather than throwing, for %j",
    (raw) => {
      expect(supabaseImageRemotePatterns(raw)).toEqual([]);
    },
  );

  it("returns no pattern for a plain-http (local) Supabase", () => {
    // Next's optimizer refuses to fetch from a local address, so allowing it
    // would only turn working <img> tags into 400s in development.
    expect(supabaseImageRemotePatterns("http://127.0.0.1:54321")).toEqual([]);
  });
});

describe("isOptimizableShopImage", () => {
  it("is true for a public storage object on the configured project", () => {
    expect(
      isOptimizableShopImage(`${SUPABASE}/storage/v1/object/public/business-media/b1/logo.webp`, SUPABASE),
    ).toBe(true);
  });

  it("is false for any other host, which next/image would otherwise refuse to render at all", () => {
    // `logo_url` is a free-text column. next/image THROWS during render for a
    // host that is not in remotePatterns, which would take the whole shop page
    // down over one image; such a URL must fall back to an unoptimized <img>.
    expect(isOptimizableShopImage("https://cdn.example.com/logo.png", SUPABASE)).toBe(false);
    expect(
      isOptimizableShopImage("https://other.supabase.co/storage/v1/object/public/x/logo.png", SUPABASE),
    ).toBe(false);
  });

  it("is false for a non-public path on the right host (signed and private objects)", () => {
    expect(isOptimizableShopImage(`${SUPABASE}/storage/v1/object/sign/receipts/r1.jpg?token=x`, SUPABASE)).toBe(
      false,
    );
  });

  it("is false for http, relative, data: and unparseable sources", () => {
    expect(isOptimizableShopImage("http://abcd1234.supabase.co/storage/v1/object/public/x/l.png", SUPABASE)).toBe(
      false,
    );
    expect(isOptimizableShopImage("/brand/logo.png", SUPABASE)).toBe(false);
    expect(isOptimizableShopImage("data:image/png;base64,AAAA", SUPABASE)).toBe(false);
    expect(isOptimizableShopImage("::::", SUPABASE)).toBe(false);
  });

  it("is false for everything when the Supabase URL is missing", () => {
    expect(
      isOptimizableShopImage(`${SUPABASE}/storage/v1/object/public/business-media/b1/logo.webp`, undefined),
    ).toBe(false);
  });
});
