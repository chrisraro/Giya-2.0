// The four consumer consent columns on public.consumers, and the allowlist the
// server action writes through.
//
// A plain module rather than part of actions.ts for the same reason messages.ts
// is one: a `"use server"` file may only export async functions, so a constant
// cannot live there. Both the settings screen and the action need this list, and
// a test needs to measure it against the SQL.
//
// WHY AN ALLOWLIST AND NOT JUST A TYPE.
//
// saveConsent builds its update payload from a key the CALLER supplies, and a
// server action is a public endpoint - the browser is not the only thing that
// can call it. A TypeScript union disappears at runtime, so without the
// predicate below `{ [key]: value }` would let anyone name their own column.
// 0021's grant is the real fence (it revoked table-level UPDATE and granted back
// exactly six columns), and this is the second one, in front of it.
//
// The list is deliberately NOT derived from the generated Database types. Those
// describe every column on the table, including `scan_blocked_until`, which is
// the one column 0021 exists to keep a consumer's hands off.

/**
 * The consents a consumer edits about themselves. Every name here is granted to
 * `authenticated` by 0021_consumer_selfupdate_column_fence.sql; consents.test.ts
 * parses that migration and proves it.
 *
 * `marketing_opt_in` is first and is handled separately by the UI. It is not a
 * notification preference: NPC Circular 2023-04 requires marketing consent to be
 * freely given, specific and separate from other consents, so it must never be
 * bundled with the three service toggles or pre-selected.
 */
export const CONSENT_COLUMNS = [
  "marketing_opt_in",
  "push_enabled",
  "email_enabled",
  "gps_fraud_opt_in",
] as const;

export type ConsentColumn = (typeof CONSENT_COLUMNS)[number];

/** The four consents as the settings screen holds them. */
export type ConsentState = Record<ConsentColumn, boolean>;

const ALLOWED = new Set<string>(CONSENT_COLUMNS);

/** True only for one of the four columns above. Runtime guard, not a cast. */
export function isConsentColumn(value: unknown): value is ConsentColumn {
  return typeof value === "string" && ALLOWED.has(value);
}

// =============================================================================
// Terms and privacy acceptance - public.user_consents
// =============================================================================
//
// The four columns above are PREFERENCES: a consumer flips them at will. This is
// the other kind of consent, the one given once at sign-up: agreement to the
// Terms of Service and the Privacy Policy. It has its own table, because it is a
// record and not a setting - 0002 (amendment A21.2) made `user_consents`
// immutable, with an owner INSERT policy and no update or delete policy at all.
//
// NPC Circular 2023-04 is why sign-up has a checkbox instead of a sentence:
// consent has to be an affirmative act, so "by continuing you agree" under a
// button is not one. recordLegalAcceptance in actions.ts writes the rows.

/**
 * The version of each document a new account agrees to, as
 * `user_consents.version` (an integer).
 *
 * BUMP THE NUMBER WHEN THE PAGE'S MEANING CHANGES - a new processor, a new
 * purpose, a new retention rule - not for a typo. The number is what lets
 * somebody later answer "which text did this person agree to", so it has to
 * move with src/app/(marketing)/terms and src/app/(marketing)/privacy.
 *
 * A constant and not a read of `legal_versions` (0070), deliberately: that
 * table's `version` is text and nothing writes it yet, and a sign-up must not
 * fail because a reference table is empty.
 */
export const LEGAL_PAGE_VERSIONS = { terms: 1, privacy: 1 } as const;

export type LegalPageSlug = keyof typeof LEGAL_PAGE_VERSIONS;

/** Insertion order is the order the checkbox names them. */
export const LEGAL_PAGE_SLUGS: readonly LegalPageSlug[] = ["terms", "privacy"];

/** What a ticked box is recorded as before a session exists to write a row. */
export interface LegalAcceptance {
  terms: number;
  privacy: number;
  /** ISO 8601, the moment the form was submitted with the box ticked. */
  accepted_at: string;
}

export function newLegalAcceptance(now: Date = new Date()): LegalAcceptance {
  return { ...LEGAL_PAGE_VERSIONS, accepted_at: now.toISOString() };
}

/**
 * The `user_metadata` key email sign-up stamps the acceptance under.
 *
 * With email confirmation on, `signUp` returns NO session, so the browser
 * cannot insert into `user_consents` yet (the insert policy needs
 * `auth.uid()`). The acceptance rides on the auth user instead, where it is
 * durable from the first second, and becomes a row the first time the account
 * has a session.
 */
export const LEGAL_ACCEPTANCE_METADATA_KEY = "legal_acceptance";

/** True when sign-up stamped the CURRENT versions on the auth user. */
export function isCurrentLegalAcceptanceStamp(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const stamp = value as Record<string, unknown>;
  return LEGAL_PAGE_SLUGS.every((slug) => stamp[slug] === LEGAL_PAGE_VERSIONS[slug]);
}

// =============================================================================
// Carrying a tick across an OAuth round trip
// =============================================================================
//
// An OAuth sign-up has no metadata to stamp: the account is created by Google
// or Facebook's redirect, not by a call this app makes. So the tick travels as
// a first-party cookie that /auth/callback reads on the way back and turns into
// the `user_consents` rows.
//
// WHY A COOKIE AND NOT sessionStorage (which is what this used to be). Only a
// page can read sessionStorage, so the record depended on the new account
// reaching /onboarding with the same tab still open, and the business sign-up
// had no such page at all. The callback is the first authenticated moment on
// every route, and a route handler can read a cookie.
//
// IT IS A CLAIM, NOT A SECRET, AND NOT A CREDENTIAL. It says only "the box was
// ticked in this browser", and the callback attaches it to whichever account
// that same browser then proves it controls by completing the code exchange.
// Nobody can use it to assert consent for an account they cannot sign in to.
// What keeps one person's tick from becoming the next person's on a shared
// device: it lives ten minutes, it is scoped to the callback path so nothing
// else ever receives it, the callback clears it after one use, and the two
// login pages clear it before THEIR social buttons leave the page.

export const LEGAL_ACCEPTANCE_COOKIE = "giya_legal_acceptance";
export const LEGAL_ACCEPTANCE_COOKIE_PATH = "/auth/callback";
/** Long enough for a provider's consent screen, short enough to die with the attempt. */
export const LEGAL_ACCEPTANCE_COOKIE_MAX_AGE_SECONDS = 600;

/** `terms.1-privacy.1`: which versions the ticked box was shown against. */
export function currentLegalAcceptanceClaim(): string {
  return LEGAL_PAGE_SLUGS.map((slug) => `${slug}.${LEGAL_PAGE_VERSIONS[slug]}`).join("-");
}

/**
 * Exact match only. A claim against an older version of the documents is not
 * agreement to the current ones, and anything else is not a claim at all.
 */
export function isCurrentLegalAcceptanceClaim(value: string | null | undefined): boolean {
  return value === currentLegalAcceptanceClaim();
}

function writeLegalAcceptanceCookie(value: string, maxAgeSeconds: number): void {
  // Guarded: a browser with cookies blocked can throw here, and that must not
  // stop the sign-in itself. The cost is being asked once on arrival instead.
  try {
    const secure = window.location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `${LEGAL_ACCEPTANCE_COOKIE}=${value}; Path=${LEGAL_ACCEPTANCE_COOKIE_PATH}; Max-Age=${maxAgeSeconds}; SameSite=Lax${secure}`;
  } catch (thrown) {
    console.error("[identity] could not write the legal acceptance cookie", thrown);
  }
}

/** Browser only. Call after the box is ticked, right before leaving for the provider. */
export function carryLegalAcceptanceAcrossSignIn(): void {
  writeLegalAcceptanceCookie(currentLegalAcceptanceClaim(), LEGAL_ACCEPTANCE_COOKIE_MAX_AGE_SECONDS);
}

/** Browser only. Call before a sign-in that did NOT show the checkbox. */
export function dropCarriedLegalAcceptance(): void {
  writeLegalAcceptanceCookie("", 0);
}

/** Where an account with no acceptance on record is asked for it, once. */
export const LEGAL_ACCEPTANCE_PATH = "/accept-terms";

export function legalAcceptanceUrl(next: string): string {
  return `${LEGAL_ACCEPTANCE_PATH}?next=${encodeURIComponent(next)}`;
}
