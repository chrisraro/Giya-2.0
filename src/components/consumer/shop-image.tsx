import Image from "next/image";

import { isOptimizableShopImage } from "./shop-image-host";

/**
 * A shop's logo or cover, through next/image.
 *
 * These used to be bare <img> tags pointing straight at the storage object, so
 * a phone on mobile data downloaded the merchant's original upload - often a
 * multi-megabyte camera JPEG - to paint a 44px circle. next/image serves a
 * resized, modern-format copy and reserves the box so the row does not jump.
 *
 * `unoptimized` is the safety valve, not an optimisation switch: an image that
 * is not a public object on our own storage host (see shop-image-host.ts) is
 * rendered as-is, exactly as the old <img> did, because next/image throws at
 * render for a host outside `images.remotePatterns`.
 *
 * Two shapes, matching the two ways a shop image is laid out:
 *   - `size`: a fixed square (logos). `sizes` is derived, so the browser picks
 *     a file for the slot, not for the viewport.
 *   - `fill` + `sizes`: stretches over a positioned parent (the cover).
 *
 * No "use client": next/image renders on the server, and the callers on /home
 * and /b/[slug] are server components that should stay that way.
 */
type ShopImageProps = {
  src: string;
  /** Pass "" when the shop's name is already in text beside the image. */
  alt: string;
  className?: string;
  /** Above the fold on first paint (the shop page header). Default is lazy. */
  eager?: boolean;
} & ({ size: number; fill?: never; sizes?: never } | { fill: true; sizes: string; size?: never });

export function ShopImage({ src, alt, className, eager = false, ...layout }: ShopImageProps) {
  // Read at render, not at module load: NEXT_PUBLIC_* is inlined into the
  // client bundle and present on the server, and reading it here keeps this
  // testable without reloading the module.
  const unoptimized = !isOptimizableShopImage(src, process.env.NEXT_PUBLIC_SUPABASE_URL);
  const loading = eager ? "eager" : "lazy";

  if (layout.fill) {
    return (
      <Image
        src={src}
        alt={alt}
        fill
        sizes={layout.sizes}
        loading={loading}
        unoptimized={unoptimized}
        {...(className ? { className } : {})}
      />
    );
  }

  return (
    <Image
      src={src}
      alt={alt}
      width={layout.size}
      height={layout.size}
      sizes={`${layout.size}px`}
      loading={loading}
      unoptimized={unoptimized}
      {...(className ? { className } : {})}
    />
  );
}
