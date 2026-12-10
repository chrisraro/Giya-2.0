import { describe, expect, it } from "vitest";

import { ledgerTypeLabel } from "./ledger-label";

describe("ledgerTypeLabel", () => {
  it("names an admin or staff adjustment by its direction, not by the raw type", () => {
    expect(ledgerTypeLabel("adjust", 150)).toBe("Points added");
    expect(ledgerTypeLabel("adjust", -150)).toBe("Points removed");
  });

  it("gives every ledger type a plain label", () => {
    expect(ledgerTypeLabel("earn", 10)).toBe("Earned");
    expect(ledgerTypeLabel("redeem", -10)).toBe("Redeemed");
    expect(ledgerTypeLabel("expire", -10)).toBe("Expired");
    expect(ledgerTypeLabel("clawback", -10)).toBe("Reversed");
    expect(ledgerTypeLabel("reversal", 10)).toBe("Refunded");
    expect(ledgerTypeLabel("referral_bonus", 10)).toBe("Referral bonus");
  });

  it("falls back to a readable form of a type it does not know", () => {
    expect(ledgerTypeLabel("loyalty_gift", 5)).toBe("Loyalty gift");
  });
});
