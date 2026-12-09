import { redirect } from "next/navigation";

import { EmptyState } from "@/components/consumer/empty-state";
import { Card } from "@/components/ui/card";
import { resolveStaffContext } from "@/features/businesses/server/resolve-owner-business";
import { RECEIPT_TEMPLATE_ROLES } from "@/features/receipts/templates/roles";
import {
  loadTemplateOverview,
  type LearnedAlias,
  type TemplateStatus,
  type TemplateSummary,
} from "@/features/receipts/templates/server/service";
import { cn } from "@/lib/utils";

// /business/templates - receipt templates (doc 32 section 6), READ-ONLY.
//
// What this screen is allowed to show is what the business has stored:
// `receipt_templates` rows (0017) and the receipt names its reviewers taught
// the matcher (`business_merchant_aliases`, 0034). It used to render a
// hard-coded "GRAND CAFE" template, two regexes and an "Upload Sample Receipt"
// button wired to nothing, to every merchant, as if it were their
// configuration. Upload, the OCR test run and the hint editor that doc 32
// specifies do not exist yet, so there are no controls here: a button that
// does nothing is a small lie, and this page had been telling a large one.
//
// Lives under (portal) so the layout's membership and suspended-business gates
// run for it; it previously sat outside the group and skipped both.
//
// TENANCY: the business id comes from `resolveStaffContext` and nowhere else.
export const dynamic = "force-dynamic";

const STATUS_LABEL: Record<TemplateStatus, string> = {
  in_use: "In use",
  untested: "Not tested yet",
  retired: "Retired",
};

/** Only the state that is actually reading receipts gets the emphasis colour. */
const STATUS_CLASS: Record<TemplateStatus, string> = {
  in_use: "bg-primary-container text-on-primary-container",
  untested: "bg-surface-container-highest text-on-surface-variant",
  retired: "bg-surface-container-highest text-on-surface-variant",
};

/** 0017's `source_kind` check. An unknown value is shown as stored, not guessed at. */
const SOURCE_KIND_LABEL: Record<string, string> = {
  pos: "POS receipt",
  invoice: "Invoice",
  handwritten: "Handwritten",
};

const ALIAS_SOURCE_LABEL: Record<string, string> = {
  learned: "Learned from a reviewed receipt",
  configured: "Added by your team",
};

function formatDate(iso: string): string {
  return new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", dateStyle: "medium" }).format(
    new Date(iso),
  );
}

function HintRow({ label, values }: { label: string; values: string[] }) {
  if (values.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <dt className="text-label-s text-on-surface-variant">{label}</dt>
      <dd className="flex flex-wrap gap-1.5">
        {values.map((value, index) => (
          <span
            key={`${value}-${index}`}
            className="rounded-md3-xs bg-surface-container px-2 py-0.5 font-mono text-label-s break-all text-on-surface"
          >
            {value}
          </span>
        ))}
      </dd>
    </div>
  );
}

function TemplateItem({ template }: { template: TemplateSummary }) {
  const headingId = `template-${template.id}`;
  const hasHints =
    template.merchantAliases.length > 0 ||
    template.dateFormats.length > 0 ||
    template.totalKeywords.length > 0 ||
    template.receiptNoRegex !== null;

  return (
    <li aria-labelledby={headingId}>
      <Card variant="outlined" className="flex flex-col gap-3 p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 id={headingId} className="text-title-m break-words text-on-surface">
              {template.name}
            </h3>
            <p className="text-body-s text-on-surface-variant">
              {SOURCE_KIND_LABEL[template.sourceKind] ?? template.sourceKind} · Version{" "}
              {template.version} · Updated {formatDate(template.updatedAt)}
            </p>
          </div>
          <span
            className={cn(
              "shrink-0 rounded-full px-2.5 py-0.5 text-label-m",
              STATUS_CLASS[template.status],
            )}
          >
            {STATUS_LABEL[template.status]}
          </span>
        </div>

        {template.status === "untested" ? (
          <p className="text-body-s text-on-surface-variant">
            Giya only reads receipts with a template once it has passed a test run.
          </p>
        ) : null}

        {hasHints ? (
          <dl className="flex flex-col gap-3 border-t border-outline-variant pt-3">
            <HintRow label="Receipt names" values={template.merchantAliases} />
            <HintRow label="Date formats" values={template.dateFormats} />
            <HintRow label="Total keywords" values={template.totalKeywords} />
            <HintRow
              label="Receipt number pattern"
              values={template.receiptNoRegex === null ? [] : [template.receiptNoRegex]}
            />
          </dl>
        ) : null}
      </Card>
    </li>
  );
}

function LearnedAliasList({ aliases }: { aliases: LearnedAlias[] }) {
  return (
    <ul className="flex flex-col divide-y divide-outline-variant rounded-md3-md border border-outline-variant bg-surface">
      {aliases.map((alias) => (
        <li key={alias.id} className="flex flex-col gap-0.5 px-4 py-3">
          <span className="font-mono text-body-m break-all text-on-surface">{alias.alias}</span>
          <span className="text-body-s text-on-surface-variant">
            {ALIAS_SOURCE_LABEL[alias.source] ?? alias.source} · {formatDate(alias.createdAt)}
          </span>
        </li>
      ))}
    </ul>
  );
}

export default async function TemplatesPage() {
  const context = await resolveStaffContext(RECEIPT_TEMPLATE_ROLES);
  if (context === null) {
    // The portal layout already redirected non-members; reaching here means an
    // active member whose role cannot manage templates (doc 01 matrix:
    // marketing and staff are excluded, see RECEIPT_TEMPLATE_ROLES).
    redirect("/business/dashboard");
  }

  const overview = await loadTemplateOverview(context.businessId);

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-8">
      <header>
        <h1 className="text-headline-s text-on-surface">Receipt Templates</h1>
        <p className="mt-1 text-body-s text-on-surface-variant">
          How Giya recognises and reads receipts from {context.businessName}.
        </p>
      </header>

      {!overview.ok ? (
        // Not the empty state below: "you have none" must never be what an
        // outage looks like.
        <EmptyState
          icon="error"
          title="Could not load your receipt templates"
          body="Refresh to try again."
        />
      ) : (
        <>
          <section aria-labelledby="templates-heading" className="flex flex-col gap-3">
            <h2 id="templates-heading" className="text-title-l text-on-surface">
              Templates
            </h2>
            {overview.data.templates.length === 0 ? (
              <EmptyState
                icon="receipt_long"
                title="No receipt templates yet"
                body="Adding templates from this screen is not available yet. Until then Giya reads your customers' receipts with its general reader, and anything it is unsure about goes to your review queue."
                action={{ label: "Open review queue", href: "/business/receipts" }}
                className="border border-outline-variant"
              />
            ) : (
              <ul className="flex flex-col gap-3">
                {overview.data.templates.map((template) => (
                  <TemplateItem key={template.id} template={template} />
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="aliases-heading" className="flex flex-col gap-3">
            <div>
              <h2 id="aliases-heading" className="text-title-l text-on-surface">
                Receipt names Giya accepts
              </h2>
              <p className="mt-1 text-body-s text-on-surface-variant">
                The name printed at the top of your receipts when it differs from your shop name.
                A receipt headed with one of these counts as yours.
              </p>
            </div>
            {overview.data.learnedAliases.length === 0 ? (
              <p className="rounded-md3-md border border-outline-variant px-4 py-3 text-body-m text-on-surface-variant">
                None yet. When you approve a receipt in the review queue you can tell Giya to always
                accept its header, and it will appear here.
              </p>
            ) : (
              <LearnedAliasList aliases={overview.data.learnedAliases} />
            )}
          </section>
        </>
      )}
    </div>
  );
}
