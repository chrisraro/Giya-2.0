import { buildAccountExport } from "@/features/account/server/export";
import { defineHandler } from "@/lib/api/handler";

// GET /api/v1/me/export
//
// The signed-in consumer's own data as JSON: RA 10173's right to a portable
// copy, doc 15 "Consumer rights: export-my-data". The Download button on
// /profile/settings is the one caller.
//
// The handler holds no rules. Which tables, which columns and the ownership
// filter on each all live in src/features/account/server/export.ts; this file
// is the session gate, the limit and the response headers.
//
// The read runs on the `supabase` client `defineHandler` built from the
// caller's own cookies, not the service role, so RLS and the column grants
// stand between a bug in the builder and somebody else's rows.

/**
 * Three an hour per user. Far below doc 13's general 120/min baseline on
 * purpose: one export is eleven table reads, some of them paged, and it returns
 * a whole account in one response - which is exactly what a stolen session
 * would want to pull repeatedly. Nobody needs a fourth copy in an hour.
 */
const EXPORT_RATE_LIMIT = 3;
const EXPORT_RATE_LIMIT_WINDOW_SECONDS = 60 * 60;

export const GET = defineHandler({
  route: "me.export",
  requireSession: true,
  rateLimit: { limit: EXPORT_RATE_LIMIT, windowSeconds: EXPORT_RATE_LIMIT_WINDOW_SECONDS },
  handler: async ({ user, supabase }) => {
    const data = await buildAccountExport(supabase, { id: user.id, email: user.email ?? null });

    // The date only: a filename is not the place for a user id.
    const stamp = data.exported_at.slice(0, 10);

    return {
      data,
      headers: {
        // Doc 13: "Authenticated GET: private, no-store by default". Here it is
        // not a default but a requirement - this body is one person's whole
        // account.
        "Cache-Control": "private, no-store",
        "Content-Disposition": `attachment; filename="giya-data-export-${stamp}.json"`,
      },
    };
  },
});
