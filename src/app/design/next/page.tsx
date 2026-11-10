import { notFound } from "next/navigation";

import { ThemeToggle } from "@/components/design/theme-toggle";
import { cn } from "@/lib/utils";

import { isDesignRouteEnabled } from "../dev-only";
import { PassStack, type Pass } from "./pass-stack";
import "./next.css";

/**
 * Direction preview for the consumer-app revamp: iOS-style glass chrome over a
 * neutral grouped ground, balances as a pass stack, and three candidate
 * refinements of the compass-G. DEVELOPMENT ONLY, same guard and same reasoning
 * as `../page.tsx`.
 *
 * EVERYTHING ON THE PHONE IS SAMPLE DATA. The shops, points and offers are
 * invented so the composition can be judged with realistic content; no query
 * runs here and nothing on this page is a claim about a real merchant.
 *
 * The new values live in `./next.css` under `.giya-next`, as overrides of the
 * existing token names, so the shipping app is untouched until the direction
 * is approved.
 */

const PASSES: readonly Pass[] = [
  { id: "panaderia", shop: "Panaderia Peñafrancia", points: 380, rewardName: "Box of six ensaymada", rewardAt: 900, tone: "ink" },
  { id: "lutong", shop: "Lutong Bahay ni Nena", points: 860, rewardName: "Free halo-halo", rewardAt: 1000, tone: "teal" },
  { id: "kape", shop: "Kape Isarog", points: 1240, rewardName: "Free large latte", rewardAt: 1500, tone: "coral" },
];

const OFFERS = [
  { id: "double", title: "Double points on every receipt", shop: "Kape Isarog", ends: "Ends Sunday", className: "bg-tertiary-container text-on-tertiary-container" },
  { id: "merienda", title: "Merienda set, 150 points off", shop: "Lutong Bahay ni Nena", ends: "Weekdays, 2 to 5 pm", className: "bg-primary-container text-on-primary-container" },
  { id: "first", title: "100 points on your first scan", shop: "Panaderia Peñafrancia", ends: "New customers", className: "bg-surface-container-lowest text-on-surface" },
] as const;

const SHOPS = [
  { id: "tindahan", name: "Tindahan ni Lola Auring", detail: "Groceries · Magsaysay Avenue" },
  { id: "kusina", name: "Kusina Bicolana", detail: "Bicolano food · Panganiban Drive" },
  { id: "silog", name: "Silog Republic", detail: "All-day breakfast · Diversion Road" },
] as const;

// One stroke weight, one cap style. These replace Material Symbols on the new
// chrome; the full icon decision (which library) is part of the rollout plan.
const ICON = {
  home: "M4 11.5 12 4l8 7.5V19a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z",
  walletTab: "M4 7.5A2.5 2.5 0 0 1 6.5 5H17a1 1 0 0 1 1 1v2M4 7.5V17a2 2 0 0 0 2 2h13a1 1 0 0 0 1-1V9a1 1 0 0 0-1-1H6.5A2.5 2.5 0 0 1 4 7.5zM16 13.5h.01",
  gift: "M4 10h16v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM3 7h18v3H3zM12 7v13M12 7c-1.5-3.5-5.5-3-5 0M12 7c1.5-3.5 5.5-3 5 0",
  person: "M12 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5",
  scan: "M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M8 12h8",
  bell: "M6 16v-5a6 6 0 1 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0",
  chevron: "M9 6l6 6-6 6",
} as const;

function Icon({ name, className }: { name: keyof typeof ICON; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={cn("size-6", className)} fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      <path d={ICON[name]} />
    </svg>
  );
}

// Three takes on the same idea, on the same 64 grid and stroke as today's mark.
const MARKS = [
  {
    id: "current",
    name: "Today",
    note: "The needle tip runs into the ring instead of through the gap, so the two shapes merge at small sizes.",
    ring: "M52.5 20.5A24 24 0 1 0 56 32v-1.5H38",
    ringWidth: 9,
    needle: "M45 15 L31.5 22.5 L28 34 L41.5 26.5 Z",
  },
  {
    id: "a",
    name: "A · Clear G",
    note: "Keeps the G's crossbar. The needle is smaller and sits in the opening, so the letter reads first and the compass second.",
    ring: "M36 32H54A22 22 0 1 1 40.2 11.6",
    ringWidth: 8,
    needle: "M54.5 14 L48.4 22.7 L41 24 L44.4 17.3 Z",
  },
  {
    id: "b",
    name: "B · Needle as crossbar",
    note: "The needle replaces the crossbar and points out through the gap. Fewest shapes; the compass reads first.",
    ring: "M53.3 26.7A22 22 0 1 1 37.3 10.7",
    ringWidth: 8,
    needle: "M51 13 L40.6 31.2 L28.5 35.5 L32.8 23.4 Z",
  },
] as const;

function Mark({ mark, className }: { mark: (typeof MARKS)[number]; className?: string }) {
  return (
    <svg viewBox="0 0 64 64" role="img" aria-label={`Giya mark, ${mark.name}`} className={className}>
      <path d={mark.ring} fill="none" stroke="currentColor" strokeWidth={mark.ringWidth} strokeLinecap="round" strokeLinejoin="round" />
      <path d={mark.needle} fill="currentColor" />
    </svg>
  );
}

function Phone() {
  return (
    <div className="relative mx-auto h-[780px] w-full max-w-[390px] overflow-hidden rounded-[2.75rem] bg-surface ring-1 ring-outline-variant">
      <div className="giya-scroll h-full overflow-y-auto pb-32">
        <div className="giya-glass giya-glass-bar sticky top-0 z-20 flex items-center justify-between px-5 pb-2.5 pt-4">
          <span className="flex items-center gap-2 text-on-surface">
            <Mark mark={MARKS[1]} className="size-6 text-primary" />
            <span className="text-title-m lowercase tracking-[-0.02em]">giya</span>
          </span>
          <button type="button" aria-label="Notifications, 2 unread" className="relative flex size-11 items-center justify-center rounded-full text-on-surface outline-none focus-visible:outline-2 focus-visible:outline-primary">
            <Icon name="bell" />
            <span aria-hidden className="absolute right-2.5 top-2.5 size-2 rounded-full bg-primary" />
          </button>
        </div>

        <div className="px-5 pt-5">
          <h1 className="text-[2rem] font-bold leading-9 tracking-[-0.025em] text-on-surface">Magandang hapon, Christian</h1>
          <p className="mt-1.5 text-body-l tabular-nums text-on-surface-variant">2,480 points across 3 shops</p>

          <section className="mt-6" aria-label="Your passes">
            <PassStack passes={PASSES} />
          </section>

          <section className="mt-9">
            <h2 className="text-title-l text-on-surface">Offers near your points</h2>
            <div className="giya-scroll -mx-5 mt-3 flex snap-x gap-3 overflow-x-auto px-5">
              {OFFERS.map((offer) => (
                <article key={offer.id} className={cn("flex h-36 w-60 shrink-0 snap-start flex-col justify-between rounded-2xl p-4", offer.className)}>
                  <h3 className="text-title-l tracking-[-0.015em]">{offer.title}</h3>
                  <p className="text-body-s">
                    {offer.shop} · {offer.ends}
                  </p>
                </article>
              ))}
            </div>
          </section>

          <section className="mt-9">
            <h2 className="text-title-l text-on-surface">Shops on Giya</h2>
            <ul className="mt-3 overflow-hidden rounded-2xl bg-surface-container-lowest">
              {SHOPS.map((shop, index) => (
                <li key={shop.id} className={cn(index > 0 && "border-t border-outline-variant")}>
                  <button type="button" className="flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left outline-none focus-visible:bg-surface-container">
                    <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-full bg-surface-container text-title-m text-on-surface">
                      {shop.name.charAt(0)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-title-m text-on-surface">{shop.name}</span>
                      <span className="block truncate text-body-m text-on-surface-variant">{shop.detail}</span>
                    </span>
                    <Icon name="chevron" className="size-5 shrink-0 text-on-surface-variant" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>

      <nav aria-label="Main" className="giya-glass absolute inset-x-3 bottom-3 z-30 flex items-center justify-between rounded-full px-2 py-1.5">
        <TabItem glyph="home" label="Home" active />
        <TabItem glyph="walletTab" label="Wallet" />
        <button type="button" aria-label="Scan receipt" className="giya-scan flex size-14 shrink-0 items-center justify-center rounded-full bg-primary text-on-primary outline-none transition-transform duration-200 ease-standard active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
          <Icon name="scan" className="size-7" />
        </button>
        <TabItem glyph="gift" label="Rewards" />
        <TabItem glyph="person" label="Profile" />
      </nav>
    </div>
  );
}

function TabItem({ glyph, label, active = false }: { glyph: keyof typeof ICON; label: string; active?: boolean }) {
  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex h-14 min-w-16 flex-col items-center justify-center gap-0.5 rounded-full px-2 outline-none focus-visible:outline-2 focus-visible:outline-primary",
        active ? "bg-on-surface/8 text-primary" : "text-on-surface-variant",
      )}
    >
      <Icon name={glyph} />
      <span className={cn("text-label-s", active && "font-semibold")}>{label}</span>
    </button>
  );
}

export default function DesignNextPage() {
  if (!isDesignRouteEnabled(process.env.NODE_ENV)) {
    notFound();
  }

  return (
    <main className="giya-next min-h-dvh">
      <div className="mx-auto grid max-w-6xl grid-cols-[minmax(0,1fr)] gap-x-16 gap-y-12 px-4 py-10 lg:grid-cols-[390px_1fr] lg:px-8">
        <div>
          <Phone />
          <p className="mt-3 text-center text-body-s text-on-surface-variant">Sample data. Tap a pass strip to bring it forward; scroll to see the glass.</p>
        </div>

        <div className="min-w-0 space-y-12">
          <header className="flex items-start justify-between gap-4">
            <div>
              <h1 className="text-headline-l tracking-[-0.02em] text-on-surface">Giya, next direction</h1>
              <p className="mt-2 max-w-[60ch] text-body-l text-on-surface-variant">
                Glass for the chrome that floats, opaque cards for content, coral alone for the brand. Token names stay the same, so screens adopt it without being rewritten.
              </p>
            </div>
            <ThemeToggle />
          </header>

          <section>
            <h2 className="text-title-l text-on-surface">Compass-G, refined</h2>
            <p className="mt-1 max-w-[60ch] text-body-m text-on-surface-variant">Each option is shown as the app icon, on a surface, and at 20 pixels, where the mark has to survive.</p>
            <ul className="mt-5 grid gap-4 sm:grid-cols-3">
              {MARKS.map((mark) => (
                <li key={mark.id} className="rounded-2xl bg-surface-container-lowest p-5">
                  <div className="flex items-end gap-4">
                    <span className="flex size-20 items-center justify-center rounded-[1.4rem] bg-primary text-on-primary">
                      <Mark mark={mark} className="size-12" />
                    </span>
                    <Mark mark={mark} className="size-10 text-on-surface" />
                    <Mark mark={mark} className="size-5 text-on-surface" />
                  </div>
                  <h3 className="mt-4 text-title-m text-on-surface">{mark.name}</h3>
                  <p className="mt-1 text-body-m text-on-surface-variant">{mark.note}</p>
                </li>
              ))}
            </ul>
          </section>

          <section>
            <h2 className="text-title-l text-on-surface">What changes</h2>
            <dl className="mt-4 divide-y divide-outline-variant overflow-hidden rounded-2xl bg-surface-container-lowest">
              {[
                ["Surfaces", "Tonal Material tiers become a neutral grouped ground with white cards and hairline-separated lists."],
                ["Chrome", "The tab bar and top bar float as glass over scrolling content. Glass is never used for content."],
                ["Colour", "Coral is the only brand colour in the consumer app. Mango stays reward language; teal moves to the business portal."],
                ["Balances", "The total-points tile becomes a pass per shop, each saying how far the next reward is."],
                ["Type", "Still Geist. Large bold titles with tight tracking; points in tabular figures."],
                ["Icons", "Material Symbols give way to one rounded stroke set on the new chrome."],
              ].map(([term, detail]) => (
                <div key={term} className="grid gap-1 px-5 py-4 sm:grid-cols-[7rem_1fr] sm:gap-4">
                  <dt className="text-title-m text-on-surface">{term}</dt>
                  <dd className="max-w-[62ch] text-body-m text-on-surface-variant">{detail}</dd>
                </div>
              ))}
            </dl>
          </section>
        </div>
      </div>
    </main>
  );
}
