import { ArrowLeftIcon, DownloadIcon, TriangleAlertIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { DashboardSkeleton } from "@/components/charts/dashboard-panel";
import { PeriodStatusBadge } from "@/components/payroll/status-badge";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { STACKED_ON_PHONE, Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { withTenant } from "@/db";
import { listPayrollOverview } from "@/features/payroll/overview";
import { TREND_PERIODS } from "@/features/payroll/overview-chart";
import { rankTeachers, summaryOfTeachers } from "@/features/payroll/overview-model";
import { listPayStatements } from "@/features/payroll/service";
import { requireStaff } from "@/lib/auth";
import { formatDateRange } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { allowedBranchIdsFor, checkPageAccess, listAllowedBranches } from "@/lib/permissions";
import { ApprovePeriodButton } from "../approve-period-button";
import { CalculateButton } from "../calculate-button";
import { FoldedData, PayrollDashboard } from "../payroll-dashboard";
import { BranchTable } from "../payroll-tables";
import { StatusButton } from "../status-button";

// Payroll → period → statements (issue #142). One row per teacher with their parts (one per branch) and the total, the
// sum of the parts. Owner, accountants and HR calculate (all teachers, or one) and move the period between open and in
// review; branch managers read their branches' parts only and are told the list is limited. A period that does not
// exist for the center is a 404; teachers and sales get the refusal page (403, audited). Approval is #143.
export default function PayrollPeriodPage({ params, searchParams }: PageProps<"/staff/payroll/[periodId]">) {
  return (
    <Suspense fallback={<Loading />}>
      <PayrollPeriodContent params={params} searchParams={searchParams} />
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

async function PayrollPeriodContent({ params, searchParams }: Pick<PageProps<"/staff/payroll/[periodId]">, "params" | "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("payroll");
  const r = await getTranslations("reportDashboard");
  if (!(await checkPageAccess(session, "read", "teacher_pay"))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
        <ForbiddenState />
      </div>
    );
  }
  const id = z.uuid().safeParse((await params).periodId);
  if (!id.success) notFound();
  const result = await withTenant(session.ctx, (tx) => listPayStatements({ tx }, session, { periodId: id.data.toLowerCase() }));
  if (!result.ok) {
    if (result.error.code === "payroll.period_not_found") notFound();
    throw new Error(`payroll statements failed: ${result.error.code}`);
  }
  const s = result.data;
  // Issue #326: cards, ranking and branch comparison come from the statements listed below (the same rows, so they equal
  // the table); only the previous period is one more grouped query, as the same user.
  const hasStatements = s.teachers.length > 0;
  const overview = hasStatements ? await withTenant(session.ctx, (tx) => listPayrollOverview({ tx }, session, { limit: TREND_PERIODS, upTo: s.period.startsOn })) : null;
  if (overview && !overview.ok) throw new Error(`payroll overview failed: ${overview.error.code}`);
  const readable = new Set(allowedBranchIdsFor(session, "read", "teacher_pay"));
  const branches = hasStatements ? (await listAllowedBranches(session)).filter((b) => readable.has(b.id)) : [];
  const tableParam = (await searchParams).table;
  const tableOpen = (Array.isArray(tableParam) ? tableParam[0] : tableParam) === "1";
  // The period in focus comes from the statements listed below (so the tiles equal the table), the earlier periods from the grouped query.
  const current = summaryOfTeachers(s.period, s.teachers);
  const periods = [current, ...(overview?.ok ? overview.data.filter((p) => p.id !== current.id && p.startsOn < current.startsOn) : [])].slice(0, TREND_PERIODS);
  const tableHref = `/staff/payroll/${s.period.id}?table=1#payroll-data`;
  const range = formatDateRange(s.period.startsOn, s.period.endsOn);
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href="/staff/payroll" className="inline-flex min-h-touch items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground md:min-h-0">
          <ArrowLeftIcon aria-hidden className="size-4" />
          {t("period.back")}
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-semibold lg:text-2xl" data-testid="period-heading">
            {t("period.title", { period: range })}
          </h1>
          <PeriodStatusBadge status={s.period.status} />
        </div>
        <p className="text-sm text-muted-foreground">{s.period.status === "approved" ? t("period.approvedNote") : s.canEdit ? t("period.subtitleWrite") : t("period.subtitleRead")}</p>
      </div>
      <div className="flex flex-wrap items-start gap-3" data-testid="period-actions">
        {s.canEdit && s.period.status !== "approved" && (
          <>
            {s.canCalculate && <CalculateButton periodId={s.period.id} />}
            <StatusButton periodId={s.period.id} version={s.period.version} status={s.period.status} />
          </>
        )}
        {s.canApprovePeriod && <ApprovePeriodButton periodId={s.period.id} version={s.period.version} draftCount={s.draftPartCount} />}
        {s.teachers.length > 0 && (
          <Button asChild variant="outline">
            <a href={`/api/payroll/periods/${s.period.id}/export`} download data-testid="period-export">
              <DownloadIcon aria-hidden />
              {t("period.downloadExcel")}
            </a>
          </Button>
        )}
      </div>
      {s.canEdit && s.period.status === "in_review" && s.limitedToOwnBranches && (
        <p role="note" className="rounded-md border border-dashed p-3 text-sm" data-testid="period-approve-scope-note">
          {t("periodApprove.scopeNote")}
        </p>
      )}
      {s.limitedToOwnBranches && (
        <p role="note" className="rounded-md border border-dashed p-3 text-sm" data-testid="payroll-limited-note">
          {t("limitedNote")}
        </p>
      )}
      {s.unpricedLineCount > 0 && (
        <div role="alert" className="flex gap-3 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm" data-testid="payroll-unpriced-warning">
          <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          <div className="flex flex-col gap-1">
            <p className="font-medium">{t("period.unpricedTitle")}</p>
            <p>{t("period.unpricedBody", { count: s.unpricedLineCount })}</p>
          </div>
        </div>
      )}
      {s.teachers.length === 0 ? (
        <EmptyState title={t("period.empty")} description={s.canCalculate ? t("period.emptyWrite") : undefined} />
      ) : (
        <>
          <PayrollDashboard
            periods={periods}
            mode="period"
            ranks={rankTeachers(s.teachers)}
            branches={branches}
            compareBranches={branches.length > 1}
            tableHref={tableHref}
            moreTeachersHref={tableHref}
            help={s.period.status === "approved" ? undefined : <p>{s.canEdit ? t("period.introWrite") : t("period.introRead")}</p>}
          />
          <FoldedData open={tableOpen} label={r("showTable")}>
            {branches.length > 1 ? <BranchTable period={current} branches={branches} /> : null}
            <Table className={STACKED_ON_PHONE}>
              <TableCaption className="sr-only">{t("period.teachersCaption", { period: range })}</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("period.columns.teacher")}</TableHead>
                  <TableHead>{t("period.columns.branches")}</TableHead>
                  <TableHead className="text-right">{t("period.columns.lines")}</TableHead>
                  <TableHead className="text-right">{t("period.columns.total")}</TableHead>
                  <TableHead className="text-right">{t("period.columns.actions")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {s.teachers.map((row) => (
                  <TableRow key={row.teacherId} data-testid="payroll-teacher-row" data-teacher-id={row.teacherId}>
                    <TableCell className="min-w-40 whitespace-normal font-medium max-md:w-full">
                      <Link href={`/staff/payroll/${s.period.id}/teachers/${row.teacherId}`} className="underline-offset-4 hover:underline" aria-label={t("period.viewLabel", { name: row.teacherName })}>
                        {row.teacherName}
                      </Link>
                      {row.unpricedLineCount > 0 && (
                        <Badge variant="warning" className="ml-2" data-testid="payroll-unpriced-flag">
                          {t("period.unpricedFlag", { count: row.unpricedLineCount })}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-normal">
                      <ul className="flex flex-col gap-0.5 text-sm">
                        {row.parts.map((p) => (
                          <li key={p.statementId} data-testid="payroll-part" data-status={p.status}>
                            {p.branchName}: <span className="tabular-nums">{formatVnd(p.totalVnd)}</span>
                            <span className="text-muted-foreground"> · {p.status === "approved" ? t("period.partApproved") : t("period.partDraft")}</span>
                          </li>
                        ))}
                      </ul>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right tabular-nums">{t("period.sessions", { count: row.taughtLineCount })}</TableCell>
                    <TableCell className="whitespace-nowrap text-right font-medium tabular-nums" data-testid="payroll-teacher-total">
                      {formatVnd(row.totalVnd)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right">
                      <div className="flex flex-wrap items-start justify-end gap-2">
                        <Button asChild variant="outline" size="sm" className="min-h-touch min-w-touch md:min-h-0 md:min-w-0">
                          <Link href={`/staff/payroll/${s.period.id}/teachers/${row.teacherId}`} aria-label={t("period.viewLabel", { name: row.teacherName })}>
                            {t("period.view")}
                          </Link>
                        </Button>
                        {s.canCalculate && (
                          <CalculateButton
                            periodId={s.period.id}
                            teacherId={row.teacherId}
                            label={t("period.calculateTeacher")}
                            ariaLabel={t("period.calculateTeacherLabel", { name: row.teacherName })}
                            variant="outline"
                            testId="payroll-calculate-teacher"
                          />
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </FoldedData>
        </>
      )}
      {s.teachers.length > 0 && (
        <p className="flex flex-wrap items-baseline justify-between gap-2 rounded-md border p-3 font-medium">
          <span>{t("period.grandTotal")}</span>
          <span className="font-semibold tabular-nums" data-testid="payroll-grand-total">
            {formatVnd(s.grandTotalVnd)}
          </span>
        </p>
      )}
    </div>
  );
}
