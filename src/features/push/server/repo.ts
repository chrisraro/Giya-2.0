import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { readPushConfig } from "@/lib/push/config";
import type { Database } from "@/lib/supabase/types";

import type { PushServiceDeps } from "./service";

// The only database access for push subscriptions (migration 0092).
//
// TWO CLIENTS, ON PURPOSE.
//   `session` - the caller's own, under RLS. Used for the two reads, so "can
//               this user see the table" and "is this endpoint mine" are
//               answered by the policies rather than by a filter we wrote.
//   `service` - the service role. Used for the writes, because registering an
//               endpoint that another account still holds must MOVE the row
//               (the phone changed hands), and RLS must not let one user do
//               that to another's row. 0092 gives client roles no insert or
//               update for the same reason. The user id always comes from the
//               verified session in ../actions.ts, never from the request.
//
// Every function answers a boolean and never throws: a missing table (0092 not
// applied) is an ordinary state of this deployment, not an exception.

type Client = SupabaseClient<Database>;

export function buildPushServiceDeps(args: {
  session: Client;
  service: Client | null;
}): PushServiceDeps {
  const { session, service } = args;

  return {
    config: readPushConfig(),

    async probe() {
      const { error } = await session.from("push_subscriptions").select("id").limit(1);
      return error === null;
    },

    async upsert(row) {
      if (service === null) return false;
      const { error } = await service.from("push_subscriptions").upsert(
        {
          user_id: row.userId,
          endpoint: row.endpoint,
          p256dh: row.p256dh,
          auth: row.auth,
          user_agent: row.userAgent,
          last_seen_at: new Date().toISOString(),
        },
        // The endpoint IS the subscription. On conflict the row changes owner
        // and keys, which is exactly what a re-subscribe on a shared device is.
        { onConflict: "endpoint" },
      );
      if (error !== null) {
        console.error("[push/repo] could not store a subscription", { code: error.code });
      }
      return error === null;
    },

    async remove(row) {
      if (service === null) return false;
      const { error } = await service
        .from("push_subscriptions")
        .delete()
        .eq("endpoint", row.endpoint)
        // Never somebody else's row, whoever knows the endpoint.
        .eq("user_id", row.userId);
      if (error !== null) {
        console.error("[push/repo] could not remove a subscription", { code: error.code });
      }
      return error === null;
    },

    async owns(row) {
      const { data, error } = await session
        .from("push_subscriptions")
        .select("id")
        .eq("endpoint", row.endpoint)
        .eq("user_id", row.userId)
        .limit(1);
      return error === null && (data ?? []).length > 0;
    },
  };
}
