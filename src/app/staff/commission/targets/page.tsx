import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { monthOfDate, parseMonth } from "@/features/commission/form";
import { targetPickerMonths } from "@/features/sales-targets/form";
import { listSalesTargets } from "@/features/sales-targets/service";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { todayIn } from "@/lib/format/date";
import { checkPageAccess, listAllowedBranches } from "@/lib/permissions";
import { TargetFilters } from "./target-filters";
import { TargetsBranch } from "./targets-branch";

// Monthly sales targets (issue #150, slice D). Owner, branch managers and accountants: a grid per branch
// (desktop first) with the branch total; the owner (and branch managers when the center allows it) edit
// inline, everyone else reads. Sales: "Chỉ tiêu của tôi", their own target and revenue so far per branch
// (phone first). HR and teachers get the refusal page (403, audited) before anything is looked up.
// Filters live in the URL: `month` (YYYY-MM) and `branchId`.
export default function TargetsPage({ searchParams }: PageProps<"/staff/commission/targets">) {
  return (
    <Suspense>
      <TargetsContent searchParams={searchParams} />
    </Suspense>
  );
}

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";

async function TargetsContent({ searchParams }: Pick<PageProps<"/staff/commission/targets">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("salesTargets");
  const isSales = session.role === "sales";
  const raw = await searchParams;
  const monthRaw = first(raw.month);
  const monthParam = monthRaw === "" ? undefined : (parseMonth(monthRaw) ?? undefined);
  const monthProblem = monthRaw !== "" && monthParam === undefined;
  const branchParsed = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.exec(first(raw.branchId));
  const branchId = branchParsed ? branchParsed[0].toLowerCase() : null;
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{isSales ? t("titleMine") : t("title")}</h1>;
  if (!(await checkPageAccess(session, "read", "sales_targets", branchId, { subjectUserId: isSales ? session.userId : undefined }))) {
    return (
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
  const currentMonth = monthOfDate(todayIn(zone));
  const [branches, result] = await Promise.all([
    listAllowedBranches(session),
    withTenant(session.ctx, (tx) => listSalesTargets({ tx }, session, { month: monthParam, branchId: branchId ?? undefined })),
  ]);
  if (!result.ok) throw new Error(`sales targets failed: ${result.error.code}`);
  const { month, branches: groups } = result.data;
  const problem = monthProblem ? (
    <p role="alert" className="text-sm text-destructive" data-testid="target-month-problem">
      {t("monthProblem")}
    </p>
  ) : null;
  const anyEdit = groups.some((g) => g.canEdit);

  return (
    <div className={isSales ? "mx-auto flex w-full max-w-3xl flex-col gap-5" : "mx-auto flex w-full max-w-7xl flex-col gap-6"}>
      {heading}
      <p className="text-sm text-muted-foreground">{isSales ? t("introMine") : t("intro")}</p>
      <TargetFilters month={month} months={targetPickerMonths(currentMonth, month)} branchId={isSales ? null : branchId} branches={isSales ? [] : branches} />
      {problem}
      {!isSales && !anyEdit ? (
        <p className="text-sm text-muted-foreground" data-testid="target-readonly-note">
          {t("readOnlyNote")}
        </p>
      ) : null}
      {groups.length === 0 || groups.every((g) => g.people.length === 0 && !g.canEdit) ? (
        <EmptyState
          title={isSales ? t("empty.mineTitle") : t("empty.title")}
          description={isSales ? t("empty.mineDescription") : t("empty.description")}
        />
      ) : (
        groups.map((g) => <TargetsBranch key={g.branchId} month={month} group={g} mine={isSales} showBranchName={groups.length > 1 || isSales} />)
      )}
    </div>
  );
}
