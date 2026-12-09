import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { createServiceRoleClient } from "@/lib/supabase/service";
import type { Database, Json } from "@/lib/supabase/types";

import {
  AUDIT_PAGE_SIZE,
  decodeAuditCursor,
  encodeAuditCursor,
  summariseChange,
} from "./audit-presenter";
import type { AuditLogFilters, AuditLogItem, AuditLogPage } from "./types";

// ===========================================================================
// The `/admin/audit` reader (doc 31 section 10). READ-ONLY, and it could not be
// anything else: 0022 revokes update/delete/truncate on `audit_logs` from every
// role including service_role, and two triggers stand behind the revokes.
//
// SERVICE ROLE, because 0022 deliberately ships NO admin select policy (the
// claim hook is not enabled on this project, so a claim-based policy would
// silently deny). Platform-level rows (`business_id` null: suspensions, admin
// roster changes, flag flips) are visible to no tenant and only here. The fence
// is `resolveAdminContext()` in the page.
//
// COLUMNS ARE NAMED, and `ip` / `user_agent` are not among them. 0022 withholds
// those two from tenant owners as the actor's network address and device
// fingerprint; doc 31 puts them in a per-row expand this slice does not build,
// so the list does not read what it does not show.
//
// `before` and `after` ARE read, and never returned: they are reduced here to
// `changeSummary` so no caller of this module can render unbounded jsonb.
//
// Docs: docs/30-modules/31-admin-portal.md section 10,
// docs/20-data/25-schema-platform.md, supabase/migrations/0022_audit_logs.sql.
// ===========================================================================

export interface AuditLogDeps {
  /** MUST be the service-role client. */
  supabase: SupabaseClient<Database>;
}

export function defaultAuditLogDeps(): AuditLogDeps | null {
  const supabase = createServiceRoleClient();
  if (supabase === null) {
    console.error(
      "[admin/audit-log] SUPABASE_SERVICE_ROLE_KEY is not configured; the audit log cannot be read",
    );
    return null;
  }
  return { supabase };
}

interface AuditRow {
  id: string;
  created_at: string;
  actor_id: string | null;
  actor_kind: string;
  actor_role: string | null;
  business_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  before: Json | null;
  after: Json | null;
  reason: string | null;
}

const AUDIT_COLUMNS =
  "id, created_at, actor_id, actor_kind, actor_role, business_id, action, entity_type, entity_id, before, after, reason";

/** `_` is a LIKE wildcard and legal in a verb, so a prefix must escape it. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

/**
 * One page of the audit log, newest first. Null means the read failed; the
 * screen must not present that as "nothing was ever recorded".
 *
 * `filters` must come from `parseAuditFilters` and `cursor` is validated here
 * by `decodeAuditCursor` - a malformed cursor is ignored (first page) rather
 * than interpolated.
 */
export async function listAuditLog(
  filters: AuditLogFilters,
  cursor: string | undefined,
  deps: AuditLogDeps | null = defaultAuditLogDeps(),
): Promise<AuditLogPage | null> {
  if (deps === null) return null;

  let read = deps.supabase.from("audit_logs").select(AUDIT_COLUMNS);

  if (filters.actionPrefix !== null) {
    read = read.like("action", `${escapeLike(filters.actionPrefix)}%`);
  }
  if (filters.businessId !== null) read = read.eq("business_id", filters.businessId);
  if (filters.actorId !== null) read = read.eq("actor_id", filters.actorId);

  const after = decodeAuditCursor(cursor);
  if (after !== null) {
    // Strictly older than the cursor row in (created_at, id) order. The
    // timestamp is quoted because it contains `:` and `+`, which are syntax
    // inside a PostgREST `or()`; both values passed a strict shape check above.
    read = read.or(
      `created_at.lt."${after.createdAt}",and(created_at.eq."${after.createdAt}",id.lt.${after.id})`,
    );
  }

  // One more than a page: the 51st row is how "there is a next page" is known
  // without a second count query.
  const { data, error } = await read
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(AUDIT_PAGE_SIZE + 1);

  if (error !== null) {
    console.error("[admin/audit-log] audit read failed", error);
    return null;
  }

  const fetched = (data ?? []) as unknown as AuditRow[];
  const rows = fetched.slice(0, AUDIT_PAGE_SIZE);
  const last = rows[rows.length - 1];
  const nextCursor =
    fetched.length > AUDIT_PAGE_SIZE && last !== undefined
      ? encodeAuditCursor(last.created_at, last.id)
      : null;

  const names = await loadActorNames(
    deps,
    rows.map((row) => row.actor_id),
  );

  return {
    nextCursor,
    items: rows.map(
      (row) =>
        ({
          id: row.id,
          createdAt: row.created_at,
          actorId: row.actor_id,
          actorKind: row.actor_kind,
          actorRole: row.actor_role,
          actorName: row.actor_id === null ? null : (names.get(row.actor_id) ?? null),
          businessId: row.business_id,
          action: row.action,
          entityType: row.entity_type,
          entityId: row.entity_id,
          reason: row.reason,
          changeSummary: summariseChange(row.before, row.after),
        }) satisfies AuditLogItem,
    ),
  };
}

/** Display names only: the same minimisation `queue.ts#loadDisplayNames` makes. */
async function loadActorNames(
  deps: AuditLogDeps,
  actorIds: readonly (string | null)[],
): Promise<Map<string, string>> {
  const unique = Array.from(new Set(actorIds.filter((id): id is string => id !== null)));
  if (unique.length === 0) return new Map();

  const { data, error } = await deps.supabase
    .from("profiles")
    .select("id, display_name")
    .in("id", unique);

  if (error !== null) {
    console.error("[admin/audit-log] actor name read failed", error);
    return new Map();
  }
  return new Map(
    ((data ?? []) as Array<{ id: string; display_name: string }>).map((row) => [
      row.id,
      row.display_name,
    ]),
  );
}
