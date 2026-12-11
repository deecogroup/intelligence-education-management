import { DownloadIcon } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { withTenant } from "@/db";
import { previousRange } from "@/features/student-reports/model";
import { monthOf, parseStudentReportParams, reportMonths, studentReportQuery } from "@/features/student-reports/params";
import { getStudentReport, studentReportBranchIds } from "@/features/student-reports/service";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { todayIn } from "@/lib/format/date";
import { checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { StudentReportCharts } from "./student-charts";

// Reports > Students (issue #169, chart-first since #300 and ADR 0014): new enrolments, renewals,
// returning students and leavers by reason as summary cards with the change against the previous
// period, monthly trend charts, a branch comparison and (folded away) the tables, each figure and
// bar opening the student list behind it, with an Excel export. Office staff screen, desktop-first. Owner,
// branch managers, accountants and sales of their branches (no money in it); HR and teachers see a
// refusal (403, audited) before anything is looked up. Filters live in the URL (a plain GET form).
export default function StudentReportPage({ searchParams }: PageProps<"/staff/reports/students">) {
  return (
    <Suspense>
      <StudentReportContent searchParams={searchParams} />
    </Suspense>
  );
}

const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:h-10 md:text-sm";

async function StudentReportContent({ searchParams }: Pick<PageProps<"/staff/reports/students">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("studentReport");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const raw = await searchParams;
  const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
  const currentMonth = monthOf(todayIn(zone));
  const params = parseStudentReportParams(raw, currentMonth);
  // Before any lookup: HR and teachers, and a branch named in the URL that is not the user's, are
  // refused and audited (issue #6, AC7).
  if (!(await checkPageAccess(session, "read", "student_reports", params.branchId))) {
    return (
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const scope = await getBranchScope();
  const branchIds = studentReportBranchIds(session, params.branchId, scope.branchIds);
  const prevRange = previousRange(params.from, params.to);
  const [branches, [report, previous]] = await Promise.all([
    listAllowedBranches(session),
    // Only the previous period's totals are used (the comparison on the summary cards).
    withTenant(session.ctx, (tx) =>
      Promise.all([
        getStudentReport(tx, session.ctx, { branchIds, from: params.from, to: params.to }),
        getStudentReport(tx, session.ctx, { branchIds, ...prevRange }),
      ]),
    ),
  ]);
  const showBranch = session.branchIds.length > 1;
  const exportHref = `/api/reports/students/export${studentReportQuery({ branchId: params.branchId, from: params.from, to: params.to })}`;
  const monthLabel = (m: string) => t("monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const shortMonth = (m: string) => t("monthShort", { month: m.slice(5), year: m.slice(0, 4) });
  const months = reportMonths(currentMonth);
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {heading}
        <Button asChild variant="outline">
          <a href={exportHref} data-testid="student-report-export">
            <DownloadIcon aria-hidden />
            {t("exportButton")}
          </a>
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      <form method="get" action="/staff/reports/students" role="search" aria-label={t("filters.label")} className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="student-report-filters">
        {showBranch ? (
          <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1">
            <Label htmlFor="student-report-branch">{t("filters.branch")}</Label>
            <select id="student-report-branch" name="branch" defaultValue={params.branchId ?? ""} className={nativeSelect}>
              <option value="">{t("filters.branchAny")}</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        {(["from", "to"] as const).map((name) => (
          <div key={name} className="col-span-1 flex flex-col gap-1.5">
            <Label htmlFor={`student-report-${name}`}>{t(`filters.${name}`)}</Label>
            <select id={`student-report-${name}`} name={name} defaultValue={params[name]} className={nativeSelect}>
              {months.map((m) => (
                <option key={m} value={m}>
                  {monthLabel(m)}
                </option>
              ))}
            </select>
          </div>
        ))}
        {params.hidden.length > 0 ? <input type="hidden" name="hide" value={params.hidden.join(",")} /> : null}
        <div className="col-span-2 flex items-end gap-2 lg:col-span-1">
          <Button type="submit">{t("filters.apply")}</Button>
        </div>
      </form>
      {params.branchProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="student-report-branch-problem">
          {t("filters.branchProblem")}
        </p>
      ) : null}
      <p className="text-sm font-medium" data-testid="student-report-period">
        {t("period", { from: shortMonth(params.from), to: shortMonth(params.to) })}
      </p>

      <StudentReportCharts
        report={report}
        previousTotal={previous.total}
        from={params.from}
        to={params.to}
        previousFrom={prevRange.from}
        previousTo={prevRange.to}
        currentMonth={currentMonth}
        selectedBranchId={params.branchId}
        selectedBranchName={params.branchId ? (branches.find((b) => b.id === params.branchId)?.name ?? null) : null}
        showBranch={showBranch}
        hidden={params.hidden}
      />
    </div>
  );
}
