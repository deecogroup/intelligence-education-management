import { ArrowLeftIcon } from "lucide-react";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { NO_LEVEL_KEY } from "@/features/student-reports/level-key";
import { monthOf, parseStudentReportListParams, studentReportQuery } from "@/features/student-reports/params";
import { listStudentReportItems, recordStudentReportListView, resolveCourseFilter, studentReportBranchIds, STUDENT_REPORT_LIST_PAGE_MAX } from "@/features/student-reports/service";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { beginPageView } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { todayIn } from "@/lib/format/date";
import { checkPageAccess, getBranchScope } from "@/lib/permissions";
import { StudentReportList } from "./student-list";

// Reports > Students > list (issue #169 AC2): the students behind one figure of the report (new
// enrolments, renewals, returning students, or leavers, with an optional month and reason). Same
// roles and branch rules as the report; HR and teachers are refused (403, audited) before anything
// is read. Every load writes `student_report.list_viewed`. At most 200 rows; the file has more.
export default function StudentReportListPage({ searchParams }: PageProps<"/staff/reports/students/list">) {
  return (
    <Suspense>
      <StudentReportListContent searchParams={searchParams} />
    </Suspense>
  );
}

async function StudentReportListContent({ searchParams }: Pick<PageProps<"/staff/reports/students/list">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("studentReport");
  const raw = await searchParams;
  const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
  const params = parseStudentReportListParams(raw, monthOf(todayIn(zone)));
  if (!(await checkPageAccess(session, "read", "student_reports", params.branchId))) {
    return (
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
        <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
        <ForbiddenState />
      </div>
    );
  }
  const back = (
    <Link href={`/staff/reports/students${studentReportQuery({ branchId: params.branchId, from: params.from, to: params.to })}`} className="inline-flex items-center gap-1 text-sm underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none" data-testid="student-report-back">
      <ArrowLeftIcon className="size-4" aria-hidden />
      {t("list.back")}
    </Link>
  );
  if (params.kind === null || params.problem) {
    return (
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-4">
        {back}
        <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
        <p role="alert" className="text-sm text-destructive" data-testid="student-report-list-problem">
          {t("list.problem")}
        </p>
      </div>
    );
  }
  const kind = params.kind;
  const scope = await getBranchScope();
  const branchIds = studentReportBranchIds(session, params.branchId, scope.branchIds);
  const audit = await beginPageView();
  const result = await withTenant(session.ctx, async (tx) => {
    // The course comparison's drill-down (#505): the same course filter the figure was counted with.
    const narrowing = await resolveCourseFilter(tx, { courseId: params.courseId, level: params.level });
    const narrow = params.courseId ? ({ by: "course", courseId: params.courseId } as const) : params.level ? ({ by: "level" } as const) : undefined;
    const query = { branchIds, from: params.from, to: params.to, kind, month: params.month ?? undefined, leavingReason: params.leavingReason ?? undefined, consent: params.consent ?? undefined, courseIds: narrowing?.ids, narrow };
    const r = await listStudentReportItems(tx, session.ctx, query);
    await recordStudentReportListView(tx, session.ctx, query, r.items, audit);
    return { ...r, narrowLabel: narrowing?.label ?? null };
  });
  const showBranch = session.branchIds.length > 1;
  const scopeText = [
    params.month ? t("list.scopeMonth", { month: Number(params.month.slice(5)), year: params.month.slice(0, 4) }) : t("period", { from: t("monthShort", { month: params.from.slice(5), year: params.from.slice(0, 4) }), to: t("monthShort", { month: params.to.slice(5), year: params.to.slice(0, 4) }) }),
    params.leavingReason ? t("list.scopeReason", { reason: t(`reasons.${params.leavingReason}`) }) : null,
    params.consent ? t("list.scopeConsentMissing") : null,
    params.courseId ? t("list.scopeCourse", { course: result.narrowLabel ?? "" }) : null,
    params.level ? (params.level === NO_LEVEL_KEY ? t("list.scopeNoLevel") : t("list.scopeLevel", { level: result.narrowLabel ?? "" })) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4">
      {back}
      <h1 className="text-xl font-semibold lg:text-2xl">{t("list.title", { kind: t(`kinds.${kind}`) })}</h1>
      <p className="text-sm text-muted-foreground" data-testid="student-report-list-scope">
        {scopeText} · {t("list.count", { count: result.items.length })}
      </p>
      {result.items.length === 0 ? <EmptyState title={t("list.none")} /> : <StudentReportList items={result.items} showBranch={showBranch} />}
      {kind === "active" ? <p className="text-sm text-muted-foreground">{t("list.activeNote")}</p> : null}
      {result.truncated ? <p className="text-sm text-muted-foreground">{t("list.truncated", { count: STUDENT_REPORT_LIST_PAGE_MAX })}</p> : null}
    </div>
  );
}
