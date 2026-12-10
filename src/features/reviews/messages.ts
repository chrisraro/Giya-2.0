import type { ReviewBlockReason } from "./types";

/**
 * One sentence per reason a signed-in consumer cannot write a review, shown on
 * /b/[slug] in place of the "Write a review" control. The reasons themselves
 * come from the database (0090 `private.review_block_reason`); this is only
 * the wording. No "server-only": the section that renders it is also rendered
 * in component tests.
 */
export const BLOCK_REASON_MESSAGES: Record<ReviewBlockReason, string> = {
  NO_RECEIPT: "You can review this shop after your first approved receipt here.",
  SUSPENDED: "Your account is suspended, so you cannot post or edit a review.",
  OWN_BUSINESS: "You are on this shop's team, so you cannot review it.",
  NOT_A_CONSUMER: "This account cannot post reviews.",
  BUSINESS_NOT_FOUND: "This shop is not open for reviews right now.",
  WINDOW_CLOSED:
    "You first reviewed this shop more than 30 days ago and deleted that review, so you cannot post another one here.",
};
