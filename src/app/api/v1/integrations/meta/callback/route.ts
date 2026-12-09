import { NextResponse, type NextRequest } from "next/server";

import { canActOnLadder, resolveAdminContext } from "@/features/admin/access";
import { completeCallback } from "@/features/integrations/meta/server/service";
import { verifyState } from "@/features/integrations/meta/server/state";

// =============================================================================
// GET /api/v1/integrations/meta/callback
// =============================================================================
//
// docs/30-modules/42-integrations.md's connect flow, the second half: callback
// verifies state, exchanges code server-side, lists Pages, user picks Page(s).
//
// -----------------------------------------------------------------------------
// WHY THE URL NAMES NO BUSINESS
// -----------------------------------------------------------------------------
//
// Meta requires every redirect_uri to EXACTLY match an entry in the app's
// "Valid OAuth Redirect URIs" (strict mode, no wildcards). A per-business path
// can never be registered for every merchant, so there is ONE static callback
// (https://www.giya.ph/api/v1/integrations/meta/callback) and the business is
// carried in the server-held `state` (state.ts). The business id is therefore
// read FROM THE VERIFIED STATE, never from the query string or the path.
//
// -----------------------------------------------------------------------------
// THE ORDER OF THE STEPS IS THE SECURITY PROPERTY
// -----------------------------------------------------------------------------
//
//   1. session + role     -> no session, no flow: a callback is a GET an
//                            attacker can make a browser issue, and the state
//                            must be bound to a "who". PLATFORM ADMINS ONLY
//                            (admin or super_admin) since 2026-12-10: the Meta
//                            app is unpublished, so only someone with a role on
//                            it can finish the dialog, and that is never a
//                            merchant. Doc 42's amendment.
//   2. VERIFY THE STATE   -> before the code is looked at, let alone exchanged.
//                            Single-use (atomic GETDEL), bound to the user who
//                            started the flow. See state.ts for the attacks.
//   3. the business       -> read from the verified state. There is no tenancy
//                            re-check: an admin is platform-wide, and the
//                            admin row was just re-read from the table.
//   4. exchange the code  -> only now, and only server-side.
//
// -----------------------------------------------------------------------------
// WHY THIS ROUTE DOES NOT USE defineHandler
// -----------------------------------------------------------------------------
//
// The caller is a BROWSER FOLLOWING A REDIRECT FROM FACEBOOK and the answer must
// be another redirect back to the console; doc 13's JSON envelope means nothing to
// a browser navigation. What is NOT skipped is the discipline: session, state,
// tenancy, and nothing about a failure in the response.
//
// -----------------------------------------------------------------------------
// WHAT THE ADMIN SEES WHEN SOMETHING GOES WRONG
// -----------------------------------------------------------------------------
//
// A redirect to /admin/meta carrying a COARSE outcome and nothing else (plus
// `business`, once the state has told us which one, so they land back on it).
// "State unknown" and "state for another user" are different facts about our
// storage; telling a prober which applies turns a closed door into an oracle
// (src/lib/queue/verify.ts rule 4). The precise reason goes to the server log.
// Neither the code nor any token is ever logged.

/** Where the admin lands afterwards, with the outcome as a query flag. */
const ADMIN_META_PATH = "/admin/meta";

type Outcome =
  | "cancelled"
  | "denied"
  | "rejected"
  | "failed"
  | "unavailable"
  | "no_pages"
  | "not_configured";

function back(request: NextRequest, params: Record<string, string>): NextResponse {
  const url = new URL(ADMIN_META_PATH, request.nextUrl.origin);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  // 303: the browser must follow this with a GET. A 302 after a GET is
  // equivalent in practice, but 303 states the intent and survives a future
  // change of method on this route.
  return NextResponse.redirect(url, 303);
}

function fail(
  request: NextRequest,
  outcome: Outcome,
  logReason: string,
  businessId?: string,
): NextResponse {
  // The REASON stays here. The admin gets the coarse outcome.
  console.warn(`[integrations/meta/callback] ${logReason}`);
  return back(request, businessId === undefined ? { meta: outcome } : { business: businessId, meta: outcome });
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  // --- 1. session and role ------------------------------------------------
  // resolveAdminContext reads the caller's `platform_admins` row under their
  // OWN session and returns null for no session, no row, or a deactivated row.
  // `support` is read-only everywhere (doc 01), so it is refused here too.
  let staff: Awaited<ReturnType<typeof resolveAdminContext>>;
  try {
    staff = await resolveAdminContext();
  } catch (error: unknown) {
    // A failed read is not "denied": the admin did nothing wrong and should be
    // told to retry. Nothing is exchanged either way.
    console.error("[integrations/meta/callback] admin read failed", error);
    return back(request, { meta: "unavailable" });
  }
  if (staff === null || !canActOnLadder(staff.role)) {
    return fail(request, "denied", "callback from a caller who is not a platform admin");
  }

  const query = request.nextUrl.searchParams;

  // Meta reports a declined consent dialog as `error`, not as an absent code.
  // It is a normal outcome, not a failure: the merchant pressed Cancel.
  const providerError = query.get("error");
  if (providerError !== null) {
    // NOTE: `error_description` is Meta's text and is deliberately not
    // forwarded to the merchant or interpolated into the log line.
    console.info(`[integrations/meta/callback] consent was not granted (${providerError})`);
    return back(request, { meta: "cancelled" });
  }

  // --- 2. THE STATE, BEFORE ANYTHING ELSE ---------------------------------
  const state = await verifyState({ state: query.get("state"), userId: staff.userId });
  if (!state.ok) {
    return fail(request, "rejected", `state rejected: ${state.reason}`);
  }

  // --- 3. the business, from the state ------------------------------------
  // The business comes from what WE stored when this admin pressed Connect.
  const businessId = state.businessId;

  const code = query.get("code");
  if (code === null || code.length === 0) {
    // A verified state with no code is a malformed callback, not an attack -
    // but there is nothing to exchange either way.
    return fail(request, "failed", `callback for ${businessId} carried no code`, businessId);
  }

  // --- 4. exchange, server-side -------------------------------------------
  // The redirect_uri from the STORED state, not rebuilt from this request:
  // Meta requires it to be byte-identical to the one the dialog was opened
  // with, and a value derived from the incoming request is one the caller
  // influences.
  const result = await completeCallback({
    businessId,
    userId: staff.userId,
    code,
    redirectUri: state.redirectUri,
  });

  if (!result.ok) {
    switch (result.failure) {
      case "no_pages":
        // Not an error. The admin signed in with a Facebook account that
        // administers no Page, and the screen says exactly that.
        return back(request, { business: businessId, meta: "no_pages" });
      case "unavailable":
        return fail(request, "unavailable", `Meta was unavailable completing ${businessId}`, businessId);
      case "not_configured":
        return fail(request, "not_configured", `callback reached a dormant Meta integration`, businessId);
      default:
        return fail(request, "failed", `token exchange failed for ${businessId}`, businessId);
    }
  }

  // The selection id is opaque and single-use, and it addresses a payload that
  // is encrypted at rest in Redis (selection.ts). No token travels in this URL.
  return back(request, { business: businessId, meta: "select", sid: result.selectionId });
}
