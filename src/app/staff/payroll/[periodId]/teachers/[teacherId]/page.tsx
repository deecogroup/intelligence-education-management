import { ArrowLeftIcon, DownloadIcon, TriangleAlertIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { PeriodStatusBadge } from "@/components/payroll/status-badge";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { STACKED_ON_PHONE, Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { withTenant } from "@/db";
import { adjustmentKindOf } from "@/features/payroll/form";
import { listCorrectableLines, type CorrectableLine } from "@/features/payroll/review";
import { getPayStatement, type StatementLine } from "@/features/payroll/service";
import { requireStaff } from "@/lib/auth";
import { formatDate, formatDateRange } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { checkPageAccess } from "@/lib/permissions";
import { CalculateButton } from "../../../calculate-button";
import { AdjustmentDialog } from "./adjustment-dialog";
import { ApproveStatementButton } from "./approve-button";
import { RemoveAdjustmentButton } from "./remove-adjustment-button";

// Payroll → period → one teacher's statement (issue #142): the parts by branch with one line per taught session
// (date, time, class, units, rate, amount), substitute sessions marked, lines with no rate flagged with a link to
// the teacher's pay rates, adjustments last, and the totals (a part's total is the sum of its lines, the teacher's the
// sum of the parts). Branch managers see only their branches' parts. A statement the caller may not see is a 404.
// Issue #143: owner, accountants and HR add bonuses and deductions (a note is required) to draft parts, remove them,
// approve the parts they hold (a confirmation lists each branch) and everyone who reads downloads the PDF.
export default function PayrollStatementPage({ params }: PageProps<"/staff/payroll/[periodId]/teachers/[teacherId]">) {
  return (
    <Suspense>
      <PayrollStatementContent params={params} />
    </Suspense>
  );
}

async function PayrollStatementContent({ params }: Pick<PageProps<"/staff/payroll/[periodId]/teachers/[teacherId]">, "params">) {
  const session = await requireStaff();
  const t = await getTranslations("payroll");
  if (!(await checkPageAccess(session, "read", "teacher_pay"))) {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
        <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
        <ForbiddenState />
      </div>
    );
  }
  const p = await params;
  const periodId = z.uuid().safeParse(p.periodId);
  const teacherId = z.uuid().safeParse(p.teacherId);
  if (!periodId.success || !teacherId.success) notFound();
  const ids = { periodId: periodId.data.toLowerCase(), teacherId: teacherId.data.toLowerCase() };
  // Lines an adjustment may correct (#317): read only for roles that can add adjustments here (write teacher_pay).
  const loaded = await withTenant(session.ctx, async (tx) => {
    const statement = await getPayStatement({ tx }, session, ids);
    if (!statement.ok || statement.data.adjustmentBranches.length === 0) return { statement, correctable: [] as CorrectableLine[] };
    const lines = await listCorrectableLines({ tx }, session, ids);
    return { statement, correctable: lines.ok ? lines.data.lines : [] };
  });
  const result = loaded.statement;
  if (!result.ok) {
    if (result.error.code === "payroll.period_not_found" || result.error.code === "pay_statement.not_found") notFound();
    throw new Error(`payroll statement failed: ${result.error.code}`);
  }
  const s = result.data;
  const range = formatDateRange(s.period.startsOn, s.period.endsOn);
  const quantityText = (l: StatementLine) =>
    l.kind === "adjustment" || l.quantity === null ? "" : l.unit === "per_hour" ? t("statement.minutes", { count: l.quantity }) : t("statement.sessionsCount", { count: l.quantity });
  const draftWritable = s.parts.filter((p) => p.canWrite && p.status === "draft");
  const unpricedNames = draftWritable.filter((p) => p.unpricedLineCount > 0).map((p) => p.branchName);
  const adjustmentLabel = (l: StatementLine) => t(`adjust.kinds.${adjustmentKindOf(l.amountVnd)}` as never);
  const rateText = (l: StatementLine) =>
    l.rateVnd === null || l.unit === null ? "" : t(l.unit === "per_hour" ? "statement.perHour" : "statement.perSession", { amount: formatVnd(l.rateVnd) });
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href={`/staff/payroll/${s.period.id}`} className="inline-flex min-h-touch items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground md:min-h-0">
          <ArrowLeftIcon aria-hidden className="size-4" />
          {t("statement.back")}
        </Link>
        <h1 className="text-xl font-semibold lg:text-2xl" data-testid="statement-heading">
          {t("statement.title", { name: s.teacher.fullName })}
        </h1>
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <span>{t("statement.period", { period: range })}</span>
          <PeriodStatusBadge status={s.period.status} />
        </p>
        <p className="max-w-prose text-sm text-muted-foreground">{t("statement.intro")}</p>
      </div>
      <div className="flex flex-wrap items-start gap-3" data-testid="statement-actions">
        {draftWritable.length > 0 && (
          <ApproveStatementButton
            periodId={s.period.id}
            teacherId={s.teacher.id}
            parts={draftWritable.map((p) => ({ statementId: p.statementId, version: p.version, branchId: p.branchId, branchName: p.branchName, totalVnd: p.totalVnd, lineCount: p.lines.length }))}
            unpricedBranchNames={unpricedNames}
            limited={s.limitedToOwnBranches}
          />
        )}
        {s.adjustmentBranches.length > 0 && <AdjustmentDialog periodId={s.period.id} teacherId={s.teacher.id} branches={s.adjustmentBranches} correctable={loaded.correctable} />}
        {s.canCalculate && <CalculateButton periodId={s.period.id} teacherId={s.teacher.id} label={t("statement.recalculate")} variant="outline" testId="payroll-calculate-teacher" />}
        <Button asChild variant="outline" size="lg" className="md:h-10 md:px-4 md:text-sm">
          <a href={`/api/payroll/periods/${s.period.id}/teachers/${s.teacher.id}/pdf`} download data-testid="statement-pdf">
            <DownloadIcon aria-hidden />
            {t("statement.downloadPdf")}
          </a>
        </Button>
      </div>
      {s.limitedToOwnBranches && (
        <p role="note" className="rounded-md border border-dashed p-3 text-sm" data-testid="payroll-limited-note">
          {t("limitedNote")}
        </p>
      )}
      {s.unpricedLineCount > 0 && (
        <div role="alert" className="flex gap-3 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm" data-testid="payroll-unpriced-warning">
          <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          <div className="flex flex-col gap-1">
            <p>{t("statement.unpricedWarning", { count: s.unpricedLineCount })}</p>
            <Link href={`/staff/teachers/${s.teacher.id}/pay-rates`} className="self-start font-medium underline underline-offset-4" data-testid="payroll-pay-rates-link">
              {t("statement.payRatesLink")}
            </Link>
          </div>
        </div>
      )}
      {s.parts.map((part) => (
        <section key={part.statementId} className="flex flex-col gap-3" data-testid="payroll-statement-part" data-branch-id={part.branchId} data-status={part.status}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">{part.branchName}</h2>
            <Badge variant={part.status === "approved" ? "success" : "secondary"}>{part.status === "approved" ? t("period.partApproved") : t("period.partDraft")}</Badge>
          </div>
          {part.lines.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("statement.empty")}</p>
          ) : (
            <Table className={STACKED_ON_PHONE}>
              <TableCaption className="sr-only">{t("statement.caption", { name: s.teacher.fullName, branch: part.branchName })}</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("statement.columns.date")}</TableHead>
                  <TableHead>{t("statement.columns.time")}</TableHead>
                  <TableHead>{t("statement.columns.class")}</TableHead>
                  <TableHead className="text-right">{t("statement.columns.quantity")}</TableHead>
                  <TableHead className="text-right">{t("statement.columns.rate")}</TableHead>
                  <TableHead className="text-right">{t("statement.columns.amount")}</TableHead>
                  {part.canWrite && part.status === "draft" && <TableHead className="text-right">{t("statement.columns.actions")}</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {part.lines.map((l) => (
                  <TableRow key={l.id} data-testid="payroll-line" data-kind={l.kind} data-unpriced={l.unpriced ? "true" : undefined}>
                    {l.kind === "session" ? (
                      <>
                        <TableCell className="whitespace-nowrap max-md:font-medium">{l.sessionDay ? formatDate(l.sessionDay) : ""}</TableCell>
                        <TableCell className="whitespace-nowrap tabular-nums">{l.startTime && l.endTime ? `${l.startTime}–${l.endTime}` : ""}</TableCell>
                        <TableCell className="min-w-32 whitespace-normal">
                          {l.className}
                          {l.substitute && (
                            <Badge variant="outline" className="ml-2" data-testid="payroll-line-substitute">
                              {t("statement.substitute")}
                            </Badge>
                          )}
                        </TableCell>
                      </>
                    ) : (
                      <>
                        <TableCell className="whitespace-normal max-md:w-full max-md:font-medium" colSpan={3}>
                          <span className="font-medium" data-testid="payroll-line-kind">
                            {adjustmentLabel(l)}
                          </span>
                          {l.note ? `: ${l.note}` : ""}
                        </TableCell>
                      </>
                    )}
                    <TableCell className="whitespace-nowrap text-right tabular-nums">{quantityText(l)}</TableCell>
                    <TableCell className="whitespace-nowrap text-right tabular-nums">{rateText(l)}</TableCell>
                    <TableCell className="whitespace-nowrap text-right font-medium tabular-nums" data-testid="payroll-line-amount">
                      {l.unpriced ? (
                        <Badge variant="warning" data-testid="payroll-line-unpriced">
                          {t("statement.unpriced")}
                        </Badge>
                      ) : (
                        formatVnd(l.amountVnd)
                      )}
                    </TableCell>
                    {part.canWrite && part.status === "draft" && (
                      <TableCell className="whitespace-nowrap text-right">
                        {l.kind === "adjustment" && <RemoveAdjustmentButton lineId={l.id} version={part.version} label={t("adjust.removeLabel", { kind: adjustmentLabel(l) })} />}
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <p className="flex flex-wrap items-baseline justify-between gap-2 text-sm font-medium">
            <span>{t("statement.branchTotal")}</span>
            <span className="tabular-nums" data-testid="payroll-part-total">
              {formatVnd(part.totalVnd)}
            </span>
          </p>
        </section>
      ))}
      <p className="flex flex-wrap items-baseline justify-between gap-2 rounded-md border p-3 font-medium">
        <span>{t("statement.total")}</span>
        <span className="font-semibold tabular-nums" data-testid="payroll-total">
          {formatVnd(s.totalVnd)}
        </span>
      </p>
    </div>
  );
}
