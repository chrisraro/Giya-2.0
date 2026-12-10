import "server-only";

import {
  listMerchantAliases,
  listReceiptTemplates,
  type MerchantAliasRow,
  type ReceiptTemplateRow,
} from "./repo";

// ===========================================================================
// What /business/templates shows: the receipt templates a business really has
// and the receipt names its reviewers have really taught the matcher.
//
// READ-ONLY, and that is the honest scope rather than a stub. Doc 32 section 6
// specifies upload, the OCR test run and a hint editor; none of those write
// paths exist yet (no `invoice-templates` upload action, no
// `/receipt-templates/{id}/test` route), so this module only reports what is
// stored. The screen it replaced showed a hard-coded "GRAND CAFE" template to
// every merchant as if it were theirs.
// ===========================================================================

/**
 * `in_use`   - active and validated: the only state doc 36's pipeline loads.
 * `untested` - active but never passed a test run, so it is reading nothing.
 * `retired`  - `is_active = false`: kept as evidence, not used.
 */
export type TemplateStatus = "in_use" | "untested" | "retired";

export interface TemplateSummary {
  id: string;
  name: string;
  /** `pos` | `invoice` | `handwritten` per 0017's check; passed through as stored. */
  sourceKind: string;
  version: number;
  status: TemplateStatus;
  updatedAt: string;
  merchantAliases: string[];
  dateFormats: string[];
  totalKeywords: string[];
  receiptNoRegex: string | null;
}

export interface LearnedAlias {
  id: string;
  alias: string;
  /** `learned` (one tap in the review queue) or `configured`, per 0034. */
  source: string;
  createdAt: string;
}

export interface TemplateOverview {
  templates: TemplateSummary[];
  learnedAliases: LearnedAlias[];
}

export type TemplateOverviewResult = { ok: true; data: TemplateOverview } | { ok: false };

export function templateStatus(row: {
  is_active: boolean;
  validated_at: string | null;
}): TemplateStatus {
  // Retired wins over validated: a template that passed its test and was then
  // switched off is not reading receipts, whatever its test history says.
  if (!row.is_active) return "retired";
  return row.validated_at === null ? "untested" : "in_use";
}

/**
 * `parse_config` is jsonb authored by business staff, so its shape is a hope
 * and not a type. Anything that is not a non-empty string is dropped: a hint
 * that is missing or malformed is shown as missing, never replaced by a
 * default that would read as the merchant's own setting.
 */
function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim() !== "");
}

function toSummary(row: ReceiptTemplateRow): TemplateSummary {
  const config: Record<string, unknown> =
    typeof row.parse_config === "object" && row.parse_config !== null && !Array.isArray(row.parse_config)
      ? row.parse_config
      : {};
  const regex = config.receipt_no_regex;

  return {
    id: row.id,
    name: row.name,
    sourceKind: row.source_kind,
    version: row.version,
    status: templateStatus(row),
    updatedAt: row.updated_at,
    merchantAliases: stringList(config.merchant_aliases),
    dateFormats: stringList(config.date_formats),
    totalKeywords: stringList(config.total_keywords),
    receiptNoRegex: typeof regex === "string" && regex.trim() !== "" ? regex : null,
  };
}

function toLearnedAlias(row: MerchantAliasRow): LearnedAlias {
  return { id: row.id, alias: row.alias, source: row.source, createdAt: row.created_at };
}

/**
 * `businessId` must come from `resolveStaffContext`, never from the request.
 *
 * A failed read is `{ ok: false }`, not an empty overview: the page turns an
 * empty overview into "you have no templates", which must stay a statement
 * about the business and not about the database's mood.
 */
export async function loadTemplateOverview(businessId: string): Promise<TemplateOverviewResult> {
  try {
    const [templates, aliases] = await Promise.all([
      listReceiptTemplates(businessId),
      listMerchantAliases(businessId),
    ]);
    return {
      ok: true,
      data: { templates: templates.map(toSummary), learnedAliases: aliases.map(toLearnedAlias) },
    };
  } catch (error) {
    console.error(`[receipts/templates] could not load templates for business ${businessId}`, error);
    return { ok: false };
  }
}
