import "server-only";

import { createServiceRoleClient } from "@/lib/supabase/service";
import type { Json } from "@/lib/supabase/types";

// =============================================================================
// The audit trail for connection changes.
// =============================================================================
//
// docs/10-architecture/15-security.md's coverage list includes "signed-URL
// grants on documents" and every state change that matters; handing a third
// party read access to a tenant's Page - and taking it away again - is
// squarely in that class. This is also the only record that will exist of who
// connected what: `integration_connections` rows are mutable and a reconnect
// upserts over the previous state, so without these rows the history is gone.
//
// VERBS REGISTERED BY THIS SLICE (doc 25's code registry, and 0022's shape
// constraint requires the dot):
//   integration.connected     - a Page was connected or reconnected
//   integration.disconnected  - the merchant disconnected it
//   integration.revoked       - Meta's deauthorize webhook ended the grant
//   integration.expired       - a token was found dead on read
//   integration.published     - a campaign announcement was posted to the Page
//
// `integration.published` is the newest and the only one that records a WRITE
// to a third party on the merchant's behalf. It earns its row for that reason
// alone: `pages_manage_posts` is the strongest permission this app holds, and
// "who posted to our Page, and when" is a question a merchant will eventually
// ask. The row names the Page and Meta's post id, both of which are already
// public in the post's own URL.
//
// ACTOR KIND. Since 2026-12-10 the integration is admin-console only (doc 42's
// amendment), so every human action here is 'admin', and 0022's
// `audit_logs_admin_reason_required` then refuses a blank reason. Connect and
// publish have no reason field to type into, so they record the standing one
// below: it is true (the admin is acting for the business because the Meta app
// is unpublished) and it is what lets a later reader tell these rows from a
// merchant's own. A typed disconnect reason wins over it. The webhook writes
// 'system', which is what doc 25 reserves for a worker-initiated change with
// no human behind it.
//
// WHAT IS RECORDED, AND WHAT IS NOT. `before`/`after` carry the status, the
// external account id and the granted scopes. THEY NEVER CARRY A TOKEN, in
// plaintext or ciphertext. 0022 grants `before`/`after` to the tenant owner,
// so anything put in them is published to that tenant - and a ciphertext
// published to the tenant is one stolen key away from being a token. The Page
// id is fine: it is in every public Page URL.

const AUDIT_ENTITY_TYPE = "integration_connection";

/** The reason on an admin row when the admin typed none. Never blank: 0022. */
export const ADMIN_ON_BEHALF_REASON =
  "Managed from the Giya admin console on the business's behalf";

export const AUDIT_ACTIONS = {
  connected: "integration.connected",
  disconnected: "integration.disconnected",
  revoked: "integration.revoked",
  expired: "integration.expired",
  published: "integration.published",
} as const;

export type IntegrationAuditAction = (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS];

export interface ConnectionAuditInput {
  readonly action: IntegrationAuditAction;
  readonly businessId: string;
  readonly connectionId: string;
  /** `profiles.id`, or null for a system actor (the webhook). */
  readonly actorId: string | null;
  readonly actorKind: "admin" | "system";
  /** The role held AT THE TIME, denormalized per 0022's column comment. */
  readonly actorRole: string | null;
  // `Json`, matching the column, so a value that cannot survive a round trip
  // through jsonb is a compile error rather than a runtime surprise. Note what
  // the shape does NOT stop: a caller could put a token in here. Nothing in
  // the type system can prevent that, which is why the rule is stated at the
  // top of this file and asserted in the test suite instead.
  readonly before: Json | null;
  readonly after: Json | null;
  readonly reason: string | null;
}

export type AuditOutcome = { ok: true } | { ok: false; message: string };

/**
 * Write one connection audit row.
 *
 * A MISSING SERVICE-ROLE KEY IS A DOCUMENTED DEGRADED PATH, exactly as
 * src/features/customers/server/audit.ts documents it: refusing a disconnect
 * because a log line cannot be written would trade a real protection (the
 * merchant revoking a third party's access to their Page) for a record of it.
 * It logs loudly and reports success.
 *
 * A genuine INSERT ERROR is different - the credential is present and Postgres
 * refused - and is surfaced to the caller.
 */
export async function recordConnectionChange(
  input: ConnectionAuditInput,
): Promise<AuditOutcome> {
  const supabase = createServiceRoleClient();
  if (supabase === null) {
    console.warn(
      `[integrations/meta] no service-role key: ${input.action} on connection ${input.connectionId} was applied but not audited`,
    );
    return { ok: true };
  }

  const { error } = await supabase.from("audit_logs").insert({
    actor_id: input.actorId,
    actor_kind: input.actorKind,
    actor_role: input.actorRole,
    business_id: input.businessId,
    action: input.action,
    entity_type: AUDIT_ENTITY_TYPE,
    entity_id: input.connectionId,
    before: input.before,
    after: input.after,
    reason: input.reason,
  });

  if (error !== null) {
    console.error("[integrations/meta] could not write the connection audit row", error.message);
    return { ok: false, message: error.message };
  }

  return { ok: true };
}
