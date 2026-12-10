import { NextResponse, type NextRequest } from "next/server";

import { verifyUnsubscribeToken } from "@/features/email-campaigns/unsubscribe";
import { checkRateLimit } from "@/lib/rate-limit";
import { createServiceRoleClient } from "@/lib/supabase/service";

// =============================================================================
// /api/unsubscribe - the link in every marketing email, and the target of its
// `List-Unsubscribe` header.
// =============================================================================
//
// NOT UNDER /api/v1 AND NOT ON defineHandler, for the reason the job routes are
// not: that composition starts with a session, and the whole point of this
// endpoint is that there is none. Somebody reading mail on a borrowed phone must
// be able to stop the emails without signing in. The signed token IS the
// authorization (src/features/email-campaigns/unsubscribe.ts): it names one
// account and can do exactly one thing to it.
//
// A GET CHANGES NOTHING. Mail security scanners and link previewers fetch every
// link in a message, often before the person has opened it. If fetching this
// link unsubscribed, they would opt people out without anyone asking. So a GET
// only forwards to /unsubscribe, a page with one button, and reads no database.
//
// A POST UNSUBSCRIBES, and there are two callers:
//   * a mail client's own "Unsubscribe" button (RFC 8058). It posts the body
//     `List-Unsubscribe=One-Click` to this same URL with no cookie and no CSRF
//     token, and expects a 2xx. That is why this handler asks for neither: the
//     token in the URL is the only credential there is.
//   * the button on /unsubscribe, which posts a plain form and is sent on to
//     the confirmation page.
// A cross-site form could also post here, but only with a token it already
// holds, and the most that does is turn off marketing email for that one
// account, which the owner can turn back on.
//
// GLOBAL: it turns off `consumers.marketing_opt_in`, the one consent every
// shop's marketing email depends on. See unsubscribe.ts.
//
// IT REVEALS NOTHING. A forged, malformed or missing token gets the same answer
// as a real one, so nobody can use this endpoint to learn which accounts exist.
// The only different answer is "try again", given only to the holder of a valid
// token when the write itself failed, because telling them it worked would be a
// lie they would find in their inbox.
//
// IDEMPOTENT: public.unsubscribe_marketing (0091) only touches a row that is
// still opted in, so a replayed POST is harmless.

const LOG_PREFIX = "[api/unsubscribe]";

/** PostgREST: the function is not in the schema cache. */
const FUNCTION_MISSING_CODES = new Set(["PGRST202", "42883"]);

/** RFC 8058's body, which is how a mail client's POST is told from the page's. */
const ONE_CLICK_BODY = "List-Unsubscribe=One-Click";

/**
 * POSTs per caller address per minute. Generous for a person, and for a mail
 * provider relaying a burst of one-click requests after a send; small enough
 * that the endpoint is not a free way to make this server sign and write.
 */
const POSTS_PER_MINUTE = 30;

type Outcome = "done" | "failed";

async function unsubscribe(request: NextRequest): Promise<Outcome> {
  const userId = verifyUnsubscribeToken(request.nextUrl.searchParams.get("token") ?? "");
  // Not ours: nothing to do, and the caller is not told so.
  if (userId === null) return "done";

  const supabase = createServiceRoleClient();
  if (supabase === null) {
    console.error(`${LOG_PREFIX} no service-role client; the opt-out could not be saved`);
    return "failed";
  }

  try {
    const { error } = await supabase.rpc("unsubscribe_marketing", { p_user_id: userId });
    if (error === null) return "done";

    if (error.code !== undefined && FUNCTION_MISSING_CODES.has(error.code)) {
      // The function arrives with migration 0091. A valid link must still work
      // without it: write the preference directly. (The consent-history row is
      // written by a trigger from the same migration, so there is none to lose.)
      const direct = await supabase
        .from("consumers")
        .update({ marketing_opt_in: false })
        .eq("id", userId);
      if (direct.error === null) return "done";
      console.error(`${LOG_PREFIX} direct opt-out failed for user ${userId}`, direct.error);
      return "failed";
    }

    console.error(`${LOG_PREFIX} opt-out failed for user ${userId}`, error);
    return "failed";
  } catch (thrown) {
    console.error(`${LOG_PREFIX} opt-out threw for user ${userId}`, thrown);
    return "failed";
  }
}

/** Never cached, and the token never travels on in a Referer header. */
function withPrivacyHeaders(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}

function callerAddress(request: NextRequest): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

/** Read-only. Forwards to the page that asks; see the header. */
export function GET(request: NextRequest): NextResponse {
  const target = new URL("/unsubscribe", request.url);
  const token = request.nextUrl.searchParams.get("token");
  // Passed along unverified: the page looks the same for any token, and only
  // the POST decides whether it is real.
  if (token !== null) target.searchParams.set("token", token);
  return withPrivacyHeaders(NextResponse.redirect(target, 303));
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  // Fails OPEN: if the limiter itself is down, a person must still be able to
  // stop the emails. The token check is the control; this is only a brake.
  const limit = await checkRateLimit({
    key: `unsubscribe:${callerAddress(request)}`,
    limit: POSTS_PER_MINUTE,
    windowSeconds: 60,
    failMode: "open",
  });
  if (!limit.ok) {
    const response = new NextResponse(null, { status: 429 });
    response.headers.set("Retry-After", String(limit.resetSeconds));
    return withPrivacyHeaders(response);
  }

  let body = "";
  try {
    body = await request.text();
  } catch {
    // An unreadable body is treated as the page's form.
  }
  const oneClick = body.includes(ONE_CLICK_BODY);

  const outcome = await unsubscribe(request);

  if (oneClick) {
    // A mail client reads only the status.
    return withPrivacyHeaders(
      outcome === "failed"
        ? new NextResponse(null, { status: 503 })
        : NextResponse.json({ ok: true }, { status: 200 }),
    );
  }

  // The page's button. 303 so the browser lands on the confirmation with a GET,
  // and the token is left behind.
  const target = new URL("/unsubscribed", request.url);
  if (outcome === "failed") target.searchParams.set("status", "retry");
  return withPrivacyHeaders(NextResponse.redirect(target, 303));
}
