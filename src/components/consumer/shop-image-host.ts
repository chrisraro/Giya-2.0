// Which shop images may go through the Next image optimizer, decided in ONE
// place and used from two:
//
//   - next.config.ts builds `images.remotePatterns` from it at config time;
//   - shop-image.tsx asks it, per image, whether next/image may optimize.
//
// They must agree. next/image THROWS during render when a `src` host is not in
// remotePatterns, and `businesses.logo_url` / `cover_url` are free-text columns
// (nothing forces them onto our storage), so a component that optimized
// whatever it was handed would 500 a shop page over one off-platform logo.
//
// No imports on purpose: next.config.ts loads this file before the app (and
// its `@/` alias, env validation and "server-only" guards) exists.

// Only PUBLIC objects. A signed or authenticated object URL must never be
// proxied: the optimizer would cache a private image under a public URL (the
// same reason features/admin/evidence.tsx keeps its bare <img>).
const PUBLIC_OBJECT_PREFIX = "/storage/v1/object/public/";

export interface ImageRemotePattern {
  protocol: "https";
  hostname: string;
  port: string;
  pathname: string;
}

/**
 * The Supabase project URL as a usable https origin, or null.
 *
 * Never throws: this runs while `next build` loads its config, where the
 * variable can be a placeholder (CI sets https://example.supabase.co) or
 * absent, and a throw there fails the whole build. https only, because Next's
 * optimizer refuses to fetch from a local address, so allowing a local
 * http://127.0.0.1 stack would turn working images into 400s in development.
 */
function supabaseOrigin(raw: string | undefined): URL | null {
  const value = raw?.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname !== "" ? url : null;
  } catch {
    return null;
  }
}

/** `images.remotePatterns` for next.config.ts. Empty when the URL is unusable. */
export function supabaseImageRemotePatterns(raw: string | undefined): ImageRemotePattern[] {
  const origin = supabaseOrigin(raw);
  if (origin === null) return [];
  return [
    {
      protocol: "https",
      hostname: origin.hostname,
      port: origin.port,
      pathname: `${PUBLIC_OBJECT_PREFIX}**`,
    },
  ];
}

/** True only when `src` matches the pattern above, i.e. next/image will accept it. */
export function isOptimizableShopImage(src: string, rawSupabaseUrl: string | undefined): boolean {
  const origin = supabaseOrigin(rawSupabaseUrl);
  if (origin === null) return false;
  try {
    const url = new URL(src);
    return (
      url.protocol === "https:" &&
      url.hostname === origin.hostname &&
      url.port === origin.port &&
      url.pathname.startsWith(PUBLIC_OBJECT_PREFIX)
    );
  } catch {
    // Relative paths and anything unparseable: not ours to optimize.
    return false;
  }
}
