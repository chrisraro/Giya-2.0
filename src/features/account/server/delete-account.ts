import "server-only";

import { DELETE_CONFIRMATION_WORD, isDeleteConfirmation } from "../confirmation";

// Delete my account - doc 15 "Privacy (RA 10173)": "delete-my-account (soft
// delete + ... purge of PII, ledger rows anonymized not deleted - financial
// integrity)", and golden rules 3, 6 and 7 of docs/README.md.
//
// =============================================================================
// WHY THIS IS AN ANONYMIZATION AND NOT A ROW DELETE
// =============================================================================
// The design is read off the foreign keys, not chosen:
//
//   auth.users  <-  profiles.id            ON DELETE CASCADE   (0002)
//   profiles    <-  consumers.id           ON DELETE CASCADE   (0002)
//   consumers   <-  points_transactions    NO cascade          (0012)
//   consumers   <-  reward_claims, receipts, fraud_signals     NO cascade
//   profiles    <-  audit_logs.actor_id    NO cascade          (0022)
//
// Deleting the auth user would cascade into `profiles` and `consumers` and then
// hit the ledger. Postgres would refuse it (23503) - and if it ever stopped
// refusing, an append-only financial record would be the thing that went. So
// THE AUTH USER IS NEVER DELETED. 0022's header says the same thing from the
// other side: account deletion "is a soft delete plus a PII purge ... never a
// row removal".
//
// What happens instead, in this order:
//
//   1. refuse   a platform admin or active business staff. Their identity is
//               load-bearing for somebody else's records (an owner row, an
//               audit trail); they hand that over first.
//   2. audit    one `audit_logs` row, actor_kind 'user'. FIRST among the writes
//               and a hard gate, for the reason given at `writeAudit` below.
//   2b. photos  remove the receipt IMAGES from the private `receipts` bucket.
//               A hard gate, and deliberately before anything irreversible:
//               see "WHY THE PHOTOS GO FIRST" below.
//   3. blank    the profile's personal columns and stamp `deleted_at`; reset the
//               consumer row's city and consents.
//   4. remove   the rows that are the user's own and nobody else's record:
//               devices, favorites, notifications; and the avatar object, which
//               sits in a PUBLIC bucket. Their REVIEWS are taken down here too
//               (soft-deleted, comment blanked): a review is the user's own
//               words shown in public under their first name, and free text
//               can say who they are. See `removeReviews`.
//   5. end      the login: scramble the auth email to a non-deliverable
//               placeholder, ban the auth user; then scrub what the admin API
//               cannot reach (auth.identities, sessions, refresh tokens, phone,
//               password hash - `anonymize_auth_user`, migration 0088); then
//               sign this session out.
//
// WHAT IS KEPT, DELIBERATELY:
//   * points_transactions - never touched. Not read, not written. The service
//     is not even handed a function that could (delete-account.test.ts pins it).
//   * receipts, reward_claims, loyalty_cards, business_customers - a business's
//     records of what happened in its shop. They keep a consumer id that now
//     resolves to a profile with no name. The receipt ROW stays whole,
//     including its hashes, which are what duplicate detection compares
//     (doc 37), and its `image_path`, which is `not null` and now names an
//     object that is gone; both review queues already render a receipt whose
//     image cannot be signed.
//   * user_consents - 0002: "Consent records are immutable: no update or delete
//     policies". The proof that somebody agreed to the terms has to outlive the
//     account it was given for.
//
// WHY THE PHOTOS GO FIRST, AND AS A HARD STEP.
// Doc 24 keeps receipt ROWS as evidence ("never removes rows"); no doc gives a
// retention rule for the image, and a photo of a receipt can carry a name, a
// card's last digits and a loyalty number. So they are removed.
// Every other cleanup in step 4 is a soft failure, reported as a leftover while
// the run carries on. The photos are not, for two reasons. They are the most
// personal thing left, so "deleted, except the photos" is the one partial
// outcome that must not be reported as success. And at step 2b nothing
// irreversible has happened: stopping there leaves a whole, signed-in account
// that is told the deletion did not finish and can press the button again (the
// step is idempotent - it removes whatever is still under the prefix). Run
// after the profile is blanked, the same failure would leave an anonymized
// account that nobody can retry for.
//
// WHEN `anonymize_auth_user` DOES NOT EXIST YET. The code ships before 0088 is
// applied. A missing function is not a failed deletion: everything this file
// can do is done, the result says `identityScrub: "skipped"`, it is logged, and
// 0088's own backfill scrubs every account deleted in the gap.
//
// Every side effect is an injected function. That is what lets the order and
// the refusals be tested without a database, and it keeps the service-role
// client - which this needs, because `deleted_at` and `birth_date` are outside
// 0021's self-update fence - out of this file entirely. The wiring lives in
// ./delete-account-deps.ts.

// Re-exported so callers and tests of the service have one import; the word
// itself lives in ../confirmation.ts because the form needs it too.
export { DELETE_CONFIRMATION_WORD };

/**
 * `profiles.display_name` is `not null` with a 1..80 length check (0002), so it
 * cannot be nulled. This is what a business sees where the name used to be.
 */
export const DELETED_DISPLAY_NAME = "Deleted user";

/**
 * Written BEFORE the irreversible steps, so it is named for what is true at
 * that moment: the request was made and passed every gate. Completion is
 * `profiles.deleted_at`. Calling it `account.deleted` would have the security
 * record assert an outcome that a later step can still fail to reach.
 */
export const ACCOUNT_DELETION_AUDIT_ACTION = "account.deletion_requested";

export type StepResult = { ok: true } | { ok: false; detail: string };

export type IdentityScrubResult =
  | { status: "done" }
  | { status: "unavailable" }
  | { status: "failed"; detail: string };

export type BlockersResult =
  | { ok: true; isPlatformAdmin: boolean; activeStaffBusinessCount: number }
  | { ok: false };

export interface AccountDeletionAuditRow {
  actorId: string;
  actorKind: "user";
  actorRole: "consumer";
  action: string;
  entityType: "profiles";
  entityId: string;
  /** PII-minimized (doc 15): the timestamp and nothing about the person. */
  after: { deleted_at: string };
}

export interface DeleteAccountDeps {
  /** Is this user an active platform admin, or active staff anywhere? */
  loadBlockers(userId: string): Promise<BlockersResult>;
  /** Read before the profile is blanked, so the object can be removed after. */
  readAvatarUrl(userId: string): Promise<{ ok: true; avatarUrl: string | null } | { ok: false }>;
  writeAudit(row: AccountDeletionAuditRow): Promise<StepResult>;
  anonymizeProfile(
    userId: string,
    values: { displayName: string; deletedAt: string },
  ): Promise<StepResult>;
  anonymizeConsumer(userId: string): Promise<StepResult>;
  deleteDevices(userId: string): Promise<StepResult>;
  /**
   * Remove every Web Push subscription (migration 0092), so no push can reach
   * a device after the account is gone. Hard delete: a subscription is a
   * delivery credential, not business data. A database without the table yet
   * is a success. The browser's own subscription is removed by the client
   * (src/features/pwa/account-purge.ts).
   */
  deletePushSubscriptions(userId: string): Promise<StepResult>;
  deleteFavorites(userId: string): Promise<StepResult>;
  /**
   * Take the user's reviews off every shop's page (migration 0090): stamp
   * `deleted_at` and blank the comment. The rows stay, as soft deletes do, and
   * the rating trigger recomputes each shop's average in the same statement.
   * A database without the reviews table yet is a success: there is nothing
   * to take down. If this step fails it is a leftover, and the public read
   * still shows "Former member" instead of a name for a deleted profile.
   */
  removeReviews(userId: string): Promise<StepResult>;
  deleteNotifications(userId: string): Promise<StepResult>;
  removeAvatarObject(publicUrl: string): Promise<StepResult>;
  /**
   * Every object under the user's prefix in the private `receipts` bucket.
   * Must be safe to repeat: a retry after a partial failure runs it again.
   */
  removeReceiptImages(userId: string): Promise<StepResult>;
  /** Scramble the email and ban. NEVER a delete - see the header. */
  disableAuthUser(userId: string): Promise<StepResult>;
  /**
   * The rest of the sign-in identity, through the 0088 RPC. `unavailable` is
   * the function not existing yet, which is a different fact from it failing.
   */
  anonymizeAuthUser(userId: string): Promise<IdentityScrubResult>;
  signOut(): Promise<void>;
  now(): Date;
  /** Detail goes to the log; the consumer only ever sees the copy below. */
  logFailure(step: string, detail: string): void;
}

export type DeleteAccountRefusal =
  | "CONFIRMATION_MISMATCH"
  | "IS_PLATFORM_ADMIN"
  | "IS_ACTIVE_STAFF"
  | "UNAVAILABLE"
  | "FAILED";

export type DeleteAccountResult =
  | {
      ok: true;
      /** Cleanup steps that failed after the point of no return. Logged. */
      leftovers: readonly string[];
      /**
       * `skipped`: the RPC is not deployed (0088 not applied yet), so the
       * identity rows are still there and the migration's backfill removes
       * them. `failed`: it exists and errored. Either way "auth_identity" is
       * also in `leftovers`.
       */
      identityScrub: "done" | "skipped" | "failed";
    }
  | { ok: false; code: DeleteAccountRefusal; message: string };

export const DELETE_ACCOUNT_MESSAGES: Record<DeleteAccountRefusal, string> = {
  CONFIRMATION_MISMATCH: `Type ${DELETE_CONFIRMATION_WORD} to confirm.`,
  IS_PLATFORM_ADMIN:
    "This account is a Giya administrator account, so it cannot be deleted here. Ask another administrator to remove your admin access first.",
  IS_ACTIVE_STAFF:
    "This account is on the team of a business, so it cannot be deleted yet. Ask the business owner to remove you from the team, or transfer or close the business if you own it, then try again.",
  UNAVAILABLE: "We could not check your account just now, so nothing was deleted. Please try again.",
  FAILED:
    "We could not finish deleting your account. You are still signed in; please try again, or email teamocsph@gmail.com and we will complete it for you.",
};

function refuse(code: DeleteAccountRefusal): DeleteAccountResult {
  return { ok: false, code, message: DELETE_ACCOUNT_MESSAGES[code] };
}

export async function deleteAccount(
  deps: DeleteAccountDeps,
  input: { userId: string; confirmation: string },
): Promise<DeleteAccountResult> {
  const { userId } = input;

  // Checked here and not only in the form: a server action is a public
  // endpoint, and "the button was disabled" is not a control.
  if (!isDeleteConfirmation(input.confirmation)) {
    return refuse("CONFIRMATION_MISMATCH");
  }

  // --- 1. refusals ----------------------------------------------------------
  // Unknown is not "not staff". A failed read refuses: anonymizing the sole
  // owner of a live business because a query timed out is not recoverable.
  const blockers = await deps.loadBlockers(userId);
  if (!blockers.ok) return refuse("UNAVAILABLE");
  if (blockers.isPlatformAdmin) return refuse("IS_PLATFORM_ADMIN");
  if (blockers.activeStaffBusinessCount > 0) return refuse("IS_ACTIVE_STAFF");

  const avatar = await deps.readAvatarUrl(userId);
  if (!avatar.ok) return refuse("UNAVAILABLE");

  const deletedAt = deps.now().toISOString();

  // --- 2. audit -------------------------------------------------------------
  // Everywhere else in this codebase the rule is write, then audit, and revert
  // the write if the audit fails. Nothing below can be reverted - a blanked
  // name is gone - so the only way to keep golden rule 6 ("audit everything")
  // is to make the record the gate: no audit row, no deletion.
  const audit = await deps.writeAudit({
    actorId: userId,
    actorKind: "user",
    actorRole: "consumer",
    action: ACCOUNT_DELETION_AUDIT_ACTION,
    entityType: "profiles",
    entityId: userId,
    after: { deleted_at: deletedAt },
  });
  if (!audit.ok) {
    deps.logFailure("audit", audit.detail);
    return refuse("FAILED");
  }

  // --- 2b. receipt photos ---------------------------------------------------
  // Hard failure, before anything irreversible. See the header.
  const photos = await deps.removeReceiptImages(userId);
  if (!photos.ok) {
    deps.logFailure("receipt_images", photos.detail);
    return refuse("FAILED");
  }

  // --- 3. blank the personal columns ---------------------------------------
  // Hard failures: if either does not land, stop while the caller is still
  // signed in and can press the button again. Both are idempotent.
  const profile = await deps.anonymizeProfile(userId, {
    displayName: DELETED_DISPLAY_NAME,
    deletedAt,
  });
  if (!profile.ok) {
    deps.logFailure("profile", profile.detail);
    return refuse("FAILED");
  }

  const consumer = await deps.anonymizeConsumer(userId);
  if (!consumer.ok) {
    deps.logFailure("consumer", consumer.detail);
    return refuse("FAILED");
  }

  // --- 4. remove the disposable rows ---------------------------------------
  // SOFT failures, on purpose. The personal columns are already blank, so the
  // worse outcome from here is not an undeleted notification - it is a working
  // login on an anonymized account. Each failure is logged and named in
  // `leftovers`, and the run carries on to the step that ends the login.
  const leftovers: string[] = [];
  const cleanup = async (name: string, run: () => Promise<StepResult>): Promise<void> => {
    const result = await run();
    if (!result.ok) {
      deps.logFailure(name, result.detail);
      leftovers.push(name);
    }
  };

  await cleanup("devices", () => deps.deleteDevices(userId));
  await cleanup("push_subscriptions", () => deps.deletePushSubscriptions(userId));
  await cleanup("favorites", () => deps.deleteFavorites(userId));
  await cleanup("reviews", () => deps.removeReviews(userId));
  await cleanup("notifications", () => deps.deleteNotifications(userId));
  // Row first, object second - the ordering rule of identity/actions.ts. The
  // bucket is public and CDN-served, so "deleted" has to mean the face is gone.
  const avatarUrl = avatar.avatarUrl;
  if (avatarUrl !== null) {
    await cleanup("avatar_object", () => deps.removeAvatarObject(avatarUrl));
  }

  // --- 5. end the login -----------------------------------------------------
  const disabled = await deps.disableAuthUser(userId);
  if (!disabled.ok) {
    deps.logFailure("auth_user", disabled.detail);
    // NOT signed out: the session is the only way this person can retry.
    return refuse("FAILED");
  }

  // The login is banned and re-addressed; now remove what the admin API could
  // not reach. Soft, like step 4 and for the same reason: the account is
  // already anonymized and locked, so the worse outcome from here is a session
  // kept alive over it, not an identity row an operator can still sweep.
  const scrub = await deps.anonymizeAuthUser(userId);
  let identityScrub: "done" | "skipped" | "failed" = "done";
  if (scrub.status === "unavailable") {
    identityScrub = "skipped";
    deps.logFailure(
      "auth_identity",
      "anonymize_auth_user is not deployed (migration 0088 not applied); its backfill will scrub this account",
    );
    leftovers.push("auth_identity");
  } else if (scrub.status === "failed") {
    identityScrub = "failed";
    deps.logFailure("auth_identity", scrub.detail);
    leftovers.push("auth_identity");
  }

  // Last, because it is the step that takes away the ability to retry.
  await deps.signOut();

  return { ok: true, leftovers, identityScrub };
}
