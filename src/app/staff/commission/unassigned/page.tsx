import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { monthOfDate } from "@/features/commission/form";
import { commissionQuery, parseCommissionParams, pickerMonths } from "@/features/commission/params";
import { listUnassignedPayments } from "@/features/commission/service";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { formatDateTime, todayIn } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { checkPageAccess, listAllowedBranches } from "@/lib/permissions";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CommissionFilters } from "../commission-filters";

// Payments that earned no commission because their enrolment has no salesperson (issue #152 AC4,
// defaults rows 165 and 168). Informational. Owner, and branch managers and accountants of their
// branches; sales, HR and teachers get the refusal page (403, audited) before anything is looked up.
export default function UnassignedPage({ searchParams }: PageProps<"/staff/commission/unassigned">) {
  return (
    <Suspense>
      <UnassignedContent searchParams={searchParams} />
    </Suspense>
  );
}

async function UnassignedContent({ searchParams }: Pick<PageProps<"/staff/commission/unassigned">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("commission");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("unassigned.title")}</h1>;
  const params = parseCommissionParams(await searchParams);
  if (!(await checkPageAccess(session, "read", "commission_unassigned", params.branchId))) {
    return (
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
  const [branches, result] = await Promise.all([
    listAllowedBranches(session),
    withTenant(session.ctx, (tx) => listUnassignedPayments({ tx }, session.ctx, { month: params.month, branchId: params.branchId ?? undefined })),
  ]);
  if (!result.ok) throw new Error(`unassigned payments failed: ${result.error.code}`);
  const payments = result.data.payments;
  const currentMonth = monthOfDate(todayIn(zone));
  const month = params.month ?? currentMonth;
  const showBranch = branches.length > 1;
  const paidAt = (iso: string) => formatDateTime(new Date(iso), zone);
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {heading}
        <Link href={`/staff/commission${commissionQuery({ month, branchId: params.branchId })}`} className="text-sm text-primary underline-offset-4 hover:underline">
          {t("unassigned.back")}
        </Link>
      </div>
      <p className="text-sm text-muted-foreground">{t("unassigned.intro")}</p>
      <CommissionFilters action="/staff/commission/unassigned" month={month} months={pickerMonths(currentMonth, month)} branchId={params.branchId} branches={branches} />
      {params.monthProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="commission-month-problem">
          {t("monthProblem")}
        </p>
      ) : null}
      <p className="text-sm font-medium" data-testid="unassigned-count">
        {t("unassigned.count", { count: payments.length })}
      </p>
      {payments.length === 0 ? (
        <EmptyState title={t("unassigned.empty.title")} description={t("unassigned.empty.description")} />
      ) : (
        <>
          <div className="hidden text-sm lg:block" data-testid="unassigned-table">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("unassigned.columns.paidAt")}</TableHead>
                  <TableHead>{t("unassigned.columns.student")}</TableHead>
                  <TableHead>{t("unassigned.columns.course")}</TableHead>
                  {showBranch ? <TableHead>{t("unassigned.columns.branch")}</TableHead> : null}
                  <TableHead>{t("unassigned.columns.receipt")}</TableHead>
                  <TableHead className="text-right">{t("unassigned.columns.amount")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {payments.map((p) => (
                  <TableRow key={p.paymentId} data-testid="unassigned-row">
                    <TableCell className="whitespace-nowrap">{paidAt(p.paidAt)}</TableCell>
                    <TableCell className="font-medium">
                      {p.studentMovedAway ? (
                        t("studentMovedAway")
                      ) : (
                        <Link href={`/staff/students/${p.studentId}`} className="underline-offset-4 hover:underline">
                          {p.studentName}
                        </Link>
                      )}
                    </TableCell>
                    <TableCell>{p.courseName}</TableCell>
                    {showBranch ? <TableCell>{p.branchName}</TableCell> : null}
                    <TableCell className="whitespace-nowrap">{p.receiptNumber ?? t("none")}</TableCell>
                    <TableCell className="text-right whitespace-nowrap tabular-nums">{formatVnd(p.amountVnd)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <ul className="flex flex-col gap-3 lg:hidden" data-testid="unassigned-cards">
            {payments.map((p) => (
              <li key={p.paymentId} className="min-w-0 rounded-lg border p-3" data-testid="unassigned-card">
                {p.studentMovedAway ? (
                  <div className="font-medium break-words">{t("studentMovedAway")}</div>
                ) : (
                  <Link href={`/staff/students/${p.studentId}`} className="font-medium break-words underline-offset-4 hover:underline">
                    {p.studentName}
                  </Link>
                )}
                <div className="text-xs break-words text-muted-foreground">{p.courseName}</div>
                <dl className="mt-2 grid grid-cols-1 gap-1 text-sm">
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">{t("unassigned.columns.paidAt")}</dt>
                    <dd className="text-right">{paidAt(p.paidAt)}</dd>
                  </div>
                  {showBranch ? (
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">{t("unassigned.columns.branch")}</dt>
                      <dd className="text-right">{p.branchName}</dd>
                    </div>
                  ) : null}
                  {p.receiptNumber ? (
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">{t("unassigned.columns.receipt")}</dt>
                      <dd className="text-right">{p.receiptNumber}</dd>
                    </div>
                  ) : null}
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">{t("unassigned.columns.amount")}</dt>
                    <dd className="text-right font-semibold tabular-nums">{formatVnd(p.amountVnd)}</dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
