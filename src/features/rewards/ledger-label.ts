// ===========================================================================
// What a `points_transactions.type` is called in the consumer's wallet.
//
// PURE. The wallet used to print the raw type ("adjust", "referral_bonus"),
// which was tolerable while only earns and redeems existed. A manual
// adjustment (doc 35 section 8, written by `admin_adjust_points`, 0086) is the
// first entry a consumer did not cause themselves, so it has to say which way
// it went in words. The reason an admin typed is deliberately NOT shown: it is
// an internal audit note and is not selected by the wallet's reader at all.
// ===========================================================================

const LABELS: Record<string, string> = {
  earn: "Earned",
  redeem: "Redeemed",
  expire: "Expired",
  clawback: "Reversed",
  reversal: "Refunded",
  referral_bonus: "Referral bonus",
};

/** `points` is the signed ledger amount; only `adjust` needs it. */
export function ledgerTypeLabel(type: string, points: number): string {
  if (type === "adjust") return points > 0 ? "Points added" : "Points removed";
  const known = LABELS[type];
  if (known !== undefined) return known;
  const words = type.replace(/_/g, " ").trim();
  return words.length === 0 ? "Points" : words.charAt(0).toUpperCase() + words.slice(1);
}
