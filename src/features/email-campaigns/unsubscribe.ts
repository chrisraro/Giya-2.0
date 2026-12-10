import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { getServerEnv } from "@/lib/env";

// The signed unsubscribe link carried by every marketing email.
//
// WHAT THE LINK HAS TO BE. It must work for someone who is not signed in (they
// are reading mail, possibly on another device), it must not be guessable (or
// anyone could turn off a stranger's emails by walking ids), and it must keep
// working for as long as the email sits in an inbox, so it has no expiry.
//
// THE TOKEN is `{account id}.{signature}`: an HMAC-SHA256 over the account id.
// The id is an opaque uuid, not an address, so the link reveals nothing about
// who it belongs to; only the signature makes it usable.
//
// THE KEY IS DERIVED, NOT SHARED. It is HMAC(REDEMPTION_TOKEN_SECRET,
// "giya.unsubscribe.v1"), so this module never signs with the redemption
// secret itself and a redemption token can never be replayed here or the other
// way round. Deriving rather than adding an env var means the feature has no
// credential of its own to forget. THE COST: rotating REDEMPTION_TOKEN_SECRET
// breaks the unsubscribe links in mail already sent. The preferences screen
// still works, but rotate knowing that.
//
// GLOBAL, NOT PER SHOP. The link turns off `consumers.marketing_opt_in`, which
// is the one consent every shop's marketing email depends on (doc 42). Someone
// who clicks Unsubscribe wants the emails to stop; stopping one shop and
// leaving the rest would be the surprising reading.

const KEY_CONTEXT = "giya.unsubscribe.v1";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A uuid, a dot and a 43-character signature. Anything longer is not ours. */
const MAX_TOKEN_LENGTH = 100;

/** The path the link and the `List-Unsubscribe` header both point at. */
export const UNSUBSCRIBE_PATH = "/api/unsubscribe";

function derivedKey(): Buffer | null {
  try {
    const secret = getServerEnv().REDEMPTION_TOKEN_SECRET;
    if (typeof secret !== "string" || secret.length === 0) return null;
    return createHmac("sha256", secret).update(KEY_CONTEXT).digest();
  } catch {
    // getServerEnv throws when any required key is missing. No key, no token:
    // the callers treat null as "this server cannot send marketing email".
    return null;
  }
}

function signature(key: Buffer, userId: string): string {
  return createHmac("sha256", key).update(userId.toLowerCase()).digest("base64url");
}

/** The token for one account, or null when this server cannot sign one. */
export function signUnsubscribeToken(userId: string): string | null {
  if (!UUID.test(userId)) return null;
  const key = derivedKey();
  if (key === null) return null;
  return `${userId.toLowerCase()}.${signature(key, userId)}`;
}

/**
 * The account a token was signed for, or null. Null for every kind of wrong:
 * malformed, altered, signed with another key, or no key on this server. The
 * caller never learns which.
 */
export function verifyUnsubscribeToken(token: string): string | null {
  if (token.length === 0 || token.length > MAX_TOKEN_LENGTH) return null;

  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const userId = token.slice(0, dot);
  const given = token.slice(dot + 1);
  if (!UUID.test(userId) || given.length === 0) return null;

  const key = derivedKey();
  if (key === null) return null;

  const expected = Buffer.from(signature(key, userId));
  const actual = Buffer.from(given);
  // timingSafeEqual throws on a length mismatch, and a mismatch is itself the
  // answer.
  if (expected.length !== actual.length) return null;
  return timingSafeEqual(expected, actual) ? userId.toLowerCase() : null;
}

/**
 * The absolute unsubscribe link for one account, or null when it cannot be
 * built (no public origin, or no signing key). Null means DO NOT SEND: a
 * marketing email without a working unsubscribe link must not leave.
 */
export function unsubscribeUrl(origin: string | null, userId: string): string | null {
  if (origin === null) return null;
  const token = signUnsubscribeToken(userId);
  if (token === null) return null;
  try {
    const url = new URL(UNSUBSCRIBE_PATH, origin);
    url.searchParams.set("token", token);
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * RFC 8058 one-click unsubscribe. A mail client that shows its own
 * "Unsubscribe" button POSTs `List-Unsubscribe=One-Click` to this URL, with no
 * page and no session, and the route turns the emails off. A person who follows
 * the same URL from the email body makes a GET, which changes nothing and lands
 * on a page with one button (src/app/api/unsubscribe/route.ts).
 */
export function listUnsubscribeHeaders(url: string): Record<string, string> {
  return {
    "List-Unsubscribe": `<${url}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}
