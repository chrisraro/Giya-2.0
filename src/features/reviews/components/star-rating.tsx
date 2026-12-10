import { cn } from "@/lib/utils";

/**
 * Five stars, read out as one sentence.
 *
 * Text glyphs, not Material Symbols: the app ships a SUBSET of the icon font
 * (scripts/material-symbols-used.txt) and the star icon is not in it, so an icon
 * ligature here would render as the word until someone regenerated the font.
 * The whole row is one `img` with a label; the glyphs themselves are hidden
 * from assistive tech, so a screen reader hears "4 out of 5 stars" once and
 * not five separate characters.
 */
export function StarRating({
  value,
  label,
  className,
}: {
  /** 0 to 5. Rounded to the nearest whole star for drawing. */
  value: number;
  /** The accessible name, e.g. "4 out of 5 stars". */
  label: string;
  className?: string;
}) {
  const filled = Math.max(0, Math.min(5, Math.round(value)));

  return (
    <span role="img" aria-label={label} className={cn("inline-flex gap-0.5 leading-none", className)}>
      {[1, 2, 3, 4, 5].map((star) => (
        <span
          key={star}
          aria-hidden
          className={star <= filled ? "text-primary" : "text-outline-variant"}
        >
          ★
        </span>
      ))}
    </span>
  );
}
