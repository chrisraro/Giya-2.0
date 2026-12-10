import { describe, expect, it } from "vitest";

import {
  NOTIFICATION_KINDS,
  NOTIFICATION_KIND_REGISTRY,
  isNotificationKind,
  kindEmails,
  kindPushes,
  notificationKindEntry,
  notificationRoute,
} from "./kinds";
import type { NotificationKind } from "./kinds";

// The kind registry. Small file, three properties worth pinning:
//   1. it matches the database's check constraint,
//   2. Mango stays rewards language,
//   3. the stored deep link cannot become an open redirect.

/**
 * The exact value list in the database's `notifications_kind_check`
 * constraint, transcribed: the five 0026_notifications.sql originally shipped
 * plus `campaign_budget_exhausted` (0040, task 1.2) and `points_expiring`
 * (0044, task 1.3). The migration is the enforcement and this array is the
 * alarm: a kind added to one and not the other means either a 23514 on a real
 * event or a dead constant, and both are silent until someone scans a receipt,
 * a campaign runs out of budget, or a consumer's points near expiry.
 */
const DATABASE_KINDS = [
  "points_awarded",
  "receipt_rejected",
  "receipt_in_review",
  "reward_claimed",
  "reward_expiring",
  "campaign_budget_exhausted",
  "points_expiring",
  // 0091, email marketing sends.
  "campaign_push",
];

describe("the kind list matches the database", () => {
  it("CRITICAL: is exactly the database's notifications_kind_check constraint (0026 + 0040)", () => {
    expect([...NOTIFICATION_KINDS].sort()).toEqual([...DATABASE_KINDS].sort());
  });

  it("has a registry entry for every kind, so no row can render blank", () => {
    for (const kind of NOTIFICATION_KINDS) {
      expect(NOTIFICATION_KIND_REGISTRY[kind]).toBeDefined();
      expect(NOTIFICATION_KIND_REGISTRY[kind].icon.length).toBeGreaterThan(0);
    }
  });

  it("recognises its own kinds and nothing else", () => {
    for (const kind of NOTIFICATION_KINDS) {
      expect(isNotificationKind(kind)).toBe(true);
    }
    expect(isNotificationKind("birthday_greeting")).toBe(false);
    expect(isNotificationKind("")).toBe(false);
  });

  it("falls back rather than failing for a kind a newer deploy wrote", () => {
    const entry = notificationKindEntry("announcement");
    expect(entry.icon).toBe("notifications");
    expect(entry.tone).toBe("neutral");
  });
});

describe("Mango is rewards language (doc 16)", () => {
  /** The tones this app renders with tertiary tokens. */
  const MANGO_TONES = ["reward"];

  it("CRITICAL: receipt_rejected never wears the reward tone", () => {
    expect(MANGO_TONES).not.toContain(NOTIFICATION_KIND_REGISTRY.receipt_rejected.tone);
  });

  it("CRITICAL: no outcome that is not a reward wears it either", () => {
    const notRewards: NotificationKind[] = [
      "receipt_rejected",
      "receipt_in_review",
      "reward_expiring",
      "campaign_budget_exhausted",
      "points_expiring",
    ];
    for (const kind of notRewards) {
      expect(
        MANGO_TONES,
        `${kind} must not use the Mango (reward) tone`,
      ).not.toContain(NOTIFICATION_KIND_REGISTRY[kind].tone);
    }
  });

  it("does reach the two kinds that are genuinely rewards language", () => {
    expect(NOTIFICATION_KIND_REGISTRY.points_awarded.tone).toBe("reward");
    expect(NOTIFICATION_KIND_REGISTRY.reward_claimed.tone).toBe("reward");
  });
});

describe("transactional and marketing kinds", () => {
  // Doc 30 section 5.4/5.5: marketing kinds need marketing_opt_in, and a
  // transactional in_app row ignores toggles. campaign_push (0091) is the first
  // `false`, and it arrived with the preference check: the worker re-reads
  // marketing_opt_in at send time (src/workers/notify/marketing.test.ts).
  it("classes exactly one kind as marketing, so no preference gate is silently skipped", () => {
    const marketing = NOTIFICATION_KINDS.filter(
      (kind) => !NOTIFICATION_KIND_REGISTRY[kind].transactional,
    );
    expect(marketing).toEqual(["campaign_push"]);
  });
});

// ===========================================================================
// Channels
// ===========================================================================
//
// The email list is one item long and the registry argues each inclusion and
// each exclusion at length. These tests pin the OUTCOME of that argument,
// because the argument lives in a comment and a comment does not fail a build.
//
// The bar, restated: an email is the only channel here that persists somewhere
// the reader did not choose. It sits in an inbox, it is searchable, it is
// forwarded, and it cannot be recalled. It is far easier to add a kind to this
// list than to un-send what it sent.

describe("channels", () => {
  it("delivers every transactional kind to the inbox, which is the guaranteed channel", () => {
    for (const kind of NOTIFICATION_KINDS) {
      if (!NOTIFICATION_KIND_REGISTRY[kind].transactional) continue;
      expect(NOTIFICATION_KIND_REGISTRY[kind].channels).toContain("in_app");
    }
  });

  // The consent a marketing send rides on is for EMAIL ("Marketing emails from
  // shops you visit"). An inbox copy would be a channel nobody agreed to.
  it("CRITICAL: sends marketing by email only, never to the inbox", () => {
    expect(NOTIFICATION_KIND_REGISTRY.campaign_push.channels).toEqual(["email"]);
  });

  it("emails exactly three transactional kinds: the rejection the consumer must act on, the budget alert the owner must act on, and the expiry warning the consumer must act on before its deadline", () => {
    const emailing = NOTIFICATION_KINDS.filter(
      (kind) => kindEmails(kind) && NOTIFICATION_KIND_REGISTRY[kind].transactional,
    );
    expect([...emailing].sort()).toEqual([
      "campaign_budget_exhausted",
      "points_expiring",
      "receipt_rejected",
    ]);
  });

  it("does not email the good news, which the consumer opens the app for anyway", () => {
    expect(kindEmails("points_awarded")).toBe(false);
    expect(kindEmails("reward_claimed")).toBe(false);
  });

  it("does not email a receipt routed to a human, which is not actionable", () => {
    expect(kindEmails("receipt_in_review")).toBe(false);
  });

  // PUSH (doc 41 section 5, 2026-12-10 amendment). A push lands on a lock
  // screen, uninvited, so the list is the outcomes a consumer is WAITING on and
  // nothing else. Pinned as an exact list: adding a kind is a decision, not a
  // side effect.
  it("CRITICAL: pushes exactly the two receipt outcomes a consumer is waiting on", () => {
    const pushing = NOTIFICATION_KINDS.filter((kind) => kindPushes(kind));
    expect([...pushing].sort()).toEqual(["points_awarded", "receipt_rejected"]);
  });

  it("CRITICAL: never pushes a marketing kind", () => {
    for (const kind of NOTIFICATION_KINDS) {
      if (NOTIFICATION_KIND_REGISTRY[kind].transactional) continue;
      expect(kindPushes(kind), kind).toBe(false);
    }
  });

  it("CRITICAL: every push kind also has an inbox row, so nothing exists only as a push", () => {
    for (const kind of NOTIFICATION_KINDS) {
      if (!kindPushes(kind)) continue;
      expect(NOTIFICATION_KIND_REGISTRY[kind].channels).toContain("in_app");
    }
  });

  // `points_expiring` is raised by pg_cron in SQL (0044/0046), which cannot
  // enqueue a job, so a push listed for it would be a row nothing sends - the
  // same gap its email channel already has (supabase/README.md).
  it("does not push points_expiring until something can enqueue its SQL-raised rows", () => {
    expect(kindPushes("points_expiring")).toBe(false);
  });

  it("never pushes a kind this build does not know", () => {
    expect(kindPushes("a_kind_from_the_future")).toBe(false);
  });

  // The fallback for "I do not know what this is" must never be "send it to
  // their inbox anyway".
  it("never emails a kind this build does not know", () => {
    expect(kindEmails("birthday_greeting")).toBe(false);
    expect(notificationKindEntry("birthday_greeting").channels).toEqual(["in_app"]);
  });
});

describe("notificationRoute", () => {
  it("reads an app-relative route out of the data payload", () => {
    expect(notificationRoute({ route: "/scan/abc", params: { receipt_id: "abc" } })).toBe(
      "/scan/abc",
    );
  });

  it("CRITICAL: refuses a protocol-relative route, which is an off-site redirect", () => {
    expect(notificationRoute({ route: "//evil.example/steal" })).toBeNull();
  });

  it("CRITICAL: refuses an absolute URL", () => {
    expect(notificationRoute({ route: "https://evil.example/steal" })).toBeNull();
    expect(notificationRoute({ route: "javascript:alert(1)" })).toBeNull();
  });

  it("refuses a relative path with no leading slash", () => {
    expect(notificationRoute({ route: "scan/abc" })).toBeNull();
  });

  it("answers null for every shape that is not a route", () => {
    expect(notificationRoute({})).toBeNull();
    expect(notificationRoute({ route: 12 })).toBeNull();
    expect(notificationRoute(null)).toBeNull();
    expect(notificationRoute("/scan/abc")).toBeNull();
    expect(notificationRoute([{ route: "/scan/abc" }])).toBeNull();
    expect(notificationRoute(undefined)).toBeNull();
  });
});
