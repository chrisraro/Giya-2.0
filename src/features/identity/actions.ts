"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  toOpeningHoursEntries,
  type WizardHoursInput,
} from "@/features/businesses/onboarding/wizard-hours";
import { updateBusinessOpeningHours } from "@/features/businesses/settings/server/repo";
import { toErrorMessage } from "@/lib/auth/error-message";
import { createClient } from "@/lib/supabase/server";

import {
  AVATARS_BUCKET,
  AVATAR_ACCEPTED_MIME_TYPES,
  AVATAR_CANONICAL_MIME_TYPE,
  AVATAR_MAX_UPLOAD_BYTES,
  newAvatarObjectPath,
  objectPathFromPublicUrl,
  oversizePhotoMessage,
} from "./avatar";
import { LEGAL_ACCEPTANCE_METADATA_KEY, isConsentColumn, type ConsentColumn } from "./consents";
import {
  CONSENT_SAVE_FAILED,
  DEVICE_REMOVE_FAILED,
  GENERIC_FAILURE,
  PHOTO_REMOVE_FAILED,
  PHOTO_SAVE_FAILED,
  PROFILE_SAVE_FAILED,
} from "./messages";
import { profileEditSchema, type ProfileEditInput } from "./profile-schema";
import { canonicalizeAvatarImage, sniffImageFormat } from "./server/avatar-image";
import { deleteDevice, registerDevice } from "./server/devices";
import {
  insertLegalAcceptance,
  requestIp,
  settleLegalAcceptance,
} from "./server/legal-acceptance";

export type ActionResult = { ok: true } | { ok: false; message: string };

/**
 * The avatar actions hand the resulting URL back rather than just "ok", so the
 * edit form can show the new photo immediately instead of guessing at it or
 * waiting for a server round trip to re-deliver its own props. `null` is the
 * result of a successful removal and is a real value, not a missing one.
 */
export type AvatarActionResult =
  | { ok: true; avatarUrl: string | null }
  | { ok: false; message: string };

// Typed as the failure ARM rather than as ActionResult, so it is assignable to
// every result union in this file (ActionResult and AvatarActionResult) instead
// of only the first one.
const NOT_SIGNED_IN: { ok: false; message: string } = {
  ok: false,
  message: "You need to be signed in to do that.",
};

/**
 * The screens these actions serve. Both are `force-dynamic`, so this is belt
 * rather than braces - but a stale render of a profile that says the old name
 * back at someone who just changed it is the exact thing that makes a save feel
 * like it did not happen.
 */
function revalidateProfileSurfaces(): void {
  revalidatePath("/profile");
  revalidatePath("/profile/edit");
}

/**
 * Log the infrastructure failure, return the consumer's sentence.
 *
 * The database's own message is never the return value. A Postgres or Storage
 * error reads `new row violates row-level security policy for table "objects"`
 * or names a check constraint; that is schema leakage and it is not something a
 * consumer can act on. The detail belongs in the log, where the person who can
 * act on it is looking - `toErrorMessage` normalises it there so a non-Error
 * rejection does not land as "[object Object]".
 *
 * Errors the consumer CAN act on - the name bounds, an unmatched city, an
 * oversized or undecodable photo - are authored inline at their call sites and
 * do not come through here. The split is deliberate: this function is for
 * failures that are ours, not theirs.
 */
function infrastructureFailure(scope: string, error: unknown, copy: string): string {
  console.error(`[identity] ${scope}`, toErrorMessage(error), error);
  return copy;
}

/**
 * Persists the consumer onboarding wizard's answers: resolves the chosen
 * city name to a `ref_cities.id` (an unrecognized name resolves to null and
 * the action still succeeds, matching doc 30's tolerant-write semantics),
 * then updates the caller's `consumers` row and stamps
 * `profiles.onboarded_at`.
 *
 * FIRST RUN ONLY. A profile whose `onboarded_at` is already set is left
 * exactly as it is. An existing account can land on the wizard again - Google
 * on /signup carries `next=/onboarding` and auth/callback follows it without
 * asking whether the account is new - and the wizard starts blank, so writing
 * its answers would put `city_id: null` over a saved city and reset the push
 * choice. /profile/edit and /profile/settings are where those change.
 */
export async function completeConsumerOnboarding({
  cityName,
  pushEnabled,
}: {
  cityName: string | null;
  pushEnabled: boolean;
}): Promise<ActionResult> {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NOT_SIGNED_IN;
  }

  const { data: profile, error: profileReadError } = await supabase
    .from("profiles")
    .select("onboarded_at")
    .eq("id", user.id)
    .maybeSingle();

  // Unknown is not "new": if the stamp cannot be read, writing anyway is the
  // overwrite this guard exists to prevent. The wizard stays put and retries.
  if (profileReadError) {
    return { ok: false, message: profileReadError.message };
  }

  if (profile?.onboarded_at) {
    return { ok: true };
  }

  let cityId: string | null = null;
  if (cityName) {
    const { data: city } = await supabase
      .from("ref_cities")
      .select("id")
      .ilike("name", cityName)
      .maybeSingle();
    cityId = city?.id ?? null;
  }

  const { error: consumerError } = await supabase
    .from("consumers")
    .update({ city_id: cityId, push_enabled: pushEnabled })
    .eq("id", user.id);

  if (consumerError) {
    return { ok: false, message: consumerError.message };
  }

  const { error: profileError } = await supabase
    .from("profiles")
    .update({ onboarded_at: new Date().toISOString() })
    .eq("id", user.id);

  if (profileError) {
    return { ok: false, message: profileError.message };
  }

  return { ok: true };
}

/**
 * Persists the `/profile/edit` form: `profiles.display_name` and
 * `consumers.city_id`.
 *
 * NO NEW COLUMN GRANTS WERE NEEDED FOR THIS.
 * 0021_consumer_selfupdate_column_fence.sql already grants `authenticated`
 * UPDATE on exactly `profiles.display_name, avatar_url, phone, locale,
 * onboarded_at, updated_by` and `consumers.city_id, marketing_opt_in,
 * push_enabled, email_enabled, gps_fraud_opt_in, updated_by`. It deliberately
 * withheld `scan_blocked_until`, `last_scan_at`, `lifetime_points_earned`,
 * `referral_code`, `referred_by`, `is_suspended` and the `birth_date` pair, and
 * this action writes none of them. The two columns below are inside the fence
 * that already exists.
 *
 * The Zod bounds come from profile-schema.ts, which mirrors the column's own
 * `char_length(display_name) between 1 and 80` check from 0002_identity.sql.
 * Validating here rather than only in the form is the point: a server action is
 * a public endpoint, and the browser is not the only thing that can call it.
 */
export async function saveConsumerProfile(input: ProfileEditInput): Promise<ActionResult> {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return NOT_SIGNED_IN;

  const parsed = profileEditSchema.safeParse(input);
  if (!parsed.success) {
    // `||` and not `??`: a Zod issue with an empty message is falsy but not
    // nullish, and `??` would let "" through to render as a blank alert. That
    // is the live bug toErrorMessage exists for; the same rule applies here.
    return { ok: false, message: parsed.error.issues[0]?.message || GENERIC_FAILURE };
  }

  const { displayName, cityName } = parsed.data;

  let cityId: string | null = null;
  if (cityName !== null) {
    const { data: city, error: cityError } = await supabase
      .from("ref_cities")
      .select("id")
      .ilike("name", cityName)
      .maybeSingle();

    if (cityError) {
      return {
        ok: false,
        message: infrastructureFailure("city lookup failed", cityError, PROFILE_SAVE_FAILED),
      };
    }

    // completeConsumerOnboarding tolerates an unknown city and stores null,
    // because onboarding must never be blocked by it. This surface is the
    // opposite: the consumer is here specifically to change something, and
    // quietly saving "no city" over the city they just picked would be a save
    // that reports success and did the wrong thing.
    if (!city) {
      return {
        ok: false,
        message: "We could not match that city. Pick one from the list and try again.",
      };
    }
    cityId = city.id;
  }

  const { error: profileError } = await supabase
    .from("profiles")
    .update({ display_name: displayName })
    .eq("id", user.id);

  if (profileError) {
    return {
      ok: false,
      message: infrastructureFailure("profiles update failed", profileError, PROFILE_SAVE_FAILED),
    };
  }

  const { error: consumerError } = await supabase
    .from("consumers")
    .update({ city_id: cityId })
    .eq("id", user.id);

  if (consumerError) {
    return {
      ok: false,
      message: infrastructureFailure("consumers update failed", consumerError, PROFILE_SAVE_FAILED),
    };
  }

  revalidateProfileSurfaces();
  return { ok: true };
}

/** The caller's current `profiles.avatar_url`, or null. */
async function readAvatarUrl(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
): Promise<string | null> {
  const { data } = await supabase
    .from("profiles")
    .select("avatar_url")
    .eq("id", userId)
    .maybeSingle();
  return data?.avatar_url ?? null;
}

/**
 * Deletes an object that is no longer pointed at, best effort.
 *
 * Best effort is deliberate and is the whole ordering rule of this file: the
 * row is repointed FIRST and the old object removed second, so a failure here
 * leaves an orphaned object rather than a profile pointing at a hole. An orphan
 * costs storage; a hole is a broken avatar on someone's own profile.
 */
async function discardAvatarObject(
  supabase: Awaited<ReturnType<typeof createClient>>,
  publicUrl: string | null,
): Promise<void> {
  const path = objectPathFromPublicUrl(publicUrl);
  if (path === null) return;

  const { error } = await supabase.storage.from(AVATARS_BUCKET).remove([path]);
  if (error) {
    // Logged, never surfaced. The row is already correct at this point; an
    // orphaned object is an operational problem, not something to tell the
    // consumer their save failed over.
    console.error("[identity] could not remove a replaced avatar object", error);
  }
}

/**
 * Uploads a new avatar and points `profiles.avatar_url` at it.
 *
 * Takes FormData because the payload is a file: React serializes a File across
 * the action boundary inside FormData and nowhere else.
 *
 * The bytes that reach the bucket are NOT the bytes the consumer picked. They
 * are re-encoded to a square JPEG first, which strips the EXIF GPS tag a phone
 * camera writes - and 0064's bucket is PUBLIC, so that step is load-bearing
 * rather than tidy. The declared Content-Type is not trusted for this: it is
 * whatever the browser put on the multipart part, so the format is decided by
 * sniffing magic bytes.
 *
 * The upload runs on the SESSION client, not the service role, on purpose.
 * `upload` needs `insert` on storage.objects, so 0064's owner-prefix policy is
 * evaluated against the caller: even if the path construction were wrong,
 * Postgres would refuse to write into another consumer's folder. The service
 * role would bypass exactly the fence that makes this safe.
 */
export async function saveConsumerAvatar(formData: FormData): Promise<AvatarActionResult> {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return NOT_SIGNED_IN;

  const file = formData.get("avatar");
  if (file === null || typeof file === "string" || file.size === 0) {
    return { ok: false, message: "Pick a photo first, then save." };
  }

  // The BACKSTOP, not the check a consumer meets. Next answers a Server Action
  // body past `experimental.serverActions.bodySizeLimit` with a 413 before this
  // function is entered, so for a browser caller the form's own check is the one
  // that produces this sentence. This one is for a caller that is not the form.
  if (file.size > AVATAR_MAX_UPLOAD_BYTES) {
    return { ok: false, message: oversizePhotoMessage() };
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (sniffImageFormat(bytes) === null) {
    return {
      ok: false,
      message: `Photos here can be ${AVATAR_ACCEPTED_MIME_TYPES.map(shortFormatName).join(", ")}.`,
    };
  }

  let canonical: Uint8Array;
  try {
    canonical = await canonicalizeAvatarImage(bytes);
  } catch (error) {
    console.error("[avatars] could not re-encode an upload", error);
    return { ok: false, message: "We could not read that photo. Try a different one." };
  }

  // Read the OLD url before anything is written, so the cleanup below knows what
  // it is replacing even if the update succeeds and the read would then return
  // the new value.
  const previousUrl = await readAvatarUrl(supabase, user.id);

  const objectPath = newAvatarObjectPath(user.id);
  const { error: uploadError } = await supabase.storage
    .from(AVATARS_BUCKET)
    .upload(objectPath, canonical, {
      contentType: AVATAR_CANONICAL_MIME_TYPE,
      upsert: false,
    });

  if (uploadError) {
    return {
      ok: false,
      message: infrastructureFailure("avatar upload failed", uploadError, PHOTO_SAVE_FAILED),
    };
  }

  const {
    data: { publicUrl },
  } = supabase.storage.from(AVATARS_BUCKET).getPublicUrl(objectPath);

  const { error: updateError } = await supabase
    .from("profiles")
    .update({ avatar_url: publicUrl })
    .eq("id", user.id);

  if (updateError) {
    // The object landed but nothing points at it. Remove it rather than leave a
    // public orphan behind a failed save: this is the one case where cleaning up
    // the NEW object is right, because the profile still points at the old one.
    await discardAvatarObject(supabase, publicUrl);
    return {
      ok: false,
      message: infrastructureFailure("avatar_url update failed", updateError, PHOTO_SAVE_FAILED),
    };
  }

  // Only now is the previous object unreferenced.
  await discardAvatarObject(supabase, previousUrl);

  revalidateProfileSurfaces();
  return { ok: true, avatarUrl: publicUrl };
}

/**
 * Clears `profiles.avatar_url` and removes the object behind it.
 *
 * Removing the object matters and is not optional tidiness: the bucket is
 * public and CDN-served, so a row cleared without a delete leaves a
 * permanently-fetchable copy of a face the consumer just took down. "Remove"
 * has to mean removed.
 *
 * Idempotent: removing an avatar that is not there succeeds and writes nothing.
 */
export async function removeConsumerAvatar(): Promise<AvatarActionResult> {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return NOT_SIGNED_IN;

  const previousUrl = await readAvatarUrl(supabase, user.id);
  if (previousUrl === null) {
    revalidateProfileSurfaces();
    return { ok: true, avatarUrl: null };
  }

  const { error } = await supabase
    .from("profiles")
    .update({ avatar_url: null })
    .eq("id", user.id);

  if (error) {
    return {
      ok: false,
      message: infrastructureFailure("avatar_url clear failed", error, PHOTO_REMOVE_FAILED),
    };
  }

  await discardAvatarObject(supabase, previousUrl);

  revalidateProfileSurfaces();
  return { ok: true, avatarUrl: null };
}

/**
 * Persists ONE consent toggle on `consumers`.
 *
 * ONE COLUMN PER CALL, not a bundle. The four consents are four separate
 * decisions - NPC Circular 2023-04 requires marketing consent in particular to
 * be freely given, specific and separate from any other consent - and a single
 * "save preferences" write would let one of them ride along with another. It
 * also makes the failure honest: when a write fails, exactly one control on the
 * screen has to revert, and the screen knows which one.
 *
 * NO NEW GRANT WAS NEEDED. 0021_consumer_selfupdate_column_fence.sql already
 * grants `authenticated` UPDATE on all four of these columns, and its own header
 * says why: "the profile settings screen edits them". This is that screen.
 *
 * `column` is typed but ALSO checked at runtime. A server action is a public
 * endpoint and this one builds its payload from the caller's key, so a
 * TypeScript union - which does not exist at runtime - is not a fence. 0021's
 * grant is the real one; `isConsentColumn` is the one in front of it, and it
 * keeps `scan_blocked_until` and `is_suspended` unnameable from here.
 */
export async function saveConsent(column: string, value: boolean): Promise<ActionResult> {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return NOT_SIGNED_IN;

  if (!isConsentColumn(column)) {
    return {
      ok: false,
      message: infrastructureFailure(
        "consent column outside the fence",
        new Error(`refused consent column ${JSON.stringify(column)}`),
        CONSENT_SAVE_FAILED,
      ),
    };
  }

  // Built as a narrow Partial rather than an inline computed key, so the value
  // stays assignable to the generated consumers Update type instead of widening
  // to an index signature.
  const patch: Partial<Record<ConsentColumn, boolean>> = { [column]: value };

  // TURNING MARKETING ON IS WRITTEN AS OFF, THEN ON. The consent record
  // (`marketing_consent_events`, migration 0091) is written by a trigger when
  // the column CHANGES, and email marketing sends reach only a recorded
  // opt-in. An opt-in from before that record existed is already `true`, so
  // writing `true` again would change nothing, record nothing, and leave the
  // person out of every audience after they had just confirmed. For everyone
  // else the first write is a no-op.
  if (column === "marketing_opt_in" && value) {
    const { error: resetError } = await supabase
      .from("consumers")
      .update({ marketing_opt_in: false })
      .eq("id", user.id);
    if (resetError) {
      return {
        ok: false,
        message: infrastructureFailure("consent update failed", resetError, CONSENT_SAVE_FAILED),
      };
    }
  }

  const { error } = await supabase.from("consumers").update(patch).eq("id", user.id);

  if (error) {
    return {
      ok: false,
      message: infrastructureFailure("consent update failed", error, CONSENT_SAVE_FAILED),
    };
  }

  revalidatePath("/profile/settings");
  return { ok: true };
}

/**
 * Records that the caller accepted the current Terms of Service and Privacy
 * Policy: one immutable `user_consents` row per document (0002, A21.2).
 *
 * WHEN IT WRITES. Only on evidence that the sign-up checkbox was ticked:
 *   * `confirmedInBrowser` - the form in THIS browser was submitted with the box
 *     ticked (sign-up that returned a session, or /accept-terms), or
 *   * the auth user carries the acceptance in `user_metadata`, which is where
 *     email sign-up stamps it for a confirmation link opened somewhere else.
 * With neither it writes nothing and still answers ok. An account that arrived
 * through /login's Google button never saw the checkbox, and a row for it would
 * be a manufactured consent, which is worse than a missing one.
 *
 * Both signals are the user's own assertion. That is not a weakness to fence:
 * consent IS the user's own assertion, and RLS (`user_id = auth.uid()`) already
 * guarantees nobody can assert it for somebody else.
 *
 * THE VERSION COMES FROM THE SERVER, not from the caller, so a row can only
 * ever name a version of the documents that actually exists.
 *
 * NO NEW GRANT WAS NEEDED: `user_consents_owner_insert` has been there since
 * 0002. `ignoreDuplicates` makes the write `ON CONFLICT DO NOTHING`, which is
 * both what keeps a repeat call from failing on the (user, page, version)
 * unique key and what keeps the ORIGINAL `consented_at` - there is no update
 * policy, so the first acceptance is the one on record.
 */
export async function recordLegalAcceptance({
  confirmedInBrowser,
}: {
  confirmedInBrowser: boolean;
}): Promise<ActionResult> {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return NOT_SIGNED_IN;

  const stampedAtSignup = Boolean(user.user_metadata?.[LEGAL_ACCEPTANCE_METADATA_KEY]);
  if (confirmedInBrowser !== true && !stampedAtSignup) return { ok: true };

  const error = await insertLegalAcceptance(supabase, user.id, await requestIp());

  if (error) {
    return {
      ok: false,
      message: infrastructureFailure("legal acceptance insert failed", error, GENERIC_FAILURE),
    };
  }

  return { ok: true };
}

/**
 * Settles the acceptance for a session that did NOT come through
 * /auth/callback, and says whether the person still has to be asked.
 *
 * The callback does this itself for every PKCE and OAuth arrival. A password
 * sign-in never touches the callback - it happens in the browser - so the
 * sign-in pages call this once the session exists, and /onboarding calls it as
 * the backstop for a session that predates the check.
 *
 * It records only on evidence (the stamp email sign-up left on the account) and
 * never on its own initiative: an account with nothing on record and no stamp
 * comes back `needsAcceptance: true`, and the caller sends it to /accept-terms
 * to be asked. That is every account older than the checkbox, once.
 *
 * `needsAcceptance` is false when the answer is UNKNOWN (no session, a failed
 * read). Sign-in must not be held up by a query that timed out, and the next
 * sign-in asks again.
 */
export async function resolveLegalAcceptance(): Promise<{ needsAcceptance: boolean }> {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return { needsAcceptance: false };

  const outcome = await settleLegalAcceptance(supabase, user, {
    claimedInBrowser: false,
    ip: await requestIp(),
  });

  return { needsAcceptance: outcome === "needs_asking" };
}

/**
 * Records the browser this request came from as one of the caller's devices.
 *
 * A server action rather than a plain function because the password sign-in
 * path is a client component, and a client component cannot read request
 * headers or reach the database. The OAuth/PKCE path calls `registerDevice`
 * directly - it is already on the server.
 *
 * IT NEVER THROWS AND RETURNS NOTHING. It runs on the sign-in path: a device
 * row that could not be written is not a reason to fail somebody's login, and
 * there is nothing they could do about it if they were told. `registerDevice`
 * already swallows its own database failures; this catch is for the ones it
 * cannot swallow, like the action boundary itself failing.
 */
export async function registerCurrentDevice(): Promise<void> {
  try {
    await registerDevice();
  } catch (error) {
    console.error("[identity] device registration threw", error);
  }
}

/**
 * `signedOut` is TRUE only when the removed device was the one making this
 * request, and it means what it says: this session has actually ended.
 */
export type RevokeDeviceResult = { ok: true; signedOut: boolean } | { ok: false; message: string };

/**
 * Removes one of the caller's devices.
 *
 * WHAT THIS DOES NOT DO, AND WHY THE COPY MUST NOT CLAIM IT DOES.
 *
 * Deleting a `user_devices` row does NOT invalidate that browser's Supabase
 * session. The refresh token lives in GoTrue's own tables, not in this one, so
 * a browser whose device row is gone keeps refreshing and stays signed in. A UI
 * that said "signed out everywhere" here would be stating a control the product
 * does not have - the exact Critical finding T3.2 took when `/suspended` told
 * people they could not redeem while redemption was ungated. The device list's
 * copy says only what is true: the device stops being listed.
 *
 * THE ONE SESSION THIS CAN REALLY END IS THIS ONE. Revoking the device you are
 * holding is a foreseeable tap, so rather than deleting a row and leaving the
 * browser signed in against a device that no longer exists, this signs the
 * caller out for real - the same `auth.signOut()` the Log out button uses. The
 * caller is told which happened so the screen can send them to /login instead of
 * re-rendering a list they are no longer entitled to.
 */
export async function revokeDevice(deviceId: string): Promise<RevokeDeviceResult> {
  const result = await deleteDevice(deviceId);

  if (!result.ok) {
    // deleteDevice has already logged the detail. This is the sentence.
    return { ok: false, message: DEVICE_REMOVE_FAILED };
  }

  revalidatePath("/profile/devices");

  if (result.wasCurrent) {
    const supabase = await createClient();
    // Errors deliberately not surfaced, same reasoning as signOut() below:
    // signOut drops the local session before it ever calls the Auth server, so
    // a network failure still leaves the caller signed out on this device.
    await supabase.auth.signOut();
    return { ok: true, signedOut: true };
  }

  return { ok: true, signedOut: false };
}

/** "image/jpeg" -> "JPEG". Copy, not logic: the alert reads to a person. */
function shortFormatName(mimeType: string): string {
  return (mimeType.split("/")[1] ?? mimeType).toUpperCase();
}

/**
 * Ends the caller's session for real, then sends them to /login.
 *
 * This has to be a server action rather than a link: signing out means
 * deleting the `sb-*` auth cookies, and only a Server Action or Route Handler
 * may write cookies in Next.js. The server client built by
 * src/lib/supabase/server.ts hands @supabase/ssr a `setAll` that writes
 * straight to the request's cookie store, so `auth.signOut()` clearing the
 * session locally is what physically expires those cookies on the response;
 * the swallow-on-failure `catch` in that factory only applies to Server
 * Components, and this is not one.
 *
 * Errors are deliberately not surfaced. `signOut()` drops the local session
 * before it ever calls the Auth server, so a network failure still leaves the
 * caller signed out on this device, and stranding them on a page that still
 * looks signed-in would be strictly worse than continuing to /login.
 *
 * The redirect is last and outside any try/catch on purpose: `redirect()`
 * signals by throwing, so catching around it would swallow the navigation.
 */
export async function signOut(): Promise<void> {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/login");
}

/**
 * `hoursSaved` is a real part of the answer, not a detail. Registration and the
 * opening-hours write are two statements against two different privilege paths
 * (a SECURITY DEFINER RPC, then an RLS-scoped update), so "the business exists"
 * and "the hours are stored" can genuinely disagree, and the caller is entitled
 * to know which it got.
 */
export type RegisterBusinessResult =
  | { ok: true; hoursSaved: boolean }
  | { ok: false; message: string };

/**
 * Registers a new business for the signed-in owner via the `register_business`
 * RPC, then stores the wizard's opening hours against the row it created.
 *
 * The wizard's business type and city fields are display names (e.g. "Cafe",
 * "Cebu"); the RPC accepts a slug or display name case-insensitively, so they
 * are forwarded as-is.
 *
 * WHY THE HOURS ARE A SECOND STATEMENT. `register_business` takes four
 * arguments and writes `businesses` + `business_staff` inside a SECURITY
 * DEFINER function with `search_path` pinned to ''. Widening its signature is a
 * migration, and G1 has none to spend; the RPC already RETURNS the new
 * business's uuid, and `businesses_staff_update` already lets the owner it just
 * created update that row. So the hours go through the ordinary RLS-scoped
 * update path, behind the same `assertEditableColumns` fence every other
 * `businesses` write goes through.
 *
 * VALIDATION HAPPENS FIRST, BEFORE THE RPC. `private.register_business` inserts
 * unconditionally - it is not idempotent, and a second call creates a second
 * business with a second owner row. Validating the times afterwards would leave
 * a real business behind every rejected attempt.
 *
 * A FAILED HOURS WRITE DOES NOT FAIL THE REGISTRATION, for the same
 * non-idempotency reason: the business exists by then, and answering ok:false
 * would invite the merchant to press the button again and end up with two
 * shops. It comes back as `hoursSaved: false` with the Postgres detail logged -
 * reported rather than swallowed - and Settings is where the merchant fixes it.
 */
export async function registerBusiness({
  name,
  type,
  city,
  address,
  hours,
}: {
  name: string;
  type: string;
  city: string;
  address: string;
  hours: WizardHoursInput;
}): Promise<RegisterBusinessResult> {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NOT_SIGNED_IN;
  }

  const expanded = toOpeningHoursEntries(hours);
  if (!expanded.ok) {
    return { ok: false, message: expanded.message };
  }

  const { data: businessId, error } = await supabase.rpc("register_business", {
    p_name: name,
    p_type: type,
    p_city: city,
    p_address: address,
  });

  if (error) {
    return { ok: false, message: error.message };
  }

  if (!businessId) {
    // The RPC's contract is to return the new id, so this is a shape nobody
    // expects. It is logged and reported rather than papered over: an update
    // aimed at a null id is the one statement never to guess at.
    console.error("[identity] register_business returned no business id");
    return { ok: true, hoursSaved: false };
  }

  const { error: hoursError } = await updateBusinessOpeningHours(businessId, expanded.entries);

  if (hoursError) {
    console.error("[identity] opening_hours write failed after registration", hoursError);
    return { ok: true, hoursSaved: false };
  }

  return { ok: true, hoursSaved: true };
}
