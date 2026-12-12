import { DownloadIcon } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { DashboardSkeleton } from "@/components/charts/dashboard-panel";
import { DashboardHeader, FilterBar, periodPresets } from "@/components/charts/filter-bar";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { withTenant } from "@/db";
import { previousRange } from "@/features/student-reports/model";
import { monthOf, parseStudentReportParams, studentReportQuery } from "@/features/student-reports/params";
import { getStudentDashboardExtras, getStudentReport, studentReportBranchIds } from "@/features/student-reports/service";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { todayIn } from "@/lib/format/date";
import { allowedBranchIdsFor, checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { StudentDashboard } from "./student-dashboard";
import { StudentReportTables } from "./student-tables";

// Reports > Students (issue #169, chart-first since #300 and ADR 0014, an analytics dashboard since #384): tiles with the
// change against the previous period and a sparkline (students on the books, new enrolments, leavers, paused), a monthly
// trend of new enrolments and leavers, leavers by reason and new enrolments by course and by branch, the tables folded away,
// each figure opening the student list behind it, with an Excel export. Office staff screen, desktop-first. Owner, branch
// managers, accountants and sales of their branches (no money in it; paused students only for the roles that read pauses);
// HR and teachers see a refusal (403, audited) before anything is looked up. Filters live in the URL: the period presets are
// links (`months=` resolved to from/to by the parser), the branch picker a plain GET form.
export default function StudentReportPage({ searchParams }: PageProps<"/staff/reports/students">) {
  return (
    <Suspense fallback={<Loading />}>
      <StudentReportContent searchParams={searchParams} />
    </Suspense>
  );
}

async function Loading() {
  const r = await getTranslations("reportDashboard");
  return (
    <div className="mx-auto w-full max-w-6xl">
      <DashboardSkeleton label={r("loading")} />
    </div>
  );
}

async function StudentReportContent({ searchParams }: Pick<PageProps<"/staff/reports/students">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("studentReport");
  const r = await getTranslations("reportDashboard");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const raw = await searchParams;
  const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
  const currentMonth = monthOf(todayIn(zone));
  const params = parseStudentReportParams(raw, currentMonth);
  // Before any lookup: HR and teachers, and a branch named in the URL that is not the user's, are
  // refused and audited (issue #6, AC7).
  if (!(await checkPageAccess(session, "read", "student_reports", params.branchId))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const scope = await getBranchScope();
  const branchIds = studentReportBranchIds(session, params.branchId, scope.branchIds);
  const prevRange = previousRange(params.from, params.to);
  // Paused students come from the pause table, which only the owner, branch managers and accountants read: the tile is
  // there only when the user may read pauses at every branch in scope (never a silent zero for sales).
  const pauseAllowed = new Set(allowedBranchIdsFor(session, "read", "pauses"));
  const showPaused = branchIds.length > 0 && branchIds.every((id) => pauseAllowed.has(id));
  const [branches, [report, previous, extras]] = await Promise.all([
    listAllowedBranches(session),
    // One grouped query per figure for the whole range (the previous period's totals are only the tiles' comparison).
    withTenant(session.ctx, (tx) =>
      Promise.all([
        getStudentReport(tx, session.ctx, { branchIds, from: params.from, to: params.to }),
        getStudentReport(tx, session.ctx, { branchIds, ...prevRange }),
        getStudentDashboardExtras(tx, session.ctx, { branchIds, from: params.from, to: params.to, withPauses: showPaused }),
      ]),
    ),
  ]);
  const showBranch = session.branchIds.length > 1;
  const path = "/staff/reports/students";
  const exportHref = `/api/reports/students/export${studentReportQuery({ branchId: params.branchId, from: params.from, to: params.to })}`;
  const tableOpen = (Array.isArray(raw.table) ? raw.table[0] : raw.table) === "1";
  const tableHref = `${path}${studentReportQuery({ branchId: params.branchId, from: params.from, to: params.to })}&table=1#student-report-data`;
  const presets = periodPresets(
    path,
    { branch: params.branchId },
    params.months,
    { 1: r("presets.1"), 3: r("presets.3"), 6: r("presets.6"), 12: r("presets.12") },
  );

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 lg:gap-4">
      <DashboardHeader title={t("title")} subtitle={t("subtitle")} testId="student-report-header" />
      <FilterBar
        action={path}
        label={r("filterLabel")}
        testId="student-report-filters"
        presets={presets}
        presetsLabel={r("presetsLabel")}
        branch={showBranch ? { label: t("filters.branch"), allLabel: t("filters.branchAny"), value: params.branchId, options: branches } : undefined}
        // A custom range from an old link or the list's back link stays through the branch form; a preset is carried as `months`.
        hidden={params.months ? { months: params.months } : { from: params.from, to: params.to }}
        applyLabel={r("apply")}
        actions={
          <Button asChild variant="outline">
            <a href={exportHref} data-testid="student-report-export">
              <DownloadIcon aria-hidden />
              {t("exportButton")}
            </a>
          </Button>
        }
      />
      {params.branchProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="student-report-branch-problem">
          {t("filters.branchProblem")}
        </p>
      ) : null}

      <StudentDashboard
        report={report}
        previousTotal={previous.total}
        headcount={extras.headcount}
        showPaused={showPaused}
        newByCourse={extras.newByCourse}
        from={params.from}
        to={params.to}
        currentMonth={currentMonth}
        selectedBranchId={params.branchId}
        showBranch={showBranch}
        tableOpen={tableOpen}
        tableHref={tableHref}
        tables={<StudentReportTables report={report} from={params.from} to={params.to} selectedBranchId={params.branchId} showBranch={showBranch} />}
      />
    </div>
  );
}
