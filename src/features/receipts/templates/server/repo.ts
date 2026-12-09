import "server-only";

import { createClient } from "@/lib/supabase/server";

// ===========================================================================
// Read side of /business/templates. The only DB access for this slice.
//
// Both reads run under the CALLER'S OWN SESSION, not the service role: 0017's
// `receipt_templates_staff_select` and 0034's
// `business_merchant_aliases_staff_select` already let an owner or manager read
// exactly their own tenant's rows, so RLS is a second fence behind the explicit
// `business_id` predicate rather than something this module has to re-create.
// (The pipeline's own loaders in ../../server/process.ts are service-role
// because a worker has no session; this screen does.)
//
// Both THROW on a failed read. An empty array means "this business has none",
// and the page renders that as an empty state, so an outage must not be able
// to produce one.
// ===========================================================================

/**
 * The columns the summary screen shows, and nothing else. Deliberately absent:
 * `layout_text` and `embedding` (0024's retrieval internals), `sample_path` (a
 * private-bucket object key) and `ocr_test_result` (nothing renders it yet).
 */
const TEMPLATE_COLUMNS =
  "id, name, source_kind, version, is_active, validated_at, updated_at, parse_config";

export async function listReceiptTemplates(businessId: string) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("receipt_templates")
    .select(TEMPLATE_COLUMNS)
    .eq("business_id", businessId)
    .is("deleted_at", null)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true });

  if (error !== null) {
    throw new Error(`listReceiptTemplates: read failed: ${error.message}`);
  }
  return data ?? [];
}

export type ReceiptTemplateRow = Awaited<ReturnType<typeof listReceiptTemplates>>[number];

export async function listMerchantAliases(businessId: string) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("business_merchant_aliases")
    .select("id, alias, source, created_at")
    .eq("business_id", businessId)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true });

  if (error !== null) {
    throw new Error(`listMerchantAliases: read failed: ${error.message}`);
  }
  return data ?? [];
}

export type MerchantAliasRow = Awaited<ReturnType<typeof listMerchantAliases>>[number];
