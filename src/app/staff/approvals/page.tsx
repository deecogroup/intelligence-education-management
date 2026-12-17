import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { DISCOUNT_REQUEST_STATUSES } from "@/db/schema";
import { manualDiscountsEnabled } from "@/features/manual-discounts/flag";
import { listDiscountRequests } from "@/features/manual-discounts/service";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";
import { tenantToday } from "@/lib/tenancy/today";
import { ApprovalsView } from "./approvals-view";

// Owner → Approvals (issue #147 AC2): manual discount requests of the caller's branches, waiting ones first by
// default. The owner (and a branch manager within the center's amount) approves, changes the amount to less, or
// declines with a note; everyone else sees the list without the buttons (accountants all of their branches, sales
// only requests on enrolments credited to them). HR and teachers are refused (403, audited) before anything is
// looked up. Behind FEATURE_MANUAL_DISCOUNTS (off: not found). Desktop table, cards at 375 px.
export default function ApprovalsPage({ searchParams }: PageProps<"/staff/approvals">) {
  return (
    <Suspense>
      <ApprovalsContent searchParams={searchParams} />
    </Suspense>
  );
}

const FILTERS = ["pending", "all", ...DISCOUNT_REQUEST_STATUSES.filter((s) => s !== "pending")] as const;

async function ApprovalsContent({ searchParams }: Pick<PageProps<"/staff/approvals">, "searchParams">) {
  // requireStaff reads the request first, so the flag (a runtime value) is never read while building.
  const session = await requireStaff();
  if (!manualDiscountsEnabled()) notFound();
  const t = await getTranslations("manualDiscounts");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("approvals.title")}</h1>;
  if (!(await checkPageAccess(session, "read", "discount_requests", null, { ownRows: true }))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const q = await searchParams;
  const rawFilter = typeof q.status === "string" ? q.status : "pending";
  const filter = (FILTERS as readonly string[]).includes(rawFilter) ? (rawFilter as (typeof FILTERS)[number]) : "pending";
  const rawBefore = typeof q.before === "string" && q.before.length <= 80 ? q.before : undefined;
  const data = await withTenant(session.ctx, async (tx) => {
    const result = await listDiscountRequests({ tx }, session, { status: filter === "all" ? undefined : filter, before: rawBefore });
    const { timeZone } = await tenantToday({ tx }, session.tenantId);
    return { result, timeZone };
  });
  if (!data.result.ok) throw new Error(`discount requests failed: ${data.result.error.code}`);
  const { items, nextBefore, counts } = data.result.data;
  const href = (status: string, before?: string) => `/staff/approvals?status=${status}${before ? `&before=${encodeURIComponent(before)}` : ""}`;
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      {heading}
      <p className="text-sm text-muted-foreground">{session.role === "sales" ? t("approvals.introOwn") : t("approvals.intro")}</p>
      <nav aria-label={t("approvals.filterLabel")} className="flex flex-wrap gap-2" data-testid="approvals-filters">
        {FILTERS.map((f) => (
          <Button key={f} asChild variant={f === filter ? "default" : "outline"} size="sm" className="h-touch md:h-9">
            <Link href={href(f)} aria-current={f === filter ? "page" : undefined} data-testid={`approvals-filter-${f}`}>
              {t(`approvals.filter.${f}`)}
              {f === "pending" ? ` (${counts.pending})` : ""}
            </Link>
          </Button>
        ))}
      </nav>
      {items.length === 0 ? (
        <EmptyState title={t("approvals.empty.title")} description={filter === "pending" ? t("approvals.empty.pending") : t("approvals.empty.other")} />
      ) : (
        <ApprovalsView items={items} timeZone={data.timeZone} />
      )}
      {nextBefore ? (
        <Button asChild variant="outline" size="lg">
          <Link href={href(filter, nextBefore)}>{t("approvals.more")}</Link>
        </Button>
      ) : null}
    </div>
  );
}
