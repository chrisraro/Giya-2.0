"use client";

import { useState } from "react";
import { MotionConfig, motion } from "motion/react";

import { cn } from "@/lib/utils";

export interface Pass {
  id: string;
  shop: string;
  points: number;
  rewardName: string;
  rewardAt: number;
  tone: "coral" | "teal" | "ink";
}

// Sanctioned X / on-X pairs only (doc 16 colour rule 2).
const TONE: Record<Pass["tone"], string> = {
  coral: "bg-primary text-on-primary",
  teal: "bg-secondary text-on-secondary",
  ink: "bg-inverse-surface text-inverse-on-surface",
};

/**
 * Balances as a stack of passes: every shop shows its name and points on a
 * visible strip, and the front pass opens to say how far the next reward is.
 * Tapping a strip brings that pass to the front.
 *
 * The reorder is the one place this screen uses spring physics. `layout`
 * animates position only, and `reducedMotion="user"` makes it an instant swap
 * for anyone who asked for less motion, so nothing has to be remembered per
 * animation (doc 16: reduced motion is structural).
 */
export function PassStack({ passes }: { passes: readonly Pass[] }) {
  const [order, setOrder] = useState(() => passes.map((pass) => pass.id));
  const stacked = order
    .map((id) => passes.find((pass) => pass.id === id))
    .filter((pass): pass is Pass => pass !== undefined);

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex flex-col">
        {stacked.map((pass, index) => {
          const front = index === stacked.length - 1;
          const remaining = Math.max(pass.rewardAt - pass.points, 0);
          const progress = Math.min(pass.points / pass.rewardAt, 1);
          return (
            <motion.button
              key={pass.id}
              layout
              type="button"
              aria-pressed={front}
              onClick={() =>
                setOrder((current) => [...current.filter((id) => id !== pass.id), pass.id])
              }
              transition={{ type: "spring", stiffness: 420, damping: 36 }}
              style={{ zIndex: index }}
              className={cn(
                "giya-pass relative block h-48 w-full rounded-2xl p-4 text-left",
                "outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-on-surface",
                index > 0 && "-mt-34",
                TONE[pass.tone],
              )}
            >
              <span className="flex items-baseline justify-between gap-3">
                <span className="truncate text-title-m">{pass.shop}</span>
                <span className="shrink-0 text-title-m tabular-nums">
                  {pass.points.toLocaleString("en-PH")} pts
                </span>
              </span>

              <span className="mt-9 block text-headline-s tracking-[-0.02em]">
                {remaining === 0 ? `${pass.rewardName} is ready` : pass.rewardName}
              </span>
              <span className="mt-3 block h-1.5 overflow-hidden rounded-full bg-current/25">
                <span
                  className="block h-full rounded-full bg-current"
                  style={{ width: `${Math.round(progress * 100)}%` }}
                />
              </span>
              <span className="mt-2 block text-body-m tabular-nums opacity-90">
                {remaining === 0
                  ? "Claim it at the counter"
                  : `${remaining.toLocaleString("en-PH")} points to go`}
              </span>
            </motion.button>
          );
        })}
      </div>
    </MotionConfig>
  );
}
