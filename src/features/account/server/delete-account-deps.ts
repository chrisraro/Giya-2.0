import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { AVATARS_BUCKET, objectPathFromPublicUrl } from "@/features/identity/avatar";
import type { SupabaseServerClient } from "@/lib/api/handler";
import type { Logger } from "@/lib/log";
import type { Database } from "@/lib/supabase/types";

import type { DeleteAccountDeps, StepResult } from "./delete-account";

// The real side effects behind ./delete-account.ts. That file holds the order
// and the rules and is what the tests exercise; this one is deliberately a list
// of single statements with nothing to decide.
//
// WHY THE SERVICE ROLE. Almost none of this is reachable from the caller's own
// session, and that is by design rather than an obstacle:
//   * 0021 withholds `profiles.deleted_at`, `birth_date` and
//     `birth_date_updated_at` from `authenticated` ("Account closure is a
//     deliberate flow with data-retention consequences, not a PATCH").
//   * 0022 gives no client role INSERT on `audit_logs`.
//   * 0026 gives no client role DELETE on `notifications`.
//   * banning and re-addressing an auth user is the admin Auth API.
// Every statement is pinned to the one user id the action took from the
// verified session, never from input.
//
// The single exception is `signOut`, which has to run on the cookie-bound
// session client: it is that client's `setAll` that expires the `sb-*` cookies
// on the response.

/**
 * One hundred years, in the only unit GoTrue's `ban_duration` accepts. There is
 * no "forever"; this is the conventional spelling of it.
 */
const PERMANENT_BAN = "876000h";

/**
 * `.invalid` is reserved by RFC 2606 and can never resolve, so nothing sent to
 * this address is ever delivered and nobody can later register the domain to
 * collect it. The user id keeps it unique, which `auth.users.email` requires.
 */
function placeholderEmail(userId: string): string {
  return `deleted-${userId}@deleted.giya.invalid`;
}

function toStep(error: { message: string } | null): StepResult {
  return error === null ? { ok: true } : { ok: false, detail: error.message };
}

export function buildDeleteAccountDeps(args: {
  service: SupabaseClient<Database>;
  session: SupabaseServerClient;
  log: Logger;
  requestId: string;
}): DeleteAccountDeps {
  const { service, session, log, requestId } = args;

  return {
    async loadBlockers(userId) {
      const admin = await service
        .from("platform_admins")
        .select("user_id")
        .eq("user_id", userId)
        .eq("is_active", true)
        .maybeSingle();
      if (admin.error !== null) {
        log.error("account deletion: platform_admins read failed", { err: admin.error.message });
        return { ok: false };
      }

      // 'active' only. An 'invited' row is an invitation somebody else wrote and
      // a 'disabled' one is a membership already ended; neither makes this
      // identity load-bearing for the business.
      const staff = await service
        .from("business_staff")
        .select("id", { count: "exact", head: true })
        .eq("user_id", userId)
        .eq("status", "active");
      if (staff.error !== null || staff.count === null) {
        log.error("account deletion: business_staff read failed", { err: staff.error?.message });
        return { ok: false };
      }

      return {
        ok: true,
        isPlatformAdmin: admin.data !== null,
        activeStaffBusinessCount: staff.count,
      };
    },

    async readAvatarUrl(userId) {
      const { data, error } = await service
        .from("profiles")
        .select("avatar_url")
        .eq("id", userId)
        .maybeSingle();
      // No row is a broken invariant (0003 creates one at signup), not "no
      // avatar": refuse rather than run a deletion against nothing.
      if (error !== null || data === null) {
        log.error("account deletion: profile read failed", { err: error?.message });
        return { ok: false };
      }
      return { ok: true, avatarUrl: data.avatar_url || null };
    },

    async writeAudit(row) {
      const { error } = await service.from("audit_logs").insert({
        actor_id: row.actorId,
        actor_kind: row.actorKind,
        actor_role: row.actorRole,
        // A platform-level action: no tenant owns a consumer's account.
        business_id: null,
        action: row.action,
        entity_type: row.entityType,
        entity_id: row.entityId,
        before: null,
        after: row.after,
        reason: null,
        request_id: requestId,
      });
      return toStep(error);
    },

    async anonymizeProfile(userId, values) {
      const { error } = await service
        .from("profiles")
        .update({
          display_name: values.displayName,
          avatar_url: null,
          phone: null,
          birth_date: null,
          birth_date_updated_at: null,
          deleted_at: values.deletedAt,
          updated_by: userId,
        })
        .eq("id", userId);
      return toStep(error);
    },

    async anonymizeConsumer(userId) {
      // The city is the one personal column here. The four consents are reset
      // to "no" so that nothing can be sent to, or located for, an account that
      // no longer has an owner. referral_code, lifetime_points_earned and the
      // scan-history columns are not personal data and feed the points and
      // fraud records, so they stay.
      const { error } = await service
        .from("consumers")
        .update({
          city_id: null,
          marketing_opt_in: false,
          push_enabled: false,
          email_enabled: false,
          gps_fraud_opt_in: false,
          updated_by: userId,
        })
        .eq("id", userId);
      return toStep(error);
    },

    async deleteDevices(userId) {
      // Includes `fcm_token`, so no push can reach a device after this.
      const { error } = await service.from("user_devices").delete().eq("user_id", userId);
      return toStep(error);
    },

    async deleteFavorites(userId) {
      const { error } = await service.from("favorites").delete().eq("user_id", userId);
      return toStep(error);
    },

    async deleteNotifications(userId) {
      const { error } = await service.from("notifications").delete().eq("user_id", userId);
      return toStep(error);
    },

    async removeAvatarObject(publicUrl) {
      const path = objectPathFromPublicUrl(publicUrl);
      // Not one of ours (an OAuth provider's picture URL, say): nothing in our
      // bucket to remove, and the column pointing at it is already null.
      if (path === null) return { ok: true };
      const { error } = await service.storage.from(AVATARS_BUCKET).remove([path]);
      return toStep(error);
    },

    async disableAuthUser(userId) {
      // `user_metadata` is where signup put `full_name` and where an OAuth
      // provider puts a name, an email and a picture URL. GoTrue MERGES this
      // field on update and drops a key set to null, so every existing key is
      // named and nulled rather than replaced with `{}`, which would keep them.
      const existing = await service.auth.admin.getUserById(userId);
      if (existing.error !== null) return { ok: false, detail: existing.error.message };

      const clearedMetadata = Object.fromEntries(
        Object.keys(existing.data.user.user_metadata ?? {}).map((key) => [key, null]),
      );

      const { error } = await service.auth.admin.updateUserById(userId, {
        email: placeholderEmail(userId),
        // Confirmed in place: without this GoTrue would try to send a
        // confirmation message to the placeholder.
        email_confirm: true,
        ban_duration: PERMANENT_BAN,
        user_metadata: clearedMetadata,
      });
      return toStep(error);
    },

    async signOut() {
      // Errors deliberately not surfaced, same reasoning as signOut() in
      // identity/actions.ts: the local session is dropped before the Auth
      // server is called. The default scope is global, which also revokes the
      // refresh tokens of this account's other devices.
      await session.auth.signOut();
    },

    now: () => new Date(),

    logFailure(step, detail) {
      log.error("account deletion step failed", { step, detail });
    },
  };
}
