"use server";

import { requestLogger, resolveRequestId } from "@/lib/log";
import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";

import { DELETE_ACCOUNT_MESSAGES, deleteAccount } from "./server/delete-account";
import { buildDeleteAccountDeps } from "./server/delete-account-deps";

export type DeleteMyAccountResult = { ok: true } | { ok: false; message: string };

/**
 * Deletes the signed-in consumer's account.
 *
 * A server action rather than an /api/v1 route for the same reason `signOut`
 * is one: the last step expires the `sb-*` cookies, and only a Server Action or
 * Route Handler may write cookies. Next's built-in origin check on actions is
 * the CSRF control (doc 15).
 *
 * This function holds no rules - the order, the refusals and what is kept all
 * live in ./server/delete-account.ts. It resolves WHO is asking from the
 * verified session (never from an argument), wires the real side effects, and
 * maps the result to the two shapes the form renders.
 */
export async function deleteMyAccount(confirmation: string): Promise<DeleteMyAccountResult> {
  const session = await createClient();

  const {
    data: { user },
  } = await session.auth.getUser();

  if (!user) return { ok: false, message: "You need to be signed in to do that." };

  const requestId = resolveRequestId(null);
  const log = requestLogger(requestId).with({ route: "account.delete", user_id: user.id });

  // Nothing here can be done with the caller's own grants (see the deps file),
  // so a deployment without the service-role key cannot delete accounts. It
  // says so rather than doing the half it could reach.
  const service = createServiceRoleClient();
  if (service === null) {
    log.error("account deletion unavailable: no service-role client");
    return { ok: false, message: DELETE_ACCOUNT_MESSAGES.UNAVAILABLE };
  }

  const result = await deleteAccount(
    buildDeleteAccountDeps({ service, session, log, requestId }),
    // A server action is a public endpoint: the argument is whatever was sent.
    { userId: user.id, confirmation: typeof confirmation === "string" ? confirmation : "" },
  );

  if (!result.ok) return { ok: false, message: result.message };

  if (result.identityScrub === "skipped") {
    // Not an alarm about this deletion: it is the expected state until 0088 is
    // applied, and that migration's backfill scrubs this account. Its own
    // line, so "the RPC is missing" is not buried in a list of leftovers.
    log.error("account deleted without the sign-in identity scrub: apply migration 0088");
  }

  if (result.leftovers.length > 0) {
    // The account is anonymized and the login is gone; these rows are what an
    // operator still has to sweep. Loud, because nobody else will be told.
    log.error("account deleted with leftovers", { leftovers: result.leftovers });
  } else {
    log.info("account deleted");
  }

  return { ok: true };
}
